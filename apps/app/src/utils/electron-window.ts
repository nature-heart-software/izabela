import os from 'os'
import koffi from 'koffi'
import BrowserWindow = Electron.Main.BrowserWindow

export const GWL_EXSTYLE = -20
export const WS_EX_TOOLWINDOW = 0x00000080
export const WS_EX_APPWINDOW = 0x00040000
export const DWMWA_CLOAK = 13
export const HWND_TOPMOST = -1

const SWP_NOSIZE = 0x0001
const SWP_NOMOVE = 0x0002
const SWP_NOZORDER = 0x0004
const SWP_NOACTIVATE = 0x0010
const SWP_FRAMECHANGED = 0x0020
const SWP_NOOWNERZORDER = 0x0200
const SWP_NOSENDCHANGING = 0x0400

export const TOOL_WINDOW_SWP_FLAGS =
  SWP_NOMOVE |
  SWP_NOSIZE |
  SWP_NOZORDER |
  SWP_NOACTIVATE |
  SWP_FRAMECHANGED |
  SWP_NOOWNERZORDER |
  SWP_NOSENDCHANGING

export const TOPMOST_RAISE_SWP_FLAGS =
  SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER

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
  setLastError: (errorCode: number) => void
  getLastError: () => number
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
    const kernel32 = koffi.load('kernel32.dll')
    const is64Bit = os.arch() === 'x64' || os.arch() === 'arm64'
    const getWindowExStyle = is64Bit
      ? user32.func(
          'intptr_t __stdcall GetWindowLongPtrW(uintptr_t hWnd, int nIndex)',
        )
      : user32.func(
          'uint32_t __stdcall GetWindowLongW(uintptr_t hWnd, int nIndex)',
        )
    const setWindowExStyle = is64Bit
      ? user32.func(
          'intptr_t __stdcall SetWindowLongPtrW(uintptr_t hWnd, int nIndex, intptr_t dwNewLong)',
        )
      : user32.func(
          'uint32_t __stdcall SetWindowLongW(uintptr_t hWnd, int nIndex, uint32_t dwNewLong)',
        )
    const setWindowPos = user32.func(
      'int __stdcall SetWindowPos(uintptr_t hWnd, intptr_t hWndInsertAfter, int X, int Y, int cx, int cy, uint32_t uFlags)',
    )
    const setLastError = kernel32.func(
      'void __stdcall SetLastError(uint32_t dwErrCode)',
    )
    const getLastError = kernel32.func('uint32_t __stdcall GetLastError()')
    cachedWin32Api = {
      getWindowExStyle,
      setWindowExStyle,
      setWindowPos,
      setLastError,
      getLastError,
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
  win?: BrowserWindow | null,
): bigint | null => {
  if (!win || typeof win.getNativeWindowHandle !== 'function') return null

  let hbuf: Buffer
  try {
    hbuf = win.getNativeWindowHandle()
  } catch {
    return null
  }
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

  try {
    api.setLastError(0)
    const rawStyle = api.getWindowExStyle(hwnd, GWL_EXSTYLE)
    if ((rawStyle === 0 || rawStyle === 0n) && api.getLastError() !== 0) {
      return false
    }

    const currentStyle =
      typeof rawStyle === 'bigint'
        ? Number(BigInt.asUintN(32, rawStyle))
        : Number(rawStyle) >>> 0
    const nextStyle =
      ((currentStyle | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW) >>> 0
    if (nextStyle === currentStyle) return false

    api.setLastError(0)
    const prevStyle = api.setWindowExStyle(hwnd, GWL_EXSTYLE, nextStyle)
    if ((prevStyle === 0 || prevStyle === 0n) && api.getLastError() !== 0) {
      return false
    }

    return api.setWindowPos(hwnd, 0, 0, 0, 0, 0, TOOL_WINDOW_SWP_FLAGS) !== 0
  } catch (error) {
    console.error('Failed to apply Win32 tool window style:', error)
    return false
  }
}

/**
 * Re-asserts HWND_TOPMOST z-order without activating or moving the window.
 * On Windows, showing an inactive or previously cloaked full-display overlay
 * can leave it below Shell_TrayWnd / Shell_SecondaryTrayWnd; re-raising it to
 * HWND_TOPMOST places it above the taskbar without stealing foreground focus.
 */
export const raiseWin32TopmostWindow = (
  win?: BrowserWindow | null,
): boolean => {
  if (!win || os.platform() !== 'win32') return false
  if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return false

  const api = getWin32WindowStyleApi()
  if (!api) return false

  const hwnd = getNativeWindowHandleBigInt(win)
  if (!hwnd) return false

  try {
    return (
      api.setWindowPos(
        hwnd,
        HWND_TOPMOST,
        0,
        0,
        0,
        0,
        TOPMOST_RAISE_SWP_FLAGS,
      ) !== 0
    )
  } catch (error) {
    console.error('Failed to raise Win32 topmost window:', error)
    return false
  }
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

  try {
    const value = new Uint32Array([cloaked ? 1 : 0])
    return api.setWindowAttribute(hwnd, DWMWA_CLOAK, value, 4) === 0
  } catch (error) {
    console.error('Failed to set Win32 window cloak:', error)
    return false
  }
}
