import {
  computed,
  defineComponent,
  h,
  inject,
  mergeProps,
  normalizeStyle,
  ref,
  unref,
  withDirectives,
  type Component,
  type ComponentObjectPropsOptions,
  type ComputedRef,
  type DirectiveBinding,
  type ObjectDirective,
  type VNode,
} from 'vue'

/**
 * Marks a provider that owns inherited theme custom properties.
 * @internal
 * @example
 * ```ts
 * provide(THEME_BOUNDARY, theme)
 * ```
 */
export const THEME_BOUNDARY = Symbol('nv-theme-boundary')

/**
 * Maps a nested theme to inheritable CSS custom properties.
 * @param theme - The theme supplied by the application.
 * @returns Theme custom properties, including every component and state role.
 * @example
 * ```ts
 * themeVariables({ text: { color: '#fff' } })
 * ```
 */
export function themeVariables(theme: unknown): Record<string, string> {
  const result: Record<string, string> = {}
  function visit(value: unknown, path: string[]) {
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value))
        visit(child, [...path, key])
    } else if (typeof value === 'string' || typeof value === 'number') {
      const key = path
        .join('-')
        .replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
        .replace(/[^a-z0-9_-]/g, '-')
      result[`--nv-${key}`] = String(value)
    }
  }
  visit(unref(theme), [])
  return result
}

type ThemeVariables = Record<string, string>

const sharedThemeVariables = new WeakMap<object, ComputedRef<ThemeVariables>>()

/**
 * Shares one flattened variable map between every consumer of a theme, so
 * mounting a page does not walk the whole theme once per component.
 * @internal
 * @param theme - The injected theme (reactive object, ref or plain value).
 * @returns A computed map of theme custom properties.
 * @example
 * ```ts
 * useThemeVariables(inject('theme')).value['--nv-text-color']
 * ```
 */
export function useThemeVariables(theme: unknown): ComputedRef<ThemeVariables> {
  if (!theme || typeof theme !== 'object')
    return computed(() => themeVariables(theme))
  let shared = sharedThemeVariables.get(theme)
  if (!shared) {
    // Vue 3.5 computeds are not owned by the creating component's scope, so a
    // shared instance survives the first consumer's unmount.
    shared = computed(() => themeVariables(unref(theme)))
    sharedThemeVariables.set(theme, shared)
  }
  return shared
}

/** @internal */
export interface ThemeStyleBinding {
  variables: ThemeVariables
  /** Identity of the selected theme; equal identities produce equal values. */
  theme?: unknown
}

type ConsumerStyle = ReturnType<typeof normalizeStyle>

interface ThemeState {
  theme: unknown
  variables: ThemeVariables
  consumerStyle: ConsumerStyle
  /** Variables currently written inline; undefined while inheriting them. */
  applied?: ThemeVariables
  style: string | null
}

const themedSelector = '[data-nv-theme]'
const themeStates = new WeakMap<HTMLElement, ThemeState>()

const isThemeKey = (key: string) => key.startsWith('--nv-')

// Custom properties inherit, so an element nested in a boundary of the same
// theme already resolves every token. Writing the full map again on each
// element made pages carry hundreds of inline declarations per component.
// Teleported content lands outside its boundary and still gets its own copy.
function inheritsTheme(element: HTMLElement, state: ThemeState) {
  if (state.theme === undefined) return false
  // Theme values take precedence over consumer overrides of theme tokens; only
  // an inline write keeps that order.
  const consumer = state.consumerStyle
  if (
    consumer &&
    typeof consumer === 'object' &&
    Object.keys(consumer).some(isThemeKey)
  )
    return false
  for (let index = 0; index < element.style.length; index++) {
    const key = element.style.item(index)
    if (isThemeKey(key) && !(state.applied && key in state.applied))
      return false
  }
  const ancestor = element.parentElement?.closest<HTMLElement>(themedSelector)
  return !!ancestor && themeStates.get(ancestor)?.theme === state.theme
}

function syncThemeVariables(element: HTMLElement, state: ThemeState) {
  const target = inheritsTheme(element, state) ? undefined : state.variables
  // Highlight and slot updates run this too. Avoid enumerating and rewriting
  // hundreds of tokens unless the theme, placement or native styles changed.
  if (
    state.applied === target &&
    (!target || state.style === element.getAttribute('style'))
  )
    return
  if (target || state.applied)
    writeThemeVariables(
      element,
      target ?? {},
      state.applied,
      state.consumerStyle,
    )
  state.applied = target
  state.style = element.getAttribute('style')
}

// Teleport targets can change after mount, moving content in or out of a
// boundary without re-rendering it. Re-evaluate themed elements on insertion.
let placementObserver: MutationObserver | undefined
function observeThemePlacement() {
  if (placementObserver || typeof MutationObserver === 'undefined') return
  placementObserver = new MutationObserver((records) => {
    for (const record of records)
      for (let index = 0; index < record.addedNodes.length; index++) {
        const node = record.addedNodes[index]
        if (node.nodeType !== 1) continue
        const root = node as HTMLElement
        const elements = root.matches(themedSelector)
          ? [root]
          : Array.from(root.querySelectorAll<HTMLElement>(themedSelector))
        for (const element of elements) {
          const state = themeStates.get(element)
          if (state && element.isConnected) syncThemeVariables(element, state)
        }
      }
  })
  placementObserver.observe(document, { childList: true, subtree: true })
}

function updateThemeState(
  element: HTMLElement,
  binding: DirectiveBinding<ThemeStyleBinding>,
  vnode: VNode,
) {
  const state = themeStates.get(element) ?? {
    theme: undefined,
    variables: {},
    consumerStyle: undefined,
    style: null,
  }
  state.theme = binding.value.theme
  state.variables = binding.value.variables
  // Directive hooks receive the final native root, including primitive styles.
  state.consumerStyle = normalizeStyle(vnode.props?.style)
  themeStates.set(element, state)
  return state
}

function writeThemeVariables(
  element: HTMLElement,
  value: ThemeVariables,
  oldValue: ThemeVariables | undefined,
  consumerStyle: ConsumerStyle,
) {
  const owned = new Set([...Object.keys(oldValue ?? {}), ...Object.keys(value)])
  for (const key of Object.keys(oldValue ?? {})) {
    if (
      !(key in value) &&
      consumerStyle &&
      typeof consumerStyle === 'object' &&
      Object.hasOwn(consumerStyle, key)
    ) {
      owned.delete(key)
      element.style.setProperty(key, String(consumerStyle[key] ?? ''))
    }
  }
  const unsafe = /[;{}"'\\]|\/\*|!\s*important/i
  let propertySafe = Object.values(value).some((entry) => unsafe.test(entry))
  const retained: string[] = []
  for (let index = 0; index < element.style.length; index++) {
    const key = element.style.item(index)
    if (!owned.has(key)) {
      const entry = element.style.getPropertyValue(key)
      propertySafe ||= unsafe.test(entry)
      const priority = element.style.getPropertyPriority(key)
      retained.push(`${key}:${entry}${priority ? `!${priority}` : ''};`)
    }
  }
  // Retained consumer literals must not be reparsed as declarations either.
  if (propertySafe) {
    for (const key of Object.keys(oldValue ?? {}))
      if (!(key in value) && owned.has(key)) element.style.removeProperty(key)
    for (const [key, entry] of Object.entries(value))
      element.style.setProperty(key, entry)
    return
  }
  // Apply after primitive fallthrough: Vue otherwise expands style strings back
  // into hundreds of individual property writes on every primitive update.
  element.style.cssText =
    retained.join('') +
    Object.entries(value)
      .map(([key, entry]) => `${key}:${entry};`)
      .join('')
}

const syncThemeDirective = (
  element: HTMLElement,
  binding: DirectiveBinding<ThemeStyleBinding>,
  vnode: VNode,
) => {
  // Custom (non-DOM) renderers, such as Storybook tests, have no style to sync.
  if (!element?.style) return
  syncThemeVariables(element, updateThemeState(element, binding, vnode))
}

/**
 * Writes theme custom properties where a theme boundary starts, and lets
 * nested elements of the same theme inherit them.
 * @internal
 */
export const themeVariableDirective: ObjectDirective<
  HTMLElement,
  ThemeStyleBinding
> = {
  // Record the theme before children mount, so they can see this boundary.
  created(element, binding, vnode) {
    updateThemeState(element, binding, vnode)
    observeThemePlacement()
  },
  mounted: syncThemeDirective,
  updated: syncThemeDirective,
  getSSRProps: ({ value }) => ({ style: value.variables }),
}

/**
 * Adapts a static Panda recipe to Vue's existing styled-wrapper contract.
 * Native attributes remain native; visual props are consumed by the recipe.
 * @param tag - Native element or maintained behavior primitive.
 * @param propsDefinition - Runtime component props.
 * @param recipe - A statically extracted Panda recipe.
 * @returns A Vue component supporting attrs, slots and native model input.
 * @example
 * ```ts
 * const Surface = pandaComponent('div', {}, () => 'surface')
 * ```
 */
export function pandaComponent(
  tag: string | Component,
  propsDefinition: ComponentObjectPropsOptions = {},
  recipe: ((props: any) => string | undefined) & {
    variantKeys?: string[]
  } = () => '',
) {
  return defineComponent({
    inheritAttrs: false,
    props: { as: [String, Object], ...propsDefinition },
    emits: ['update:modelValue'],
    setup(props, { attrs, slots, emit, expose }) {
      const values = props as Record<string, unknown>
      const element = ref<HTMLElement>()
      const theme = inject<unknown>('theme', undefined)
      // Vue injection survives Teleport; DOM custom-property inheritance does not.
      const variables = useThemeVariables(theme)
      // Panda memoizes recipes by serializing their arguments. Only styling
      // variants belong in that key, never an entire voice catalog or model.
      const className = computed(() =>
        recipe(
          recipe.variantKeys
            ? Object.fromEntries(
                recipe.variantKeys.map((key) => [key, values[key]]),
              )
            : props,
        ),
      )
      expose({
        get input() {
          return element.value
        },
        get $el() {
          return element.value
        },
      })
      return () => {
        const native = typeof tag === 'string'
        const target = native
          ? typeof values.as === 'string' ||
            (values.as && typeof values.as === 'object')
            ? values.as
            : tag
          : tag
        const forwarded: Record<string, unknown> = native ? {} : { ...props }
        // Polymorphism belongs to this wrapper, not the DOM or behavior primitive.
        delete forwarded.as
        if (native) {
          for (const key of [
            'disabled',
            'readonly',
            'name',
            'id',
            'tabindex',
            'min',
            'max',
            'step',
            'placeholder',
            'rows',
            'cols',
            'autocomplete',
            'required',
          ]) {
            if (values[key] !== undefined) forwarded[key] = values[key]
          }
          if (target === 'button') forwarded.type = 'button'
          if (target === 'input' || target === 'textarea') {
            forwarded.value = values.modelValue
            forwarded.onInput = (event: Event) =>
              emit(
                'update:modelValue',
                (event.target as HTMLInputElement).value,
              )
          }
        }
        const merged = mergeProps(forwarded, attrs, {
          ref: element,
          class: className.value,
          ...(theme === undefined ? {} : { 'data-nv-theme': '' }),
        })
        const rendered = h(
          target as any,
          merged,
          typeof target === 'string' ? slots.default?.() : slots,
        )
        return theme === undefined
          ? rendered
          : withDirectives(rendered, [
              [themeVariableDirective, { variables: variables.value, theme }],
            ])
      }
    },
  })
}
