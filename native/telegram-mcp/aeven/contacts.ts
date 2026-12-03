/**
 * The saved-contacts listing upstream does not ship.
 *
 * `contacts.GetContacts` returns the whole address book in one response, with full `User` objects
 * whose 64-bit ids decode intact. `contacts.GetContactIDs` is not used: teleproto's schema declares it
 * `Vector<int>` while Telegram sends 64-bit ids, so it decodes half the list with a zero after each id.
 */

import bigInt from 'big-integer'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Api, entityName, getClient } from '../source/src/client.ts'
import { config } from '../source/src/config.ts'
import type { Entity } from '../source/src/types.ts'
import { tool, z } from '../source/src/tools/helpers.ts'
import { userLabel } from './refs.ts'

/** One saved contact: the account, and whether they saved you back. */
interface SavedContact {
  user: Entity
  mutual: boolean
}

let contactCache: { at: number, contacts: SavedContact[] } = { at: 0, contacts: [] }

/** The saved contacts sorted by name, refetched once the dialog cache lifetime has passed. */
async function savedContacts(refresh: boolean): Promise<SavedContact[]> {
  if (!refresh && Date.now() - contactCache.at < config.dialogTtl * 1000) return contactCache.contacts
  const client = await getClient()
  const result = await client.invoke(new Api.contacts.GetContacts({ hash: bigInt.zero }))
  if (!(result instanceof Api.contacts.Contacts)) return contactCache.contacts
  const mutual = new Set(result.contacts.filter(contact => contact.mutual).map(contact => contact.userId.toString()))
  const contacts = result.users
    .filter((user): user is Api.User => user instanceof Api.User)
    .map(user => ({ user: user as Entity, mutual: mutual.has(user.id.toString()) }))
    .sort((a, b) => entityName(a.user).localeCompare(entityName(b.user)))
  contactCache = { at: Date.now(), contacts }
  return contacts
}

/** One contact as a result line: name, @username, id, phone, and mutual state. */
function contactLine({ user, mutual }: SavedContact): string {
  const phone = user.className === 'User' && user.phone ? ` | +${user.phone}` : ''
  return `  • ${userLabel(user)}${phone}${mutual ? ' | mutual' : ''}`
}

/** Register the saved-contacts listing. */
export function registerContactTools(server: McpServer): void {
  tool(
    server,
    'list_contacts',
    {
      title: 'List saved contacts',
      description:
        'List the contacts saved in this Telegram account\'s address book, sorted by name, optionally filtered by name, @username, or phone. Includes people you have no chat with. Page with offset.',
      inputSchema: {
        query: z.string().optional().describe('Case-insensitive part of the name, @username, or phone number.'),
        limit: z.number().int().min(1).max(500).default(100),
        offset: z.number().int().min(0).default(0).describe('How many matching contacts to skip, for the next page.'),
        refresh: z.boolean().default(false).describe('Refetch instead of using the cached address book.'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ query, limit, offset, refresh }) => {
      const contacts = await savedContacts(refresh)
      const needle = query?.trim().toLowerCase().replace(/^@|^\+/, '')
      const matches = needle === undefined || needle === ''
        ? contacts
        : contacts.filter(({ user }) => {
            const username = user.className === 'User' ? user.username ?? '' : ''
            const phone = user.className === 'User' ? user.phone ?? '' : ''
            return `${entityName(user)} ${username} ${phone}`.toLowerCase().includes(needle)
          })
      const noun = needle ? 'matching contacts' : 'saved contacts'
      if (matches.length === 0) return `No ${noun} (${contacts.length} saved in all).`
      const rows = matches.slice(offset, offset + limit)
      if (rows.length === 0) return `No contacts past offset ${offset}: ${matches.length} ${noun}.`
      const end = offset + rows.length
      const next = end < matches.length ? `; next page: offset=${end}` : ''
      return `${offset + 1}–${end} of ${matches.length} ${noun}${next}:\n${rows.map(contactLine).join('\n')}`
    }
  )
}
