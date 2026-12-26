/**
 * Per-account process jail for a Linux Host that runs the commands of many
 * accounts. Each confined command runs under bubblewrap in fresh user, mount,
 * PID, IPC, UTS, cgroup, and network namespaces that see only the configured
 * read-only system paths, the calling account's workspace, and a private
 * `/tmp` and `/dev/shm`, and reach the network only through the egress proxy
 * when one is configured; the Landlock launcher re-confines that view, and the command joins
 * its account's cgroup. A shared project's folder, `<accountsRoot>/.projects/<project id>`, is the workspace of a
 * session whose account syncs the project on this Host (`ctx.sync.projectMembers`), and of the Host's own upkeep there,
 * which runs as the project with limits of its own and no account's credentials. A workspace root outside the accounts root, one
 * spanning two accounts, or a project folder of a project the
 * session's account does not sync here fails closed with `SANDBOX_UNAVAILABLE`.
 * @module @aeven/sandbox-jail
 */

import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, type Dirent } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { LAUNCHER_BIN, LAUNCHER_FAILURE_EXIT, launcherPath, probe } from '@deepseek-ai/node-addon-landlock-run'
import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { SandboxProvider, SandboxUnavailableError, canonicalPath } from '@aeven/sandbox'
import type { ConfinedArgv, RunnerFailureRule, SandboxPolicy } from '@aeven/sandbox'
import type {} from '@aeven/system-prompt'
import { referencedAttachmentPaths } from '@aeven/attachment'
import { loadedSkillDirectories, type LoadedSkillDirectories } from '@aeven/skill'
import type { Session, SessionId } from '@aeven/session'
import { SessionId as toSessionId, SessionLogOffset } from '@aeven/session'
import type { SubprocessHandle } from '@aeven/subprocess'
import { AccountCgroups, type CgroupLimits } from './cgroup.ts'
import type {} from '@aeven/agent'
import type {} from '@aeven/sync'
import type {} from '@aeven/user-approval'
import { EgressProxy, relayArgs, type EgressAnswer, type EgressLimits, type EgressQuestion } from './egress.ts'
import { GitCredentials } from './git-credentials.ts'
import { hostAccessArgv } from './host-access.ts'
import { FIRST_BIND_DESCRIPTOR, jailArgs, type JailProfile, type ReadOnlyFile } from './profile.ts'
import { PythonZygote } from './zygote.ts'

/** cgroup placement for confined commands. */
export interface CgroupConfig {
  /** Delegated cgroup v2 directory without processes of its own, e.g. `/sys/fs/cgroup/system.slice/aeven-hosted.service`. */
  root: string
  /** Limits for all confined commands together. */
  total: CgroupLimits
  /** Limits for one account's commands. */
  account: CgroupLimits
}

/** The user confined commands run as, apart from the Host's own. */
export interface CommandUserConfig {
  /**
   * Host path of the helper `host/sandbox-exec.c` builds, which only the Host's user may execute and which switches
   * to the sandbox user before bubblewrap starts, e.g. `/usr/local/libexec/aeven-sandbox-exec`.
   */
  exec: string
  /** The sandbox user's group, which the Host's user belongs to; it may move runs into account cgroups. */
  group: string
  /**
   * A second mount of `accountsRoot` the sandbox user can traverse but not list, e.g. `/srv/aeven-accounts`, from
   * which bubblewrap mounts each command's folder at its usual path; the usual path lies inside the Host's data
   * directory, which the sandbox user cannot enter.
   */
  accountsPath: string
}

/** The Python zygote's deployment. */
export interface PythonZygoteConfig {
  /** The image's interpreter, the one the shim runs when the zygote does not serve a call, e.g. `/opt/aeven-sandbox/bin/python3`. */
  python: string
  /**
   * Host path of the zygote script `host/install-python-zygote.sh` installs, e.g.
   * `/opt/aeven-sandbox/shim/python-zygote.py`; a missing file fails startup.
   */
  script: string
  /** Modules imported once before any run, e.g. `numpy`, `pandas`, `matplotlib.pyplot`. */
  preload: string[]
  /** Host directory for the zygote's socket, created with mode 0700 and mounted read-only into every jail. */
  socketDir: string
  /** Limits of the zygote's own cgroup; each run is charged to its caller's account group. */
  limits: CgroupLimits
}

export { GitCredentials } from './git-credentials.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Sources of the Git credentials the jail's egress proxy sends for an account; present while `egress` is configured. */
    sandboxGitCredentials: GitCredentials
  }

  interface Events {
    /**
     * Ask for the disk limit of an account folder, which a command's quota step applies when the quota record states
     * another. No answer keeps the limit a listed account has and gives an unlisted one `diskLimit`. Synchronous,
     * because confinement is: an answer that needs I/O comes from the listener's own cache.
     * @param account - the account path segment, which is the owner of the account's sessions.
     * @mode bail
     */
    'sandbox-jail/disk-limit'(account: string): DiskLimit | undefined
    /**
     * CPU time an account's confined commands used, reported every `usageIntervalMs` for each account that used any,
     * and once more when the provider stops. Emitted only while `cgroup` is configured, since the account cgroup is
     * what counts it.
     * @param usage - `account`, the account path segment, which is the owner of the account's sessions, and
     *   `cpuSeconds`, the CPU time summed over every process of its cgroup since the previous report.
     * @mode emit
     */
    'sandbox-jail/usage'(usage: { account: string; cpuSeconds: number }): void
    /**
     * Ask the provider to emit `sandbox-jail/usage` now for the CPU time it has not reported. Synchronous, so a
     * listener that stops before the provider receives the usage while it still listens.
     * @mode emit
     */
    'sandbox-jail/report-usage'(): void
    /**
     * Ask whether an account may start a confined command. A listener returns the reason it may not, which the
     * caller reads as the `SANDBOX_UNAVAILABLE` message; no answer admits the command. Synchronous, because
     * confinement is: an answer that needs I/O comes from the listener's own cache.
     * @param account - the account path segment, which is the owner of the account's sessions.
     * @mode bail
     */
    'sandbox-jail/admit'(account: string): string | undefined
  }
}

/** The egress proxy's deployment: what jailed commands may reach on the network, and how much. */
export interface EgressConfig extends Omit<EgressLimits, 'unlimitedAccounts'> {
  /** Host path of the Node.js that runs the proxy, readable by the user confined commands run as, e.g. `/usr/bin/node`. */
  node: string
  /** Host path of the proxy `host/install-egress.sh` installs, e.g. `<image>/shim/egress-proxy.mjs`; a missing file fails startup. */
  script: string
  /** Host path of the static relay the same script builds, e.g. `<image>/shim/aeven-egress-relay`; a missing file fails startup. */
  relay: string
  /**
   * Host directory of the per-account socket directories; each account's is mounted read-only into its jails. With
   * `exec` it must exist, owned by the proxy's user and group with setgid, and the Host's user must belong to that group.
   */
  socketDir: string
  /**
   * Host path of a helper that switches the proxy to its own user, such as the one `host/install-egress.sh` builds,
   * so a command that escapes its jail holds no access to the proxy or the credentials it carries; omitted, the proxy
   * runs as the Host's user.
   */
  exec?: string
  /** Loopback port the relay listens on inside each jail, which the proxy variables of confined commands name. */
  port: number
  /** Limits of the proxy's own cgroup. */
  limits: CgroupLimits
}

/** Bounds on the skill resources one command mounts, each counted across every skill its conversation loaded. */
export interface SkillResourceLimits {
  /** Most files; each is one descriptor the launch step opens and one copy bubblewrap makes. */
  maxFiles: number
  /** Most bytes, summed over the mounted files. */
  maxBytes: number
}

/** The disk limit of one account folder: KiB of blocks and a number of files. */
export interface DiskLimit {
  /** Most KiB of blocks the folder may use. */
  kib: number
  /** Most files and directories the folder may hold. */
  files: number
}

/** Plugin config. */
export interface Config {
  /** Absolute directory whose direct children are account directories; every workspace root must lie inside one of them. */
  accountsRoot: string
  /** Host path of bubblewrap. */
  bwrap?: string
  /** Host path of the Landlock launcher; defaults to the npm-distributed launcher. */
  launcher?: string
  /** Host paths mounted read-only at the same path; missing paths are skipped. */
  readOnlyPaths?: string[]
  /** Symlinks created in the jail root, keyed by link path, e.g. `/bin: usr/bin`. */
  symlinks?: Record<string, string>
  /** The complete environment of confined commands; `HOME` is set to the workspace root. */
  env?: Record<string, string>
  /** Size bound of each of the private `/tmp` and `/dev/shm`, in MiB; their pages count against the account's memory limit. */
  tmpSizeMb?: number
  /** Host name confined commands see. */
  hostname?: string
  /** Timeout of each startup probe, in milliseconds. */
  probeTimeoutMs?: number
  /** cgroup placement; omitted, confined commands stay in the Host's cgroup. */
  cgroup?: CgroupConfig
  /**
   * Host path of a BPF system-call filter bubblewrap installs before the
   * command starts, such as one written by `host/seccomp-filter.c`; omitted,
   * no filter applies. A missing file refuses every command.
   */
  seccompFilter?: string
  /**
   * Mount the attachments the calling conversation's user messages and tool
   * results reference, read-only at their attachment-store paths, so a
   * command can open an uploaded file at the path the model is given
   * (default false). Attachments named only in model-written arguments are
   * never mounted.
   */
  sessionAttachments?: boolean
  /**
   * Mount the resources of the skills the calling conversation loaded, read-only at the paths their loads reported,
   * so the instructions' relative files and bundled scripts open inside the jail as they do on a desktop. A skill
   * provider writes those files outside every account folder, where neither a jailed command nor the sandbox user
   * reaches them otherwise. Only directories the conversation's own `skill` results and skill invocations recorded are
   * mounted, and a file whose mode carries the owner's execute bit stays executable. Omitted, nothing is mounted.
   */
  sessionSkillResources?: SkillResourceLimits
  /**
   * Argv that limits one account folder's disk use, such as a root-owned
   * helper through `sudo -n` that sets a filesystem project quota. It runs,
   * with the limit in KiB, the limit in files, and the folder appended, inside
   * a command's own launch step before the jail starts, so it never blocks the
   * Host; a failure refuses that command. Omitted, account folders have no
   * limit of their own.
   */
  quotaCommand?: string[]
  /**
   * File the quota helper lists each limited account in, as
   * `<id> <account> <KiB> <files>` lines; an account listed with the limit it
   * should have skips the quota step. Omitted, every command runs the step.
   */
  quotaRecord?: string
  /**
   * The limit `quotaCommand` gives an account folder the quota record does not list yet when no
   * `sandbox-jail/disk-limit` listener answers for the account. Required with `quotaCommand`.
   */
  diskLimit?: DiskLimit
  /**
   * A preloaded Python interpreter that runs jailed `python3` commands without their import cost. Needs `cgroup`
   * and `seccompFilter`, and the shim `host/install-python-zygote.sh` builds first on the jail's `PATH`; omitted,
   * every `python3` starts its own interpreter.
   */
  pythonZygote?: PythonZygoteConfig
  /**
   * Network access for confined commands through one proxy that allows listed hosts only and bounds every account's
   * connections and bytes. Needs `cgroup`; omitted, confined commands have no network.
   */
  egress?: EgressConfig
  /**
   * Run confined commands, and the Python zygote, as a separate sandbox user, so a command that escapes its jail
   * holds no access to the Host's data. The account folders need ACLs granting both users access and a second mount
   * the sandbox user can traverse, and attachments are copied into each jail; omitted, commands run as the Host's user.
   */
  commandUser?: CommandUserConfig
  /**
   * Account path segments exempt from the per-account bounds: their cgroup gets the combined `cgroup.total` limits
   * and the egress proxy applies only its combined bounds to them, such as the operator's own account. Every other
   * protection stays: the jail, the disk quota, and the bounds all accounts share.
   */
  unlimitedAccounts?: string[]
  /**
   * System-prompt text describing what confined commands can use, such as
   * having no network and which programs and libraries are installed; omitted,
   * the jail adds nothing to the prompt.
   */
  modelNote?: string
  /** Milliseconds between `sandbox-jail/usage` reports of each account's CPU time; read only with `cgroup`. */
  usageIntervalMs?: number
}

const limits: z<CgroupLimits> = z.object({
  memoryMax: z.string().required(),
  memoryHigh: z.string(),
  pidsMax: z.string().required(),
  cpuMax: z.string().required(),
  cpuWeight: z.string().required(),
  ioMax: z.string(),
})

/** Characters of a failed repair's stderr kept for its warning. */
const STDERR_TAIL = 500
/** How long a repair stopped with the provider may take to end before it is killed. */
const REPAIR_STOP_GRACE_MS = 1_000

/** The session part of a jail's identity when a call names no conversation. */
const NO_SESSION = '-'

/** The tool an approval for a gated push is recorded under: the tool whose command pushes. */
const PUSH_APPROVAL_TOOL = 'bash'

/** An account directory name usable as one path segment. */
const ACCOUNT_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/u

/**
 * The folder of the accounts root holding each shared project's one copy on this Host, one subfolder per project id:
 * `MANAGED_SHARED_PROJECTS_FOLDER` of `@aeven/workspace`, which places it. Its leading dot keeps it from reading as an
 * account directory.
 */
const SHARED_PROJECTS_FOLDER = '.projects'

/** A running repair of the Host's access to a workspace root, and the roots and session of one more queued behind it. */
interface RunningRepair {
  child: SubprocessHandle
  again: { roots: readonly string[]; sessionId: SessionId } | undefined
}

/** A shared project's id as the Aeven API names it. */
const PROJECT_SEGMENT = /^[0-9a-f]{32}$/u

/**
 * What a shared project's upkeep runs as: a cgroup and an egress identity of the project's own. No account is named so,
 * since account ids carry no prefix, so no credential source answers for it.
 */
function upkeepIdentity(project: string): string {
  return `project-${project}`
}

/** The stderr prefix of the cgroup entry step. */
const CGROUP_STEP = 'sandbox-jail'

/** Exit status of the cgroup entry step when it cannot join the account group. */
const CGROUP_STEP_FAILURE_EXIT = 125

const RUNNER_FAILURE_RULES: readonly RunnerFailureRule[] = [
  { fatalSignatures: ['bwrap: '] },
  { allowedExitCodes: [LAUNCHER_FAILURE_EXIT], fatalSignatures: [`${LAUNCHER_BIN}: `] },
  { allowedExitCodes: [CGROUP_STEP_FAILURE_EXIT], fatalSignatures: [`${CGROUP_STEP}: `] },
  { allowedExitCodes: [CGROUP_STEP_FAILURE_EXIT], fatalSignatures: ['aeven-sandbox-exec: '] },
]

/** Under bwrap a write outside the writable binds fails with EROFS; under Landlock with EACCES. */
const DENIAL_SIGNATURES = ['read-only file system', 'permission denied'] as const

/**
 * Per-account jail provider. Registers as `ctx.sandbox`. Startup probes
 * bubblewrap and the Landlock launcher once and fails loud when either cannot
 * confine on this host.
 */
export class JailSandboxProvider extends SandboxProvider {
  static inject = ['subprocess']

  // Inline schema call: the config catalog walks `static Config` statically.
  static Config: z<Config> = z.object({
    accountsRoot: z.string().required(),
    bwrap: z.string().default('/usr/bin/bwrap'),
    launcher: z.string(),
    readOnlyPaths: z.array(z.string()).default([
      '/usr', '/etc/alternatives', '/etc/ld.so.cache', '/etc/ld.so.conf', '/etc/ld.so.conf.d', '/etc/localtime',
      '/etc/fonts', '/etc/ssl/certs', '/etc/mime.types', '/etc/passwd', '/etc/group', '/etc/nsswitch.conf',
    ]),
    symlinks: z.dict(z.string()).default({ '/bin': 'usr/bin', '/sbin': 'usr/sbin', '/lib': 'usr/lib', '/lib64': 'usr/lib64' }),
    env: z.dict(z.string()).default({
      PATH: '/usr/local/bin:/usr/bin:/bin',
      LANG: 'C.UTF-8',
      TMPDIR: '/tmp',
      OPENBLAS_NUM_THREADS: '1',
      OMP_NUM_THREADS: '1',
      MKL_NUM_THREADS: '1',
      NUMEXPR_NUM_THREADS: '1',
      MPLBACKEND: 'Agg',
      MPLCONFIGDIR: '/tmp',
      PYTHONDONTWRITEBYTECODE: '1',
    }),
    tmpSizeMb: z.natural().min(1).default(512),
    hostname: z.string().default('sandbox'),
    probeTimeoutMs: z.natural().min(1).default(5_000),
    cgroup: z.object({ root: z.string().required(), total: limits.required(), account: limits.required() }),
    seccompFilter: z.string(),
    commandUser: z.object({ exec: z.string().required(), group: z.string().required(), accountsPath: z.string().required() }),
    pythonZygote: z.object({
      python: z.string().required(),
      script: z.string().required(),
      preload: z.array(z.string()).default([]),
      socketDir: z.string().required(),
      limits: limits.required(),
    }),
    egress: z.object({
      node: z.string().required(),
      script: z.string().required(),
      relay: z.string().required(),
      socketDir: z.string().required(),
      exec: z.string(),
      port: z.natural().min(1).max(65535).required(),
      limits: limits.required(),
      allow: z.array(z.string()).required(),
      deny: z.array(z.string()).default([]),
      ports: z.array(z.natural().min(1).max(65535)).required(),
      addressPorts: z.array(z.natural().min(1).max(65535)).default([]),
      gitHosts: z.array(z.string()).required(),
      githubApi: z.object({ requestsPerHour: z.natural().min(1).required() }),
      accountConnections: z.natural().min(1).required(),
      connections: z.natural().min(1).required(),
      accountBytesPerSecond: z.natural().min(1).required(),
      bytesPerSecond: z.natural().min(1).required(),
      accountBytesPerDay: z.natural().min(1).required(),
      connectTimeoutMs: z.natural().min(1).required(),
      idleTimeoutMs: z.natural().min(1).required(),
    }),
    sessionAttachments: z.boolean().default(false),
    sessionSkillResources: z.object({
      maxFiles: z.natural().min(1).required(),
      maxBytes: z.natural().min(1).required(),
    }),
    quotaCommand: z.array(z.string()),
    quotaRecord: z.string(),
    diskLimit: z.object({
      kib: z.natural().min(1).required(),
      files: z.natural().min(1).required(),
    }),
    unlimitedAccounts: z.array(z.string()).default([]),
    modelNote: z.string(),
    usageIntervalMs: z.natural().min(1000).default(60_000),
  })

  private readonly accountsRoot: string
  private readonly profile: JailProfile
  private readonly cgroups: AccountCgroups | undefined
  private readonly quotaCommand: readonly string[] | undefined
  private readonly probeTimeoutMs: number
  private readonly quotaRecord: string | undefined
  private readonly diskLimit: DiskLimit | undefined
  /**
   * Accounts the quota record lists, each with the limit recorded for it (undefined on a line that states none), and
   * the record's modification time when read.
   */
  private limited: { mtimeMs: number; accounts: Map<string, DiskLimit | undefined> } = { mtimeMs: -1, accounts: new Map() }
  private readonly sessionAttachments: boolean
  private readonly seccompFilter: string | undefined
  /** The helper that switches a launch to the sandbox user, when commands run as one. */
  private readonly commandExec: string | undefined
  /** Folders whose ACL mask this provider already opened for the sandbox user. */
  private readonly sharedFolders = new Set<string>()
  /** Roots each session's commands could write since its last turn end, keyed by workspace root. */
  private readonly written = new Map<SessionId, Map<string, readonly string[]>>()
  /** Running repairs of the Host's access, by workspace root, and whether more was written while one ran. */
  private readonly repairs = new Map<string, RunningRepair>()
  /** The egress proxy and the relay port of its jails, when commands have network. */
  private egress: { readonly proxy: EgressProxy; readonly port: number } | undefined
  private readonly gitCredentials = new GitCredentials()
  /** Identities shared projects' upkeep ran as, whose CPU time no account pays for. */
  private readonly upkeepIdentities = new Set<string>()
  /** Attachment files each live session references, and the log position read so far. */
  private readonly attachmentFiles = new WeakMap<Session, { seq: number; files: Set<string> }>()
  private readonly skillResourceLimits: SkillResourceLimits | undefined
  /** Each live session's scan of the skills it loaded, and the log position read so far. */
  private readonly skillScans = new WeakMap<Session, { seq: number; state: LoadedSkillDirectories }>()
  /** Regular files of each skill resource directory; a provider writes a new directory for every new revision. */
  private readonly skillDirectoryFiles = new Map<string, readonly { path: string; bytes: number; executable: boolean }[]>()

  constructor(ctx: Context, config: Config) {
    super(ctx)
    if (process.platform !== 'linux') throw new Error('sandbox-jail: requires Linux')
    if (!isAbsolute(config.accountsRoot)) throw new Error(`sandbox-jail: accountsRoot "${config.accountsRoot}" must be absolute`)
    mkdirSync(config.accountsRoot, { recursive: true, mode: 0o700 })
    this.accountsRoot = canonicalPath(config.accountsRoot)
    // The schema (static Config) defaults every optional field except
    // launcher and cgroup; the casts record those runtime facts.
    this.profile = {
      bwrap: config.bwrap as string,
      launcher: config.launcher ?? launcherPath(),
      readOnlyPaths: (config.readOnlyPaths as string[]).filter(path => existsSync(path)),
      symlinks: config.symlinks as Record<string, string>,
      env: config.env as Record<string, string>,
      tmpSizeBytes: (config.tmpSizeMb as number) * 1024 * 1024,
      hostname: config.hostname as string,
      seccomp: config.seccompFilter !== undefined,
    }
    const commandUser = config.commandUser
    if (commandUser !== undefined) {
      if (!existsSync(commandUser.accountsPath)) {
        throw new Error(`sandbox-jail: commandUser.accountsPath "${commandUser.accountsPath}" does not exist; mount accountsRoot there too`)
      }
      this.profile.sandboxUser = { accountsRoot: this.accountsRoot, accountsPath: commandUser.accountsPath }
    }
    if (commandUser !== undefined && !existsSync(commandUser.exec)) {
      throw new Error(`sandbox-jail: commandUser.exec "${commandUser.exec}" does not exist; build it from host/sandbox-exec.c`)
    }
    this.commandExec = commandUser?.exec
    if (commandUser !== undefined) {
      // A file the sandbox user created without group permission is closed to the Host until its owner opens it.
      ctx.on('agent/turn-stopping', ({ agent }) => { this.openWrittenFiles(agent.session.id) })
      ctx.on('agent/disposed', ({ agent }) => { this.written.delete(agent.session.id) })
      ctx.effect(() => () => {
        for (const repair of this.repairs.values()) repair.child.terminate()
        this.repairs.clear()
      }, 'sandbox-jail host access repairs')
    }
    this.seccompFilter = config.seccompFilter
    if (this.seccompFilter !== undefined && !existsSync(this.seccompFilter)) {
      throw new Error(`sandbox-jail: seccompFilter "${this.seccompFilter}" does not exist`)
    }
    this.probeTimeoutMs = config.probeTimeoutMs as number
    if (config.quotaCommand !== undefined && config.quotaCommand.length === 0) throw new Error('sandbox-jail: quotaCommand must name a program')
    if (config.quotaCommand !== undefined && config.diskLimit === undefined) throw new Error('sandbox-jail: quotaCommand needs diskLimit')
    this.quotaCommand = config.quotaCommand
    this.quotaRecord = config.quotaRecord
    this.diskLimit = config.diskLimit
    this.sessionAttachments = config.sessionAttachments ?? false
    this.skillResourceLimits = config.sessionSkillResources
    this.probe(this.probeTimeoutMs)
    if (config.cgroup !== undefined) {
      const cgroups = new AccountCgroups(
        config.cgroup.root, config.cgroup.total, config.cgroup.account,
        commandUser === undefined ? undefined : groupId(commandUser.group),
        this.accountsRoot,
        new Set(config.unlimitedAccounts),
      )
      cgroups.removeIdle()
      this.cgroups = cgroups
      ctx.effect(() => () => {
        cgroups.removeIdle()
      }, 'sandbox-jail account cgroups')
      // Registered after the cgroup effect so it is disposed first and reads the groups before they are removed.
      const reported = new Map<string, number>()
      const report = () => {
        for (const [account, usec] of cgroups.cpuUsec()) {
          const previous = reported.get(account) ?? 0
          if (usec <= previous) continue
          reported.set(account, usec)
          if (this.upkeepIdentities.has(account)) continue
          ctx.emit('sandbox-jail/usage', { account, cpuSeconds: (usec - previous) / 1_000_000 })
        }
      }
      ctx.on('sandbox-jail/report-usage', report)
      ctx.effect(() => {
        const timer = setInterval(report, config.usageIntervalMs as number)
        return () => {
          clearInterval(timer)
          report()
        }
      }, 'sandbox-jail usage reports')
    }
    const zygote = config.pythonZygote
    if (zygote !== undefined) {
      if (this.cgroups === undefined || this.seccompFilter === undefined) {
        throw new Error('sandbox-jail: pythonZygote needs cgroup and seccompFilter, which every run joins and loads')
      }
      if (!existsSync(zygote.script)) throw new Error(`sandbox-jail: pythonZygote.script "${zygote.script}" does not exist`)
      if (!isAbsolute(zygote.socketDir)) throw new Error(`sandbox-jail: pythonZygote.socketDir "${zygote.socketDir}" must be absolute`)
      if (this.commandExec === undefined) {
        mkdirSync(join(zygote.socketDir, 'mpl'), { recursive: true, mode: 0o700 })
        chmodSync(zygote.socketDir, 0o700)
      } else if (!existsSync(zygote.socketDir)) {
        throw new Error(`sandbox-jail: pythonZygote.socketDir "${zygote.socketDir}" must exist, owned by the sandbox user`)
      }
      this.profile.zygoteDir = canonicalPath(zygote.socketDir)
      const cgroups = this.cgroups
      const seccompFilter = this.seccompFilter
      ctx.effect(() => {
        const process = new PythonZygote({
          exec: this.commandExec,
          python: zygote.python,
          script: zygote.script,
          preload: zygote.preload,
          socketDir: zygote.socketDir,
          group: cgroups.helperGroup('zygote', zygote.limits),
          accountsCgroup: cgroups.jail,
          seccompFilter,
          env: this.profile.env,
          log: (level, message) => { ctx.logger('sandbox-jail')[level](message) },
        })
        return () => { process.dispose() }
      }, 'sandbox-jail python zygote')
    }
    const egress = config.egress
    if (egress !== undefined) {
      if (this.cgroups === undefined) throw new Error('sandbox-jail: egress needs cgroup, which bounds the proxy')
      for (const path of [egress.node, egress.script, egress.relay, ...egress.exec === undefined ? [] : [egress.exec]]) {
        if (!existsSync(path)) throw new Error(`sandbox-jail: egress file "${path}" does not exist; run host/install-egress.sh`)
      }
      if (!isAbsolute(egress.socketDir)) throw new Error(`sandbox-jail: egress.socketDir "${egress.socketDir}" must be absolute`)
      if (egress.exec === undefined) {
        mkdirSync(egress.socketDir, { recursive: true, mode: 0o711 })
        chmodSync(egress.socketDir, 0o711)
      } else if (!existsSync(egress.socketDir)) {
        throw new Error(`sandbox-jail: egress.socketDir "${egress.socketDir}" must exist, owned by the proxy's user; run host/install-egress.sh`)
      }
      const socketDir = canonicalPath(egress.socketDir)
      this.profile.egress = { relay: canonicalPath(egress.relay), port: egress.port, gitHosts: egress.gitHosts }
      const cgroups = this.cgroups
      ctx.effect(() => ctx.provide('sandboxGitCredentials', this.gitCredentials), 'sandbox-jail git credentials')
      ctx.effect(() => {
        const proxy = new EgressProxy({
          exec: egress.exec,
          node: egress.node,
          script: egress.script,
          socketDir,
          group: cgroups.helperGroup('egress', egress.limits),
          limits: {
            allow: egress.allow,
            deny: egress.deny,
            ports: egress.ports,
            addressPorts: egress.addressPorts,
            gitHosts: egress.gitHosts,
            ...egress.githubApi === undefined ? {} : { githubApi: egress.githubApi },
            accountConnections: egress.accountConnections,
            connections: egress.connections,
            accountBytesPerSecond: egress.accountBytesPerSecond,
            bytesPerSecond: egress.bytesPerSecond,
            accountBytesPerDay: egress.accountBytesPerDay,
            connectTimeoutMs: egress.connectTimeoutMs,
            idleTimeoutMs: egress.idleTimeoutMs,
            unlimitedAccounts: config.unlimitedAccounts as string[],
          },
          answer: (question, signal) => this.answerEgress(question, signal),
          log: (level, message) => { ctx.logger('sandbox-jail')[level](message) },
        })
        this.egress = { proxy, port: egress.port }
        return () => {
          this.egress = undefined
          proxy.dispose()
        }
      }, 'sandbox-jail egress proxy')
    }
    const note = config.modelNote
    if (note !== undefined && note.trim() !== '') {
      ctx.inject(['systemPrompt'], (scope) => {
        scope.systemPrompt.section({ name: 'sandbox:environment', order: scope.systemPrompt.getSectionOrder('SANDBOX_ENVIRONMENT'), text: note })
      })
    }
  }

  /**
   * Wrap `argv` in the calling account's jail.
   * @param argv - the exact argv the caller is about to spawn.
   * @param policy - the call's confined policy.
   * @returns the jailed argv with its enforcement, denial, and runner-failure facts.
   * @throws {SandboxUnavailableError} when a policy root is not inside exactly one account directory, or is a shared
   * project's folder that the session's account does not sync on this Host.
   */
  confine(argv: readonly string[], policy: SandboxPolicy): ConfinedArgv {
    const workspaceRoot = canonicalPath(policy.workspaceRoot)
    const project = this.projectOf(workspaceRoot)
    const { account, top } = project === undefined
      ? { account: this.accountOf(workspaceRoot), top: undefined }
      : this.memberOf(project, policy)
    if (account === undefined) {
      throw new SandboxUnavailableError(policy.mode, `workspace "${workspaceRoot}" is not inside one account directory of "${this.accountsRoot}"`)
    }
    const folder = top ?? join(this.accountsRoot, account)
    const upkeep = this.upkeepIdentities.has(account)
    const refusal = upkeep ? undefined : this.ctx.bail('sandbox-jail/admit', account)
    if (refusal !== undefined) throw new SandboxUnavailableError(policy.mode, refusal)
    // Extra roots come from files a command can write, such as a `.git` naming a shared git
    // directory; one outside the account's or project's folder is left out rather than refusing the folder for good.
    const additionalWritableRoots = (policy.additionalWritableRoots ?? [])
      .map(root => canonicalPath(root))
      .filter(root => (project === undefined
        ? this.projectOf(root) === undefined && this.accountOf(root) === account
        : this.projectOf(root) === project))
    // The other workspace folders of the account the command runs for, read-only: inside that account's own folder,
    // or a shared project's folder the account works on here. In a shared project's folder that account is the member
    // who started the turn, so no member reads another member's folders. Never one around the workspace.
    const readable = (policy.additionalReadableRoots ?? []).map(root => canonicalPath(root))
    const additionalReadableRoots = [...new Set(readable)]
      .filter(root => !`${workspaceRoot}/`.startsWith(`${root}/`) && this.reads(account, root))
    if (this.commandExec !== undefined) this.shareFolders(folder, [workspaceRoot, ...additionalWritableRoots, ...additionalReadableRoots])
    if (this.commandExec !== undefined && policy.mode === 'workspace-write' && policy.sessionId !== undefined) {
      const roots = this.written.get(policy.sessionId) ?? new Map<string, readonly string[]>()
      roots.set(workspaceRoot, [...new Set([...roots.get(workspaceRoot) ?? [], ...additionalWritableRoots])])
      this.written.set(policy.sessionId, roots)
    }
    const egressDir = this.egress?.proxy.accountDir(account)
    const readOnlyFiles: ReadOnlyFile[] = [
      ...this.attachmentsOf(policy.sessionId).map(path => ({ path, executable: false })),
      ...this.skillResourcesOf(policy.sessionId),
    ]
    // In a shared project's folder every member's commands work, so `HOME` is the jail's own `/tmp` instead.
    const home = project === undefined ? workspaceRoot : '/tmp'
    const confined = { ...policy, workspaceRoot, additionalWritableRoots, additionalReadableRoots }
    const jail = jailArgs(this.profile, confined, readOnlyFiles, egressDir, home)
    const egress = this.egress
    const relay = egress === undefined ? [] : relayArgs(egress.port, egress.proxy.identity(account, policy.sessionId ?? NO_SESSION))
    const jailed = [...this.commandExec === undefined ? [] : [this.commandExec], ...jail.args, '--', ...relay, ...argv]
    const group = this.cgroups?.groupOf(account)
    // The quota helper limits account folders only; a project's folder has no limit of its own.
    const limit = project === undefined ? this.limitToApply(account) : undefined
    const quota = limit === undefined || this.quotaCommand === undefined
      ? undefined
      : [...this.quotaCommand, String(limit.kib), String(limit.files)]
    const fail = (what: string): string => `{ echo "${CGROUP_STEP}: ${what}" >&2; exit ${CGROUP_STEP_FAILURE_EXIT}; }`
    const steps = [
      ...group === undefined ? [] : [`echo 0 > "$1/cgroup.procs" || ${fail('cannot join $1')}`],
      ...quota === undefined ? [] : [`${quota.map(shellQuote).join(' ')} "$3" >/dev/null || ${fail("cannot limit the account folder's disk use")}`],
      ...this.seccompFilter === undefined ? [] : [`exec 3< "$2" || ${fail('cannot open the system-call filter $2')}`],
    ]
    // The sandbox user cannot reach these by path, so bubblewrap copies them in from the Host user's descriptors,
    // numbered consecutively from the first. The paths travel as arguments of their own and one loop opens them:
    // a step per path inside the `-c` script passes Linux's 128 KiB limit on one argument (E2BIG) once a
    // session loads a skill of a few hundred files, and then no command of that session starts.
    const opens = jail.opens.length === 0 ? [] : [
      `shift 3; n=$1; shift; fd=${String(FIRST_BIND_DESCRIPTOR)}`,
      `while [ "$n" -gt 0 ]; do eval "exec $fd<\\"\\$1\\"" || { echo "${CGROUP_STEP}: cannot open '$1'" >&2; exit ${CGROUP_STEP_FAILURE_EXIT}; }; fd=$((fd + 1)); n=$((n - 1)); shift; done`,
    ]
    return {
      argv: steps.length === 0 && opens.length === 0 ? jailed : [
        opens.length === 0 ? '/bin/sh' : '/bin/bash', '-c', [...steps, ...opens.length === 0 ? ['shift 3'] : opens, 'exec "$@"'].join('; '),
        CGROUP_STEP, group ?? '', this.seccompFilter ?? '', folder,
        ...opens.length === 0 ? [] : [String(jail.opens.length), ...jail.opens.map(({ path }) => path)],
        ...jailed,
      ],
      enforcement: 'full',
      denialSignatures: DENIAL_SIGNATURES,
      runnerFailureRules: RUNNER_FAILURE_RULES,
    }
  }

  /**
   * Answer one question of the egress proxy.
   * @param question - a credential or approval question about one account's Git request.
   * @param signal - aborts when the request that asked ended first.
   * @returns the credential any registered source holds, or whether the user approved the push.
   */
  private async answerEgress(question: EgressQuestion, signal: AbortSignal): Promise<EgressAnswer> {
    if (question.type === 'git-token') {
      const token = await this.gitCredentials.resolve(question.account, question.host, (error) => {
        this.ctx.logger('sandbox-jail').warn(`a Git credential source failed for ${question.host}: ${error instanceof Error ? error.message : String(error)}`)
      })
      return { token }
    }
    // The approval is asked in the conversation whose command pushes, and only when its turn acts for the account.
    const agent = question.session === NO_SESSION ? undefined : this.ctx.get('agents')?.get(toSessionId(question.session))
    const approval = this.ctx.get('approval')
    if (agent === undefined || approval === undefined || agent.session.actor() !== question.account) return { approved: false }
    const changes = question.updates.map(update => `${update.kind} ${update.ref} (${update.why})`).join(', ')
    const outcome = await approval.request({
      agent,
      toolName: PUSH_APPROVAL_TOOL,
      signal,
      reason: `Push to ${question.host}/${question.repository}: ${changes}`,
    })
    return { approved: outcome === 'allowed-once' }
  }

  /**
   * The attachment files a session's user messages and tool results reference, read incrementally from its log.
   * @param sessionId - the calling session, when the call has one.
   * @returns existing host paths to mount read-only.
   */
  private attachmentsOf(sessionId: SessionId | undefined): string[] {
    if (!this.sessionAttachments || sessionId === undefined) return []
    const session = this.ctx.get('sessions')?.get(sessionId)
    const store = this.ctx.get('attachments')
    if (session === undefined || store === undefined) return []
    const known = this.attachmentFiles.get(session) ?? { seq: 0, files: new Set<string>() }
    referencedAttachmentPaths(session.snapshotEvents(SessionLogOffset(known.seq)), store, known.files)
    known.seq = session.seq
    this.attachmentFiles.set(session, known)
    return [...known.files]
  }

  /**
   * The resource files of the skills a session loaded, read incrementally from its log, within the configured bounds.
   * @param sessionId - the calling session, when the call has one.
   * @returns existing host files to mount read-only, in load order, stopping before the first that would pass a bound.
   */
  private skillResourcesOf(sessionId: SessionId | undefined): ReadOnlyFile[] {
    const limits = this.skillResourceLimits
    if (limits === undefined || sessionId === undefined) return []
    const session = this.ctx.get('sessions')?.get(sessionId)
    if (session === undefined) return []
    const scan = this.skillScans.get(session) ?? { seq: 0, state: { calls: new Set<string>(), directories: new Set<string>() } }
    loadedSkillDirectories(session.snapshotEvents(SessionLogOffset(scan.seq)), scan.state)
    scan.seq = session.seq
    this.skillScans.set(session, scan)
    const files: ReadOnlyFile[] = []
    let bytes = 0
    for (const directory of scan.state.directories) {
      for (const file of this.skillDirectoryFilesOf(directory)) {
        if (files.length + 1 > limits.maxFiles || bytes + file.bytes > limits.maxBytes) {
          this.ctx.logger('sandbox-jail').warn(`session ${sessionId}: skill resources past ${String(limits.maxFiles)} files or ${String(limits.maxBytes)} bytes are not mounted`)
          return files
        }
        bytes += file.bytes
        files.push({ path: file.path, executable: file.executable })
      }
    }
    return files
  }

  /**
   * The regular files below one skill resource directory, read once per directory.
   * @param directory - a resource directory a skill load reported.
   * @returns each regular file's path, size, and whether its owner may execute it; empty when the directory is gone.
   */
  private skillDirectoryFilesOf(directory: string): readonly { path: string; bytes: number; executable: boolean }[] {
    const known = this.skillDirectoryFiles.get(directory)
    if (known !== undefined) return known
    let entries: Dirent[]
    try {
      entries = readdirSync(directory, { recursive: true, withFileTypes: true })
    } catch {
      // ENOENT or ENOTDIR: the directory a load reported is gone, so there is nothing of it to mount.
      return []
    }
    const files = entries
      .filter(entry => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name)
        const info = lstatSync(path)
        return { path, bytes: info.size, executable: (info.mode & 0o100) !== 0 }
      })
      .sort((left, right) => left.path.localeCompare(right.path))
    this.skillDirectoryFiles.set(directory, files)
    return files
  }

  /**
   * The limit a command's quota step must give the account folder, or undefined when the step is skipped.
   *
   * A `sandbox-jail/disk-limit` answer is applied whenever the quota record does not list the account with that limit.
   * Without an answer, an account the record lists keeps the limit it has, so a Host that cannot reach whoever answers
   * never lowers a limit; an account the record does not list gets `diskLimit`.
   * @param account - the account path segment.
   * @returns the KiB and files to apply, or undefined.
   */
  private limitToApply(account: string): DiskLimit | undefined {
    if (this.quotaCommand === undefined) return undefined
    const answered = this.ctx.bail('sandbox-jail/disk-limit', account)
    const recorded = this.recordedLimits()
    if (recorded === undefined || !recorded.has(account)) return answered ?? this.diskLimit
    if (answered === undefined) return undefined
    const current = recorded.get(account)
    return current?.kib === answered.kib && current.files === answered.files ? undefined : answered
  }

  /**
   * The quota record's accounts and the limit each line states, re-read when the file changed.
   * @returns the accounts, or undefined when there is no record to read, so every command runs the quota step.
   */
  private recordedLimits(): Map<string, DiskLimit | undefined> | undefined {
    if (this.quotaRecord === undefined) return undefined
    let mtimeMs: number
    try {
      mtimeMs = statSync(this.quotaRecord).mtimeMs
    } catch {
      // ENOENT: the helper has not limited any account yet, so every account still needs it.
      return undefined
    }
    if (mtimeMs !== this.limited.mtimeMs) {
      let text: string
      try {
        text = readFileSync(this.quotaRecord, 'utf8')
      } catch {
        // EACCES or a race with the helper's rewrite: without a readable record the step runs, which stays correct.
        return undefined
      }
      const accounts = new Map<string, DiskLimit | undefined>()
      for (const line of text.split('\n')) {
        const [, name, kib, files] = line.trim().split(/\s+/u)
        if (name === undefined || name === '') continue
        accounts.set(name, kib === undefined || files === undefined ? undefined : { kib: Number(kib), files: Number(files) })
      }
      this.limited = { mtimeMs, accounts }
    }
    return this.limited.accounts
  }

  /**
   * Open the ACL mask of each folder from the account folder down to every root, so the sandbox user's inherited
   * grant applies. The Host creates these folders with mode 0700, and under a default ACL a folder's group bits are
   * its mask; folders the sandbox user created already carry it.
   * @param top - the account's folder, or the shared projects folder for a project's roots.
   * @param roots - canonical roots inside it.
   */
  private shareFolders(top: string, roots: readonly string[]): void {
    for (const root of roots) {
      for (let folder = root; folder.startsWith(top); folder = dirname(folder)) {
        if (this.sharedFolders.has(folder)) break
        try {
          if (statSync(folder).uid === process.getuid?.()) chmodSync(folder, 0o770)
        } catch {
          // ENOENT: the folder appears with the command that creates it, which then holds the grant itself.
        }
        this.sharedFolders.add(folder)
        if (folder === top) break
      }
    }
  }

  /**
   * Open the files a session's commands wrote since its last turn end to the Host's user, in the background: one
   * jailed command per workspace root, run as the sandbox user, which owns them. The turn does not wait for it.
   * @param sessionId - the session whose turn is ending.
   */
  private openWrittenFiles(sessionId: SessionId): void {
    const roots = this.written.get(sessionId)
    if (roots === undefined) return
    this.written.delete(sessionId)
    for (const [workspaceRoot, additionalWritableRoots] of roots) this.repair(workspaceRoot, additionalWritableRoots, sessionId)
  }

  /**
   * Run one repair of a workspace root, or queue one more after the repair already running there.
   * @param workspaceRoot - the canonical workspace root.
   * @param additionalWritableRoots - the canonical extra roots the session's commands could write.
   * @param sessionId - the session whose commands wrote there; a shared project's folder is repaired as its account.
   */
  private repair(workspaceRoot: string, additionalWritableRoots: readonly string[], sessionId: SessionId): void {
    const running = this.repairs.get(workspaceRoot)
    if (running !== undefined) {
      running.again = { roots: [...new Set([...running.again?.roots ?? [], ...additionalWritableRoots])], sessionId }
      return
    }
    const warn = (what: string): void => { this.ctx.logger('sandbox-jail').warn(`opening files in ${workspaceRoot} to the Host failed: ${what}`) }
    let argv: readonly string[]
    try {
      argv = this.confine(hostAccessArgv([workspaceRoot, ...additionalWritableRoots]), { mode: 'workspace-write', workspaceRoot, additionalWritableRoots: [...additionalWritableRoots], sessionId }).argv
    } catch (error) {
      // The account was refused admission or its folder is gone; the next turn that runs a command repairs it.
      warn(error instanceof Error ? error.message : String(error))
      return
    }
    // Through the subprocess provider: a fork of the Host itself after every turn would hold its event loop.
    const child = this.ctx.subprocess.spawn({
      argv, cwd: '/', graceMs: REPAIR_STOP_GRACE_MS,
      stdio: { stdin: 'ignore', stdout: { maxBytes: STDERR_TAIL }, stderr: { maxBytes: STDERR_TAIL } },
    })
    const entry: RunningRepair = { child, again: undefined }
    this.repairs.set(workspaceRoot, entry)
    const ended = (failure: string | undefined): void => {
      if (this.repairs.get(workspaceRoot) !== entry) return
      this.repairs.delete(workspaceRoot)
      if (failure !== undefined) warn(failure)
      if (entry.again !== undefined) this.repair(workspaceRoot, entry.again.roots, entry.again.sessionId)
    }
    child.done.then(({ exitCode, signal }) => {
      ended(exitCode === 0 ? undefined : `exit ${String(exitCode ?? signal)}: ${child.collected.stderr?.readFrom(0).text.trim() ?? ''}`)
    }, (error: unknown) => { ended(error instanceof Error ? error.message : String(error)) })
  }

  /**
   * The shared project whose folder a canonical path lies inside, or undefined outside the shared projects folder.
   * @param path - a canonical path.
   * @returns the project id.
   */
  private projectOf(path: string): string | undefined {
    const [folder, project] = relative(this.accountsRoot, path).split(sep)
    return folder === SHARED_PROJECTS_FOLDER && project !== undefined && PROJECT_SEGMENT.test(project) ? project : undefined
  }

  /**
   * The account a command in a shared project's folder runs for: the account the policy names, such as the member who
   * opened a terminal, or else the member who started the calling session's turn (`Session.actor`), while that account
   * syncs the project on this Host. Its cgroup, egress identity and admission are the account's own. The Host's upkeep
   * runs as the project instead, while any account here syncs it: a repository's hooks and configuration come from every
   * member, so none of them may run with another member's credentials.
   * @param project - the project id.
   * @param policy - the call's policy, naming the session.
   * @returns the account and the folder the jail opens up to.
   * @throws {SandboxUnavailableError} for a call that names neither a session nor upkeep, or for an account the project
   * does not list here.
   */
  private memberOf(project: string, policy: SandboxPolicy): { account: string; top: string } {
    const top = join(this.accountsRoot, SHARED_PROJECTS_FOLDER)
    const members = this.ctx.get('sync')?.projectMembers(project)
    if (policy.upkeep === true && members !== undefined && members.size > 0) {
      const identity = upkeepIdentity(project)
      this.upkeepIdentities.add(identity)
      return { account: identity, top }
    }
    // A caller that names the account, such as a terminal a member opened, runs as it; otherwise the account of the
    // session's current turn does.
    const owner = policy.account
      ?? (policy.sessionId === undefined ? undefined : this.ctx.get('agents')?.get(policy.sessionId)?.session.actor())
    if (owner === undefined || members?.has(owner) !== true || !ACCOUNT_SEGMENT.test(owner)) {
      throw new SandboxUnavailableError(policy.mode, `workspace "${join(top, project)}" is a shared project this session's account does not work on here`)
    }
    return { account: owner, top }
  }

  /**
   * Whether an account may read a folder beside its workspace: one inside its own account folder, or the folder of a
   * shared project it works on here.
   * @param account - the account the command runs for.
   * @param root - a canonical folder path.
   * @returns false for another account's folder and for a project the account is no member of.
   */
  private reads(account: string, root: string): boolean {
    const project = this.projectOf(root)
    if (project === undefined) return this.accountOf(root) === account
    return root === join(this.accountsRoot, SHARED_PROJECTS_FOLDER, project) && this.ctx.get('sync')?.projectMembers(project).has(account) === true
  }

  /** The account directory a canonical path lies inside, or undefined outside the accounts root. */
  private accountOf(path: string): string | undefined {
    const rest = relative(this.accountsRoot, path)
    const account = rest.split(sep)[0] ?? ''
    if (rest === '' || isAbsolute(rest) || !ACCOUNT_SEGMENT.test(account)) return undefined
    return account
  }

  /** Fail loud unless bubblewrap can create the jail's namespaces and the launcher enforces Landlock. */
  private probe(timeoutMs: number): void {
    const verdict = probe(this.profile.launcher, { timeoutMs })
    if (verdict === 'unusable') {
      throw new Error(`sandbox-jail: the Landlock launcher "${this.profile.launcher}" cannot enforce on this kernel`)
    }
    const result = spawnSync(this.profile.bwrap, [
      '--unshare-user', '--unshare-net', '--unshare-pid', '--disable-userns', '--die-with-parent',
      '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib', '--', '/usr/bin/true',
    ], { encoding: 'utf8', timeout: timeoutMs })
    if (result.status !== 0) {
      throw new Error(
        `sandbox-jail: bubblewrap "${this.profile.bwrap}" cannot create the jail: ${result.error?.message ?? result.stderr.trim()}. `
        + 'On Ubuntu, an AppArmor profile must allow it user namespaces.',
      )
    }
  }
}

/**
 * The numeric id of a group from `/etc/group`.
 * @param name - the group's name.
 * @returns its gid.
 * @throws when no such group exists.
 */
function groupId(name: string): number {
  for (const line of readFileSync('/etc/group', 'utf8').split('\n')) {
    const [group, , gid] = line.split(':')
    if (group === name && gid !== undefined) return Number(gid)
  }
  throw new Error(`sandbox-jail: commandUser.group "${name}" is not a group on this Host`)
}

/**
 * Quote one argument for a POSIX shell.
 * @param value - the argument.
 * @returns the single-quoted form.
 */
function shellQuote(value: string): string {
  return '\'' + value.replaceAll('\'', '\'\\\'\'') + '\''
}

export default JailSandboxProvider
