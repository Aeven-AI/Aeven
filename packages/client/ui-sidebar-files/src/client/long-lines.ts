/**
 * The whole text of a file whose lines are too long for the source view to draw: each long line is split into
 * pieces of at most a fixed length, so the view draws only the pieces on screen, and the line numbers name each
 * file line once, on its first piece.
 * @module
 */

/** A file's text with its long lines split into pieces, and the file line each shown line starts. */
export interface SplitText {
  /** The text as shown: every line of the file, long ones split into pieces. */
  readonly text: string
  /**
   * The number to show beside a shown line, counting from 1.
   * @param shownLine - the shown line's number, counting from 1.
   * @returns the file line's number on its first piece, and an empty string on a continuation piece.
   */
  readonly numberOf: (shownLine: number) => string
}

/**
 * Split each line longer than `pieceLength` characters into pieces of that length, never between the two halves of
 * a surrogate pair.
 * @param text - the whole file.
 * @param pieceLength - the most characters in one shown line.
 * @returns the shown text and its line numbers.
 */
export function splitLongLines(text: string, pieceLength: number): SplitText {
  const pieces: string[] = []
  // For each shown line, the file line it begins, or 0 for a continuation piece.
  const numbers: number[] = []
  let line = 1
  let start = 0
  while (start <= text.length) {
    const newline = text.indexOf('\n', start)
    const end = newline === -1 ? text.length : newline
    let at = start
    let first = true
    do {
      let stop = Math.min(at + pieceLength, end)
      const last = text.charCodeAt(stop - 1)
      if (stop < end && last >= 0xD800 && last <= 0xDBFF) stop -= 1
      pieces.push(text.slice(at, stop))
      numbers.push(first ? line : 0)
      first = false
      at = stop
    } while (at < end)
    if (newline === -1) break
    line += 1
    start = newline + 1
  }
  return {
    text: pieces.join('\n'),
    numberOf: (shownLine) => {
      const number = numbers[shownLine - 1]
      return number === undefined || number === 0 ? '' : String(number)
    },
  }
}
