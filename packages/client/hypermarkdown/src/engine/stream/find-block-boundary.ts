import { patterns } from '../patterns.ts'
import { listMarkerFamily } from './list-structure.ts'

import type { BlockBoundary, BlockType } from '../types.ts'

/**
 * Where one block of streamed markdown ends and the next begins.
 *
 * The answer comes from the buffer alone, so a block can be re-examined as
 * often as the stream needs. The one exception is the footnote bookkeeping,
 * because a definition can arrive long after the block that refers to it.
 */

const indentOf = (md: string): number => patterns.listIndentOnlyRegex.exec(md)![0].length

interface CodeRegexConfig {
  fencedCodeRegex: RegExp
  indentedCodeRegex: RegExp
}

/**
 * The footnote bookkeeping a boundary search reads and updates: the definitions
 * already collected, plus the placeholders it adds for references whose real
 * definition has not arrived yet.
 */
export interface FootnoteRefs {
  footnotes: Map<string, string>
  mdExtra: Map<string, string>
}

/**
 * Where one block of streamed markdown ends and the next begins.
 *
 * Everything here works on the buffer alone: given the same text it gives the
 * same answer, so a block can be re-examined as often as the stream needs.
 * The one exception is the footnote bookkeeping findBlockBoundary() is handed,
 * because a definition can arrive long after the block that refers to it.
 */

/**
 * Where the fenced region containing `index` begins, or -1 when `index` is not
 * inside one.
 *
 * A fence closes only on a marker of the same character that is at least as
 * long as the one that opened it, which is what lets a ````markdown block hold
 * a ```js block inside it. A region that never closes runs to the end of the
 * buffer, so a still-open fence counts as containing everything after it.
 * @param mdBuffer - the buffer being examined.
 * @param index - offset of a candidate block boundary.
 * @returns offset where the containing region's opening marker starts, or -1.
 */
function fenceStartCovering(mdBuffer: string, index: number): number {
  let offset = 0
  let openIndex = -1
  let openChar = ''
  let openLength = 0

  for (const line of mdBuffer.split('\n')) {
    const fence = /^[ \t]*(?:`{3,}|~{3,})/.exec(line)
    const lineEnd = offset + line.length + 1

    if (fence) {
      const marker = fence[0].trim()
      const char = marker.charAt(0)

      if (openIndex === -1) {
        openIndex = offset
        openChar = char
        openLength = marker.length
      } else if (char === openChar && marker.length >= openLength) {
        // The boundary sits between this region's markers, so it is content.
        if (index > openIndex && index < lineEnd) {
          return openIndex
        }

        openIndex = -1
        openChar = ''
        openLength = 0
      }
    }

    offset = lineEnd
  }

  // An unclosed region runs to the end of the buffer.
  return openIndex !== -1 && index > openIndex ? openIndex : -1
}

/**
 * One line that shows a picture or a video on its own: an image, an image
 * wrapped in a link, or a YouTube or Vimeo link or bare address. The renderer
 * groups consecutive paragraphs of these into one row.
 */
const MEDIA_LINE = /^[ \t]*(?:!\[[^\]\n]*\]\([^)\n]*\)|\[!\[[^\]\n]*\]\([^)\n]*\)\]\([^)\n]*\)|\[[^\]\n]*\]\([^)\n]*(?:youtube\.com|youtu\.be|vimeo\.com)[^)\n]*\)|<?https?:\/\/[^\s>]*(?:youtube\.com|youtu\.be|vimeo\.com)[^\s>]*>?)[ \t]*$/i

/**
 * Whether a paragraph holds nothing but media lines.
 * @param paragraph - text between two blank lines.
 * @returns true when every non-blank line is a {@link MEDIA_LINE}.
 */
function isMediaParagraph(paragraph: string): boolean {
  const lines = paragraph.split('\n').filter(line => line.trim() !== '')
  return lines.length > 0 && lines.every(line => MEDIA_LINE.test(line))
}

/**
 * Where the run of media paragraphs that ends at a blank line begins.
 * @param mdBuffer - the buffer being examined.
 * @param closeIndex - offset of the blank line that would close the block.
 * @returns offset of the run's first paragraph, or undefined when the
 *   paragraph before the blank line is not media.
 */
function mediaRunStart(mdBuffer: string, closeIndex: number): number | undefined {
  let end = closeIndex
  let runStart: number | undefined

  while (end > 0) {
    const previous = mdBuffer.lastIndexOf('\n\n', end - 1)
    const start = previous === -1 ? 0 : previous + 2

    if (start >= end || !isMediaParagraph(mdBuffer.substring(start, end))) {
      break
    }

    runStart = start

    if (previous === -1) {
      break
    }

    end = previous
  }

  return runStart
}

/**
 * Whether what follows a blank line may still continue a media run: nothing
 * yet, a line still arriving that could become a media line, or a finished
 * media line.
 * @param rest - the buffer after the blank line.
 * @returns false once the next paragraph is known to be something else.
 */
function mediaMayFollow(rest: string): boolean {
  const next = rest.replace(/^\s+/, '')
  const lineEnd = next.indexOf('\n')

  if (lineEnd !== -1) {
    return MEDIA_LINE.test(next.substring(0, lineEnd))
  }

  return next === ''
    || next.startsWith('!')
    || next.startsWith('[')
    || next.startsWith('<')
    || next.startsWith('http')
    || 'https://'.startsWith(next)
}

/**
 * Cut one block out of the streaming buffer.
 *
 * The block ends at the first blank line, rule, closing fence or closing
 * reasoning tag that the block type treats as content, and the returned
 * boundary says whether that end was found yet. An open block is still handed
 * back whole, so an unfinished fence renders its contents while it streams.
 * @param mdBuffer - the uncommitted markdown text received so far.
 * @param blockType - the type detectBlockType() settled on for this buffer,
 *   which selects the rules that end the block.
 * @param refs - the footnote bookkeeping to read from and add placeholders to.
 * @returns the block text to render, the marker that closed it, the text left
 *   for the next block, and whether the block closed inside this buffer.
 */
export function findBlockBoundary(
  mdBuffer: string,
  blockType: BlockType,
  refs: FootnoteRefs,
): BlockBoundary {
  let refClose
  let lineClose
  let hrRuleClose
  let codeBlockClose
  let doubleLineClose

  const doubleLine = '\n\n'

  const hrRegex = patterns.hrCloseRegex
  const fencedCodeRegex = patterns.fencedCloseRegex
  const indentedCodeRegex = patterns.indentedCodeRegex

  // Blank lines, rules and fences inside reasoning are its own content, so the
  // only thing that ends the block is the closing tag.
  if (blockType === 'reasoning') {
    const closing = patterns.reasoningCloseRegex.exec(mdBuffer)

    if (!closing) {
      return { close: false, md: mdBuffer, mdClose: '', mdNext: '' }
    }

    const end = closing.index + closing[0].length

    return {
      close: true,
      md: mdBuffer.slice(0, end),
      mdClose: closing[0],
      mdNext: mdBuffer.slice(end).replace(/^\r?\n/, ''),
    }
  }

  if (blockType === 'text') {
    mdBuffer = mapNotes(mdBuffer)

    // Blank lines, rules and headings separate prose and are content inside a
    // fence. A boundary taken from within one consumes the opening marker into
    // the text block, which leaves the closing marker to be read as an opener
    // and renders the rest of the document as code.
    const beforeFence = <T extends BlockBoundary | undefined | null>(close: T): T | BlockBoundary => {
      if (close === undefined || close === null || ! close.close) {
        return close
      }

      const fenceAt = fenceStartCovering(mdBuffer, close.md.length)

      if (fenceAt === -1) {
        return close
      }

      // The fence opens this buffer, so there is no prose to close first: the
      // whole buffer belongs to the block the fence starts.
      if (fenceAt === 0) {
        return { close: false, md: mdBuffer, mdClose: '', mdNext: '' }
      }

      return {
        close: true,
        md: mdBuffer.substring(0, fenceAt),
        mdClose: '',
        mdNext: mdBuffer.substring(fenceAt),
      }
    }

    refClose = beforeFence(getRefClose(mdBuffer))
    if (refClose) {
      return refClose
    }

    lineClose = beforeFence(getLineClose(mdBuffer, blockType))
    if (lineClose) {
      return lineClose
    }

    hrRuleClose = beforeFence(getHrRuleClose(mdBuffer, blockType, hrRegex))
    if (hrRuleClose) {
      return hrRuleClose
    }

    doubleLineClose = beforeFence(getDoubleLineClose(mdBuffer, blockType, doubleLine))
    if (doubleLineClose) {
      return doubleLineClose
    }

    codeBlockClose = getCodeBlockClose(mdBuffer, blockType, {
      fencedCodeRegex,
      indentedCodeRegex,
    })
    return beforeFence(codeBlockClose)
  }

  if (blockType === 'code') {
    codeBlockClose = getCodeBlockClose(mdBuffer, blockType, {
      fencedCodeRegex,
      indentedCodeRegex,
    })

    if (codeBlockClose) {
      return codeBlockClose
    }

    return {
      close: false,
      md: mdBuffer,
      mdClose: '',
      mdNext: '',
    }
  }

  if (blockType === 'table') {
    mdBuffer = mapNotes(mdBuffer)

    // A table ends at the first blank line, so that is where the block ends.
    // Ending it at the last one instead let a delta carrying a table and the
    // prose after it absorb that prose into the table, which the repair then
    // rebuilt as extra rows.
    const closeIndex = mdBuffer.indexOf(doubleLine)

    if (closeIndex === -1) {
      return {
        close: false,
        md: mdBuffer,
        mdClose: '',
        mdNext: '',
      }
    }

    const closeEndIndex = closeIndex + doubleLine.length

    return {
      close: true,
      md: mdBuffer.substring(0, closeEndIndex),
      mdNext: mdBuffer.substring(closeEndIndex),
      mdClose: doubleLine,
    }
  }

  return {
    close: false,
    md: mdBuffer,
    mdClose: '',
    mdNext: '',
  }

  function mapNotes(mdBuffer: string): string {
    let id
    let seen: Record<string, true>

    let match
    let matches

    let definition

    matches = mdBuffer.match(patterns.footnoteRegex)
    if (!matches) {
      return mdBuffer
    } else {
      seen = {}
      for (match of matches) {
        if (!seen[match]) {
          seen[match] = true
          if (!refs.footnotes.has(match)) {
            id = match.substring(2, match.length - 1)
            definition = `${match}: ${id}`
            refs.mdExtra.set(match, definition)
          }
        }
      }

      return mdBuffer
    }
  }

  function getRefClose(mdBuffer: string): BlockBoundary | undefined {
    const usageMatch = mdBuffer.match(patterns.refRegex)
    const definitionMatch = mdBuffer.match(patterns.definitionRegex)

    const hasUsage = Array.isArray(usageMatch) && usageMatch.length > 0
    const hasDefinition =
      Array.isArray(definitionMatch) && definitionMatch.length > 0

    if (hasUsage && ! hasDefinition) {
      return {
        close: false,
        md: mdBuffer,
        mdClose: '',
        mdNext: '',
      }
    }

    return undefined
  }

  function getLineClose(
    mdBuffer: string,
    _blockType: BlockType,
  ): BlockBoundary | undefined {
    let closeIndex

    const singleLine = '\n'
    const doubleLine = '\n\n'

    if (mdBuffer.startsWith(singleLine)) {
      // if the next character is not is a hr character [-_*]
      if (mdBuffer[2] !== '-' && mdBuffer[2] !== '_' && mdBuffer[2] !== '*') {
        if (!mdBuffer.startsWith(doubleLine)) {
          return {
            close: true,
            md: mdBuffer.substring(0, singleLine.length),
            mdNext: mdBuffer.substring(singleLine.length),
            mdClose: singleLine,
          }
        }
      }
    } else {
      closeIndex = mdBuffer.indexOf(singleLine)
      if (closeIndex !== -1) {
        // A new bullet used to close the block here, which rendered every
        // item of a tight list as its own <ul>. The list stays in one block
        // now; its settled items are cached so that costs nothing.
      }
    }

    return undefined
  }

  function getHrRuleClose(
    mdBuffer: string,
    _blockType: BlockType,
    hrRegex: RegExp,
  ): BlockBoundary | null {
    const match = mdBuffer.match(hrRegex)
    if (match) {
      const hrString = match[0]
      const startIndex = match.index ?? 0
      const endIndex = startIndex + hrString.length

      return {
        close: true,
        md: mdBuffer.substring(0, endIndex),
        mdNext: mdBuffer.substring(endIndex),
        mdClose: hrString,
      }
    }
    return null
  }

  function getDoubleLineClose(
    mdBuffer: string,
    _blockType: BlockType,
    doubleLine: string,
  ): BlockBoundary | undefined {
    let closeTag
    let closeIndex
    let closeEndIndex

    // A blank line does not end a loose list, so the block has to stay open
    // across it — for ordered markers as much as for bullets. It must still
    // end where the list does, though: holding it open unconditionally makes
    // one block swallow the rest of the document.
    if (patterns.listItemRegex.test(mdBuffer)) {
      closeIndex = mdBuffer.indexOf(doubleLine)

      while (closeIndex !== -1) {
        closeEndIndex = closeIndex + doubleLine.length

        if (!listContinues(mdBuffer, mdBuffer.substring(closeEndIndex))) {
          return {
            close: true,
            md: mdBuffer.substring(0, closeEndIndex),
            mdNext: mdBuffer.substring(closeEndIndex),
            mdClose: doubleLine,
          }
        }

        closeIndex = mdBuffer.indexOf(doubleLine, closeIndex + 1)
      }

      // No blank line ends this list, but something else still might — a
      // fence opening on the next line, say. Fall through rather than
      // declaring the block open, or that check never runs.
      return undefined
    }

    closeTag = doubleLine
    closeIndex = mdBuffer.lastIndexOf(closeTag)
    closeEndIndex = closeIndex + closeTag.length
    if (closeIndex !== -1) {
      // An indented block after a definition is that definition's second
      // paragraph, not a code block, so the two must stay together.
      if (definitionContinues(mdBuffer, closeIndex, closeEndIndex)) {
        return {
          close: false,
          md: mdBuffer,
          mdClose: '',
          mdNext: '',
        }
      }

      // A run of image or video lines must land in one block, or the row the
      // renderer builds from it splits where the stream happened to pause. The
      // run stays open until the paragraph after it shows it has ended.
      const runStart = mediaRunStart(mdBuffer, closeIndex)

      if (runStart !== undefined && mediaMayFollow(mdBuffer.substring(closeEndIndex))) {
        return runStart === 0
          ? { close: false, md: mdBuffer, mdClose: '', mdNext: '' }
          : {
            close: true,
            md: mdBuffer.substring(0, runStart),
            mdNext: mdBuffer.substring(runStart),
            mdClose: closeTag,
          }
      }

      return {
        close: true,
        md: mdBuffer.substring(0, closeEndIndex),
        mdNext: mdBuffer.substring(closeEndIndex),
        mdClose: closeTag,
      }
    }

    return undefined
  }

  function definitionContinues(
    mdBuffer: string,
    closeIndex: number,
    closeEndIndex: number,
  ): boolean {
    let rest
    let lineStart
    let lastLine

    rest = mdBuffer.substring(closeEndIndex)

    // Whitespace alone is undecided: the indent may still be arriving.
    if (
      !
      patterns.indentedRegex.test(rest) &&
      !
      patterns.blankOnlyRegex.test(rest)
    ) {
      return false
    }

    lineStart = mdBuffer.lastIndexOf('\n', closeIndex - 1)
    lastLine = mdBuffer.substring(lineStart + 1, closeIndex)

    return patterns.definitionLineRegex.test(lastLine)
  }

  // After a blank line a list carries on only if what follows is another
  // item or an indented continuation. A marker that is still arriving counts
  // as carrying on, so the list is never cut in half mid-bullet. An item with
  // another kind of marker starts the next list, which is a block of its own.
  function listContinues(list: string, rest: string): boolean {
    if (rest === '') {
      return true
    }

    if (patterns.listPartialRegex.test(rest)) {
      return true
    }

    // A fenced block indented under an item opens its own block, the way it
    // did before lists were held open across blank lines. Swallowing it here
    // leaves the fence sitting inside a paragraph.
    if (patterns.indentedFenceRegex.test(rest)) {
      return false
    }

    if (patterns.listItemRegex.test(rest) && indentOf(rest) <= indentOf(list)) {
      return listMarkerFamily(rest) === listMarkerFamily(list)
    }

    return (
      patterns.listItemRegex.test(rest) || patterns.listIndentRegex.test(rest)
    )
  }

  function getCodeBlockClose(
    mdBuffer: string,
    blockType: 'text',
    codeRegexConfig: CodeRegexConfig,
  ): BlockBoundary
  function getCodeBlockClose(
    mdBuffer: string,
    blockType: 'code',
    codeRegexConfig: CodeRegexConfig,
  ): BlockBoundary | undefined
  function getCodeBlockClose(
    mdBuffer: string,
    blockType: 'text' | 'code',
    codeRegexConfig: CodeRegexConfig,
  ): BlockBoundary | undefined {
    let match
    let ended

    let matchIndex
    let matchCount
    let matchStart
    let matchFinal

    const fencedCodeRegex = codeRegexConfig.fencedCodeRegex
    const indentedCodeRegex = codeRegexConfig.indentedCodeRegex

    if (blockType === 'text') {
      const interruptionMatch = mdBuffer.match(patterns.interuptRegex)

      if (interruptionMatch) {
        const mdCloseEndIndex = (interruptionMatch.index ?? 0) + 1 // End at \n
        return {
          close: true,
          md: mdBuffer.substring(0, mdCloseEndIndex),
          mdNext: mdBuffer.substring(mdCloseEndIndex),
          mdClose: '\n',
        }
      }

      match = mdBuffer.match(indentedCodeRegex)
      if (match) {
        matchStart = match.index ?? 0
        matchFinal = matchStart + match[0].length
        return {
          close: true,
          md: mdBuffer.substring(0, matchFinal),
          mdNext: mdBuffer.substring(matchFinal),
          mdClose: mdBuffer.substring(matchStart, matchFinal),
        }
      }

      return {
        close: false,
        md: mdBuffer,
        mdClose: '',
        mdNext: '',
      }
    }

    // The text case returned above, and this helper is only called for text or
    // code blocks, so the remaining path is necessarily code.
    match = mdBuffer.match(fencedCodeRegex)
    if (match) {
      matchCount = match.length
      if (matchCount === 1) {
        return {
          close: false,
          md: mdBuffer,
          mdClose: '',
          mdNext: '',
        }
      } else {
        matchStart = match.index ?? 0
        matchFinal = matchStart + match[0].length

        const remainder = mdBuffer.substring(matchFinal)

        if (remainder.startsWith('\n')) {
          const mdCloseEndIndex = matchFinal + 1
          return {
            close: true,
            md: mdBuffer.substring(0, mdCloseEndIndex),
            mdNext: mdBuffer.substring(mdCloseEndIndex),
            mdClose: '\n',
          }
        }

        return {
          close: false,
          md: mdBuffer,
          mdClose: '',
          mdNext: '',
        }
      }
    }

    match = mdBuffer.match(indentedCodeRegex)
    if (match) {
      matchIndex = mdBuffer.indexOf(doubleLine)
      if (matchIndex !== -1) {
        return {
          close: true,
          md: mdBuffer.substring(0, matchIndex),
          mdNext: mdBuffer.substring(matchIndex),
          mdClose: mdBuffer.substring(matchIndex),
        }
      }

      ended = indentedCodeBlockEnd(mdBuffer)
      if (ended.close) {
        return {
          close: true,
          md: ended.md,
          mdClose: ended.mdClose,
          mdNext: ended.mdNext,
        }
      }
    }

    return undefined
  }

  function indentedCodeBlockEnd(mdBuffer: string): BlockBoundary {
    const lines = mdBuffer.split('\n')
    let blockLineCount = 0

    for (const line of lines) {
      const isBlank = patterns.blankRegex.test(line)
      const isIndented = patterns.indentedRegex.test(line)

      if (isBlank || isIndented) {
        blockLineCount++
      } else {
        break
      }
    }

    if (blockLineCount === lines.length) {
      return {
        close: false,
        md: mdBuffer,
        mdClose: '',
        mdNext: '',
      }
    }

    const blockContent = lines.slice(0, blockLineCount).join('\n')
    const mdCloseEndIndex = blockContent.length

    return {
      close: true,
      md: mdBuffer.substring(0, mdCloseEndIndex),

      mdClose: '\n',
      mdNext: mdBuffer.substring(mdCloseEndIndex),
    }
  }
}

/** One piece of a document: either reasoning, or everything between it. */
export interface DocumentPart {
  md: string
  reasoning: boolean
}

/** The tags a model wraps its reasoning in, longest form checked on its own. */
const reasoningTags = ['think', 'thinking', 'reasoning']

interface TagSpan {
  start: number
  end: number
}

/** Where a reasoning tag's name ends, or -1 if no name sits at `at`. */
function reasoningTagName(md: string, at: number, closing: boolean): number {
  for (const name of reasoningTags) {
    const end = at + name.length

    if (md.slice(at, end).toLowerCase() !== name) {
      continue
    }

    const after = md.charAt(end)

    // "think" must not swallow the start of "thinking": the name only ends
    // here if the tag does too, or if attributes follow it.
    if (after === '>' || (closing ? after === ' ' || after === '\t' : /\s/.test(after))) {
      return end
    }
  }

  return -1
}

/**
 * Find the next reasoning tag at or after `from`.
 *
 * The patterns this replaces ended in "(?:\\s[^>]*)?>", which reads ahead to
 * the first ">" — so a buffer of half-written "<think " openers and no ">" at
 * all had every one of them scan the whole remaining buffer. The ">" is found
 * once here and only ever moves forward, and its absence ends the search
 * outright, since nothing after it could close a tag either.
 */
function findReasoningTag(
  md: string,
  from: number,
  closing: boolean,
): TagSpan | null {
  let gt = md.indexOf('>', from)

  for (
    let start = md.indexOf('<', from);
    start !== -1;
    start = md.indexOf('<', start + 1)
  ) {
    if (gt !== -1 && gt < start) {
      gt = md.indexOf('>', start)
    }

    if (gt === -1) {
      return null
    }

    let cursor = start + 1

    if (closing) {
      if (md.charAt(cursor) !== '/') {
        continue
      }

      cursor++
    }

    const nameEnd = reasoningTagName(md, cursor, closing)

    if (nameEnd === -1) {
      continue
    }

    if (md.charAt(nameEnd) === '>') {
      return { start, end: nameEnd + 1 }
    }

    if (!closing) {
      return { start, end: gt + 1 }
    }

    // A closing tag allows only spaces and tabs before its ">".
    let padded = nameEnd

    while (md.charAt(padded) === ' ' || md.charAt(padded) === '\t') {
      padded++
    }

    if (md.charAt(padded) === '>') {
      return { start, end: padded + 1 }
    }
  }

  return null
}

/**
 * Split a finished document on its reasoning blocks.
 *
 * The streaming path gets this for free from block detection; a document
 * handed over whole has to be cut up the same way so both render alike.
 *
 * A reasoning tag with no matching closing tag is left in the trailing prose
 * rather than treated as an unterminated block, and empty parts are dropped.
 * @param md - the complete markdown document to split.
 * @returns the document's parts in order, each flagged as reasoning or prose;
 *   the whole document as one prose part when it holds no reasoning block.
 */
export function splitReasoning(md: string): DocumentPart[] {
  const parts: DocumentPart[] = []

  let pointer = 0

  for (;;) {
    const open = findReasoningTag(md, pointer, false)

    if (!open) {
      break
    }

    const closing = findReasoningTag(md, open.end, true)

    if (!closing) {
      break
    }

    const before = md.slice(pointer, open.start)

    if (before.trim() !== '') {
      parts.push({ md: before, reasoning: false })
    }

    parts.push({ md: md.slice(open.end, closing.start), reasoning: true })
    pointer = closing.end
  }

  const rest = md.slice(pointer)

  if (rest.trim() !== '') {
    parts.push({ md: rest, reasoning: false })
  }

  return parts.length > 0 ? parts : [{ md, reasoning: false }]
}
