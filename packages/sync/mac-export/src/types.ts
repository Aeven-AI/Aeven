/**
 * The values the account's `mac-export` synced document holds and the outcomes {@link MacExport.make} reports.
 *
 * @module @aeven/mac-export/types
 */
import type { Branded } from '@aeven/brand'

/** A Mac app file format a Mac of the account can make: `pages` from a CV page, `keynote` from a deck page. */
export type MacExportFormat = 'pages' | 'keynote'

/** One request's id, unique across the account's devices. */
export type MacExportRequestId = Branded<'MacExportRequestId'>

/** A Mac that makes files for the account's other devices, as the `exporters` map holds it under its device id. */
export interface MacExporterEntry {
  /** The formats it makes now: its app is installed and the user allows requests from other devices. */
  formats: MacExportFormat[]
  /** When it wrote the entry, in milliseconds since the Unix epoch. */
  at: number
}

/** One request, as the `requests` map holds it under its {@link MacExportRequestId}. */
export interface MacExportRequestEntry {
  format: MacExportFormat
  /** The page to export, as an absolute path on the requesting device inside the account's Aeven folder. */
  source: string
  /** SHA-256 hex digest of the page as the requesting device sent it; the Mac exports only that content. */
  digest: string
  /** The device id of the Mac that is asked. */
  to: string
  /** The device id of the requesting device. */
  from: string
  /** When the request was written, in milliseconds since the Unix epoch. */
  at: number
}

/** The asked Mac's answer, as the `results` map holds it under the request's id. */
export interface MacExportResultEntry {
  state: 'done' | 'failed'
  /** The file made, as an absolute path on the Mac; present when `done`. */
  output?: string
  /** SHA-256 hex digest of the file made; present when `done`, so the requesting device waits for that content. */
  digest?: string
  /** Why nothing was made, in words for the user; present when `failed`. */
  message?: string
  /** When the answer was written, in milliseconds since the Unix epoch. */
  at: number
}

/** How one {@link MacExport.make} call ended. */
export type MacExportOutcome =
  /** The Mac made the file and it arrived on this device at `path`; `created` when no file was there before. */
  | { kind: 'made'; path: string; created: boolean; mac: string }
  /** No present Mac of the account makes the format now. */
  | { kind: 'no-mac' }
  /** The asked Mac answered that it made nothing, with its reason. */
  | { kind: 'failed'; message: string; mac: string }
  /** The asked Mac did not answer, or its file did not arrive, before the wait ended. */
  | { kind: 'timeout'; stage: 'answer' | 'arrival'; mac: string }
