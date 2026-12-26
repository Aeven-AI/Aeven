# Agent Note: SSH leaves a cloud jail through the egress proxy

Status: implemented

English | [中文](2026-12-26-ssh-leaves-a-cloud-jail-through-the-egress-proxy.zh.md)

## Problem

A chat on Æven Cloud runs its terminal and commands in a jail without a network of its own; the egress proxy opened tunnels to host names on port 443 only, and the jail's `ssh` had no way to the relay. The product owner asked to use `ssh` from the web terminal, and for it to be secure.

## Decision

The proxy's `ports` gain 22 in the hosted profile, and a new `addressPorts` lists the ports on which a tunnel may name a public IP address, because a server reached over SSH often has no name. An address passes the same internal-range check as a resolved name, and is refused when an exactly named `deny` host resolves to it at that moment, so `github.com` stays out of reach over SSH by name and by its own addresses. `host/ssh_config`, linked at `/etc/ssh/ssh_config` in the jail, sets a `ProxyCommand` that opens the tunnel through the relay with OpenBSD netcat, a keep-alive under the proxy's idle time, and key and known-hosts paths under `HOME`, since OpenSSH otherwise takes the home folder from the password file. The first connection makes `HOME/.ssh`. The account's connection, rate, and daily byte limits apply to SSH as to every tunnel.

## Alternatives considered

- **Accept addresses on every port.** Rejected: on 443 an address passes `deny` and reaches GitHub with a credential a command supplies, which the Git and API routes exist to prevent.
- **A wrapper named `ssh` first on `PATH`.** Rejected: `scp`, `sftp`, and Git start `/usr/bin/ssh` by path or by their own lookup, and one client configuration file covers all of them.
- **Keys in an account-wide folder.** Deferred: a jail mounts the workspace and no account-wide writable folder, and a shared project's `HOME` is the jail's private `/tmp`, so keys there last one command.

## Consequences

A `*.suffix` entry of `deny`, and an address a denied host answers from in another region, are not recognized on an address port. `install-egress.sh` installs the configuration file and makes sure `openssh-client` and `netcat-openbsd` exist; a deployed Host needs it rerun. The model's sandbox note names SSH. Proven in a network-less bubblewrap jail on Ubuntu 24.04: by name, by address, remembered server key, a key from `HOME/.ssh` offered, and the refusals.
