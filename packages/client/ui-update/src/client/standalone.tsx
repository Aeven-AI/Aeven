/**
 * The update popup outside the plugin graph. The Web boot shows the sign-in
 * screens before any client entry runs, so the menu's Check for Updates… there
 * reaches this mount instead of the `shell.overlay` entry. It renders the same
 * dialog over the same store, and the boot imports this module only in the
 * Desktop app.
 * @module @aeven/client-ui-update/src/client/standalone
 */
import { useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { mountThemeStyles } from '@aeven/client-ui-theme/src/client/styles.ts'
import { UpdateDialog, type UpdateTranslate } from './UpdatePopup.tsx'
import { createUpdateStore } from './update-store.ts'
import { desktopUpdateCarrier, type DesktopUpdateCarrier } from './update-carrier.ts'
import { followDesktopShell, type DesktopUpdateShell } from './follow-shell.ts'
import { en, es, zh, type UpdateKey } from './locales.ts'

/** The dictionaries by the locale ids the sign-in screens choose between. */
const DICTIONARIES: Readonly<Record<string, Readonly<Record<UpdateKey, string>>>> = { en, es, zh }

/** A mounted standalone popup, and how to take it down. */
export interface MountedUpdatePopup {
  /** Stop following the shell, and remove the popup and any theme sheets it mounted. */
  unmount(): void
}

/** What the standalone popup renders from. */
interface StandaloneUpdatePopupProps {
  readonly store: ReturnType<typeof createUpdateStore>
  readonly carrier: DesktopUpdateCarrier
  readonly locale: () => string
}

/**
 * The popup over its own store, in the language the sign-in screens show.
 * @param props - the store, the release stream, and the screens' language.
 * @returns the open dialog, or null while closed.
 */
function StandaloneUpdatePopup({ store, carrier, locale }: StandaloneUpdatePopupProps) {
  const surface = useSyncExternalStore(
    listener => store.state.subscribe(listener),
    () => store.state.getSnapshot(),
  )
  if (!surface.open) return null
  const dictionary = DICTIONARIES[locale()] ?? en
  const t: UpdateTranslate = (key, params) => dictionary[key].replace(
    /\{(\w+)\}/g,
    (placeholder, name: string) => {
      const value = params?.[name]
      return typeof value === 'string' || typeof value === 'number' ? String(value) : placeholder
    },
  )
  return (
    <UpdateDialog
      status={surface.status}
      check={() => { void carrier.check().then((status) => { store.publish(status) }, () => {}) }}
      install={() => { void carrier.install() }}
      close={() => { store.hide() }}
      t={t}
    />
  )
}

/**
 * Show the update popup over the sign-in screens, following the Desktop shell
 * until it is unmounted. The application's own entry takes over once a session
 * exists, so the boot unmounts this before the plugin graph starts.
 * @param container - an element of its own; the dialog portals to the body.
 * @param locale - the locale id the sign-in screens show, read on each render.
 * @returns the mounted popup, or undefined where no Desktop shell renders the page.
 */
export function mountUpdatePopup(container: Element, locale: () => string): MountedUpdatePopup | undefined {
  const scope = window as { avnDesktop?: DesktopUpdateShell }
  const shell = scope.avnDesktop
  const carrier = desktopUpdateCarrier(scope)
  if (shell === undefined || carrier === undefined) return undefined
  const store = createUpdateStore()
  // The sign-in screens carry no theme sheet and the dialog's ui-primitives read its tokens, so the sheets mount
  // when the popup first opens, as the screens' own popup mounts them, and stay until this mount comes off.
  let removeSheets: (() => void) | undefined
  const stopSheets = store.state.subscribe(() => {
    if (store.state.getSnapshot().open) removeSheets ??= mountThemeStyles()
  })
  const stopFollowing = followDesktopShell(shell, carrier, store)
  const root = createRoot(container)
  root.render(<StandaloneUpdatePopup store={store} carrier={carrier} locale={locale} />)
  return {
    unmount: () => {
      stopFollowing()
      stopSheets()
      root.unmount()
      removeSheets?.()
    },
  }
}
