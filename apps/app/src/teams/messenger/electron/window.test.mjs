import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import loadTypescript from '../../../../../../tests/load-typescript.cjs'

test('createMessengerWindow opens frameless on the primary display workArea without fullscreen', async () => {
  const primaryDisplay = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1032 },
  }
  let createdOptions
  const appliedBounds = []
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
    }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setFullScreenable() {}
    setMenu() {}
    async loadURL() {}
  }

  const displayUtils = loadTypescript(
    fileURLToPath(
      new URL('../../../features/display/utils.ts', import.meta.url),
    ),
  )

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
      '@/features/display/utils': displayUtils,
    },
    { __importMetaEnv: {}, __dirname: '.' },
  ).default

  const win = await createWindow('messenger')
  assert.equal(createdOptions.fullscreen, undefined)
  assert.equal(createdOptions.frame, false)
  assert.equal(createdOptions.transparent, true)
  assert.deepEqual(
    {
      x: createdOptions.x,
      y: createdOptions.y,
      width: createdOptions.width,
      height: createdOptions.height,
    },
    primaryDisplay.workArea,
  )
  assert.deepEqual(appliedBounds, [primaryDisplay.workArea])
  win.emit('ready-to-show')
  assert.equal(startedWith, win)
})
