/** Whether a React element's type is an HTML tag: here every tag is a component of its own. */

import { tags } from '../dom/tags'

export function isTag(type: unknown, tag: string): boolean { return tags.get(type) === tag }
