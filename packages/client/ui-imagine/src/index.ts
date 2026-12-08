/**
 * Imagine surface plugin, node half. The browser half ships via exports["./client"], discovered through the
 * package.json avn.client declaration; this half states in the served page where the template galleries' pictures
 * beyond each cover are fetched from.
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
// Empty type import carries the `webserver/index-inject` event merge.
import type {} from '@aeven/host-webserver'

/** Page global carrying {@link ImagineClientConfig}; the browser half reads it. */
export const IMAGINE_CLIENT_CONFIG_GLOBAL = '__AVN_IMAGINE__'

/** What the Host states in the served page. */
export interface ImagineClientConfig {
  readonly templatePicturesUrl?: string
}

/** Plugin config, validated by the same-named schemastery schema. */
export interface Config {
  /**
   * Origin serving `slide-templates/` and `cv-templates/` in full, such as `https://chat.aeven.io`. Set by a
   * deployment whose own web assets hold only each template's cover; unset, every picture comes from the page's
   * own assets.
   */
  templatePicturesUrl?: string
}

export const Config: z<Config> = z.object({
  templatePicturesUrl: z.string().pattern(/^https?:\/\/[^/]+$/),
})

/**
 * State the configured pictures origin in the served page.
 * @param ctx - host plugin context.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const { templatePicturesUrl } = config
  if (templatePicturesUrl === undefined) return
  ctx.on('webserver/index-inject', (table) => {
    const value: ImagineClientConfig = { templatePicturesUrl }
    table.push({ kind: 'global', name: IMAGINE_CLIENT_CONFIG_GLOBAL, value })
  })
}
