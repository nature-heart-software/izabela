import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import loadTypescript from '../../../../../../../tests/load-typescript.cjs'

const displayUtils = loadTypescript(
  fileURLToPath(
    new URL('../../../../features/display/utils.ts', import.meta.url),
  ),
)

function fixture({
  displays = [{ id: 1, bounds: {} }],
  canBlock = true,
  clampUnresizable = false,
  driftBoundsOnShow = null,
} = {}) {
  const keys = new Set(),
    timers = new Map(),
    blocks = [],
    commands = [],
    toolWindowCalls = [],
    raiseTopmostCalls = [],
    styleEvents = []
  let released = true,
    nextTimer = 0,
    now = 0
  const input = { foreground: 1n, desktopActive: true, desktopReadable: true }
  const native = {
    BlockInput(value) {
      blocks.push(value)
      return value === 0 || canBlock ? 1 : 0
    },
    GetForegroundWindow: () => input.foreground,
    GetThreadDesktop: () => 1,
    GetCurrentThreadId: () => 1,
    GetUserObjectInformationW(_desktop, index, result) {
      assert.equal(index, 6)
      if (!input.desktopReadable) return 0
      result.writeInt32LE(Number(input.desktopActive))
      return 1
    },
  }
  const settings = {
    enableOverlayWindow: true,
    keybindings: { toggleOverlayWindow: [] },
    $whenReady: async () => {},
  }
  const state = {
    isShown: false,
    $patch(value) {
      Object.assign(this, value)
    },
  }
  const gkl = {
    addListener: (fn) => keys.add(fn),
    removeListener: (fn) => keys.delete(fn),
  }
  const controller = loadTypescript(
    fileURLToPath(new URL('./index.ts', import.meta.url)),
    {
      '@/modules/electron-window-manager': {
        getInstanceByName: () => undefined,
      },
      electron: {
        screen: {
          getAllDisplays: () => displays,
          getPrimaryDisplay: () => displays[0],
        },
      },
      '@/features/settings/store': { useSettingsStore: () => settings },
      '@packages/toolbox': {
        Deferred() {
          let resolve
          const promise = new Promise((done) => (resolve = done))
          return { promise, resolve }
        },
      },
      '@/modules/electron-keybinding/utils': {
        gkl,
        keybindingAllReleased: () => released,
        keybindingTriggered: () => false,
      },
      '@/electron/events/main': {
        emitIPCOverlayInputCharacter: (c) => commands.push(c),
        emitIPCOverlayInputCommand: (c) => commands.push(c),
      },
      '@packages/native-keymap': { getKeyMap: () => ({}) },
      '@/teams/messenger/modules/electron-messenger-window': {
        hide: async () => true,
      },
      '@/teams/overlay/store': { useOverlayWindowStore: () => state },
      koffi: {
        address: (handle) => handle,
        load: () => ({
          func: (signature) => native[signature.match(/(\w+)\(/)[1]],
        }),
      },
      '@/features/display/utils': displayUtils,
      '@/utils/electron-window': {
        applyWin32ToolWindowStyle: (win) => {
          toolWindowCalls.push(win)
          styleEvents.push({ event: 'applyToolWindow', win })
        },
        raiseWin32TopmostWindow: (win) => {
          raiseTopmostCalls.push(win)
          styleEvents.push({ event: 'raiseTopmost', win })
          return true
        },
      },
    },
    {
      setTimeout: (fn, delay) => {
        timers.set(++nextTimer, { fn, at: now + delay })
        return nextTimer
      },
      clearTimeout: (id) => timers.delete(id),
    },
  ).default
  const makeWindow = (initialBounds = null) => {
    let resizable = false
    const resizableCalls = []
    const w = Object.assign(new EventEmitter(), {
      destroyed: false,
      visible: false,
      bounds: initialBounds ? { ...initialBounds } : undefined,
      resizableCalls,
      webContents: { zoomLevel: 0 },
      isDestroyed() {
        return this.destroyed
      },
      isVisible() {
        return this.visible
      },
      hide() {
        this.visible = false
        this.emit('hide')
      },
      showInactive() {
        this.visible = true
        styleEvents.push({ event: 'showInactive', win: this })
        if (driftBoundsOnShow) {
          this.bounds = { ...driftBoundsOnShow }
        }
        this.emit('show')
        styleEvents.push({ event: 'showInactive:end', win: this })
      },
      setResizable(next) {
        resizable = next
        resizableCalls.push(next)
        styleEvents.push({ event: `setResizable:${next}`, win: this })
      },
      setBounds(bounds) {
        styleEvents.push({ event: 'setBounds', win: this })
        if (clampUnresizable && !resizable && this.bounds) {
          this.bounds = {
            ...bounds,
            width: this.bounds.width,
            height: this.bounds.height,
          }
          return
        }
        this.bounds = { ...bounds }
      },
      destroy() {
        this.destroyed = true
        this.emit('closed')
      },
    })
    if (initialBounds) {
      w.getBounds = () => ({ ...w.bounds })
    }
    return w
  }
  return {
    controller,
    settings,
    state,
    input,
    keys,
    blocks,
    makeWindow,
    commands,
    toolWindowCalls,
    raiseTopmostCalls,
    styleEvents,
    release() {
      released = true
      ;[...keys].forEach((fn) => fn({ state: 'UP' }, {}))
    },
    hold() {
      released = false
    },
    pendingCallbacks: () => [...timers.values()].map((timer) => timer.fn),
    tick(ms) {
      now += ms
      const work = [...timers].filter(([, timer]) => timer.at <= now)
      work.forEach(([id, timer]) => {
        timers.delete(id)
        timer.fn()
      })
    },
    keyDown(name) {
      ;[...keys].forEach((fn) => fn({ name, state: 'DOWN' }, {}))
    },
    flush() {
      const work = [...timers.values()]
      timers.clear()
      work.forEach((timer) => timer.fn())
    },
  }
}

test('a quiet hook releases input after 12 seconds without submitting or destroying the overlay', async () => {
  const f = fixture(),
    w = f.makeWindow()
  f.controller.start(w)
  await f.controller.show()
  f.tick(100)
  f.tick(11_999)
  assert.deepEqual(f.blocks, [0, 1])
  assert.equal(w.visible, true)
  f.tick(1)
  assert.deepEqual(f.blocks, [0, 1, 0])
  assert.equal(w.visible, false)
  assert.equal(w.isDestroyed(), false)
  assert.deepEqual(f.commands, [])
  assert.equal(await f.controller.show(), true)
  f.tick(100)
  assert.equal(f.blocks.at(-1), 1)
  w.destroy()
})

test('typing resets the inactivity deadline', async () => {
  const f = fixture(),
    w = f.makeWindow()
  f.controller.start(w)
  await f.controller.show()
  f.tick(100)
  f.tick(11_000)
  f.keyDown('SPACE')
  f.tick(11_999)
  assert.deepEqual(f.blocks, [0, 1])
  f.tick(1)
  assert.deepEqual(f.blocks, [0, 1, 0])
  assert.deepEqual(f.commands, ['spaceLetter'])
  w.destroy()
})

test('an input desktop switch while capture is pending prevents the block', async () => {
  const f = fixture(),
    w = f.makeWindow()
  f.controller.start(w)
  await f.controller.show()
  f.input.desktopActive = false
  f.tick(100)
  assert.equal(f.blocks.includes(1), false)
  assert.equal(w.visible, false)
  w.destroy()
})

test('a foreground change while the shortcut is held cancels the show', async () => {
  const f = fixture(),
    w = f.makeWindow()
  f.controller.start(w)
  f.hold()
  const showing = f.controller.show()
  f.input.foreground = 2n
  f.release()
  assert.equal(await showing, false)
  f.tick(100)
  assert.equal(w.visible, false)
  assert.equal(f.blocks.includes(1), false)
  w.destroy()
})

for (const [description, change] of [
  ['the foreground changes on the same desktop', { foreground: 2n }],
  ['the desktop stops receiving input', { desktopActive: false }],
  ['the desktop query fails', { desktopReadable: false }],
]) {
  test(`input is released without a key event when ${description}`, async () => {
    const f = fixture(),
      w = f.makeWindow()
    f.controller.start(w)
    await f.controller.show()
    f.tick(100)
    Object.assign(f.input, change)
    f.tick(100)
    assert.deepEqual(f.blocks, [0, 1, 0])
    assert.equal(w.visible, false)
    assert.deepEqual(f.commands, [])
    w.destroy()
  })
}

test('an input event after foreground changes is not sent to the overlay', async () => {
  const f = fixture(),
    w = f.makeWindow()
  f.controller.start(w)
  await f.controller.show()
  f.tick(100)
  f.input.foreground = 2n
  f.keyDown('RETURN')
  assert.deepEqual(f.blocks, [0, 1, 0])
  assert.equal(w.visible, false)
  assert.deepEqual(f.commands, [])
  w.destroy()
})

test('a failed native block leaves normal dismissal available without an inactivity deadline', async () => {
  const f = fixture({ canBlock: false }),
    w = f.makeWindow()
  f.controller.start(w)
  await f.controller.show()
  f.tick(100)
  f.tick(12_000)
  assert.equal(w.visible, true)
  f.keyDown('ESCAPE')
  assert.equal(w.visible, false)
  w.destroy()
})

test('delivered Escape hides and releases capture', async () => {
  const f = fixture(),
    w = f.makeWindow()
  f.controller.start(w)
  await f.controller.show()
  f.tick(100)
  f.keyDown('ESCAPE')
  assert.equal(w.visible, false)
  f.tick(100)
  assert.deepEqual(f.blocks, [0, 1, 0])
  assert.deepEqual(f.commands, [])
  w.destroy()
})

test('absent overlay controls never fall back to the messenger or block input', async () => {
  const f = fixture()
  assert.equal(await f.controller.show(), false)
  assert.equal(await f.controller.hide(), false)
  f.controller.setDisplay()
  f.flush()
  assert.equal(f.blocks.includes(1), false)
})
test('disabling during shortcut release cancels a pending show', async () => {
  const f = fixture(),
    w = f.makeWindow()
  f.controller.start(w)
  f.hold()
  const showing = f.controller.show()
  f.settings.enableOverlayWindow = false
  await f.controller.hide()
  w.destroy()
  f.release()
  f.flush()
  assert.equal(await showing, false)
  assert.equal(w.visible, false)
  assert.equal(f.blocks.includes(1), false)
  assert.equal(f.keys.size, 0)
})
test('closing before the delayed block cancels it and replacement shortcuts work', async () => {
  const f = fixture(),
    w = f.makeWindow()
  f.controller.start(w)
  assert.equal(await f.controller.show(), true)
  w.destroy()
  f.flush()
  assert.equal(f.blocks.includes(1), false)
  assert.equal(f.keys.size, 0)
  const replacement = f.makeWindow()
  f.controller.start(replacement)
  assert.equal(await f.controller.isReady(), replacement)
  assert.equal(await f.controller.show(), true)
  f.flush()
  assert.equal(f.blocks.at(-1), 1)
  await f.controller.hide()
  assert.equal(f.blocks.at(-1), 1)
  f.flush()
  assert.equal(f.blocks.at(-1), 0)
  assert.equal(f.state.isShown, false)
  replacement.destroy()
  assert.equal(f.keys.size, 0)
})

test('hiding preserves the input block for the 100 ms submit-key grace period', async () => {
  const f = fixture(),
    w = f.makeWindow()
  f.controller.start(w)
  await f.controller.show()
  f.tick(100)
  assert.equal(f.blocks.at(-1), 1)

  await f.controller.hide()
  assert.equal(w.visible, false)
  assert.equal(f.state.isShown, false)
  assert.equal(f.blocks.at(-1), 1)
  f.tick(99)
  assert.equal(f.blocks.at(-1), 1)
  f.tick(1)
  assert.equal(f.blocks.at(-1), 0)
  w.destroy()
})

test('reopening cancels the old release and rejects a late callback after reblocking', async () => {
  const f = fixture(),
    w = f.makeWindow()
  f.controller.start(w)
  await f.controller.show()
  f.tick(100)
  await f.controller.hide()
  const [lateRelease] = f.pendingCallbacks()
  assert.equal(typeof lateRelease, 'function')

  f.tick(50)
  await f.controller.show()
  const blocksAfterReopen = f.blocks.length
  f.tick(50)
  assert.equal(f.blocks.length, blocksAfterReopen)
  f.tick(50)
  assert.equal(f.blocks.at(-1), 1)
  lateRelease()
  assert.equal(f.blocks.at(-1), 1)
  w.destroy()
})

test('closing during the grace period releases input immediately and cancels the timer', async () => {
  const f = fixture(),
    w = f.makeWindow()
  f.controller.start(w)
  await f.controller.show()
  f.tick(100)
  await f.controller.hide()
  assert.equal(f.blocks.at(-1), 1)

  w.destroy()
  assert.equal(f.blocks.at(-1), 0)
  assert.equal(f.keys.size, 0)
  const blocksAfterClose = f.blocks.length
  f.tick(100)
  assert.equal(f.blocks.length, blocksAfterClose)
})

test('hiding before the delayed block cannot leave a hidden overlay blocking input', async () => {
  const f = fixture(),
    w = f.makeWindow()
  f.controller.start(w)
  await f.controller.show()
  await f.controller.hide()
  f.tick(100)
  assert.equal(w.visible, false)
  assert.equal(f.blocks.includes(1), false)
  assert.equal(f.blocks.at(-1), 0)
  w.destroy()
})

test('recreating the overlay restores saved monitor bounds after display IDs change', async () => {
  const primary = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  }
  const secondary = {
    id: 2,
    bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
  }
  const f = fixture({ displays: [primary, secondary] })
  Object.assign(f.settings, {
    display: secondary.id,
    displayBounds: { ...secondary.bounds },
  })
  const original = f.makeWindow()
  f.controller.start(original)
  await new Promise(setImmediate)
  assert.deepEqual(original.bounds, secondary.bounds)

  // Windows can reuse the saved ID for another monitor after reconnection.
  primary.id = 2
  secondary.id = 3
  f.controller.setDisplay(f.settings.display, f.settings.displayBounds)
  assert.deepEqual(original.bounds, secondary.bounds)
  original.destroy()

  const replacement = f.makeWindow()
  f.controller.start(replacement)
  await new Promise(setImmediate)
  assert.deepEqual(replacement.bounds, secondary.bounds)
  replacement.destroy()
})

test('WS_EX_TOOLWINDOW is applied on overlay start, show, setDisplay, and recreation without redundant show calls', async () => {
  const primary = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  }
  const secondary = {
    id: 2,
    bounds: { x: 1920, y: 0, width: 1280, height: 1024 },
  }
  const f = fixture({ displays: [primary, secondary] })
  const w = f.makeWindow()

  f.controller.start(w)
  assert.deepEqual(f.toolWindowCalls, [w])
  assert.deepEqual(f.styleEvents, [{ event: 'applyToolWindow', win: w }])

  // Initial settings ready triggers setDisplay, which sets bounds and re-applies tool-window style.
  await new Promise(setImmediate)
  assert.deepEqual(f.styleEvents, [
    { event: 'applyToolWindow', win: w },
    { event: 'setBounds', win: w },
    { event: 'applyToolWindow', win: w },
  ])

  // Explicit display switch re-applies WS_EX_TOOLWINDOW after setBounds.
  const beforeSetDisplay = f.styleEvents.length
  f.controller.setDisplay(secondary.id, secondary.bounds)
  assert.deepEqual(f.styleEvents.slice(beforeSetDisplay), [
    { event: 'setBounds', win: w },
    { event: 'applyToolWindow', win: w },
  ])

  // show() applies WS_EX_TOOLWINDOW once before showInactive() and once inside window.on('show'),
  // then raises HWND_TOPMOST after showInactive() returns so the overlay covers the taskbar.
  const beforeShow = f.styleEvents.length
  assert.equal(await f.controller.show(), true)
  assert.deepEqual(f.styleEvents.slice(beforeShow), [
    { event: 'applyToolWindow', win: w },
    { event: 'showInactive', win: w },
    { event: 'applyToolWindow', win: w },
    { event: 'showInactive:end', win: w },
    { event: 'raiseTopmost', win: w },
  ])
  assert.deepEqual(f.toolWindowCalls, [w, w, w, w, w])
  assert.deepEqual(f.raiseTopmostCalls, [w])

  // Recreating the overlay after close applies WS_EX_TOOLWINDOW to the replacement window instance.
  w.destroy()
  const replacement = f.makeWindow()
  const beforeRecreate = f.styleEvents.length
  const callsBeforeRecreate = f.toolWindowCalls.length
  f.controller.start(replacement)
  assert.deepEqual(f.styleEvents.slice(beforeRecreate), [
    { event: 'applyToolWindow', win: replacement },
  ])
  await new Promise(setImmediate)
  assert.deepEqual(f.styleEvents.slice(beforeRecreate), [
    { event: 'applyToolWindow', win: replacement },
    { event: 'setBounds', win: replacement },
    { event: 'applyToolWindow', win: replacement },
  ])

  const beforeReplacementShow = f.styleEvents.length
  assert.equal(await f.controller.show(), true)
  assert.deepEqual(f.styleEvents.slice(beforeReplacementShow), [
    { event: 'applyToolWindow', win: replacement },
    { event: 'showInactive', win: replacement },
    { event: 'applyToolWindow', win: replacement },
    { event: 'showInactive:end', win: replacement },
    { event: 'raiseTopmost', win: replacement },
  ])
  assert.deepEqual(f.toolWindowCalls.slice(callsBeforeRecreate), [
    replacement,
    replacement,
    replacement,
    replacement,
  ])
  assert.deepEqual(f.raiseTopmostCalls, [w, replacement])
  replacement.destroy()
})

test('setDisplay unlocks resizable when Windows clamps a fixed-size display switch and show restores drifted bounds above the taskbar', async () => {
  const primary = {
    id: 1,
    bounds: { x: 0, y: 0, width: 2560, height: 1440 },
  }
  const secondary = {
    id: 2,
    bounds: { x: -1920, y: 252, width: 1920, height: 1080 },
  }
  const driftedWorkArea = { x: -1920, y: 252, width: 1920, height: 1032 }
  const f = fixture({
    displays: [primary, secondary],
    clampUnresizable: true,
    driftBoundsOnShow: driftedWorkArea,
  })
  f.settings.display = secondary.id
  f.settings.displayBounds = { ...secondary.bounds }

  const w = f.makeWindow(primary.bounds)
  f.controller.start(w)
  await new Promise(setImmediate)
  assert.deepEqual(w.bounds, secondary.bounds)
  assert.deepEqual(w.resizableCalls, [true, false])

  const beforeShow = f.styleEvents.length
  assert.equal(await f.controller.show(), true)
  assert.deepEqual(w.bounds, secondary.bounds)
  assert.deepEqual(f.styleEvents.slice(beforeShow), [
    { event: 'applyToolWindow', win: w },
    { event: 'showInactive', win: w },
    { event: 'applyToolWindow', win: w },
    { event: 'showInactive:end', win: w },
    { event: 'setBounds', win: w },
    { event: 'setResizable:true', win: w },
    { event: 'setBounds', win: w },
    { event: 'setResizable:false', win: w },
    { event: 'applyToolWindow', win: w },
    { event: 'raiseTopmost', win: w },
  ])
  assert.deepEqual(f.raiseTopmostCalls, [w])
  w.destroy()
})
