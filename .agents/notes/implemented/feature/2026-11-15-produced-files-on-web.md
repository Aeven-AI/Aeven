# Agent Note: Produced Files Open on Aeven Web

Status: implemented

English | [中文](2026-11-15-produced-files-on-web.zh.md)

## Problem

On chat.aeven.io a conversation runs on the user's desktop, and session sync shows it on the web. A resume built there ended on the produced-files row with `cv.pdf`, `cv.docx` and `cv.pages`, but each of them answered "not found" on the web. PDF, Word and Pages files have no Files sidebar viewer, so the row downloads them from `/api/workspace-file` on the page's own origin; the cloud Host serving chat.aeven.io confines reads to the account folder, and `/Users/…/.aeven/chats/cv/…` exists only on the Mac.

## Decision

The desktop keeps a copy of each produced file with the conversation. `avn-tool-bash` gains `copyOutputFiles`: each non-image file a command lists in `output_files` and produces is stored as a file attachment, inside the workspace or not, and its `producedFiles` entry records the attachment id and the full reference as `copy`. Nothing shows at the call and the model's result is unchanged, so the transcript and the model see what they saw before. `avn-web-app` turns it on for the `aeven` preset's `tool-bash` row; `avn-hosted-app` replaces that row's whole `config` with its own `shareOutputFiles`, and the two options refuse to load together.

Session sync already publishes every attachment an event names by `sha256:` id, and `/api/attachment-file` already serves a file reference found in a tool result's `meta`, as `show_motion` films use. The produced-files row downloads a document from that copy when the page cannot open the Host path, and from `/api/workspace-file` otherwise. A file the Files sidebar could preview, such as `deck.html`, goes to the copy too: the sidebar reports no preview for a path its Host answers `workspace-file/outside-workspace` or `workspace-file/not-found` for, instead of opening a pane that shows the error. Inline mentions in the closing prose open the same copy on a page that is not loopback; `ChatFileMentions.forClosing` receives the Session id for the copy's URL. A Turn whose commands declared `output_files` lists only those outputs in the row and the prose links, so a resume's `cv.json` stays out.

The hosted jail mounts the `aeven` preset's skills read-only, resolved through the launching CLI's packages because a bundle row's `baseUrl` is the profile's folder, so a cloud conversation can run the CV and slides exporters. Both exporters find the jail's Playwright Chromium on Linux ARM (`chrome-headless-shell-linux-arm64`), write preview pictures under `$AVN_EXPORT_PREVIEW_DIR` (the jail sets it under the account folder, where `read_image` reaches them, since a command's `/tmp` is its own), and on a computer without Pages or Keynote say that the file needs a Mac instead of printing the `.pages skipped` line the skills answer with an escalation.

A Turn whose produced files include an `.html` page shows an app card instead of the Edited and Created file cards. The card keeps the file cards' floating header, titled with the page's folder name (or the conversation folder's name for a page at its root), with the open-workspace button at the right. Below it are two pills: Details shows the file rows above the pills, and Preview opens the shallowest page in the Files sidebar, preferring `index.html`. Each file card's list scrolls sideways as one block while the icons stay put. It opens scrolled to the end, where the file names are, and fades only on the side where text is hidden. Rows, titles and padding match the chat's table and code block headers. The app card ends 16px below its pills instead of the tables' 30px.

## Alternatives considered

**Fetch on click.** The web page would ask the desktop for the file when it is clicked. Nothing is uploaded until then, but it works only while the desktop is online and needs a request channel between Hosts that does not exist; the user chose the synced copy.

**Turn on `shareOutputFiles` on the desktop.** It refuses declared paths outside the workspace, which on the desktop include a user's own folders, and it shows every file at the call and tells the model about it.

**Grey panel or title-side folder button for the app card.** Both were tried and rejected: the card stays on the chat surface and keeps the same header as the file cards and the table and code block headers.

**Ellipsis or a fade on each row.** An ellipsis hides the file name, which is the part that tells files apart. A sticky fade on each row pinned on every row, scrolled or not, so the list fades as one block instead.

## Consequences

Each produced document is stored twice on the desktop and uploaded to the relay once, within the per-call (10 files, 100 MiB) and per-conversation (500 MiB) caps, which now count copies. Images keep no copy, because the image route does not search result metadata. Windows desktops run `tool-pwsh`, which has no `output_files` copy.

## Verification

`tsc` passes for `tool-bash` and `ui-deliverables`; `produced-files.client.spec.tsx` covers the app card's title, Details, Preview and folder button.
