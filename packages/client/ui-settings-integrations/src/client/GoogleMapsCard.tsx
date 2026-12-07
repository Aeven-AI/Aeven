/**
 * A Google map drawn at the call that searched places, planned a route, or asked for a map with `show_map`.
 * @module
 */
import type { ToolCallViewProps } from '@aeven/client-ui-tool/client'
import type { PropsLocale } from '@aeven/client-ui-slots'
import { mapsEmbedOf, mapsEmbedUrl } from './google-maps.ts'
import css from './GoogleMapsCard.module.css'

/**
 * The Aeven API address the served page states as `__AVN_AEVEN__.apiUrl`.
 * @returns the address, or undefined when this deployment names none and no map can load.
 */
function apiUrl(): string | undefined {
  const url = (globalThis as { __AVN_AEVEN__?: { readonly apiUrl?: string } }).__AVN_AEVEN__?.apiUrl
  return url !== undefined && URL.canParse(url) ? url : undefined
}

/**
 * The map card for `search_places`, `compute_routes`, and `show_map`.
 * @returns the card, or null when the call has no map to draw.
 */
export function GoogleMapsCard({ block, toolName, t }: ToolCallViewProps & PropsLocale<'connector-cards'>) {
  const api = apiUrl()
  const embed = api === undefined ? undefined : mapsEmbedOf(block, toolName.replace(/^mcp__google-maps_[0-9a-f]{8}__/, ''))
  if (api === undefined || embed === undefined) return null
  return (
    <div className={css.root} data-google-map={embed.mode}>
      <iframe
        className={css.map}
        src={mapsEmbedUrl(api, embed)}
        title={t('map')}
        loading="lazy"
        referrerPolicy="strict-origin-when-cross-origin"
        allowFullScreen
      />
    </div>
  )
}
