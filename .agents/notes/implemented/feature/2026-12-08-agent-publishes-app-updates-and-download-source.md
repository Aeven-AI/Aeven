# Agent Note: Agent Publishes App Updates and Download Source

Status: implemented

English | [中文](2026-12-08-agent-publishes-app-updates-and-download-source.zh.md)

## Problem

After the agent changed a published app, only the person could replace its published copy, from the preview's publish dialog. The agent had no way to publish, so it told the person to publish or waited for the live site to change, polling it for minutes. The Files pane offered Download file on an app's page, which saves the one page rather than the app.

## Decision

`@aeven/app-preview` registers the `publish_app` tool on Hosts with the `tools` service. It names an app folder; the tool runs the same publish as `POST /api/app-preview/publish`, from the page the site was last published from, and answers the address visitors read. An app without a published copy publishes nothing: the first publish gives the app a public address, so it stays the person's, from the preview. A refused publish, such as a project that did not build or a folder past the publish caps, fails the call with its reason. The web-apps skill and `app_database` guidance tell the agent to call it after a change works in the preview and never to wait for or poll the live site.

`POST /api/app-preview/source` answers a zip of an app's folder, and the Files pane offers Download source in place of Download file on an app's page. The zip leaves out names starting with a dot (such as `.env`), the `leftOutFolders` folders and an app's build outputs, and the publish caps bound it with `413`. Files are read one at a time as the download takes the archive, so the Host holds one file's bytes at a time.

## Consequences

Every request on a Host with the `tools` service carries one more tool entry. The agent can replace what visitors of a published app see without the person opening the dialog; the person still decides whether an app becomes public at all. A source download of a folder that grew past the publish caps is refused rather than truncated.

## Alternatives considered

**Let `publish_app` also publish for the first time**: the first publish chooses the app's public address and makes its content public, which is the person's decision.

**Build the zip in memory before answering**: simpler, but holds the whole archive per download; the streamed zip keeps memory to one file.
