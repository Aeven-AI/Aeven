---
description: "Verified download of one npm package version for packages that fetch an optional native engine on first use."
kind: "package-library"
---

# @aeven/npm-tarball

English | [中文](README.zh.md)

## Summary

`avn-npm-tarball` downloads one npm package version as its `.tgz` tarball and verifies the bytes against the SHA-512 `dist.integrity` the registry publishes for that version. Packages that leave a large native engine out of the Desktop installer, such as the Claude Code CLI and the LibreOffice engine, use it to fetch the pinned platform package the first time it is needed. It is a library that product packages import directly; a `cordis.yml` cannot load it.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

```ts
import { downloadNpmTarball } from '@aeven/npm-tarball'

await downloadNpmTarball({
  registryUrl: 'https://registry.npmjs.org',
  name: '@scope/engine-darwin-arm64',
  version: '1.2.3',
  destination: '/tmp/staging/engine.tgz',
  label: 'Engine',
})
```

The call fulfills once `destination` holds the verified tarball. It rejects when the registry answers with an error status, when the metadata lacks an HTTPS tarball URL or a `sha512-` integrity, or when the downloaded bytes do not match; a mismatched file is removed. `label` names the package in those error messages. Extraction and installation stay with the caller.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Registry metadata request, streamed download, and SHA-512 verification |
| — | No runtime invariant companion is published; this stateless utility owns no event stream or mutable runtime data, and its behavior is enforced by unit tests. |

The metadata request reads `<registry>/<encoded name>/<version>`. The tarball streams to `destination` while a SHA-512 hash reads the same chunks, so the file is never held in memory.

</details>

-----

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No resumable download** — an interrupted download starts over; callers stage into a temporary directory so a partial file never reaches the install location.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
