/**
 * A remote URL travels to the account's other devices without credentials, a query, or a fragment, and two URLs
 * count as one repository only when they name the same server and path.
 */
import { describe, expect, it } from 'vitest'
import { httpsRemote, publicRemote, remoteKey } from '../src/remote.ts'

describe('a remote URL', () => {
  it('travels without a token in its query or fragment', () => {
    expect(publicRemote('https://user:secret@git.example/org/repo.git?token=EXAMPLE#frag')).toBe('https://git.example/org/repo.git')
    expect(publicRemote('git@git.example:org/repo.git?token=EXAMPLE')).toBe('git@git.example:org/repo.git')
  })

  it('names a different repository on another HTTPS port, and keeps that port for a confined clone', () => {
    expect(remoteKey('https://git.example:8443/org/repo.git')).not.toBe(remoteKey('https://git.example:9443/org/repo.git'))
    expect(httpsRemote('https://git.example:8443/org/repo.git')).toBe('https://git.example:8443/org/repo.git')
  })

  it('keeps path case on a host that may tell it apart, and matches SSH and HTTPS forms where paths ignore case', () => {
    expect(remoteKey('https://git.example/org/Repo.git')).not.toBe(remoteKey('https://git.example/org/repo.git'))
    expect(remoteKey('git@github.com:Org/Repo.git')).toBe(remoteKey('https://github.com/org/repo'))
  })
})
