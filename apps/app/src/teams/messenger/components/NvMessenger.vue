<template>
  <div class="messengerWrapper">
    <NvHitbox
      id="moveable"
      ref="moveableTarget"
      :class="css({ display: 'inline-flex' })"
    >
      <Popover.RootProvider :value="popover">
        <Popover.Anchor id="messenger-panel-anchor" as-child>
          <NvCard
            variant="transparent"
            ref="messenger"
            class="messenger"
            :class="
              css({
                borderRadius: 'md',
                display: 'grid',
                padding: '4',
                gap: '4',
                gridTemplateRows: 'none',
                width: '768px',
              })
            "
            data-v-step="messenger-window"
          >
            <!-- Top -->
            <NvGroup :spacing="4">
              <NvMessengerLinksBar />
              <NvGroup :spacing="4" :class="css({ flex: '1 1 0% !important' })">
                <div
                  class="moveable-handle"
                  @pointerdown.capture="onHandlePointerDown"
                  :class="
                    css({ cursor: 'all-scroll', flex: '1 1 0% !important' })
                  "
                >
                  <NvMessengerHandleBar />
                </div>
                <NvMessengerNavigationBar />
              </NvGroup>
            </NvGroup>

            <!-- Middle -->
            <NvGroup :spacing="4" justify="between">
              <NvMessengerAudioBar />
              <NvMessengerMessageBar />
            </NvGroup>

            <!-- Bottom -->
            <NvGroup :spacing="4" grow>
              <NvMessengerInputBar />
            </NvGroup>
          </NvCard>
        </Popover.Anchor>
        <Teleport v-if="routerOverlay" :to="routerOverlay">
          <Popover.Positioner>
            <Transition
              name="messenger-panel"
              :duration="{ enter: 300, leave: 250 }"
              @after-leave="resetRoute"
            >
              <Popover.Content
                v-show="popover.open"
                :hidden="false"
                aria-label="Messenger panel"
              >
                <RouterView @close="closePanel" />
              </Popover.Content>
            </Transition>
          </Popover.Positioner>
        </Teleport>
      </Popover.RootProvider>
    </NvHitbox>
    <Moveable
      ref="moveable"
      :bounds="{
        left: MESSENGER_EDGE_PADDING,
        right: viewport.width - MESSENGER_EDGE_PADDING,
        top: MESSENGER_EDGE_PADDING,
        bottom: viewport.height - MESSENGER_EDGE_PADDING,
      }"
      :dragTarget="document.querySelector('.moveable-handle')"
      :draggable="true"
      :elementGuidelines="[document.querySelector('body')]"
      :preventClickEventOnDrag="false"
      :resizable="false"
      :rotatable="false"
      :scalable="false"
      :snapDirections="{
        center: true,
        middle: true,
      }"
      :snapThreshold="16"
      :snappable="true"
      :verticalGuidelines="[viewport.width / 2]"
      :className="css({ opacity: 0 })"
      target="#moveable"
      @dragStart="onDragStart"
      @drag="onDrag"
      @dragEnd="onDragEnd"
    />
    <NvSessionErrorToasts />
  </div>
</template>
<script lang="ts" setup>
import { css } from '@/styled-system/css'
import {
  ComponentPublicInstance,
  computed,
  onMounted,
  onBeforeUnmount,
  provide,
  ref,
  type Ref,
  watch,
  inject,
} from 'vue'
import Moveable from 'vue3-moveable'
import { NvCard, NvGroup, tokens } from '@packages/ui'
import {
  type RouteLocationRaw,
  isNavigationFailure,
  NavigationFailureType,
  useRouter,
} from 'vue-router'
import NvHitbox from '@/modules/vue-hitboxes/NvHitbox.vue'
import { useMessengerStore } from '@/teams/messenger/store'
import NvMessengerInputBar from '@/teams/messenger/components/NvMessengerInputBar.vue'
import NvMessengerAudioBar from '@/teams/messenger/components/NvMessengerAudioBar.vue'
import NvMessengerMessageBar from '@/teams/messenger/components/NvMessengerMessageBar.vue'
import NvMessengerLinksBar from '@/teams/messenger/components/NvMessengerLinksBar.vue'
import NvMessengerHandleBar from '@/teams/messenger/components/NvMessengerHandleBar.vue'
import NvMessengerNavigationBar from '@/teams/messenger/components/NvMessengerNavigationBar.vue'
import debounce from 'lodash/debounce'
import { useElementSize, useEventListener, useWindowSize } from '@vueuse/core'
import throttle from 'lodash/throttle'
import { isGameOverlay } from '@/consts.ts'
import { MESSENGER_EDGE_PADDING } from '@/teams/messenger/consts'
import { Popover, usePopover } from '@ark-ui/vue'
import { getTabStops } from '@/utils/focus'
import NvSessionErrorToasts from '@/features/session-errors/NvSessionErrorToasts.vue'
import { updateHitboxes } from '@/modules/vue-hitboxes'

const routerOverlay = inject<Ref<HTMLElement | undefined>>('router-overlay')
// import gsap from 'gsap'
// const messengerWindowStore = useMessengerWindowStore()
const messengerStore = useMessengerStore()
const props = defineProps({
  width: {
    type: Number,
    default: null,
  },
  minWidth: {
    type: Number,
    default: null,
  },
  maxWidth: {
    type: Number,
    default: null,
  },
  height: {
    type: Number,
    default: null,
  },
  minHeight: {
    type: Number,
    default: null,
  },
  maxHeight: {
    type: Number,
    default: null,
  },
  transform: {
    type: String,
    default: null,
  },
})

const messenger = ref()

const moveable = ref()
const moveableTarget = ref<ComponentPublicInstance>()

const popover = usePopover({
  ids: { anchor: 'messenger-panel-anchor' },
  // Route actions own dismissal; opening starts keyboard navigation at Close.
  initialFocusEl: () =>
    routerOverlay?.value?.querySelector<HTMLElement>(
      '[data-messenger-panel-close]',
    ) || null,
  closeOnEscape: false,
  closeOnInteractOutside: false,
  positioning: {
    placement: 'top-start',
    gutter: tokens.spacing['4'],
    // router-overlay carries the messenger's transform during drag. Floating
    // UI's default layoutShift IntersectionObserver still fires on every moved
    // pixel and rewrites --available-width/--available-height on the positioner,
    // forcing a style recalc across the whole panel subtree every frame.
    // Viewport-edge flip/shift during drag is triggered explicitly at boundaries.
    listeners: {
      ancestorResize: true,
      ancestorScroll: true,
      elementResize: true,
      layoutShift: false,
    },
  },
})
const { document } = window
const router = useRouter()
let navigationId = 0
let pendingNavigation = 0
let hasLeft = true
let disposed = false
const closePanel = () => {
  const wasOpen = popover.value.open
  const routeName = String(router.currentRoute.value.name)
  // The errors button disappears once every error is closed; fall back to Messages.
  const returnTarget =
    document.querySelector<HTMLElement>(
      routeName.startsWith('settings')
        ? '[data-v-step="settings-button"]'
        : routeName === 'errors'
          ? '[data-v-step="errors-button"]'
          : '[data-v-step="messages-button"]',
    ) || document.querySelector<HTMLElement>('[data-v-step="messages-button"]')
  navigationId++
  pendingNavigation = 0
  popover.value.setOpen(false)
  if (wasOpen) returnTarget?.focus({ preventScroll: true })
}

useEventListener(document, 'keydown', (event: KeyboardEvent) => {
  if (
    event.key !== 'Tab' ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    !popover.value.open
  )
    return
  const panel = routerOverlay?.value?.querySelector<HTMLElement>(
    '[aria-label="Messenger panel"]',
  )
  if (!panel) return
  const stops = getTabStops(panel)
  const active = document.activeElement
  const modal = active?.closest('[aria-modal="true"]')
  if (modal && !panel.contains(modal)) return
  // Nested controls own handled keys while focus remains inside. Ark's
  // portalled Tab proxy can already have moved it outside in capture phase.
  if (event.defaultPrevented && panel.contains(active)) return
  const edge = event.shiftKey ? stops[0] : stops.at(-1)
  // A focused content region can have no controls after it (empty History).
  // Let ordinary Tab behavior run inside the panel; intercept only its edges.
  const hasNext =
    active &&
    stops.some(
      (element) =>
        active.compareDocumentPosition(element) &
        (event.shiftKey
          ? Node.DOCUMENT_POSITION_PRECEDING
          : Node.DOCUMENT_POSITION_FOLLOWING),
    )
  if (!panel.contains(active) || active === edge || !hasNext) {
    event.preventDefault()
    const target = (event.shiftKey ? stops.at(-1) : stops[0]) || panel
    target.focus()
  }
})
const resetRoute = () => {
  hasLeft = true
  // Reset only after the panel has fully left, so retained route drafts survive
  // a cancelled close and the next fully closed visit gets a fresh page.
  if (!disposed && !popover.value.open && !pendingNavigation) {
    return router.push({ path: '/' })
  }
}
const navigateTo = async (location: RouteLocationRaw) => {
  if (
    popover.value.open &&
    typeof location === 'object' &&
    'name' in location &&
    router.currentRoute.value.name === location.name
  ) {
    closePanel()
    return
  }
  const requestId = ++navigationId
  pendingNavigation = requestId
  let failure
  try {
    failure = await router.push(location)
  } catch (error) {
    if (pendingNavigation === requestId) pendingNavigation = 0
    if (
      !disposed &&
      requestId === navigationId &&
      hasLeft &&
      !popover.value.open
    ) {
      try {
        await resetRoute()
      } catch {
        // Cleanup must not replace the original navigation error.
      }
    }
    throw error
  } finally {
    if (pendingNavigation === requestId) pendingNavigation = 0
  }
  if (disposed || requestId !== navigationId) return
  if (
    !failure ||
    isNavigationFailure(failure, NavigationFailureType.duplicated)
  ) {
    hasLeft = false
    popover.value.setOpen(true)
  } else if (hasLeft) {
    return resetRoute()
  }
}

const isViewShown = computed(() => popover.value.open)
// Bumped on every drag step and at drag end, so overlays such as the toasts can move out of the way.
const moved = ref(0)
provide('messenger', {
  navigateTo,
  isViewShown,
  moved,
})

const { width: windowWidth, height: windowHeight } = useWindowSize()
// TODO: refactor to use only app dimensions
// Note: Game overlay can only be resized using body for now
const { width: appWidth, height: appHeight } = useElementSize(
  ref(document.getElementById('app')),
)
const viewport = computed(() => ({
  width: isGameOverlay
    ? appWidth.value
    : Math.max(
        windowWidth.value,
        document.documentElement.clientWidth || 0,
        window.innerWidth || 0,
      ),
  height: isGameOverlay
    ? appHeight.value
    : Math.max(
        windowHeight.value,
        document.documentElement.clientHeight || 0,
        window.innerHeight || 0,
      ),
}))
const savePosition = debounce((event: any) => {
  const { width, height, translate, transform } = event

  messengerStore.$patch({
    position: {
      width,
      height,
      translate,
      transform,
    },
  })
}, 1000)

function onHandlePointerDown(event: PointerEvent) {
  if (event.button !== 0 || event.isPrimary === false) return
  const target = event.target
  if (
    target instanceof Element &&
    target.closest(
      'button, a[href], input, select, textarea, [tabindex], [contenteditable]',
    )
  )
    return
  // Moveable prevents the native mouse default and only blurs text fields.
  // Release buttons too when pressing the drag surface, before drag handling.
  const active = document.activeElement
  if (active instanceof HTMLElement && !active.closest('[aria-modal="true"]'))
    active.blur()
}

// The routed panel lives in router-overlay, outside the moveable target. Give
// the overlay the messenger's transform so the panel follows the drag rigidly
// with a compositor-only change. Repositioning the popover instead rewrites
// its CSS custom properties on every pointer move, restyling the whole panel
// subtree each frame. Vertical edge flips during drag also stay compositor-only
// via an overlay Y offset and sync back to Ark on drag end; reposition() only
// runs mid-drag if horizontal shifting is needed.
const OVERFLOW_PADDING = 8
type DragBoundary = {
  startX: number
  startY: number
  anchorLeft: number
  anchorTop: number
  anchorWidth: number
  anchorHeight: number
  panelWidth: number
  panelHeight: number
  startSide: 'top' | 'bottom'
  side: 'top' | 'bottom'
  flipOffsetY: number
  shifted: boolean
}
let isDragging = false
let dragBoundary: DragBoundary | null = null

const setOverlayTransform = (transform: string, skipHitboxUpdate = false) => {
  const overlay = routerOverlay?.value
  if (!overlay || overlay.style.transform === transform) return
  overlay.style.transform = transform
  if (popover.value.open && !isDragging && !skipHitboxUpdate) updateHitboxes()
}
watch(
  () => routerOverlay?.value,
  () => {
    const target = moveableTarget.value?.$el as HTMLElement | undefined
    setOverlayTransform(target?.style.transform || props.transform || '')
  },
  { immediate: true, flush: 'post' },
)

const captureDragBoundary = (
  target?: HTMLElement | null,
): DragBoundary | null => {
  if (!popover.value.open) return null
  const anchorEl = document.getElementById('messenger-panel-anchor')
  const positionerEl = routerOverlay?.value?.querySelector<HTMLElement>(
    '[data-scope="popover"][data-part="positioner"]',
  )
  if (!anchorEl || !positionerEl) return null
  const anchorRect = anchorEl.getBoundingClientRect()
  const panelRect = positionerEl.getBoundingClientRect()
  if (!panelRect.width || !panelRect.height) return null
  const side: 'top' | 'bottom' =
    panelRect.top >= anchorRect.bottom - 1 ? 'bottom' : 'top'
  const shifted = Math.abs(panelRect.left - anchorRect.left) > 1
  const { x: startX, y: startY } = parseTransform(
    target?.style.transform ||
      (moveableTarget.value?.$el as HTMLElement | undefined)?.style.transform ||
      props.transform ||
      null,
  )
  return {
    startX,
    startY,
    anchorLeft: anchorRect.left,
    anchorTop: anchorRect.top,
    anchorWidth: anchorRect.width,
    anchorHeight: anchorRect.height,
    panelWidth: panelRect.width,
    panelHeight: panelRect.height,
    startSide: side,
    side,
    flipOffsetY: 0,
    shifted,
  }
}

const syncPanelTransform = (transform: string) => {
  if (!popover.value.open || !dragBoundary) {
    setOverlayTransform(transform)
    return
  }
  const { x: tx, y: ty } = parseTransform(transform)
  const dx = tx - dragBoundary.startX
  const dy = ty - dragBoundary.startY
  const anchorTop = dragBoundary.anchorTop + dy
  const anchorBottom = anchorTop + dragBoundary.anchorHeight
  const anchorLeft = dragBoundary.anchorLeft + dx
  const { width: vw, height: vh } = viewport.value
  const gutter = tokens.spacing['4']
  const fitsTop =
    anchorTop - gutter - dragBoundary.panelHeight >= OVERFLOW_PADDING
  const fitsBottom =
    anchorBottom + gutter + dragBoundary.panelHeight <= vh - OVERFLOW_PADDING
  const fitsHorizontal =
    anchorLeft >= OVERFLOW_PADDING &&
    anchorLeft + dragBoundary.panelWidth <= vw - OVERFLOW_PADDING
  const desiredSide: 'top' | 'bottom' = fitsTop
    ? 'top'
    : fitsBottom
      ? 'bottom'
      : anchorTop >= vh - anchorBottom
        ? 'top'
        : 'bottom'
  const needsHorizontalShift = !fitsHorizontal
  if (needsHorizontalShift || dragBoundary.shifted) {
    dragBoundary.flipOffsetY = 0
    dragBoundary.side = desiredSide
    dragBoundary.startSide = desiredSide
    dragBoundary.shifted = needsHorizontalShift
    setOverlayTransform(transform)
    popover.value.reposition()
    return
  }
  const flipDeltaY =
    dragBoundary.anchorHeight + dragBoundary.panelHeight + gutter * 2
  const flipOffsetY =
    desiredSide === dragBoundary.startSide
      ? 0
      : desiredSide === 'bottom'
        ? flipDeltaY
        : -flipDeltaY
  dragBoundary.side = desiredSide
  dragBoundary.flipOffsetY = flipOffsetY
  setOverlayTransform(
    flipOffsetY === 0 ? transform : `translate(${tx}px, ${ty + flipOffsetY}px)`,
  )
}

const setDragWillChange = (active: boolean, target?: HTMLElement | null) => {
  const value = active ? 'transform' : ''
  const targetEl =
    target || (moveableTarget.value?.$el as HTMLElement | undefined)
  if (targetEl) targetEl.style.willChange = value
  if (routerOverlay?.value) routerOverlay.value.style.willChange = value
}

const onDragStart = (event: any) => {
  isDragging = true
  setDragWillChange(true, event?.target)
  dragBoundary = captureDragBoundary(event?.target)
}

const onDrag = (event: any) => {
  const { target, transform } = event
  target.style.transform = transform
  syncPanelTransform(transform)
  if (!isGameOverlay) {
    savePosition(event)
  }
  moved.value++
}

const onDragEnd = (event?: any) => {
  const boundary = dragBoundary
  isDragging = false
  dragBoundary = null
  setDragWillChange(false, event?.target)
  const targetEl =
    event?.target || (moveableTarget.value?.$el as HTMLElement | undefined)
  const finalTransform = targetEl?.style.transform
  if (boundary && boundary.flipOffsetY !== 0) {
    const positionerEl = routerOverlay?.value?.querySelector<HTMLElement>(
      '[data-scope="popover"][data-part="positioner"]',
    )
    if (finalTransform) setOverlayTransform(finalTransform, true)
    if (positionerEl) {
      const currentY =
        parseFloat(positionerEl.style.getPropertyValue('--y')) || 0
      positionerEl.style.setProperty(
        '--y',
        `${currentY + boundary.flipOffsetY}px`,
      )
    }
    if (popover.value.open) popover.value.reposition()
  }
  if (popover.value.open) updateHitboxes()
  moved.value++
}
// watch(() => messengerWindowStore.isShown, (isShown) => {
//   console.log(gsap.getProperty(messenger.value, 'y'))
//   if (isShown) {
//     gsap.to(messenger.value, {
//       opacity: 1,
//       duration: 0.2,
//       transition: 'easeOutExpo',
//     })
//   } else {
//     gsap.set(messenger.value, {
//       opacity: 0,
//     })
//   }
// })
const previousWindowSize = ref<{ width: number; height: number }>({
  width: viewport.value.width,
  height: viewport.value.height,
})

function parseTransform(transform: string | null) {
  if (!transform) {
    return { x: 0, y: 0 }
  }
  const translateRegex =
    /translate\((-?\d+(\.\d+)?)(px)?,\s*(-?\d+(\.\d+)?)(px)?\)/
  const match = translateRegex.exec(transform)
  if (match) {
    const x = parseFloat(match[1])
    const y = parseFloat(match[4])
    return { x, y }
  }
  return { x: 0, y: 0 }
}

const { width: moveableTargetWidth, height: moveableTargetHeight } =
  useElementSize(moveableTarget)

let convertScreenPositionTimeout = null

function convertScreenPosition() {
  const { width: previousWindowWidth, height: previousWindowHeight } =
    previousWindowSize.value
  const currentWindowWidth = viewport.value.width
  const currentWindowHeight = viewport.value.height
  if (
    previousWindowWidth !== currentWindowWidth ||
    previousWindowHeight !== currentWindowHeight
  ) {
    const { x: currentXValue, y: currentYValue } = parseTransform(
      props.transform,
    )
    const currentCenteredXValue = currentXValue + moveableTargetWidth.value / 2
    const currentCenteredYValue = currentYValue + moveableTargetHeight.value / 2
    const previousCenteredXPercentage =
      currentCenteredXValue / previousWindowWidth
    const previousCenteredYPercentage =
      currentCenteredYValue / previousWindowHeight
    const newXValue =
      currentWindowWidth * previousCenteredXPercentage -
      moveableTargetWidth.value / 2
    const newYValue =
      currentWindowHeight * previousCenteredYPercentage -
      moveableTargetHeight.value / 2
    if (convertScreenPositionTimeout) clearTimeout(convertScreenPositionTimeout)
    convertScreenPositionTimeout = setTimeout(() => {
      if (moveable.value) {
        moveable.value.request(
          'draggable',
          {
            x: newXValue,
            y: newYValue,
          },
          true,
        )
      }

      previousWindowSize.value = {
        width: currentWindowWidth,
        height: currentWindowHeight,
      }
      convertScreenPositionTimeout = null
    }, 1000)
  }
}

let setGameOverlayMessengerPositionTimeout = null

function setGameOverlayMessengerPosition() {
  const currentWindowWidth = viewport.value.width
  const currentWindowHeight = viewport.value.height
  const newXValue = currentWindowWidth / 2 - moveableTargetWidth.value / 2
  const newYValue = currentWindowHeight - moveableTargetHeight.value
  if (setGameOverlayMessengerPositionTimeout)
    clearTimeout(setGameOverlayMessengerPositionTimeout)
  setGameOverlayMessengerPositionTimeout = setTimeout(() => {
    if (moveable.value) {
      moveable.value.request(
        'draggable',
        {
          x: newXValue,
          y: newYValue,
        },
        true,
      )
    }
    setGameOverlayMessengerPositionTimeout = null
  }, 1000)
}

useEventListener(
  'resize',
  throttle(() => {
    convertScreenPosition()
  }, 500),
)

watch([appWidth, appHeight], () => {
  if (isGameOverlay) {
    setGameOverlayMessengerPosition()
  }
})

let initialPositionTimeout: ReturnType<typeof setTimeout> | undefined
let restoreFocusTimeout: ReturnType<typeof setTimeout> | undefined

onBeforeUnmount(() => {
  disposed = true
  isDragging = false
  dragBoundary = null
  setDragWillChange(false)
  navigationId++
  savePosition.cancel()
  if (convertScreenPositionTimeout) clearTimeout(convertScreenPositionTimeout)
  if (setGameOverlayMessengerPositionTimeout)
    clearTimeout(setGameOverlayMessengerPositionTimeout)
  clearTimeout(initialPositionTimeout)
  clearTimeout(restoreFocusTimeout)
})

onMounted(() => {
  // gsap.set(messenger.value, {
  //   opacity: 0,
  // })
  const moveableTargetEl = moveableTarget.value?.$el as HTMLDivElement | null
  if (moveableTargetEl) {
    if (props.width) moveableTargetEl.style.width = `${props.width}px`
    if (props.minWidth) moveableTargetEl.style.minWidth = `${props.minWidth}px`
    if (props.maxWidth) moveableTargetEl.style.maxWidth = `${props.maxWidth}px`
    if (props.height) moveableTargetEl.style.height = `${props.height}px`
    if (props.minHeight)
      moveableTargetEl.style.minHeight = `${props.minHeight}px`
    if (props.maxHeight)
      moveableTargetEl.style.maxHeight = `${props.maxHeight}px`
    if (props.transform) {
      moveableTargetEl.style.transform = props.transform
      setOverlayTransform(props.transform)
    }
  }
  moveable.value.updateTarget()

  initialPositionTimeout = setTimeout(() => {
    if (!props.transform) {
      const rect = moveableTargetEl?.getBoundingClientRect()
      if (!rect) return
      const { width, height } = rect
      moveable.value.request(
        'draggable',
        {
          x: viewport.value.width / 2 - width / 2,
          y: viewport.value.height - height - 60,
        },
        true,
      )
    }
    /* This fixes focus on focusable elements. Focus won't work unless
     * the window has been dragged once with draggable for some reasons
     * */
    moveable.value.request('draggable', { deltaX: 0, deltaY: -1 }, true)
    restoreFocusTimeout = setTimeout(() => {
      moveable.value.request('draggable', { deltaX: 0, deltaY: 1 }, true)
    }, 1000)
  }, 1000)
})
</script>
<style scoped>
.messenger-panel-enter-active {
  transition: opacity 300ms ease;
}
.messenger-panel-leave-active {
  transition: opacity 250ms ease;
}
.messenger-panel-enter-from,
.messenger-panel-leave-to {
  opacity: 0;
}
</style>
