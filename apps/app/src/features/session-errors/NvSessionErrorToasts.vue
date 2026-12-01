<template>
  <Teleport v-if="portal" :to="portal">
    <div
      ref="floating"
      :style="floatingStyles"
      :class="[
        hitboxClass,
        box({ width: '384px', maxWidth: 'calc(100vw - 24px)', zIndex: '9999' }),
      ]"
      data-session-error-toasts
    >
      <!-- Ark owns timing/announcements; natural flow lets positioning measure the whole stack, not just its first toast. -->
      <Toaster
        :toaster="toaster"
        :style="{
          position: 'relative',
          inset: 'auto',
          width: '100%',
          gap: `${tokens.spacing['3']}px`,
        }"
      >
        <template #default="toast">
          <Toast.Root
            :class="css({ '&[data-state=closed]': { display: 'none' } })"
            :style="{
              position: 'relative',
              inset: 'auto',
              transform: 'none',
              width: '100%',
            }"
          >
            <NvAlert type="error">
              <NvGroup align="start" justify="between" noWrap>
                <NvStack
                  :class="css({ flex: '1 1 0% !important', minWidth: '0' })"
                >
                  <Toast.Title as-child
                    ><NvText>{{ toast.title }}</NvText></Toast.Title
                  >
                  <Toast.Description as-child
                    ><NvStack>
                      <NvText>{{ toast.meta?.source }}</NvText>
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
    </div>
  </Teleport>
</template>
<script setup lang="ts">
import {
  computed,
  inject,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
  type Ref,
} from 'vue'
import { Toast, Toaster, createToaster } from '@ark-ui/vue'
import { useFloating, autoUpdate, flip, offset, shift } from '@floating-ui/vue'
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
import { box } from '@/styled-system/patterns'
import { hitboxClass } from '@/modules/vue-hitboxes'
import { useSessionErrorsStore } from './store'
import {
  describeSessionError,
  formatSessionErrorForClipboard,
  formatSessionErrorTime,
} from './format'
import { copyTextToClipboard } from '@/utils/text'
import type { SessionError } from './store'
const props = defineProps<{ anchor?: HTMLElement }>()
const portal = inject<Ref<HTMLElement | undefined>>('router-overlay')
const store = useSessionErrorsStore()
const floating = ref<HTMLElement>()
const anchor = computed(() => props.anchor)
const hasToasts = ref(false)
const activeToasts = new Set<string>()
const toaster = createToaster({
  placement: 'top-start',
  max: 3,
  overlap: false,
  gap: tokens.spacing['3'],
})

const { x, y, strategy, isPositioned } = useFloating(anchor, floating, {
  // Above the messenger, horizontally centered on it.
  placement: 'top',
  strategy: 'fixed',
  middleware: [
    offset(tokens.spacing['3']),
    flip({ fallbackPlacements: ['bottom'] }),
    shift({ padding: tokens.spacing['3'] }),
  ],
  whileElementsMounted(reference, floating, update) {
    let cleanup: (() => void) | undefined
    const stop = watch(
      hasToasts,
      (active) => {
        cleanup?.()
        cleanup = active
          ? autoUpdate(reference, floating, update, { animationFrame: true })
          : undefined
      },
      { immediate: true, flush: 'sync' },
    )
    return () => {
      stop()
      cleanup?.()
    }
  },
})
const floatingStyles = computed(() => ({
  position: strategy.value,
  left: `${x.value || 0}px`,
  top: `${y.value || 0}px`,
  visibility: isPositioned.value ? ('visible' as const) : ('hidden' as const),
}))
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
    if (!entries.length) {
      toaster.remove()
      activeToasts.clear()
      hasToasts.value = false
    }
    for (const error of entries) {
      if (seen.has(error.id)) continue
      seen.add(error.id)
      // Keep new failures visible during a burst without discarding session history.
      if (toaster.getCount() >= 3) {
        const oldest = toaster.getToastsByPlacement('top-start').at(-1)
        if (oldest) {
          toaster.remove(oldest.id)
          activeToasts.delete(oldest.id)
        }
      }
      const { title, source, message } = describeSessionError(error)
      toaster.create({
        id: `session-error-${error.id}`,
        type: 'error',
        title,
        description: message,
        meta: { source, createdAt: error.createdAt, error },
        // Auto-dismiss temporarily disabled: errors stay until closed manually.
        // zag-js feeds this to setTimeout, which treats Infinity as 0, so use its max delay (~24.8 days).
        duration: 2 ** 31 - 1,
        onStatusChange({ status }) {
          if (status === 'visible')
            activeToasts.add(`session-error-${error.id}`)
          else activeToasts.delete(`session-error-${error.id}`)
          hasToasts.value = activeToasts.size > 0
        },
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
    store.hasOccurred = snapshot.hasOccurred
    store.revision = snapshot.revision
  }
})
onBeforeUnmount(() => {
  disposed = true
  copiedTimers.forEach((timer) => clearTimeout(timer))
  toaster.remove()
})
</script>
