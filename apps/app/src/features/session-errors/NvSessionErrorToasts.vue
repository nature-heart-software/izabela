<template>
  <Teleport v-if="portal" :to="portal">
    <!-- Ark places the group and drives every toast's position, stacking and enter/exit through CSS variables.
         Toaster renders only the placement it was set up with, so a new corner remounts it. -->
    <Toaster :key="placement" :toaster="toaster" data-session-error-toasts>
      <template #default="toast">
        <Toast.Root
          :class="[hitboxClass, toastClass]"
          @transitionend.self="markSettled"
        >
          <!-- Collapsed siblings take the front toast's height; clip so taller ones stay behind it. -->
          <NvAlert
            type="error"
            :class="css({ height: '100%', overflow: 'hidden' })"
          >
            <NvGroup align="start" justify="between" noWrap>
              <NvStack
                :class="css({ flex: '1 1 0% !important', minWidth: '0' })"
              >
                <Toast.Title as-child
                  ><NvText>{{ toast.title }}</NvText></Toast.Title
                >
                <Toast.Description as-child
                  ><NvStack>
                    <NvText>{{ toast.description }}</NvText>
                    <NvText type="caption"
                      ><time :datetime="toast.meta?.createdAt">{{
                        formatSessionErrorTime(toast.meta?.createdAt)
                      }}</time></NvText
                    >
                  </NvStack></Toast.Description
                >
              </NvStack>
              <NvGroup :class="css({ flexShrink: 0 })" noWrap>
                <NvTooltip>
                  <NvText>{{
                    copied.has(toast.id) ? 'Copied' : 'Copy error'
                  }}</NvText>
                  <template #reference>
                    <NvButton
                      :icon-name="copied.has(toast.id) ? 'check' : 'copy'"
                      size="sm"
                      :aria-label="
                        copied.has(toast.id) ? 'Copied' : 'Copy error'
                      "
                      @click="copy(toast.id, toast.meta?.error)"
                    />
                  </template>
                </NvTooltip>
                <NvTooltip>
                  <NvText>Dismiss notification</NvText>
                  <template #reference>
                    <Toast.CloseTrigger as-child
                      ><NvButton
                        icon-name="times"
                        size="sm"
                        aria-label="Dismiss notification"
                    /></Toast.CloseTrigger>
                  </template>
                </NvTooltip>
              </NvGroup>
            </NvGroup>
          </NvAlert>
        </Toast.Root>
      </template>
    </Toaster>
  </Teleport>
</template>
<script setup lang="ts">
import {
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
  type Ref,
} from 'vue'
import { Toast, Toaster, createToaster } from '@ark-ui/vue'
import throttle from 'lodash/throttle'
import {
  NvAlert,
  NvButton,
  NvGroup,
  NvStack,
  NvText,
  NvTooltip,
  tokens,
} from '@packages/ui'
import { css } from '@/styled-system/css'
import { hitboxClass } from '@/modules/vue-hitboxes'
import { useSessionErrorsStore } from './store'
import { useSettingsStore } from '@/features/settings/store'
import {
  describeSessionError,
  formatSessionErrorForClipboard,
  formatSessionErrorTime,
} from './format'
import { copyTextToClipboard } from '@/utils/text'
import {
  getToastCorner,
  getWorkAreaInsets,
  rectsOverlap,
  type ToastCorner,
} from '@/utils/work-area'
import { MESSENGER_EDGE_PADDING } from '@/teams/messenger/consts'
import type { SessionError } from './store'
// A transformed panel container would reanchor the viewport-fixed toast group.
const portal = inject<Ref<HTMLElement | undefined>>('session-error-overlay')
// NvMessenger bumps `moved` while it is dragged; `isViewShown` follows its panel.
const messenger = inject<{
  moved?: Ref<number>
  isViewShown?: Ref<boolean>
}>('messenger', {})
const store = useSessionErrorsStore()
const settings = useSettingsStore()
const rectsOf = (selector: string) =>
  [...document.querySelectorAll(selector)].map((element) =>
    element.getBoundingClientRect(),
  )
const messengerRects = () => [
  ...rectsOf('[data-v-step="messenger-window"]'),
  ...rectsOf('[aria-label="Messenger panel"]'),
]
// On the taskbar's edge, away from the messenger and its open panel.
function toastCorner() {
  return getToastCorner(
    getWorkAreaInsets(window),
    { width: window.innerWidth, height: window.innerHeight },
    messengerRects(),
  )
}
const placement = ref<ToastCorner>(toastCorner())
// The overlay covers the whole display: keep toasts clear of the taskbar, as far from it as the messenger keeps from edges.
function edgeOffsets() {
  const insets = getWorkAreaInsets(window)
  const offset = (inset: number) => `${inset + MESSENGER_EDGE_PADDING}px`
  return {
    top: offset(insets.top),
    right: offset(insets.right),
    bottom: offset(insets.bottom),
    left: offset(insets.left),
  }
}
// Ark UI's default toast showcase: a stack that collapses until hovered.
const toaster = createToaster({
  placement: placement.value,
  max: 3,
  overlap: true,
  gap: tokens.spacing['3'],
  offsets: edgeOffsets(),
})
// zag merges this into the group context, which re-renders the group's placement style.
const updateOffsets = () =>
  toaster.machine.setContext({ offsets: edgeOffsets() })
// Ark UI's toast styling for zag's placement variables (@ark-ui/vue@3.14.0 .storybook/styles/toast.css).
const toastClass = css({
  width: '384px',
  maxWidth: 'calc(100vw - 24px)',
  translate: 'var(--x) var(--y)',
  scale: 'var(--scale)',
  zIndex: 'var(--z-index)',
  height: 'var(--height)',
  opacity: 'var(--opacity)',
  willChange: 'translate, opacity, scale',
  transition:
    'translate 400ms, scale 400ms, opacity 400ms, height 400ms, box-shadow 200ms',
  transitionTimingFunction: 'cubic-bezier(0.21, 1.02, 0.73, 1)',
  '&[data-state=closed]': {
    transition: 'translate 400ms, scale 400ms, opacity 200ms',
    transitionTimingFunction: 'cubic-bezier(0.06, 0.71, 0.55, 1)',
  },
})
// Hitboxes re-measure on attribute changes, and a finished slide changes none: mark it so Copy/Dismiss stay clickable.
function markSettled(event: TransitionEvent) {
  const root = event.currentTarget as HTMLElement
  root.dataset.settled = String(event.timeStamp)
}
const seen = new Set(store.entries.map((error) => error.id))
const copied = reactive(new Set<string>())
const copiedTimers = new Map<string, ReturnType<typeof setTimeout>>()
async function copy(toastId: string, error?: SessionError) {
  if (!error) return
  await copyTextToClipboard(formatSessionErrorForClipboard(error))
  copied.add(toastId)
  clearTimeout(copiedTimers.get(toastId))
  copiedTimers.set(
    toastId,
    setTimeout(() => {
      copied.delete(toastId)
      copiedTimers.delete(toastId)
    }, 2000),
  )
}
let disposed = false
// Lets the 400ms closed-state slide finish before Ark unmounts a toast.
const removeDelay = 400
const stackRects = () =>
  rectsOf(
    `[id="toast-group:${placement.value}"] [data-part="root"][data-state="open"]`,
  )
// The visible toasts, oldest first, each with the time it has left (zag
// subtracts the elapsed time from `remaining` only when a toast pauses).
function carryToasts() {
  return toaster
    .getToastsByPlacement(placement.value)
    .flatMap((toast) => {
      const state = toast.getState()
      const { id, title, description, meta, remaining, createdAt } =
        state.context
      if (!state.hasTag('visible')) return []
      const left = state.hasTag('paused')
        ? remaining
        : remaining - (Date.now() - createdAt)
      return left > 0
        ? [
            {
              id,
              type: 'error' as const,
              title,
              description,
              meta,
              duration: left,
            },
          ]
        : []
    })
    .reverse()
}
// zag tracks one live placement, and Ark's Toaster renders only the one it was
// set up with: a new corner re-creates the stack there, with its order and
// remaining times, so it slides in from its new edge.
async function settleCorner() {
  if (disposed) return
  const corner = toastCorner()
  if (corner === placement.value) return
  // Hysteresis: a stack only moves once the messenger or its panel reaches it,
  // so a messenger near the middle of the screen never makes it flip back and forth.
  if (
    toaster.getCount() &&
    !rectsOverlap(messengerRects(), stackRects(), MESSENGER_EDGE_PADDING)
  )
    return
  const carried = carryToasts()
  toaster.remove()
  toaster.machine.setContext({ placement: corner })
  placement.value = corner
  // The remount stops and restarts the emptied machine; add toasts after it.
  await nextTick()
  if (disposed) return
  carried.forEach((toast) => toaster.create({ ...toast, removeDelay }))
}
async function present(error: SessionError) {
  // Closed, notifications turned off, or cleared while queued (history no longer has it).
  const stale = () =>
    disposed ||
    !settings.enableErrorNotifications ||
    !store.entries.some((entry) => entry.id === error.id)
  if (stale()) return
  // A moved taskbar fires no window event; pick it up with the next toast.
  updateOffsets()
  await settleCorner()
  if (stale()) return
  // Keep new failures visible during a burst without discarding session history.
  if (toaster.getCount() >= 3) {
    const oldest = toaster.getToastsByPlacement(placement.value).at(-1)
    if (oldest) toaster.remove(oldest.id)
  }
  const { title, message } = describeSessionError(error)
  toaster.create({
    id: `session-error-${error.id}`,
    type: 'error',
    title,
    description: message,
    meta: { createdAt: error.createdAt, error },
    duration: 8000,
    removeDelay,
  })
}
// One at a time, so a burst never races a corner switch or a moving stack.
let queue = Promise.resolve()
function enqueue(task: () => Promise<void>) {
  queue = queue
    .then(task)
    // One broken toast must not block the ones queued after it.
    .catch((reason) => console.error(reason))
}
watch(
  () => store.entries,
  (entries) => {
    if (!entries.length) toaster.remove()
    for (const error of entries) {
      if (seen.has(error.id)) continue
      seen.add(error.id)
      // Errors that arrive while notifications are off stay in history only,
      // so turning them back on never replays them.
      if (settings.enableErrorNotifications) enqueue(() => present(error))
    }
  },
  { flush: 'sync' },
)
watch(
  () => settings.enableErrorNotifications,
  (enabled) => {
    if (!enabled) toaster.remove()
  },
)
// Follow the messenger while toasts are visible: during a drag, at its end and
// when its panel opens or closes (checked again once the panel has animated in).
const followMessenger = throttle(() => {
  if (toaster.getCount()) enqueue(settleCorner)
}, 100)
const panelSettleDelay = 320
let panelTimer: ReturnType<typeof setTimeout> | undefined
watch(() => messenger.moved?.value, followMessenger)
watch(
  () => messenger.isViewShown?.value,
  () => {
    followMessenger()
    clearTimeout(panelTimer)
    panelTimer = setTimeout(followMessenger, panelSettleDelay)
  },
)
function onResize() {
  updateOffsets()
  followMessenger()
}
onMounted(async () => {
  // Resizes cover page zoom and moves to a display of another size.
  window.addEventListener('resize', onResize)
  await store.$whenReady()
  const snapshot = await window.ElectronSessionErrors.read()
  if (disposed) return
  // A renderer reload restores history, not expired notifications. Never overwrite a newer live update.
  snapshot.entries.forEach((error) => seen.add(error.id))
  if (snapshot.revision >= store.revision) {
    // Hydration is local: $patch is a shared IPC write and could roll main back.
    store.entries = snapshot.entries
    store.revision = snapshot.revision
  }
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('resize', onResize)
  followMessenger.cancel()
  clearTimeout(panelTimer)
  copiedTimers.forEach((timer) => clearTimeout(timer))
  toaster.remove()
})
</script>
