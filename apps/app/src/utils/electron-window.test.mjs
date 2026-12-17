import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import loadTypescript from '../../../../tests/load-typescript.cjs'

function loadElectronWindow({
  platform = 'win32',
  arch = 'x64',
  endianness = 'LE',
  initialExStyle = 0x000c0008, // WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_APPWINDOW
  dwmResult = 0,
  throwOnLoad = null,
} = {}) {
  const loadedLibs = []
  const boundSignatures = []
  const calls = []
  let currentStyle = initialExStyle

  const api = loadTypescript(
    fileURLToPath(new URL('./electron-window.ts', import.meta.url)),
    {
      os: {
        platform: () => platform,
        arch: () => arch,
        endianness: () => endianness,
      },
      koffi: {
        load: (libName) => {
          loadedLibs.push(libName)
          if (throwOnLoad === libName) {
            throw new Error(`Failed to load ${libName}`)
          }
          return {
            func: (signature) => {
              boundSignatures.push(signature)
              const fnName = signature.match(/(\w+)\(/)?.[1]
              if (
                fnName === 'GetWindowLongPtrW' ||
                fnName === 'GetWindowLongW'
              ) {
                return (hwnd, index) => {
                  calls.push({ fn: fnName, hwnd, index })
                  return currentStyle
                }
              }
              if (
                fnName === 'SetWindowLongPtrW' ||
                fnName === 'SetWindowLongW'
              ) {
                return (hwnd, index, nextStyle) => {
                  calls.push({ fn: fnName, hwnd, index, nextStyle })
                  const previous = currentStyle
                  currentStyle = nextStyle
                  return previous
                }
              }
              if (fnName === 'SetWindowPos') {
                return (hwnd, insertAfter, x, y, cx, cy, flags) => {
                  calls.push({
                    fn: fnName,
                    hwnd,
                    insertAfter,
                    x,
                    y,
                    cx,
                    cy,
                    flags,
                  })
                  return 1
                }
              }
              if (fnName === 'DwmSetWindowAttribute') {
                return (hwnd, attribute, value, size) => {
                  calls.push({
                    fn: fnName,
                    hwnd,
                    attribute,
                    isUint32Array:
                      Object.prototype.toString.call(value) ===
                      '[object Uint32Array]',
                    byteLength: value?.byteLength,
                    value: value[0],
                    size,
                  })
                  return dwmResult
                }
              }
              throw new Error(`Unexpected Win32 signature: ${signature}`)
            },
          }
        },
      },
    },
  )

  return {
    api,
    loadedLibs,
    boundSignatures,
    calls,
    getStyle: () => currentStyle,
    setStyle: (value) => {
      currentStyle = value
    },
  }
}

function makeHwndBuffer(value, bytes = 8) {
  const buf = Buffer.alloc(bytes)
  if (bytes >= 8) {
    buf.writeBigUInt64LE(BigInt(value), 0)
  } else {
    buf.writeUInt32LE(Number(value), 0)
  }
  return buf
}

test('applyWin32ToolWindowStyle sets WS_EX_TOOLWINDOW, strips WS_EX_APPWINDOW, and notifies SetWindowPos on Windows x64', () => {
  const f = loadElectronWindow({
    platform: 'win32',
    arch: 'x64',
    initialExStyle: 0x000c0008, // WS_EX_TOPMOST (0x8) | WS_EX_APPWINDOW (0x40000) | WS_EX_LAYERED (0x80000)
  })
  const hwndValue = 0x0000000012345678n
  const win = {
    isDestroyed: () => false,
    getNativeWindowHandle: () => makeHwndBuffer(hwndValue, 8),
  }

  const changed = f.api.applyWin32ToolWindowStyle(win)
  assert.equal(changed, true)
  assert.deepEqual(f.loadedLibs, ['user32.dll'])
  assert.ok(f.boundSignatures.some((s) => s.includes('GetWindowLongPtrW')))
  assert.ok(f.boundSignatures.some((s) => s.includes('SetWindowLongPtrW')))
  assert.ok(f.boundSignatures.some((s) => s.includes('SetWindowPos')))

  const expectedStyle =
    ((0x000c0008 | f.api.WS_EX_TOOLWINDOW) & ~f.api.WS_EX_APPWINDOW) >>> 0
  assert.equal(f.getStyle(), expectedStyle)
  assert.equal((f.getStyle() & f.api.WS_EX_TOOLWINDOW) !== 0, true)
  assert.equal((f.getStyle() & f.api.WS_EX_APPWINDOW) === 0, true)
  // Preserves unrelated flags like WS_EX_TOPMOST and WS_EX_LAYERED.
  assert.equal((f.getStyle() & 0x00080008) === 0x00080008, true)

  assert.deepEqual(f.calls, [
    { fn: 'GetWindowLongPtrW', hwnd: hwndValue, index: f.api.GWL_EXSTYLE },
    {
      fn: 'SetWindowLongPtrW',
      hwnd: hwndValue,
      index: f.api.GWL_EXSTYLE,
      nextStyle: expectedStyle,
    },
    {
      fn: 'SetWindowPos',
      hwnd: hwndValue,
      insertAfter: 0,
      x: 0,
      y: 0,
      cx: 0,
      cy: 0,
      flags: f.api.TOOL_WINDOW_SWP_FLAGS,
    },
  ])

  // Calling again while WS_EX_TOOLWINDOW is already applied is an idempotent no-op.
  const callsBefore = f.calls.length
  assert.equal(f.api.applyWin32ToolWindowStyle(win), false)
  assert.equal(f.calls.length, callsBefore + 1)
  assert.equal(f.calls.at(-1).fn, 'GetWindowLongPtrW')
})

test('applyWin32ToolWindowStyle re-applies WS_EX_TOOLWINDOW if Electron resets extended styles', () => {
  const f = loadElectronWindow({
    platform: 'win32',
    arch: 'x64',
    initialExStyle: 0x00000008,
  })
  const win = {
    isDestroyed: () => false,
    getNativeWindowHandle: () => makeHwndBuffer(0xabcd, 8),
  }

  assert.equal(f.api.applyWin32ToolWindowStyle(win), true)
  assert.equal((f.getStyle() & f.api.WS_EX_TOOLWINDOW) !== 0, true)

  // Simulate Electron clearing WS_EX_TOOLWINDOW on show / setIgnoreMouseEvents.
  f.setStyle(0x00040008)
  assert.equal(f.api.applyWin32ToolWindowStyle(win), true)
  assert.equal((f.getStyle() & f.api.WS_EX_TOOLWINDOW) !== 0, true)
  assert.equal((f.getStyle() & f.api.WS_EX_APPWINDOW) === 0, true)
})

test('applyWin32ToolWindowStyle uses GetWindowLongW/SetWindowLongW on 32-bit Windows', () => {
  const f = loadElectronWindow({
    platform: 'win32',
    arch: 'ia32',
    initialExStyle: 0x00000008,
  })
  const win = {
    isDestroyed: () => false,
    getNativeWindowHandle: () => makeHwndBuffer(0x00420010, 4),
  }

  assert.equal(f.api.applyWin32ToolWindowStyle(win), true)
  assert.ok(f.boundSignatures.some((s) => s.includes('GetWindowLongW(')))
  assert.ok(f.boundSignatures.some((s) => s.includes('SetWindowLongW(')))
  assert.equal(f.calls[0].fn, 'GetWindowLongW')
  assert.equal(f.calls[0].hwnd, 0x00420010n)
  assert.equal(f.calls[1].fn, 'SetWindowLongW')
})

test('applyWin32ToolWindowStyle is a safe no-op off Windows or for destroyed/zero handles', () => {
  const mac = loadElectronWindow({ platform: 'darwin' })
  const win = {
    isDestroyed: () => false,
    getNativeWindowHandle: () => makeHwndBuffer(0x1234, 8),
  }
  assert.equal(mac.api.applyWin32ToolWindowStyle(win), false)
  assert.deepEqual(mac.loadedLibs, [])

  const win32 = loadElectronWindow({ platform: 'win32' })
  assert.equal(
    win32.api.applyWin32ToolWindowStyle({
      isDestroyed: () => true,
      getNativeWindowHandle: () => makeHwndBuffer(0x1234, 8),
    }),
    false,
  )
  assert.equal(
    win32.api.applyWin32ToolWindowStyle({
      isDestroyed: () => false,
      getNativeWindowHandle: () => makeHwndBuffer(0, 8),
    }),
    false,
  )
  assert.equal(win32.calls.length, 0)
})

test('setWin32WindowCloak calls DwmSetWindowAttribute(DWMWA_CLOAK) on Windows and is a no-op elsewhere', () => {
  const f = loadElectronWindow({ platform: 'win32', arch: 'x64' })
  const win = {
    isDestroyed: () => false,
    getNativeWindowHandle: () => makeHwndBuffer(0x4206c2, 8),
  }

  assert.equal(f.api.setWin32WindowCloak(win, true), true)
  assert.equal(f.api.setWin32WindowCloak(win, false), true)
  assert.deepEqual(f.loadedLibs, ['dwmapi.dll'])
  assert.deepEqual(f.calls, [
    {
      fn: 'DwmSetWindowAttribute',
      hwnd: 0x4206c2n,
      attribute: f.api.DWMWA_CLOAK,
      isUint32Array: true,
      byteLength: 4,
      value: 1,
      size: 4,
    },
    {
      fn: 'DwmSetWindowAttribute',
      hwnd: 0x4206c2n,
      attribute: f.api.DWMWA_CLOAK,
      isUint32Array: true,
      byteLength: 4,
      value: 0,
      size: 4,
    },
  ])

  const mac = loadElectronWindow({ platform: 'darwin' })
  assert.equal(mac.api.setWin32WindowCloak(win, true), false)
  assert.deepEqual(mac.loadedLibs, [])

  // Handles null, destroyed, zero HWND, non-zero HRESULT, and dwmapi load failure safely.
  assert.equal(f.api.setWin32WindowCloak(null, true), false)
  assert.equal(
    f.api.setWin32WindowCloak(
      {
        isDestroyed: () => true,
        getNativeWindowHandle: () => makeHwndBuffer(1, 8),
      },
      true,
    ),
    false,
  )
  assert.equal(
    f.api.setWin32WindowCloak(
      {
        isDestroyed: () => false,
        getNativeWindowHandle: () => makeHwndBuffer(0, 8),
      },
      true,
    ),
    false,
  )

  const failingHr = loadElectronWindow({
    platform: 'win32',
    dwmResult: -2147024809,
  })
  assert.equal(failingHr.api.setWin32WindowCloak(win, true), false)

  const failingLoad = loadElectronWindow({
    platform: 'win32',
    throwOnLoad: 'dwmapi.dll',
  })
  assert.equal(failingLoad.api.setWin32WindowCloak(win, true), false)
})
