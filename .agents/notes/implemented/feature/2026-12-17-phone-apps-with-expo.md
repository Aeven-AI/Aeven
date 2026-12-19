# Agent Note: Phone apps for iPhone and Android, made with Expo

Status: implemented

English | [中文](2026-12-17-phone-apps-with-expo.zh.md)

## Problem

Æven made web apps only. Asked for an iPhone or Android app, the agent made a web page, although the desktop app already shows simulators and emulators beside the chat. Lovable makes such apps with Expo: it keeps the project in an `expo/` folder, previews the browser version in a drawn iPhone, and runs the app on rented cloud simulators.

## Decision

The web-apps skill gains an `expo` template, a guide read only for phone apps (`phone/phone-apps.md`), and a database and sign-in helper for React Native. Everything after that reuses what web apps have: `new-app.mjs`, the app preview and its dev servers, builds, cards, versions, publishing and databases.

- **One dev server for the preview and the devices.** Expo's server answers the browser version and both phone platforms, so one edit reloads all of them. `devProjectOf` recognises an Expo project, and the preview rewrites `Host` and the site's own `Origin`, because Expo refuses other names while it listens on loopback only.
- **The preview is the browser version in a drawn phone.** It starts in seconds and needs no simulator. Dark mode is the frame's CSS `color-scheme`, which the page inside reads as the system's. The page script gives the element `react-native-safe-area-context` measures the phone's insets; the template wraps the app in that package's `SafeAreaProvider`, because Expo Router reports zero insets in a browser.
- **Devices through Expo Go.** `POST /_expo/open` installs Expo Go and opens the app on the first running device of a platform. When several run, the Host opens the link on the conversation's own device instead. A loan keeps the dev server running until the conversation closes the device.
- **Sign-in returns to Expo Go on the same machine.** The helper sends people back to `exp://127.0.0.1:<port>/--/`, and the Aeven API accepts `exp:` for loopback addresses only, as it does `http:`. The helper builds that address itself, because `Linking.createURL` in Expo Go 58.0.7 for Android answers the app's own scheme, which Expo Go does not open.
- **Cards for projects without an `index.html`.** `tool-bash` asks `appProjects` whether a folder runs without that file, so a build of an Expo or TanStack Start app also ends in an app card.
- **Created lists the same projects.** A phone app's page is found from the absolute path of any file the Session wrote in it, also in a chat without a working directory, and stays listed while its folder is such a project. Its picture is taken at the site's `/`, since Expo Router answers `/index.html` with its not-found page, and View opens the preview site when no page file exists to open.
- **The web client gets the whole build.** Folder sync leaves out every `node_modules`, and Expo puts package images and icon fonts in `dist/assets/node_modules`. The kept copy of a page therefore resolves rooted references against the build output they come from and carries those files.
- **A blocked background command says how to ask.** Installing the template writes outside the workspace and runs in the background, so a background job's result carries the same sandbox denial and permission lines as a foreground one.
- **The app shows the same phone online.** An app with no page file is published and shared as its build. Published files are static, with no script from a Host, so the pages of a phone app's build carry one as they are sent: on a computer it draws the phone, the switch between light and dark and the turn, around a frame of the same address; in a window the size of a phone the app runs alone. One page thus serves a published app, a share link's page and an invited reader, with nothing for the Aeven API to draw. Sign-in leaves from the outer page, since Æven's page opens in no frame, and the inner page finishes it from the address and the storage both share.
- **Share and Open with work without a page file.** Share shows for any page the Host serves. The preview's answer names the folder and the built page of an app with no page file, so other applications open that page and the file manager shows the folder.
- **The cloud makes phone apps from the same template.** `install-phone-template.sh` installs the skill's Expo template read-only in the sandbox image, `aeven-new-app --phone` starts an app from it, and `aeven-build` exports its browser version, which the preview shows in the phone. The bundler's cache stays in the app's `.cache/expo`, which file sync leaves out, because `/tmp` is empty in each command; the second build then takes about 1 s instead of 6. All processes together peak at 850 MB, within an account's 2 GB.
- **Any browser shows the phone.** The preview site's pages carry the drawn phone as well, so an address opened from Æven in another browser looks as it does inside.
- **An installed app signs in through its own scheme.** Expo Go's address means nothing once the app is installed, so the helper then returns to `aeven-<database key>:`, which the Aeven API accepts for that database alone. `app.json` lists the scheme.
- **Each device has a pill of its own.** A Device pill shows the list until a device is chosen in it and that device from then on. A device the model opens goes to the pill already showing it, else to a pill on its list, else to a new one.
- **A simulator restarted outside Æven comes back by itself.** The device hub keeps its capture and touch connection to a simulator for as long as the hub runs, also when Xcode or `simctl` restarted that simulator; its picture then freezes and touches are lost. While a simulator is open the device service compares its start time every three seconds, and replaces the hub once the simulator has started completely.
- **A tap shows at once.** The iPhone stream's second encoder does not state that its pictures are in display order, so the decoder held 14 of them back. A still screen sends five pictures a second, and a tap took 590 to 800 ms to show. The pane writes that statement into the stream's header before decoding; the same taps then took 117 to 135 ms.
- **An app made in the cloud installs its packages when it opens on a device.** File sync leaves `node_modules` out, so its dev server cannot start on the desktop. Opening it on a simulator or emulator first runs the project's install, before the device shows, so the wait is the preview's own spinner rather than an idle home screen. A failed install leaves no `node_modules` behind. One app's packages took 4 s from npm's cache.
- **The device menu opens at once.** The Files pane reads the devices when a phone preview shows and keeps the last answer. The menu opens with it and takes the newer list when the read answers.
- **Devices open in a stored chat.** The owner of a Session that is not live is read from its stored header, so a device opens right after the Host restarted.

## Alternatives considered

- **Swift and Kotlin projects.** They need Xcode and Gradle builds for each change, twice the code, and have no browser version to preview.
- **A development build instead of Expo Go.** It allows any native package, and needs a native build of several minutes for each app and platform. Packages outside Expo Go are refused in the guide until then.
- **The simulator as the only preview.** It needs Xcode or Android Studio, and takes far longer to start than a page.
- **Following the hub's own device socket.** It polls every simulator and emulator twice a second for each listener; one `simctl` call per check costs a fraction of that and names the start time directly.

## Consequences

- Hosted Aeven has no simulators and installs no other packages; the skill says so there. An app made there opens on a simulator in Æven Desktop.
- `node_modules` of a phone app takes about 590 MB, cloned from the installed template where the file system clones.
- Sharing puts the browser version online. [Installing on a phone and launching in the app stores](2026-12-19-phone-apps-install-and-launch.md) has its own note.
- Replacing the hub also interrupts the other open devices for about two seconds; their screens reconnect.
- Expo Go on Android receives no push messages, and the simulators have no camera.
