import { describe, expect, it } from 'vitest'
import { credentialIn, holdsText } from '../src/credentials.ts'

const many = (length: number): string => 'a1B2'.repeat(length).slice(0, length)
/** A signed token whose payload names a role, as a hosted database's keys are. */
const tokenOf = (role: string): string =>
  ['{"alg":"HS256"}', JSON.stringify({ iss: 'supabase', role })].map(part => Buffer.from(part).toString('base64url')).join('.') + `.${many(43)}`

describe('credentialIn', () => {
  // Assembled here, so that no file of this repository reads as holding one.
  it.each([
    ['a Stripe secret key', ['sk', 'live', many(24)].join('_')],
    ['a Stripe secret key', ['rk', 'test', many(24)].join('_')],
    ['a Stripe webhook secret', `whsec_${many(32)}`],
    ['an AI provider\'s API key', `sk-proj-${many(60)}`],
    ['a GitHub token', `ghp_${many(36)}`],
    ['an AWS access key', `"AKIA${'ABCD1234'.repeat(2)}"`],
    ['a Slack token', `xoxb-${many(24)}`],
    ['a WhatsApp or Meta access token', `"EAA${many(120)}"`],
    ['a Google client secret', `GOCSPX-${many(28)}`],
    ['a private key', `${['-----BEGIN PRIVATE', 'KEY-----'].join(' ')}\\n${many(64)}`],
    ['a database password', `postgres://app:${many(12)}@db.example.com/app`],
    ['a database service key', tokenOf('service_role')],
  ])('finds %s', (name, value) => {
    expect(credentialIn(`const key = ${value.startsWith('"') ? value : `"${value}"`};`)).toBe(name)
  })

  it.each([
    ['a Stripe publishable key', ['pk', 'live', many(24)].join('_')],
    ['a browser key for maps', `AIza${many(35)}`],
    ['a database\'s public key', tokenOf('anon')],
    ['a stylesheet class that starts alike', 'sk-loading-indicator sk_test_mode'],
    ['an address without a password', 'postgres://localhost/app'],
    ['an example address', 'postgres://user:password@localhost/app'],
  ])('lets %s through', (_, value) => {
    expect(credentialIn(`const key = "${value}";`)).toBeUndefined()
  })
})

describe('holdsText', () => {
  it('reads the private key App Store Connect gives out', () => {
    expect(holdsText('keys/AuthKey_ABCDE12345.p8')).toBe(true)
  })


  it('reads code, pages and data, and no pictures or fonts', () => {
    expect(['index.html', 'assets/app.js', 'data.json', 'app.js.map', 'a.MJS'].every(holdsText)).toBe(true)
    expect(['photo.jpg', 'font.woff2', 'clip.mp4', 'LICENSE'].some(holdsText)).toBe(false)
  })
})
