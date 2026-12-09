/**
 * The map a Google Maps or `show_map` call draws in the conversation, derived from the call's arguments and its persisted result.
 * @module
 */
import type { ToolCallViewProps } from '@aeven/client-ui-tool/client'

/** One Maps Embed API map: its mode and the parameters the Aeven API passes on. */
export interface MapsEmbed {
  readonly mode: 'place' | 'search' | 'directions'
  readonly params: Readonly<Record<string, string>>
}

/** Embed travel modes by the `travelMode` of a `compute_routes` call. */
const TRAVEL_MODES: Readonly<Record<string, string>> = { DRIVE: 'driving', WALK: 'walking', BICYCLE: 'bicycling', TRANSIT: 'transit' }

/**
 * A plain object, or undefined.
 * @param value - any parsed value.
 * @returns the value when it is a non-array object.
 */
function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/**
 * The call's arguments.
 * @param block - the call.
 * @returns the parsed arguments, or undefined when they do not parse to an object.
 */
function argsOf(block: ToolCallViewProps['block']): Record<string, unknown> | undefined {
  const call = 'kind' in block ? block.call : block
  if (call === null) return undefined
  try {
    return record(JSON.parse(call.argsRaw))
  } catch {
    // Malformed arguments draw no map; the call keeps its plain row.
    return undefined
  }
}

/**
 * A `compute_routes` waypoint as an Embed API location: an address, `place_id:<id>`, or `lat,lng`.
 * @param value - the waypoint argument.
 * @returns the location, or undefined when the waypoint names none.
 */
function waypoint(value: unknown): string | undefined {
  const point = record(value)
  if (point === undefined) return undefined
  if (typeof point.address === 'string' && point.address !== '') return point.address
  if (typeof point.placeId === 'string' && point.placeId !== '') return `place_id:${point.placeId}`
  const latLng = record(point.latLng)
  if (typeof latLng?.latitude === 'number' && typeof latLng.longitude === 'number') return `${latLng.latitude},${latLng.longitude}`
  return undefined
}

/**
 * The place ids a `search_places` result lists, from its structured content.
 * @param meta - the result's persisted metadata.
 * @returns the ids in result order.
 */
function placeIds(meta: unknown): readonly string[] {
  const places = record(record(meta)?.structuredContent)?.places
  if (!Array.isArray(places)) return []
  return places.flatMap((place) => {
    const id = record(place)?.id
    return typeof id === 'string' && id !== '' ? [id] : []
  })
}

/**
 * The map a `show_map` call asked for: a pinned place, a search, or a route.
 * @param args - the call's arguments.
 * @returns the map, or undefined when the arguments name none.
 */
function shownMap(args: Record<string, unknown>): MapsEmbed | undefined {
  const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
  const place = text(args.place)
  if (place !== undefined) return { mode: 'place', params: { q: place } }
  const search = text(args.search)
  if (search !== undefined) return { mode: 'search', params: { q: search } }
  const origin = text(args.origin)
  const destination = text(args.destination)
  if (origin === undefined || destination === undefined) return undefined
  const mode = text(args.travel_mode)
  return { mode: 'directions', params: mode === undefined ? { origin, destination } : { origin, destination, mode } }
}

/**
 * The map a settled call draws: the single place a search found, the search itself when it found more, the route a
 * `compute_routes` call planned, or what a built-in `show_map` call asked for.
 * @param block - the call.
 * @param tool - the tool's name after any connector prefix: `search_places`, `compute_routes`, or `show_map`.
 * @returns the map, or undefined while the call runs, after an error, or when nothing can be located.
 */
export function mapsEmbedOf(block: ToolCallViewProps['block'], tool: string): MapsEmbed | undefined {
  if (!('kind' in block) || block.isError) return undefined
  const args = argsOf(block)
  if (args === undefined) return undefined
  if (tool === 'search_places') {
    const ids = placeIds(block.meta)
    if (ids.length === 0) return undefined
    if (ids.length === 1) return { mode: 'place', params: { q: `place_id:${ids[0]}` } }
    const query = args.textQuery ?? args.text_query
    return typeof query === 'string' && query !== '' ? { mode: 'search', params: { q: query } } : { mode: 'place', params: { q: `place_id:${ids[0]}` } }
  }
  if (tool === 'show_map') return shownMap(args)
  if (tool === 'compute_routes') {
    const origin = waypoint(args.origin)
    const destination = waypoint(args.destination)
    if (origin === undefined || destination === undefined) return undefined
    const mode = typeof args.travelMode === 'string' ? TRAVEL_MODES[args.travelMode] : undefined
    return { mode: 'directions', params: mode === undefined ? { origin, destination } : { origin, destination, mode } }
  }
  return undefined
}

/**
 * The address of a map frame: the Aeven API's embed route, which adds Æven's embed key.
 * @param apiUrl - the Aeven API address the page was served with.
 * @param embed - the map.
 * @returns the frame's address.
 */
export function mapsEmbedUrl(apiUrl: string, embed: MapsEmbed): string {
  const url = new URL(`${apiUrl.replace(/\/+$/, '')}/connectors/maps/embed/${embed.mode}`)
  for (const [name, value] of Object.entries(embed.params)) url.searchParams.set(name, value)
  return url.href
}
