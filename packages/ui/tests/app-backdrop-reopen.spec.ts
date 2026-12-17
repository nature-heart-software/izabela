// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import * as Vue from 'vue'
import { compileScript, parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const filename = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../apps/app/src/teams/messenger/components/NvBackground.vue',
)
const source = readFileSync(filename, 'utf8')
const wrappers: VueWrapper[] = []
const timers = new Map<number, () => void>()
let timerId = 0
const rafCallbacks = new Map<number, (now: number) => void>()
let rafId = 0
let now = 1000
const listeners: Array<
  [
    string,
    EventListenerOrEventListenerObject,
    boolean | AddEventListenerOptions | undefined,
  ]
> = []
beforeEach(() => {
  now = 1000
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (name, listener, options) => {
      if (name === 'focus' || name === 'blur')
        listeners.push([name, listener, options])
      add(name, listener, options)
    },
  )
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    const id = ++rafId
    rafCallbacks.set(id, callback)
    return id
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    rafCallbacks.delete(id)
  })
})
const tick = async () => {
  await Vue.nextTick()
}
const stepFrame = (deltaMs = 16) => {
  now += deltaMs
  const pending = [...rafCallbacks.entries()]
  rafCallbacks.clear()
  for (const [, callback] of pending) callback(now)
}

function fixture(initiallyFocused = false, isGameOverlay = false) {
  const stopIntercept = vi.fn()
  const frameReadyIds: number[] = []
  let prepareShowHandler: ((showId: number) => void) | null = null
  let cancelShowHandler: ((showId: number) => void) | null = null
  const state = Vue.reactive({
    isInputFocused: initiallyFocused,
    isShown: false,
    isFocused: false,
    focusContext: 'keyboard',
  })
  const input = document.createElement('input')
  document.body.append(input)
  input.focus()
  const compiled = compileScript(parse(source, { filename }).descriptor, {
    id: filename,
    inlineTemplate: true,
  }).content
  const code = ts.transpileModule(compiled, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText
  const module = { exports: {} as { default: Vue.Component } }
  const imports: Record<string, unknown> = {
    vue: Vue,
    '@/styled-system/css': {
      css: (style: Record<string, unknown>) =>
        style.opacity === 0 ? 'fixture-backdrop' : '',
    },
    '@/modules/vue-hitboxes/NvHitbox.vue': {
      default: Vue.defineComponent({
        render: () => Vue.h('div', { 'data-backdrop-hitbox': '' }),
      }),
      __esModule: true,
    },
    '@/teams/messenger/store': { useMessengerWindowStore: () => state },
    '@/features/settings/store': {
      useSettingsStore: () => ({ backgroundDimOpacity: 50 }),
    },
    '@/consts.ts': { isGameOverlay },
    '@/electron/events/renderer': {
      emitIPCGameOverlayStopIntercept: stopIntercept,
      onIPCMessengerPrepareShow: (callback: (showId: number) => void) => {
        prepareShowHandler = callback
        return () => {
          if (prepareShowHandler === callback) prepareShowHandler = null
        }
      },
      onIPCMessengerCancelShow: (callback: (showId: number) => void) => {
        cancelShowHandler = callback
        return () => {
          if (cancelShowHandler === callback) cancelShowHandler = null
        }
      },
      emitIPCMessengerFrameReady: (showId: number) => {
        frameReadyIds.push(showId)
      },
    },
  }
  const scheduled = (fn: () => void) => {
    const id = ++timerId
    timers.set(id, fn)
    return id
  }
  new Function(
    'require',
    'module',
    'exports',
    'setTimeout',
    'clearTimeout',
    code,
  )(
    (id: string) => {
      if (Object.hasOwn(imports, id)) return imports[id]
      throw new Error(`Unexpected backdrop dependency: ${id}`)
    },
    module,
    module.exports,
    scheduled,
    (id: number) => timers.delete(id),
  )
  const wrapper = mount(module.exports.default, { attachTo: document.body })
  wrappers.push(wrapper)
  const element = wrapper.element as HTMLElement
  const finishFades = () => {
    if (rafCallbacks.size === 0) return
    stepFrame(16) // anchor frame
    stepFrame(300) // finish 300ms ease-out
  }
  const flushOldHide = async () => {
    const pending = [...timers.values()]
    timers.clear()
    for (const callback of pending) callback()
    await tick()
    finishFades()
  }
  const open = async () => {
    state.isShown = true
    state.isFocused = true
    window.dispatchEvent(new Event('focus'))
    await tick()
  }
  const close = async () => {
    state.isFocused = false
    state.isShown = false
    window.dispatchEvent(new Event('blur'))
    await tick()
  }
  const assertFocusedBackdrop = () => {
    expect(document.activeElement).toBe(input)
    expect(state.isInputFocused).toBe(true)
    expect(wrapper.find('[data-backdrop-hitbox]').exists()).toBe(true)
    expect(Number(element.style.opacity)).toBe(1)
  }
  return {
    state,
    input,
    wrapper,
    element,
    finishFades,
    flushOldHide,
    open,
    close,
    assertFocusedBackdrop,
    stopIntercept,
    emitPrepareShow: (showId: number) => prepareShowHandler?.(showId),
    emitCancelShow: (showId: number) => cancelShowHandler?.(showId),
    frameReadyIds: () => [...frameReadyIds],
  }
}

afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  for (const [name, listener, options] of listeners.splice(0)) {
    window.removeEventListener(name, listener, options)
  }
  vi.restoreAllMocks()
  timers.clear()
  rafCallbacks.clear()
  document.body.innerHTML = ''
})

describe('application backdrop across shortcut reopen', () => {
  it('survives repeated native blur/focus in the same turn with one monotonic fade', async () => {
    const f = fixture()
    await f.open()
    f.state.isInputFocused = true
    await tick()
    f.finishFades()
    for (let cycle = 0; cycle < 5; cycle++) {
      window.dispatchEvent(new Event('blur'))
      window.dispatchEvent(new Event('focus'))
      await tick()
      expect(document.activeElement).toBe(f.input)
      expect(rafCallbacks.size).toBe(1)
      let previous = 0
      stepFrame(16) // anchor frame at 0
      expect(Number(f.element.style.opacity)).toBe(0)
      for (const delta of [30, 60, 90, 120]) {
        stepFrame(delta)
        const opacity = Number(f.element.style.opacity)
        expect(opacity).toBeGreaterThanOrEqual(previous)
        previous = opacity
      }
      expect(rafCallbacks.size).toBe(0)
      await f.flushOldHide()
      f.assertFocusedBackdrop()
    }
  })

  it('retains the outside-click grace period for a genuine input blur', async () => {
    const f = fixture()
    await f.open()
    f.state.isInputFocused = true
    await tick()
    f.finishFades()
    f.state.isInputFocused = false
    await tick()
    expect(f.wrapper.find('[data-backdrop-hitbox]').exists()).toBe(true)
    expect(timers.size).toBe(1)
    await f.flushOldHide()
    expect(f.wrapper.find('[data-backdrop-hitbox]').exists()).toBe(false)
    expect(Number(f.element.style.opacity)).toBe(0)
  })

  it('does not show a backdrop for native focus without input focus', async () => {
    const f = fixture()
    await f.open()
    await f.flushOldHide()
    expect(f.wrapper.find('[data-backdrop-hitbox]').exists()).toBe(false)
  })

  it('retains the game-overlay click shield and stop-intercept action', async () => {
    const f = fixture(false, true)
    await f.wrapper.get('[data-backdrop-hitbox]').trigger('click')
    expect(f.stopIntercept).toHaveBeenCalledOnce()
    await f.close()
    expect(f.wrapper.find('[data-backdrop-hitbox]').exists()).toBe(true)
  })

  it('removes native listeners, pending hides and fades when unmounted', async () => {
    const f = fixture()
    await f.open()
    f.state.isInputFocused = true
    await tick()
    f.state.isInputFocused = false
    await tick()
    expect(timers.size).toBe(1)
    f.wrapper.unmount()
    wrappers.splice(wrappers.indexOf(f.wrapper), 1)
    expect(timers.size).toBe(0)
    expect(rafCallbacks.size).toBe(0)
    const rafSpy = vi.mocked(window.requestAnimationFrame)
    rafSpy.mockClear()
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(new Event('focus'))
    expect(rafSpy).not.toHaveBeenCalled()
  })

  it('restores the backdrop when the input remains focused across close and reopen', async () => {
    const f = fixture()
    await f.open()
    f.state.isInputFocused = true
    await tick()
    f.finishFades()
    f.assertFocusedBackdrop()
    await f.close()
    expect(document.activeElement).toBe(f.input)
    expect(f.state.isInputFocused).toBe(true)
    await f.open()
    f.finishFades()
    f.assertFocusedBackdrop()
    await f.flushOldHide()
    f.assertFocusedBackdrop()
  })

  it('does not let the previous close timer hide a newly focused reopened backdrop', async () => {
    const f = fixture()
    await f.open()
    f.state.isInputFocused = true
    await tick()
    f.finishFades()
    await f.close()
    // The shared focus notification can arrive while the native window is
    // hidden. Once reopened, DOM and shared input focus remain true throughout.
    f.state.isInputFocused = false
    await tick()
    await f.open()
    f.state.isInputFocused = true
    await tick()
    f.finishFades()
    f.assertFocusedBackdrop()
    await f.flushOldHide()
    f.assertFocusedBackdrop()
  })

  it('waits two cloaked frames on prepare-show before emitting frame-ready and fading in', async () => {
    const f = fixture()
    f.emitPrepareShow(1)
    await f.open()
    f.state.isInputFocused = true
    await tick()
    expect(Number(f.element.style.opacity)).toBe(0)
    expect(f.frameReadyIds()).toEqual([])
    stepFrame(16)
    expect(Number(f.element.style.opacity)).toBe(0)
    expect(f.frameReadyIds()).toEqual([])
    stepFrame(16)
    expect(Number(f.element.style.opacity)).toBe(0)
    expect(f.frameReadyIds()).toEqual([1])
    f.finishFades()
    f.assertFocusedBackdrop()
  })
})
