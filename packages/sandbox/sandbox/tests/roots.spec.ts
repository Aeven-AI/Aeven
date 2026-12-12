/**
 * Tests for the writable-root derivation: the mode's meaning as a canonical
 * allow-list. Pinned here so the fs fence and the Seatbelt profile — both
 * deriving from `writableRoots` — cannot drift.
 */

import { realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { mkdtempSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { canonicalPath, readableRoots, userDataRoots, writableRoots } from '@aeven/sandbox'

describe('canonicalPath', () => {
  it('resolves symlinks (an existing path realpaths)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'avn-roots-'))
    expect(canonicalPath(dir)).toBe(realpathSync.native(dir))
  })

  it('returns the spelling as-is when the path cannot be resolved (conservative — matches nothing until it exists)', () => {
    expect(canonicalPath('/does/not/exist/anywhere-xyz')).toBe('/does/not/exist/anywhere-xyz')
  })
})

describe('writableRoots', () => {
  it('read-only grants nothing', () => {
    expect(writableRoots({ mode: 'read-only', workspaceRoot: process.cwd() })).toEqual([])
  })

  it('workspace-write grants the workspace root plus the platform temp areas, canonical and deduplicated', () => {
    const ws = mkdtempSync(join(tmpdir(), 'avn-ws-'))
    const roots = writableRoots({ mode: 'workspace-write', workspaceRoot: ws })
    expect(roots).toContain(realpathSync.native(ws))
    expect(roots).toContain(canonicalPath('/tmp'))
    expect(roots).toContain(realpathSync.native(tmpdir()))
    // Deduplicated after canonicalization (/tmp and os.tmpdir() may coincide).
    expect(new Set(roots).size).toBe(roots.length)
  })
})

describe('readableRoots', () => {
  const ws = realpathSync.native(mkdtempSync(join(tmpdir(), 'avn-readable-')))

  it('sets no read limit when the policy names no readable roots', () => {
    expect(readableRoots({ mode: 'workspace-write', workspaceRoot: ws })).toBeUndefined()
  })

  it('grants the readable roots and the writable roots, canonical', () => {
    const roots = readableRoots({ mode: 'workspace-write', workspaceRoot: ws, readableRoots: [ws] })!
    expect(roots).toContain(ws)
    expect(roots).toEqual(expect.arrayContaining(writableRoots({ mode: 'workspace-write', workspaceRoot: ws })))
  })

  it('never grants a user-data root or a home folder for the tools on PATH', () => {
    const roots = readableRoots({ mode: 'read-only', workspaceRoot: ws, readableRoots: [ws] })!
    const hidden = userDataRoots()
    const home = canonicalPath(homedir())
    for (const root of roots) {
      expect(hidden).not.toContain(root)
      expect(root).not.toBe(home)
      // Nothing directly in a user-data root either: that is someone's home folder or a whole drive.
      expect(hidden).not.toContain(dirname(root))
    }
  })
})

describe('userDataRoots', () => {
  it('holds the current user\'s home folder', () => {
    const home = canonicalPath(homedir())
    expect(userDataRoots().some(root => home === root || home.startsWith(`${root}/`))).toBe(true)
  })
})
