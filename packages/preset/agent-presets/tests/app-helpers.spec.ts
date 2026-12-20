/** The database helpers the web-apps skill copies into apps: the sign-in they ask for, and the questions they send. */
import { readFileSync } from 'node:fs'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const SKILL = new URL('../presets/aeven/skills/web-apps/database/', import.meta.url)
const KEY = 'abcdefghij012345'
const DB = `https://db.aeven.app/${KEY}`
const SIGN_IN = 'https://chat.aeven.io/apps/authorize'

interface Helper {
  signIn(options?: { with?: string }): Promise<unknown>
  askAI(asked: { prompt: string; instructions?: string; images?: string[] }): Promise<string>
  askAIForData(asked: { prompt: string; images?: string[] }): Promise<Record<string, unknown>>
  makePicture(asked: { prompt: string; images?: string[] }): Promise<string>
}

/** Text storage as a browser or the phone's keychain keeps it. */
function storage() {
  const kept = new Map<string, string>()
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => { kept.set(key, value) },
    removeItem: (key: string) => { kept.delete(key) },
  }
}

const opened = vi.fn((_address: string) => Promise.resolve({ type: 'cancel' }))
const keychain = storage()

/** Run a helper's shipped source; an app's own packages are not installed here. */
function load(file: string): Helper {
  const source = readFileSync(new URL(file, SKILL), 'utf8').replaceAll('import.meta.env', 'ENV')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const packages: Record<string, unknown> = {
    '@supabase/supabase-js': { createClient: () => ({}) },
    expo: { isRunningInExpoGo: () => false },
    'expo-constants': {},
    'expo-crypto': {
      getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => crypto.getRandomValues(bytes),
      digest: (_: string, bytes: Uint8Array<ArrayBuffer>) => crypto.subtle.digest('SHA-256', bytes),
      CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    },
    'expo/fetch': {},
    'expo-secure-store': keychain,
    'expo-web-browser': { openAuthSessionAsync: opened },
    'react-native': { Platform: { OS: 'ios' } },
  }
  const env = Object.fromEntries(['VITE', 'EXPO_PUBLIC'].flatMap(prefix => [
    [`${prefix}_AEVEN_DB_URL`, DB], [`${prefix}_AEVEN_DB_KEY`, KEY], [`${prefix}_AEVEN_SIGN_IN_URL`, SIGN_IN],
  ]))
  const exports = {}
  // The skill's own file, run as an app's bundler compiles it.
  const run = compileFunction(outputText, ['require', 'exports', 'ENV', 'process']) as (...given: unknown[]) => void
  run((name: string) => packages[name], exports, env, { env })
  return exports as Helper
}

const leave = vi.fn((_address: string) => {})

beforeEach(() => {
  vi.stubGlobal('localStorage', storage())
  vi.stubGlobal('sessionStorage', storage())
  vi.stubGlobal('location', { origin: 'https://bites.aeven.app', pathname: '/', href: 'https://bites.aeven.app/', assign: leave })
})

afterEach(() => {
  vi.unstubAllGlobals()
  leave.mockClear()
  opened.mockClear()
})

describe.each([
  { file: 'aeven-db.ts', address: () => leave.mock.calls[0]?.[0], session: `aeven-db:${KEY}:session`, keep: () => localStorage },
  { file: 'aeven-db.expo.ts', address: () => opened.mock.calls[0]?.[0], session: `aeven-db.${KEY}.session`, keep: () => keychain },
])('$file', ({ file, address, session, keep }) => {
  /** Sign somebody in, and answer the AI route; returns what it was sent. */
  function answering(status: number, body: unknown) {
    keep().setItem(session, JSON.stringify({ accessToken: 'token', refreshToken: 'r', expiresAt: Date.now() + 3_600_000, user: { id: 'u' } }))
    const route = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response(JSON.stringify(body), { status })))
    vi.stubGlobal('fetch', route)
    return route
  }

  it('names the provider a button stands for, and asks the person for nothing else', async () => {
    const helper = load(file)
    await helper.signIn({ with: 'google' })
    const asked = new URL(address() ?? '').searchParams
    expect(asked.get('provider')).toBe('google')
    expect(asked.has('scope')).toBe(false)
    leave.mockClear()
    opened.mockClear()
    await helper.signIn()
    expect(new URL(address() ?? '').searchParams.has('provider')).toBe(false)
  })

  it('asks as the signed-in person and answers the object', async () => {
    const route = answering(200, { data: { calories: 420 } })
    await expect(load(file).askAIForData({ prompt: 'A bowl of oats' })).resolves.toEqual({ calories: 420 })
    const [url, init] = route.mock.calls[0] ?? []
    expect(url).toBe(`${DB}/ai/v1/ask`)
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer token')
    expect(JSON.parse(init?.body as string)).toMatchObject({ prompt: 'A bowl of oats', json: true, images: [] })
  })

  it.each([
    [402, { error: 'no-credit' }, 'no-credit'],
    [429, { error: 'too-many-requests' }, 'too-many-requests'],
    [502, { error: 'unheard-of' }, 'no-answer'],
  ])('tells the app what to do about an answer of %i', async (status, body, problem) => {
    answering(status, body)
    await expect(load(file).askAI({ prompt: 'Hello' })).rejects.toMatchObject({ name: 'AIError', problem })
  })

  it('waits for a picture, through a moment without a connection', async () => {
    const route = answering(200, { id: 'p1' })
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    route
      .mockImplementationOnce(() => Promise.resolve(new Response('{"id":"p1"}')))
      .mockImplementationOnce(() => Promise.resolve(new Response('{"state":"making"}')))
      .mockImplementationOnce(() => Promise.reject(new TypeError('offline')))
      .mockImplementationOnce(() => Promise.resolve(new Response('{"state":"done","picture":"data:image/jpeg;base64,AAAA"}')))
    const picture = load(file).makePicture({ prompt: 'A bob' })
    await vi.runAllTimersAsync()
    await expect(picture).resolves.toBe('data:image/jpeg;base64,AAAA')
    expect(route.mock.calls.map(([url, init]) => [init.method, url])).toEqual([
      ['POST', `${DB}/ai/v1/picture`], ...Array.from({ length: 3 }, () => ['GET', `${DB}/ai/v1/picture/p1`]),
    ])
  })

  it('stops asking for a picture the cloud refuses', async () => {
    const route = answering(402, { error: 'no-credit' })
    await expect(load(file).makePicture({ prompt: 'A bob' })).rejects.toMatchObject({ problem: 'no-credit' })
    expect(route).toHaveBeenCalledOnce()
  })

  it('tells a signed-out person to sign in, and sends nothing', async () => {
    const route = answering(200, {})
    keep().removeItem(session)
    await expect(load(file).askAI({ prompt: 'Hello' })).rejects.toMatchObject({ problem: 'signed-out' })
    expect(route).not.toHaveBeenCalled()
  })
})

describe('a photo on a phone', () => {
  it.each([
    [[0xff, 0xd8, 0xff], 'jpeg'],
    [[0x89, 0x50, 0x4e], 'png'],
  ])('is sent as what its bytes say', async (bytes, type) => {
    keychain.setItem(`aeven-db.${KEY}.session`, JSON.stringify({ accessToken: 'token', expiresAt: Date.now() + 3_600_000 }))
    const sent: string[] = []
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (url === 'file:///meal') return Promise.resolve(new Response(new Uint8Array(bytes)))
      sent.push(init?.body as string)
      return Promise.resolve(new Response(JSON.stringify({ data: {} })))
    })
    await load('aeven-db.expo.ts').askAIForData({ prompt: 'A meal', images: ['file:///meal'] })
    expect(JSON.parse(sent[0] ?? '')).toMatchObject({
      images: [`data:image/${type};base64,${Buffer.from(bytes).toString('base64')}`],
    })
  })
})
