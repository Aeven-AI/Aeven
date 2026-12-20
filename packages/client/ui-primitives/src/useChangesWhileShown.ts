/**
 * Change reports for a surface that stays mounted while it is hidden, such as
 * a settings page behind a closed panel.
 */
import { useEffect, useRef } from 'react'

/**
 * Answer change reports while the surface shows. Reports that arrive while it
 * is hidden are answered together, once, when it shows again, so a hidden
 * surface costs no reads and still shows current data.
 * @param shown - whether the surface shows.
 * @param subscribe - starts listening and returns the function that stops; keep its identity stable.
 * @param onChange - answers a report, normally by reading again; the latest one given is called.
 */
export function useChangesWhileShown(
  shown: boolean, subscribe: (listener: () => void) => () => void, onChange: () => void,
): void {
  const latest = useRef({ shown, onChange })
  latest.current = { shown, onChange }
  const missed = useRef(false)
  useEffect(() => subscribe(() => {
    if (latest.current.shown) latest.current.onChange()
    else missed.current = true
  }), [subscribe])
  useEffect(() => {
    if (!shown || !missed.current) return
    missed.current = false
    latest.current.onChange()
  }, [shown])
}
