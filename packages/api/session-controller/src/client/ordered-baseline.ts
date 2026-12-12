/**
 * Merge an authoritative baseline without moving identities already visible to
 * the client. Baseline-only identities are inserted relative to the nearest
 * following known identity; identities absent from the baseline are removed.
 * Runs in time linear in both lists.
 *
 * @param current - the established client order.
 * @param baseline - the latest authoritative rows.
 * @param keyOf - stable identity selector.
 * @returns baseline-valued rows with the established relative order retained.
 */
export function mergeOrderedBaseline<T>(
  current: readonly T[],
  baseline: readonly T[],
  keyOf: (value: T) => unknown,
): T[] {
  const baselineByKey = new Map<unknown, T>()
  for (const value of baseline) baselineByKey.set(keyOf(value), value)

  const established = current
    .map(value => baselineByKey.get(keyOf(value)))
    .filter((value): value is T => value !== undefined)
  const establishedKeys = new Set(established.map(keyOf))

  // Each baseline-only row goes right before the nearest following established row, in baseline order; rows that no
  // established row follows trail the list.
  const anchors: unknown[] = new Array<unknown>(baseline.length)
  const trailing = Symbol('trailing')
  let anchor: unknown = trailing
  for (let index = baseline.length - 1; index >= 0; index--) {
    anchors[index] = anchor
    const value = baseline[index]
    /* v8 ignore next -- dense-array guard: index is bounded by baseline.length. */
    if (value === undefined) continue
    const key = keyOf(value)
    if (establishedKeys.has(key)) anchor = key
  }
  const inserted = new Map<unknown, T[]>()
  const placed = new Set<unknown>(establishedKeys)
  for (let index = 0; index < baseline.length; index++) {
    const value = baseline[index]
    /* v8 ignore next -- dense-array guard: index is bounded by baseline.length. */
    if (value === undefined) continue
    const key = keyOf(value)
    if (placed.has(key)) continue
    placed.add(key)
    const group = inserted.get(anchors[index])
    if (group === undefined) inserted.set(anchors[index], [value])
    else group.push(value)
  }

  const merged: T[] = []
  for (const value of established) {
    const key = keyOf(value)
    const group = inserted.get(key)
    if (group !== undefined) {
      for (const row of group) merged.push(row)
      inserted.delete(key)
    }
    merged.push(value)
  }
  for (const row of inserted.get(trailing) ?? []) merged.push(row)
  return merged
}
