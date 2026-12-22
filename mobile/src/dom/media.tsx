/**
 * `<video>`, `<audio>` and `<iframe>` as native players and a web view. The elements carry the playback members the
 * client's own controls drive, so the product's player chrome works on them unchanged.
 */

import { useEffect, useLayoutEffect, useReducer, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio'
import { CameraView } from 'expo-camera'
import { useVideoPlayer, VideoView } from 'expo-video'
import { WebView } from 'react-native-webview'
import type { CameraStream } from '../native/camera-capture'
import type { Computed } from './computed'
import { dispatch, DomEvent, window, type DomElement } from './document'

const absolute = (source: string): string => new URL(source, window.location.href).href
const flag = (props: Record<string, unknown>, name: string): boolean => props[name] === true || props[name] === ''
/** Give an element live members a player answers. */
function drive(element: DomElement, members: PropertyDescriptorMap): void {
  Object.defineProperties(element, Object.fromEntries(Object.entries(members).map(([name, member]) => [name, { configurable: true, enumerable: true, ...member }])))
}
const tell = (element: DomElement, type: string): void => { dispatch(element, new DomEvent(type)) }

interface MediaProps { readonly element: DomElement; readonly style: Computed; readonly box: object; readonly props: Record<string, unknown>; readonly shared: object }

/** A clip, or the live camera when the element's `srcObject` is a camera stream. */
export function Video(props: MediaProps): ReactNode {
  const { element, box, shared } = props
  const [stream, setStream] = useState<CameraStream | null>(null)
  useLayoutEffect(() => {
    let held: CameraStream | null = element['srcObject'] as CameraStream | null ?? null
    drive(element, {
      srcObject: { get: () => held, set: (next: CameraStream | null) => { held = next; setStream(next) } },
      play: { value: () => held?.whenReady() ?? Promise.resolve() },
    })
    if (held !== null) setStream(held)
  }, [element])
  if (stream !== null) return <LiveCamera {...props} stream={stream} />
  const source = typeof props.props['src'] === 'string' && props.props['src'] !== '' ? props.props['src'] : undefined
  return source === undefined ? <View {...shared} style={box} /> : <Clip key={source} {...props} source={source} />
}

function LiveCamera({ element, box, shared, stream }: MediaProps & { stream: CameraStream }): ReactNode {
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  useLayoutEffect(() => { stream.redraw = redraw; return () => { stream.redraw = () => {} } }, [stream])
  return (
    <View {...shared} style={[box, { overflow: 'hidden' }]}>
      <CameraView
        ref={(view) => { stream.view = view }}
        style={{ flex: 1 }}
        facing={stream.facing}
        mode={stream.mode}
        mute={!stream.sound}
        onCameraReady={() => {
          stream.ready()
          element['videoWidth'] = 1080
          element['videoHeight'] = 1920
          element['paused'] = false
          for (const type of ['loadedmetadata', 'canplay', 'play', 'playing']) tell(element, type)
        }}
      />
    </View>
  )
}

function Clip({ element, style, box, props, shared, source }: MediaProps & { source: string }): ReactNode {
  const player = useVideoPlayer({ uri: absolute(source), useCaching: /^https?:/u.test(absolute(source)) }, (created) => {
    created.loop = flag(props, 'loop')
    created.muted = flag(props, 'muted')
    created.timeUpdateEventInterval = 0.25
  })
  useLayoutEffect(() => {
    drive(element, {
      paused: { get: () => !player.playing }, ended: { get: () => player.duration > 0 && player.currentTime >= player.duration - 0.05 },
      duration: { get: () => player.duration > 0 ? player.duration : Number.NaN },
      currentTime: { get: () => player.currentTime, set: (value: number) => { player.currentTime = value; tell(element, 'timeupdate'); tell(element, 'seeked') } },
      muted: { get: () => player.muted, set: (value: boolean) => { player.muted = value } },
      volume: { get: () => player.volume, set: (value: number) => { player.volume = value; tell(element, 'volumechange') } },
      playbackRate: { get: () => player.playbackRate, set: (value: number) => { player.playbackRate = value } },
      readyState: { get: () => player.status === 'readyToPlay' ? 4 : 0 },
      play: { value: () => { if (player.duration > 0 && player.currentTime >= player.duration - 0.05) player.currentTime = 0; player.play(); return Promise.resolve() } },
      pause: { value: () => { player.pause() } }, load: { value: () => {} },
    })
    const ends = [
      player.addListener('playingChange', ({ isPlaying }) => { tell(element, isPlaying ? 'play' : 'pause'); if (isPlaying) tell(element, 'playing') }),
      player.addListener('timeUpdate', () => { tell(element, 'timeupdate') }),
      player.addListener('playToEnd', () => { tell(element, 'ended') }),
      player.addListener('statusChange', ({ status }) => {
        if (status === 'error') tell(element, 'error')
        if (status === 'readyToPlay') for (const type of ['loadedmetadata', 'durationchange', 'loadeddata', 'canplay']) tell(element, type)
      }),
      player.addListener('videoTrackChange', ({ videoTrack }) => { if (videoTrack !== null && videoTrack !== undefined) { element['videoWidth'] = videoTrack.size.width; element['videoHeight'] = videoTrack.size.height; tell(element, 'resize') } }),
    ]
    if (flag(props, 'autoPlay')) player.play()
    return () => { for (const end of ends) end.remove() }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the players' members bind once per clip
  }, [element, player])
  const muted = flag(props, 'muted')
  useEffect(() => { player.muted = muted }, [player, muted])
  const fit = style.css['object-fit']
  return (
    <View {...shared} style={[box, { overflow: 'hidden' }]}>
      <VideoView player={player} nativeControls={flag(props, 'controls')} contentFit={fit === 'cover' ? 'cover' : fit === 'fill' ? 'fill' : 'contain'} style={{ width: '100%', height: '100%' }} />
    </View>
  )
}

/** Sound without a picture; the client draws its controls. */
export function Sound({ element, props }: MediaProps): null {
  const source = typeof props['src'] === 'string' && props['src'] !== '' ? props['src'] : undefined
  useLayoutEffect(() => {
    if (source === undefined) return
    void setAudioModeAsync({ playsInSilentMode: true })
    const player: AudioPlayer = createAudioPlayer({ uri: absolute(source) }, { updateInterval: 200 })
    let loaded = false
    drive(element, {
      paused: { get: () => !player.playing }, ended: { get: () => player.duration > 0 && player.currentTime >= player.duration - 0.05 },
      duration: { get: () => player.duration > 0 ? player.duration : Number.NaN },
      currentTime: { get: () => player.currentTime, set: (value: number) => { void player.seekTo(value).then(() => { tell(element, 'timeupdate'); tell(element, 'seeked') }) } },
      muted: { get: () => player.muted, set: (value: boolean) => { player.muted = value; tell(element, 'volumechange') } },
      volume: { get: () => player.volume, set: (value: number) => { player.volume = value; tell(element, 'volumechange') } },
      playbackRate: { get: () => player.playbackRate, set: (value: number) => { player.setPlaybackRate(value) } },
      play: { value: async () => { if (player.duration > 0 && player.currentTime >= player.duration - 0.05) await player.seekTo(0); player.play() } },
      pause: { value: () => { player.pause() } }, load: { value: () => {} },
    })
    let playing = false
    const status = player.addListener('playbackStatusUpdate', (now) => {
      if (now.isLoaded && !loaded) { loaded = true; for (const type of ['loadedmetadata', 'durationchange', 'canplay']) tell(element, type) }
      if (now.playing !== playing) { playing = now.playing; tell(element, playing ? 'play' : 'pause') }
      tell(element, 'timeupdate')
      if (now.didJustFinish) tell(element, 'ended')
    })
    if (flag(props, 'autoPlay')) player.play()
    return () => { status.remove(); player.remove() }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a player lives as long as its address
  }, [element, source])
  return null
}

/** A page inside the page: what it holds is a web page, so a web view draws it. */
export function Frame({ element, box, props, shared }: MediaProps): ReactNode {
  const html = typeof props['srcDoc'] === 'string' ? props['srcDoc'] : undefined
  const source = typeof props['src'] === 'string' && props['src'] !== '' ? absolute(props['src']) : undefined
  if (html === undefined && source === undefined) return <View {...shared} style={box} />
  return (
    <View {...shared} style={[{ width: 300, height: 150 }, box, { overflow: 'hidden' }]}>
      <WebView
        source={html === undefined ? { uri: source as string } : { html, baseUrl: window.location.origin }}
        style={{ flex: 1, backgroundColor: 'transparent' }}
        allowsInlineMediaPlayback sharedCookiesEnabled thirdPartyCookiesEnabled allowsFullscreenVideo setSupportMultipleWindows={false} nestedScrollEnabled
        allowFileAccess
        ref={(view) => {
          element['contentWindow'] = view === null ? null : { postMessage: (data: unknown) => { view.injectJavaScript(`window.dispatchEvent(new MessageEvent('message',{data:${JSON.stringify(data)}}));true;`) }, focus: () => { view.requestFocus() } }
        }}
        injectedJavaScriptBeforeContentLoaded="window.parent={postMessage:function(data){window.ReactNativeWebView.postMessage(JSON.stringify(data))}};true;"
        onMessage={(event) => {
          let data: unknown = event.nativeEvent.data
          try { data = JSON.parse(event.nativeEvent.data) } catch { /* A page may post plain text. */ }
          window.dispatchEvent(new DomEvent('message', { data, origin: 'null', source: element['contentWindow'] }))
        }}
        onLoad={() => { tell(element, 'load') }}
        onError={() => { tell(element, 'error') }}
      />
    </View>
  )
}
