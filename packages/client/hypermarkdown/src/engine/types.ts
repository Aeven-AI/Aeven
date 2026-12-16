import type { ReactNode } from 'react'
import type { Data } from 'vfile'

import type { PluginConfig } from './plugin-types.ts'
import type { AllowedTags, LinkSafetyConfig } from './sanitize.ts'
import type { HtmlMode, RendererComponents } from './processors.ts'
import type { UiOptions } from './config.ts'

/** How a block of streamed markdown is classified while it is still arriving. */
export type BlockType = 'text' | 'code' | 'table' | 'reasoning' | 'pending'

/** The kinds of block that render from a sub-block cache instead of a reparse. */
export type CacheType = 'code' | 'table' | 'list'

/** The unified pipelines the renderer keeps built and ready. */
export type ProcessorType =
  | 'regular'
  | 'regular-stream'
  | 'regular-animation'
  | 'cached-table'
  | 'cached-table-animation'
  | 'footnote'
  | 'footnote-animation'

/** What the renderer tells its subscribers about, on every update. */
export interface RendererState {
  md: string | null
  streaming: boolean | null
  animation: boolean | null
}

/** One rendered block, kept by key so re-renders reuse rather than rebuild it. */
export interface RenderBlock {
  key: number
  time: number
  element: ReactNode
}

/**
 * Where a block ends in the buffer.
 *
 * `md` is the block itself, `mdClose` the delimiter that ended it, and
 * `mdNext` whatever follows and belongs to the block after this one. When
 * `close` is false the block is still open and `md` is what can be shown so
 * far.
 */
export interface BlockBoundary {
  close: boolean
  md: string
  mdClose: string
  mdNext: string
}

/** Props the rehypeData plugin stamps onto every element of a given tag. */
export interface RehypeTagProps {
  [tagName: string]: Record<string, unknown>
}

/** The vfile data the renderer's own plugins read. */
export interface RendererFileData extends Data {
  rehypeData?: RehypeTagProps
}

/**
 * Everything a renderer is configured with: the presentation half inherited
 * from `UiOptions`, plus the behaviour that decides what the markdown becomes.
 *
 * A caller supplies only what it cares about. Left alone, the renderer
 * sanitizes raw HTML, runs no maths, highlighting or diagram stage (none of
 * them is bundled), renders reasoning where it appeared and draws its blocks
 * straight into the host's layout. Everything else — which components replace
 * which tags, how untrusted links are contained, the content itself — is here.
 *
 * This is the engine's option object; the component takes the same fields as
 * props, and the type is exported from the package root as the deprecated
 * `MarkdownStreamOptions`.
 */
export interface RendererOptions extends UiOptions {
  /**
   * The optional stages: maths, syntax highlighting, diagrams. Anything not
   * supplied is simply not part of the pipeline — see PluginConfig.
   */
  plugins?: PluginConfig | undefined
  /**
   * Turn sanitization off. Raw HTML in the markdown then reaches the DOM as
   * written — only ever do this for content you produced yourself.
   */
  /**
   * Components to render chosen tags with, merged over the built-in map.
   *
   * The renderer already claims `a`, `img`, `pre`, `table` and `m`; anything
   * here wins over those and can also claim tags it leaves alone, such as
   * inline `code`. Pass stable references — rehype-react keys elements by
   * component identity, so a function rebuilt per render remounts its element.
   */
  components?: RendererComponents | undefined
  html?: HtmlMode | undefined
  sanitize?: boolean | undefined
  /** Extra tags and attributes to let through sanitization. */
  allowedTags?: AllowedTags | undefined
  /** Where links and images are allowed to point. */
  linkSafety?: LinkSafetyConfig | undefined
  /**
   * Map an image's authored source to the URL it loads from. Called for every
   * image that passed link safety; returning undefined shows the image's alt
   * text instead. Absent, sources load as authored.
   */
  resolveImage?: ((src: string) => string | undefined) | undefined
  /**
   * Copy shown in place of an image that link safety refused, the host could
   * not resolve, or whose URL failed to load, naming the authored source.
   * Absent, only the alt text is shown — which is nothing at all when the
   * author wrote none.
   */
  imageUnavailableLabel?: string | undefined
  /**
   * Whether the bytes of an image the host knows of are still arriving, such
   * as a stored copy another device has not finished syncing. Such an image
   * shows a loading mark in its frame and loads again until it arrives,
   * instead of the unavailable state. Absent, no image is syncing.
   */
  imageSyncing?: ((src: string) => boolean) | undefined
  /**
   * Whether the host still shows this image here. `false` means it shows the
   * same artifact elsewhere, so dropping it is deliberate rather than a
   * failure: the alt text stands and the unavailable state is not used.
   */
  imageVisible?: ((src: string) => boolean) | undefined
  /**
   * Open an image the reader clicked, for a host that shows it enlarged.
   * Absent, images are not clickable.
   */
  onImageOpen?: ((image: { src: string; alt: string }) => void) | undefined
  /**
   * Somewhere else to put reasoning blocks.
   *
   * By default a model's reasoning renders where it appeared, inside this
   * component. A host that wants it elsewhere — above the message rather than
   * inside it — passes the element it should go into, or a function returning
   * one. Returning null renders it in place, so the callback can be handed a
   * ref that is not populated on the first pass.
   */
  reasoningTarget?: HTMLElement | null | (() => HTMLElement | null) | undefined
  /**
   * Class for a wrapping element. Supplying one introduces a `<div>` around
   * the rendered blocks; without it they are rendered into a fragment and sit
   * directly inside whatever the host laid out.
   */
  className?: string | undefined
  /** Markdown to render in one go. Ignored while `streaming` is true. */
  md?: string | undefined
  /** Feed content through `streamMd()` instead of the `md` prop. */
  streaming?: boolean | undefined
  /** Fade words in as they arrive. */
  animation?: boolean | undefined
  /** Called after each render so the host can keep the view pinned to the bottom. */
  scrollDown?: (() => void) | undefined
}
