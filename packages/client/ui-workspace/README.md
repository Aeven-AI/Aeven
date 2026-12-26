---
description: "Shared Workspace browser and picker plugin for the avn web client: Workspace- or status-grouped session rows, add/rename/reorder, search, fork, archive, and the directory-flow picking hole."
kind: "package-reference"
---

# @aeven/client-ui-workspace

English | [中文](README.zh.md)

## Summary

`avn-client-ui-workspace` is the shared Workspace browser and picker of the avn web client: users browse Session rows grouped by Workspace or by status in the sidebar, pick a Workspace for a new session from the Session Intent hero, and manage Workspaces and Sessions with add, rename, reorder, search, fork, and archive actions; the same Workspace menu and add flow serve both surfaces. Pending user interactions surface as amber warning dots, active Schedule projections surface as non-interactive alarm markers in ordinary and search rows, and the shared sidebar projection hides subagent-origin sessions. Distinct canonical paths remain separate id-keyed Workspaces, and adding a folder goes through a directory-flow child hole that a composed picker package's client half fills.

The **Install Git?** dialog stays open while Git installs, closes when it finishes, and offers **Try again** after a failure. A Workspace whose files have two versions offers **Compare versions** in its menu, which opens a diff of each file with **Keep this computer's** and **Keep the other**. Dependencies installing after a clone read **Installing dependencies**, and a large first download on battery reads **Paused on battery**. On a Host that manages the account's storage, such as Æven Cloud, Settings → Sync → Files offers **Manage storage** below the sync switch, with a short description and an info button that explains what it lists: a dialog shows one card per kind (old file versions, installed packages and caches, and project copies the Host no longer uses) with a checkbox for the whole card, each folder by its name over the place it lies in, with project copies named by their Workspace's title, its size, and a checkbox, and **Move {size} to Trash** moves the checked ones to the trash, whose view offers **Restore**, **Delete**, and **Empty Trash** and shows when each item is deleted.

Workspace and Session rows follow the Aeven menu's full-width 40px geometry, responsive 24px/16px insets, square corners, contiguous rhythm, and transparent hover and selected states while preserving every existing status and action icon. Selecting a Session navigates to its `/c/<id>` SPA path; the address bar, browser history, and Session Controller stay synchronized.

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

Use the sidebar to browse Workspaces and their Sessions, reorder them, and start new ones; use the picker in the Session Intent hero to choose a Workspace for a new session. An open Workspace shows five non-blank Sessions by default and keeps the selected blank **New Session** as one provisional extra row until its first prompt. **Show more** reveals the hidden remainder; closing and reopening the Workspace restores this folded projection.

### Session navigation

Every selected Session has a URL-safe `/c/<id>` path, the Host's `session-` id prefix dropped on the way out and restored on the way in. An ordinary selection pushes one browser-history entry, initial baseline reconciliation replaces the launch entry, and Back or Forward reopens the Session named by the restored path. Loading a valid Session path directly selects it after the Session and Workspace baselines are ready. An unknown Session id is removed from the address bar before the existing recent-Workspace fallback runs. Every selection reveals its row, so a Session reached by address is exposed and scrolled into view exactly as a search result is. The chat owns only `/`, `/c`, and `/c/…`: on another surface's address, such as Imagine's `/i/<id>`, it reads no Session, writes no address, and Back or Forward onto it starts no New Session. In the desktop app, Back and Forward controls beside the sidebar's search control step through the same history, each disabled at its end; a browser tab keeps its own toolbar and shows neither.

### Grouping, reordering, and view options

Group by offers two presentations. **By workspace** lists one section per Workspace, with Ungrouped trailing; **By status** lists the three buckets **Needs input**, **Working**, and **Completed work** across every Workspace. Status membership derives from live Session state, so a row moves to another bucket by itself when its Agent starts working, waits on the reader, or settles, and a Session waiting on the reader leads even while its Agent still runs. Status buckets open on their rows by default, order each bucket newest first, and fold past five rows behind **Show all**; a bucket the reader folds stays folded, whatever the selection does, and its rows take no drag while the order options are absent, because activity decides the order. A provisional blank **New Session** row waits in **Needs input** until its first prompt, so a chat started in this view stays visible in it.

In the By workspace presentation, view options combine grouping with one browser-persisted Session order per account: **Manual** and **Last updated** apply there. Entering Last updated performs a complete recency sort and later user prompts or steers promote their Session once; entering Manual preserves every current position and disables later promotion. A provisional **New Session** row leads its group in both modes, and its first prompt counts as its latest update from the moment it is sent, so it stays first until another Session gets a prompt; the turn may run on another device or wait on the pre-step chain before the Host logs that prompt. Dragging edits the current order in either order mode; Manual-mode drags for real Workspaces also update the Host Session account, while Ungrouped orders remain browser-local. In a collapsed group, drag boundaries follow rendered rows and place the source before intervening hidden rows, so a drag cannot hide its source. Group order follows the same mode: both modes put plugin-managed built-in Workspaces such as **Runs** first. Last updated then puts the built-in **Chats** Workspace and ranks the rest by their newest Session, so a Workspace just added sits directly below Chats, while Manual shows the durable Workspace order a drag writes.

### Search

Collapsed search is one header action beside the view and add actions: activating it expands the field across the header. A non-blank query replaces either browsing mode with one flat result list — case-insensitive title and Workspace substring matches appear immediately, while a 250 ms debounced Host request adds ranked current-conversation content matches and snippets. Each new query aborts the preceding request; a disabled content search directs the user to Settings, while another failure reports that the search could not be completed, and both leave metadata matches visible. The list is capped at 20. Choosing a result clears and collapses search, opens the Session at its matched event, and scrolls its row into view in the configured browsing mode; Workspace browsing also expands its Workspace and the full Session list when required.

### Managing sessions

Session rows carry no actions menu: Rename, Fork session, Move to Trash and Archive session sit in the conversation's options menu (ui-conversation), and this browser owns the two dialogs that menu asks for through `requestSessionDialog`. It also owns the dialog the sidebar's Chat link asks for through `requestWorkspaceChoice`: one link per Workspace outside the managed ones, in group order, where a plain press starts the chat in that Workspace; with only the built-in Workspace the chat starts at once. The Rename dialog opens prefilled with the Session's display title; confirming an unchanged title is deliberately allowed — it pins the current automatic title against regeneration. A Session whose title is still being created — no durable title yet while it works — offers no Rename until that title lands, because there is no name to prefill and one is already on its way. Archive commits without a confirmation dialog and the row disappears from every grouping surface when the archive-set echo lands; archiving the open Session keeps it open, read-only behind the Unarchive bar. The view options' Show section toggles managed Workspaces such as Automations (on by default; off hides their group and their Sessions from both list modes) and a trailing section titled Archived conversations (off by default) that lists every archived Session newest first; its rows open read-only behind the Unarchive bar, which returns the Session to its recorded Workspace position. Fork forks at the source's last completed turn, increments the inherited persisted title on the client, and then opens the child. A Workspace row's Move to Trash and a Session's Move to Trash first open a confirmation that says the item moves to Deleted conversations, then commit through `workspace.trash` and `session.trash`: the group or row leaves every list but the Trash, a Session with a published app opens the published-app dialog instead, and moving the open Session opens a new chat in its place. The Show section's Show deleted (off by default) adds a trailing section titled Deleted conversations, above Archived conversations: trashed Workspaces as rows whose menu offers Restore and Delete forever, and trashed Sessions, most recently trashed first, that open read-only behind the Restore bar; the section row's menu offers Empty Trash, which asks first. Delete forever on a Workspace opens the confirmation that states the retention boundary; success removes the group and archives its Sessions. Delete forever on a Session, from the conversation's options menu, opens a confirmation that names the Session and states that the delete is permanent and reaches every device; the dialog stays open while the Host erases the Session through `session.delete`, and deleting the current Session opens a new chat in its place. A Workspace row shows its menu button, three vertical dots, while the pointer is on it; on a screen without hover an open Workspace shows it and a closed one does not. The menu's first entry, **New chat**, starts a New Session in that Workspace; a managed Workspace has no such entry.

### Pending interactions

Session rows render the runtime's live `pendingInteraction` classification: approvals report **Waiting for approval**, plan reviews report **Plan awaiting review**, and ordinary questions report **Waiting for answer**. Every pending interaction uses an amber warning dot that takes precedence over the running indicator.

Files sync on their own, so a Workspace row never carries a file status mark. The row's menu ends, below the Workspace actions, with one line in the item type size that reads the files' status on this device: **Syncing files** with the first download's percentage at the right edge, **Installing Git**, **Waiting for connection**, or a short failure reason such as **No access to the repository**; a disk too full for the files is told only in Settings → Sync → Files. A repository that waits for Git opens one **Install Git?** dialog per window, whose **Install** asks the Host to install Git and try again; **Not now** leaves an **Install Git** item at the bottom of the menu.

In a Workspace linked to a shared project (`WorkspaceView.shared`), the Workspace menu's **New chat** entry opens the **New chat** dialog, which asks for a **Private chat**, which only the reader sees and is created with `private: true`, or a **Shared chat**, which the project's members share. In such a Workspace, New Session reuses only a blank chat this window created with the same choice, because the Workspace also lists the other members' blank chats.

The conversation menu's **Share chat…** asks for the `share` dialog, which this browser opens as the Work together dialog titled Share chat: inviting the first person calls `projectOffer.shareChat`, which moves the chat into its own project under a new id, and the browser opens that id. A chat the Session list marks `shared` belongs to a project and gets no **Move to workspace** targets. The Work together dialog lists the project's members first, each with the role (owner, admin or member) and removal the reader's role allows: the owner and admins manage admins and members, and nobody manages the owner, then the pending invitations the owner and admins see, each with **Cancel invitation** when the reader's role manages the invited role, and the invitation field last, which sends an open invitation again when its address is entered once more; removing a member or leaving asks first and says that the messages the person sent stay. The browser reads the project of each shared Workspace ahead, and keeps the last answer for each Workspace and chat, so the dialog opens with its final rows and reads the project again while it shows; a first opening waits for the read before it shows. The role controls are text without a pill behind them. While a Workspace or chat is not shared yet, the dialog lists the reader alone, as the owner they become with the first invitation. While a Workspace is not shared yet and holds chats of the reader's, the dialog lists them, except archived ones and those in the Trash, under **Also share the chats already in this project**, none ticked, as Send a copy lists its transcripts: the heading's box ticks or clears them all, and the list scrolls past about six rows. The first invitation also makes the ticked chats the project's in place under new ids, and the chat open stays open. The owner of a shared Workspace with another member gets **Transfer** in its menu, whose dialog picks the member who takes the project over instead of asking for an address.

### Active Schedule markers

Workspace-grouped and status Session rows, plus search results, show an outline alarm when `SessionSummary.projectionValues.schedule` is a non-empty array. The marker sits after the title; an ordinary row keeps its update time after the marker, while a search result has no update time. It is not a button, has no independent pointer action or tab stop, and clicking its area still opens the row. The localized tooltip and matching screen-reader label say **Has active scheduled task**.

The value is intentionally best effort for cold Sessions. An identity-matching usable projection-cache row can prewarm the alarm without opening the Session; a missing or stale cache may briefly omit or retain it. The marker means only that the current list value contains an undispatched or undeleted Schedule record. It does not report whether a Schedule runtime is live or able to wake the Session.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The package is one composition: both target slots are declared by other plugins, so `apply` uses `slots.inject()` to register for each declaration lifetime and re-register after a declaring slot is restored.

### The directory-flow hole

Each registration declares a **directory-flow child hole** (`single` kind: `conversation.hero.workspace.directoryFlow` / `sidebar.header.action.directoryFlow`) that the composed picker package's client half fills with its picking interaction — the `-native` backend's renderless OS-chooser driver, an in-app browsing dialog under a `-browse` composition. The flat **Add workspace...** action renders only while the surface's hole is occupied; an empty hole means the composition has no picking affordance. This package owns the trigger and the adoption: the occupant reports one picked path per open through the hole's owner conversation (`open`/`busy`/`onPicked`/`onCancel`/`onError`), and the owner adopts it through the object layer, selecting the committed Workspace only after its list projection has refreshed.

### View state

Once the Workspace list baseline is ready, browser-persisted expansion and Session-order records retain only current Workspace ids plus Ungrouped, Archived, and the three status buckets. Real Workspaces initialize from `WorkspaceView.sessionIds`, while Ungrouped initializes from recency. The shared sidebar projection hides rows whose durable Session summary has `origin: 'subagent'`, and each visible ordinary row inherits the blue activity indicator while any descendant reached through uninterrupted subagent-origin lineage is running. A Session's own live background jobs hold that in-flight mark too: a job outlives the turn that started it, so a row whose Agent is between turns reports the jobs it is still running rather than reading as idle, and only a settled job gives the slot back to the finished reminder. The same pure derivation reads the Schedule key from list projection values for Workspace, status, and search nodes; the package uses only the type-only `@aeven/schedule/client` dependency and does not import the Schedule runtime.

### Hover cards

Workspace and Session hover cards copy the value their row clips: activating a Workspace card writes its full directory path, while activating a non-blank Session card writes its full display title. A provisional blank New Session card remains read-only because its localized label is a placeholder rather than session content.

### Initial shell data

`uiWorkspace.whenInitialDataReady()` resolves once the first Workspace and Session lists have arrived and the selected Session's first history page has settled. The Web boot kernel uses that wait to keep the static preloader up through the first sidebar and conversation payloads. Later navigation does not repeat it.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the sidebar host, the hero surface, and the picking backends.

- [ui-sidebar](../ui-sidebar/README.md) — the sidebar shell hosting the `sidebar.workspaces` hole.
- [ui-conversation](../ui-conversation/README.md) — the chat surface hosting the Session Intent hero's picker hole.
- [directory-picker-native](../../host/directory-picker-native/README.md) — the OS-chooser backend filling the directory-flow hole.
- [Workspace Controller](../../api/workspace-controller/README.md) — the Host mutations and framework-neutral Client projection that own workspaces and ordering.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side UI plugin layer that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define the search depth, the archive surface, and the picking carrier; they are current package constraints.

- **No fuzzy content search or event deep links** — the content backend uses literal token/phrase matching, and selecting a result opens the Session rather than the matching event.
- **Pending user interaction is not aggregated into collapsed groups** — a waiting row inside a collapsed group lights no group-header indicator and becomes visible only after that group is expanded.
- **Native folder selection depends on the local Host carrier** — under the `-native` composition, in-process or remote browser deployments cannot open a local operating-system dialog; remote-capable picking is the `-browse` composition's in-app flow.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. A pure-consumer plugin registering presentational components into two host-declared slots plus its locale dictionaries — its inject face is stateless RPC wrappers plus a create-and-open call; it emits no cordis events and owns no cross-plugin mutable state.
