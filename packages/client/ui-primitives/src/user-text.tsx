/**
 * Display projection of reference forms in sent user text (bubble and queue
 * rows). The logged model text remains the single truth; this is presentation
 * only, and every part renders inline so a single-line message never breaks
 * across lines. Four decoration sources, by precedence: the wire forms
 * `@[label](avn-session:...)` and `@[label](avn-bot:...)` fold to their label,
 * the second written by a bot's own page to name that bot; exact session labels
 * supplied by an adjacent recall decorate their bare `@label` mention; `@aeven`
 * and `@æven`, which call Æven in a shared project's chat, show as `@Æven`;
 * `@` and a member's name, which mentions that member in a shared project's
 * chat, shows as a mention, case ignored as the Host reads it;
 * other plain `@name` word-boundary tokens decorate by shape alone as file or
 * folder references; and a plain `/name`
 * token decorates only when the caller names it — a skill the host actually
 * loaded for that message (ui-chat reads the step's `skill-invocation`
 * injections) or the command a command-input bubble echoes — so `/123` or a
 * stray `/word` stays plain text. A `/name` token is whitespace-bounded like
 * the host skill gesture (`avn-tool-skill`): it ends at whitespace or the
 * text end, so slash paths (`/nfs-hg/xxx`, `/plan.md`) and punctuation-glued
 * tokens (`/plan。`) stay plain even for a loaded name.
 */
import type { ReactNode } from 'react'
import { ReferenceIcon } from './ReferenceIcon.tsx'
import css from './user-text.module.css'

/** The wire forms a session or bot reference serializes to; label is the display text, the scheme names the kind. */
const WIRE_RE = /@\[([^\]\n]+)\]\(avn-(session|bot):[^)\s]+\)/gu

/** The tokens that call Æven in a shared project's chat, matched whole and in any case. */
const AEVEN_MENTION_RE = /^@(?:aeven|æven)$/iu

/** Sentence punctuation a bare `@name` token may carry without being part of the reference. */
const TRAILING_PUNCTUATION_RE = /[.,;:!?，。；：！？]+$/u

interface DecorationRange {
  readonly start: number
  readonly end: number
  /** Matched source text (hover title). */
  readonly label: string
  readonly kind: 'session' | 'bot' | 'aeven' | 'member' | 'plain'
  /** Pre-resolved display text (wire folds); derived from label when absent. */
  readonly display?: string
}

/**
 * Split one sent text into inline plain runs and reference chips.
 * @param text - the logged model text of the message or queue row.
 * @param sessionLabels - exact session mention labels associated by an adjacent recall.
 * @param slashNames - names a `/name` token may decorate as: the skills the
 * host loaded for this message, or the command a command bubble echoes
 * (unsent queue rows pass none).
 * @param slashKind - the chip kind those tokens render as.
 * @param memberNames - the names of a shared project's chat members, which an `@` before them mentions.
 * @returns inline nodes covering the whole text.
 */
export function projectUserText(
  text: string,
  sessionLabels: readonly string[],
  slashNames: readonly string[] = [],
  slashKind: 'skill' | 'command' = 'skill',
  memberNames: readonly string[] = [],
): ReactNode {
  const ranges: DecorationRange[] = []
  WIRE_RE.lastIndex = 0
  let wire: RegExpExecArray | null
  while ((wire = WIRE_RE.exec(text)) !== null) {
    ranges.push({
      start: wire.index,
      end: wire.index + wire[0].length,
      label: wire[0],
      kind: wire[2] === 'bot' ? 'bot' : 'session',
      display: wire[1] as string, // non-optional capture in WIRE_RE
    })
  }
  for (const rawLabel of [...new Set(sessionLabels)].sort((a, b) => b.length - a.length)) {
    const label = `@${rawLabel}`
    let start = text.indexOf(label)
    while (start >= 0) {
      ranges.push({ start, end: start + label.length, label, kind: 'session' })
      start = text.indexOf(label, start + label.length)
    }
  }
  for (const name of [...new Set(memberNames)].filter(name => name.trim() !== '').sort((a, b) => b.length - a.length)) {
    const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    const mention = new RegExp(`(?<![\\p{L}\\p{N}_])@${escaped}(?![\\p{L}\\p{N}_])`, 'giu')
    let found: RegExpExecArray | null
    while ((found = mention.exec(text)) !== null) {
      ranges.push({ start: found.index, end: found.index + found[0].length, label: found[0], kind: 'member', display: found[0] })
    }
  }
  // A `/` token ends at whitespace or the text end like the host skill
  // gesture; only `@` tokens shed sentence punctuation below.
  const re = /(^|\s)(\/[\w-]+(?=\s|$)|@"[^"\n]+"|@[^\s]+)/gu
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const tokenStart = m.index + (m[1] as string).length // (^|\s) captures '' at line start
    const rawLabel = m[2] as string // non-optional alternation capture
    const label = rawLabel.startsWith('@"')
      ? rawLabel
      : rawLabel.replace(TRAILING_PUNCTUATION_RE, '')
    if (label.length <= 1) continue
    if (label.startsWith('/') && !slashNames.includes(label.slice(1))) continue
    if (AEVEN_MENTION_RE.test(label)) {
      ranges.push({ start: tokenStart, end: tokenStart + label.length, label, kind: 'aeven', display: '@Æven' })
      continue
    }
    ranges.push({ start: tokenStart, end: tokenStart + label.length, label, kind: 'plain' })
  }
  const rankOf = (range: DecorationRange): number => range.kind === 'plain' || range.kind === 'aeven' ? 1 : 0
  ranges.sort((a, b) => a.start - b.start || rankOf(a) - rankOf(b) || b.end - a.end)
  const parts: ReactNode[] = []
  let cursor = 0
  const pushPlain = (from: number, to: number): void => {
    parts.push(<span key={`t${from}`} className={css.plainRun}>{text.slice(from, to)}</span>)
  }
  for (const range of ranges) {
    if (range.start < cursor) continue
    const { start: tokenStart, end, label, kind } = range
    if (tokenStart > cursor) pushPlain(cursor, tokenStart)
    const fileKind = label.startsWith('@') ? label.endsWith('/') ? 'folder' : 'file' : undefined
    const referenceKind = kind === 'aeven' || kind === 'member' ? undefined : kind === 'plain' ? fileKind : kind
    const displayLabel = range.display
      ?? (referenceKind === undefined
        ? label
        : referenceKind === 'session'
          ? label.slice(1)
          : label.slice(1).replace(/^"|"$/gu, '').split(/[\\/]/u).filter(Boolean).at(-1) ?? label.slice(1))
    parts.push(
      <span
        key={tokenStart}
        className={css.refChip}
        data-ref-chip={kind === 'aeven' || kind === 'member' ? kind : referenceKind ?? slashKind}
        // A bot's wire form carries its id, which means nothing to the reader.
        title={kind === 'bot' ? displayLabel : label}
      >
        {referenceKind !== undefined && (
          <ReferenceIcon kind={referenceKind} size={16} className={css.refIcon} />
        )}
        {displayLabel}
      </span>,
    )
    cursor = end
  }
  if (parts.length === 0) return <span className={css.plainRun}>{text}</span>
  if (cursor < text.length) pushPlain(cursor, text.length)
  return <>{parts}</>
}
