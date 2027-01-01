/** Moves and fades mounted views on the compositor: JavaScript starts a movement and takes no part in it. */

import { requireNativeView, requireOptionalNativeModule } from 'expo'
import { createElement, type ComponentRef, type ComponentType, type ReactNode, type Ref } from 'react'
import { Platform, View, type ViewProps } from 'react-native'

/** A CSS timing function: a cubic Bézier curve, evenly spaced points of `linear()`, or equal steps; none is linear. */
export interface Curve {
  readonly bezier?: readonly number[]
  readonly points?: readonly number[]
  readonly steps?: number
}

export interface Timing {
  readonly ms: number
  readonly delayMs: number
  readonly curve?: Curve
}

/** Where a transform puts a box: shares of its own size plus points, factors and degrees. */
export interface Place {
  readonly xPart: number
  readonly x: number
  readonly yPart: number
  readonly y: number
  readonly scaleX: number
  readonly scaleY: number
  readonly rotate: number
}

/** One keyframe. A frame without a place or an opacity leaves that one to the frames around it. */
export interface Frame {
  readonly at: number
  readonly place?: Place
  readonly opacity?: number
}

/** One CSS animation of transform and opacity. */
export interface Play {
  readonly frames: readonly Frame[]
  readonly timing: Timing
  /** Number of runs; negative for an endless animation. */
  readonly count: number
  readonly alternate: boolean
  readonly reverse: boolean
  /** Whether the first frame shows during the delay and the last one after the end. */
  readonly before: boolean
  readonly after: boolean
}

/** The values a view belongs at, how it gets there, and the animations over them. */
export interface Move {
  readonly place: Place
  readonly opacity: number
  /** Standard deviation of a Gaussian blur over the view's content, in points. */
  readonly blur: number
  /** Fixed point of scale and rotation: share and points across, share and points down; the centre when absent. */
  readonly origin?: readonly number[]
  /** How each value gets to its new place; absent to set it at once. */
  readonly placing?: Timing
  readonly fading?: Timing
  readonly softening?: Timing
  /** How each gets back to where it was: a tap or a finger can take the change back before the page does. */
  readonly back?: { readonly placing?: Timing; readonly fading?: Timing; readonly softening?: Timing }
  /** Whether `plays` replace the animations under way, which otherwise go on. */
  readonly replay?: boolean
  readonly plays?: readonly Play[]
  /** Whether a fade may flatten the box into one picture, which cuts off what it draws outside itself. */
  readonly flat?: boolean
  /** Whether its changes are its own, and stay when a sidebar that moved at the same time is taken back. */
  readonly alone?: boolean
}

/** One stop of a mask's gradient. */
export interface MaskStop {
  readonly alpha: number
  /** Place along the gradient: a share of its length plus points. */
  readonly part: number
  readonly points: number
}

/** A linear gradient whose alpha shows or hides a view's picture. */
export interface Mask {
  /** Direction in degrees, 0 to the top and 90 to the right. */
  readonly angle: number
  readonly stops: readonly MaskStop[]
  /** Width of the mask's picture as a share of the view's. */
  readonly size?: number
  /** `mask-position` as a share, at rest and where an endless sweep takes it. */
  readonly from?: number
  readonly to?: number
  readonly sweepMs?: number
  /** Share of the sweep's time after which it waits at its end. */
  readonly until?: number
  readonly curve?: Curve
}

/**
 * What a finger did to a sidebar. `gone`: pulled it shut, which the native side has done or finishes. The others come
 * where the native side does not know the sidebar's way back: a pull starts, and it closes or stays open.
 */
export type SlidePhase = 'gone' | 'start' | 'close' | 'open'

interface Native {
  readonly canBlur: boolean
  readonly canSoften?: boolean
  readonly canHaze?: boolean
  readonly canFold?: boolean
  readonly canSlide?: boolean
  readonly canInk?: boolean
  readonly canRide?: boolean
  readonly canFollowCaret?: boolean
  readonly canSee?: boolean
  /** Carry out what one task of JavaScript ordered: a JSON list of `[tag, 'move' | 'mask' | 'stick' | 'slide' | 'fold' | 'ink' | 'keep' | 'caret' | 'seen', value]`. */
  carry?(orders: string): void
  scroll?(tag: number, y: number | null, by: number, content: number): void
  scrollAcross?(tag: number, x: number, content: number): void
  glide?(tag: number, y: number, floor: boolean, ms: number, holes: readonly number[]): void
  glidePast?(tag: number, holes: readonly number[]): void
  rest?(hide: readonly number[], show: readonly number[]): void
  sheet?(tag: number, pulls: boolean): void
  codeField?(tag: number, columns: number): void
  flip?(left: boolean): void
  lowerColour?(tag: number): Promise<number[] | null>
  square?(address: string, side: number): Promise<string>
  putAway?(): boolean
  dropKeys?(): void
  levelSignIn?(host: string): Promise<void>
  addListener?(event: 'onSheetClosed', listener: (event: { readonly tag: number }) => void): { remove(): void }
  addListener?(event: 'onSeen', listener: (event: { readonly tag: number }) => void): { remove(): void }
  addListener?(event: 'onFolded', listener: (event: { readonly tag: number }) => void): { remove(): void }
  addListener?(event: 'onSlide', listener: (event: { readonly tag: number; readonly phase: SlidePhase }) => void): { remove(): void }
}
const native = requireOptionalNativeModule<Native>('AevenMotion')

/** Whether this binary holds the module. */
export const canMove = native?.carry !== undefined
/** Whether a view's content can be blurred in place (Android 12 and newer). */
export const canBlur = native?.canBlur === true
/**
 * Whether a view can show a blurred picture of its content (iOS). The picture is taken when the blur's strength is
 * given: what the view draws later shows once the blur has gone, and a blurred view takes no touches.
 */
export const canSoften = native?.canSoften === true

/** Whether {@link HazeView} is there. */
export const canHaze = native?.canHaze === true

/**
 * Take a view from where it is now to where it belongs, replacing a movement under way. A view that has yet to mount
 * gets it before its first frame is drawn.
 * @param tag - the view's native tag.
 * @param move - the values it belongs at, and how it gets there.
 */
export function moveView(tag: number, move: Move): void { order([tag, 'move', move]) }

/**
 * Show a view through a gradient.
 * @param tag - the view's native tag.
 * @param mask - the gradient, or null to show the view whole.
 */
export function maskView(tag: number, mask: Mask | null): void { order([tag, 'mask', mask]) }

/**
 * Hold a view at an edge of its scroller for as long as its parent view lasts, as `position: sticky` does.
 * @param tag - the view's native tag.
 * @param edge - the distance in points from the scroller's top or bottom, or null to let go.
 */
export function stickView(tag: number, edge: { readonly top?: number; readonly bottom?: number } | null): void { order([tag, 'stick', edge]) }

/** Whether {@link rideView} holds a view on the keyboard, so that the page need not follow the keyboard frame by frame. */
export const canRide = native?.canRide === true

/**
 * Hold the foot of a view on the keyboard's upper edge while the keyboard moves, on the compositor; the page takes its
 * new height once the keyboard is at rest. The view has to end at the window's foot.
 * @param tag - the view's native tag.
 * @param rides - false to let it go.
 */
export function rideView(tag: number, rides: boolean): void { if (canRide) order([tag, 'ride', rides ? {} : null]) }

/**
 * Hold the topmost visible row of a list where the reader has it, in the frame that draws any change of height above it.
 * A scroller at its end stays there instead.
 * @param tag - the native tag of the view whose children are the rows.
 */
export function keepRows(tag: number): void { order([tag, 'keep']) }

/**
 * Keep the caret of a field that grows inside a scroller in sight, in the frame that draws its longer text. Text that
 * arrives while the field is not focused counts as added at its end.
 * @param tag - the field's native tag.
 * @param edge - how far from the scroller's edges the caret's line stays, in points; null lets the field go.
 */
export function followCaret(tag: number, edge: number | null): void { if (native?.canFollowCaret === true) order([tag, 'caret', edge === null ? null : { edge }]) }

const orders: unknown[] = []
/** Orders leave together as this task ends, just before React Native sends the tree they belong to. */
function order(entry: unknown): void {
  if (orders.push(entry) === 1) queueMicrotask(() => { native?.carry?.(JSON.stringify(orders.splice(0))) })
}

/** Whether a scroll can wait for the layout it was computed for. */
export const canSettle = native?.scroll !== undefined

/**
 * Scroll a view once the UI thread has mounted the layout the offset was computed for, before that frame is drawn.
 * @param tag - the scroll view's native tag.
 * @param y - the offset in points, or null to move by `by` from wherever the reader is by then.
 * @param by - the movement in points when `y` is null.
 * @param content - the content's height in points in that layout.
 */
export function scrollView(tag: number, y: number | null, by: number, content: number): void { native?.scroll?.(tag, y, by, content) }

/** Whether {@link scrollAcross} works here. */
export const canSettleAcross = native?.scrollAcross !== undefined

/**
 * Scroll a view sideways, as {@link scrollView} does down.
 * @param tag - the scroll view's native tag.
 * @param x - the offset in points.
 * @param content - the content's width in points in the layout the offset was computed for.
 */
export function scrollAcross(tag: number, x: number, content: number): void { native?.scrollAcross?.(tag, x, content) }

/**
 * Android walks every view of a scroller before each frame, also those off the screen. Rows far from the reader are left
 * out of that walk; they keep their place and content.
 * @param hide - the views that come to rest.
 * @param show - the views that are near the reader again.
 */
export function restViews(hide: readonly number[], show: readonly number[]): void { native?.rest?.(hide, show) }

/** Whether {@link glideView} works here. */
export const canGlide = native?.glide !== undefined

/**
 * Travel to an offset as browsers do for `behavior: 'smooth'`: 25 ms times the square root of the distance, 1.5 s at most.
 * @param tag - the scroll view's native tag.
 * @param y - the offset in points.
 * @param floor - whether that is the content's end, which the scroller then follows and stays at.
 * @param by - the distance in points.
 * @param holes - the stretches of the way without rows yet, as the top and bottom of each in the content, in points.
 *   Those still there when the travel arrives are passed over, so that no screen of it is empty.
 * @param longer - how many milliseconds more it may take for such rows to come in; 2.6 s in all at most.
 */
export function glideView(tag: number, y: number, floor: boolean, by: number, holes: readonly number[] = [], longer = 0): void { native?.glide?.(tag, y, floor, Math.min(Math.min(Math.sqrt(Math.abs(by)) * 25, 1500) + longer, 2600), holes) }
/**
 * Tell the travel under way which stretches are without rows now.
 * @param tag - the scroll view's native tag.
 * @param holes - as for {@link glideView}.
 */
export function glidePast(tag: number, holes: readonly number[]): void { native?.glidePast?.(tag, holes) }

/**
 * Have a text field lay its line out as text that is only read: tab stops of its own font where the platform draws
 * a tab at a width of its own, and on the iPhone the letters in the middle of the line height.
 * @param tag - the field's native tag.
 * @param columns - how many blanks apart the tab stops are; 0 gives the platform's layout back.
 */
export function codeField(tag: number, columns: number): void { native?.codeField?.(tag, columns) }

/**
 * Let a finger pull a sheet down to close it. The sheet follows the finger and leaves by itself on the UI thread.
 * @param tag - the sheet's native tag.
 * @param onClose - told the moment a finger lets go of a sheet that will leave.
 * @returns stops it.
 */
export function pullSheet(tag: number, onClose: () => void): () => void {
  if (native?.sheet === undefined) return () => {}
  const events = native.addListener?.('onSheetClosed', (event) => { if (event.tag === tag) onClose() })
  native.sheet(tag, true)
  return () => { events?.remove(); native.sheet?.(tag, false) }
}

/**
 * Let a finger pull a sidebar to its side to close it. The closing is ordered as the pull starts, and runs at the
 * finger's pace until that lets go.
 * @param tag - the native tag of the view that moves.
 * @param side - the side it leaves to, or null to stop.
 */
export function slideView(tag: number, side: string | null): void { if (native?.canSlide === true) order([tag, 'slide', side === null ? null : { side }]) }

/** Whether the native side fades words inside a paragraph: React Native's text effect `aevenInk` with `id`, `ms` and `delay`. */
export const canInk = native?.canInk === true

/**
 * Fade a word of a paragraph in, from now. The word is a run with the text effect `aevenInk` and the same number.
 * @param tag - the paragraph's native tag.
 * @param fade - the word's number, how long its fade takes and how long it stays unseen before, in milliseconds.
 */
export function inkView(tag: number, fade: { readonly id: number; readonly ms: number; readonly delay: number }): void { order([tag, 'ink', fade]) }

/** A box that folds open or shut, and how its height gets there. */
export interface Fold {
  readonly open: boolean
  readonly timing: Timing
}

/** Whether {@link foldView} works here. */
export const canFold = native?.canFold === true

/**
 * Fold a box in a scrolling list open or shut without laying the list out again: the box keeps its full height, and is
 * clipped while what is below it moves. One that is shut is to be taken out.
 * @param tag - the box's native tag.
 * @param fold - which way, and how.
 */
export function foldView(tag: number, fold: Fold): void { order([tag, 'fold', fold]) }

/**
 * Hear when a box has come to the end of its folding, which can begin well after it was asked for.
 * @param tag - the box's native tag.
 * @param listener - told once it stands still.
 * @returns stops it.
 */
export function onFolded(tag: number, listener: () => void): () => void {
  const events = native?.addListener?.('onFolded', (event) => { if (event.tag === tag) listener() })
  return () => { events?.remove() }
}

/**
 * Hear when a view is on the screen, which is later than its layout: React Native puts views in place on the UI thread.
 * Two frames are waited for where the module cannot tell.
 * @param tag - the view's native tag, if it has one.
 * @param listener - told once.
 * @returns stops it.
 */
export function onSeen(tag: number | undefined, listener: () => void): () => void {
  if (native?.canSee !== true || tag === undefined) {
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(listener) })
    return () => { cancelAnimationFrame(frame) }
  }
  const events = native.addListener?.('onSeen', (event) => { if (event.tag === tag) { events?.remove(); listener() } })
  order([tag, 'seen'])
  return () => { events?.remove() }
}

/**
 * Open or close a sidebar the way it last closed or opened, now, ahead of the page's own change. Without a last time, or
 * where the module does not do so, the page's change alone moves it.
 * @param left - whether it is the left one.
 */
export function flipSidebar(left: boolean): void { native?.flip?.(left) }

/**
 * The average colour of the lower half of the picture a view shows.
 * @param tag - the image's view.
 * @param found - called with a CSS colour; never called when the view shows no picture.
 */
export function lowerColour(tag: number, found: (colour: string) => void): void {
  void native?.lowerColour?.(tag).then((colour) => { if (colour !== null) found(`rgb(${colour.join(', ')})`) })
}

/**
 * Cut the middle square out of a picture and set it on white, the way up it was taken.
 * @param address - the picture's file.
 * @param side - the width and height of the result, in pixels.
 * @returns the address of a PNG without transparency, a file of its own in the system's folder for temporary ones. Rejects when the file is no picture.
 */
export async function squarePicture(address: string, side: number): Promise<string> {
  if (native?.square === undefined) throw new Error('This build cannot draw pictures.')
  return await native.square(address, side)
}

/**
 * Give the app and the web pages in it the same sign-in, the one renewed last, and keep it so from the first call on.
 * iOS holds their cookies apart; elsewhere they share one store and this does nothing.
 * @param host - the host the sign-in belongs to.
 */
export async function levelSignIn(host: string): Promise<void> { await native?.levelSignIn?.(host) }

/** Put the keyboard away, whichever view has the keys. */
export function dropKeys(): void { native?.dropKeys?.() }

/**
 * Put the app in the background, where it goes on as it is.
 * @returns false where the system has to do that.
 */
export function putAway(): boolean { return native?.putAway?.() === true }

/**
 * Hear of the pulls {@link slideView} allows.
 * @param listener - told of each phase.
 */
export function onSlide(listener: (phase: SlidePhase, tag: number) => void): void { native?.addListener?.('onSlide', ({ phase, tag }) => { listener(phase, tag) }) }

/** A layer of the app a {@link BackdropView} can show; an ordinary view where the system blurs by itself. */
export const BackdropSource: ComponentType<ViewProps & { readonly ref?: Ref<ComponentRef<typeof View>> }> = Platform.OS === 'android' && native !== null ? sourceView() : View

type Host = ComponentRef<typeof View>
/** The native source view. Its ref is the view itself, as a `View`'s is, where a module's view gives a component around it. */
function sourceView(): ComponentType<ViewProps & { readonly ref?: Ref<Host> }> {
  const Source = requireNativeView<ViewProps & { readonly ref?: Ref<{ readonly nativeRef?: { readonly current: Host | null } }> }>('AevenMotion', 'BackdropSource')
  return function BackdropSource({ ref, ...props }: ViewProps & { readonly ref?: Ref<Host> }): ReactNode {
    return createElement(Source, {
      ...props,
      ref: (around) => {
        const view = around?.nativeRef?.current ?? null
        if (typeof ref === 'function') ref(view)
        else if (ref !== undefined && ref !== null) ref.current = view
      },
    })
  }
}

/** Blurs the part of a {@link BackdropSource} behind it, on Android. It must not lie in that source. */
export const BackdropView: ComponentType<ViewProps & {
  /** The source's view tag. */
  readonly target: number
  /** Standard deviation of the blur in points. */
  readonly sigma: number
  /** What the page shows where the source draws nothing, as a processed colour. */
  readonly ground: number
  readonly radius?: number
  /** The corner as a share of the shorter side, for a radius in percent. */
  readonly share?: number
}> | undefined = Platform.OS === 'android' && native !== null ? requireNativeView('AevenMotion', 'Backdrop') : undefined

/** Blurs what lies behind it with the system's blur on iOS, on its way to a new strength without JavaScript. */
export const HazeView: ComponentType<ViewProps & {
  /** `{ strength, dark, timing? }` as JSON; the strength is a share of the system's own blur. */
  readonly state: string
}> | undefined = canHaze ? requireNativeView('AevenMotion', 'Haze') : undefined
