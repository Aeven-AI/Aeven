# Agent Note: An app a Claude Code chat makes opens, lists and asks like any other

Status: implemented

English | [中文](2026-12-05-claude-code-chats-make-apps-like-aeven-models.zh.md)

## Problem

On 2026-12-05 the owner asked a chat in the Aeven repository's project, on Claude Opus, for a tiny React app. Claude models run through Claude Code on the desktop. The run went wrong in four ways.

- Claude Code put the app in a sibling of the repository, outside every folder the chat writes in without asking, so each `Read` and `Write` there raised an approval: five in one turn.
- It tried to show the app with `preview_navigate`, which opens web addresses, and gave up. The web-apps skill said "open its `index.html`" without naming a tool, and the bridge server's instructions named only the browser.
- The chat's produced-files row was empty. The `turnDeliverables` fold read Aeven's `write`, `edit` and `str_replace_editor`; a Claude Code chat logs `Write`, `Edit` and `MultiEdit`.
- The Created page showed no card. The app-page candidates of [the scaffolded-apps note](2026-12-05-created-lists-scaffolded-apps.md) required a `bash` or `pwsh` call and a file inside the working directory; this run had `Bash` and a folder outside it.

## Decision

- **Produced files.** `mutationCalls` reads Claude Code's `Write`, `Edit` and `MultiEdit` as the Aeven tool with the same arguments, and `settledMutation` reads `File created` in a `Write` result as a create. The chat's file row and the Created page share this fold, so both gain the files.
- **App candidates.** `Bash` counts as a shell whose command can start a project, `Write` supplies a page's title, and a file changed outside the working directory names the `index.html` of its four nearest folders. The on-disk confirmation is unchanged, so an unrelated ancestor folder is dropped there.
- **Folders without approvals.** `ClaudeCodeRuntime` passes the sandbox policy's additional writable roots to the CLI as `additionalDirectories` under `workspace-write`. The account's Aeven folder is one of them, so Claude Code works there as Aeven's own tools already do.
- **Where the app goes and how it opens.** The web-apps skill says to make the app in the session workspace, or in the Aeven folder when the workspace holds another project's code, and to show it with `sidebar_files` action `open`. The bridge instructions name `sidebar_files`.

## Alternatives considered

- **Declare the files from the mirror tool's result metadata.** `producedFiles` entries count as declared outputs, which the Created page lists even when the Session did not create the file; every repository file Claude Code edited would become an artifact.
- **Allow every read outside the chat's folder.** Aeven's file tools follow a wider read access, but Claude Code's approval is its own; widening it past the policy's writable roots would grant more than the chat's permission preset states.
- **Walk every ancestor of an outside file.** Each candidate costs a `stat` on every list; four folders cover the depth scaffolders write sources at.

## Consequences

- A Claude Code session reads its additional directories once, when it starts. A writable root configured later applies from the chat's next session.
- An app Claude Code scaffolds and changes only through `Bash`, with no file-tool call, is still not listed.
- `CACHE_VERSION` is 14, so each Host rebuilds its Created cache once.
