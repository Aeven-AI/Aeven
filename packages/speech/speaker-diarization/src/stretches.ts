/**
 * Turns a diarizer's raw voice segments into the stretches a recording is reported as. Shared by
 * the Host's worker thread, which embeds this function's source text, and the browser diarizer,
 * which imports it; the function therefore uses nothing outside its own body.
 */

/** One raw voice segment: seconds from the start of the recording and the diarizer's speaker index. */
export interface RawStretch {
  start: number
  end: number
  speaker: number
}

/**
 * Clamp the segments to the recording, merge adjacent segments of one voice, fold stretches
 * shorter than `minEmbeddingSeconds` into the longer neighbour, and tile the recording: each
 * stretch runs to the next one's start (the boundary split halfway across a gap), the first from
 * zero, the last to the end. A recording with no voiced segment becomes one stretch.
 * @param segments - the diarizer's segments, in any order.
 * @param total - recording length in seconds.
 * @param minEmbeddingSeconds - shortest stretch kept on its own.
 * @returns at least one stretch, in order, covering `[0, total]`.
 */
export function tileStretches(segments: readonly RawStretch[], total: number, minEmbeddingSeconds: number): RawStretch[] {
  let stretches = segments
    .map(s => ({ start: Math.max(0, s.start), end: Math.min(total, s.end), speaker: s.speaker }))
    .filter(s => s.end > s.start)
    .sort((a, b) => a.start - b.start)
  if (stretches.length === 0) stretches = [{ start: 0, end: total, speaker: 0 }]
  const merged: RawStretch[] = []
  for (const s of stretches) {
    const last = merged[merged.length - 1]
    if (last !== undefined && last.speaker === s.speaker) last.end = Math.max(last.end, s.end)
    else merged.push({ ...s })
  }
  for (let i = 0; i < merged.length && merged.length > 1;) {
    const s = merged[i]
    if (s === undefined || s.end - s.start >= minEmbeddingSeconds) { i++; continue }
    const before = merged[i - 1]
    const after = merged[i + 1]
    const target = before === undefined ? after : after === undefined ? before
      : (before.end - before.start >= after.end - after.start ? before : after)
    if (target === undefined) break
    target.start = Math.min(target.start, s.start)
    target.end = Math.max(target.end, s.end)
    merged.splice(i, 1)
    i = Math.max(0, i - 1)
    for (let j = 1; j < merged.length;) {
      const previous = merged[j - 1]
      const current = merged[j]
      if (previous !== undefined && current !== undefined && current.speaker === previous.speaker) {
        previous.end = current.end
        merged.splice(j, 1)
      } else j++
    }
  }
  for (let i = 1; i < merged.length; i++) {
    const previous = merged[i - 1]
    const current = merged[i]
    if (previous === undefined || current === undefined) continue
    current.start = previous.end = (previous.end + current.start) / 2
  }
  const first = merged[0]
  const last = merged[merged.length - 1]
  if (first !== undefined) first.start = 0
  if (last !== undefined) last.end = total
  return merged
}
