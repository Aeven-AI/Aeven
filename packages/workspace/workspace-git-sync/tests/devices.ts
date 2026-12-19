/**
 * Two of an account's devices with real Git repositories, one shared repositories document, and a file transport that
 * copies a shared folder from the device that published it to the device that receives it.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { FileSyncFolder, FileSyncFolderId, FileSyncFolderStatus, FileSyncPeerId } from '@aeven/file-sync'
import type { DeviceId } from '@aeven/sync-vault'
import { brandString } from '@aeven/brand'
import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import * as Y from 'yjs'
import type { Git, GitResult, GitRun } from '../src/git.ts'
import { WorkState } from '../src/work-state.ts'

/** Remote URLs Git rewrites for every command a spec runs, `https://…` prefix to the local folder it stands for. */
const rewrites = new Map<string, string>()

/**
 * Let `https://git.example.invalid/<name>` clone from a bare repository on this disk, so a published remote passes as
 * one any device reaches while the spec stays offline.
 * @param folder - the folder holding the bare repositories.
 * @returns the URL prefix that stands for it.
 */
export function networkRemotes(folder: string): string {
  const prefix = 'https://git.example.invalid/'
  rewrites.set(prefix, `file://${folder}/`)
  return prefix
}

/** Run one command and collect its output. */
function exec(command: string, args: readonly string[], run: GitRun): Promise<GitResult> {
  const config = [...rewrites].flatMap(([prefix, folder], index): Array<[string, string]> => [
    [`GIT_CONFIG_KEY_${String(index)}`, `url.${folder}.insteadOf`],
    [`GIT_CONFIG_VALUE_${String(index)}`, prefix],
  ])
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: run.cwd,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: 'Spec',
        GIT_AUTHOR_EMAIL: 'spec@example.invalid',
        GIT_COMMITTER_NAME: 'Spec',
        GIT_COMMITTER_EMAIL: 'spec@example.invalid',
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_COUNT: String(rewrites.size),
        ...Object.fromEntries(config),
        ...run.env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    child.on('error', reject)
    child.on('close', (exitCode) => { resolve({ exitCode, stdout, stderr }) })
  })
}

/** This machine's Git behind the runner's interface, with no user or system configuration. */
export function realGit(): Git {
  const git = {
    run: (args: readonly string[], run: GitRun) => exec('git', ['-c', 'init.defaultBranch=main', '-c', 'protocol.file.allow=always', ...args], run),
    output: async (args: readonly string[], run: GitRun) => {
      const result = await git.run(args, run)
      if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
      return result.stdout
    },
    tool: (argv: readonly string[], run: GitRun) => exec(argv[0] ?? '', argv.slice(1), run),
    available: () => Promise.resolve(true),
  }
  return git as unknown as Git
}

/** Run Git in a directory for a spec's own setup, failing on an error. */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  return await realGit().output(args, { cwd })
}

/** Write a file, creating its folders. */
export function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

/** One device of the account: its home folder and its work state. */
export interface Device {
  readonly name: string
  readonly home: string
  readonly state: WorkState
}

const idle: FileSyncFolderStatus = { state: 'idle', globalBytes: 0, globalFiles: 0, needBytes: 0, needFiles: 0, failedFiles: 0 }

/** The account: a shared document and a transport that delivers a folder to the devices it is shared with. */
export function account() {
  const root = mkdtempSync(join(tmpdir(), 'avn-git-devices-'))
  const doc = new Y.Doc()
  /** Each shared folder as its first sharer shares it, the device whose files it sends. */
  const published = new Map<FileSyncFolderId, FileSyncFolder>()
  const devices: Device[] = []
  const warnings: string[] = []
  /** Transfer folders a device had read again after writing them. */
  const scans: string[] = []

  /**
   * One device: its peer, its document view, and its work state.
   * @param name - the device id.
   * @param confined - whether it is a Host serving many accounts, whose Git commands run confined.
   * @param checkpointMaxBytes - the largest checkpoint the device writes.
   * @param checkpointSkip - folder names whose untracked files the device's checkpoints leave out.
   * @param runner - the device's Git.
   */
  function device(
    name: string, confined = false, checkpointMaxBytes = 10 * 1024 * 1024, checkpointSkip: readonly string[] = [], runner: Git = realGit(),
  ): Device {
    const peer = brandString<FileSyncPeerId>(`${name}-peer`)
    const fileSync = {
      connected: () => Promise.resolve(true),
      peerId: () => Promise.resolve(peer),
      share: (folder: FileSyncFolder) => {
        const from = published.get(folder.id)
        if (from === undefined || from.path === folder.path) published.set(folder.id, folder)
        else {
          rmSync(folder.path, { recursive: true, force: true })
          // The user's ignore patterns name temporary files, which only a folder shared as exact on both sides carries.
          const all = from.exact === true && folder.exact === true
          cpSync(from.path, folder.path, {
            recursive: true,
            filter: file => all || !relative(from.path, file).split(sep).some(name => name.endsWith('.tmp')),
          })
        }
        return Promise.resolve()
      },
      unshare: () => Promise.resolve(),
      scan: (id: FileSyncFolderId) => {
        scans.push(id)
        return Promise.resolve()
      },
      status: () => idle,
    }
    const ctx = {
      get: (service: string) => service === 'fileSync' ? fileSync : undefined,
      on: () => () => {},
      logger: () => ({ warn: (message: string) => { warnings.push(`${name}: ${message}`) } }),
    } as unknown as Context
    const handle = { device: brandString<DeviceId>(name), document: { doc } }
    const home = join(root, name)
    const state = new WorkState(ctx, runner, {
      transferRoot: () => join(home, 'transfer'),
      confined,
      checkpointMaxBytes,
      checkpointFileConcurrency: 4,
      checkpointSkip,
      checkpointDebounceMs: 0,
      handoffWaitMs: 1000,
      handoffStallMs: 1000,
      stateFile: join(home, 'applied.json'),
    }, () => Promise.resolve(handle as never))
    const made = { name, home, state }
    devices.push(made)
    return made
  }

  return {
    root,
    /** The account's repositories document every device shares. */
    doc,
    device,
    warnings,
    scans,
    /** Remove every device's files. */
    dispose: async () => {
      for (const made of devices) await made.state.dispose()
      rmSync(root, { recursive: true, force: true })
    },
  }
}
