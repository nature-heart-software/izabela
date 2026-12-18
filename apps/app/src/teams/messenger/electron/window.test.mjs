import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import loadTypescript from '../../../../../../tests/load-typescript.cjs'

test('createMessengerWindow opens borderless on full primary display bounds so the backdrop covers fullscreen games without fullscreen-state placement quirks', async () => {
  const primaryDisplay = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1032 },
  }
  let createdOptions
  const appliedBounds = []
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
    setAlwaysOnTop() {
      callOrder.push('setAlwaysOnTop')
    }
    setVisibleOnAllWorkspaces() {
      callOrder.push('setVisibleOnAllWorkspaces')
    }
    setFullScreenable() {
      callOrder.push('setFullScreenable')
    }
    setMenu() {
      callOrder.push('setMenu')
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
      '@/teams/messenger/modules/electron-messenger-window': {
        start(win) {
          startedWith = win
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

  const win = await createWindow('messenger')
  assert.equal(createdOptions.fullscreen, undefined)
  assert.equal(createdOptions.x, primaryDisplay.bounds.x)
  assert.equal(createdOptions.y, primaryDisplay.bounds.y)
  assert.equal(createdOptions.width, primaryDisplay.bounds.width)
  assert.equal(createdOptions.height, primaryDisplay.bounds.height)
  assert.equal(createdOptions.frame, false)
  assert.equal(createdOptions.transparent, true)
  assert.deepEqual(appliedBounds, [primaryDisplay.bounds])
  assert.deepEqual(toolWindowCalls, [win])
  assert.deepEqual(callOrder, [
    'setBounds',
    'setAlwaysOnTop',
    'setVisibleOnAllWorkspaces',
    'setFullScreenable',
    'setMenu',
    'applyWin32ToolWindowStyle',
    'loadURL',
  ])
  win.emit('ready-to-show')
  assert.equal(startedWith, win)
})
