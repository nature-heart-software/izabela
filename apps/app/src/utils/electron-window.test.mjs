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
  lastErrorOnGet = 0,
  lastErrorOnSet = 0,
  setWindowPosResult = 1,
  throwOnLoad = null,
  throwOnCall = null,
} = {}) {
  const loadedLibs = []
  const boundSignatures = []
  const calls = []
  let currentStyle = initialExStyle
  let lastError = 0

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
              if (fnName === 'SetLastError') {
                return (errorCode) => {
                  calls.push({ fn: fnName, errorCode })
                  if (throwOnCall === fnName) {
                    throw new Error(`Mock ${fnName} failure`)
                  }
                  lastError = errorCode
                }
              }
              if (fnName === 'GetLastError') {
                return () => {
                  calls.push({ fn: fnName })
                  if (throwOnCall === fnName) {
                    throw new Error(`Mock ${fnName} failure`)
                  }
                  return lastError
                }
              }
              if (
                fnName === 'GetWindowLongPtrW' ||
                fnName === 'GetWindowLongW'
              ) {
                return (hwnd, index) => {
                  calls.push({ fn: fnName, hwnd, index })
                  if (throwOnCall === fnName) {
                    throw new Error(`Mock ${fnName} failure`)
                  }
                  if (lastErrorOnGet !== 0) {
                    lastError = lastErrorOnGet
                    return typeof currentStyle === 'bigint' ? 0n : 0
                  }
                  return currentStyle
                }
              }
              if (
                fnName === 'SetWindowLongPtrW' ||
                fnName === 'SetWindowLongW'
              ) {
                return (hwnd, index, nextStyle) => {
                  calls.push({ fn: fnName, hwnd, index, nextStyle })
                  if (throwOnCall === fnName) {
                    throw new Error(`Mock ${fnName} failure`)
                  }
                  if (lastErrorOnSet !== 0) {
                    lastError = lastErrorOnSet
                    return typeof currentStyle === 'bigint' ? 0n : 0
                  }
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
                  if (throwOnCall === fnName) {
                    throw new Error(`Mock ${fnName} failure`)
                  }
                  return setWindowPosResult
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
                  if (throwOnCall === fnName) {
                    throw new Error(`Mock ${fnName} failure`)
                  }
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

function makeHwndBuffer(value, bytes = 8, endianness = 'LE') {
  const buf = Buffer.alloc(bytes)
  if (bytes >= 8) {
    if (endianness === 'BE') {
      buf.writeBigUInt64BE(BigInt(value), 0)
    } else {
      buf.writeBigUInt64LE(BigInt(value), 0)
    }
  } else {
    if (endianness === 'BE') {
      buf.writeUInt32BE(Number(value), 0)
    } else {
      buf.writeUInt32LE(Number(value), 0)
    }
  }
  return buf
}

test('exported Win32 constants match official Win32 values', () => {
  const f = loadElectronWindow()
  assert.equal(f.api.GWL_EXSTYLE, -20)
  assert.equal(f.api.WS_EX_TOOLWINDOW, 0x80)
  assert.equal(f.api.WS_EX_APPWINDOW, 0x40000)
  assert.equal(f.api.TOOL_WINDOW_SWP_FLAGS, 0x0637)
  assert.equal(f.api.HWND_TOPMOST, -1)
  assert.equal(f.api.TOPMOST_RAISE_SWP_FLAGS, 0x0213)
  assert.equal(f.api.DWMWA_CLOAK, 13)
})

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
  assert.deepEqual(f.loadedLibs, ['user32.dll', 'kernel32.dll'])
  assert.ok(
    f.boundSignatures.includes(
      'intptr_t __stdcall GetWindowLongPtrW(uintptr_t hWnd, int nIndex)',
    ),
  )
  assert.ok(
    f.boundSignatures.includes(
      'intptr_t __stdcall SetWindowLongPtrW(uintptr_t hWnd, int nIndex, intptr_t dwNewLong)',
    ),
  )
  assert.ok(
    f.boundSignatures.includes(
      'int __stdcall SetWindowPos(uintptr_t hWnd, intptr_t hWndInsertAfter, int X, int Y, int cx, int cy, uint32_t uFlags)',
    ),
  )
  assert.ok(f.boundSignatures.some((s) => s.includes('SetLastError(')))
  assert.ok(f.boundSignatures.some((s) => s.includes('GetLastError(')))

  // Expected: 0x000c0008 -> add 0x80, strip 0x40000 => 0x00080088
  assert.equal(f.getStyle(), 0x00080088)
  assert.equal((f.getStyle() & 0x80) !== 0, true)
  assert.equal((f.getStyle() & 0x40000) === 0, true)
  // Preserves unrelated flags like WS_EX_TOPMOST and WS_EX_LAYERED.
  assert.equal((f.getStyle() & 0x00080008) === 0x00080008, true)

  assert.deepEqual(f.calls, [
    { fn: 'SetLastError', errorCode: 0 },
    { fn: 'GetWindowLongPtrW', hwnd: hwndValue, index: -20 },
    { fn: 'SetLastError', errorCode: 0 },
    {
      fn: 'SetWindowLongPtrW',
      hwnd: hwndValue,
      index: -20,
      nextStyle: 0x00080088,
    },
    {
      fn: 'SetWindowPos',
      hwnd: hwndValue,
      insertAfter: 0,
      x: 0,
      y: 0,
      cx: 0,
      cy: 0,
      flags: 0x0637,
    },
  ])

  // Calling again while WS_EX_TOOLWINDOW is already applied is an idempotent no-op.
  const callsBefore = f.calls.length
  assert.equal(f.api.applyWin32ToolWindowStyle(win), false)
  assert.equal(f.calls.length, callsBefore + 2)
  assert.deepEqual(f.calls.slice(callsBefore), [
    { fn: 'SetLastError', errorCode: 0 },
    { fn: 'GetWindowLongPtrW', hwnd: hwndValue, index: -20 },
  ])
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
  assert.equal(f.getStyle(), 0x00000088)

  // Simulate Electron clearing WS_EX_TOOLWINDOW on show / setIgnoreMouseEvents.
  f.setStyle(0x00040008)
  assert.equal(f.api.applyWin32ToolWindowStyle(win), true)
  assert.equal(f.getStyle(), 0x00000088)
  assert.equal((f.getStyle() & 0x80) !== 0, true)
  assert.equal((f.getStyle() & 0x40000) === 0, true)
})

test('applyWin32ToolWindowStyle handles bigint rawStyle including sign-extended negative / bit-31-set 64-bit values', () => {
  // Sign-extended 64-bit LONG_PTR with bit 31 set: 0xffffffff800c0008 -> -0x7ff3fff8n
  const signExtendedStyle = BigInt.asIntN(64, 0xffffffff800c0008n)
  assert.equal(signExtendedStyle < 0n, true)

  const f = loadElectronWindow({
    platform: 'win32',
    arch: 'x64',
    initialExStyle: signExtendedStyle,
  })
  const win = {
    isDestroyed: () => false,
    getNativeWindowHandle: () => makeHwndBuffer(0x9999, 8),
  }

  assert.equal(f.api.applyWin32ToolWindowStyle(win), true)
  // Low 32 bits 0x800c0008 -> add 0x80, strip 0x40000 => 0x80080088
  assert.equal(f.getStyle(), 0x80080088)

  // Re-reading a sign-extended negative bigint that already has WS_EX_TOOLWINDOW is a no-op.
  f.setStyle(BigInt.asIntN(64, 0xffffffff80080088n))
  const callsBefore = f.calls.length
  assert.equal(f.api.applyWin32ToolWindowStyle(win), false)
  assert.equal(
    f.calls.slice(callsBefore).some((c) => c.fn === 'SetWindowLongPtrW'),
    false,
  )

  // Positive bigint rawStyle is also handled cleanly.
  const positiveBigInt = loadElectronWindow({
    platform: 'win32',
    arch: 'x64',
    initialExStyle: 0x000c0008n,
  })
  assert.equal(positiveBigInt.api.applyWin32ToolWindowStyle(win), true)
  assert.equal(positiveBigInt.getStyle(), 0x00080088)
})

test('applyWin32ToolWindowStyle aborts without mutating style when GetWindowLongPtrW fails with GetLastError !== 0', () => {
  const win = {
    isDestroyed: () => false,
    getNativeWindowHandle: () => makeHwndBuffer(0x1111, 8),
  }

  for (const initialExStyle of [0x000c0008, 0, 0n]) {
    const f = loadElectronWindow({
      platform: 'win32',
      arch: 'x64',
      initialExStyle,
      lastErrorOnGet: 1400, // ERROR_INVALID_WINDOW_HANDLE
    })
    assert.equal(f.api.applyWin32ToolWindowStyle(win), false)
    assert.equal(f.getStyle(), initialExStyle)
    assert.deepEqual(f.calls, [
      { fn: 'SetLastError', errorCode: 0 },
      { fn: 'GetWindowLongPtrW', hwnd: 0x1111n, index: -20 },
      { fn: 'GetLastError' },
    ])
  }

  // Legitimate 0 extended style (GetLastError === 0) still applies WS_EX_TOOLWINDOW.
  const zeroStyleOk = loadElectronWindow({
    platform: 'win32',
    arch: 'x64',
    initialExStyle: 0,
    lastErrorOnGet: 0,
  })
  assert.equal(zeroStyleOk.api.applyWin32ToolWindowStyle(win), true)
  assert.equal(zeroStyleOk.getStyle(), 0x80)
})

test('applyWin32ToolWindowStyle returns false and skips SetWindowPos when SetWindowLongPtrW fails with GetLastError !== 0', () => {
  const win = {
    isDestroyed: () => false,
    getNativeWindowHandle: () => makeHwndBuffer(0x2222, 8),
  }

  for (const initialExStyle of [0x000c0008, 0x000c0008n]) {
    const f = loadElectronWindow({
      platform: 'win32',
      arch: 'x64',
      initialExStyle,
      lastErrorOnSet: 5, // ERROR_ACCESS_DENIED
    })
    assert.equal(f.api.applyWin32ToolWindowStyle(win), false)
    assert.equal(f.getStyle(), initialExStyle)
    assert.deepEqual(f.calls, [
      { fn: 'SetLastError', errorCode: 0 },
      { fn: 'GetWindowLongPtrW', hwnd: 0x2222n, index: -20 },
      { fn: 'SetLastError', errorCode: 0 },
      {
        fn: 'SetWindowLongPtrW',
        hwnd: 0x2222n,
        index: -20,
        nextStyle: 0x00080088,
      },
      { fn: 'GetLastError' },
    ])
  }
})

test('applyWin32ToolWindowStyle returns false when SetWindowPos returns 0', () => {
  const f = loadElectronWindow({
    platform: 'win32',
    arch: 'x64',
    initialExStyle: 0x000c0008,
    setWindowPosResult: 0,
  })
  const win = {
    isDestroyed: () => false,
    getNativeWindowHandle: () => makeHwndBuffer(0x3333, 8),
  }

  assert.equal(f.api.applyWin32ToolWindowStyle(win), false)
  assert.equal(f.calls.at(-1).fn, 'SetWindowPos')
  assert.equal(f.calls.at(-1).flags, 0x0637)
})

test('applyWin32ToolWindowStyle uses GetWindowLongW/SetWindowLongW on 32-bit Windows and PtrW on arm64', () => {
  const f32 = loadElectronWindow({
    platform: 'win32',
    arch: 'ia32',
    initialExStyle: 0x00000008,
  })
  const win32 = {
    isDestroyed: () => false,
    getNativeWindowHandle: () => makeHwndBuffer(0x00420010, 4),
  }

  assert.equal(f32.api.applyWin32ToolWindowStyle(win32), true)
  assert.ok(f32.boundSignatures.some((s) => s.includes('GetWindowLongW(')))
  assert.ok(f32.boundSignatures.some((s) => s.includes('SetWindowLongW(')))
  const getCall32 = f32.calls.find((c) => c.fn === 'GetWindowLongW')
  const setCall32 = f32.calls.find((c) => c.fn === 'SetWindowLongW')
  assert.equal(getCall32.hwnd, 0x00420010n)
  assert.equal(setCall32.nextStyle, 0x00000088)

  const fArm64 = loadElectronWindow({
    platform: 'win32',
    arch: 'arm64',
    initialExStyle: 0x00040008,
  })
  const winArm64 = {
    isDestroyed: () => false,
    getNativeWindowHandle: () => makeHwndBuffer(0x0000000100420010n, 8),
  }

  assert.equal(fArm64.api.applyWin32ToolWindowStyle(winArm64), true)
  assert.ok(
    fArm64.boundSignatures.includes(
      'intptr_t __stdcall GetWindowLongPtrW(uintptr_t hWnd, int nIndex)',
    ),
  )
  assert.ok(
    fArm64.boundSignatures.includes(
      'intptr_t __stdcall SetWindowLongPtrW(uintptr_t hWnd, int nIndex, intptr_t dwNewLong)',
    ),
  )
  assert.equal(fArm64.getStyle(), 0x00000088)
})

test('getNativeWindowHandleBigInt handles null/undefined, short buffers, throwing getters, and big-endian buffers', () => {
  const le = loadElectronWindow({ platform: 'win32', endianness: 'LE' })
  assert.equal(le.api.getNativeWindowHandleBigInt(null), null)
  assert.equal(le.api.getNativeWindowHandleBigInt(undefined), null)
  assert.equal(le.api.getNativeWindowHandleBigInt({}), null)
  assert.equal(
    le.api.getNativeWindowHandleBigInt({
      getNativeWindowHandle: () => Buffer.alloc(3),
    }),
    null,
  )
  assert.equal(
    le.api.getNativeWindowHandleBigInt({
      getNativeWindowHandle: () => Buffer.alloc(0),
    }),
    null,
  )
  assert.equal(
    le.api.getNativeWindowHandleBigInt({
      getNativeWindowHandle: () => {
        throw new Error('Object has been destroyed')
      },
    }),
    null,
  )

  const be = loadElectronWindow({ platform: 'win32', endianness: 'BE' })
  assert.equal(
    be.api.getNativeWindowHandleBigInt({
      getNativeWindowHandle: () => makeHwndBuffer(0x0102030405060708n, 8, 'BE'),
    }),
    0x0102030405060708n,
  )
  assert.equal(
    be.api.getNativeWindowHandleBigInt({
      getNativeWindowHandle: () => makeHwndBuffer(0x11223344, 4, 'BE'),
    }),
    0x11223344n,
  )
})

test('applyWin32ToolWindowStyle handles load failure with cached null, invalid windows, and throwing getters/FFI safely', () => {
  const mac = loadElectronWindow({ platform: 'darwin' })
  const win = {
    isDestroyed: () => false,
    getNativeWindowHandle: () => makeHwndBuffer(0x1234, 8),
  }
  assert.equal(mac.api.applyWin32ToolWindowStyle(win), false)
  assert.deepEqual(mac.loadedLibs, [])

  const win32 = loadElectronWindow({ platform: 'win32' })
  assert.equal(win32.api.applyWin32ToolWindowStyle(null), false)
  assert.equal(win32.api.applyWin32ToolWindowStyle(undefined), false)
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
  assert.equal(
    win32.api.applyWin32ToolWindowStyle({
      isDestroyed: () => false,
      getNativeWindowHandle: () => Buffer.alloc(2),
    }),
    false,
  )
  assert.equal(
    win32.api.applyWin32ToolWindowStyle({
      isDestroyed: () => false,
      getNativeWindowHandle: () => {
        throw new Error('Object has been destroyed')
      },
    }),
    false,
  )
  assert.equal(win32.calls.length, 0)

  // user32.dll load failure caches null so subsequent calls do not retry koffi.load.
  const failingUser32 = loadElectronWindow({
    platform: 'win32',
    throwOnLoad: 'user32.dll',
  })
  assert.equal(failingUser32.api.applyWin32ToolWindowStyle(win), false)
  assert.equal(failingUser32.api.applyWin32ToolWindowStyle(win), false)
  assert.deepEqual(failingUser32.loadedLibs, ['user32.dll'])

  // kernel32.dll load failure also caches null cleanly.
  const failingKernel32 = loadElectronWindow({
    platform: 'win32',
    throwOnLoad: 'kernel32.dll',
  })
  assert.equal(failingKernel32.api.applyWin32ToolWindowStyle(win), false)
  assert.equal(failingKernel32.api.applyWin32ToolWindowStyle(win), false)
  assert.deepEqual(failingKernel32.loadedLibs, ['user32.dll', 'kernel32.dll'])

  // Throwing FFI calls never propagate exceptions out of applyWin32ToolWindowStyle.
  for (const fnName of [
    'SetLastError',
    'GetWindowLongPtrW',
    'SetWindowLongPtrW',
    'SetWindowPos',
  ]) {
    const throwingFfi = loadElectronWindow({
      platform: 'win32',
      throwOnCall: fnName,
    })
    assert.equal(throwingFfi.api.applyWin32ToolWindowStyle(win), false)
  }
})

test('setWin32WindowCloak calls DwmSetWindowAttribute(DWMWA_CLOAK) on Windows and handles errors safely', () => {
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
      attribute: 13,
      isUint32Array: true,
      byteLength: 4,
      value: 1,
      size: 4,
    },
    {
      fn: 'DwmSetWindowAttribute',
      hwnd: 0x4206c2n,
      attribute: 13,
      isUint32Array: true,
      byteLength: 4,
      value: 0,
      size: 4,
    },
  ])

  const mac = loadElectronWindow({ platform: 'darwin' })
  assert.equal(mac.api.setWin32WindowCloak(win, true), false)
  assert.deepEqual(mac.loadedLibs, [])

  // Handles null, undefined, destroyed, zero HWND, short buffer, throwing getter, non-zero HRESULT, load failure, and throwing FFI.
  assert.equal(f.api.setWin32WindowCloak(null, true), false)
  assert.equal(f.api.setWin32WindowCloak(undefined, true), false)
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
  assert.equal(
    f.api.setWin32WindowCloak(
      {
        isDestroyed: () => false,
        getNativeWindowHandle: () => Buffer.alloc(3),
      },
      true,
    ),
    false,
  )
  assert.equal(
    f.api.setWin32WindowCloak(
      {
        isDestroyed: () => false,
        getNativeWindowHandle: () => {
          throw new Error('Object has been destroyed')
        },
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
  assert.equal(failingLoad.api.setWin32WindowCloak(win, true), false)
  assert.deepEqual(failingLoad.loadedLibs, ['dwmapi.dll'])

  const throwingDwm = loadElectronWindow({
    platform: 'win32',
    throwOnCall: 'DwmSetWindowAttribute',
  })
  assert.equal(throwingDwm.api.setWin32WindowCloak(win, true), false)
})

test('raiseWin32TopmostWindow calls SetWindowPos(HWND_TOPMOST) without activating and handles errors safely', () => {
  const f = loadElectronWindow({ platform: 'win32', arch: 'x64' })
  const win = {
    isDestroyed: () => false,
    getNativeWindowHandle: () => makeHwndBuffer(0x55aa11, 8),
  }

  assert.equal(f.api.raiseWin32TopmostWindow(win), true)
  assert.deepEqual(f.loadedLibs, ['user32.dll', 'kernel32.dll'])
  assert.deepEqual(f.calls, [
    {
      fn: 'SetWindowPos',
      hwnd: 0x55aa11n,
      insertAfter: -1,
      x: 0,
      y: 0,
      cx: 0,
      cy: 0,
      flags: 0x0213,
    },
  ])

  const mac = loadElectronWindow({ platform: 'darwin' })
  assert.equal(mac.api.raiseWin32TopmostWindow(win), false)
  assert.deepEqual(mac.loadedLibs, [])

  assert.equal(f.api.raiseWin32TopmostWindow(null), false)
  assert.equal(f.api.raiseWin32TopmostWindow(undefined), false)
  assert.equal(
    f.api.raiseWin32TopmostWindow({
      isDestroyed: () => true,
      getNativeWindowHandle: () => makeHwndBuffer(1, 8),
    }),
    false,
  )
  assert.equal(
    f.api.raiseWin32TopmostWindow({
      isDestroyed: () => false,
      getNativeWindowHandle: () => makeHwndBuffer(0, 8),
    }),
    false,
  )
  assert.equal(
    f.api.raiseWin32TopmostWindow({
      isDestroyed: () => false,
      getNativeWindowHandle: () => Buffer.alloc(2),
    }),
    false,
  )
  assert.equal(
    f.api.raiseWin32TopmostWindow({
      isDestroyed: () => false,
      getNativeWindowHandle: () => {
        throw new Error('Object has been destroyed')
      },
    }),
    false,
  )

  const zeroResult = loadElectronWindow({
    platform: 'win32',
    setWindowPosResult: 0,
  })
  assert.equal(zeroResult.api.raiseWin32TopmostWindow(win), false)

  const failingLoad = loadElectronWindow({
    platform: 'win32',
    throwOnLoad: 'user32.dll',
  })
  assert.equal(failingLoad.api.raiseWin32TopmostWindow(win), false)
  assert.equal(failingLoad.api.raiseWin32TopmostWindow(win), false)
  assert.deepEqual(failingLoad.loadedLibs, ['user32.dll'])

  const throwingPos = loadElectronWindow({
    platform: 'win32',
    throwOnCall: 'SetWindowPos',
  })
  assert.equal(throwingPos.api.raiseWin32TopmostWindow(win), false)
})
