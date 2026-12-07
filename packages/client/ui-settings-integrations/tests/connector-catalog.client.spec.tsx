/**
 * The connector catalog the Connectors page lists: every provider has a heading, an icon, and a
 * name and description in each locale, and each heading orders its providers as written.
 */

import { describe, expect, it } from 'vitest'
import { CONNECTOR_CATEGORIES, connectorCategory, connectorRank } from '../src/client/connector-categories.ts'
import { connectorIcons } from '../src/client/connector-icons.ts'
import { en, es, zh } from '../src/client/locales.ts'

const providers = Object.keys(connectorCategory)

describe('connector catalog', () => {
  it('files every provider under a listed heading', () => {
    for (const provider of providers) {
      expect(CONNECTOR_CATEGORIES, provider).toContain(connectorCategory[provider as keyof typeof connectorCategory])
    }
    for (const category of CONNECTOR_CATEGORIES) {
      expect(providers.some(provider => connectorCategory[provider as keyof typeof connectorCategory] === category), category).toBe(true)
    }
  })

  it('names and describes every provider in English, Chinese, and Spanish', () => {
    for (const locale of [en, zh, es] as const) {
      const copy: Readonly<Record<string, string>> = locale
      for (const provider of providers) {
        expect(copy[provider], provider).toMatch(/\S/)
        expect(copy[`${provider}Description`], `${provider}Description`).toMatch(/\S/)
      }
    }
  })

  it('draws an icon for every provider but the custom server', () => {
    for (const provider of providers.filter(provider => provider !== 'mcp')) {
      expect(connectorIcons[provider], provider).toMatch(/^data:image\//)
    }
  })

  it('lists GitLab directly below GitHub and Asana inside Tasks', () => {
    const development = providers.filter(provider => connectorCategory[provider as keyof typeof connectorCategory] === 'categoryDevelopment')
    expect(development.slice(0, 2)).toEqual(['github', 'gitlab'])
    expect(connectorRank.get('gitlab')).toBe((connectorRank.get('github') ?? -2) + 1)
    expect(connectorCategory.asana).toBe('categoryTasks')
  })
})
