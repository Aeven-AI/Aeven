/**
 * A phone app's preview: the app's page in a drawn phone, scaled to the pane and standing on its bottom edge, with
 * controls in the pane's address pill that open the app on a simulator or emulator, switch the page between light
 * and dark, and turn the phone. The page is told the room the phone's island and home bar take, which a phone app
 * keeps its content clear of.
 * @module
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  Button, IconLucideMoon, IconLucideRatio, IconLucideSmartphone, IconLucideSun,
  Menu, Modal, Spinner, Tooltip, type MenuEntry,
} from '@aeven/client-ui-primitives'
import type { RemoteResult } from '@aeven/api-remotes/client'
import type { TranslateNS } from '@aeven/client-ui-slots'
import type { DeviceServiceState, DeviceSummary } from '@aeven/device/types'
import { openOnDevice, SITE_CHANNEL, SITE_SANDBOX, type KnownSitePage } from './app-preview.ts'
import files from './FilesPane.module.css'
import css from './PhoneFrame.module.css'

/** The drawn phone's outer size in CSS pixels while upright: an iPhone 16 Pro's 402×874 screen in its 12px edge. */
const PHONE = { width: 426, height: 898 }

/** Room the pane leaves around the phone on each side, in CSS pixels. */
const MARGIN = 20

/** The room the screen's island and home bar take from each edge, upright and turned, as the phone reports it. */
const INSETS = {
  upright: { top: 62, right: 0, bottom: 34, left: 0 },
  turned: { top: 0, right: 62, bottom: 21, left: 62 },
}

/** The simulators and emulators beside a conversation, for the phone preview's device menu. */
export interface PhoneDeviceAccess {
  /**
   * The machine's simulators and emulators as last read, which the menu opens with while {@link list} reads them again.
   * @returns the last device state, or undefined before the first read.
   */
  readonly known: () => DeviceServiceState | undefined
  /**
   * Read the machine's simulators and emulators, and remember them. Callers at the same moment share one read.
   * @returns the device state, or why it could not be read.
   */
  readonly list: () => Promise<{ readonly state: DeviceServiceState } | { readonly message: string }>
  /**
   * Show the device pane, where device support is set up.
   * @param sessionId - the conversation beside which it opens.
   */
  readonly setUp: (sessionId: string) => void
}

/** Whether the machine's devices can be offered: device support is on and was set up. */
function offered(state: DeviceServiceState): boolean {
  return state.status !== 'disabled' && state.onboardingCompleted
}

/** The machine's devices in the menu's order, simulators first. */
function ordered(state: DeviceServiceState): DeviceSummary[] {
  return [...state.devices].sort((left, right) => right.platform.localeCompare(left.platform))
}

/**
 * The machine's devices as the phone controls read them: the last state is remembered, and callers at the same moment
 * share one read.
 * @param read - asks the Host for the devices.
 * @param setUp - shows the device pane beside a conversation.
 * @returns the access; its `list` answers an empty message where the connection closed under the read.
 */
export function phoneDeviceAccess(read: () => Promise<RemoteResult<DeviceServiceState>>, setUp: PhoneDeviceAccess['setUp']): PhoneDeviceAccess {
  let known: DeviceServiceState | undefined
  let reading: ReturnType<PhoneDeviceAccess['list']> | undefined
  const ask: PhoneDeviceAccess['list'] = async () => {
    let answer: RemoteResult<DeviceServiceState>
    try {
      answer = await read()
    } catch {
      // The connection closed under the call, which states no reason.
      return { message: '' }
    }
    if (!answer.ok) return { message: answer.error.message }
    known = answer.value
    return { state: known }
  }
  return {
    known: () => known,
    list: async () => await (reading ??= ask().finally(() => { reading = undefined })),
    setUp,
  }
}

/** A phone preview's appearance and controls, which the pane draws in its address pill. */
export interface PhoneControls {
  /** Whether the page shows in dark appearance. */
  readonly dark: boolean
  /** Whether the phone is turned on its side. */
  readonly turned: boolean
  /** The controls: simulator or emulator, appearance, and the turn control that ends the pill. */
  readonly tools: ReactNode
  /** The dialog that reports a failed open on a device, when one is up. */
  readonly dialog: ReactNode
}

/**
 * The phone preview's appearance and its controls.
 * @param props.devices - the machine's devices; absent, the controls offer none.
 * @param props.sessionId - the conversation whose workspace holds the app.
 * @param props.path - the app's page as the pane opened it.
 * @param props.t - namespace-bound translate.
 * @returns the appearance the phone draws and the controls that change it.
 */
export function usePhoneControls({ devices, sessionId, path, t }: {
  readonly devices: PhoneDeviceAccess | undefined
  readonly sessionId: string
  readonly path: string
  readonly t: TranslateNS<'sidebarFiles'>
}): PhoneControls {
  const [dark, setDark] = useState(false)
  const [turned, setTurned] = useState(false)
  // The devices the open menu lists: those last read at once, then those the machine answers now.
  const [choice, setChoice] = useState<readonly DeviceSummary[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  // Read ahead of the first click, so the menu has the devices by then.
  useEffect(() => {
    if (devices !== undefined && devices.known() === undefined) void devices.list()
  }, [devices])

  const choose = async (): Promise<void> => {
    if (devices === undefined) return
    const known = devices.known()
    if (known !== undefined && offered(known) && known.devices.length > 0) {
      setChoice(ordered(known))
      const answer = await devices.list()
      // A menu closed meanwhile stays closed, and a failed read leaves what was known.
      if ('state' in answer && offered(answer.state)) setChoice(open => open === null ? null : ordered(answer.state))
      return
    }
    setBusy(true)
    const answer = await devices.list()
    setBusy(false)
    if ('message' in answer) setProblem(answer.message === '' ? t('publish.failed') : answer.message)
    else if (!offered(answer.state)) devices.setUp(sessionId)
    else setChoice(ordered(answer.state))
  }
  const run = async (device: DeviceSummary): Promise<void> => {
    setChoice(null)
    setBusy(true)
    const failure = await openOnDevice(sessionId, path, device)
    setBusy(false)
    if (failure !== undefined) setProblem(failure === '' ? t('publish.failed') : failure)
  }
  const items: MenuEntry[] = choice === null || choice.length === 0
    ? [{ id: 'none', label: t('phone.noDevices'), disabled: true }]
    : choice.map(device => ({
      id: `${device.hostId}\u0000${device.id}`,
      // The name and version are one label, so the menu grows to the longest name; a menu row cuts a name beside a description.
      label: <span className={css.device}>{device.name}<span className={css.version}>{device.version}</span></span>,
      icon: <IconLucideSmartphone />,
    }))
  const themeLabel = dark ? t('phone.light') : t('phone.dark')

  const tools = (
    <>
      {devices !== undefined && (
        <Menu
          open={choice !== null}
          portal
          side="bottom"
          onClose={() => { setChoice(null) }}
          items={items}
          onSelect={(id) => {
            const device = choice?.find(entry => `${entry.hostId}\u0000${entry.id}` === id)
            if (device !== undefined) void run(device)
          }}
          anchor={(
            <Tooltip label={t('phone.device')} side="top" anchor="icon" disabled={choice !== null}>
              <button
                type="button"
                className={clsx(files.siteReload, css.control)}
                aria-label={t('phone.device')}
                aria-haspopup="menu"
                aria-expanded={choice !== null}
                aria-busy={busy || undefined}
                disabled={busy}
                onClick={() => { if (choice === null) void choose(); else setChoice(null) }}
              >
                {busy ? <Spinner /> : <IconLucideSmartphone />}
              </button>
            </Tooltip>
          )}
        />
      )}
      <Tooltip label={themeLabel} side="top" anchor="icon">
        <button type="button" className={clsx(files.siteReload, css.control)} aria-label={themeLabel}
          onClick={() => { setDark(on => !on) }}>
          {dark ? <IconLucideSun /> : <IconLucideMoon />}
        </button>
      </Tooltip>
      <Tooltip label={t('phone.rotate')} side="top" anchor="icon">
        <button type="button" className={clsx(files.siteReload, css.control, css.turn)} aria-label={t('phone.rotate')}
          onClick={() => { setTurned(on => !on) }}>
          <IconLucideRatio />
        </button>
      </Tooltip>
    </>
  )
  const dialog = problem === null ? null : (
    <Modal
      open
      onClose={() => { setProblem(null) }}
      closeLabel={t('publish.close')}
      title={t('publish.failedTitle')}
      description={problem}
      footer={<Button variant="primary" onClick={() => { setProblem(null) }}>{t('publish.dismiss')}</Button>}
    />
  )
  return { dark, turned, tools, dialog }
}

/**
 * Draw a phone app's page in a phone.
 * @param props.site - the app's page on its preview site.
 * @param props.title - the frame's accessible name.
 * @param props.frame - the mounted frame, once the pane holds it.
 * @param props.setFrame - receives the mounted frame.
 * @param props.loaded - whether the page has said it is ready, after which it hears how much room the phone takes.
 * @param props.controls - the appearance the pane's controls set, and their dialog.
 * @returns the phone.
 */
export function PhoneFrame({ site, title, frame, setFrame, loaded, controls }: {
  readonly site: KnownSitePage
  readonly title: string
  readonly frame: HTMLIFrameElement | null
  readonly setFrame: (frame: HTMLIFrameElement | null) => void
  readonly loaded: boolean
  readonly controls: PhoneControls
}): ReactNode {
  const { dark, turned } = controls
  const room = useRef<HTMLDivElement | null>(null)

  // The phone keeps its own size, so the app lays out as on the device, and is drawn smaller where the pane is.
  useLayoutEffect(() => {
    const element = room.current
    if (element === null) return undefined
    const [width, height] = turned ? [PHONE.height, PHONE.width] : [PHONE.width, PHONE.height]
    const fit = (): void => {
      const scale = Math.min(1, (element.clientWidth - 2 * MARGIN) / width, (element.clientHeight - MARGIN) / height)
      element.style.setProperty('--phone-scale', String(Math.max(scale, 0)))
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [turned])

  // Each document the frame loads starts without insets and says when it is ready.
  useEffect(() => {
    if (frame === null) return undefined
    const tell = (): void => {
      frame.contentWindow?.postMessage({ [SITE_CHANNEL]: 'insets', ...turned ? INSETS.turned : INSETS.upright }, site.origin)
    }
    if (loaded) tell()
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (event.origin !== site.origin || event.source !== frame.contentWindow) return
      if ((event.data as Record<string, unknown> | null)?.[SITE_CHANNEL] === 'ready') tell()
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage) }
  }, [frame, loaded, site.origin, turned])

  return (
    <div className={css.stage}>
      <div ref={room} className={css.room}>
        <div className={css.phone} data-turned={turned || undefined}>
          <span className={css.keys} aria-hidden />
          <iframe
            ref={setFrame}
            className={css.screen}
            sandbox={SITE_SANDBOX}
            src={site.url}
            title={title}
            // The page inside reads the frame's colour scheme as the phone's appearance.
            style={{ colorScheme: dark ? 'dark' : 'light', background: dark ? '#000' : '#fff' }}
          />
          <span className={css.island} aria-hidden />
          <span className={css.homeBar} data-dark={dark || undefined} aria-hidden />
        </div>
      </div>
      {controls.dialog}
    </div>
  )
}
