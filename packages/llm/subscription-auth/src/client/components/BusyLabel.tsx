/** A button label that turns into the loading spinner while its action runs. */

import type { CSSProperties } from 'react'
import { Spinner } from '@aeven/client-ui-primitives'

const stackStyle: CSSProperties = { display: 'inline-grid', alignItems: 'center', justifyItems: 'center' }
const cellStyle: CSSProperties = { gridArea: '1 / 1' }
// The spinner takes the button's text colour, so it shows on filled and outlined buttons alike.
const spinnerCellStyle = { ...cellStyle, '--avn-spinner-color': 'currentColor' } as CSSProperties

/**
 * The label, or the spinner in its place while `busy`. The hidden label keeps the button's width, so the
 * button does not resize when the spinner replaces it.
 * @param props - `busy`, the visible label, and the text announced while busy.
 * @returns the label element.
 */
export function BusyLabel(props: { busy: boolean; label: string; busyLabel: string }) {
  return (
    <span style={stackStyle}>
      <span style={{ ...cellStyle, visibility: props.busy ? 'hidden' : 'visible' }}>{props.label}</span>
      {props.busy ? <span role="status" aria-label={props.busyLabel} style={spinnerCellStyle}><Spinner /></span> : null}
    </span>
  )
}
