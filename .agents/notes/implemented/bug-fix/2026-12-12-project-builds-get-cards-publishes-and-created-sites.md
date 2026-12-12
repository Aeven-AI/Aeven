# Agent Note: A shared project's builds get their app card, the agent checks the preview and publishes on request, and Created lists published sites

Status: implemented

English | [中文](2026-12-12-project-builds-get-cards-publishes-and-created-sites.zh.md)

## Problem

Four faults showed in two hosted conversations. In the ZenWax conversation, which works in a shared project's folder `sandbox/accounts/.projects/<id>`, builds stopped showing an app card: `isScratchDirectory` in `@aeven/tool-bash` treated every folder whose absolute path holds a dot segment as scratch, so every folder of the shared project was skipped and the tool results recorded no `producedFiles`. Asked to fix the menu's font colour, the same conversation's agent checked the fix in the preview, ran `aeven-build`, took it for a deploy, and checked `zenwax.aeven.app` for about eight minutes, until the reader pressed Update app. The rule that a build leaves the published site unchanged lived in the web-apps skill alone, and the conversation had been compacted. The agent also wrote a screenshot into a reply under a path it invented, `shots/nav-tone.jpg`, which never existed, though the attachment's normalized copy path had been given to it. In a third conversation the site published from the preview was missing from Created, because Created lists only files that tool results name.

## Decision

`isScratchDirectory` now looks at a folder's path relative to the workspace root: only hidden folders inside the workspace are scratch, and a workspace that lies below a hidden folder is watched. A site is published only when the person asks for it. `aeven-build` ends with `aeven-build: built dist/. Check it in the preview: the published site keeps its previous version until it is published.`, and the `publish_app` description, `app_database`'s published-site line, and the web-apps skill say the agent checks changes in the preview, never waits for or checks the live site, and calls `publish_app` only when the person asks; the build line and the tool description reach the model in every conversation, compacted or not. The normalized-copy note for an attachment tells the model to write that exact path as a Markdown image to show the picture. `appProjects.publishedPages(sessionId)` in `@aeven/host-app-preview` answers the pages of a conversation's published sites, and `@aeven/host-artifacts` lists each as an app unless a tool result already named it. A published app's page that is not on the listing device, as a desktop conversation's page is on Aeven Web, which holds neither the folder nor a copy of it, is listed with the site's address in `site`, and its Created card opens that address in a new tab.

## Alternatives considered

**Leave the publish step to the web-apps skill.** A compacted conversation keeps the tool list but can lose the skill's text, which is how the ZenWax agent lost it.

**Publish after each change that works in the preview**, as the web-apps skill said before. A change the person has not seen is not a release they approved; the agent tells them the live site shows it once it is published.

## Consequences

`tests/tools.spec.ts` in `@aeven/tool-bash` builds an app in a workspace below `.projects/p-1` and checks that a build in the workspace's own `.cache` records nothing. `tests/list.spec.ts` in `@aeven/host-artifacts` lists a published page no tool result named, lists a named one once, and lists a published page no device here holds with its `site`. `tests/content.spec.ts` in `@aeven/llm` pins the new attachment note. On the code before the change, each of the three failed. The new `aeven-build` line reaches hosted sandboxes once `install-app-template.sh` runs again.
