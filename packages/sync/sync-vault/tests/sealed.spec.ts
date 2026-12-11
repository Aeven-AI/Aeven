/**
 * Sealing to an X25519 public key: a seeded key pair is the same wherever the seed is derived, a value opens only
 * under the key pair and purpose it was sealed for, tampering is refused, and the passkey page's form still opens.
 */
import { describe, expect, it } from 'vitest'
import { generateHostKeys, keyPairFromSeed, openSealed, openSealedForHost, sealToKey, SyncVaultError } from '../src/index.ts'

const seed = Uint8Array.from({ length: 32 }, (_, i) => i + 1)
const plaintext = Uint8Array.of(9, 8, 7, 6)

describe('seeded key pairs', () => {
  it('give the same pair for the same seed and different pairs for different seeds', () => {
    const one = keyPairFromSeed(seed)
    const again = keyPairFromSeed(Uint8Array.from(seed))
    expect(one.publicKey).toHaveLength(32)
    expect(again.publicKey).toEqual(one.publicKey)
    expect(again.secretKey).toEqual(seed)
    expect(keyPairFromSeed(new Uint8Array(32).fill(7)).publicKey).not.toEqual(one.publicKey)
  })

  it('keep their own copy of the seed', () => {
    const copy = Uint8Array.from(seed)
    const keys = keyPairFromSeed(copy)
    copy.fill(0)
    expect(keys.secretKey).toEqual(seed)
  })

  it('refuse a seed that is not 32 bytes', () => {
    expect(() => keyPairFromSeed(new Uint8Array(31))).toThrow(SyncVaultError)
    expect(() => keyPairFromSeed(new Uint8Array(33))).toThrow(SyncVaultError)
  })
})

describe('sealed values', () => {
  const keys = keyPairFromSeed(seed)

  it('open under the key pair and purpose they were sealed for, with a fresh ephemeral key each time', () => {
    const sealed = sealToKey(keys.publicKey, plaintext, 'test/purpose')
    expect(sealed[0]).toBe(1)
    expect(openSealed(sealed, keys, 'test/purpose')).toEqual(plaintext)
    expect(sealToKey(keys.publicKey, plaintext, 'test/purpose')).not.toEqual(sealed)
  })

  it('do not open for another purpose or another key pair', () => {
    const sealed = sealToKey(keys.publicKey, plaintext, 'test/purpose')
    expect(() => openSealed(sealed, keys, 'test/other')).toThrow(SyncVaultError)
    expect(() => openSealed(sealed, generateHostKeys(), 'test/purpose')).toThrow(SyncVaultError)
  })

  it('refuse a changed byte, a short value, and an unknown version', () => {
    const sealed = sealToKey(keys.publicKey, plaintext, 'test/purpose')
    for (const at of [1, 40, sealed.length - 1]) {
      const changed = Uint8Array.from(sealed)
      changed[at]! ^= 1
      expect(() => openSealed(changed, keys, 'test/purpose')).toThrow()
    }
    expect(() => openSealed(sealed.subarray(0, 32), keys, 'test/purpose')).toThrow(SyncVaultError)
    const version = Uint8Array.from(sealed)
    version[0] = 2
    expect(() => openSealed(version, keys, 'test/purpose')).toThrow(SyncVaultError)
  })

  it('open as the passkey page\'s device wrap only when sealed for that purpose', () => {
    const host = generateHostKeys()
    expect(openSealedForHost(sealToKey(host.publicKey, plaintext, 'aeven-sync/wrap/device'), host)).toEqual(plaintext)
    expect(() => openSealedForHost(sealToKey(host.publicKey, plaintext, 'aeven-offer/content-key'), host)).toThrow(SyncVaultError)
  })
})
