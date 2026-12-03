# Agent Note: A File's Button Row Opens in Its Final State

Status: implemented

English | [中文](2026-12-03-file-bar-opens-in-its-final-state.zh.md)

## Problem

Opening a published page in the Files pane changed its button row twice after the first render. The Publish button read Publish until the Host answered the page's open request, then Published. The open button showed a spinner, labelled Show in Finder, for about two seconds until the desktop listed the file's applications, then the default application's icon. Both facts were already saved on the Host: the site registry records which sites are published, and the default application of a file type changes rarely.

## Decision

The Host sends both facts with the app's index page, through `webserver/index-inject` globals, and the client reads them on its first render.

- `@aeven/host-app-preview` pushes `__AVN_PUBLISHED_SITES__`: the reader's published site folders per conversation, from `SiteNames.publishedFolders`. The Files pane's client store (`knownPublished`, `notePublished` in `app-preview.ts`) starts from it and takes every later open answer, publish and unpublish, so a page opened again in the same page load also starts right. The label follows the store until the Host answers for the page, then the answer.
- `@aeven/api-session-controller` saves the default application of each listed file's extension in the `default_applications` storage domain (`DefaultApplications`) and pushes the saved set as `__AVN_DEFAULT_APPLICATIONS__` on a Host that opens files on a desktop. The open button shows the saved default while the file's own listing loads, and each listing updates both the saved set and the client's copy.
- `@aeven/host-artifacts` gives each page on this device `published`, read from `appProjects.published`, so the Created list carries a page's published state with the file.

## Alternatives considered

- **Remember both facts in the browser's `localStorage`.** Rejected: the Host already saves them, and a second copy per browser is wrong on every other browser of the account.
- **Hide the row's site actions until the Host answers.** Rejected: the row would still change, only later.

## Consequences

A site is found by the folder form it was opened under, relative to the workspace or absolute, so a page opened under the other form starts as unpublished until the Host answers. A default application changed in the operating system shows from the next listing of a file of that type. The index globals are read once per page load; a publish on another device shows when the Host answers for the page.
