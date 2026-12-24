/**
 * Whether a React element's type is an HTML tag. The native app draws each tag with a component of its own and replaces
 * this module (`mobile/src/native/element-tag.ts`).
 * @param type - the element's type.
 * @param tag - the tag's name.
 * @returns true when the element is that tag.
 */
export function isTag(type: unknown, tag: string): boolean { return type === tag }
