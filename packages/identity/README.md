---
description: "The identity package group: the authenticated-user seam every subsystem reads to learn who is acting, and the Aeven-account authority that registers into it."
kind: "package-group"
---

# identity/ — shared identity

English | [中文](README.zh.md)

## Summary

The identity group answers who is acting on a request. A subsystem that needs the acting user reads one service, `ctx.identityUsers`, and never handles a cookie, bearer token, or expiry; an authority package that knows a real credential registers into that service. Without an authority the service recognizes nobody, so a stock harness stays single-user and unauthenticated. This page maps the group; the package READMEs and the [identity subsystem page](../../docs/subsystems/identity.md) own the details.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

<a id="packages"></a>
## Packages

| Package | Role |
|---|---|
| [`user`](user/README.md) | Owns `ctx.identityUsers`, the one service a subsystem reads to learn who is acting, and the resolver contract an authority registers into |
| [`user-aeven`](user-aeven/README.md) | Makes an Aeven account the credential, verifying the access bearer and refresh cookie locally against the API's own signing secrets |

<a id="related-documentation"></a>
## Related documentation

- [Identity subsystem](../../docs/subsystems/identity.md) — the resolver contract, what an authority is given, and the request fence that consumes it.

<a id="dev-note"></a>
## Dev Note

None.
