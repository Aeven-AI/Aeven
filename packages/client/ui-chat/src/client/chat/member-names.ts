/** The names of a shared project's chat members, which the chat's sent messages show `@` mentions of. */
import { createContext } from 'react'

/** The chat's member names; empty outside a shared project's chat. */
export const MemberNamesContext = createContext<readonly string[]>([])
