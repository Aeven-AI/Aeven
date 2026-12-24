/** `<canvas>` for drawings of filled rectangles and stroked lines, kept as one vector path per ink. */

import { useReducer, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import * as Svg from 'react-native-svg'
import { captureRef } from 'react-native-view-shot'
import { fileAt, type NativeBlob } from './blob'
import type { Computed } from './computed'
import type { DomElement } from './document'

interface Shape { readonly path: string; readonly fill?: string; readonly stroke?: string; readonly width?: number }

/** The part of the 2D context the client draws with. */
class DrawingContext {
  fillStyle = '#000'
  strokeStyle = '#000'
  lineWidth = 1
  lineCap = 'butt'
  lineJoin = 'miter'
  globalAlpha = 1
  shapes: Shape[] = []
  private path = ''
  private scale = 1
  private queued = false
  constructor(readonly canvas: DomElement, private readonly draw: () => void) {}

  setTransform(a: number): void { this.scale = a }
  scaleBy(): void {}
  save(): void {}
  restore(): void {}
  clearRect(): void { this.shapes = []; this.changed() }
  fillRect(x: number, y: number, width: number, height: number): void {
    if (this.fillStyle === 'transparent') return
    const s = this.scale
    const path = `M${String(x * s)} ${String(y * s)}h${String(width * s)}v${String(height * s)}h${String(-width * s)}z`
    const last = this.shapes.at(-1)
    if (last?.fill === this.fillStyle) this.shapes[this.shapes.length - 1] = { path: last.path + path, fill: last.fill }
    else this.shapes.push({ path, fill: this.fillStyle })
    this.changed()
  }
  beginPath(): void { this.path = '' }
  closePath(): void { this.path += 'z' }
  moveTo(x: number, y: number): void { this.path += `M${String(x * this.scale)} ${String(y * this.scale)}` }
  lineTo(x: number, y: number): void { this.path += `L${String(x * this.scale)} ${String(y * this.scale)}` }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void { this.path += `Q${String(cx * this.scale)} ${String(cy * this.scale)} ${String(x * this.scale)} ${String(y * this.scale)}` }
  stroke(): void { this.shapes.push({ path: this.path, stroke: this.strokeStyle, width: this.lineWidth * this.scale }); this.changed() }
  fill(): void { this.shapes.push({ path: this.path, fill: this.fillStyle }); this.changed() }
  private changed(): void {
    if (this.queued) return
    this.queued = true
    requestAnimationFrame(() => { this.queued = false; this.draw() })
  }
}

export function Canvas({ element, style, box, shared }: { element: DomElement; style: Computed; box: object; shared: object }): ReactNode {
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  const [context] = useState(() => {
    const created = new DrawingContext(element, redraw)
    element['width'] = 300
    element['height'] = 150
    element['getContext'] = (kind: string) => kind === '2d' ? created : null
    element['toBlob'] = (done: (blob: NativeBlob | null) => void, type = 'image/png', quality = 0.92) => {
      const format = type === 'image/jpeg' ? 'jpg' : 'png'
      void captureRef(element.native as never, { format, quality, result: 'tmpfile' }).then((uri) => { done(fileAt(uri.startsWith('/') ? `file://${uri}` : uri, `drawing.${format}`, type)) }, () => { done(null) })
    }
    return created
  })
  return (
    <View {...shared} collapsable={false} style={[{ width: 300, height: 150 }, box]}>
      <Svg.Svg width="100%" height="100%" viewBox={`0 0 ${String(element['width'])} ${String(element['height'])}`} color={style.css['color'] as never}>
        {context.shapes.map((shape, index) => <Svg.Path key={index} d={shape.path} fill={shape.fill ?? 'none'} {...shape.stroke === undefined ? {} : { stroke: shape.stroke, strokeWidth: shape.width ?? 1, strokeLinecap: 'round', strokeLinejoin: 'round' }} />)}
      </Svg.Svg>
    </View>
  )
}
