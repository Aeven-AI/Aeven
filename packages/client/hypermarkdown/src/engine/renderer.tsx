import React, {
  Fragment,
  type ElementType,
  type ReactElement,
  type ReactNode,
} from 'react'

import { createPortal } from 'react-dom'

/**
 * What a rehype-react pipeline compiles to.
 *
 * unified types `processSync().result` through its `CompileResultMap`,
 * which resolves differently across `@types/react` major versions. Naming
 * the one shape this renderer relies on keeps the source compiling against
 * React 18 and 19 alike, matching the package's `react: >=18` peer range.
 */
type CompiledElement = ReactElement<{ children?: ReactNode[] }>

import { isTag } from './element-tag.ts'
import { RootClassContext } from './fullscreen-portal.tsx'
import * as runtime from './runtime.ts'

import MarkdownCode from './code/index.tsx'
import MarkdownTable from './table/index.tsx'
import Reasoning from './reasoning/index.tsx'

import { patterns } from './patterns.ts'
import { convertMath } from './math-notation.ts'
import { createProcessor } from './processors.ts'
import type { SafetyOptions } from './processors.ts'

import { resolveUi } from './config.ts'
import type { UiConfig } from './config.ts'

import type { PluginConfig } from './plugin-types.ts'
import { cellComponents, createComponents } from './components.tsx'
import type { RendererComponents } from './processors.ts'
import { collectReferences } from './stream/references.ts'
import { CodeCache, type LineHighlighter } from './cache/code.tsx'
import { ListCache } from './cache/list.tsx'
import { TableCache } from './cache/table.tsx'
import { listRoom } from './rehype/list-room.ts'
import { createInlineCaches } from './repair/inline-tokens.ts'
import { processInlineSyntax } from './repair/process-inline-syntax.ts'
import { repairTableSyntax } from './repair/tables.ts'
import { definitionsOnly } from './stream/definitions.ts'
import { detectBlockType } from './stream/detect-block-type.ts'
import {
  findBlockBoundary,
  splitReasoning,
} from './stream/find-block-boundary.ts'
import { listCacheable } from './stream/list-structure.ts'

import type {
  BlockBoundary,
  BlockType,
  CacheType,
  ProcessorType,
  RenderBlock,
  RendererFileData,
  RendererOptions,
  RendererState,
} from './types.ts'

class Renderer {
  /** Read by the component maps in components.tsx as well as by the renderer. */
  options: RendererOptions
  private listeners = new Set<() => void>()

  /** setState-style callbacks waiting for the host's next commit. */
  private pending: Array<() => void> = []

  /** Bumped on every update, so a subscriber can tell something changed. */
  private versionValue = 0

  private state: RendererState
  private mdState: string[] | null
  private blockType: BlockType | null
  private buffering: boolean | null
  /**
   * Whether the block being written fades its words in. Fixed when the block
   * opens: a block first drawn without the fade (text seeded into a view that
   * mounted mid-stream) keeps it off until it closes, so later chunks cannot
   * turn its visible words into fading spans and flash them.
   */
  private blockAnimation = true
  private cachedFootnotes: ReactElement | null
  private mdBuffer: string
  private footnoteBuffer: string
  private footnoteBufferProcessed: string
  private streamData: RenderBlock[]
  private cachedData: RenderBlock[]
  private blockId: number
  private mdExtra: Map<string, string>
  private footnotes: Map<string, string>
  private streamDataMap: Map<number, RenderBlock>
  /** Where this renderer's own blocks report fullscreen and alerts. */
  readonly events = new runtime.Emitter()

  /** The optional stages — maths, highlighting, diagrams — the host supplied. */
  private readonly plugins: PluginConfig

  /** What the pipelines let through from untrusted markdown. */
  private readonly safety: SafetyOptions

  /** Strings, icons, toolbar buttons and sizing, resolved once. */
  readonly ui: UiConfig

  private inlineCaches = createInlineCaches()

  // One cache per kind of block. Only one is ever active at a time, but each
  // keeps its own state so none has to know about the others.
  private codeCache = new CodeCache()
  private tableCache = new TableCache()
  private listCache = new ListCache()
  /** Pending settled passes, one per closed block; dropped on reset. */
  private settleTimers = new Map<number, ReturnType<typeof setTimeout>>()
  private components!: ReturnType<typeof createComponents> & RendererComponents
  /**
   * The cell map handed to every cached table and list append.
   *
   * Built once for the same reason {@link createComponents} is: rehype-react
   * keys elements by component identity, so a map rebuilt per append makes
   * every cell look like a different component and remounts it — which, for a
   * cell holding a diagram, re-runs the whole diagram engine over source that
   * did not change.
   */
  private cellMap!: ReturnType<typeof cellComponents> & RendererComponents
  /** Host-supplied component overrides, applied to every component map. */
  private componentOverrides!: RendererComponents
  /**
   * Pipelines are expensive to freeze: unified calls every configured plugin
   * attacher while doing it. Build each shape only when it is first needed,
   * then process every later file through that same frozen processor.
   */
  private processors = new Map<
    ProcessorType,
    ReturnType<typeof createProcessor>
  >()

  constructor(options: RendererOptions = {}) {
    const props = options
    this.options = options

    this.state = {
      md: props.md || null,
      streaming: props.streaming || null,
      animation: props.animation || null,
    }

    this.mdState = null

    this.blockType = null

    this.buffering = null

    this.cachedFootnotes = null

    this.mdBuffer = ''
    this.footnoteBuffer = ''
    this.footnoteBufferProcessed = ''

    this.streamData = []
    this.cachedData = []

    this.blockId = 0

    this.mdExtra = new Map()
    this.footnotes = new Map()
    this.streamDataMap = new Map()

    this.streamMd = this.streamMd.bind(this)
    this.processMd = this.processMd.bind(this)
    this.processCacheMd = this.processCacheMd.bind(this)

    this.streamText = this.streamText.bind(this)
    this.streamCode = this.streamCode.bind(this)
    this.streamTable = this.streamTable.bind(this)

    this.setMdState = this.setMdState.bind(this)
    this.initializeCache = this.initializeCache.bind(this)

    this.generateCachedData = this.generateCachedData.bind(this)
    this.generateStreamData = this.generateStreamData.bind(this)

    // rehype-react keys elements by the identity of the component it was given,
    // so a map rebuilt per processor makes the same block look like a different
    // component each time it moves between processors — which remounts it,
    // dropping fullscreen and restarting its animations. One map, built once.
    this.plugins = options.plugins ?? {}
    this.ui = resolveUi(options)
    this.safety = {
      html: options.html,
      sanitize: options.sanitize,
      allowedTags: options.allowedTags,
      linkSafety: options.linkSafety,
    }
    this.componentOverrides = options.components ?? {}
    this.components = { ...createComponents(this), ...this.componentOverrides }
    this.cellMap = { ...cellComponents(this), ...this.componentOverrides }

    this.cachedData = this.initializeCache(this.state)
  }

  get version(): number {
    return this.versionValue
  }

  /**
   * Merge streaming bookkeeping into local state and tell listeners to render.
   * The class used to be a React component; this is what setState did for it.
   *
   * `done` keeps setState's contract: it runs after the host has committed the
   * new content, not before. Callers use it to keep the view pinned to the
   * bottom, which only measures correctly once the rows are in the DOM. With
   * no subscriber there is nothing to wait for, so it runs straight away.
   */
  applyState(next: Record<string, unknown>, done?: () => void) {
    this.state = { ...this.state, ...next }
    this.versionValue += 1

    if (typeof done === 'function') {
      this.pending.push(done)
    }

    this.listeners.forEach((listener) =>{  listener() })

    if (this.listeners.size === 0) {
      this.flush()
    }
  }

  /**
   * Run the callbacks queued since the last flush. The host calls this from a
   * layout effect, so they see the committed DOM.
   */
  flush(): void {
    if (this.pending.length === 0) {
      return
    }

    const queued = this.pending
    this.pending = []

    queued.forEach((callback) => {
      callback()
    })
  }

  /** Subscribe to renders. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Update the options the engine reads while rendering. Called on every host
   * render, so it must stay cheap and must not invalidate cached output.
   */
  setOptions(next: Partial<RendererOptions>): void {
    this.options = { ...this.options, ...next }
  }

  /** Bumped by {@link setImageOptions}; images read it to re-resolve their sources and copy. */
  imageRevision = 0

  private readonly imageListeners = new Set<() => void>()

  /**
   * Observe image-resolver changes.
   * @param listener - called after each change.
   * @returns the unsubscribe function.
   */
  subscribeImages(listener: () => void): () => void {
    this.imageListeners.add(listener)
    return () => { this.imageListeners.delete(listener) }
  }

  /**
   * Replace the host's image resolver, its test for an image still syncing, and
   * the copy it shows when a source does not resolve. Every rendered image, including those in cached blocks,
   * re-renders, so a URL the host can only name later (a stored copy that
   * arrives with older history) replaces the one it named first, and copy that
   * follows the reader's language redraws in it; cached output is otherwise
   * untouched.
   * @param resolveImage - the host's current resolver.
   * @param imageUnavailableLabel - the host's current copy for an unresolved source.
   * @param imageSyncing - the host's current test for an image whose bytes are still arriving.
   */
  setImageOptions(
    resolveImage: RendererOptions['resolveImage'],
    imageUnavailableLabel: RendererOptions['imageUnavailableLabel'],
    imageSyncing: RendererOptions['imageSyncing'],
  ): void {
    if (
      this.options.resolveImage === resolveImage
      && this.options.imageUnavailableLabel === imageUnavailableLabel
      && this.options.imageSyncing === imageSyncing
    ) {
      return
    }
    this.options = { ...this.options, resolveImage, imageUnavailableLabel, imageSyncing }
    this.imageRevision++
    for (const listener of [...this.imageListeners]) listener()
  }

  /** Render a complete document, replacing anything shown before. */
  setMarkdown(md: string): void {
    if (this.state.md === md && this.cachedData?.length) {
      return
    }

    this.clear()
    this.state = { ...this.state, md }
    this.cachedData = this.initializeCache(this.state)
    this.applyState({})
  }

  /** Drop everything and start again, keeping the configured options. */
  reset(): void {
    this.clear()
    this.applyState({})
  }

  /** Replace a streaming document without publishing an empty intermediate render. */
  replaceStream(md: string, finalize: boolean): void {
    this.clear()
    this.streamMd(md, true, false, finalize)
  }

  private clear(): void {
    this.pending = []

    this.mdBuffer = ''
    this.footnoteBuffer = ''
    this.footnoteBufferProcessed = ''

    this.streamData = []
    this.cachedData = []
    this.streamDataMap = new Map()

    this.blockId = 0
    this.blockType = null
    this.buffering = null
    this.blockAnimation = true
    this.mdState = null

    this.mdExtra = new Map()
    this.footnotes = new Map()
    this.cachedFootnotes = null

    this.resetLineCache()

    this.settleTimers.forEach((timer) => {
      clearTimeout(timer)
    })

    this.settleTimers.clear()

  }

  /** The tags this renderer replaces with components of its own. */
  private resetLineCache(): void {
    this.codeCache.reset()
    this.tableCache.reset()
    this.listCache.reset()
  }

  // Components a table cell may contain. Kept narrow on purpose: a cell can
  // hold a link, an image or a mermaid ref, but never a nested table or fence.
  private initializeCache(state: RendererState): RenderBlock[] {
    let md
    let blockId
    let blockItem

    let timeNow

    let processedData

    const vm = this
    vm.cachedData = []

    timeNow = runtime.timeNow()

    if (state.md && state.md !== '') {
      // A finished document can still carry reasoning, and it has to come out
      // in its own block here too — otherwise a stored conversation renders
      // the model's thinking as though it were part of the answer.
      for (const part of splitReasoning(state.md)) {
        blockId = vm.blockId

        if (part.reasoning) {
          processedData = vm.placeReasoning(
            <Reasoning stream={false} ui={vm.ui} renderer={vm}>
              {vm.processMd(vm.mdMath(part.md, 'text'), false, false)}
            </Reasoning>,
            blockId,
          )
        } else {
          md = part.md
          md = vm.mdMath(md, 'renderer')
          md = repairTableSyntax(md, 'renderer', false)

          processedData = vm.processMd(md, false, false)
        }

        if (processedData) {
          blockItem = {
            key: blockId,
            time: timeNow,
            element: processedData,
          }

          vm.cachedData.push(blockItem)
          vm.blockId++
        }
      }
    }

    return vm.cachedData
  }

  streamMd(
    md: string,
    streaming: boolean,
    animation: boolean,
    finalize: boolean,
  ): void {
    let mdState
    let blockType: BlockType

    const vm = this

    mdState = vm.setMdState(md)

    if (md && md !== '') {
      vm.mdBuffer += md

      if (!vm.blockType) {
        blockType = detectBlockType(vm.mdBuffer, finalize)
      } else {
        blockType = vm.blockType

        // A block typed from its first characters can still turn out to be
        // code: "`" alone reads as text until the other two backticks land,
        // and an indented block reads as text until enough of its first line
        // has arrived to show the indent. Re-typing the whole buffer is what
        // keeps a block that was rendered while open from being stuck as the
        // kind it first looked like.
        if (blockType === 'text') {
          const retyped = detectBlockType(vm.mdBuffer, finalize)

          if (retyped === 'code') {
            blockType = 'code'
            vm.blockType = 'code'
          }
        }
      }

      if (blockType === 'pending') {
        // Nothing more is coming to resolve it, so settle for text.
        if (!finalize) {
          return
        }

        blockType = 'text'
      }

      // The detected type is handed to the drain through `blockType`, which
      // also carries the fence upgrade decided above.
      vm.blockType = blockType
    }

    vm.drainMd(mdState, streaming, animation, finalize)
  }

  // A delta may contain several complete blocks. Consume each boundary from
  // the current buffer, then render an open tail once and leave it for the
  // next delta. Finalization instead settles pending syntax and closes the
  // remaining tail.
  private drainMd(
    mdState: string[],
    streaming: boolean,
    animation: boolean,
    finalize: boolean,
  ): void {
    let guard
    let closes
    let blockType: BlockType
    let previousBuffer
    let closeObject: BlockBoundary

    const vm = this

    guard = 0

    while (vm.mdBuffer !== '' && guard < 1000) {
      previousBuffer = vm.mdBuffer

      blockType = vm.blockType || detectBlockType(vm.mdBuffer, finalize)

      if (blockType === 'pending') {
        if (!finalize) {
          return
        }

        blockType = 'text'
      }

      // Whether this block ends inside the buffer decides if the loop may go
      // round again. An open block still renders — that is how a partial
      // fence shows its content while it streams — but it renders once per
      // delta: re-processing it would re-commit the same unfinished block,
      // and an unfinished block renders differently from the settled one it
      // becomes. Finalization has no next delta, so it drains what is left.
      closeObject = findBlockBoundary(vm.mdBuffer, blockType, {
        footnotes: vm.footnotes,
        mdExtra: vm.mdExtra,
      })
      closes =  finalize ||  closeObject.close

      // An open block renders at most once per delta, and only from a delta
      // that consumed nothing before it. Rendering a tail after a boundary has
      // already been consumed commits an unfinished block that the settle pass
      // then fails to replace, which is how an indented code block loses the
      // chrome the finished document gives it. Left in the buffer, the tail
      // renders on the next delta exactly as it always has.
      vm.streamProcess(
        blockType,
        mdState,
        streaming,
        animation,
        finalize,
        closeObject,
      )

      if (!closes) {
        return
      }

      if (vm.mdBuffer === previousBuffer) {
        return
      }

      guard++
    }
  }

  private streamProcess(
    blockType: BlockType,
    mdState: string[],
    streaming: boolean,
    animation: boolean,
    finalize: boolean,
    boundary?: BlockBoundary,
  ): void {
    let pending
    let mdBuffer
    let closeObject
    let buffering

    const vm = this

    const references = collectReferences(vm.mdBuffer, vm.footnotes)

    if (references !== null) {
      vm.footnoteBuffer = references
    }
    closeObject =
      boundary ??
      findBlockBoundary(vm.mdBuffer, blockType, {
        footnotes: vm.footnotes,
        mdExtra: vm.mdExtra,
      })

    if (finalize && closeObject && ! closeObject.close) {
      closeObject = {
        close: true,
        md: vm.mdBuffer,
        mdClose: closeObject.mdClose || '',
        mdNext: '',
      }
    }

    if (!closeObject?.close) {
      vm.blockType = blockType
    } else {
      vm.blockType = null

      blockType = detectBlockType(closeObject.md, finalize)

      if (blockType === 'pending') {
        blockType = 'text'
      }
    }

    buffering = vm.buffering || false

    if (!buffering) {
      vm.blockId++
      vm.buffering = true
      vm.blockAnimation = animation

      vm.resetLineCache()
    }

    animation = animation && vm.blockAnimation

    mdBuffer = closeObject?.md || vm.mdBuffer

    mdBuffer = vm.mdMath(mdBuffer, blockType)

    // A closing block is complete, so nothing in it may be withheld.
    pending = ! closeObject?.close

    if (blockType === 'text') {
      mdBuffer = processInlineSyntax(
        mdBuffer,
        blockType,
        pending,
        vm.inlineCaches,
      )
      vm.streamText(
        mdBuffer,
        mdState,
        vm.blockId,
        closeObject,
        streaming,
        animation,
      )
      return
    }

    if (blockType === 'code') {
      mdBuffer = processInlineSyntax(
        mdBuffer,
        blockType,
        pending,
        vm.inlineCaches,
      )
      vm.streamCode(
        mdBuffer,
        mdState,
        vm.blockId,
        closeObject,
        streaming,
        animation,
      )
      return
    }

    if (blockType === 'reasoning') {
      vm.streamReasoning(
        mdBuffer,
        mdState,
        vm.blockId,
        closeObject,
        streaming,
        animation,
      )
      return
    }

    if (blockType === 'table') {
      mdBuffer = processInlineSyntax(
        mdBuffer,
        blockType,
        pending,
        vm.inlineCaches,
      )
      vm.streamTable(
        mdBuffer,
        mdState,
        vm.blockId,
        closeObject,
        streaming,
        animation,
      )
    }
  }

  /**
   * A model's reasoning, kept in its own block.
   *
   * The tags are stripped and what is inside them is rendered as ordinary
   * markdown, so a reasoning trace with lists and code in it reads the way it
   * was written. Nothing is emitted until the opening tag is complete, which
   * is what stops "<thi" appearing as text for a chunk or two.
   */
  private streamReasoning(
    mdBuffer: string,
    mdState: string[],
    blockId: number,
    closeObject: BlockBoundary,
    streaming: boolean,
    animation: boolean,
  ): void {
    const vm = this
    const timeNow = runtime.timeNow()

    const open = patterns.reasoningOpenRegex.exec(mdBuffer)

    if (!open) {
      return
    }

    let inner = mdBuffer.slice(open[0].length)
    const closing = patterns.reasoningCloseRegex.exec(inner)

    if (closing) {
      inner = inner.slice(0, closing.index)
    }

    const closed =  closeObject?.close

    if (closed) {
      vm.buffering = false
      vm.mdBuffer = closeObject.mdNext
    }

    const body = processInlineSyntax(
      inner,
      'text',
      !
      closed,
      vm.inlineCaches,
    )

    const rendered = vm.processMd(
      vm.mdMath(body, 'text'),
      streaming,
      animation,
    )

    const processedData =
      !
      vm.ui.controls.reasoning
        ? rendered
        : vm.placeReasoning(
          <Reasoning stream={!closed} ui={vm.ui} renderer={vm}>
            {rendered}
          </Reasoning>,
          blockId,
        )

    const block = vm.streamDataMap.get(blockId)

    if (block) {
      block.time = timeNow
      block.element = processedData
    } else {
      const blockItem = { key: blockId, time: timeNow, element: processedData }
      vm.streamData.push(blockItem)
      vm.streamDataMap.set(blockId, blockItem)
    }

    vm.applyState({ md: mdState }, () => {
      if (vm.options.scrollDown) {
        vm.options.scrollDown()
      }
    })
  }

  /**
   * Put a reasoning block where the host asked for it.
   *
   * Without a target it stays where it appeared. With one it is portalled out,
   * so a chat can show the thinking above the message while the answer renders
   * inside it — the parse stays here either way.
   */
  private placeReasoning(element: ReactElement, blockId: number): ReactNode {
    const target = this.options.reasoningTarget
    const node = typeof target === 'function' ? target() : target

    if (!node) {
      return element
    }

    // Wrapped again on the way out: the stylesheet is scoped under
    // .hypermarkdown, and a portal lands the block somewhere else in the tree
    // entirely. Without this it arrives unstyled — no panel, and its words
    // never fade in, because none of those rules can reach it.
    return createPortal(
      <div className={this.rootClassName()}>{element}</div>,
      node,
      String(blockId),
    )
  }

  /** The class the stylesheet is scoped under, plus whatever the host added. */
  private rootClassName(): string {
    return this.options.className
      ? 'hypermarkdown ' + this.options.className
      : 'hypermarkdown'
  }

  private streamText(
    mdBuffer: string,
    mdState: string[],
    blockId: number,
    closeObject: BlockBoundary,
    streaming: boolean,
    animation: boolean,
  ): void {
    let key

    let block
    let blockItem

    let timeNow

    let processedData

    const vm = this

    timeNow = runtime.timeNow()

    if (!closeObject.close) {
      processedData = vm.streamedMarkup(mdBuffer, streaming, animation)

      key = blockId
      block = vm.streamDataMap.get(blockId)

      if (block) {
        // Withholding can empty the buffer entirely; the block has to follow it
        // down, otherwise the last renderable frame stays on screen.
        block.time = timeNow
        block.element = processedData
      } else if (processedData) {
        blockItem = {
          key: key,
          time: timeNow,
          element: processedData,
        }

        vm.streamData.push(blockItem)
        vm.streamDataMap.set(blockId, blockItem)
      }

      if (block || processedData) {
        vm.applyState(
          {
            md: mdState,
          },
          () => {
            if (vm.options.scrollDown) {
              vm.options.scrollDown()
            }
          },
        )
      }
    } else {
      mdBuffer = closeObject.md
      mdBuffer = vm.mdMath(mdBuffer, 'text')

      // A run of rows inside prose is a table the model wrote without its
      // delimiter row. Rendering the transcript again from the log repairs it,
      // so a block that closes here is repaired too and the reader gets one
      // render rather than one while it streams and another afterwards.
      if (patterns.tableRowScanRegex.test(mdBuffer)) {
        mdBuffer = repairTableSyntax(mdBuffer, 'renderer', false)
      }

      vm.buffering = false

      if (!animation) {
        processedData = vm.processMd(mdBuffer, streaming, animation)

        if (processedData) {
          key = blockId
          block = vm.streamDataMap.get(blockId)

          if (block) {
            block.time = timeNow
            block.element = processedData
          } else {
            blockItem = {
              key: key,
              time: timeNow,
              element: processedData,
            }

            vm.streamData.push(blockItem)
            vm.streamDataMap.set(blockId, blockItem)
          }
        }
      } else {
        // The shape it streamed in, so the words still fading stay mounted; the
        // settled pass replaces it once their fades have run.
        processedData = streaming
          ? vm.streamedMarkup(mdBuffer, streaming, animation)
          : vm.processMd(mdBuffer, streaming, animation)

        if (processedData) {
          key = blockId
          block = vm.streamDataMap.get(blockId)

          if (block) {
            block.time = timeNow
            block.element = processedData
          } else {
            blockItem = {
              key: key,
              time: timeNow,
              element: processedData,
            }

            vm.streamData.push(blockItem)
            vm.streamDataMap.set(blockId, blockItem)
          }
        }
      }

      // Only a live block has animation to strip: when the message is not
      // streaming, processMd() already rendered it through the plain shape.
      if (streaming) {
        vm.scheduleSettle(blockId, animation, () =>
          vm.settledMarkupBlock(mdBuffer, streaming),
        )
      }

      vm.mdBuffer = closeObject.mdNext

      vm.applyState({ md: mdState }, () => {
        if (vm.options.scrollDown) {
          vm.options.scrollDown()
        }
      })
    }
  }

  /**
   * Find a block of the given component type inside a processMd() result.
   *
   * processMd() hands back the whole document root, which is a Fragment even
   * when it holds a single block. Callers closing a block need to know whether
   * it parsed back into the same kind of block, and comparing the Fragment's
   * type never matches. Getting that wrong swaps the element type at a
   * position, which remounts the block: fullscreen turns itself off and every
   * animation inside starts over.
   */
  private blockOfType(
    node: ReactNode,
    type: ElementType,
  ): ReactElement<{ children?: ReactNode }> | null {
    if (!React.isValidElement<{ children?: ReactNode }>(node)) {
      return null
    }

    if (node.type === type) {
      return node
    }

    if (node.type !== Fragment) {
      return null
    }

    const children = React.Children.toArray(
      (node.props).children,
    )

    if (children.length !== 1) {
      return null
    }

    const only = children[0]

    if (
      React.isValidElement<{ children?: ReactNode }>(only) &&
      only.type === type
    ) {
      return only
    }

    return null
  }

  private streamCode(
    mdBuffer: string,
    mdState: string[],
    blockId: number,
    closeObject: BlockBoundary,
    streaming: boolean,
    animation: boolean,
  ): void {
    let key
    let block
    let blockItem

    let codeElement
    let preChildren

    let processedData
    let processedDataCode
    let closedCodeBlock

    const vm = this
    const timeNow = runtime.timeNow()

    vm.warmDiagramEngine(mdBuffer)

    if (mdBuffer.trimStart().startsWith('```mermaid')) {
      mdBuffer = mdBuffer.trimStart()
      if (!closeObject.close) {
        processedData = vm.processMd(mdBuffer, streaming, false)

        if (processedData) {
          key = blockId
          block = vm.streamDataMap.get(blockId)

          if (block) {
            block.time = timeNow
            block.element = processedData
          } else {
            blockItem = {
              key: key,
              time: timeNow,
              element: processedData,
            }

            vm.streamData.push(blockItem)
            vm.streamDataMap.set(blockId, blockItem)
          }
          vm.applyState(
            {
              md: mdState,
            },
            () => {
              if (vm.options.scrollDown) {
                vm.options.scrollDown()
              }
            },
          )
        }
      } else {
        mdBuffer = closeObject.md
        mdBuffer = mdBuffer.trimStart()

        vm.buffering = false

        processedData = vm.processMd(mdBuffer, streaming, false)

        if (processedData) {
          key = blockId
          block = vm.streamDataMap.get(blockId)

          if (block) {
            block.time = timeNow
            block.element = processedData
          } else {
            blockItem = {
              key: key,
              time: timeNow,
              element: processedData,
            }

            vm.streamData.push(blockItem)
            vm.streamDataMap.set(blockId, blockItem)
          }
        }

        vm.mdBuffer = closeObject.mdNext

        vm.applyState({ md: mdState }, () => {
          if (vm.options.scrollDown) {
            vm.options.scrollDown()
          }
        })
      }
    } else {
      if (!closeObject.close) {
        vm.processCacheMd(mdBuffer, 'code', animation)

        codeElement = (
          <code className={vm.codeClassName()}>
            {[...vm.codeCache.data]}
          </code>
        )

        processedData = (
          <MarkdownCode
            stream={true}
            streaming={streaming}
            animation={animation}
            children={codeElement}
            lineCount={vm.codeCache.lineCount}
            renderer={vm}
            events={vm.events}
            ui={vm.ui}
            scrollDown={vm.options.scrollDown}
          />
        )

        block = vm.streamDataMap.get(blockId)
        if (block) {
          block.time = timeNow
          block.element = processedData
        } else {
          blockItem = {
            key: blockId,
            time: timeNow,
            element: processedData,
          }
          vm.streamData.push(blockItem)
          vm.streamDataMap.set(blockId, blockItem)
        }

        vm.applyState({ md: mdState }, () => {
          if (vm.options.scrollDown) {
            vm.options.scrollDown()
          }
        })
      } else {
        vm.buffering = false
        vm.mdBuffer = closeObject.mdNext

        processedDataCode = vm.processMd(mdBuffer, false, false)
        closedCodeBlock = vm.blockOfType(processedDataCode, vm.components.pre)

        if (processedDataCode && !closedCodeBlock) {
          // The fence turned out to be something else once it closed, so there
          // is no code block to keep: render whatever it actually became.
          processedData = processedDataCode
        } else {
          vm.processCacheMd(mdBuffer, 'code', animation)

          codeElement = (
            <code className={vm.codeClassName()}>
              {[...vm.codeCache.data]}
            </code>
          )

          if (closedCodeBlock) {
            preChildren = closedCodeBlock.props.children
          }

          processedData = (
            <MarkdownCode
              stream={false}
              streaming={streaming}
              animation={animation}
              children={codeElement}
              preChildren={preChildren}
              lineCount={vm.codeCache.lineCount}
              renderer={vm}
              events={vm.events}
              ui={vm.ui}
              scrollDown={vm.options.scrollDown}
            />
          )
        }

        block = vm.streamDataMap.get(blockId)
        if (block) {
          block.time = timeNow
          block.element = processedData
        } else {
          blockItem = {
            key: blockId,
            time: timeNow,
            element: processedData,
          }
          vm.streamData.push(blockItem)
          vm.streamDataMap.set(blockId, blockItem)
        }

        vm.applyState({ md: mdState }, () => {
          if (vm.options.scrollDown) {
            vm.options.scrollDown()
          }
        })
      }
    }
  }

  // Both the streaming frames and the closed one are built here, so React
  // sees the same shape throughout and never remounts the table. The settled
  // pass brings a cache of its own: the same rows, built without the word
  // spans the streaming shape wraps them in.
  private tableElement(
    stream: boolean,
    cache: TableCache = this.tableCache,
  ): ReactElement {
    let hasRows

    const vm = this

    // Only whether any row exists matters; filtering copies the whole array.
    hasRows = cache.data.some(row => row)

    return (
      <MarkdownTable
        stream={stream}
        renderer={vm}
        events={vm.events}
        ui={vm.ui}
        scrollDown={vm.options.scrollDown}
      >
        <thead>{cache.head}</thead>
        {hasRows ? <tbody>{[...cache.data]}</tbody> : null}
      </MarkdownTable>
    )
  }

  /**
   * Book a settled pass for a closed block.
   *
   * Nothing is deferred when the animation is off: the shape it closed in is
   * already the settled one, so the pass would re-render identical markup.
   */
  private scheduleSettle(
    blockId: number,
    animation: boolean,
    rebuild: () => ReactNode,
  ): void {
    const vm = this

    if (!animation) {
      return
    }

    vm.settleTimers.set(
      blockId,
      setTimeout(() => {
        vm.settleTimers.delete(blockId)
        vm.settleBlock(blockId, rebuild)
      }, 1000),
    )
  }

  /**
   * Replace a closed block's element once its fades have run, so the finished
   * block is a plain render. Waiting is what makes it invisible: content caught
   * mid-fade would jump from its partial opacity to full the moment the
   * animated spans and markers go.
   */
  private settleBlock(blockId: number, rebuild: () => ReactNode): void {
    const vm = this
    const block = vm.streamDataMap.get(blockId)
    const element = rebuild()

    if (!block || !element) {
      return
    }

    block.time = runtime.timeNow()
    block.element = element
    vm.applyState({ md: vm.mdState })
  }

  /** A closed table's rows again, built without the streaming word spans. */
  private settledTableBlock(mdBuffer: string): ReactElement {
    const vm = this
    const cache = new TableCache()

    cache.append(mdBuffer, vm.processorFor('cached-table'), vm.cellMap)

    return vm.tableElement(false, cache)
  }

  /**
   * The same markup again, through the same pipeline minus the animation
   * stage: prose, lists and maths lose their word spans, links their
   * `data-animate-key`, and items their fading marker.
   */
  private settledMarkupBlock(
    mdBuffer: string,
    streaming: boolean,
  ): ReactNode {
    return this.processMd(mdBuffer, streaming, false)
  }

  /**
   * A text block as it streams. A list is built from its first item on out of
   * the item cache: settled items are not parsed again, and React keeps every
   * item mounted as the list grows and closes, so no word fades in twice.
   */
  private streamedMarkup(
    mdBuffer: string,
    streaming: boolean,
    animation: boolean,
  ): ReactNode {
    const vm = this

    if (listCacheable(mdBuffer)) {
      vm.processCacheMd(mdBuffer, 'list', animation)
      const list = vm.listElement()

      if (list) {
        return list
      }
    } else {
      vm.listCache.invalidate()
    }

    return vm.processMd(mdBuffer, streaming, animation)
  }

  // The list wrapper. Its attributes follow from the items themselves: the
  // start number from the first marker, the task-list class from whether any
  // item rendered a checkbox.
  private listElement(): ReactElement | null {
    let items
    let start
    let marker
    let ordered
    let className

    const vm = this

    // A copy: the cache goes on writing in its own array, and an element handed
    // the same array again may take its children for unchanged.
    const data = [...vm.listCache.data]
    items = data.filter(item => item)

    if (items.length === 0) {
      return null
    }

    marker = (vm.listCache.itemText[0] || '').match(patterns.listMarkerRegex)
    ordered = marker ? /\d/.test(marker[1] ?? '') : false

    className = items.some((item) => {
      let itemClass

      if (!React.isValidElement<{ className?: string | string[] }>(item)) {
        return false
      }

      itemClass = item.props.className
      return (
        (Array.isArray(itemClass) &&
          itemClass.indexOf('task-list-item') !== -1) ||
        (typeof itemClass === 'string' && itemClass.includes('task-list-item'))
      )
    })
      ? 'contains-task-list'
      : undefined

    if (!ordered) {
      return <ul className={className}>{data}</ul>
    }

    start = parseInt(marker?.[1] ?? '1', 10)
    const room = listRoom(start, items.length)

    return (
      <ol className={className} start={start === 1 ? undefined : start} style={room === undefined ? undefined : { '--max-digits': room } as React.CSSProperties}>
        {data}
      </ol>
    )
  }

  private streamTable(
    mdBuffer: string,
    mdState: string[],
    blockId: number,
    closeObject: BlockBoundary,
    streaming: boolean,
    animation: boolean,
  ): void {
    let key

    let block
    let blockItem

    let timeNow

    let processedData

    const vm = this

    timeNow = runtime.timeNow()

    if (!closeObject.close) {
      vm.processCacheMd(mdBuffer, 'table', animation)

      // Fall back to a whole-buffer parse until the header row is cacheable —
      // a headless table has none until mdTable has synthesised one.
      if (vm.tableCache.head) {
        processedData = vm.tableElement(true)
      } else {
        processedData = vm.processMd(mdBuffer, streaming, animation)
      }

      if (processedData) {
        key = blockId
        block = vm.streamDataMap.get(blockId)

        if (block) {
          block.time = timeNow
          block.element = processedData
        } else {
          blockItem = {
            key: key,
            time: timeNow,
            element: processedData,
          }

          vm.streamData.push(blockItem)
          vm.streamDataMap.set(blockId, blockItem)
        }
        vm.applyState(
          {
            md: mdState,
          },
          () => {
            if (vm.options.scrollDown) {
              vm.options.scrollDown()
            }
          },
        )
      }
    } else {
      vm.buffering = false

      // Close from the same cache the streaming frames were built from. Handing
      // React a differently shaped tree here — rehype-react's wrapper instead
      // of MarkdownTable — remounts the whole table, and with animation on
      // every cell restarts its fade.
      vm.processCacheMd(mdBuffer, 'table', animation)

      if (vm.tableCache.head) {
        processedData = vm.tableElement(false)
      } else {
        processedData = vm.processMd(mdBuffer, streaming, animation)
      }

      if (processedData) {
        key = blockId
        block = vm.streamDataMap.get(blockId)

        if (block) {
          block.time = timeNow
          block.element = processedData
        } else {
          blockItem = {
            key: key,
            time: timeNow,
            element: processedData,
          }

          vm.streamData.push(blockItem)
          vm.streamDataMap.set(blockId, blockItem)
        }
      }

      if (vm.tableCache.head) {
        vm.scheduleSettle(blockId, animation, () =>
          vm.settledTableBlock(mdBuffer),
        )
      }

      vm.mdBuffer = closeObject.mdNext

      vm.applyState({ md: mdState }, () => {
        if (vm.options.scrollDown) {
          vm.options.scrollDown()
        }
      })
    }
  }

  // A list block whose items can be cached one at a time. It has to be a
  // single plain list: it starts with an item, every top-level item shares a
  // marker family, and nothing sits at the base indent that is not an item.
  // Anything else — a marker change, which CommonMark reads as a second list,
  // or a lazy continuation — falls back to parsing the block whole.
  private processMd(
    md: string,
    streaming: boolean,
    animation: boolean,
    data: RendererFileData = {},
  ): ReactNode {
    let file
    let processor

    let mdExtraString: string

    const vm = this

    if (!md || md === '') {
      return null
    } else if (definitionsOnly(md)) {
      return null
    } else {
      if (!streaming) {
        file = {
          value: md,
          data: data,
        }
        processor = vm.processorFor('regular')
      } else {
        file = {
          value: md,
          data: data,
        }

        if (vm.mdExtra.size > 0) {
          mdExtraString = ''

          // Only the placeholders this block actually refers to change what it
          // renders. Appending the rest re-parses every known footnote on every
          // chunk, and remark then drops them as unused.
          vm.mdExtra.forEach((value, key) => {
            if (md.indexOf(key) !== -1) {
              mdExtraString += `\n\n${value}\n\n`
            }
          })

          if (mdExtraString !== '') {
            file.value += mdExtraString
          }
        }

        if (!animation) {
          processor = vm.processorFor('regular-stream')
        } else {
          processor = vm.processorFor('regular-animation')
        }
      }

      return processor.processSync(file).result as CompiledElement
    }
  }

  /** Return one lazily-created processor, reused after unified freezes it. */
  private processorFor(
    type: ProcessorType,
  ): ReturnType<typeof createProcessor> {
    const cached = this.processors.get(type)

    if (cached) {
      return cached
    }

    const processor = createProcessor(
      type,
      this.components,
      this.plugins,
      this.safety,
    )

    this.processors.set(type, processor)
    return processor
  }

  /**
   * Start fetching the diagram engine as soon as a diagram fence opens.
   *
   * The engine is megabytes and the diagram cannot render until its fence
   * closes, which is whole seconds away at streaming speed. Asking for it now
   * uses that time for the download instead of stalling on it afterwards — and
   * a document with no diagrams still never asks.
   */
  private warmDiagramEngine(mdBuffer: string): void {
    const diagram = this.plugins.diagram

    if (!diagram || diagram.loaded()) {
      return
    }

    if (!mdBuffer.trimStart().startsWith('```' + diagram.language)) {
      return
    }

    // Nothing waits on this: it is a head start, not a dependency. A failure
    // here is not this block's problem — the render path asks again and
    // reports properly if it is still broken then.
    void diagram.load().catch(() => {})
  }

  /**
   * The class list for a streaming block's `<code>`, matching what the rehype
   * stage puts on a settled one so the block does not restyle when it closes.
   */
  private codeClassName(): string {
    const vm = this
    const names: string[] = []

    if (vm.codeCache.highlighted) {
      names.push('hljs')
    }

    if (vm.codeCache.language) {
      names.push(`language-${vm.codeCache.language}`)
    }

    return names.join(' ')
  }

  /**
   * The per-line highlighter for streamed code, when one can be used.
   *
   * A finished fence is highlighted either way, by the rehype stage. This is
   * about the block still being written, which would otherwise stay plain
   * until its last line arrives.
   *
   * The word-fade animation wraps every word in its own span and highlighting
   * wraps every token: both want to own the same text, so streamed
   * highlighting runs only when the animation is off.
   */
  private lineHighlighter(animation: boolean): LineHighlighter | undefined {
    const vm = this

    if (animation) {
      return undefined
    }

    return vm.plugins.code?.highlightLine
  }

  /** Feed a still-arriving block to the cache that knows how to render it. */
  private processCacheMd(
    md: string,
    type: CacheType,
    animation: boolean,
  ): void {
    const vm = this

    if (type === 'code') {
      vm.codeCache.append(md, animation, vm.lineHighlighter(animation))
      return
    }

    const processorCache =
      !
      animation
        ? vm.processorFor('cached-table')
        : vm.processorFor('cached-table-animation')

    if (type === 'table') {
      vm.tableCache.append(md, processorCache, vm.cellMap)
      return
    }

    if (type === 'list') {
      vm.listCache.append(md, processorCache, vm.cellMap)
    }
  }

  private setMdState(mdToken: string): string[] {
    const vm = this

    if (!vm.mdState) {
      vm.mdState = []
    }

    if (!mdToken && mdToken === '') {
      return vm.mdState
    } else {
      vm.mdState.push(mdToken)
      return vm.mdState
    }
  }

  private mdMath(mdBuffer: string, blockType: string): string {
    return convertMath(mdBuffer, blockType) ?? ''
  }

  private generateCachedData(): ReactNode {
    const vm = this
    if (!vm.cachedData) {
      return null
    } else {
      return vm.cachedData.map(item => (
        <Fragment key={item.key}>{item.element}</Fragment>
      ))
    }
  }

  private generateStreamData(): ReactNode {
    const vm = this
    if (!vm.streamData) {
      return null
    } else {
      return vm.streamData.map(item => (
        <Fragment key={item.key}>{item.element}</Fragment>
      ))
    }
  }

  private generateFootnoteData(): ReactNode {
    let i
    let iCount

    let processor

    let footnotes: CompiledElement | undefined

    const vm = this
    const state = vm.state

    if (vm.footnoteBuffer === '') {
      return null
    } else {
      if (vm.footnoteBuffer === vm.footnoteBufferProcessed) {
        return vm.cachedFootnotes
      } else {
        if (state.animation !== true) {
          processor = vm.processorFor('footnote')
        } else {
          processor = vm.processorFor('footnote-animation')
        }

        footnotes = processor.processSync(vm.footnoteBuffer)
          .result as CompiledElement

        if (footnotes && footnotes.props.children) {
          for (
            i = 0, iCount = footnotes.props.children.length;
            i < iCount;
            i++
          ) {
            const child = footnotes.props.children[i]

            // A compiled child may be a bare string or number, so narrow
            // before reading `type` rather than casting the whole array.
            if (React.isValidElement(child) && isTag(child.type, 'section')) {
              vm.cachedFootnotes = child
            }
          }
        }

        vm.footnoteBufferProcessed = vm.footnoteBuffer
        return vm.cachedFootnotes
      }
    }
  }

  render(): ReactElement {
    const vm = this
    const cachedData = vm.generateCachedData()
    const streamData = vm.generateStreamData()
    const footnoteData = vm.generateFootnoteData()

    // The wrapper carries the class the shipped stylesheet is scoped under, so
    // importing that stylesheet is all a consumer has to do. Hosts with their
    // own styles can ignore it; the class costs them nothing.
    const className = vm.rootClassName()

    return (
      <RootClassContext.Provider value={className}>
        <div className={className}>
          {cachedData}
          {streamData}
          {footnoteData}
        </div>
      </RootClassContext.Provider>
    )
  }
}

export default Renderer
