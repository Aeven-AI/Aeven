/**
 * The map a Google Maps call draws: one place, a search, or a route, loaded through the Aeven API's embed route.
 */

import { describe, expect, it } from 'vitest'
import type { ToolCallViewProps } from '@aeven/client-ui-tool/client'
import { mapsEmbedOf, mapsEmbedUrl } from '../src/client/google-maps.ts'

type Block = ToolCallViewProps['block']

function settled(args: unknown, meta?: unknown, isError = false): Block {
  return {
    kind: 'tool-result', seq: 1, time: 0, callId: 'c', call: { name: 'mcp__google-maps_0123abcd__x', argsRaw: JSON.stringify(args) },
    callTime: 0, content: [], isError, meta, subCalls: [],
  } as unknown as Block
}

const places = (...ids: string[]) => ({ structuredContent: { places: ids.map(id => ({ id })) } })

describe('Google Maps card', () => {
  it('pins the one place a search found, and shows the search when it found more', () => {
    expect(mapsEmbedOf(settled({ textQuery: 'coffee' }, places('A')), 'search_places')).toEqual({ mode: 'place', params: { q: 'place_id:A' } })
    expect(mapsEmbedOf(settled({ text_query: 'coffee near Rijksmuseum' }, places('A', 'B')), 'search_places'))
      .toEqual({ mode: 'search', params: { q: 'coffee near Rijksmuseum' } })
  })

  it('draws the planned route with its travel mode from address, place, or coordinates', () => {
    const args = { origin: { address: 'Rijksmuseum' }, destination: { latLng: { latitude: 52.37, longitude: 4.89 } }, travelMode: 'WALK' }
    expect(mapsEmbedOf(settled(args, {}), 'compute_routes'))
      .toEqual({ mode: 'directions', params: { origin: 'Rijksmuseum', destination: '52.37,4.89', mode: 'walking' } })
    expect(mapsEmbedOf(settled({ origin: { placeId: 'P' }, destination: { address: 'Dam' } }, {}), 'compute_routes'))
      .toEqual({ mode: 'directions', params: { origin: 'place_id:P', destination: 'Dam' } })
  })

  it('draws what a show_map call asked for: a place, a search, or a route', () => {
    expect(mapsEmbedOf(settled({ place: 'Rijksmuseum, Amsterdam' }), 'show_map')).toEqual({ mode: 'place', params: { q: 'Rijksmuseum, Amsterdam' } })
    expect(mapsEmbedOf(settled({ search: 'coffee in De Pijp' }), 'show_map')).toEqual({ mode: 'search', params: { q: 'coffee in De Pijp' } })
    expect(mapsEmbedOf(settled({ origin: 'Rijksmuseum', destination: 'Dam', travel_mode: 'walking' }), 'show_map'))
      .toEqual({ mode: 'directions', params: { origin: 'Rijksmuseum', destination: 'Dam', mode: 'walking' } })
    expect(mapsEmbedOf(settled({ origin: 'Rijksmuseum' }), 'show_map')).toBeUndefined()
  })

  it('draws nothing while running, after an error, or without anything to locate', () => {
    const running = { callId: 'c', name: 'x', argsRaw: '{}', turn: 1, step: 1, time: 0, subCalls: [] } as unknown as Block
    expect(mapsEmbedOf(running, 'search_places')).toBeUndefined()
    expect(mapsEmbedOf(settled({ textQuery: 'x' }, places('A'), true), 'search_places')).toBeUndefined()
    expect(mapsEmbedOf(settled({ textQuery: 'x' }, places()), 'search_places')).toBeUndefined()
    expect(mapsEmbedOf(settled({ origin: {} , destination: { address: 'Dam' } }, {}), 'compute_routes')).toBeUndefined()
    expect(mapsEmbedOf(settled({ location: 'x' }, {}), 'lookup_weather')).toBeUndefined()
  })

  it('loads the map through the Aeven API, never with a key of its own', () => {
    const url = new URL(mapsEmbedUrl('https://chat.aeven.io/api', { mode: 'directions', params: { origin: 'A B', destination: 'place_id:C' } }))
    expect(url.origin + url.pathname).toBe('https://chat.aeven.io/api/connectors/maps/embed/directions')
    expect(Object.fromEntries(url.searchParams)).toEqual({ origin: 'A B', destination: 'place_id:C' })
  })
})
