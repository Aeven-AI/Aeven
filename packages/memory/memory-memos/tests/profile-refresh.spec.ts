/**
 * A person profile refresh whose distillation fails reports the failure, and one whose failure record cannot be
 * written either, such as in an erased account's folder, still settles.
 */
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { PersonProfiles } from '../src/profile.ts'

describe('person profile refresh', () => {
  it('settles when neither the distillation nor its failure record succeeds', async () => {
    const warn = vi.fn()
    const missing = join(tmpdir(), `profile-gone-${String(process.pid)}-${String(Date.now())}`, 'nested')
    const profiles = new PersonProfiles({
      file: owner => join(missing, `${owner}.json`),
      maxChars: 2000, batchFacts: 50, refreshMs: 0, timeoutMs: 1000, warn, info: vi.fn(),
    })
    profiles.refresh('owner-1', [{ id: 'm-1', text: 'Born 1980-01-02.', time: 1, label: 'recorded 2026-01-01' }],
      () => Promise.reject(new Error('the model timed out')))
    await profiles.dispose()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the model timed out'))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('recording the failure for owner-1 failed'))
  })
})
