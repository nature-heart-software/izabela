import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import loadTypescript from '../../../../../../tests/load-typescript.cjs'

test('createOverlayWindow opens borderless on full primary display bounds above the taskbar without fullscreen-state placement quirks', async () => {
  const primaryDisplay = {
    id: 1,
    bounds: { x: 0, y: 0, width: 2560, height: 1440 },
    workArea: { x: 0, y: 0, width: 2560, height: 1392 },
  }
  let createdOptions
  const appliedBounds = []
  const alwaysOnTopCalls = []
  const toolWindowCalls = []
  const callOrder = []
  let startedWith

  class FakeBrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      createdOptions = options
      this.webContents = {
        setMaxListeners() {},
      }
    }
    setBounds(bounds) {
      appliedBounds.push(bounds)
      callOrder.push('setBounds')
    }
    setAlwaysOnTop(...args) {
      alwaysOnTopCalls.push(args)
      callOrder.push('setAlwaysOnTop')
    }
    setVisibleOnAllWorkspaces() {
      callOrder.push('setVisibleOnAllWorkspaces')
    }
    setFullScreenable() {
      callOrder.push('setFullScreenable')
    }
    setIgnoreMouseEvents() {
      callOrder.push('setIgnoreMouseEvents')
    }
    async loadURL() {
      callOrder.push('loadURL')
    }
  }

  const createWindow = loadTypescript(
    fileURLToPath(new URL('./window.ts', import.meta.url)),
    {
      electron: {
        app: {},
        BrowserWindow: FakeBrowserWindow,
        screen: {
          getPrimaryDisplay: () => primaryDisplay,
        },
      },
      '@/electron/utils': { createProtocol() {} },
      'electron-postman': { ipcMain: { registerBrowserWindow() {} } },
      '@/teams/overlay/modules/electron-overlay-window': {
        start(win) {
          startedWith = win
          callOrder.push('start')
        },
      },
      '@/utils/electron-window': {
        applyWin32ToolWindowStyle(win) {
          toolWindowCalls.push(win)
          callOrder.push('applyWin32ToolWindowStyle')
        },
      },
    },
    { __importMetaEnv: {}, __dirname: '.' },
  ).default

  const win = await createWindow('overlay')
  assert.equal(createdOptions.fullscreen, undefined)
  assert.equal(createdOptions.x, primaryDisplay.bounds.x)
  assert.equal(createdOptions.y, primaryDisplay.bounds.y)
  assert.equal(createdOptions.width, primaryDisplay.bounds.width)
  assert.equal(createdOptions.height, primaryDisplay.bounds.height)
  assert.equal(createdOptions.show, false)
  assert.equal(createdOptions.frame, false)
  assert.equal(createdOptions.transparent, true)
  assert.equal(createdOptions.resizable, false)
  assert.equal(createdOptions.focusable, false)
  assert.deepEqual(appliedBounds, [primaryDisplay.bounds])
  assert.deepEqual(alwaysOnTopCalls, [[true, 'screen-saver', 1]])
  assert.deepEqual(toolWindowCalls, [win])
  assert.deepEqual(callOrder, [
    'setBounds',
    'setAlwaysOnTop',
    'setVisibleOnAllWorkspaces',
    'setFullScreenable',
    'setIgnoreMouseEvents',
    'applyWin32ToolWindowStyle',
    'loadURL',
    'start',
  ])
  assert.equal(startedWith, win)
})
