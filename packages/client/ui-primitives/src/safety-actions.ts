/**
 * Reporting and blocking, as the plugin that owns them (`@aeven/client-ui-safety`) offers them to the surfaces that
 * draw replies, pictures and people.
 *
 * The plugin runs in the iPhone and iPad app alone. Everywhere else nothing is published, {@link useSafetyActions}
 * answers undefined, and every surface draws exactly what it draws without this module.
 * @module
 */
import { useSyncExternalStore } from 'react'

/** What a report is about, as `POST /api/reports` names it. */
export type ReportKind = 'reply' | 'picture' | 'person' | 'message'

/** One thing to report. */
export interface ReportTarget {
  readonly kind: ReportKind
  /** The ids that find it; at least one is set. */
  readonly subject: {
    readonly sessionId?: string
    readonly messageId?: string
    readonly userId?: string
    readonly projectId?: string
    readonly offerId?: string
  }
  /** The reported text, or the words a picture was made from. */
  readonly excerpt?: string
  /** Addresses of the reported pictures, read when the report is sent. */
  readonly pictures?: readonly string[]
}

/** A person to report or block: a member by account, the sender of an invitation by the invitation. */
export type SafetyPerson =
  & { readonly name: string; readonly projectId?: string }
  & ({ readonly userId: string } | { readonly offerId: string })

/** What the surfaces show and call. */
export interface SafetyActions {
  /** The actions' names in the app's language. */
  readonly labels: {
    readonly report: string
    readonly block: string
    /** The line under a blocked person's name. */
    readonly blocked: string
    /** Accessible name of the menu holding both actions for a person. */
    readonly more: (name: string) => string
  }
  /** Account ids of the people the reader blocked. */
  readonly blocked: ReadonlySet<string>
  /**
   * Open the report dialog.
   * @param target - what to report.
   */
  readonly report: (target: ReportTarget) => void
  /**
   * Ask whether to block a person.
   * @param person - the person.
   * @param onBlocked - runs once they are blocked.
   */
  readonly block: (person: SafetyPerson, onBlocked?: () => void) => void
}

let published: SafetyActions | undefined
const listeners = new Set<() => void>()

/**
 * Offer the actions to every surface, in place of what was offered before.
 * @param actions - the actions, or undefined to take them back.
 */
export function publishSafetyActions(actions: SafetyActions | undefined): void {
  published = actions
  for (const listener of [...listeners]) listener()
}

/** Follow {@link publishSafetyActions}. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The actions offered now. */
function current(): SafetyActions | undefined {
  return published
}

/**
 * The report and block actions.
 * @returns the actions, or undefined outside the iPhone and iPad app.
 */
export function useSafetyActions(): SafetyActions | undefined {
  return useSyncExternalStore(subscribe, current, current)
}
