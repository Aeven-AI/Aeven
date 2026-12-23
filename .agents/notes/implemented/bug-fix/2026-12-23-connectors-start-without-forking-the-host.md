# Agent Note: Connectors start without forking the Host

Status: implemented

English | [中文](2026-12-23-connectors-start-without-forking-the-host.zh.md)

## Problem

The hosted Host kept logging `event loop held` for 250 to 535 ms after long chats and the chat list had been cut into steps, often as a conversation started a turn. A CPU profile of the live 2.8 GB Host showed what a turn starts: every local connector (Google, Discord, Microsoft) is a program of its own, and the MCP SDK's stdio transport forks the Host for each. One start held the event loop for about 57 ms: 28 ms copying page tables, then 29 ms until the new program ran. A conversation connects all its accounts together, so the starts follow each other without a pause; in a test conversation the first two of four held it for 115 ms without a pause. The jail's repair of written files after a turn forked the Host the same way. Commands that already went through [`@aeven/subprocess-executor`](../../../../packages/subprocess/subprocess-executor/README.md) took 1 to 3 ms in the same profile.

## Decision

`@aeven/mcp-client` has a stdio option, `managedProcess`, that starts the server through `ctx.subprocess` over a transport of its own, `ManagedStdioTransport`. Account connectors set it. The jail's repair also starts through `ctx.subprocess`. The hosted pool holds 16 launchers instead of 8, because several conversations can open together and a start that finds no launcher ready forks the Host.

Connectors receive tokens in their environment, and a launcher used to pass every variable as an argument of `env`, where other local users could read it for a moment. The launcher now exports variables with credential-shaped names from the shell and passes only the others as arguments.

## Alternatives considered

**Starting connectors one after another with pauses** was rejected: each start would still hold the event loop for 57 ms, and the first step would wait longer. **Making every stdio server managed** was rejected: a composition whose subprocess provider runs programs elsewhere, such as E2B, would move servers configured for the Host's machine. **Sharing one connector process between conversations** would save memory as well, but changes who owns a process that holds one account's token; it is not needed to stop the freezes.

## Consequences

Closing a connector ends its whole process tree, not only its direct child. A connector mounted without a subprocess provider fails with a message that names the option. Connectors are children of the executor's helper on the hosted machine, so a process listing no longer shows them under the Host.
