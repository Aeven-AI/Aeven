/**
 * Fields of one synced map that merge independently, each with the time it was written under a second key of the map.
 */
import type { Map as YMap, YMapEvent } from 'yjs'
import { laterThan } from './later.ts'

/** The key of the map that holds when a field was written. */
export type FieldTimeKey = (field: string) => string

/**
 * When a field was written.
 * @param map - the document's fields.
 * @param key - the key that holds the field's time.
 * @returns milliseconds since the Unix epoch; undefined for a field that is absent or was written without its time.
 */
export function fieldTime(map: YMap<unknown>, key: string): number | undefined {
  const at = map.get(key)
  return typeof at === 'number' ? at : undefined
}

/**
 * Write a field with its time, in a transaction of the caller when several belong together.
 * @param map - the document's fields.
 * @param field - the field.
 * @param value - its new value.
 * @param timeKey - names the key that holds a field's time.
 * @param at - the time from {@link laterThan} of a change made earlier; a change made now when absent.
 */
export function writeField(
  map: YMap<unknown>, field: string, value: unknown, timeKey: FieldTimeKey, at: number = laterThan(fieldTime(map, timeKey(field))),
): void {
  map.set(field, value)
  map.set(timeKey(field), at)
}

/**
 * Put back each field this device wrote later than the one another device's concurrent write replaced it with. Call it
 * from the map's observer for a transaction of another device, before its fields are stored here. A field written
 * without its time, as earlier builds write it, is taken as it is.
 * @param event - the change of the map.
 * @param timeKey - names the key that holds a field's time.
 */
export function keepLaterFields(event: YMapEvent<unknown>, timeKey: FieldTimeKey): void {
  const map = event.target
  const restored: { field: string; value: unknown; at: number }[] = []
  for (const [field, value] of event.changes.keys) {
    const before: unknown = event.changes.keys.get(timeKey(field))?.oldValue
    const after = fieldTime(map, timeKey(field))
    if (value.action === 'update' && typeof before === 'number' && after !== undefined && before > after) {
      restored.push({ field, value: value.oldValue as unknown, at: before })
    }
  }
  if (restored.length === 0) return
  map.doc?.transact(() => {
    for (const { field, value, at } of restored) writeField(map, field, value, timeKey, at)
  })
}
