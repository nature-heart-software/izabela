<template>
  <Teleport v-if="portal" :to="portal">
    <!-- Ark places the group and drives every toast's position, stacking and enter/exit through CSS variables. -->
    <Toaster :toaster="toaster" data-session-error-toasts>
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
  onBeforeUnmount,
  onMounted,
  reactive,
  watch,
  type Ref,
} from 'vue'
import { Toast, Toaster, createToaster } from '@ark-ui/vue'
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
import {
  describeSessionError,
  formatSessionErrorForClipboard,
  formatSessionErrorTime,
} from './format'
import { copyTextToClipboard } from '@/utils/text'
import type { SessionError } from './store'
const portal = inject<Ref<HTMLElement | undefined>>('router-overlay')
const store = useSessionErrorsStore()
const placement = 'bottom-end'
// Ark UI's default toast showcase: a stack that collapses until hovered.
const toaster = createToaster({
  placement,
  max: 3,
  overlap: true,
  gap: tokens.spacing['3'],
  offsets: `${tokens.spacing['3']}px`,
})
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
watch(
  () => store.entries,
  (entries) => {
    if (!entries.length) toaster.remove()
    for (const error of entries) {
      if (seen.has(error.id)) continue
      seen.add(error.id)
      // Keep new failures visible during a burst without discarding session history.
      if (toaster.getCount() >= 3) {
        const oldest = toaster.getToastsByPlacement(placement).at(-1)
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
        // Lets the 400ms closed-state slide finish before Ark unmounts the toast.
        removeDelay: 400,
      })
    }
  },
  { flush: 'sync' },
)
let disposed = false
onMounted(async () => {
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
  copiedTimers.forEach((timer) => clearTimeout(timer))
  toaster.remove()
})
</script>
