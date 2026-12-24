/** Index text rules shared by the service and its database worker: reserved characters, tokenizing, and snippets. */

/** Collision-free marker inserted before an FTS5 match by `highlight()`. */
export const FTS_HIGHLIGHT_START = '\uFDD0'
/** Collision-free marker inserted after an FTS5 match by `highlight()`. */
export const FTS_HIGHLIGHT_END = '\uFDD1'

/**
 * Collision-free break the index writes on both sides of each CJK character. The tokenizer declares it a separator,
 * so every character of a script written without spaces between words is one token.
 */
export const FTS_CJK_BREAK = '\uFDD2'

/** Tokenizer of every document and query-probe table. */
export const FTS_TOKENIZER = `unicode61 separators '${FTS_CJK_BREAK}'`

/** Han, kana, and Hangul characters: scripts the index tokenizes one character at a time. */
const CJK_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu

/** A maximal run of {@link CJK_CHARACTER}s, which a query matches as one phrase. */
export const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu

/**
 * FTS5 expression requiring every query token, in any order, each quoted so query syntax stays inert data. The tokens
 * of one CJK run share one quoted phrase, so a run matches only with its characters adjacent and in order, as a word
 * does.
 * @param tokens - the query's tokens, in order.
 * @param phrases - per token, the CJK run it came from, or -1 outside any run.
 * @param isPrefix - whether the final token also matches the longer tokens it begins.
 * @returns an implicit-AND FTS5 expression; the final token or phrase carries `*` when its last token is a prefix.
 */
export function tokenMatchExpression(
  tokens: readonly string[],
  phrases: readonly number[],
  isPrefix: (token: string) => boolean,
): string {
  const parts: string[] = []
  for (let start = 0; start < tokens.length;) {
    const phrase = phrases[start] ?? -1
    let end = start + 1
    if (phrase >= 0) while (end < tokens.length && phrases[end] === phrase) end += 1
    const quoted = `"${tokens.slice(start, end).map(token => token.replaceAll('"', '""')).join(' ')}"`
    parts.push(end === tokens.length && isPrefix(tokens[end - 1] as string) ? `${quoted}*` : quoted)
    start = end
  }
  return parts.join(' ')
}

/**
 * Write {@link FTS_CJK_BREAK} on both sides of every CJK character, so the tokenizer makes each one a token apart
 * from its neighbours, including letters and digits next to it.
 * @param text - sanitized document or query text.
 * @returns the text the index tokenizes; {@link withoutCjkBreaks} restores the original.
 */
export function withCjkBreaks(text: string): string {
  return text.replace(CJK_CHARACTER, character => `${FTS_CJK_BREAK}${character}${FTS_CJK_BREAK}`)
}

/**
 * Remove the breaks {@link withCjkBreaks} wrote.
 * @param text - indexed text, such as `highlight()` output.
 * @returns the text as it was before indexing.
 */
export function withoutCjkBreaks(text: string): string {
  return text.replaceAll(FTS_CJK_BREAK, '')
}

/**
 * Remove reserved marker collisions before text enters FTS5 or MATCH.
 * @param text - extracted document text or normalized caller query.
 * @returns text with reserved noncharacters mapped to replacement characters.
 */
export function sanitizeFtsText(text: string): string {
  return text
    .replaceAll('\0', '\uFFFD')
    .replaceAll(FTS_HIGHLIGHT_START, '\uFFFD')
    .replaceAll(FTS_HIGHLIGHT_END, '\uFFFD')
    .replaceAll(FTS_CJK_BREAK, '\uFFFD')
}

/**
 * Count the highlight spans FTS5 draws for one document.
 *
 * `highlight()` merges overlapping phrase ranges into one span and leaves
 * abutting ranges separate. `offsets` are the phrase start positions in token
 * order; `phraseLength` is the number of tokens in the phrase.
 * @param offsets - phrase start positions in one document.
 * @param phraseLength - token count of the phrase, at least 1.
 * @returns the number of spans `highlight()` would insert.
 */
export function mergedSpanCount(offsets: readonly number[], phraseLength: number): number {
  if (phraseLength < 1 || offsets.length === 0) return 0
  const ordered = [...offsets].sort((left, right) => left - right)
  let count = 0
  let end = Number.NEGATIVE_INFINITY
  for (const offset of ordered) {
    if (offset < end) continue
    count += 1
    end = offset + phraseLength
  }
  return count
}

/**
 * Build a whitespace-normalized excerpt no longer than `maxChars`.
 * @param markedText - complete document with FTS5 `highlight()` markers.
 * @param maxChars - maximum result length in Unicode code points.
 * @returns bounded plain-text snippet.
 */
export function makeSnippet(markedText: string, maxChars: number): string {
  const { text: clean, matchStart } = normalizeMarkedText(markedText)
  const characters = Array.from(clean)
  if (characters.length <= maxChars) return clean
  if (maxChars === 1) return '…'
  const matchedIndex = Math.min(matchStart, characters.length - 1)
  let start = Math.max(0, matchedIndex - Math.floor(maxChars / 3))
  const prefix = start > 0 ? '…' : ''
  let suffix = '…'
  let contentLength = maxChars - prefix.length - suffix.length
  if (contentLength < 1) {
    start = matchedIndex
    suffix = ''
    contentLength = maxChars - prefix.length - suffix.length
  } else if (matchedIndex >= start + contentLength) {
    start = matchedIndex - contentLength + 1
  }
  let end = Math.min(characters.length, start + contentLength)
  if (end === characters.length) {
    suffix = ''
    contentLength = maxChars - prefix.length
    start = Math.max(0, end - contentLength)
  }
  end = Math.min(characters.length, start + contentLength)
  return `${prefix}${characters.slice(start, end).join('')}${suffix}`
}

function normalizeMarkedText(markedText: string): { text: string; matchStart: number } {
  const characters: string[] = []
  let matchStart: number | undefined
  for (const character of markedText) {
    if (character === FTS_HIGHLIGHT_START) {
      matchStart ??= characters.length
      continue
    }
    if (character === FTS_HIGHLIGHT_END) continue
    if (/\s/u.test(character)) {
      if (characters.length > 0 && characters.at(-1) !== ' ') characters.push(' ')
    } else {
      characters.push(character)
    }
  }
  if (characters.at(-1) === ' ') characters.pop()
  return {
    text: characters.join(''),
    matchStart: matchStart ?? 0,
  }
}
