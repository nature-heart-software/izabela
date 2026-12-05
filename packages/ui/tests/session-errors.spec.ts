// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import * as Vue from 'vue'
import * as Ark from '@ark-ui/vue'
import * as Router from 'vue-router'
import { execFileSync } from 'node:child_process'
import { compileScript, parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import * as workArea from '../../../apps/app/src/utils/work-area'
import * as messengerConsts from '../../../apps/app/src/teams/messenger/consts'
const uiPath = '../../../coverage/ui-client/test-client.js'
execFileSync(
  process.execPath,
  [resolve('packages/ui/tests/build-client.mjs')],
  { stdio: 'pipe' },
)
const ui = await import(/* @vite-ignore */ uiPath)
const require = createRequire(import.meta.url)
const loadTypescript = require('../../../tests/load-typescript.cjs')
const managerMocks = {
  '@/modules/engine-manager': loadTypescript(
    resolve('apps/app/src/modules/engine-manager/index.ts'),
  ),
  '@/features/dictionary/store': {
    useDictionaryStore: () => ({ translateText: (text: string) => text }),
  },
}
const speechManager = loadTypescript(
  resolve('apps/app/src/modules/speech-engine-manager/index.ts'),
  managerMocks,
).default
const recognitionManager = loadTypescript(
  resolve('apps/app/src/modules/speech-recognition-engine-manager/index.ts'),
  managerMocks,
).default
const translationManager = loadTypescript(
  resolve('apps/app/src/modules/translation-engine-manager/index.ts'),
  managerMocks,
).default
const futureEngineId = '@acme/voice-v2'
const wrappers: VueWrapper[] = []
const errors = Vue.reactive({
  entries: [] as any[],
  revision: 0,
  $patch(value: object) {
    Object.assign(this, value)
  },
  $whenReady: async () => {},
})
const settings = Vue.reactive({
  debugMode: false,
  enableErrorNotifications: true,
})
const sessionErrors = loadTypescript(
  resolve('apps/app/src/features/session-errors/index.ts'),
  {
    '@/features/session-errors/store': { useSessionErrorsStore: () => errors },
  },
)
const { reportProviderError } = loadTypescript(
  resolve('apps/app/src/features/session-errors/report.ts'),
  { './index': { __esModule: true, ...sessionErrors } },
  {
    window: {
      ElectronSessionErrors: {
        report(entry: object) {
          sessionErrors.default.report(JSON.parse(JSON.stringify(entry)))
        },
      },
    },
  },
)
const bridgeWindow = window as unknown as Window & {
  ElectronSessionErrors: {
    read?: () => Promise<{
      entries: typeof errors.entries
      revision: number
    }>
    clear?: () => Promise<void>
  }
  ElectronMessengerWindow: { openDevTools: () => void }
}
const Div = Vue.defineComponent({
  setup:
    (_, { slots }) =>
    () =>
      Vue.h('div', slots.default?.()),
})

const imports: Record<string, any> = {
  vue: Vue,
  '@ark-ui/vue': Ark,
  '@packages/ui': ui,
  '@/styled-system/css': { css: () => '' },
  '@/styled-system/patterns': {
    vstack: () => '',
    hstack: () => '',
    box: () => '',
  },
  '@/features/settings/store': { useSettingsStore: () => settings },
  '@/features/session-errors/store': { useSessionErrorsStore: () => errors },
  '@/modules/speech-engine-manager': {
    __esModule: true,
    default: speechManager,
  },
  '@/modules/speech-recognition-engine-manager': {
    __esModule: true,
    default: recognitionManager,
  },
  '@/modules/translation-engine-manager': {
    __esModule: true,
    default: translationManager,
  },
  './store': { useSessionErrorsStore: () => errors },
  '@/modules/vue-hitboxes': { hitboxClass: 'hitbox' },
  '@/utils/focus': { getTabStops: () => [] },
  'vue-router': {
    ...Router,
    useRouter: () => ({
      currentRoute: Vue.ref({ name: '' }),
      push: vi.fn(async () => {}),
    }),
  },
  'vue3-moveable': {
    __esModule: true,
    default: Vue.defineComponent({
      setup(_, { expose }) {
        expose({ updateTarget() {}, request() {} })
        return () => null
      },
    }),
  },
  '@/teams/messenger/store': {
    useMessengerStore: () => ({ $patch() {} }),
    useMessengerStateStore: () => ({ markForRestart: false }),
  },
  '@/consts.ts': { isGameOverlay: false },
  '@/teams/messenger/consts': messengerConsts,
  '@/utils/work-area': workArea,
  '@/utils/text': { copyTextToClipboard: vi.fn(async () => {}) },
}
const route = Vue.reactive({ name: '' as string })
imports['vue-router'].useRoute = () => route
const loadFormat = () =>
  loadTypescript(resolve('apps/app/src/features/session-errors/format.ts'), {
    ...imports,
    './provider-name': loadTypescript(
      resolve('apps/app/src/features/session-errors/provider-name.ts'),
      imports,
    ),
  })
function compile(file: string): Vue.Component {
  const filename = resolve('apps/app/src', file)
  const script = compileScript(
    parse(readFileSync(filename, 'utf8'), { filename }).descriptor,
    { id: filename, inlineTemplate: true },
  ).content
  const code = ts.transpileModule(script, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText
  const module = { exports: {} as { default: Vue.Component } }
  new Function('require', 'module', 'exports', code)(
    (id: string) => {
      if (Object.hasOwn(imports, id)) return imports[id]
      if (id === './provider-name')
        return loadTypescript(
          resolve('apps/app/src/features/session-errors/provider-name.ts'),
          imports,
        )
      if (id === './format') return loadFormat()
      if (id.endsWith('NvSessionErrorCard.vue'))
        return {
          __esModule: true,
          default: compile('features/session-errors/NvSessionErrorCard.vue'),
        }
      if (id.endsWith('NvErrorHistory.vue'))
        return {
          __esModule: true,
          default: compile('features/session-errors/NvErrorHistory.vue'),
        }
      if (id.endsWith('NvSessionErrorToasts.vue'))
        return {
          __esModule: true,
          default: compile('features/session-errors/NvSessionErrorToasts.vue'),
        }
      if (id.endsWith('.vue')) return { __esModule: true, default: Div }
      return require(id)
    },
    module,
    module.exports,
  )
  return module.exports.default
}
beforeEach(() => {
  speechManager.registerEngine({
    id: futureEngineId,
    name: 'Future Voice Plugin',
  })
  recognitionManager.registerEngine(futureEngineId, {
    id: futureEngineId,
    name: 'Future Recognition Plugin',
  })
  translationManager.registerEngine(futureEngineId, {
    id: futureEngineId,
    name: 'Future Translation Plugin',
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(
    function (this: HTMLElement) {
      return [this.getBoundingClientRect()] as any
    },
  )
})
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  document.body.innerHTML = ''
  errors.entries = []
  settings.debugMode = false
  settings.enableErrorNotifications = true
  route.name = ''
})
function render(component: Vue.Component) {
  const wrapper = mount(component, {
    attachTo: document.body,
    global: {
      provide: {
        theme: ui.themes.get('dark'),
        [ui.PORTAL_TARGET]: document.body,
      },
    },
  })
  wrappers.push(wrapper)
  return wrapper
}
it('shows new session errors as dismissible Ark toasts without stealing editor focus or deleting history', async () => {
  bridgeWindow.ElectronSessionErrors = {
    read: vi.fn(async () => ({ entries: [], revision: 0 })),
  } as any
  const portal = document.createElement('div')
  const toastPortal = document.createElement('div')
  document.body.append(portal, toastPortal)
  const wrapper = mount(compile('teams/messenger/components/NvMessenger.vue'), {
    props: { transform: 'translate(100px, 400px)' },
    attachTo: document.body,
    global: {
      stubs: { RouterView: Div },
      provide: {
        theme: ui.themes.get('dark'),
        'router-overlay': Vue.ref(portal),
        'session-error-overlay': Vue.ref(toastPortal),
        [ui.PORTAL_TARGET]: document.body,
      },
    },
  })
  wrappers.push(wrapper)
  await flushPromises()
  const editor = document.createElement('input')
  document.body.append(editor)
  editor.focus()
  reportProviderError(
    Object.assign(Error('Upstream connection was reset.'), {
      code: 'ECONNRESET',
      headers: { Authorization: 'PRIVATE_HEADER' },
      config: { data: 'PRIVATE_REQUEST_BODY' },
    }),
    'speech',
    futureEngineId,
  )
  await flushPromises()
  expect(
    document.querySelector('[data-scope="toast"][data-part="root"]'),
  ).not.toBeNull()
  // A transformed ancestor becomes the containing block for fixed toasts.
  // Restoring or dragging the messenger must move only the routed panel.
  expect(portal.style.transform).not.toBe('')
  const toastGroup = document.querySelector(
    '[data-scope="toast"][data-part="group"]',
  )!
  expect(portal.contains(toastGroup)).toBe(false)
  expect(toastPortal.contains(toastGroup)).toBe(true)
  portal.style.transform = 'translate(300px, 500px)'
  await flushPromises()
  expect(toastPortal.contains(toastGroup)).toBe(true)
  // The title names the operation and provider; generic category titles are gone.
  expect(
    document
      .querySelector('[data-scope="toast"][data-part="title"]')
      ?.textContent?.trim(),
  ).toBe('Speech · Future Voice Plugin')
  expect(document.body.textContent).not.toContain('Connection error')
  const description = document.querySelector(
    '[data-scope="toast"][data-part="description"]',
  )!
  expect(
    [...description.children].map((line) => line.textContent?.trim()),
  ).toEqual([
    'Upstream connection was reset.',
    new Date(errors.entries[0].createdAt).toLocaleTimeString(),
  ])
  expect(description.querySelector('time')?.getAttribute('datetime')).toBe(
    errors.entries[0].createdAt,
  )
  expect(document.body.textContent).not.toContain(futureEngineId)
  expect(document.body.textContent).not.toMatch(/PRIVATE_|Authorization/)
  expect(document.body.textContent).not.toContain('Future Recognition Plugin')
  expect(document.body.textContent).not.toContain('Future Translation Plugin')
  expect(document.activeElement).toBe(editor)
  document
    .querySelector<HTMLButtonElement>(
      '[data-scope="toast"] [aria-label="Copy error"]',
    )!
    .click()
  await flushPromises()
  const copied =
    imports['@/utils/text'].copyTextToClipboard.mock.calls.at(-1)[0]
  expect(copied.split(/\n/).slice(0, 2)).toEqual([
    'Speech · Future Voice Plugin',
    'Upstream connection was reset.',
  ])
  expect(copied).not.toMatch(/PRIVATE_|Authorization|@acme/)
  expect(
    document.querySelector('[data-scope="toast"] [aria-label="Copied"]'),
  ).not.toBeNull()
  const dismiss = document.querySelector<HTMLButtonElement>(
    '[aria-label="Dismiss notification"]',
  )!
  expect(dismiss).not.toBeNull()
  dismiss.click()
  await flushPromises()
  expect(errors.entries.length).toBe(1)
})
it('shows the newest error even when three notifications are already visible and retains every history entry', async () => {
  bridgeWindow.ElectronSessionErrors = {
    read: vi.fn(async () => ({ entries: [], revision: 0 })),
  } as any
  const portal = document.createElement('div')
  document.body.append(portal)
  const wrapper = mount(
    compile('features/session-errors/NvSessionErrorToasts.vue'),
    {
      global: {
        provide: {
          theme: ui.themes.get('dark'),
          'session-error-overlay': Vue.ref(portal),
          [ui.PORTAL_TARGET]: document.body,
        },
      },
    },
  )
  wrappers.push(wrapper)
  await flushPromises()
  for (let id = 1; id <= 4; id++) {
    errors.entries = [
      ...errors.entries,
      {
        id: String(id),
        category: 'other',
        operation: 'speech',
        provider: [
          'unregistered-plugin',
          'https://private.example/token',
          'private credential',
          futureEngineId,
        ][id - 1],
        createdAt: '2026-01-01T12:00:00Z',
      },
    ]
    await flushPromises()
  }
  expect(document.body.textContent).not.toMatch(/unregistered-plugin|private/)
  expect(document.body.textContent).toContain('Future Voice Plugin')
  expect(document.getElementById('toast:session-error-4')).not.toBeNull()
  expect(document.getElementById('toast:session-error-1')).toBeNull()
  expect(errors.entries.length).toBe(4)
})

it('places toasts in the bottom-right corner as Ark UI stacked toasts that stay clickable', async () => {
  bridgeWindow.ElectronSessionErrors = {
    read: vi.fn(async () => ({ entries: [], revision: 0 })),
  } as any
  const portal = document.createElement('div')
  document.body.append(portal)
  const wrapper = mount(
    compile('features/session-errors/NvSessionErrorToasts.vue'),
    {
      global: {
        provide: {
          theme: ui.themes.get('dark'),
          'session-error-overlay': Vue.ref(portal),
          [ui.PORTAL_TARGET]: document.body,
        },
      },
    },
  )
  wrappers.push(wrapper)
  await flushPromises()
  errors.entries = [
    {
      id: '3',
      category: 'other',
      operation: 'speech',
      createdAt: '2026-01-01T12:00:00Z',
    },
  ]
  await flushPromises()
  const group = portal.querySelector<HTMLElement>(
    '[data-scope="toast"][data-part="group"]',
  )!
  expect(group.dataset.placement).toBe('bottom-end')
  expect(group.style.position).toBe('fixed')
  const root = document.getElementById('toast:session-error-3')!
  expect(group.contains(root)).toBe(true)
  expect(root.dataset.placement).toBe('bottom-end')
  // Ark's showcase stack: collapsed until hovered, positioned by zag's CSS variables.
  expect(root.hasAttribute('data-overlap')).toBe(true)
  expect(root.style.position).toBe('absolute')
  expect(root.style.getPropertyValue('--remove-delay')).toBe('400ms')
  // Copy and Dismiss stay clickable through the click-through overlay.
  expect(root.classList.contains('hitbox')).toBe(true)
})

it('keeps toasts inside the screen work area with the messenger edge padding', async () => {
  // A 1024x768 display whose taskbar takes 48px at the bottom.
  const geometry: Record<string, number> = {
    screenX: 0,
    screenY: 0,
    outerWidth: 1024,
    outerHeight: 768,
    innerWidth: 1024,
    innerHeight: 768,
  }
  const screenGeometry: Record<string, number> = {
    availLeft: 0,
    availTop: 0,
    availWidth: 1024,
    availHeight: 720,
  }
  const restore = [
    ...Object.keys(geometry).map((key) => [window, key] as const),
    ...Object.keys(screenGeometry).map((key) => [window.screen, key] as const),
  ].map(([target, key]) => {
    const own = Object.getOwnPropertyDescriptor(target, key)
    const values = target === window ? geometry : screenGeometry
    Object.defineProperty(target, key, {
      configurable: true,
      get: () => values[key],
    })
    return () =>
      own
        ? Object.defineProperty(target, key, own)
        : delete (target as any)[key]
  })
  try {
    bridgeWindow.ElectronSessionErrors = {
      read: vi.fn(async () => ({ entries: [], revision: 0 })),
    } as any
    const portal = document.createElement('div')
    document.body.append(portal)
    const wrapper = mount(
      compile('features/session-errors/NvSessionErrorToasts.vue'),
      {
        global: {
          provide: {
            theme: ui.themes.get('dark'),
            'session-error-overlay': Vue.ref(portal),
            [ui.PORTAL_TARGET]: document.body,
          },
        },
      },
    )
    wrappers.push(wrapper)
    await flushPromises()
    errors.entries = [
      {
        id: '4',
        category: 'other',
        operation: 'speech',
        createdAt: '2026-01-01T12:00:00Z',
      },
    ]
    await flushPromises()
    const group = portal.querySelector<HTMLElement>(
      '[data-scope="toast"][data-part="group"]',
    )!
    const edges = () => [
      group.style.getPropertyValue('bottom'),
      group.style.getPropertyValue('inset-inline-end'),
    ]
    // Ark keeps its safe-area wrappers; the offsets are padding plus taskbar inset.
    expect(edges()[0]).toContain(' 60px)')
    expect(edges()[1]).toContain('(12px ')
    // The taskbar moves to the right edge; resizing re-measures.
    screenGeometry.availHeight = 768
    screenGeometry.availWidth = 962
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(edges()[0]).toContain(' 12px)')
    expect(edges()[1]).toContain('(74px ')
  } finally {
    restore.forEach((undo) => undo())
  }
})

it('picks the toast corner away from the messenger and keeps a visible stack together', async () => {
  bridgeWindow.ElectronSessionErrors = {
    read: vi.fn(async () => ({ entries: [], revision: 0 })),
  } as any
  const portal = document.createElement('div')
  const messenger = document.createElement('div')
  messenger.dataset.vStep = 'messenger-window'
  // jsdom's window is 1024 wide; no work-area geometry means a bottom taskbar.
  let messengerLeft = 600
  messenger.getBoundingClientRect = () =>
    ({
      left: messengerLeft,
      right: messengerLeft + 400,
      top: 500,
      bottom: 700,
    }) as DOMRect
  document.body.append(portal, messenger)
  const wrapper = mount(
    compile('features/session-errors/NvSessionErrorToasts.vue'),
    {
      global: {
        provide: {
          theme: ui.themes.get('dark'),
          'session-error-overlay': Vue.ref(portal),
          [ui.PORTAL_TARGET]: document.body,
        },
      },
    },
  )
  wrappers.push(wrapper)
  await flushPromises()
  const report = async (id: number) => {
    errors.entries = [
      ...errors.entries,
      {
        id: String(id),
        category: 'other',
        operation: 'speech',
        createdAt: '2026-01-01T12:00:00Z',
      },
    ]
    await flushPromises()
  }
  const group = () => {
    const groups = portal.querySelectorAll<HTMLElement>(
      '[data-scope="toast"][data-part="group"]',
    )
    expect(groups).toHaveLength(1)
    return groups[0]
  }
  const shown = () =>
    [...group().querySelectorAll<HTMLElement>('[data-part="root"]')].map(
      (root) => [root.id, root.dataset.placement],
    )
  // Messenger right of the midpoint: bottom-left corner, still capped at three.
  for (let id = 1; id <= 4; id++) await report(id)
  expect(group().dataset.placement).toBe('bottom-start')
  expect(shown()).toEqual(
    [4, 3, 2].map((id) => [`toast:session-error-${id}`, 'bottom-start']),
  )
  // A messenger that does not reach the visible stack leaves it where it is.
  messengerLeft = 100
  await report(5)
  expect(group().dataset.placement).toBe('bottom-start')
  expect(shown().map(([id]) => id)).toEqual(
    [5, 4, 3].map((id) => `toast:session-error-${id}`),
  )
  // Once the stack is gone, the next toast takes the new corner.
  errors.entries = []
  await flushPromises()
  await report(6)
  expect(group().dataset.placement).toBe('bottom-end')
  expect(shown()).toEqual([['toast:session-error-6', 'bottom-end']])
  const root = document.getElementById('toast:session-error-6')!
  expect(root.classList.contains('hitbox')).toBe(true)
  expect(root.hasAttribute('data-overlap')).toBe(true)
  expect(root.querySelector('[aria-label="Copy error"]')).not.toBeNull()
  expect(
    root.querySelector('[aria-label="Dismiss notification"]'),
  ).not.toBeNull()
  // The restarted machine still drives the stack and its cap.
  for (let id = 7; id <= 9; id++) await report(id)
  expect(shown().map(([id]) => id)).toEqual(
    [9, 8, 7].map((id) => `toast:session-error-${id}`),
  )
  const roots = group().querySelectorAll<HTMLElement>('[data-part="root"]')
  expect(roots[0].hasAttribute('data-first')).toBe(true)
  expect(roots[1].style.getPropertyValue('--index')).toBe('1')
})

it('moves a visible stack away from a messenger or panel that reaches it, keeping order and remaining time', async () => {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'Date',
    ],
  })
  // jsdom's window is 1024x768 with no taskbar: the toasts use the bottom edge.
  const place = (left: number, top: number, width: number, height: number) =>
    ({ left, top, right: left + width, bottom: top + height }) as DOMRect
  const rects = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: HTMLElement) {
      if (this.matches('[data-scope="toast"][data-part="root"]'))
        return this.dataset.placement?.endsWith('end')
          ? place(628, 600, 384, 156)
          : place(12, 600, 384, 156)
      return place(0, 0, 0, 0)
    })
  try {
    bridgeWindow.ElectronSessionErrors = {
      read: vi.fn(async () => ({ entries: [], revision: 0 })),
    } as any
    const portal = document.createElement('div')
    const messengerElement = document.createElement('div')
    messengerElement.dataset.vStep = 'messenger-window'
    let messengerRect = place(100, 100, 400, 200)
    messengerElement.getBoundingClientRect = () => messengerRect
    const panelElement = document.createElement('div')
    panelElement.setAttribute('aria-label', 'Messenger panel')
    let panelRect = place(0, 0, 0, 0)
    panelElement.getBoundingClientRect = () => panelRect
    document.body.append(portal, messengerElement, panelElement)
    const messenger = { moved: Vue.ref(0), isViewShown: Vue.ref(false) }
    const wrapper = mount(
      compile('features/session-errors/NvSessionErrorToasts.vue'),
      {
        global: {
          provide: {
            theme: ui.themes.get('dark'),
            'session-error-overlay': Vue.ref(portal),
            [ui.PORTAL_TARGET]: document.body,
            messenger,
          },
        },
      },
    )
    wrappers.push(wrapper)
    await flushPromises()
    const report = async (id: number) => {
      errors.entries = [
        ...errors.entries,
        {
          id: String(id),
          category: 'other',
          operation: 'speech',
          createdAt: '2026-01-01T12:00:00Z',
        },
      ]
      await flushPromises()
    }
    const group = () => {
      const groups = portal.querySelectorAll<HTMLElement>(
        '[data-scope="toast"][data-part="group"]',
      )
      expect(groups).toHaveLength(1)
      return groups[0]
    }
    const stack = () =>
      [...group().querySelectorAll<HTMLElement>('[data-part="root"]')].map(
        (root) => [root.id, root.style.getPropertyValue('--duration')],
      )
    const drag = async (rect: DOMRect) => {
      messengerRect = rect
      messenger.moved.value++
      await flushPromises()
      // Past the drag throttle, so a trailing check runs too.
      vi.advanceTimersByTime(100)
      await flushPromises()
    }
    // Messenger in the top-left: toasts in the bottom-right corner.
    await report(1)
    vi.advanceTimersByTime(1000)
    await report(2)
    vi.advanceTimersByTime(1000)
    await report(3)
    vi.advanceTimersByTime(1000)
    expect(group().dataset.placement).toBe('bottom-end')
    expect(stack()).toEqual([
      ['toast:session-error-3', '8000ms'],
      ['toast:session-error-2', '8000ms'],
      ['toast:session-error-1', '8000ms'],
    ])
    // Dragged onto the stack: the whole stack moves to the opposite corner,
    // same toasts and order, each with the time it had left.
    await drag(place(560, 520, 400, 200))
    expect(group().dataset.placement).toBe('bottom-start')
    expect(stack()).toEqual([
      ['toast:session-error-3', '7000ms'],
      ['toast:session-error-2', '6000ms'],
      ['toast:session-error-1', '5000ms'],
    ])
    expect(errors.entries).toHaveLength(3)
    // Dragged back and forth across the middle without reaching the stack: it
    // is neither moved nor re-created (same durations), even though the
    // messenger's center ends up left of the midpoint.
    for (const left of [330, 290, 340, 312, 300])
      await drag(place(left, 100, 400, 200))
    expect(group().dataset.placement).toBe('bottom-start')
    expect(stack()).toEqual([
      ['toast:session-error-3', '7000ms'],
      ['toast:session-error-2', '6000ms'],
      ['toast:session-error-1', '5000ms'],
    ])
    // The carried toasts still expire on their original schedule.
    vi.advanceTimersByTime(5000 - 500 + 400)
    await flushPromises()
    expect(stack().map(([id]) => id)).toEqual([
      'toast:session-error-3',
      'toast:session-error-2',
    ])
    // A panel opening over the stack moves it too, once the panel has settled.
    panelRect = place(0, 360, 420, 400)
    messenger.isViewShown.value = true
    await flushPromises()
    vi.advanceTimersByTime(320)
    await flushPromises()
    expect(group().dataset.placement).toBe('bottom-end')
    expect(stack().map(([id]) => id)).toEqual([
      'toast:session-error-3',
      'toast:session-error-2',
    ])
    // New toasts join the moved stack and the cap still holds at three.
    await report(4)
    await report(5)
    expect(group().dataset.placement).toBe('bottom-end')
    expect(stack().map(([id]) => id)).toEqual(
      [5, 4, 3].map((id) => `toast:session-error-${id}`),
    )
    expect(errors.entries).toHaveLength(5)
  } finally {
    rects.mockRestore()
    vi.useRealTimers()
  }
})

it('restores main-process session history on renderer reload without replaying toasts or echoing an old snapshot to main', async () => {
  const entry = {
    id: '12',
    category: 'connection',
    operation: 'speech',
    createdAt: '2026-01-01T12:00:00Z',
  }
  bridgeWindow.ElectronSessionErrors = {
    read: vi.fn(async () => ({
      entries: [entry],
      revision: 12,
    })),
  } as any
  const patch = vi.spyOn(errors, '$patch')
  const portal = document.createElement('div')
  document.body.append(portal)
  const wrapper = mount(
    compile('features/session-errors/NvSessionErrorToasts.vue'),
    {
      global: {
        provide: {
          theme: ui.themes.get('dark'),
          'session-error-overlay': Vue.ref(portal),
          [ui.PORTAL_TARGET]: document.body,
        },
      },
    },
  )
  wrappers.push(wrapper)
  await flushPromises()
  expect(errors.entries).toEqual([entry])
  expect(
    document.querySelector('[data-scope="toast"][data-part="root"]'),
  ).toBeNull()
  expect(patch).not.toHaveBeenCalled()
})

it('lists session errors as safe cards in the errors dialog, newest first', async () => {
  const entries = [
    ...['speech', 'speech-recognition', 'translation', 'provider'].map(
      (operation, index) => ({
        id: String(index),
        category: 'subscription',
        operation,
        provider: futureEngineId,
        createdAt: '2026-01-01T12:00:00Z',
      }),
    ),
    ...[
      'unregistered-plugin',
      'https://private.example/token',
      'private credential',
    ].map((provider, index) => ({
      id: `unknown-${index}`,
      category: 'other',
      operation: 'translation',
      provider,
      createdAt: '2026-01-01T12:00:00Z',
    })),
  ]
  for (const entry of entries)
    reportProviderError(
      { status: entry.category === 'subscription' ? 402 : 403 },
      entry.operation,
      entry.provider,
    )
  bridgeWindow.ElectronSessionErrors = {
    clear: vi.fn(async () => {
      errors.entries = []
    }),
  } as any
  const dialog = render(compile('teams/messenger/views/NvErrors.vue'))
  const cards = () => [
    ...document.querySelectorAll('[data-session-error-card]'),
  ]
  expect(cards()).toHaveLength(entries.length)
  const rows = cards().map((card) => card.textContent)
  // Newest first: the last reported entry renders on top.
  expect(rows[0]).toContain('The provider could not complete this operation.')
  expect(rows.at(-1)).toContain('Speech · Future Voice Plugin')
  expect(rows.find((row) => row?.includes('Speech recognition'))).toContain(
    'Future Recognition Plugin',
  )
  expect(rows.find((row) => row?.includes('Translation ·'))).toContain(
    'Future Translation Plugin',
  )
  expect(document.body.textContent).toContain(
    'Check your provider subscription, billing or available credits.',
  )
  expect(document.body.textContent).not.toContain(futureEngineId)
  expect(document.body.textContent).not.toMatch(/unregistered-plugin|private/)
  const clear = [...document.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('Clear errors'),
  )
  clear!.click()
  await flushPromises()
  expect(bridgeWindow.ElectronSessionErrors.clear).toHaveBeenCalledOnce()
  expect(dialog.emitted('close')).toHaveLength(1)
  expect(cards()).toHaveLength(0)
  expect(document.body.textContent).toContain('No errors in this session.')
})
it('closes one error card at a time through main and copies a safe error summary', async () => {
  errors.entries = [
    {
      id: '1',
      category: 'connection',
      operation: 'speech',
      provider: futureEngineId,
      createdAt: '2026-01-01T12:00:00Z',
    },
    {
      id: '2',
      category: 'subscription',
      operation: 'translation',
      provider: 'https://private.example/token',
      message: 'Your API key is invalid or has expired.',
      createdAt: '2026-01-01T12:00:00Z',
    },
  ]
  bridgeWindow.ElectronSessionErrors = {
    remove: vi.fn(async (id: string) => {
      errors.entries = errors.entries.filter((entry) => entry.id !== id)
    }),
  } as any
  render(compile('teams/messenger/views/NvErrors.vue'))
  const cards = () => [
    ...document.querySelectorAll<HTMLElement>('[data-session-error-card]'),
  ]
  const connection = cards().find((card) =>
    card.textContent?.includes('Speech · Future Voice Plugin'),
  )!
  connection
    .querySelector<HTMLButtonElement>('[aria-label="Copy error"]')!
    .click()
  await flushPromises()
  const copied =
    imports['@/utils/text'].copyTextToClipboard.mock.calls.at(-1)[0]
  expect(copied.split(/\n/).slice(0, 2)).toEqual([
    'Speech · Future Voice Plugin',
    'Could not connect. Check your connection and try again.',
  ])
  expect(copied).not.toContain(futureEngineId)
  // The card's button confirms the copy like the toast's does.
  expect(connection.querySelector('[aria-label="Copied"]')).not.toBeNull()
  expect(connection.querySelector('[aria-label="Copy error"]')).toBeNull()
  connection
    .querySelector<HTMLButtonElement>('[aria-label="Close error"]')!
    .click()
  await flushPromises()
  expect(bridgeWindow.ElectronSessionErrors.remove).toHaveBeenCalledWith('1')
  expect(cards()).toHaveLength(1)
  expect(cards()[0].textContent).toContain('Translation')
  expect(cards()[0].textContent).toContain(
    'Your API key is invalid or has expired.',
  )
  expect(document.body.textContent).not.toContain('private')
})
it('opens the errors dialog from the error-history action', async () => {
  const navigateTo = vi.fn(async () => {})
  const wrapper = mount(compile('features/session-errors/NvErrorHistory.vue'), {
    attachTo: document.body,
    global: {
      provide: {
        theme: ui.themes.get('dark'),
        [ui.PORTAL_TARGET]: document.body,
        messenger: { navigateTo, isViewShown: Vue.ref(false) },
      },
    },
  })
  wrappers.push(wrapper)
  await wrapper.get('[aria-label="Error history"]').trigger('click')
  expect(navigateTo).toHaveBeenCalledWith({ name: 'errors' })
})
it('shows the error-history action only while errors exist, independently of developer mode', async () => {
  bridgeWindow.ElectronMessengerWindow = { openDevTools: vi.fn() } as any
  const wrapper = render(
    compile('teams/messenger/components/NvMessengerHandleBar.vue'),
  )
  expect(wrapper.find('[aria-label="Error history"]').exists()).toBe(false)
  errors.entries = [
    {
      id: '1',
      category: 'other',
      operation: 'speech',
      createdAt: '2026-01-01T12:00:00Z',
    },
  ]
  await Vue.nextTick()
  expect(wrapper.find('[aria-label="Error history"]').exists()).toBe(true)
  settings.debugMode = true
  await Vue.nextTick()
  expect(wrapper.find('[aria-label="Error history"]').exists()).toBe(true)
  // Closing or clearing every error hides the action.
  errors.entries = []
  await Vue.nextTick()
  expect(wrapper.find('[aria-label="Error history"]').exists()).toBe(false)
})
it('records errors without toasts while error notifications are off and never replays them', async () => {
  bridgeWindow.ElectronSessionErrors = {
    read: vi.fn(async () => ({ entries: [], revision: 0 })),
  } as any
  bridgeWindow.ElectronMessengerWindow = { openDevTools: vi.fn() } as any
  const portal = document.createElement('div')
  document.body.append(portal)
  const wrapper = mount(
    compile('features/session-errors/NvSessionErrorToasts.vue'),
    {
      global: {
        provide: {
          theme: ui.themes.get('dark'),
          'session-error-overlay': Vue.ref(portal),
          [ui.PORTAL_TARGET]: document.body,
        },
      },
    },
  )
  wrappers.push(wrapper)
  await flushPromises()
  const report = (id: number) => {
    errors.entries = [
      ...errors.entries,
      {
        id: String(id),
        category: 'connection',
        operation: 'speech',
        provider: futureEngineId,
        createdAt: '2026-01-01T12:00:00Z',
      },
    ]
  }
  const openToasts = () =>
    [
      ...portal.querySelectorAll<HTMLElement>(
        '[data-scope="toast"][data-part="root"][data-state="open"]',
      ),
    ].map((root) => root.id)
  report(1)
  await flushPromises()
  expect(openToasts()).toEqual(['toast:session-error-1'])
  // Turning notifications off dismisses the visible toast but keeps its history.
  settings.enableErrorNotifications = false
  await flushPromises()
  expect(openToasts()).toEqual([])
  expect(errors.entries.map((entry) => entry.id)).toEqual(['1'])
  // A new error while off is recorded without a toast.
  report(2)
  await flushPromises()
  expect(openToasts()).toEqual([])
  expect(errors.entries.map((entry) => entry.id)).toEqual(['1', '2'])
  // The Errors dialog and the handle-bar action still list every error.
  render(compile('teams/messenger/views/NvErrors.vue'))
  expect(document.querySelectorAll('[data-session-error-card]')).toHaveLength(2)
  const handleBar = render(
    compile('teams/messenger/components/NvMessengerHandleBar.vue'),
  )
  expect(handleBar.find('[aria-label="Error history"]').exists()).toBe(true)
  // Turning notifications back on does not replay errors from while they were off.
  settings.enableErrorNotifications = true
  await flushPromises()
  expect(openToasts()).toEqual([])
  report(3)
  await flushPromises()
  expect(openToasts()).toEqual(['toast:session-error-3'])
  // An error queued just before notifications are turned off never shows.
  report(4)
  settings.enableErrorNotifications = false
  await flushPromises()
  expect(openToasts()).toEqual([])
  expect(errors.entries.map((entry) => entry.id)).toEqual(['1', '2', '3', '4'])
})
