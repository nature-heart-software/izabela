import os from 'os'
import koffi from 'koffi'
import BrowserWindow = Electron.Main.BrowserWindow

export const GWL_EXSTYLE = -20
export const WS_EX_TOOLWINDOW = 0x00000080
export const WS_EX_APPWINDOW = 0x00040000
export const DWMWA_CLOAK = 13

const SWP_NOSIZE = 0x0001
const SWP_NOMOVE = 0x0002
const SWP_NOZORDER = 0x0004
const SWP_NOACTIVATE = 0x0010
const SWP_FRAMECHANGED = 0x0020

export const TOOL_WINDOW_SWP_FLAGS =
  SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED

type Win32WindowStyleApi = {
  getWindowExStyle: (hwnd: bigint, index: number) => number | bigint
  setWindowExStyle: (
    hwnd: bigint,
    index: number,
    newStyle: number,
  ) => number | bigint
  setWindowPos: (
    hwnd: bigint,
    insertAfter: number,
    x: number,
    y: number,
    cx: number,
    cy: number,
    flags: number,
  ) => number
}

let cachedWin32Api: Win32WindowStyleApi | null | undefined

type Win32DwmApi = {
  setWindowAttribute: (
    hwnd: bigint,
    attribute: number,
    value: Uint32Array,
    size: number,
  ) => number
}

let cachedWin32DwmApi: Win32DwmApi | null | undefined

const getWin32DwmApi = (): Win32DwmApi | null => {
  if (cachedWin32DwmApi !== undefined) return cachedWin32DwmApi
  if (os.platform() !== 'win32') {
    cachedWin32DwmApi = null
    return null
  }
  try {
    const dwmapi = koffi.load('dwmapi.dll')
    const setWindowAttribute = dwmapi.func(
      'int __stdcall DwmSetWindowAttribute(uintptr_t hwnd, uint32_t dwAttribute, void* pvAttribute, uint32_t cbAttribute)',
    )
    cachedWin32DwmApi = { setWindowAttribute }
  } catch (error) {
    console.error('Failed to load Win32 DWM API:', error)
    cachedWin32DwmApi = null
  }
  return cachedWin32DwmApi
}

const getWin32WindowStyleApi = (): Win32WindowStyleApi | null => {
  if (cachedWin32Api !== undefined) return cachedWin32Api
  if (os.platform() !== 'win32') {
    cachedWin32Api = null
    return null
  }
  try {
    const user32 = koffi.load('user32.dll')
    const is64Bit = os.arch() === 'x64' || os.arch() === 'arm64'
    const getWindowExStyle = is64Bit
      ? user32.func(
          'uintptr_t __stdcall GetWindowLongPtrW(uintptr_t hWnd, int nIndex)',
        )
      : user32.func(
          'uint32_t __stdcall GetWindowLongW(uintptr_t hWnd, int nIndex)',
        )
    const setWindowExStyle = is64Bit
      ? user32.func(
          'uintptr_t __stdcall SetWindowLongPtrW(uintptr_t hWnd, int nIndex, uintptr_t dwNewLong)',
        )
      : user32.func(
          'uint32_t __stdcall SetWindowLongW(uintptr_t hWnd, int nIndex, uint32_t dwNewLong)',
        )
    const setWindowPos = user32.func(
      'int __stdcall SetWindowPos(uintptr_t hWnd, uintptr_t hWndInsertAfter, int X, int Y, int cx, int cy, uint32_t uFlags)',
    )
    cachedWin32Api = {
      getWindowExStyle,
      setWindowExStyle,
      setWindowPos,
    }
  } catch (error) {
    console.error('Failed to load Win32 window style API:', error)
    cachedWin32Api = null
  }
  return cachedWin32Api
}

export const getNativeWindowHandleInt = (win: BrowserWindow) => {
  const hbuf = win.getNativeWindowHandle()

  if (os.endianness() === 'LE') {
    return hbuf.readInt32LE()
  }

  return hbuf.readInt32BE()
}

export const getNativeWindowHandleBigInt = (
  win: BrowserWindow,
): bigint | null => {
  if (typeof win.getNativeWindowHandle !== 'function') return null
  const hbuf = win.getNativeWindowHandle()
  if (!hbuf || hbuf.length < 4) return null

  if (hbuf.length >= 8) {
    return os.endianness() === 'LE'
      ? hbuf.readBigUInt64LE(0)
      : hbuf.readBigUInt64BE(0)
  }

  return BigInt(
    os.endianness() === 'LE' ? hbuf.readUInt32LE(0) : hbuf.readUInt32BE(0),
  )
}

/**
 * Applies Win32 WS_EX_TOOLWINDOW (and strips WS_EX_APPWINDOW) to a BrowserWindow
 * on Windows so Chromium's native window occlusion tracker ignores the overlay
 * instead of treating it as an opaque occluder over background apps.
 */
export const applyWin32ToolWindowStyle = (
  win?: BrowserWindow | null,
): boolean => {
  if (!win || os.platform() !== 'win32') return false
  if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return false

  const api = getWin32WindowStyleApi()
  if (!api) return false

  const hwnd = getNativeWindowHandleBigInt(win)
  if (!hwnd) return false

  const rawStyle = api.getWindowExStyle(hwnd, GWL_EXSTYLE)
  const currentStyle =
    typeof rawStyle === 'bigint'
      ? Number(BigInt.asUintN(32, rawStyle))
      : Number(rawStyle) >>> 0
  const nextStyle = ((currentStyle | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW) >>> 0
  if (nextStyle === currentStyle) return false

  api.setWindowExStyle(hwnd, GWL_EXSTYLE, nextStyle)
  api.setWindowPos(hwnd, 0, 0, 0, 0, 0, TOOL_WINDOW_SWP_FLAGS)
  return true
}

/**
 * Cloaks or uncloaks a BrowserWindow via DWM (DWMWA_CLOAK) on Windows.
 * A cloaked window remains visible to Windows and Chromium so its DirectComposition
 * surface can paint a fresh frame while hidden from the user's screen, eliminating
 * stale-frame flashes on show() without altering WS_EX_TOOLWINDOW or focus behavior.
 */
export const setWin32WindowCloak = (
  win: BrowserWindow | null | undefined,
  cloaked: boolean,
): boolean => {
  if (!win || os.platform() !== 'win32') return false
  if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return false

  const api = getWin32DwmApi()
  if (!api) return false

  const hwnd = getNativeWindowHandleBigInt(win)
  if (!hwnd) return false

  const value = new Uint32Array([cloaked ? 1 : 0])
  return api.setWindowAttribute(hwnd, DWMWA_CLOAK, value, 4) === 0
}
