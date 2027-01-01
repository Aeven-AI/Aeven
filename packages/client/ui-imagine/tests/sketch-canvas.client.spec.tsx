// @vitest-environment jsdom
/** The Sketch sheet: a move redraws the stroke in progress alone, and a finished stroke joins the drawing. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@aeven/client-test-runtime'
import { en as commonEn } from '@aeven/client-locale/src/locales/en.ts'
import { en } from '../src/client/locales.ts'
import { SketchCanvas } from '../src/client/SketchCanvas.tsx'

const t = makeTranslate(en, commonEn)

/** What each canvas shows: one entry per painted stroke, emptied by a clear. */
const shown = new Map<HTMLCanvasElement, number[]>()
let strokesPainted = 0

beforeEach(() => {
  shown.clear()
  strokesPainted = 0
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  Element.prototype.setPointerCapture = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let points = 0
    return {
      clearRect: () => { shown.set(this, []) },
      beginPath: () => { points = 0 },
      moveTo: () => { points += 1 },
      lineTo: () => { points += 1 },
      stroke: () => { strokesPainted += 1; shown.set(this, [...shown.get(this) ?? [], points]) },
    } as never
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** Draw one stroke through the given number of points. */
function draw(points: number, release = true): void {
  const sheet = document.querySelector('[data-sketch-canvas]')!
  fireEvent.pointerDown(sheet, { pointerId: 1, clientX: 0, clientY: 0 })
  for (let index = 1; index < points; index++) fireEvent.pointerMove(sheet, { pointerId: 1, clientX: index, clientY: index })
  if (release) fireEvent.pointerUp(sheet, { pointerId: 1 })
}

/** Every stroke on screen, by its number of points. */
const visible = (): number[] => [...shown.values()].flat()

describe('Sketch sheet', () => {
  it('redraws only the stroke in progress on a move, however much is already drawn', () => {
    render(<SketchCanvas inputActions={{} as never} t={t} onClose={vi.fn()} />)
    for (let index = 0; index < 20; index++) draw(3)
    strokesPainted = 0
    draw(6, false)
    expect(strokesPainted).toBe(5)
    expect(visible()).toEqual([...Array.from({ length: 20 }, () => 3), 6])
  })

  it('shows each finished stroke once, and undo and clear take strokes away', () => {
    render(<SketchCanvas inputActions={{} as never} t={t} onClose={vi.fn()} />)
    draw(3)
    draw(4)
    expect(visible()).toEqual([3, 4])
    fireEvent.click(screen.getByText(t('sketch.undo')))
    expect(visible()).toEqual([3])
    draw(5)
    fireEvent.click(screen.getByText(t('sketch.clear')))
    expect(visible()).toEqual([])
  })
})
