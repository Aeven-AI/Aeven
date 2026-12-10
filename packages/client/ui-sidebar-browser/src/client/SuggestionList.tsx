/**
 * The address bar's completion list: what the reader's engine answered for the
 * text typed so far. Picking an entry searches for it; the list holds no state,
 * so the selection stays with the address field and hovering a row parks that
 * selection on it through `onHover` rather than tinting a second row.
 */
import clsx from 'clsx'
import { useRef, useState, type ReactNode } from 'react'
import { usePopupMotion } from '@aeven/client-ui-primitives'
import css from './BrowserPane.module.css'

/** Props of the completion list. */
export interface SuggestionListProps {
  /** Whether the list is showing; it stays drawn through its leave animation after this turns false. */
  readonly open: boolean
  /** Completions in engine order. */
  readonly suggestions: readonly string[]
  /** Draft in the address field, whose prefix the rows read as already typed. */
  readonly query: string
  /** Index the keyboard has selected, or -1 for none. */
  readonly selected: number
  /** Ids tying each option to the address field's `aria-activedescendant`. */
  readonly listId: string
  readonly optionId: (index: number) => string
  /** Accessible name of the list. */
  readonly label: string
  /** Called with the index the pointer is over, so the field selects it. */
  readonly onHover: (index: number) => void
  /** Called with the picked index. */
  readonly onPick: (index: number) => void
}

/**
 * Split a completion into the prefix the reader typed and the remainder the
 * engine proposes. Matching is case-insensitive and anchored at the start,
 * which is where an engine echoes the typed text; a completion the draft is not
 * a prefix of stays whole, so nothing is dimmed that the reader cannot account
 * for.
 * @param text - the completion.
 * @param query - the draft in the address field.
 * @returns the typed prefix and the completion's remainder.
 */
function splitCompletion(text: string, query: string): { readonly lead: string; readonly tail: string } {
  const typed = query.trim().toLowerCase()
  if (typed === '' || !text.toLowerCase().startsWith(typed)) return { lead: text, tail: '' }
  return { lead: text.slice(0, typed.length), tail: text.slice(typed.length) }
}

/**
 * Render the completion list.
 * @param props - see {@link SuggestionListProps}.
 * @returns the list element tree, or null while it is closed and its leave animation has ended.
 */
export function SuggestionList(props: SuggestionListProps): ReactNode {
  const listRef = useRef<HTMLUListElement>(null)
  const motion = usePopupMotion(props.open, listRef)
  // A pick or a cleared draft empties the completions as the list closes, so
  // the leaving list draws the rows it last showed.
  const [lastOpen, setLastOpen] = useState(props)
  if (props.open && props !== lastOpen) setLastOpen(props)
  if (!motion.present) return null
  const shown = props.open ? props : lastOpen
  return (
    <ul
      ref={listRef}
      className={clsx(css.suggestions, 'no-scrollbar', motion.className)}
      role="listbox"
      id={props.listId}
      aria-label={props.label}
      {...motion.props}
    >
      {shown.suggestions.map((text, index) => {
        const { lead, tail } = splitCompletion(text, shown.query)
        return (
          <li
            key={text}
            id={props.optionId(index)}
            role="option"
            aria-selected={index === shown.selected}
            className={clsx(css.suggestion, index === shown.selected && css.suggestionSelected)}
            onMouseEnter={() => { props.onHover(index) }}
            // Picking keeps the address field focused: the pointer never blurs it,
            // so the selection the reader sees is the one Enter would take.
            onMouseDown={(event) => {
              event.preventDefault()
              props.onPick(index)
            }}
          >
            <span className={css.suggestionText}>
              <span>{lead}</span>
              <span className={css.suggestionTail}>{tail}</span>
            </span>
          </li>
        )
      })}
    </ul>
  )
}
