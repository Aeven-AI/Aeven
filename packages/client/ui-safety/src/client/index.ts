/**
 * Report and block, client half: the Report action on replies and on other members' messages, the report and block
 * dialogs, and the blocked people in Settings. Pictures, members and invitations are drawn by other packages, which
 * read the same actions through `useSafetyActions` of `@aeven/client-ui-primitives`.
 *
 * It acts in the iPhone and iPad app alone. The Android app has the same roster and mounts it without effect; the web
 * and desktop compositions do not list it.
 * @module @aeven/client-ui-safety/client
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { clientApp } from '@aeven/client-store'
import type { AevenReader } from '@aeven/client-ui-auth-aeven'
import { publishSafetyActions } from '@aeven/client-ui-primitives'
import type {} from '@aeven/client-locale/client'
import type {} from '@aeven/client-ui-chat/client'
import type {} from '@aeven/client-ui-layout/client'
import type {} from '@aeven/client-ui-renderer/client'
import type {} from '@aeven/client-ui-settings/client'
import { BlockedPeopleRow, type BlockedPeopleRowInjected } from './BlockedPeopleRow.tsx'
import { SafetyDesk } from './desk.ts'
import { en, es, NS, zh, type SafetyKey } from './locales.ts'
import { ReportMessage, ReportReply, type ReportActionInjected } from './ReportActions.tsx'
import { SafetyDialogs, type SafetyDialogsInjected } from './SafetyDialogs.tsx'

declare module '@aeven/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Report and block copy. */
    safety: SafetyKey
  }
}

/** Required services: the slot registry and the copy. */
export const inject = ['slots', 'locale']

/**
 * Client plugin body.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  if (clientApp() !== 'ios') return
  // Reports and blocks belong to an account; nobody signed in has neither.
  const reader = (globalThis as { __AVN_AEVEN_READER__?: AevenReader }).__AVN_AEVEN_READER__
  if (reader === undefined) return
  ctx.effect(() => ctx.locale.register(NS, { zh, en, es }), 'ui-safety: dictionaries')
  const t = ctx.locale.bind(NS)
  const desk = new SafetyDesk(reader)

  const publish = (): void => {
    publishSafetyActions({
      labels: { report: t('report'), block: t('block'), blocked: t('blocked'), more: name => t('more', { name }) },
      blocked: new Set(desk.people.getSnapshot().map(person => person.userId)),
      report: (target) => { desk.dialog.set({ kind: 'report', target }) },
      block: (person, onBlocked) => { desk.dialog.set({ kind: 'block', person, onBlocked }) },
    })
  }
  ctx.effect(() => {
    publish()
    const stops = [desk.people.subscribe(publish), ctx.locale.subscribe(publish), desk.follow()]
    return () => {
      for (const stop of stops) stop()
      publishSafetyActions(undefined)
    }
  }, 'ui-safety: actions of the shared surfaces')

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'safety',
    locale: NS,
    inject: (): SafetyDialogsInjected => ({
      hooks: { dialog: desk.dialog, failure: desk.failure, busy: desk.busy },
      report: (reason, note) => { void desk.report(reason, note) },
      block: () => { void desk.block() },
      close: () => { desk.dialog.set(null) },
      closeFailure: () => { desk.failure.set(null) },
    }),
  }, SafetyDialogs))

  const action = (): ReportActionInjected => ({ report: (target) => { desk.dialog.set({ kind: 'report', target }) } })
  ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions',
    id: 'report',
    // After share (30), the last of the reply's own actions before branch.
    order: 40,
    locale: NS,
    inject: action,
  }, ReportReply))
  ctx.slots.inject('conversation.chat.user-actions', () => ctx.slots.register({
    name: 'conversation.chat.user-actions', id: 'report', order: 40, locale: NS, inject: action,
  }, ReportMessage))

  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'blocked-people',
    // The last general row: Advanced starts at 990.
    order: 980,
    locale: NS,
    inject: (): BlockedPeopleRowInjected => ({
      hooks: { people: desk.people },
      unblock: userId => desk.unblock(userId),
    }),
  }, BlockedPeopleRow))
}
