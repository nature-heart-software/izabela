import { processes } from '@/types/electron'
import { ipcMain } from 'electron-postman'

export const onIPCProcessError = (
  callback: (error: Error, process: string) => any,
) => {
  processes.forEach((process) => {
    ipcMain.on(process, 'error', (payload: { name: string; message: string }) =>
      callback(payload, process),
    )
  })
}

export const onIPCGameOverlayStartIntercept = (callback: () => any) => {
  processes.forEach((process) => {
    ipcMain.on(process, 'game-overlay-start-intercept', () => callback())
  })
}

export const onIPCGameOverlayStopIntercept = (callback: () => any) => {
  processes.forEach((process) => {
    ipcMain.on(process, 'game-overlay-stop-intercept', () => callback())
  })
}

export const emitIPCCancelCurrentMessage = () => {
  ipcMain.sendTo('speech-worker', 'cancel-current-message')
}

export const emitIPCCancelAllMessages = () => {
  ipcMain.sendTo('speech-worker', 'cancel-all-messages')
}

export const emitIPCOverlayInputCharacter = (character: string) => {
  ipcMain.sendTo('overlay', 'overlay-input-character', character)
}

export const emitIPCOverlayInputCommand = (
  command: string,
  args: any[] = [],
) => {
  ipcMain.sendTo('overlay', 'overlay-input-command', [command, ...args])
}

export const emitIPCGameOverlayResize = (size: {
  width: number
  height: number
}) => {
  ipcMain.sendTo('messenger-game-overlay', 'resize', size)
}

export const emitIPCApplyProfile = (id: string) => {
  ipcMain.sendTo('messenger', 'apply-profile', id)
}

export const emitIPCMessengerPrepareShow = (showId: number) => {
  ipcMain.sendTo('messenger', 'messenger-prepare-show', showId)
}

export const emitIPCMessengerCancelShow = (showId: number) => {
  ipcMain.sendTo('messenger', 'messenger-cancel-show', showId)
}

export const onIPCMessengerFrameReady = (callback: (showId: number) => any) => {
  ipcMain.on('messenger', 'messenger-frame-ready', (showId: number) =>
    callback(showId),
  )
}
