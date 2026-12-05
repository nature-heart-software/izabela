import { v4 as uuid } from 'uuid'
import mitt from 'mitt'
import { Promise } from 'bluebird'
import { getEngineById } from '@/modules/speech-engine-manager'
import { getMediaDeviceByLabel } from '@/utils/media-devices'
import { useSettingsStore } from '@/features/settings/store'
import { blobToBase64, Deferred } from '@packages/toolbox'
import {
  useMessagesStore,
  usePlayingMessageStore,
} from '@/features/messages/store'
import { IzabelaMessageEvent, IzabelaMessagePayload } from './types'
import hash from 'object-hash'
import { reportProviderError } from '@/features/session-errors/report'
import { MEDIA_ERR_SRC_NOT_SUPPORTED, toPlaybackError } from './playback-error'

type DownloadResponse = Blob | Response

/**
 * Whether fetching `url` reaches a remote server. A malformed or relative URL,
 * credentials in the URL, or a data:, blob: or file: URL make fetch fail
 * locally, with a TypeError whose message echoes the URL (and any key in it).
 */
function isRemoteAudioUrl(url: unknown) {
  try {
    const { protocol, username, password } = new URL(String(url))
    return (
      (protocol === 'http:' || protocol === 'https:') && !username && !password
    )
  } catch {
    return false
  }
}

export default (messagePayload: IzabelaMessagePayload) => {
  const {
    id: existingId,
    engine: engineName,
    excludeFromHistory,
    disableAutoplay,
    credentials,
    payload,
  } = messagePayload
  const id = existingId || uuid()
  const audio = new Audio()
  const emitter = mitt()
  const audioDownloaded = Deferred()
  const audioLoaded = Deferred()
  const playingMessageStore = usePlayingMessageStore()
  let audioElements: (HTMLAudioElement | null)[] = []
  let cancelled = false
  let finished = false
  const objectUrls = new Set<string>()
  const streamCleanups = new Set<() => void>()
  const endedOutputs = new Set<HTMLAudioElement>()
  // Session errors cover provider and network failures only. Failures that
  // come from the provider's request or its audio data are marked where they
  // happen; everything else (missing engine, output devices, autoplay policy,
  // cache, internal state) still ends the message but is never reported.
  // External audio that is not a valid remote URL is a local input error:
  // none of its fetch or read failures are provider failures.
  const providerFailures = new Set<unknown>()
  const fromProvider =
    engineName !== 'external-audio' || isRemoteAudioUrl(payload?.url)
  const markProviderFailure = (error: unknown) => {
    if (fromProvider) providerFailures.add(error)
    return error
  }
  const createObjectURL = (source: Blob | MediaSource) => {
    const url = URL.createObjectURL(source)
    objectUrls.add(url)
    return url
  }
  function releaseAudio() {
    streamCleanups.forEach((cleanup) => cleanup())
    streamCleanups.clear()
    ;[audio, ...audioElements].forEach((element) => {
      if (!element) return
      element.pause()
      if (element.src) {
        element.removeAttribute('src')
        element.load()
      }
    })
    objectUrls.forEach((url) => URL.revokeObjectURL(url))
    objectUrls.clear()
  }
  function onAudioEnded(element: HTMLAudioElement) {
    if (finished) return
    endedOutputs.add(element)
    if (
      ![audio, ...audioElements.filter(Boolean)].every((output) =>
        endedOutputs.has(output!),
      )
    )
      return
    finished = true
    playingMessageStore.$patch({ id: null, isPlaying: false, progress: 0 })
    releaseAudio()
    emitter.emit('ended')
  }
  // Both deferred promises can reject while a prefetched message is still queued.
  audioDownloaded.promise.catch(() => {})
  audioLoaded.promise.catch(() => {})
  if (!excludeFromHistory) {
    const messageStore = useMessagesStore()
    messageStore.$whenReady().then(() => {
      messageStore.addToHistory(id, messagePayload)
    })
  }

  function getEngine() {
    return getEngineById(engineName)
  }

  function getCacheId() {
    const engine = getEngine()
    const useCacheOnEveryRequest = !!engine?.getUseCacheOnEveryRequest()
    return `${useCacheOnEveryRequest ? 'cache' : id}-${hash(payload)}`
  }

  function on(
    event: IzabelaMessageEvent,
    callback: (...args: any[]) => void,
  ): void {
    emitter.on(event, callback)
  }

  function pause() {
    audio.pause()
    audioElements.forEach((element) => element?.pause())
  }

  function resume() {
    void play().catch(() => {})
  }

  function cancel() {
    if (finished) return
    cancelled = true
    finished = true
    releaseAudio()
    if (playingMessageStore.id === id)
      playingMessageStore.$patch({
        id: null,
        isPlaying: false,
        progress: 0,
      })
    audioDownloaded.resolve(false)
    audioLoaded.resolve(false)
    emitter.emit('ended')
  }

  function togglePlay() {
    if (audio.paused) {
      resume()
    } else {
      pause()
    }
  }

  async function prepareAudioElements() {
    const settingsStore = useSettingsStore()
    return settingsStore
      .$whenReady()
      .then(() => {
        return Promise.map(
          settingsStore.audioOutputs,
          async (deviceLabel: string) => {
            let mediaDevice

            try {
              mediaDevice = await getMediaDeviceByLabel(
                deviceLabel,
                'audiooutput',
              )
            } catch (error) {
              console.error(error)
              return null
            }
            if (mediaDevice) {
              const audioElement: any = document.createElement('audio')

              try {
                await audioElement.setSinkId(mediaDevice.deviceId)
              } catch (error) {
                console.error(error)
                return null
              }
              audioElement.addEventListener('error', (e: Event) =>
                onAudioError(audioElement, e),
              )
              audioElement.addEventListener('ended', () =>
                onAudioEnded(audioElement),
              )
              return audioElement
            }
            return null
          },
        )
      })
      .then((resolvedAudioElements) => {
        audioElements = resolvedAudioElements
        if (
          settingsStore.audioOutputs.length > 0 &&
          !settingsStore.playSpeechOnDefaultPlaybackDevice &&
          !audioElements.some(Boolean)
        )
          throw new Error('No selected audio output device is available')
        return audioElements
      })
  }

  async function play() {
    const settingsStore = useSettingsStore()
    return settingsStore
      .$whenReady()
      .then(() => {
        if (finished) return
        if (!settingsStore.playSpeechOnDefaultPlaybackDevice) {
          audio.volume = 0
        }
        return Promise.all([
          audio.play(),
          ...audioElements.map((audioEl) => audioEl?.play()),
        ])
      })
      .catch((error) => {
        // play() rejections (NotAllowedError, AbortError, a removed device)
        // are local. Only an element whose audio failed to load or decode is
        // reported, mapped from its MediaError like its own error event.
        onError(error, getOutputsPlaybackError())
        throw error
      })
  }

  function getOutputsPlaybackError() {
    for (const element of [audio, ...audioElements]) {
      const playbackError = element && getPlaybackError(element)
      if (playbackError) return playbackError
    }
    return undefined
  }

  function isReady() {
    return Promise.all([audioDownloaded.promise, audioLoaded.promise])
  }

  async function createAudioSrc(
    res: DownloadResponse,
    element: HTMLAudioElement,
  ): Promise<string> {
    if (!('body' in res)) return createObjectURL(res)
    const clonedResponse = res.clone()

    if (clonedResponse.headers.get('Content-Type') === 'audio/mpeg') {
      const mediaSource = new MediaSource()

      // A second endOfStream() on an ended source throws, and a throw inside
      // an event listener would otherwise go unhandled. Its InvalidStateError
      // is about the MediaSource's state, not the audio: it is not reported.
      const endStream = () => {
        if (finished || mediaSource.readyState !== 'open') return
        try {
          mediaSource.endOfStream()
        } catch (error) {
          onError(error)
        }
      }

      mediaSource.addEventListener('sourceopen', async () => {
        if (finished) return
        try {
          const sourceBuffer = mediaSource.addSourceBuffer('audio/mpeg')
          // The SourceBuffer's error Event carries no message: report the
          // element's MediaError, or treat the audio as unplayable.
          sourceBuffer.addEventListener('error', () =>
            onProviderError(
              getPlaybackError(element) ??
                toPlaybackError(
                  { code: MEDIA_ERR_SRC_NOT_SUPPORTED },
                  { external: engineName === 'external-audio' },
                ),
            ),
          )
          const reader = clonedResponse.body?.getReader()
          streamCleanups.add(() => {
            void reader?.cancel().catch(() => {})
          })

          let queue: Uint8Array[] = []
          let processing = false

          async function pump() {
            if (finished || processing || !reader) return
            // A failed read is the provider's stream dropping. appendBuffer
            // and addSourceBuffer failures (InvalidStateError,
            // QuotaExceededError, NotSupportedError) are local and not
            // reported; corrupt audio surfaces as the SourceBuffer's error.
            const { done, value } = await reader.read().catch((error) => {
              throw markProviderFailure(error)
            })
            if (finished) return
            if (done) {
              if (!sourceBuffer.updating) {
                endStream()
              } else {
                sourceBuffer.addEventListener('updateend', endStream, {
                  once: true,
                })
              }
              return
            }
            queue.push(value)
            processQueue()
          }

          function processQueue() {
            if (queue.length > 0 && !sourceBuffer.updating) {
              processing = true
              sourceBuffer.appendBuffer(queue.shift()!)
            }
          }

          sourceBuffer.addEventListener('updateend', () => {
            if (finished) return
            try {
              processing = false
              processQueue()
              if (!processing) void pump().catch(onError)
            } catch (error) {
              onError(error)
            }
          })

          await pump()
        } catch (error) {
          onError(error)
        }
      })

      return createObjectURL(mediaSource)
    }
    return createObjectURL(await readProviderBody(clonedResponse))
  }

  // Reading the provider's response body fails when its stream drops.
  function readProviderBody(res: Response) {
    return res.blob().catch((error) => {
      throw markProviderFailure(error)
    })
  }

  async function downloadAudio(): Promise<DownloadResponse> {
    if (typeof window !== 'undefined') {
      const { ElectronFilesystem } = window
      // Cache storage is optional. A locked/full temporary directory must not
      // prevent synthesizing an otherwise valid message.
      const cachedAudio = await ElectronFilesystem.getCachedAudio(
        getCacheId(),
      ).catch((error) => {
        console.error(error)
        return null
      })
      if (cachedAudio) {
        const res = await fetch(cachedAudio)
        const blob = await res.blob()
        if (blob) {
          audioDownloaded.resolve(true)
          return Promise.resolve(blob)
        }
      }
    }

    let audioPromise: Promise<DownloadResponse>
    if (engineName === 'external-audio') {
      audioPromise = fetch(payload.url).then((res) => {
        // An error page must not be played as audio. The URL can carry a key
        // in its query string, so only the status is reported.
        // The status classifies it (402 is a subscription failure).
        if (!res.ok)
          throw Object.assign(
            new Error(`The audio URL returned HTTP ${res.status}.`),
            { status: res.status },
          )
        return res
      })
    } else {
      const engine = getEngine()
      if (!engine)
        return Promise.reject(
          new Error('Izabela Message: Selected engine was not found'),
        )
      // A synchronous throw is the engine's own local failure (a local
      // engine, a missing setting), not a provider failure.
      audioPromise = engine.synthesizeSpeech({
        credentials,
        payload,
      })
    }
    // The provider's request failed (HTTP status, connection, SDK error), or
    // the external audio URL could not be fetched.
    audioPromise = audioPromise.catch((error) => {
      throw markProviderFailure(error)
    })
    return audioPromise.then((res) => {
      try {
        if (res instanceof Response) {
          const data = res.headers.get('data')
          if (data) emitter.emit('response:data', JSON.parse(data))
        }
      } catch (e) {
        console.error(e)
      }
      audioDownloaded.resolve(true)
      cacheAudio(res).catch(console.error)
      return Promise.resolve(res)
    })
  }

  async function cacheAudio(res: DownloadResponse) {
    if (typeof window !== 'undefined') {
      const { ElectronFilesystem } = window

      let base64 = ''
      if (!('body' in res)) {
        base64 = await blobToBase64(res)
      } else {
        const clonedResponse = res.clone()
        base64 = await blobToBase64(await clonedResponse.blob())
      }
      if (base64) {
        await ElectronFilesystem.cacheAudio(getCacheId(), base64)
      }
    }
  }

  async function downloadAudioAndBlobify(): Promise<Blob> {
    return downloadAudio()
      .then((res) => {
        if (!('body' in res)) return res
        return readProviderBody(res.clone())
      })
      .catch((error) => {
        onError(error)
        throw error
      })
  }

  async function loadAudio(res: DownloadResponse, audioEls = audioElements) {
    if (cancelled) return
    for (const audioElement of audioEls) {
      if (!audioElement) continue
      const src = await createAudioSrc(res, audioElement)
      if (cancelled) {
        URL.revokeObjectURL(src)
        return
      }
      audioElement.src = src
      audioElement.load()
    }
    const src = await createAudioSrc(res, audio)
    if (cancelled) {
      URL.revokeObjectURL(src)
      return
    }
    audio.src = src
    audio.load()
  }

  function getAudioProgress() {
    return audio.currentTime / audio.duration || 0
  }

  function addEventListeners() {
    audio.addEventListener('timeupdate', () => {
      if (finished) return
      emitter.emit('timeupdate', {
        currentTime: audio.currentTime,
        duration: audio.duration,
        progress: getAudioProgress(),
      })
      playingMessageStore.$patch({
        progress: getAudioProgress(),
      })
    })
    audio.addEventListener('play', () => {
      if (finished) return
      playingMessageStore.$patch({
        id,
        isPlaying: true,
      })
    })
    audio.addEventListener('pause', () => {
      if (finished) return
      playingMessageStore.$patch({
        id,
        isPlaying: false,
      })
    })
    audio.addEventListener('canplaythrough', () => {
      if (finished) return
      emitter.emit('canplaythrough')
      audioLoaded.resolve(true)
    })
    audio.addEventListener('started', () => emitter.emit('started'))
    audio.addEventListener('ended', () => onAudioEnded(audio))
    audio.addEventListener('error', (e) => onAudioError(audio, e))
  }

  // An <audio> element's error event is a failure to load or decode the
  // provider's audio. Report its MediaError as a readable message instead of
  // the bare Event, which carries no message.
  function onAudioError(element: HTMLAudioElement, e: Event) {
    onProviderError(getPlaybackError(element) ?? e)
  }

  function getPlaybackError(element: HTMLAudioElement) {
    return toPlaybackError(element.error, {
      external: engineName === 'external-audio',
    })
  }

  function onProviderError(e: unknown) {
    onError(e, e)
  }

  // Ends the message with `e`; `providerError` is what reaches session errors.
  function onError(
    e: unknown,
    providerError: unknown = providerFailures.has(e) ? e : undefined,
  ) {
    if (finished) return
    finished = true
    if (providerError !== undefined)
      reportProviderError(providerError, 'speech', engineName)
    releaseAudio()
    if (playingMessageStore.id === id)
      playingMessageStore.$patch({ id: null, isPlaying: false, progress: 0 })
    emitter.emit('error')
    audioDownloaded.reject(e)
    audioLoaded.reject(e)
  }

  function prepare() {
    addEventListeners()

    // Fetch both at the same time for efficiency
    Promise.all([downloadAudio(), prepareAudioElements()])
      .then(([res, audioEls]) => loadAudio(res, audioEls))
      .catch((reason) => onError(reason))
  }

  if (!disableAutoplay) {
    prepare()
  }

  return {
    id,
    isReady,
    play,
    on,
    downloadAudio,
    downloadAudioAndBlobify,
    pause,
    resume,
    cancel,
    togglePlay,
    getSocketPayload: () => {
      const { credentials: _, ...rest } = messagePayload
      return {
        ...rest,
        id,
        timestamp: new Date().toISOString(),
      }
    },
  }
}
