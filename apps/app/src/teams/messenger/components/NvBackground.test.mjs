import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test, { after } from 'node:test'
import { parse, compileScript } from '@vue/compiler-sfc'
import { JSDOM } from 'jsdom'
import loadTypescript from '../../../../../../tests/load-typescript.cjs'

const dom = new JSDOM('<!doctype html><html><body></body></html>')
const globals = [
  'window',
  'document',
  'Element',
  'HTMLElement',
  'SVGElement',
  'Node',
]
const previousGlobals = new Map(
  globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
)
for (const key of globals) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    writable: true,
    value: dom.window[key],
  })
}
const vue = await import('vue')
after(() => {
  dom.window.close()
  for (const key of globals) {
    const previous = previousGlobals.get(key)
    if (previous) Object.defineProperty(globalThis, key, previous)
    else delete globalThis[key]
  }
})

function mountBackdrop(t, { isGameOverlay = false } = {}) {
  const filename = fileURLToPath(new URL('./NvBackground.vue', import.meta.url))
  const { descriptor } = parse(readFileSync(filename, 'utf8'), { filename })
  const script = compileScript(descriptor, {
    id: filename,
    inlineTemplate: true,
  })

  const messengerWindowStore = vue.reactive({
    isShown: false,
    isFocused: false,
    isInputFocused: false,
    focusContext: 'keyboard',
  })
  const settingsStore = vue.reactive({
    backgroundDimOpacity: 50,
  })

  let hidden = true
  let hasFocus = false
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => hidden,
  })
  document.hasFocus = () => hasFocus

  let nextRafId = 1
  const rafCallbacks = new Map()
  let nextTimerId = 1
  const timers = new Map()
  let now = 1000
  let prepareShowHandler = null
  let cancelShowHandler = null
  const frameReadyIds = []

  window.requestAnimationFrame = (callback) => {
    const id = nextRafId++
    rafCallbacks.set(id, callback)
    return id
  }
  window.cancelAnimationFrame = (id) => {
    rafCallbacks.delete(id)
  }

  const fakeSetTimeout = (callback, delay) => {
    const id = nextTimerId++
    timers.set(id, { callback, delay })
    return id
  }
  const fakeClearTimeout = (id) => {
    timers.delete(id)
  }

  const component = loadTypescript(
    filename,
    {
      vue,
      '@/styled-system/css': { css: () => '' },
      '@/modules/vue-hitboxes/NvHitbox.vue': {
        __esModule: true,
        default: {
          name: 'NvHitbox',
          setup: () => () => vue.h('div', { 'data-backdrop-hitbox': 'true' }),
        },
      },
      '@/teams/messenger/store': {
        useMessengerWindowStore: () => messengerWindowStore,
      },
      '@/features/settings/store': {
        useSettingsStore: () => settingsStore,
      },
      '@/consts.ts': { isGameOverlay },
      '@/electron/events/renderer': {
        emitIPCGameOverlayStopIntercept() {},
        onIPCMessengerPrepareShow(callback) {
          prepareShowHandler = callback
          return () => {
            if (prepareShowHandler === callback) prepareShowHandler = null
          }
        },
        onIPCMessengerCancelShow(callback) {
          cancelShowHandler = callback
          return () => {
            if (cancelShowHandler === callback) cancelShowHandler = null
          }
        },
        emitIPCMessengerFrameReady(showId) {
          frameReadyIds.push(showId)
        },
      },
    },
    {
      window,
      document,
      setTimeout: fakeSetTimeout,
      clearTimeout: fakeClearTimeout,
    },
    script.content,
  ).default

  const root = document.createElement('div')
  document.body.append(root)
  const app = vue.createApp(component)
  t.after(() => {
    app.unmount()
    root.remove()
  })
  app.mount(root)

  const backgroundEl = root.firstElementChild

  const stepFrame = (deltaMs = 16) => {
    now += deltaMs
    const pending = [...rafCallbacks.entries()]
    rafCallbacks.clear()
    for (const [, callback] of pending) {
      callback(now)
    }
  }

  const flushTimers = () => {
    const pending = [...timers.entries()]
    timers.clear()
    for (const [, entry] of pending) {
      entry.callback()
    }
  }

  const setHidden = (nextHidden) => {
    hidden = nextHidden
    document.dispatchEvent(new dom.window.Event('visibilitychange'))
  }

  const emitWindowFocus = () => {
    hasFocus = true
    window.dispatchEvent(new dom.window.Event('focus'))
  }

  const emitWindowBlur = () => {
    hasFocus = false
    window.dispatchEvent(new dom.window.Event('blur'))
  }

  return {
    root,
    backgroundEl,
    messengerWindowStore,
    stepFrame,
    flushTimers,
    setHidden,
    emitWindowFocus,
    emitWindowBlur,
    emitPrepareShow: (showId) => prepareShowHandler?.(showId),
    emitCancelShow: (showId) => cancelShowHandler?.(showId),
    unmount: () => app.unmount(),
    frameReadyIds: () => [...frameReadyIds],
    pendingRafCount: () => rafCallbacks.size,
    pendingTimerCount: () => timers.size,
    opacity: () => Number(backgroundEl.style.opacity || 0),
    hasHitbox: () => Boolean(root.querySelector('[data-backdrop-hitbox]')),
  }
}

test('hiding mid-fade-out cancels the hide transition so reopening starts cleanly at 0 and fades to 1 once', async (t) => {
  const f = mountBackdrop(t)

  // Open and focus input -> fade in 0 -> 1.
  f.setHidden(false)
  f.messengerWindowStore.isShown = true
  f.emitWindowFocus()
  f.messengerWindowStore.isFocused = true
  f.messengerWindowStore.isInputFocused = true
  await vue.nextTick()

  assert.equal(f.opacity(), 0)
  f.stepFrame(16) // anchor frame
  assert.equal(f.opacity(), 0)
  f.stepFrame(300) // finish fade-in
  assert.equal(f.opacity(), 1)
  assert.equal(f.pendingRafCount(), 0)

  // Input blurs while window stays open -> 100ms delay -> fade-out starts.
  f.messengerWindowStore.isInputFocused = false
  assert.equal(f.pendingTimerCount(), 1)
  f.flushTimers()
  f.stepFrame(16) // anchor frame at 1
  f.stepFrame(60) // mid-fade-out
  const midFadeOut = f.opacity()
  assert.ok(midFadeOut > 0 && midFadeOut < 1)
  assert.equal(f.pendingRafCount(), 1)

  // Window hides without another blur event (e.g. already blurred or direct hide).
  f.messengerWindowStore.isShown = false
  f.setHidden(true)
  await vue.nextTick()
  assert.equal(f.opacity(), 0)
  assert.equal(f.pendingRafCount(), 0)
  assert.equal(f.pendingTimerCount(), 0)
  assert.equal(f.hasHitbox(), false)

  // Long hidden pause (10 seconds), then reopen -> must animate monotonically 0 -> 1.
  f.stepFrame(10_000)
  assert.equal(f.opacity(), 0)

  f.setHidden(false)
  f.messengerWindowStore.isShown = true
  f.emitWindowFocus()
  f.messengerWindowStore.isFocused = true
  f.messengerWindowStore.isInputFocused = true
  await vue.nextTick()

  const samples = [f.opacity()]
  f.stepFrame(400) // even a large gap before first live frame must anchor at 0
  samples.push(f.opacity())
  for (let i = 0; i < 6; i++) {
    f.stepFrame(50)
    samples.push(f.opacity())
  }

  assert.equal(samples[0], 0)
  assert.equal(samples[1], 0)
  for (let i = 2; i < samples.length; i++) {
    assert.ok(
      samples[i] >= samples[i - 1],
      `expected monotonic fade-in, got ${samples.join(', ')}`,
    )
  }
  assert.equal(samples.at(-1), 1)
  assert.equal(f.pendingRafCount(), 0)
})

test('window blur resets opacity immediately without spawning a new fade-out animation', async (t) => {
  const f = mountBackdrop(t)

  f.setHidden(false)
  f.messengerWindowStore.isShown = true
  f.emitWindowFocus()
  f.messengerWindowStore.isFocused = true
  f.messengerWindowStore.isInputFocused = true
  f.stepFrame(16)
  f.stepFrame(300)
  assert.equal(f.opacity(), 1)

  f.emitWindowBlur()
  assert.equal(f.opacity(), 0)
  assert.equal(f.pendingRafCount(), 0)
  assert.equal(f.pendingTimerCount(), 0)
})

test('pending 100ms input-blur timer is cancelled on hide and cannot start a hidden fade-out', async (t) => {
  const f = mountBackdrop(t)

  f.setHidden(false)
  f.messengerWindowStore.isShown = true
  f.emitWindowFocus()
  f.messengerWindowStore.isFocused = true
  f.messengerWindowStore.isInputFocused = true
  f.stepFrame(16)
  f.stepFrame(300)
  assert.equal(f.opacity(), 1)

  // Input blurs (starts 100ms timer), then window hides before 100ms expires.
  f.messengerWindowStore.isInputFocused = false
  assert.equal(f.pendingTimerCount(), 1)
  f.messengerWindowStore.isShown = false
  f.setHidden(true)

  assert.equal(f.pendingTimerCount(), 0)
  assert.equal(f.pendingRafCount(), 0)
  assert.equal(f.opacity(), 0)

  // Reopening with mouse (input stays unfocused) must keep opacity at 0.
  f.setHidden(false)
  f.messengerWindowStore.isShown = true
  f.emitWindowFocus()
  f.messengerWindowStore.isFocused = true
  f.stepFrame(16)
  assert.equal(f.opacity(), 0)
  assert.equal(f.pendingRafCount(), 0)
})

test('reopening when input retained focus across hide still restores and animates cleanly once', async (t) => {
  const f = mountBackdrop(t)

  f.setHidden(false)
  f.messengerWindowStore.isShown = true
  f.emitWindowFocus()
  f.messengerWindowStore.isFocused = true
  f.messengerWindowStore.isInputFocused = true
  f.stepFrame(16)
  f.stepFrame(300)
  assert.equal(f.opacity(), 1)

  // Hide while Electron retains isInputFocused = true.
  f.emitWindowBlur()
  f.messengerWindowStore.isFocused = false
  f.messengerWindowStore.isShown = false
  f.setHidden(true)
  assert.equal(f.opacity(), 0)
  assert.equal(f.pendingRafCount(), 0)

  // Reopen: native focus arrives before isShown/isFocused IPC patches.
  f.setHidden(false)
  f.emitWindowFocus()
  assert.equal(f.opacity(), 0)
  assert.equal(f.pendingRafCount(), 0)

  f.messengerWindowStore.isShown = true
  f.messengerWindowStore.isFocused = true
  assert.equal(f.pendingRafCount(), 1)
  f.stepFrame(16) // anchor frame
  assert.equal(f.opacity(), 0)
  f.stepFrame(150)
  assert.ok(f.opacity() > 0.5 && f.opacity() < 1)
  f.stepFrame(150)
  assert.equal(f.opacity(), 1)
})

test('game overlay keeps its click-outside hitbox mounted without animating opacity', async (t) => {
  const f = mountBackdrop(t, { isGameOverlay: true })
  await vue.nextTick()
  assert.equal(f.hasHitbox(), true)
  assert.equal(f.opacity(), 0)
  assert.equal(f.pendingRafCount(), 0)
})

test('prepare-show holds opacity at 0 for two cloaked frames, emits frame-ready, then fades in smoothly once', async (t) => {
  const f = mountBackdrop(t)

  // Main cloaks window and sends prepare-show before window.show() + focus().
  f.emitPrepareShow(7)
  f.setHidden(false)
  f.messengerWindowStore.isShown = true
  f.emitWindowFocus()
  f.messengerWindowStore.isFocused = true
  f.messengerWindowStore.isInputFocused = true
  await vue.nextTick()

  // Hitbox mounts while cloaked, but opacity stays strictly 0 until frame-ready.
  assert.equal(f.hasHitbox(), true)
  assert.equal(f.opacity(), 0)
  assert.deepEqual(f.frameReadyIds(), [])

  // Frame 1 paints opacity:0 onto DirectComposition while still cloaked.
  f.stepFrame(16)
  assert.equal(f.opacity(), 0)
  assert.deepEqual(f.frameReadyIds(), [])

  // Frame 2 confirms Frame 1 committed, emits frame-ready to uncloak, and queues fade-in.
  f.stepFrame(16)
  assert.equal(f.opacity(), 0)
  assert.deepEqual(f.frameReadyIds(), [7])
  assert.equal(f.pendingRafCount(), 1)

  // Fade-in anchors at 0 on the next frame, then eases monotonically to 1.
  f.stepFrame(16)
  assert.equal(f.opacity(), 0)
  f.stepFrame(150)
  assert.ok(f.opacity() > 0.5 && f.opacity() < 1)
  f.stepFrame(150)
  assert.equal(f.opacity(), 1)
  assert.equal(f.pendingRafCount(), 0)
})

test('prepare-show does not count hidden rAFs and survives a trailing isShown:false from prior close', async (t) => {
  const f = mountBackdrop(t)

  // Window is currently hidden when prepare-show arrives (before window.show()).
  f.emitPrepareShow(11)
  assert.equal(f.pendingRafCount(), 0)
  f.stepFrame(16)
  f.stepFrame(16)
  assert.deepEqual(f.frameReadyIds(), [])

  // Trailing isShown:false from a rapid prior close must not cancel the pending reveal.
  f.messengerWindowStore.isShown = true
  f.messengerWindowStore.isShown = false
  assert.deepEqual(f.frameReadyIds(), [])

  // Once document becomes visible, two visible frames run before frame-ready is emitted.
  f.setHidden(false)
  f.messengerWindowStore.isShown = true
  f.emitWindowFocus()
  f.messengerWindowStore.isFocused = true
  f.messengerWindowStore.isInputFocused = true
  assert.equal(f.pendingRafCount(), 1)
  f.stepFrame(16)
  assert.deepEqual(f.frameReadyIds(), [])
  f.stepFrame(16)
  assert.deepEqual(f.frameReadyIds(), [11])
})

test('prepare-show resets stale showBackground hitbox on mouse reopen and cancel-show aborts in-flight reveal', async (t) => {
  const f = mountBackdrop(t)

  // Open with input focused so showBackground + hitbox are mounted.
  f.setHidden(false)
  f.messengerWindowStore.isShown = true
  f.emitWindowFocus()
  f.messengerWindowStore.isFocused = true
  f.messengerWindowStore.isInputFocused = true
  await vue.nextTick()
  assert.equal(f.hasHitbox(), true)

  // Rapid mouse reopen (isInputFocused becomes false) via prepare-show must clear showBackground.
  f.messengerWindowStore.isInputFocused = false
  f.emitPrepareShow(12)
  await vue.nextTick()
  assert.equal(f.hasHitbox(), false)
  assert.equal(f.opacity(), 0)

  // Explicit cancel-show from hide() cancels pending reveal before frame-ready fires.
  f.emitCancelShow(12)
  assert.equal(f.pendingRafCount(), 0)
  f.stepFrame(16)
  f.stepFrame(16)
  assert.deepEqual(f.frameReadyIds(), [])
})

test('unmounting mid-reveal cancels pending reveal rAFs and IPC listeners', async (t) => {
  const f = mountBackdrop(t)
  f.setHidden(false)
  f.emitPrepareShow(13)
  assert.equal(f.pendingRafCount(), 1)
  f.unmount()
  assert.equal(f.pendingRafCount(), 0)
  f.stepFrame(16)
  f.stepFrame(16)
  assert.deepEqual(f.frameReadyIds(), [])
})
