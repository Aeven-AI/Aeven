---
description: "Per-account process jail for operators running a Linux Host that serves many accounts: what a confined command can see, the limits it runs under, and the host setup it needs."
kind: "package-reference"
---

# @aeven/sandbox-jail

English | [中文](README.zh.md)

## Summary

`avn-sandbox-jail` provides the `ctx.sandbox` backend for a Linux Host that runs the commands of many accounts, such as hosted Aeven Web. Every confined command runs under bubblewrap in fresh user, mount, PID, IPC, UTS, cgroup, and network namespaces. It sees the configured read-only system paths, the calling account's own folder, and a private `/tmp` and `/dev/shm`, and it has no network of its own; with `egress` configured, commands reach the listed hosts through one proxy that bounds every account. The Landlock launcher confines the same view again, and the command joins its account's cgroup, which caps its CPU, memory, and process count. A policy's `additionalReadableRoots`, the other workspace folders of the session's owner, are mounted read-only beside the workspace when they lie inside the same account folder or are the folder of a shared project the account works on here; a folder that is gone when the command starts is left out. A shared project's folder, `<accountsRoot>/.projects/<project id>`, is a workspace root for a session whose account works on that project on this Host. A workspace root outside the accounts root, one that spans two accounts, or a project folder of a project the session's account does not work on here fails closed with `SANDBOX_UNAVAILABLE`, so a command never runs outside an account's jail.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount this provider in place of [`avn-sandbox-local`](../sandbox-local/README.md) when one Host runs commands for people who must not reach one another's files or the Host's own data. The [hosted bundle](../../bundle/hosted-app/README.md) mounts it when `AVN_HOSTED_SANDBOX=1`, together with the managed account folders of [`avn-working-directory`](../../session/working-directory/README.md) and a `workspace-write` ceiling on [`avn-sandbox-policy`](../sandbox-policy/README.md).

### When to choose it

Choose it for a multi-account Linux Host. Choose `avn-sandbox-local` for a person's own computer: its profiles keep the whole disk readable and the network open, which suits one owner and is unsafe for many.

### Minimal configuration

```yaml
- id: sandbox-jail
  name: '@aeven/sandbox-jail'
  config:
    accountsRoot: /srv/aeven/sandbox/accounts
    cgroup:
      root: /sys/fs/cgroup/system.slice/aeven-hosted.service
      total: { memoryMax: 32G, pidsMax: '4096', cpuMax: 1200000 100000, cpuWeight: '100' }
      account: { memoryMax: 2G, pidsMax: '256', cpuMax: 200000 100000, cpuWeight: '100' }
```

| Field | Default | Meaning |
|---|---|---|
| `accountsRoot` | required | Directory whose direct children are account folders; every workspace root must lie inside one |
| `bwrap` | `/usr/bin/bwrap` | Host path of bubblewrap |
| `launcher` | the npm launcher | Host path of the Landlock launcher |
| `readOnlyPaths` | `/usr` and a minimal `/etc` set | Host paths mounted read-only at the same path; missing paths are skipped |
| `symlinks` | `/bin`, `/sbin`, `/lib`, `/lib64` into `/usr` | Symlinks created in the jail root |
| `env` | `PATH`, `LANG`, `TMPDIR`, one BLAS thread, headless matplotlib | The complete environment of confined commands; `HOME` is the workspace folder, or the jail's private `/tmp` in a shared project's folder so one member's settings and history stay out of the others' reach, and Git trusts every repository the jail mounts (`safe.directory=*`), because owners outside the jail show as `nobody` |
| `tmpSizeMb` | `512` | Size bound of each of `/tmp` and `/dev/shm` |
| `cgroup` | none | Delegated cgroup directory plus combined and per-account limits; an optional `ioMax` in either limits disk I/O, and an optional `memoryHigh` slows a group before `memoryMax` ends it |
| `quotaCommand` | none | Argv that limits the account folder's disk use, run with the limit in KiB, the limit in files, and the folder appended in a command's own launch step until `quotaRecord` lists the account with that limit; a failure refuses that command |
| `quotaRecord` | none | File the quota helper lists limited accounts in, each with its limit; omitted, every command runs the quota step |
| `diskLimit` | none | `{ kib, files }` given to an account folder the record does not list yet when no `sandbox-jail/disk-limit` listener answers for the account; required with `quotaCommand` |
| `unlimitedAccounts` | `[]` | Account folder names whose cgroup gets the combined `total` limits and to which the egress proxy applies only its combined bounds, such as the operator's own account; the jail and the disk quota still apply |
| `modelNote` | none | System-prompt text describing what commands can use |
| `seccompFilter` | none | Host path of a BPF system-call filter bubblewrap installs; a missing file fails startup |
| `sessionAttachments` | `false` | Mount the attachments the conversation's user messages and tool results reference, read-only at their store paths |
| `sessionSkillResources` | — | `{ maxFiles, maxBytes }`: mount the files below the resource directories the conversation's own `skill` results and skill invocations recorded, read-only at those paths, keeping a file executable when its owner may execute it; files past either bound are not mounted. Omitted, none are |
| `commandUser` | none | `exec`, `group`, and `accountsPath` that run confined commands and the zygote as a separate sandbox user |
| `egress` | none | Network access for confined commands: the proxy's `node`, `script`, `relay`, `socketDir`, optional `exec` helper that runs it as its own user, the relay `port`, the `allow` host list (`*` for every host), the `deny` hosts refused even then, `ports`, and the `addressPorts` among them on which a public IP address may stand for a host name (default none), the `gitHosts` whose Git requests carry the account's credential, the optional read-only `githubApi: { requestsPerHour }` route, per-account and combined connection and byte bounds, timeouts, and the proxy's cgroup `limits`; needs `cgroup` |
| `pythonZygote` | none | `python`, `script`, `preload`, `socketDir`, and cgroup `limits` of a preloaded Python interpreter that runs jailed `python3` commands; needs `cgroup` and `seccompFilter` |
| `usageIntervalMs` | `60000` | Milliseconds between `sandbox-jail/usage` reports of each account's CPU time; read only with `cgroup` |

The generated [configuration catalog](../../../docs/config-catalog.md#aevensandbox-jail) is the exhaustive source for every accepted field and its JSDoc.

### Host setup

Each step runs once per machine, as root unless noted.

1. Install bubblewrap: `apt-get install bubblewrap musl-tools`.
2. Ubuntu restricts unprivileged user namespaces. Allow them for bubblewrap only, with `/etc/apparmor.d/bwrap`, then load it with `apparmor_parser -r /etc/apparmor.d/bwrap`:

   ```text
   abi <abi/4.0>,
   include <tunables/global>

   profile bwrap /usr/bin/bwrap flags=(unconfined) {
     userns,

     include if exists <local/bwrap>
   }
   ```

3. Build the Landlock launcher in the deployed checkout, as the Host's user: `pnpm --dir native/landlock-run run build:native`.
4. Run the Host in a systemd unit with `Delegate=yes`, `DelegateSubgroup=host` and `KillMode=mixed` ([`host/systemd-dropin.conf`](host/systemd-dropin.conf)). systemd starts the Host in `<unit>/host`, and this provider creates `<unit>/jail/acct-<account>` beside it. `KillMode=mixed` sends a stop's SIGTERM to the Host alone, which stops its helpers and jailed commands itself; with the default, the helpers end first and the Host starts them again until systemd kills the unit. Run it as a dedicated user, such as `aeven-hosted`, that has no sudo rights beyond the quota helper ([`host/systemd-user.conf`](host/systemd-user.conf), [`host/sudoers`](host/sudoers)), so a compromised Host process is not root. Set `AVN_HOME` in the unit to the Aeven home the Host used before, owned by that user, because it defaults to `~/.aeven` and changing the user would otherwise move every conversation, attachment, and account folder.
5. Put `accountsRoot` on its own ext4 filesystem with project quotas, such as a loop image created with `mkfs.ext4 -O quota,project` and mounted `loop,prjquota,nosuid,nodev`, so commands cannot fill the Host's disk. A root-owned helper reached through `sudo -n` as `quotaCommand` gives each account folder a project id (`chattr -R +P -p <id>`) and a limit (`setquota -P`); a jailed process cannot change a project id. A `sandbox-jail/disk-limit` listener, such as [`avn-cloud-meter`](../../host/cloud-meter/README.md) with the account's plan storage, sets each account's limit: the next command after its answer changes applies it, and an account the listener has not answered for keeps the limit it has.
6. Write the system-call filter with [`host/seccomp-filter.c`](host/seccomp-filter.c) (`apt-get install libseccomp-dev`, then `cc -O2 -o seccomp-filter seccomp-filter.c -lseccomp`) and name its output in `seccompFilter`. Rerun it after updating the source, then restart the Host; running commands keep the filter they started with.
7. Install the read-only programs and libraries commands may use under a path listed in `readOnlyPaths`, such as a Python virtual environment and a Node `node_modules` directory under `/opt/aeven-sandbox`. Precompile Python bytecode with `python3 -m compileall`, because the jail cannot write `.pyc` files and pandas then imports five times slower.
8. For animation and video, run [`host/install-motion.sh`](host/install-motion.sh) as root. It installs a headless Chromium (`playwright-core`), GSAP, HyperFrames' producer, and open-licensed fonts (Google Sans Flex and other Google Fonts families under the SIL Open Font License, plus Noto for every script, CJK, and colour emoji), and puts `render-motion` in the image's `bin`. `render-motion page.html film.mp4` renders a HyperFrames composition with HyperFrames' producer, which keeps its audio tracks and video clips and reads media the page names by relative path from the working directory; any other page it steps frame by frame through its GSAP timeline or its `window.seek(seconds)` and encodes the frames with ffmpeg's libx264; a page of `-` is read from stdin, and `--stills` with `--json` returns evenly spaced frames and the film's facts as one JSON line, which [`avn-motion-sandbox`](../../motion/motion-sandbox/README.md) reads. Rerun the script after updating `render-motion`; it serves CDN GSAP requests from the installed copy and fails every other request. List `/var/cache/fontconfig` in `readOnlyPaths` and set `PLAYWRIGHT_BROWSERS_PATH` in `env`.
9. For fast Python, run [`host/install-python-zygote.sh`](host/install-python-zygote.sh) as root, put `/opt/aeven-sandbox/shim` first on `PATH` in `env`, and set `pythonZygote`. The script builds a static `python3` and `python` shim into `<image>/shim` and installs `python-zygote.py` beside it, which `script` names; rerun it after updating either file. The provider starts one interpreter, outside every jail in `<root>/zygote`, that imports `preload` once; the shim hands it each `python3` call through the socket each jail mounts at `/run/aeven/zygote`. For each call it forks, identifies the caller by the socket's peer pidfd, moves into the caller's account group, joins the caller's namespaces, drops every capability, installs the launcher's Landlock rules for the caller's writable mounts and the jail's system-call filter, and runs the program with the caller's descriptors, directory, environment, and umask. `import pandas, matplotlib.pyplot` then takes about 30 ms instead of 0.9 s. A call the zygote cannot reproduce exactly, such as an interactive session, an unusual flag, a changed `PYTHON*`, locale, thread-count, or Matplotlib variable, or `-c` code that names no preloaded module, runs the image's interpreter instead, as does every call while the zygote is down. So does a connection beyond eight waiting for their request from one account or 256 in all, so an account that floods the socket slows only its own calls. A zygote that ends restarts after a second; after five ends within a minute, the next restart waits five minutes.
10. To run commands as a user apart from the Host's, run [`host/install-sandbox-user.sh`](host/install-sandbox-user.sh) `<accountsRoot>` as root, require both accounts mounts in the Host's unit ([`host/systemd-dropin.conf`](host/systemd-dropin.conf)), set `commandUser`, and restart the Host. The script creates `aeven-sandbox` and adds the Host's user to its group. It builds [`host/sandbox-exec.c`](host/sandbox-exec.c) into `/usr/local/libexec/aeven-sandbox-exec`, which only the Host's group may execute and which holds only `cap_setuid` and `cap_setgid`. It also gives both users ACLs on every account folder and on what either creates there, mounts the accounts root a second time at `/srv/aeven-accounts` (traversable, not listable, by the sandbox user), and creates the zygote's socket directory `/var/lib/aeven-zygote`. Each launch then switches to the sandbox user just before bubblewrap. bubblewrap mounts the account's folders from the second mount, and attachments are copied in from descriptors the Host opens. A command that escaped its jail finds the Host's data directory closed. Switching costs about 1.6 ms per command.
11. To give commands network access, run [`host/install-egress.sh`](host/install-egress.sh) as root and set `egress`; rerun it after updating the relay or the proxy, then restart the Host. The script builds the static relay and installs the proxy into `<image>/shim`, creates the `aeven-egress` user, the helper `/usr/local/libexec/aeven-egress-exec` that switches to it, and the setgid socket directory `/var/lib/aeven-egress` its group owns, adds the Host's user to that group, adds pip to the image, and installs [`host/aeven_user_site.py`](host/aeven_user_site.py), which sends `pip install` to the caller's `~/.local` and puts that folder on the import path after the image's packages. List in `allow` only hosts whose whole content every account may read and write to; put install policy such as `PIP_ONLY_BINARY` and `npm_config_ignore_scripts` in `env`.
12. For web apps, run [`host/install-app-template.sh`](host/install-app-template.sh) `[image] [vendor-origin]` as root; rerun it after changing [`host/app-template/`](host/app-template/). It installs the template's pinned packages once with `npm ci`, outside every jail, into `<image>/app-template/<version>/node_modules` and moves `current` to that version. [`host/app-template/build-vendor.mjs`](host/app-template/build-vendor.mjs) prebuilds the template's large runtime packages into `vendor/` as minified ESM files and writes their import map, which names `<vendor-origin>/<version>/` (default `https://vendor.aeven.app`), to `node_modules/.aeven/importmap.json`; serve `vendor/` there as immutable files with `Access-Control-Allow-Origin: *`, since pages load them as cross-origin modules. The script puts `aeven-new-app`, `aeven-build`, and [`host/package-manager-guard.sh`](host/package-manager-guard.sh) as `npm` and `pnpm` in the image's `bin`. `aeven-new-app <folder>` copies the template's project and links its `node_modules` to the version `current` names; `aeven-build` runs `vite build` with Node directly and has Node load `vite.config.ts` itself (`--configLoader native`), because Vite's default loader writes a temporary file into the read-only shared `node_modules`. In a folder with a `package.json` and no `node_modules`, such as an app copied from another account, `aeven-build` first links the newest installed version whose `project/package.json` declares exactly the app's `dependencies` and `devDependencies`, and refuses when none does; and the project's `vite.config.ts` leaves the prebuilt packages out of the bundle and writes the import map into `index.html`, so a build of the starting app takes about 0.3 s of CPU and 180 MB. The guard refuses an install into such an app, which npm would otherwise do by replacing the link with a copy of every package, and passes every other call to the real package manager. The [Agent Note](../../../.agents/notes/proposed/feature/2026-12-03-hosted-apps-build-in-the-jail.md) records the measurements.
13. For phone apps, run [`host/install-phone-template.sh`](host/install-phone-template.sh) `[image] [android]` as root after step 12; rerun it after changing the web-apps skill's [Expo template](../../preset/agent-presets/presets/aeven/skills/web-apps/templates/expo/), which it installs the same way into `<image>/phone-template/<version>`, with the version named after the template's content. `aeven-new-app --phone <folder>` copies that project and links its packages, and refuses while no phone template is installed. `aeven-build` builds such an app's browser version with `expo export`, with two workers and with the bundler's cache in the app's own `.cache/expo`, which file sync leaves out, since `/tmp` is empty in every command: the first build of the starting app takes about 6 s, 19 s of CPU and 850 MB, and the next one about 1 s. `aeven-build --android <file.apk>` makes the app into an Android file instead, with Node.js alone: it bundles the app's code and puts it, with the app's name, icon, identifier and link scheme, into an Android app built before ([`host/make-android-app.mjs`](host/make-android-app.mjs)). The icon goes in at every size, and as the two layers a newer phone cuts its own outline out of. An installed app opens on one link scheme; of several in `app.json` it is the one that starts with `aeven-`, which sign-in returns to. That app holds the template's packages and is built by [`host/build-android-base.mjs`](host/build-android-base.mjs) on a computer with the Android SDK and Java, since Google's build tools do not run on ARM Linux; copy its output folder to the Host and name it as `[android]`, and build it again when the template's packages change, which the script checks. An app with other packages, or an image without that app, ends with status 3.

### Failures and recovery

Startup fails loud when the launcher cannot enforce Landlock, when bubblewrap cannot create the jail's namespaces (the AppArmor profile is missing), or when the cgroup directory is not delegated. A call whose workspace root is outside one account folder throws `SANDBOX_UNAVAILABLE`. A call whose account a `sandbox-jail/admit` listener refuses also throws `SANDBOX_UNAVAILABLE`, with that listener's reason as its message. A command that writes outside its folder, `/tmp`, or `/dev/shm` fails with `Read-only file system` or `Permission denied`, which the bash tool reports as a sandbox denial.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: config, startup probes, account check, per-call wrap |
| [`src/profile.ts`](src/profile.ts) | bwrap mounts and Landlock grants for one call |
| [`src/cgroup.ts`](src/cgroup.ts) | Combined and per-account cgroups under the delegated directory |
| [`src/zygote.ts`](src/zygote.ts) | The Python zygote's process, started in its own group |
| [`src/egress.ts`](src/egress.ts) | The egress proxy's process, its connection tokens and questions, and the relay's argv and environment |
| [`src/git-credentials.ts`](src/git-credentials.ts) | `ctx.sandboxGitCredentials`: the sources of the Git credentials the proxy sends |
| [`src/supervised.ts`](src/supervised.ts) | Restart with cooldown for both helper processes |
| — | No runtime invariant companion is published; the provider holds no event sequence or mutable relation that a second observation could contradict. |

### One call

`confine()` canonicalizes the workspace root, takes the account from its first path component under `accountsRoot`, and builds `bwrap … -- /run/aeven/landlock-run … -- <argv>`. With cgroups configured, a `/bin/sh` step first moves itself into the account's group and then `exec`s bubblewrap, so the jail and everything it starts are counted there. A failed move exits 125 with a `sandbox-jail:` line, which consumers classify as a runner failure.

For a root under `.projects/<project id>`, the account is the one the calling session's turn acts for (`Session.actor`, through `ctx.agents`: the member who started the turn), and `ctx.sync.projectMembers(projectId)` must list it: a call without a session or for an account the project does not list fails closed. The Host's own work there, such as Git sync, sets `upkeep` in its policy and runs as the project instead, while any account here syncs it: in a cgroup and under an egress identity of the project's own, for which no source holds a credential, without an admission check, and with CPU time that `sandbox-jail/usage` does not report. A member listed with `read` access gets the folder bound read-only and no extra writable roots; extra roots of a project call stay inside the project's folder. The command still joins the account's cgroup and egress identity, and the account's admission applies.

bubblewrap starts each call in a new session, so a command cannot inject input into a terminal it shares with the Host. A call whose policy sets `ownTerminal` runs on a terminal allocated for it alone, such as a sidebar terminal's shell; it keeps that terminal as its controlling terminal, so Ctrl-C and Ctrl-Z signal its foreground job and the shell has job control, and the terminal reaches only the jailed shell itself.

Before it wraps the call, `confine()` dispatches the synchronous `sandbox-jail/admit` bail event with the account; a returned reason refuses the call. With cgroups configured, the provider reads `usage_usec` from `cpu.stat` of every account group it created in this Host lifetime every `usageIntervalMs`, and once more when it stops, and emits `sandbox-jail/usage` with the CPU seconds an account used since its previous report. It emits the same report at once when another plugin emits `sandbox-jail/report-usage`. [`@aeven/cloud-meter`](../../host/cloud-meter/README.md) listens to the first two and emits the third.

### Host files

[`host/`](host/) holds what the setup steps install: the AppArmor profile, the systemd drop-ins for delegation and the Host's user, the quota helper with its sudoers rule, the system-call filter source, the motion installer with `render-motion`, the Python zygote (`python-zygote.py`, which documents its protocol), its shim source, and the shim's installer, the sandbox user's installer with the helper that switches to it, and the app template with its installer, its commands, and the package-manager guard. The quota helper reads the accounts root from the root-owned `/etc/aeven-sandbox/accounts-root`, so a caller cannot choose the tree it limits.

### Two barriers

bubblewrap builds a root holding only the listed paths, so other accounts' folders and the Host's files do not exist in the jail. Inside it, Landlock grants read access beneath that root and write access only to the account folder, `/tmp`, `/dev/shm`, and `/dev/null`. A path reached through a mount-namespace escape is outside the granted hierarchy and stays denied. `--disable-userns` stops the command creating further user namespaces, and the network namespace has only a loopback interface.

### Egress

A jail keeps its empty network namespace. With `egress`, each command starts behind `aeven-egress-relay`, which listens on the configured loopback port inside the jail, detaches, and executes the command; the proxy variables in the command's environment name that port. The relay copies each connection to its account's own proxy socket: each account has a subdirectory of `socketDir`, mounted read-only at `/run/aeven/egress` in that account's jails only, where the proxy listens once the provider names the account. The socket a connection arrives on decides its account, and each socket holds at most twice the account's connection bound, identified or not, so one account cannot exhaust the proxy for others; a connection that sends nothing for two seconds is closed. Each connection opens with one line carrying the account, the conversation, and their token, an HMAC of both under a key the provider holds for its lifetime. A command can read its own token and gains only its own account's access.

The proxy serves `CONNECT` to a host on `allow`, where `*` stands for every host, that is not on `deny`, and a port in `ports`. The host is a fully qualified DNS name of at least two labels without a trailing dot; an IP address, a single label, or a name with a trailing dot is refused, so `deny` cannot be passed by another spelling of a listed host. On a port in `addressPorts`, such as 22 for SSH to a server without a name, the host may be a public IP address; an internal address is refused there too, and so is an address that an exactly named `deny` host resolves to at that moment. A `*.suffix` entry of `deny` and an address its host answers from elsewhere are not recognized by address, which is why HTTPS takes no addresses. [`host/ssh_config`](host/ssh_config), which `install-egress.sh` installs and the `symlinks` entry `/etc/ssh/ssh_config` names, sends `ssh`, `scp`, `sftp`, and Git over SSH through the relay and keeps keys and known hosts in `.ssh` under `HOME`. It resolves the name itself, refuses loopback, private, link-local, and other internal addresses, and connects to the address it checked, so no name reaches the Host's own services. It bounds each account's open connections, bytes per second, and bytes per UTC day, and all accounts' connections and bytes per second together. A request beyond a connection bound waits up to `connectTimeoutMs` for a slot to free, so one large install slows its account's other commands instead of failing them; a refusal is an HTTP response naming the reason. It runs in `<root>/jail/egress` under its own limits, as its own user when `exec` names a helper that switches to one, so a command that escapes its jail holds no access to it or the credentials it carries. The relay holds about 0.3 MB while a command runs and ends with the jail.

For each host in `gitHosts`, `git` inside a jail rewrites `https://<host>/` URLs to the proxy's Git route, which forwards Git's smart HTTP requests over TLS under the same address check and byte bounds. The proxy asks the provider for the account's credential, and the provider consults the sources registered on `ctx.sandboxGitCredentials`; [`avn-host-account-integrations`](../../host/account-integrations/README.md) registers the account's connected GitHub account. The credential travels from the provider to the proxy and on to the Git host, never into a jail; an account without one reaches public repositories only. Before forwarding a push the proxy reads its ref updates. A push waits while the provider asks for approval in the conversation whose command pushed, and is answered `403` unless the user allows it, when it is that conversation's first push to the repository, or when it touches `main`, `master`, or the repository's default branch, which the proxy reads from the GitHub API, a ref outside `refs/heads/` such as a tag, or deletes a ref. After one approval, later pushes of other branches to that repository from the same conversation pass. A URL that carries its own credentials is not rewritten and takes an ordinary tunnel, which reaches the host only when `allow` lists it and `deny` does not; leaving the Git host off `allow`, or putting it on `deny` beside `allow: ['*']`, keeps a command from pushing with credentials of its own.

With `githubApi`, the proxy also serves the GitHub API read only. `install-egress.sh` installs `gh` and a `gh` shim first on the jail's `PATH`, which sets `GH_HOST=github.localhost` and a placeholder token, so `gh` sends plain HTTP for `api.github.localhost` through the relay. The proxy forwards it to `https://api.github.com/` under the same address check and bounds, with the account's `github.com` credential in place of the placeholder, so the credential never enters a jail. Only REST `GET` and `HEAD` and a `POST /graphql` whose document holds nothing but queries and fragments pass. The document is tokenized by the GraphQL lexical grammar and refused on any token outside it, so a comment, block string, comma, byte order mark, or fragment cannot hide a mutation. Every other method, a mutation, a subscription, `GET /graphql`, and a compressed or oversized GraphQL body are answered `403`, `413`, or `415`. Each account makes at most `requestsPerHour` requests per clock hour, leaving the rest of its GitHub rate limit to its connector tools, and an account without a GitHub connection is answered `401`. Changes to GitHub stay on the approval paths: the connector tools, and the push approval above.

### cgroups

`<root>/jail` caps all confined commands together, so the Host in `<root>/host` keeps its CPU share and memory. Each `acct-<account>` group caps and weights one account. Groups are created on an account's first command and removed at disposal when empty. An account group sets `memory.oom.group`, so a command that exhausts its account's memory ends with every other process of that account instead of leaving part of a pipeline running. An `ioMax` on either limits writes `io.max` for the whole disk holding `accountsRoot` (a partition resolves to its disk) and enables the `io` controller; with the memory controller beside it, buffered writes are charged to the account that dirtied them. Startup fails when `accountsRoot` is not on a block device.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Process sandbox subsystem](../../../docs/subsystems/sandbox.md) — modes, per-call policy, and classification dialects.
- [Hosted sandbox Agent Note](../../../.agents/notes/implemented/feature/2026-11-06-hosted-sandbox-jail.md) — why the jail is a `ctx.sandbox` backend and how it was measured.
- [Local sandbox provider](../sandbox-local/README.md) — the single-owner backend this replaces on hosted Hosts.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through [`avn-bash-sandbox`](../../shell/bash-sandbox/README.md) and [`avn-tool-bash`](../../shell/tool-bash/README.md), which render this provider's denial facts. Commands see the account folder as their working directory and home and the preinstalled programs. Without `egress` they have no network, and a failed `pip install` or download is the command's own output; with it, a request to a host outside `allow` or beyond a bound fails with the proxy's reason in the calling program's output. `modelNote` is where a deployment tells the model which hosts and installs work.

#### KV Cache effect

No direct invalidation; the named consumers own any request-prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Linux only, shared kernel** — the jail shares the Host's kernel, so a kernel privilege escalation from inside it reaches the machine. Put the Host on a machine that holds nothing beyond what it serves, or move execution to a separate machine.
- **Zygote runs share the zygote's start** — every run forked from one zygote has the same string-hash seed, its `os.getppid()` is 0, and modules imported at start-up keep the environment they read then, which is why a changed import-time variable runs the interpreter instead.
- **Without the zygote every command starts its interpreter** — a Python command then pays its imports (about 0.9 s for pandas and Matplotlib) on each call.
- **Commands spawn from the Host process** — forking a large Host costs milliseconds per command; spawning from a small executor process is deferred.
- **Managed `AVN_*` variables do not reach commands** — the jail sets the complete environment from `env`.
- **The system-call filter is a deny list** — it refuses mount, namespace, tracing, keyring, BPF, module, and handle calls, hides `io_uring` and `clone3`, and allows only Unix, IPv4, IPv6, and routing-netlink sockets; everything else stays allowed, and the namespaces, dropped capabilities, `no_new_privs`, and Landlock remain the main barriers.
- **The kernel is the Host's** — a kernel privilege escalation from a jail reaches every account and everything else on the machine. Run the Host where nothing else is kept, or move execution to a separate machine or a user-space kernel such as gVisor.
- **Allowed hosts carry data both ways** — the proxy tunnels TLS without reading it, so a command can send anything it can read to an allowed host that accepts uploads, and through the Git route it can push branches to any repository the account's credential may write once the user approved that repository in the conversation.
- **Push approval needs an open turn** — the approval is recorded in the conversation's current turn, so a gated push from a background command that outlives its turn is refused. A refused push reaches `git` as HTTP 403 without the reason.
- **The Git route serves fetch and push only** — Git LFS, the host's REST API, and compressed push requests are not forwarded with the account's credential.
- **Egress counters live in the proxy** — daily byte counts start over when the proxy or the Host restarts, and a token stays valid for the provider's lifetime.
- **Installed Python packages never replace the image's** — an account's `~/.local` follows the image's packages on the import path, pip cannot upgrade a preinstalled package, and installed packages run without bytecode files.
- **Per-user kernel limits are shared** — the kernel counts inotify instances (128 by default) and similar per-user resources for the sandbox user across every jail, so one account can use up the share of all. Raise `fs.inotify.max_user_instances` and `fs.inotify.max_user_watches` on a Host that serves many accounts.
- **One sandbox user serves every account** — with `commandUser`, the Host's data stays closed to a command that escapes its jail, but such a command still holds the sandbox user's access to account folders whose names it can find; within jails, namespaces keep accounts apart.
- **A file created without group permission is unreadable to the Host until the turn ends** — under the account folders' ACLs, a file a command creates with mode `0600`, or a folder with `0700`, gives the Host's user no access, so the Host cannot share, preview, or sync it. When a session's turn ends, a jailed command run as the sandbox user gives group read to such files and group access to such folders in the roots the turn's commands could write. Folders named `.ssh` and `.gnupg` stay closed, and so does anything a command without a session wrote.
- **Attachments are copied into each jail** — with `commandUser`, each command receives its conversation's attachments as copies in its jail's root, which costs time and memory in proportion to their size.
- **Extra writable roots stay inside the account** — a root a command can influence, such as a linked git worktree's shared directory, is left out when it lies outside the account folder.
- **Shared project folders have no disk quota** — the quota helper limits direct children of the accounts root only, so the disk use of a folder under `.projects` counts against no account.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: undecided directions and open questions. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

#### Future: preforked interpreters

Measured on the hosted machine, a preloaded pandas and matplotlib process that forks and applies Landlock per command ran a pandas command in 12 ms instead of 381 ms, at about 5 MB per concurrent command instead of 42–50 MB. It needs a per-command interpreter entry point inside the jail and is not decided.

</details>
