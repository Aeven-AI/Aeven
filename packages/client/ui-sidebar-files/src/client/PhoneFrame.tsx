/**
 * A phone app's preview: the app's page in a drawn phone, scaled to the pane, over a bar that opens the app on a
 * simulator or emulator, switches the page between light and dark, and turns the phone. The page is told the room
 * the phone's island and home bar take, which a phone app keeps its content clear of.
 * @module
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  Button, IconLucideMoon, IconLucideRotateCcw, IconLucideSmartphone, IconLucideSun, IconLucideTabletSmartphone, Menu, Modal, Spinner,
  Tooltip, type MenuEntry,
} from '@aeven/client-ui-primitives'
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
 * Draw a phone app's page in a phone.
 * @param props.site - the app's page on its preview site.
 * @param props.title - the frame's accessible name.
 * @param props.frame - the mounted frame, once the pane holds it.
 * @param props.setFrame - receives the mounted frame.
 * @param props.loaded - whether the page has said it is ready, after which it hears how much room the phone takes.
 * @param props.devices - the machine's devices; absent, the bar offers none.
 * @param props.sessionId - the conversation whose workspace holds the app.
 * @param props.path - the app's page as the pane opened it.
 * @param props.t - namespace-bound translate.
 * @returns the phone and its bar.
 */
export function PhoneFrame({ site, title, frame, setFrame, loaded, devices, sessionId, path, t }: {
  readonly site: KnownSitePage
  readonly title: string
  readonly frame: HTMLIFrameElement | null
  readonly setFrame: (frame: HTMLIFrameElement | null) => void
  readonly loaded: boolean
  readonly devices: PhoneDeviceAccess | undefined
  readonly sessionId: string
  readonly path: string
  readonly t: TranslateNS<'sidebarFiles'>
}): ReactNode {
  const [dark, setDark] = useState(false)
  const [turned, setTurned] = useState(false)
  // The devices the open menu lists: those last read at once, then those the machine answers now.
  const [choice, setChoice] = useState<readonly DeviceSummary[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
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
    if ('message' in answer) setProblem(answer.message)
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
      <div className={css.bar}>
        {devices !== undefined && (
          <>
            <Menu
              open={choice !== null}
              portal
              side="top"
              onClose={() => { setChoice(null) }}
              items={items}
              onSelect={(id) => {
                const device = choice?.find(entry => `${entry.hostId}\u0000${entry.id}` === id)
                if (device !== undefined) void run(device)
              }}
              anchor={(
                <Tooltip label={t('phone.device')} side="top" disabled={choice !== null}>
                  <button
                    type="button"
                    className={clsx(files.iconButton, css.control)}
                    aria-label={t('phone.device')}
                    aria-haspopup="menu"
                    aria-expanded={choice !== null}
                    aria-busy={busy || undefined}
                    disabled={busy}
                    onClick={() => { if (choice === null) void choose(); else setChoice(null) }}
                  >
                    {busy ? <Spinner /> : <IconLucideTabletSmartphone />}
                  </button>
                </Tooltip>
              )}
            />
            <span className={css.rule} aria-hidden />
          </>
        )}
        <Tooltip label={themeLabel} side="top">
          <button type="button" className={clsx(files.iconButton, css.control)} aria-label={themeLabel} onClick={() => { setDark(on => !on) }}>
            {dark ? <IconLucideSun /> : <IconLucideMoon />}
          </button>
        </Tooltip>
        <Tooltip label={t('phone.rotate')} side="top">
          <button type="button" className={clsx(files.iconButton, css.control)} aria-label={t('phone.rotate')} onClick={() => { setTurned(on => !on) }}>
            <IconLucideRotateCcw />
          </button>
        </Tooltip>
      </div>
      {problem !== null && (
        <Modal
          open
          onClose={() => { setProblem(null) }}
          closeLabel={t('publish.close')}
          title={t('publish.failedTitle')}
          description={problem}
          footer={<Button variant="primary" onClick={() => { setProblem(null) }}>{t('publish.dismiss')}</Button>}
        />
      )}
    </div>
  )
}
