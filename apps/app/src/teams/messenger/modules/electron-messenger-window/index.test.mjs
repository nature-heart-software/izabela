import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import loadTypescript from '../../../../../../../tests/load-typescript.cjs'

const displayUtils = loadTypescript(
  fileURLToPath(
    new URL('../../../../features/display/utils.ts', import.meta.url),
  ),
)

const primaryDisplay = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1032 },
  scaleFactor: 1,
}
const secondaryDisplay = {
  id: 2,
  bounds: { x: 1920, y: 0, width: 1280, height: 1024 },
  workArea: { x: 1920, y: 48, width: 1280, height: 976 },
  scaleFactor: 1,
}

function fixture({
  displays = [primaryDisplay, secondaryDisplay],
  screenToDipPoint = (point) => point,
  clampUnresizable = false,
  driftBoundsOnShow = null,
  enableCloak = false,
  throwOnPrepareShow = false,
  loadingMainFrame = false,
} = {}) {
  const window = new EventEmitter()
  let bounds = { ...displays[0].bounds }
  let resizable = false
  const resizableCalls = []
  let focused = false
  let visible = false
  let destroyed = false
  let nativeFocuses = 0
  let paintRequests = 0
  let invalidations = 0
  let restarts = 0
  let altDown = false
  let mouse
  let nextTimerId = 1
  const timers = new Map()
  const cloakCalls = []
  const raiseTopmostCalls = []
  const prepareShowCalls = []
  const cancelShowCalls = []
  const lifecycleEvents = []
  let frameReadyHandler = null
  let patches = 0
  let foregroundLookups = 0
  const toolWindowCalls = []
  const styleEvents = []
  const store = {
    focusContext: 'mouse',
    $patch(next) {
      patches++
      Object.assign(store, next)
    },
  }
  const settings = {
    $whenReady: () => Promise.resolve(),
    hideWindowOnClickOutside: false,
    allowWindowOverTaskbar: false,
  }
  Object.assign(window, {
    isVisible: () => visible,
    isDestroyed: () => destroyed,
    getPosition: () => [bounds.x, bounds.y],
    getBounds: () => ({ ...bounds }),
    setResizable(next) {
      resizable = next
      resizableCalls.push(next)
      styleEvents.push(`setResizable:${next}`)
    },
    setBounds(nextBounds) {
      styleEvents.push('setBounds')
      if (clampUnresizable && !resizable) {
        bounds = { ...nextBounds, width: bounds.width, height: bounds.height }
        return
      }
      bounds = { ...nextBounds }
    },
    show() {
      const wasVisible = visible
      visible = true
      styleEvents.push('show')
      lifecycleEvents.push('show')
      if (!wasVisible && driftBoundsOnShow) {
        bounds = { ...driftBoundsOnShow }
      }
      if (!wasVisible) window.emit('show')
      styleEvents.push('show:end')
    },
    hide() {
      visible = false
      lifecycleEvents.push('hide')
      window.emit('hide')
    },
    focus() {
      focused = true
      styleEvents.push('focus')
      window.emit('focus')
    },
    blur() {
      focused = false
      styleEvents.push('blur')
      window.emit('blur')
    },
    setFocusable(value) {
      styleEvents.push(`setFocusable:${value}`)
    },
    setIgnoreMouseEvents(value) {
      styleEvents.push(`setIgnoreMouseEvents:${value}`)
    },
    webContents: {
      isDestroyed: () => destroyed,
      isLoadingMainFrame: () => loadingMainFrame,
      executeJavaScript() {
        paintRequests++
        throw new Error('Window hiding must not depend on renderer paint')
      },
      invalidate() {
        invalidations++
        lifecycleEvents.push('invalidate')
      },
      setWindowOpenHandler() {},
    },
  })
  const { ElectronMessengerWindow } = loadTypescript(
    fileURLToPath(new URL('./index.ts', import.meta.url)),
    {
      '@/modules/electron-window-manager': {
        getInstanceByName: () => ({ window }),
      },
      '@/modules/node-mouse': {
        startMouse: (_event, callback) => {
          mouse = callback
          return 'test-mouse'
        },
        stopMouse: () => {
          mouse = undefined
        },
      },
      electron: {
        screen: {
          screenToDipPoint,
          getDisplayNearestPoint: ({ x, y }) =>
            displays.find(
              ({ bounds: b }) =>
                x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height,
            ),
          getDisplayMatching: ({ x, y }) =>
            displays.find(
              ({ bounds: b }) =>
                x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height,
            ),
          getAllDisplays: () => displays,
          getPrimaryDisplay: () => displays[0],
        },
      },
      '@/teams/messenger/store': { useMessengerWindowStore: () => store },
      '@/features/settings/store': { useSettingsStore: () => settings },
      '@/modules/vue-hitboxes/hitboxes.store': {
        useHitboxesStore: () => ({
          hitboxes: [{ x: 0, y: 0, w: 100, h: 100 }],
        }),
      },
      '@packages/toolbox': {
        Deferred() {
          let resolve
          const promise = new Promise((done) => {
            resolve = done
          })
          return { promise, resolve }
        },
      },
      '@/utils/electron-window': {
        getNativeWindowHandleInt: () => 1,
        applyWin32ToolWindowStyle: (win) => {
          toolWindowCalls.push(win)
          styleEvents.push('applyToolWindow')
        },
        setWin32WindowCloak: (_win, cloaked) => {
          if (!enableCloak) return false
          cloakCalls.push(cloaked)
          lifecycleEvents.push(`cloak:${cloaked}`)
          return true
        },
        raiseWin32TopmostWindow: (win) => {
          raiseTopmostCalls.push(win)
          return true
        },
      },
      '@/electron/events/main': {
        emitIPCMessengerPrepareShow: (showId) => {
          prepareShowCalls.push(showId)
          lifecycleEvents.push(`prepare-show:${showId}`)
          if (throwOnPrepareShow) {
            throw new Error(
              "[electron-postman]: Process 'messenger' is not registered",
            )
          }
        },
        emitIPCMessengerCancelShow: (showId) => {
          cancelShowCalls.push(showId)
          lifecycleEvents.push(`cancel-show:${showId}`)
        },
        onIPCMessengerFrameReady: (handler) => {
          frameReadyHandler = handler
        },
      },
      '@/electron/game-overlay.ts': { isProcessHooked: () => false },
      forcefocus: {
        focusWindow: () => {
          nativeFocuses++
        },
      },
      koffi: {
        load: () => ({
          func: (signature) =>
            signature.includes('GetAsyncKeyState')
              ? () => (altDown ? -32768 : 0) // koffi returns SHORT signed
              : () => 2,
        }),
      },
      '@/modules/electron-dialog': { dialogsMap: new Map() },
      '@/features/display/utils': displayUtils,
      '@/modules/electron-updater/restart': {
        restartApp: () => {
          restarts++
        },
      },
      'win-control': {
        Window: {
          getForeground: () => {
            foregroundLookups++
            return { getPid: () => 42 }
          },
        },
      },
    },
    {
      setTimeout: (fn) => {
        const id = nextTimerId++
        timers.set(id, fn)
        return id
      },
      clearTimeout: (id) => {
        timers.delete(id)
      },
    },
  )
  const controller = ElectronMessengerWindow()
  return {
    controller,
    window,
    restarts: () => restarts,
    patches: () => patches,
    foregroundLookups: () => foregroundLookups,
    toolWindowCalls: () => [...toolWindowCalls],
    styleEvents: () => [...styleEvents],
    start: async () => {
      controller.start(window)
      await Promise.resolve()
      await Promise.resolve()
    },
    close: () => {
      let prevented = false
      window.emit('close', {
        preventDefault() {
          prevented = true
        },
      })
      assert.equal(prevented, true)
    },
    move: (x, y) => mouse?.('move', x, y),
    click: (x, y) => mouse?.('left-down', x, y),
    settings,
    focused: () => focused,
    bounds: () => ({ ...bounds }),
    resizableCalls: () => [...resizableCalls],
    moveWindow: (display) => window.setBounds(display.bounds),
    visible: () => visible,
    paintRequests: () => paintRequests,
    invalidations: () => invalidations,
    cloakCalls: () => [...cloakCalls],
    raiseTopmostCalls: () => [...raiseTopmostCalls],
    prepareShowCalls: () => [...prepareShowCalls],
    cancelShowCalls: () => [...cancelShowCalls],
    pendingTimers: () => timers.size,
    emitFrameReady: (showId) => frameReadyHandler?.(showId),
    lifecycleEvents: () => [...lifecycleEvents],
    flush: () => {
      const pending = [...timers.values()]
      timers.clear()
      pending.forEach((fn) => fn())
    },
    nativeFocuses: () => nativeFocuses,
    setAltDown: (value) => {
      altDown = value
    },
    destroy: () => {
      destroyed = true
    },
  }
}

test('the messenger Restart action delegates to the update-aware restart policy', () => {
  const f = fixture()
  f.controller.restart()
  assert.equal(f.restarts(), 1)
})

test('quick Escape/send cannot let delayed native focus steal focus after hiding', async () => {
  const f = fixture()
  f.controller.focus('keyboard', true)
  await f.controller.hide()
  f.flush()
  assert.equal(f.nativeFocuses(), 0)
})

test('native focus workaround still runs for a visible focused messenger', () => {
  const f = fixture()
  f.controller.focus('keyboard', true)
  f.flush()
  assert.equal(f.nativeFocuses(), 1)
})

test('native focus waits for a held Alt shortcut to be released', () => {
  const f = fixture()
  f.setAltDown(true)
  f.controller.focus('keyboard', true)
  f.flush() // the existing 200 ms delay
  f.flush() // still held: keep waiting
  assert.equal(f.nativeFocuses(), 0)
  f.setAltDown(false)
  f.flush()
  assert.equal(f.nativeFocuses(), 1)
  f.flush()
  assert.equal(f.nativeFocuses(), 1)
})

test('hiding while Alt is held cancels the pending native focus', async () => {
  const f = fixture()
  f.setAltDown(true)
  f.controller.focus('keyboard', true)
  f.flush()
  await f.controller.hide()
  f.setAltDown(false)
  f.flush()
  f.flush()
  assert.equal(f.nativeFocuses(), 0)
})

test('waiting for Alt release is bounded', () => {
  const f = fixture()
  f.setAltDown(true)
  f.controller.focus('keyboard', true)
  for (let i = 0; i < 1000 && f.nativeFocuses() === 0; i++) f.flush()
  assert.equal(f.nativeFocuses(), 1)
  f.flush()
  assert.equal(f.nativeFocuses(), 1)
})

test('destroying the messenger also invalidates delayed native focus', () => {
  const f = fixture()
  f.controller.focus('keyboard', true)
  f.destroy()
  f.flush()
  assert.equal(f.nativeFocuses(), 0)
})

test('native close still hides after inside-to-outside mouse motion without waiting for renderer paint', async () => {
  const f = fixture()
  await f.start()
  f.controller.focus('keyboard')
  f.close()
  f.move(50, 50)
  f.move(200, 200)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(f.visible(), false)
  assert.equal(f.paintRequests(), 0)
})

test('an explicit show reopens the window after hide completes', async () => {
  const f = fixture()
  await f.start()
  f.controller.focus('keyboard')
  await f.controller.hide()
  assert.equal(f.visible(), false)
  assert.equal(f.paintRequests(), 0)
  await f.controller.show()
  assert.equal(f.visible(), true)
})

test('mouse movement on another display preserves keyboard focus', async () => {
  const f = fixture()
  await f.start()
  f.controller.focus('keyboard')
  assert.equal(f.focused(), true)
  f.move(2000, 200)
  assert.equal(f.focused(), true)
  assert.equal(f.visible(), true)
})

for (const [name, bounds, point] of [
  ['left', { x: -1280, y: 0, width: 1280, height: 1024 }, [-100, 200]],
  ['above', { x: 0, y: -1024, width: 1280, height: 1024 }, [200, -100]],
]) {
  test(`movement on a display ${name} of Izabela preserves focus`, async () => {
    const f = fixture({
      displays: [primaryDisplay, { ...secondaryDisplay, bounds }],
    })
    await f.start()
    f.controller.focus('keyboard')
    f.move(...point)
    assert.equal(f.focused(), true)
  })
}

test('same-display movement still blurs outside controls and focuses inside', async () => {
  const f = fixture()
  await f.start()
  f.controller.focus('keyboard')
  f.move(200, 200)
  assert.equal(f.focused(), false)
  f.move(50, 50)
  assert.equal(f.focused(), true)
})

test('another display cannot acquire focus for an already blurred messenger', async () => {
  const f = fixture()
  await f.start()
  f.controller.focus('keyboard')
  await f.controller.blur()
  f.move(2000, 200)
  assert.equal(f.focused(), false)
})

test('movement follows the current window display after relocation', async () => {
  const f = fixture()
  await f.start()
  f.moveWindow(secondaryDisplay)
  f.controller.focus('keyboard')
  f.move(200, 200)
  assert.equal(f.focused(), true)
  f.move(2200, 200)
  assert.equal(f.focused(), false)
  f.move(1970, 50)
  assert.equal(f.focused(), true)
})

test('mixed-DPI display selection uses converted mouse coordinates', async () => {
  const f = fixture({
    displays: [{ ...primaryDisplay, scaleFactor: 1.5 }, secondaryDisplay],
    screenToDipPoint: ({ x, y }) =>
      x < 2880 ? { x: x / 1.5, y: y / 1.5 } : { x: 1920 + x - 2880, y },
  })
  await f.start()
  f.controller.focus('keyboard')
  f.move(3000, 200)
  assert.equal(f.focused(), true)
  // Raw x=2100 would select the other display without DIP conversion.
  f.move(2100, 300)
  assert.equal(f.focused(), false)
  f.move(75, 75)
  assert.equal(f.focused(), true)
})

test('outside clicks on another display still honor hide-on-click-outside', async () => {
  const f = fixture()
  await f.start()
  f.settings.hideWindowOnClickOutside = true
  f.controller.focus('keyboard')
  f.click(2000, 200)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(f.focused(), false)
  assert.equal(f.visible(), false)
})

test('start and setDisplay keep the messenger window on full display bounds regardless of allowWindowOverTaskbar', async () => {
  const f = fixture()
  await f.start()
  assert.deepEqual(f.bounds(), primaryDisplay.bounds)

  f.settings.allowWindowOverTaskbar = true
  f.controller.setDisplay(primaryDisplay.id, primaryDisplay.bounds)
  assert.deepEqual(f.bounds(), primaryDisplay.bounds)

  f.settings.allowWindowOverTaskbar = false
  f.controller.setDisplay(secondaryDisplay.id, secondaryDisplay.bounds)
  assert.deepEqual(f.bounds(), secondaryDisplay.bounds)
})

test('setDisplay temporarily unlocks resizable when Windows clamps a fixed-size display switch', async () => {
  const f = fixture({ clampUnresizable: true })
  await f.start()
  f.controller.setDisplay(secondaryDisplay.id, secondaryDisplay.bounds)
  assert.deepEqual(f.bounds(), secondaryDisplay.bounds)
  assert.deepEqual(f.resizableCalls(), [true, false])
})

test('focus re-applies configured display bounds when reopening a hidden window after a display switch', async () => {
  const driftedBounds = { x: 0, y: 0, width: 1280, height: 1024 }
  const f = fixture({ driftBoundsOnShow: driftedBounds })
  await f.start()
  f.settings.display = secondaryDisplay.id
  f.settings.displayBounds = secondaryDisplay.bounds
  f.controller.setDisplay(secondaryDisplay.id, secondaryDisplay.bounds)
  assert.equal(f.visible(), false)
  f.controller.focus('keyboard', true)
  assert.equal(f.visible(), true)
  assert.deepEqual(f.bounds(), secondaryDisplay.bounds)
})

test('repeated mouse movement inside a focused messenger avoids redundant store patches and foreground lookups', async () => {
  const f = fixture()
  await f.start()
  f.controller.focus('mouse')
  const patchesAfterFocus = f.patches()
  const lookupsAfterFocus = f.foregroundLookups()
  f.move(20, 20)
  f.move(30, 30)
  f.move(40, 40)
  assert.equal(f.focused(), true)
  assert.equal(f.patches(), patchesAfterFocus)
  assert.equal(f.foregroundLookups(), lookupsAfterFocus)
})

test('WS_EX_TOOLWINDOW is applied with the window instance across start, show, focus, blur, and clamped setDisplay transitions', async () => {
  const f = fixture()
  await f.start()
  assert.deepEqual(f.toolWindowCalls(), [f.window])
  assert.deepEqual(f.styleEvents(), ['applyToolWindow'])

  const beforeFocus = f.styleEvents().length
  f.controller.focus('keyboard')
  assert.deepEqual(f.styleEvents().slice(beforeFocus), [
    'setFocusable:true',
    'setIgnoreMouseEvents:false',
    'applyToolWindow',
    'show',
    'applyToolWindow',
    'show:end',
    'focus',
    'applyToolWindow',
  ])

  const beforeBlur = f.styleEvents().length
  await f.controller.blur()
  assert.deepEqual(f.styleEvents().slice(beforeBlur), [
    'blur',
    'setIgnoreMouseEvents:true',
    'setFocusable:false',
    'applyToolWindow',
  ])

  // Direct window 'show' event listener re-applies WS_EX_TOOLWINDOW with the actual window instance.
  const beforeShowEvent = f.styleEvents().length
  f.window.emit('show')
  assert.deepEqual(f.styleEvents().slice(beforeShowEvent), ['applyToolWindow'])
  assert.deepEqual(f.toolWindowCalls(), [
    f.window,
    f.window,
    f.window,
    f.window,
    f.window,
    f.window,
  ])

  // setDisplay unclamping branch (setResizable(true) -> setBounds -> setResizable(false)) re-applies WS_EX_TOOLWINDOW.
  const fClamped = fixture({ clampUnresizable: true })
  await fClamped.start()
  const callsBeforeSetDisplay = fClamped.toolWindowCalls().length
  const eventsBeforeSetDisplay = fClamped.styleEvents().length
  fClamped.controller.setDisplay(secondaryDisplay.id, secondaryDisplay.bounds)
  assert.deepEqual(fClamped.styleEvents().slice(eventsBeforeSetDisplay), [
    'setBounds',
    'setResizable:true',
    'setBounds',
    'setResizable:false',
    'applyToolWindow',
  ])
  assert.deepEqual(fClamped.toolWindowCalls().slice(callsBeforeSetDisplay), [
    fClamped.window,
  ])
})

test('showing a hidden window cloaks via DWM until renderer confirms fresh frame, ignores mouse blur/click while cloaked, and uncloaks cleanly on fallback or hide', async () => {
  const f = fixture({ enableCloak: true })
  await f.start()
  f.settings.hideWindowOnClickOutside = true
  f.controller.focus('keyboard')
  assert.deepEqual(f.lifecycleEvents(), [
    'cloak:true',
    'prepare-show:1',
    'show',
    'invalidate',
  ])
  assert.deepEqual(f.cloakCalls(), [true])
  assert.deepEqual(f.prepareShowCalls(), [1])
  assert.equal(f.invalidations(), 1)
  assert.equal(f.pendingTimers(), 1)

  // Moving or clicking outside while still cloaked must not blur or hide the opening window.
  f.move(200, 200)
  f.click(200, 200)
  assert.equal(f.focused(), true)
  assert.equal(f.visible(), true)

  // Renderer confirms the clean opacity:0 frame -> uncloaks immediately, raises topmost above taskbar, and clears fallback timer.
  f.emitFrameReady(1)
  assert.deepEqual(f.cloakCalls(), [true, false])
  assert.deepEqual(f.raiseTopmostCalls(), [f.window])
  assert.equal(f.pendingTimers(), 0)

  // Refocusing an already visible window does not re-cloak or invalidate.
  await f.controller.blur()
  f.controller.focus('mouse')
  assert.deepEqual(f.cloakCalls(), [true, false])
  assert.equal(f.invalidations(), 1)

  // Hiding immediately while cloaked cancels reveal, clears fallback timer, and uncloaks after hide without blocking on renderer paint.
  await f.controller.hide()
  assert.equal(f.paintRequests(), 0)
  f.controller.focus('keyboard')
  const secondShowId = f.prepareShowCalls().at(-1)
  assert.deepEqual(f.cloakCalls(), [true, false, true])
  assert.equal(f.pendingTimers(), 1)
  await f.controller.hide()
  assert.deepEqual(f.cloakCalls(), [true, false, true, false])
  assert.deepEqual(f.raiseTopmostCalls(), [f.window])
  assert.deepEqual(f.cancelShowCalls(), [secondShowId])
  assert.equal(f.pendingTimers(), 0)

  // Starting the next show cycle and receiving a stale frame-ready from the cancelled cycle must NOT prematurely uncloak it.
  f.controller.focus('keyboard')
  assert.deepEqual(f.cloakCalls(), [true, false, true, false, true])
  f.emitFrameReady(secondShowId)
  assert.deepEqual(f.cloakCalls(), [true, false, true, false, true])

  // If frame-ready(3) never arrives, the bounded fallback still uncloaks and raises the visible window.
  f.flush()
  assert.deepEqual(f.cloakCalls(), [true, false, true, false, true, false])
  assert.deepEqual(f.raiseTopmostCalls(), [f.window, f.window])
})

test('startup IPC registration failure or loading mainFrame falls back cleanly without bricking focus or leaving the window cloaked', async () => {
  const fThrow = fixture({ enableCloak: true, throwOnPrepareShow: true })
  await fThrow.start()
  fThrow.controller.focus('keyboard')
  assert.equal(fThrow.visible(), true)
  assert.equal(fThrow.focused(), true)
  assert.deepEqual(fThrow.cloakCalls(), [true, false])
  assert.deepEqual(fThrow.raiseTopmostCalls(), [])
  assert.equal(fThrow.pendingTimers(), 0)

  const fLoading = fixture({ enableCloak: true, loadingMainFrame: true })
  await fLoading.start()
  fLoading.controller.focus('keyboard')
  assert.equal(fLoading.visible(), true)
  assert.equal(fLoading.focused(), true)
  assert.deepEqual(fLoading.cloakCalls(), [])
  assert.deepEqual(fLoading.prepareShowCalls(), [])

  const fNoCloak = fixture({ enableCloak: false })
  await fNoCloak.start()
  fNoCloak.controller.focus('keyboard')
  assert.deepEqual(fNoCloak.prepareShowCalls(), [])
})
