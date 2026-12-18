import { mainProcess, processes } from '@/types/electron'
import { IzabelaMessage } from '@/modules/izabela/types'

const { ipc } = window

export const emitIPCProcessError = (payload: {
  name: string
  message: string
}) => {
  ipc.sendTo(mainProcess, 'error', payload)
}

export const emitIPCGameOverlayStartIntercept = () => {
  ipc.sendTo(mainProcess, 'game-overlay-start-intercept')
}

export const emitIPCGameOverlayStopIntercept = () => {
  ipc.sendTo(mainProcess, 'game-overlay-stop-intercept')
}

type IPCSayPayload = string | IzabelaMessage

export const onIPCSay = (callback: (payload: IPCSayPayload) => any) => {
  processes.forEach((process) => {
    ipc.on(process, 'say', callback)
  })
}

export const emitIPCSay = (payload: IPCSayPayload) => {
  ipc.sendTo('speech-worker', 'say', payload)
}

export const onIPCCancelCurrentMessage = (callback: () => any) => {
  processes.forEach((process) => {
    ipc.on(process, 'cancel-current-message', callback)
  })
}

export const onIPCCancelAllMessages = (callback: () => void) => {
  processes.forEach((process) => {
    ipc.on(process, 'cancel-all-messages', callback)
  })
}

export const onIPCOverlayInputCharacter = (callback: (key: any) => void) => {
  processes.forEach((process) => {
    ipc.on(process, 'overlay-input-character', callback)
  })
}

export const onIPCOverlayInputCommand = (callback: (args: any[]) => void) => {
  processes.forEach((process) => {
    ipc.on(process, 'overlay-input-command', callback)
  })
}

export const onIPCGameOverlayResize = (
  callback: (size: { width: number; height: number }) => void,
) => {
  processes.forEach((process) => {
    ipc.on(process, 'resize', callback)
  })
}

export const onIPCApplyProfile = (callback: (id: string) => void) => {
  processes.forEach((process) => {
    ipc.on(process, 'apply-profile', callback)
  })
}

const messengerPrepareShowListeners = new Set<(showId: number) => void>()
const messengerCancelShowListeners = new Set<(showId: number) => void>()

export const onIPCMessengerPrepareShow = (
  callback: (showId: number) => void,
) => {
  if (messengerPrepareShowListeners.size === 0) {
    ipc.on(mainProcess, 'messenger-prepare-show', (showId: number) => {
      for (const listener of [...messengerPrepareShowListeners]) {
        listener(showId)
      }
    })
  }
  messengerPrepareShowListeners.add(callback)
  return () => {
    messengerPrepareShowListeners.delete(callback)
    if (messengerPrepareShowListeners.size === 0) {
      ipc.removeAllListeners(mainProcess, 'messenger-prepare-show')
    }
  }
}

export const onIPCMessengerCancelShow = (
  callback: (showId: number) => void,
) => {
  if (messengerCancelShowListeners.size === 0) {
    ipc.on(mainProcess, 'messenger-cancel-show', (showId: number) => {
      for (const listener of [...messengerCancelShowListeners]) {
        listener(showId)
      }
    })
  }
  messengerCancelShowListeners.add(callback)
  return () => {
    messengerCancelShowListeners.delete(callback)
    if (messengerCancelShowListeners.size === 0) {
      ipc.removeAllListeners(mainProcess, 'messenger-cancel-show')
    }
  }
}

export const emitIPCMessengerFrameReady = (showId: number) => {
  ipc.sendTo(mainProcess, 'messenger-frame-ready', showId)
}
