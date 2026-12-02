/** Browser half: coding-subscription providers as a group on the Providers settings page. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@aeven/client-locale/client'
import type {} from '@aeven/client-ui-settings/client'
// Type-only: pulls the Model providers page's SlotMap merge (`settings.models.footer`).
import type {} from '@aeven/client-ui-settings-models/client'
// Type-only: the `desktop-handoff/request` event the Claude card raises in a browser window.
import type {} from '@aeven/client-ui-desktop-handoff/client'
import type {} from '@aeven/client-ui-slots'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createAvnClientAdapter } from './avnClientAdapter.ts'
import type { GrokBuildSettingsInjected } from './GrokBuildSettings.tsx'
import { GrokBuildSettings } from './GrokBuildSettings.tsx'
import type { GrokBuildSettingsKey } from './locales.ts'
import { DESKTOP_ROUTES } from './constants.ts'
import type { DesktopOnlySubscription, DesktopsServing } from './types.ts'
import { en, es, zh } from './locales.ts'

declare module '@aeven/client-ui-slots' {
  interface LocaleNamespaceMap {
    'settings.grok-build': GrokBuildSettingsKey
  }
}

export const name = 'avn-grok-build-client'
export const inject = ['locale']

function IndependentSettingsEntry({ t }: { readonly t: GrokBuildSettingsInjected['t'] }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    closeButton.current?.focus()
    const host = dialog.current?.closest('[data-avn-coding-oauth]')?.parentElement
    const inertSiblings =
      host == null
        ? []
        : [...document.body.children]
          .filter(element => element !== host)
          .map(element => ({
            element,
            hadInert: element.hasAttribute('inert'),
            value: element.getAttribute('inert'),
          }))
    for (const { element } of inertSiblings) element.setAttribute('inert', '')
    const dialogControls = (): HTMLElement[] => {
      /* v8 ignore next -- the dialog renders exactly while open, and this effect body only runs once open */
      if (dialog.current === null) {
        return []
      }
      return [...dialog.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )]
    }
    const focusable = (): HTMLElement[] => dialogControls().filter(element => element.getClientRects().length > 0)
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
      if (event.key !== 'Tab') return
      const targets = focusable()
      const first = targets[0]
      const last = targets.at(-1)
      if (first === undefined || last === undefined) {
        event.preventDefault()
        dialog.current?.focus()
        return
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('keydown', closeOnEscape)
      for (const { element, hadInert, value } of inertSiblings) {
        /* v8 ignore next -- a conformant DOM cannot report inert present yet return a null value */
        if (hadInert) element.setAttribute('inert', value ?? '')
        else element.removeAttribute('inert')
      }
      if (trigger.current?.isConnected) trigger.current.focus()
    }
  }, [open])
  return (
    <div data-avn-coding-oauth>
      <button
        ref={trigger}
        type="button"
        style={{ position: 'fixed', right: 16, bottom: 16, zIndex: 30, padding: '10px 14px' }}
        onClick={() => { setOpen(true) }}
      >
        {t('nav')}
      </button>
      {open ? (
        <div
          ref={dialog}
          role="dialog"
          aria-modal="true"
          aria-labelledby="coding-oauth-independent-title"
          tabIndex={-1}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 31,
            overflow: 'auto',
            padding: 20,
            background: 'var(--dsw-alias-bg-layer-1)',
          }}
        >
          <div style={{ width: 'min(780px, 100%)', margin: '0 auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
              <h2 id="coding-oauth-independent-title" style={{ margin: 0 }}>
                {t('title')}
              </h2>
              <button ref={closeButton} type="button" onClick={() => { setOpen(false) }} aria-label={t('cancel')}>
                ×
              </button>
            </div>
            <GrokBuildSettings t={t} />
          </div>
        </div>
      ) : null}
    </div>
  )
}

function mountIndependentEntry(t: GrokBuildSettingsInjected['t']): () => void {
  if (typeof document === 'undefined') return () => undefined
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  root.render(<IndependentSettingsEntry t={t} />)
  return () => {
    root.unmount()
    host.remove()
  }
}

/** One provider group of the model catalog: its route id and, for a route a desktop serves, that desktop. */
interface CatalogGroup {
  readonly id: string
  readonly desktop?: { readonly name: string }
}

/** The part of the session remote's model catalog answer the cards read. */
interface ModelCatalogRemote {
  modelCatalog(): Promise<
    | { readonly ok: true; readonly value: { readonly groups: readonly CatalogGroup[] } }
    | { readonly ok: false }
  >
}

/**
 * Read from the Host's model catalog which desktop-only subscriptions a desktop of the account that is on serves.
 * @param ctx - the plugin context, whose `remote.session` carries the catalog.
 * @returns each such subscription's desktop name; empty when the catalog cannot be read.
 */
async function readDesktopsServing(ctx: ClientContext): Promise<DesktopsServing> {
  const remote = ctx.get('remote.session') as ModelCatalogRemote | undefined
  const response = await remote?.modelCatalog()
  if (response?.ok !== true) return {}
  const serving: DesktopsServing = {}
  for (const slug of Object.keys(DESKTOP_ROUTES) as DesktopOnlySubscription[]) {
    const desktop = response.value.groups.find(group => group.id === DESKTOP_ROUTES[slug])?.desktop
    if (desktop !== undefined) serving[slug] = desktop.name
  }
  return serving
}

export function apply(ctx: ClientContext): void {
  const avn = createAvnClientAdapter(ctx)
  avn.assertCompatible()
  const namespace = 'settings.grok-build'
  avn.effect(() => avn.locale.register(namespace, { zh, en, es }), 'avn-subscription-auth: settings copy')
  const t = avn.locale.bind(namespace) as GrokBuildSettingsInjected['t']
  // In a browser window, a Host without the Claude Code route or without Copilot (the hosted one) offers the desktop app
  // instead, unless a desktop of the account that is on serves it.
  const browser = (window as { avnDesktop?: unknown }).avnDesktop === undefined
  const offerDesktop = browser
    ? (reason: DesktopOnlySubscription) => { ctx.bail('desktop-handoff/request', reason) }
    : undefined
  const desktopsServing = browser ? () => readDesktopsServing(ctx) : undefined
  avn.installSlots({
    mountFallback: () => mountIndependentEntry(t),
    register: slots =>
      slots.inject('settings.models.footer', () =>
        slots.register(
          {
            name: 'settings.models.footer',
            id: 'subscriptions',
            order: 0,
            inject: (): GrokBuildSettingsInjected => ({
              t,
              ...offerDesktop === undefined ? {} : { offerDesktop },
              ...desktopsServing === undefined ? {} : { desktopsServing },
            }),
          },
          GrokBuildSettings,
        ),
      ),
  })
}
