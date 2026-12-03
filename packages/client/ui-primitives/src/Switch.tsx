/** The on/off control for a boolean preference. */
import css from './Switch.module.css'

/** Props of {@link Switch}. */
export interface SwitchProps {
  /** Current value. */
  checked: boolean
  /**
   * Called with the value the reader chose.
   * @param checked - the new value.
   */
  onChange: (checked: boolean) => void
  /** Accessible name of the control. */
  label: string
  disabled?: boolean | undefined
  /** A change is saving: the switch keeps its look, reports `aria-busy`, and ignores presses. */
  busy?: boolean | undefined
  /** Tooltip; absent renders none. */
  title?: string | undefined
  /** Element id, for a visible `<label htmlFor>`; absent renders none. */
  id?: string | undefined
  /** `success` fills "on" green, for a switch whose on state means something is ready and running; absent uses the brand fill. */
  tone?: 'success' | undefined
}

/**
 * Render a switch. The click does not propagate, so a switch inside a
 * clickable row changes only the value.
 * @param props - see {@link SwitchProps}.
 * @returns the `button` element with `role="switch"`.
 */
export function Switch({ checked, onChange, label, disabled, busy, title, id, tone }: SwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title}
      className={css.switch}
      data-tone={tone}
      disabled={disabled}
      aria-busy={busy === true || undefined}
      onClick={(event) => {
        event.stopPropagation()
        if (busy !== true) onChange(!checked)
      }}
    >
      <span className={css.thumb} />
    </button>
  )
}
