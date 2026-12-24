# Agent Note: Apps open from their current build

Status: implemented

English | [中文](2026-12-23-apps-open-from-their-current-build.zh.md)

## Problem

An app opened in the right sidebar waited for its dev server whenever none was running. Measured on copies of four apps on 2026-12-23, from starting the server to the last byte of the page's code: 1.1 to 1.9 s for a web app, 1.2 to 1.4 s for a phone app, and 3.2 to 7.3 s for a phone app whose compiled files were gone. Expo keeps those in the system's folder for temporary files, which macOS clears after three days. A simulator waited again, since each platform's code is compiled on its own: 3.4 to 4.3 s the first time.

## Decision

- **A build newer than its source is shown in place of the dev server.** Reading the times of an app's files takes 1 to 25 ms. The build is what a publish puts online, and no server's memory is held for an app that is only looked at.
- **The page itself switches to the dev server.** The build's page holds a WebSocket to the Host, which follows the app's folders for as long as it is open. At the first change the Host starts the dev server and has the page load again once it answers; 1.2 s after an edit in water-tap. This works the same in the pane, on another device and in another browser, and the pane needs to know nothing of it.
- **A running dev server always wins.** An app being edited keeps its live updates when the agent builds it.
- **Doubt starts the dev server.** An app whose server may do more than its files, by its script, configuration, packages or server routes, opens as before.
- **Expo's compiled files stay in Æven's folder.** `EXPO_METRO_CACHE_OUTPUT_DIR` moves only that cache. It is trimmed by last use to `devCacheBytes`, since Expo removes nothing.
- **A device's code is compiled while the device starts.** The Host asks the dev server for the bundle Expo Go will load.
- **An edited app's dev server starts when its conversation opens.** Measured in the desktop app on 2026-12-24, from the click to the loaded page: 0.02 to 0.3 s for an app shown from its build, 0.2 s for one whose dev server runs, and 2.0 s for one whose dev server has to start. The Files pane therefore names the app its reader opened last in a conversation as the conversation opens, and the Host starts that app's server unless its build is current. Such a server is the first stopped past `maxIdleDevServers`, so reading through conversations holds two at most.

## Alternatives considered

- **Show the build, and start the dev server behind it at once.** Every app looked at would still take up to 700 MB for ten minutes.
- **Answer `builds`, as for an app without its packages.** The pane would then load the page again at every build the agent makes, also while live updates run.
- **Point the whole temporary folder elsewhere.** Everything else Expo writes there would then never be cleared.
- **Compare folder times with the build's own time.** File sync gives folders the time they arrive, so no synced app would qualify. They are compared with when the build arrived.

## Consequences

- The first edit after opening loads the page again, so what was typed into the app is lost once.
- An edit saved while a build runs, before that build writes its page, makes the build look current without the edit until the next change or build.
- A page that behaves otherwise in development, by `import.meta.env.DEV`, shows as published until its first edit.
- A page left open across a restart of the Host follows its source again once it is loaded again, as a dev server's page does.

## Testing

`current-build.spec.ts` covers which builds are shown, what an open page is told and the cache's trimming; `site.spec.ts` covers opening and serving; `phone-devices.spec.ts` covers the device's code. The path was also run on a copy of water-tap with its real Expo server.
