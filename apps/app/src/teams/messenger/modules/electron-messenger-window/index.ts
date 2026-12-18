import ElectronWindowManager from '@/modules/electron-window-manager'
import { startMouse, stopMouse } from '@/modules/node-mouse'
import throttle from 'lodash/throttle'
import { Hitbox } from '@/modules/vue-hitboxes/types'
import { BrowserWindow, screen, shell } from 'electron'

import { useMessengerWindowStore } from '@/teams/messenger/store'
import { useSettingsStore } from '@/features/settings/store'
import { useHitboxesStore } from '@/modules/vue-hitboxes/hitboxes.store'
import { Deferred } from '@packages/toolbox'
import {
  applyWin32ToolWindowStyle,
  getNativeWindowHandleInt,
  raiseWin32TopmostWindow,
  setWin32WindowCloak,
} from '@/utils/electron-window'
import {
  emitIPCMessengerCancelShow,
  emitIPCMessengerPrepareShow,
  onIPCMessengerFrameReady,
} from '@/electron/events/main'
import gameOverlay from '@/electron/game-overlay.ts'
// @ts-ignore
import { focusWindow } from 'forcefocus'
import koffi from 'koffi'
import { dialogsMap } from '@/modules/electron-dialog'
import { boundsMatch, findDisplay } from '@/features/display/utils'
import { restartApp } from '@/modules/electron-updater/restart'

export const ElectronMessengerWindow = () => {
  /* use isFocused as source of truth instead of window.isFocused() as in some instances
   * window.isFocused() returns true when the window is actually blurred, preventing
   * focus again.
   *  */
  let isFocused = false
  // let lastKeypressTime = 0
  // const doubleKeypressDelta = 500
  let registeredWindow: BrowserWindow | null = null
  let WinControl: any | null = null
  let hitboxesStore: ReturnType<typeof useHitboxesStore> | undefined
  let settingsStore: ReturnType<typeof useSettingsStore> | undefined
  let messengerWindowStore:
    | ReturnType<typeof useMessengerWindowStore>
    | undefined
  const ready = Deferred<BrowserWindow>()
  const isReady = () => ready.promise
  let foregroundWindow: string | number | null = null

  const user32 = koffi.load('user32.dll')

  const user32Api = {
    SetForegroundWindow: user32.func('bool SetForegroundWindow(void* hWnd)'),
    GetForegroundWindow: user32.func('void* GetForegroundWindow()'),
    GetAsyncKeyState: user32.func('short GetAsyncKeyState(int vKey)'),
  }
  const VK_MENU = 0x12
  const UNCLOAK_FALLBACK_MS = 100
  let showCycleId = 0
  let isCloakedForShow = false
  let uncloakFallbackTimer: ReturnType<typeof setTimeout> | null = null
  const isAltDown = () => (user32Api.GetAsyncKeyState(VK_MENU) & 0x8000) !== 0

  const clearUncloakFallbackTimer = () => {
    if (uncloakFallbackTimer !== null) {
      clearTimeout(uncloakFallbackTimer)
      uncloakFallbackTimer = null
    }
  }

  const uncloakWindow = (
    window: BrowserWindow | null | undefined,
    cycleId?: number,
  ) => {
    if (cycleId !== undefined && cycleId !== showCycleId) return
    clearUncloakFallbackTimer()
    if (!isCloakedForShow) return
    isCloakedForShow = false
    setWin32WindowCloak(window, false)
    if (window && !window.isDestroyed?.() && window.isVisible?.()) {
      raiseWin32TopmostWindow(window)
    }
  }

  const cloakWindowForFreshFrame = (window: BrowserWindow): number | null => {
    clearUncloakFallbackTimer()
    const webContents = window.webContents
    if (
      !webContents ||
      webContents.isDestroyed?.() ||
      webContents.isLoadingMainFrame?.()
    ) {
      isCloakedForShow = false
      return null
    }
    const cycleId = ++showCycleId
    // Cloak the window via DWM while Chromium paints a fresh opacity:0 frame
    // onto its DirectComposition surface, preventing stale-frame flashes on show
    // without touching WS_EX_TOOLWINDOW or blocking hide() on renderer paint.
    if (!setWin32WindowCloak(window, true)) {
      isCloakedForShow = false
      return null
    }
    isCloakedForShow = true
    uncloakFallbackTimer = setTimeout(() => {
      uncloakWindow(window, cycleId)
    }, UNCLOAK_FALLBACK_MS)
    return cycleId
  }

  const getWindow = () =>
    registeredWindow ||
    ElectronWindowManager.getInstanceByName('messenger')?.window

  const openDevTools = () =>
    new Promise((resolve) => {
      const instances = ElectronWindowManager.getInstances()
      instances.forEach((instance) => {
        const { window } = instance
        if (
          window.webContents.devToolsWebContents &&
          window.webContents.isDevToolsOpened()
        ) {
          window.webContents.devToolsWebContents.focus()
        } else {
          setTimeout(() => {
            window.webContents.openDevTools({ mode: 'undocked' })
          }, 300)
        }
      })
      resolve(true)
    })

  const ensureNativeFocus = () => {
    const window = getWindow()
    // The delayed native-focus workaround may outlive a quick send or Escape.
    if (window && !window.isDestroyed() && window.isVisible() && isFocused) {
      focusWindow(window)
    }
  }

  // forcefocus unlocks SetForegroundWindow by simulating an Alt press, which it
  // skips while Alt is already down. A shortcut using Alt or AltGr that is still
  // held would leave the messenger shown without keyboard focus, so wait for
  // Alt to be released first.
  const ALT_RELEASE_POLL_MS = 16
  const ALT_RELEASE_TIMEOUT_MS = 5000
  const ensureNativeFocusAfterAltRelease = (waitedMs = 0) => {
    if (!isFocused) return
    if (isAltDown() && waitedMs < ALT_RELEASE_TIMEOUT_MS) {
      setTimeout(
        () => ensureNativeFocusAfterAltRelease(waitedMs + ALT_RELEASE_POLL_MS),
        ALT_RELEASE_POLL_MS,
      )
      return
    }
    ensureNativeFocus()
  }

  const focus = (context: 'mouse' | 'keyboard', native = false) =>
    new Promise((_, reject) => {
      if (!isFocused || context !== 'mouse') {
        const foregroundWindowPid = WinControl?.getForeground()?.getPid()
        const isProcessHooked = gameOverlay.isProcessHooked(foregroundWindowPid)
        if (isProcessHooked && !gameOverlay.intercepting) {
          gameOverlay.startIntercept()
          return
        }
      }
      if (
        messengerWindowStore &&
        messengerWindowStore.focusContext !== context
      ) {
        messengerWindowStore.$patch({ focusContext: context })
      }
      const window = getWindow()
      if (window && !window.isDestroyed()) {
        if (!isFocused) {
          if (native) {
            // Need to call ensureNativeFocus as late as possible otherwise it can break the foreground window
            window.once('focus', () => {
              // The first time ensureNative is called after the app is alseep,
              // it has a chance to close the window right away and sometimes
              // can cause softlock of the system in rare occasions
              // so we need to time it out as late as possible.
              setTimeout(ensureNativeFocusAfterAltRelease, 200)
            })
          }
          foregroundWindow = user32Api.GetForegroundWindow()
          // to prevent shenanigans with some softwares (*coughs* League of Legends *coughs*)
          // this makes sure to blur first with ffi-napi for safe measures
          user32Api.SetForegroundWindow(0)
          isFocused = true

          /* order matters */
          const wasVisible = window.isVisible()
          const hasDisplaySetting = Boolean(
            settingsStore &&
              ('display' in settingsStore || 'displayBounds' in settingsStore),
          )
          if (!wasVisible && hasDisplaySetting && settingsStore) {
            setDisplay(settingsStore.display, settingsStore.displayBounds)
          }
          window.setFocusable(true) // Fixes alwaysOnTop going in the background sometimes for some reasons
          window.setIgnoreMouseEvents(false)
          applyWin32ToolWindowStyle(window)
          const showCycle = !wasVisible
            ? cloakWindowForFreshFrame(window)
            : null
          if (showCycle !== null) {
            try {
              emitIPCMessengerPrepareShow(showCycle)
            } catch {
              // Renderer may not be registered with electron-postman yet during startup;
              // uncloak immediately so show() never leaves the window hidden or rejects focus().
              uncloakWindow(window, showCycle)
            }
          }
          window.show() // Fixes focus properly with Hardware Acceleration for some reasons
          if (!wasVisible && hasDisplaySetting && settingsStore) {
            setDisplay(settingsStore.display, settingsStore.displayBounds)
          }
          if (!wasVisible) {
            window.webContents?.invalidate?.()
          }
          window.focus() // needed for immediate focus in case the window is already shown
          applyWin32ToolWindowStyle(window)
        }
      } else {
        reject()
      }
    })

  const blur = (returnFocus = true) =>
    new Promise((resolve, reject) => {
      const window = getWindow()
      if (window) {
        if (isFocused) {
          const windowNativeHandle = getNativeWindowHandleInt(window)
          isFocused = false
          /* order matters */
          window.blur() // Fixes issues with Chrome and input elements
          window.setIgnoreMouseEvents(true)
          window.setFocusable(false) // Fixes alwaysOnTop going in the background sometimes for some reasons
          applyWin32ToolWindowStyle(window)
          if (foregroundWindow) {
            if (foregroundWindow !== windowNativeHandle && returnFocus) {
              user32Api.SetForegroundWindow(foregroundWindow)
            }
            foregroundWindow = null
          }
        }
        resolve(true)
      } else {
        reject()
      }
    })

  const hide = (returnFocus?: boolean) =>
    new Promise((resolve, reject) => {
      const foregroundWindowPid = WinControl?.getForeground()?.getPid()
      const isProcessHooked = gameOverlay.isProcessHooked(foregroundWindowPid)
      if (isProcessHooked && gameOverlay.intercepting) {
        gameOverlay.stopIntercept()
        return
      }
      const window = getWindow()
      if (window) {
        blur(returnFocus)
          .then(() => {
            const cancelledCycle = showCycleId
            const wasCloaked = isCloakedForShow
            showCycleId++
            clearUncloakFallbackTimer()
            if (wasCloaked) {
              try {
                emitIPCMessengerCancelShow(cancelledCycle)
              } catch {
                // Best-effort cancellation on hide; renderer may already be unloading.
              }
            }
            try {
              if (!window.isDestroyed()) {
                window.hide()
              }
            } finally {
              if (isCloakedForShow) {
                isCloakedForShow = false
                setWin32WindowCloak(window, false)
              }
            }
            resolve(true)
          })
          .catch(reject)
      } else {
        reject()
      }
    })

  const show = () =>
    new Promise((resolve) => {
      const window = getWindow()
      if (window) {
        focus('mouse')
        resolve(true)
      } else {
        resolve(false)
      }
    })

  const isPosWithinHitbox = (x: number, y: number) => {
    const window = getWindow()
    if (!window) return false
    if (!hitboxesStore) return false
    const { hitboxes } = hitboxesStore
    const [windowX, windowY] = window.getPosition()
    return hitboxes
      .filter(({ w, h }) => w && h)
      .some((hitbox: Hitbox) => {
        const { x: mouseX, y: mouseY } = screen.screenToDipPoint({
          x,
          y,
        })
        const scaleFactor = screen.getDisplayNearestPoint({
          x: mouseX,
          y: mouseY,
        }).scaleFactor
        const x1 = hitbox.x / scaleFactor
        const y1 = hitbox.y / scaleFactor
        const x2 = (hitbox.x + hitbox.w) / scaleFactor
        const y2 = (hitbox.y + hitbox.h) / scaleFactor

        const isWithinXHitbox = mouseX >= windowX + x1 && mouseX <= windowX + x2
        const isWithinYHitbox = mouseY >= windowY + y1 && mouseY <= windowY + y2
        // console.log(isWithinXHitbox && isWithinYHitbox, mouseX, mouseY, {
        //   x1,
        //   y1,
        //   x2,
        //   y2,
        // })
        return isWithinXHitbox && isWithinYHitbox
      })
  }
  const onMouseMove = (initialMouseX = 0, initialMouseY = 0) => {
    if (isCloakedForShow) return
    const window = getWindow()
    if (window) {
      if (!window.isDestroyed() && window.isVisible()) {
        const mouseDisplay = screen.getDisplayNearestPoint(
          screen.screenToDipPoint({ x: initialMouseX, y: initialMouseY }),
        )
        const windowDisplay = screen.getDisplayMatching(window.getBounds())
        // Global mouse movement on another monitor must not steal keyboard focus.
        if (mouseDisplay.id !== windowDisplay.id) return

        if (isPosWithinHitbox(initialMouseX, initialMouseY)) {
          focus('mouse')
        } else {
          blur()
        }
      }
    }
  }
  const onMouseClick = (initialMouseX = 0, initialMouseY = 0) => {
    if (isCloakedForShow) return
    const window = getWindow()
    if (window) {
      if (!window.isDestroyed() && window.isVisible()) {
        if (
          settingsStore?.hideWindowOnClickOutside &&
          !isPosWithinHitbox(initialMouseX, initialMouseY)
        ) {
          hide(false)
        }
      }
    }
  }

  const toggleWindow = throttle(
    (context: 'mouse' | 'keyboard', native = false) => {
      const foregroundWindowPid = WinControl?.getForeground()?.getPid()
      const isProcessHooked = gameOverlay.isProcessHooked(foregroundWindowPid)
      if (isProcessHooked && !gameOverlay.intercepting) {
        gameOverlay.startIntercept()
        return
      }
      if (isProcessHooked && gameOverlay.intercepting) {
        gameOverlay.stopIntercept()
        return
      }
      const window = getWindow()
      if (window) {
        if (window.isVisible()) {
          hide()
        } else {
          focus(context, native)
        }
      }
      return Promise.resolve()
    },
    250,
  )

  const setDisplay = (
    id?: Electron.Display['id'] | null,
    boundsHint?: Electron.Rectangle | null,
  ) => {
    const window = getWindow()
    if (window) {
      const allDisplays = screen.getAllDisplays()
      const primaryDisplay = screen.getPrimaryDisplay()
      const display = findDisplay(allDisplays, id, boundsHint) || primaryDisplay
      const currentBounds =
        typeof window.getBounds === 'function' ? window.getBounds() : null
      if (currentBounds && boundsMatch(currentBounds, display.bounds)) return
      window.setBounds(display.bounds)
      const appliedBounds =
        typeof window.getBounds === 'function' ? window.getBounds() : null
      if (
        appliedBounds &&
        !boundsMatch(appliedBounds, display.bounds) &&
        typeof window.setResizable === 'function'
      ) {
        window.setResizable(true)
        window.setBounds(display.bounds)
        window.setResizable(false)
        applyWin32ToolWindowStyle(window)
      }
    }
  }
  const zoomIn = () => {
    const window = getWindow()
    if (!window) return
    window.webContents.zoomLevel += 0.5
  }

  const zoomOut = () => {
    const window = getWindow()
    if (!window) return
    window.webContents.zoomLevel -= 0.5
  }

  const resetZoom = () => {
    const window = getWindow()
    if (!window) return
    window.webContents.zoomLevel = 0
  }

  const addEventListeners = () => {
    const window = getWindow()
    let mouseInstanceId: string | null = null

    function initMouseInstance() {
      if (!mouseInstanceId)
        mouseInstanceId = startMouse('*', (type, x, y) => {
          if (dialogsMap.size > 0) return blur()
          if (type === 'move') onMouseMove(x, y)
          if (['left-down', 'middle-down', 'right-down'].includes(type))
            onMouseClick(x, y)
        })
    }

    function clearMouseInstance() {
      if (mouseInstanceId) stopMouse(mouseInstanceId)
      mouseInstanceId = null
    }

    if (window) {
      onIPCMessengerFrameReady((cycleId) => {
        uncloakWindow(getWindow(), cycleId)
      })
      window.on('show', () => {
        applyWin32ToolWindowStyle(window)
        if (!messengerWindowStore) return
        messengerWindowStore.$patch({ isShown: true })
        initMouseInstance()
      })
      window.on('hide', () => {
        if (isCloakedForShow) {
          showCycleId++
          clearUncloakFallbackTimer()
          isCloakedForShow = false
          setWin32WindowCloak(window, false)
        }
        if (!messengerWindowStore) return
        messengerWindowStore.$patch({ isShown: false })
        clearMouseInstance()
      })
      window.on('closed', () => {
        showCycleId++
        clearUncloakFallbackTimer()
        isCloakedForShow = false
      })
      window.on('focus', () => {
        if (!messengerWindowStore) return
        messengerWindowStore.$patch({ isFocused: true })
      })
      window.on('blur', () => {
        if (!messengerWindowStore) return
        messengerWindowStore.$patch({ isFocused: false })
      })
      window.on('close', (e) => {
        e.preventDefault()
        hide()
      })
      window.on('minimize', () => {
        hide()
      })
      window.webContents.setWindowOpenHandler(({ url }) => {
        shell.openExternal(url)
        return { action: 'deny' }
      })
    }
  }

  const start = (window: BrowserWindow) => {
    const localSettingsStore = useSettingsStore()
    settingsStore = localSettingsStore
    messengerWindowStore = useMessengerWindowStore()
    hitboxesStore = useHitboxesStore()
    registeredWindow = window
    applyWin32ToolWindowStyle(window)
    settingsStore.$whenReady().then(() => {
      setDisplay(localSettingsStore.display, localSettingsStore.displayBounds)
    })
    ready.resolve(window)
    WinControl = require('win-control').Window
  }

  isReady().then(() => {
    addEventListeners()
  })

  const restart = restartApp

  return {
    openDevTools,
    focus,
    blur,
    show,
    hide,
    toggleWindow,
    start,
    setDisplay,
    isReady,
    ensureNativeFocus,
    zoomIn,
    zoomOut,
    resetZoom,
    restart,
  }
}

export default ElectronMessengerWindow()
