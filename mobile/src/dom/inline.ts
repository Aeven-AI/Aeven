/** `style` attributes as the declarations the cascade reads. */

const inlineStyles = new WeakMap<object, Record<string, string>>()
const UNITLESS = /^(?:opacity|z-index|zoom|flex|flex-grow|flex-shrink|order|font-weight|line-height|scale|orphans|widows|-webkit-line-clamp|fill-opacity|stroke-opacity|--.*)$/u
/**
 * A React style object as CSS declarations.
 * @param style - the object, when there is one.
 * @param imperative - what the page set on the element itself, which wins.
 * @returns the declarations, or undefined for none.
 */
export function inlineOf(style: unknown, imperative: Record<string, string>): Record<string, string> | undefined {
  let out: Record<string, string> | undefined
  if (typeof style === 'object' && style !== null) {
    out = inlineStyles.get(style)
    if (out === undefined) {
      out = {}
      for (const [name, value] of Object.entries(style)) {
        if (value === undefined || value === null || value === false || value === '') continue
        const property = name.startsWith('--') ? name : name.replaceAll(/[A-Z]/gu, letter => `-${letter.toLowerCase()}`).replace(/^webkit-/u, '-webkit-')
        out[property] = typeof value === 'number' && value !== 0 && !UNITLESS.test(property) ? `${value}px` : String(value)
      }
      inlineStyles.set(style, out)
    }
  }
  for (const _name in imperative) return { ...out, ...imperative }
  return out
}
