<template>
  <div
    ref="background"
    :style="{
      willChange: 'opacity',
    }"
    :class="
      css({
        position: 'absolute',
        inset: '0',
        opacity: 0,
        pointerEvents: 'none',
      })
    "
  >
    <div
      :style="{
        opacity: settingsStore.backgroundDimOpacity / 100,
      }"
      :class="
        css({
          width: '100%',
          height: '100%',
          backgroundColor: 'dialog.default.backdrop',
        })
      "
    >
      <NvHitbox
        v-if="isBackgroundShown"
        :class="css({ width: '100%', height: '100%', pointerEvents: 'auto' })"
        @click="onBackgroundClick"
      />
    </div>
  </div>
</template>
<script lang="ts" setup>
import { css } from '@/styled-system/css'
import NvHitbox from '@/modules/vue-hitboxes/NvHitbox.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMessengerWindowStore } from '@/teams/messenger/store'
import { useSettingsStore } from '@/features/settings/store'
import { isGameOverlay } from '@/consts.ts'
import {
  emitIPCGameOverlayStopIntercept,
  emitIPCMessengerFrameReady,
  onIPCMessengerPrepareShow,
} from '@/electron/events/renderer'

const ANIMATION_DURATION_MS = 300
const BLUR_HIDE_DELAY_MS = 100
const easeOutCubic = (progress: number) => 1 - (1 - progress) ** 3

const background = ref<HTMLElement | null>(null)
const settingsStore = useSettingsStore()
const messengerWindowStore = useMessengerWindowStore()
const onBackgroundClick = () => {
  if (isGameOverlay) {
    emitIPCGameOverlayStopIntercept()
  }
}

const showBackground = ref(false)

const isBackgroundShown = computed(() => isGameOverlay || showBackground.value)

let currentOpacity = 0
let targetOpacity: 0 | 1 = 0
let rafId: number | null = null
let revealRafId: number | null = null
let awaitingReveal = false
let hideTimer: ReturnType<typeof setTimeout> | null = null
let removePrepareShowListener: (() => void) | null = null
let isWindowFocused =
  messengerWindowStore.isFocused ||
  (typeof document !== 'undefined' && typeof document.hasFocus === 'function'
    ? document.hasFocus()
    : false)

const applyOpacity = (value: number) => {
  currentOpacity = value
  if (background.value) {
    background.value.style.opacity = String(value)
  }
}

const cancelAnimation = () => {
  if (rafId !== null) {
    window.cancelAnimationFrame(rafId)
    rafId = null
  }
}

const cancelReveal = () => {
  if (revealRafId !== null) {
    window.cancelAnimationFrame(revealRafId)
    revealRafId = null
  }
  awaitingReveal = false
}

const clearHideTimer = () => {
  if (hideTimer !== null) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
}

const isWindowVisible = () =>
  !isGameOverlay && messengerWindowStore.isShown && !document.hidden

const isWindowActive = () => isWindowVisible() && isWindowFocused

const resetBackdropImmediate = () => {
  clearHideTimer()
  cancelAnimation()
  targetOpacity = 0
  showBackground.value = false
  applyOpacity(0)
}

const animateOpacity = (nextTarget: 0 | 1) => {
  if (isGameOverlay || !background.value) return
  if (
    targetOpacity === nextTarget &&
    (rafId !== null || currentOpacity === nextTarget)
  ) {
    return
  }
  cancelAnimation()
  targetOpacity = nextTarget
  const fromOpacity = currentOpacity
  if (fromOpacity === nextTarget) {
    applyOpacity(nextTarget)
    return
  }
  let startTime: number | null = null
  const step = (now: number) => {
    if (!isWindowVisible()) {
      resetBackdropImmediate()
      return
    }
    if (startTime === null) {
      // Anchor the animation clock to the first live frame after becoming visible
      // so hidden-window time gaps can never fast-forward or replay stale transitions.
      startTime = now
      applyOpacity(fromOpacity)
      rafId = window.requestAnimationFrame(step)
      return
    }
    const progress = Math.min((now - startTime) / ANIMATION_DURATION_MS, 1)
    const nextOpacity =
      fromOpacity + (nextTarget - fromOpacity) * easeOutCubic(progress)
    applyOpacity(nextOpacity)
    if (progress < 1) {
      rafId = window.requestAnimationFrame(step)
    } else {
      rafId = null
    }
  }
  rafId = window.requestAnimationFrame(step)
}

const showBackdrop = () => {
  if (isGameOverlay) return
  clearHideTimer()
  if (!isWindowActive()) {
    if (!awaitingReveal) {
      resetBackdropImmediate()
    }
    return
  }
  showBackground.value = true
  if (awaitingReveal) {
    applyOpacity(0)
    return
  }
  animateOpacity(1)
}

const prepareShowReveal = (showId: number) => {
  if (isGameOverlay) return
  clearHideTimer()
  cancelAnimation()
  cancelReveal()
  awaitingReveal = true
  targetOpacity = 0
  applyOpacity(0)
  // Wait two live animation frames while the window is DWM-cloaked so the
  // opacity:0 frame is painted and committed to DirectComposition before
  // revealing the window and starting the fade-in.
  revealRafId = window.requestAnimationFrame(() => {
    applyOpacity(0)
    revealRafId = window.requestAnimationFrame(() => {
      revealRafId = null
      awaitingReveal = false
      emitIPCMessengerFrameReady(showId)
      if (messengerWindowStore.isInputFocused && isWindowActive()) {
        showBackdrop()
      }
    })
  })
}

const scheduleHideBackdrop = () => {
  if (isGameOverlay) return
  clearHideTimer()
  if (!isWindowActive()) {
    resetBackdropImmediate()
    return
  }
  // this prevents click outside to close immediately when the backdrop is still visible in some cases
  hideTimer = setTimeout(() => {
    hideTimer = null
    if (!isWindowActive()) {
      resetBackdropImmediate()
      return
    }
    if (!messengerWindowStore.isInputFocused) {
      showBackground.value = false
      animateOpacity(0)
    }
  }, BLUR_HIDE_DELAY_MS)
}

watch(
  () => messengerWindowStore.isInputFocused,
  (value) => {
    if (value) {
      showBackdrop()
    } else {
      scheduleHideBackdrop()
    }
  },
  { flush: 'sync' },
)

watch(
  () => messengerWindowStore.isShown,
  (isShown) => {
    if (isGameOverlay) return
    if (!isShown) {
      cancelReveal()
      resetBackdropImmediate()
    } else if (messengerWindowStore.isInputFocused && isWindowActive()) {
      showBackdrop()
    }
  },
  { flush: 'sync' },
)

watch(
  () => messengerWindowStore.isFocused,
  (isFocused) => {
    if (isGameOverlay) return
    isWindowFocused = isFocused
    if (!isFocused) {
      resetBackdropImmediate()
    } else if (messengerWindowStore.isInputFocused && isWindowVisible()) {
      showBackdrop()
    }
  },
  { flush: 'sync' },
)

const onWindowBlur = () => {
  isWindowFocused = false
  if (isGameOverlay) {
    showBackground.value = false
    applyOpacity(0)
    return
  }
  resetBackdropImmediate()
}

const onWindowFocus = () => {
  isWindowFocused = true
  if (isGameOverlay) return
  // Restoring the backdrop must not depend on another input focus event:
  // Electron can retain the focused input while the window is hidden.
  if (messengerWindowStore.isInputFocused && isWindowVisible()) {
    showBackdrop()
  }
}

const onVisibilityChange = () => {
  if (isGameOverlay) return
  if (document.hidden) {
    cancelReveal()
    resetBackdropImmediate()
  } else if (messengerWindowStore.isInputFocused && isWindowActive()) {
    showBackdrop()
  }
}

onMounted(() => {
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('focus', onWindowFocus)
  document.addEventListener('visibilitychange', onVisibilityChange)
  if (!isGameOverlay) {
    removePrepareShowListener = onIPCMessengerPrepareShow(prepareShowReveal)
  }
  if (
    !isGameOverlay &&
    messengerWindowStore.isInputFocused &&
    isWindowActive()
  ) {
    showBackdrop()
  } else {
    resetBackdropImmediate()
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('focus', onWindowFocus)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  removePrepareShowListener?.()
  removePrepareShowListener = null
  clearHideTimer()
  cancelAnimation()
  cancelReveal()
})
</script>
