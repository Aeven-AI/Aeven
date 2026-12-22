# Phone apps

How to make an app for iPhone and Android with Expo and React Native. One project runs on both, and in a browser for the preview. `$SKILL` is the web-apps skill's directory. The rules of `SKILL.md` about folders, about people who do not code, about building the whole app in one go, and about publishing apply here too.

## When `aeven-new-app` exists

Your commands run in Æven's cloud. This guide applies there too, with these differences:

1. Create the app with `aeven-new-app --phone <folder>` inside the conversation's folder. When it answers that phone apps cannot be made here yet, say so, and offer the phone app in Æven Desktop or a web app for phone screens here. Never copy, link or edit its `node_modules`.
2. Use only the packages in the app's `package.json`. No other can be installed: when the app truly needs one, tell the person it can be built in Æven Desktop.
3. Run `npm run check` and then `aeven-build` in the app's folder after every change, instead of `npm run build`, and fix what they report before you reply. The preview shows the last build and reloads after each one, so build before you open it the first time. Open `<folder>/index.html`, never the page in `dist/`, which is shown without the phone.
4. The cloud has no simulators or emulators. The preview in the drawn phone is the browser version; say so when the person asks how something behaves that a browser shows differently. They can try that in Æven Desktop, which opens the same app.

## Start

1. On the person's own computer, create the app with `node "$SKILL/scripts/new-app.mjs" expo <folder>`, with the folder named after the app. Its packages are installed. The first one on a computer takes about half a minute, later ones a few seconds. Before your first change, tell the person in one sentence what you are making: a phone app for iPhone and Android, made with Expo.
2. Show it by calling `sidebar_files` with action `open` and `<folder>/index.html`. No such file exists; that path stands for the running app. The Files view shows it in a phone, runs the project's dev server, and follows every saved edit. Never start `expo start` yourself.
3. `app.json` holds the name people see under the icon (`name`). Set it to the app's real name. Keep `slug` and `scheme`. Give every new app its icon in the same go, as “The icon” below says.
4. An app made in Æven's cloud arrives on the computer without its `node_modules`, and the preview shows its last build until they are there. Run `npm install` in its folder before you change it. Opening it on a simulator or emulator installs them too.

## Build

- Screens are files in `src/app`: `src/app/settings.tsx` is the screen `/settings`, `src/app/meal/[id].tsx` is one meal. Put a group with a tab bar in `src/app/(tabs)/` with its own `_layout.tsx`. Move between screens with `Link` and `useRouter` from `expo-router`.
- Use React Native's elements (`View`, `Text`, `Pressable`, `ScrollView`, `FlatList`, `TextInput`) and `StyleSheet`, never HTML elements or CSS files. Text always sits inside a `Text`.
- Colours, spacing and fonts live in `src/constants/theme.ts`, with a light and a dark set. Give the app its own look there, and read colours with `useTheme()` so both sets work.
- Keep content clear of the notch and the home bar with `SafeAreaView` or `useSafeAreaInsets()` from `react-native-safe-area-context`, and keep the `SafeAreaProvider` around everything in `src/app/_layout.tsx`. Make everything that can be tapped at least 44 points high, give it an `accessibilityRole` such as `button`, and keep text fields above the keyboard with `KeyboardAvoidingView`.
- Import `@/…` for files in `src`. Installed and ready: the camera (`expo-camera`), choosing photos (`expo-image-picker`), images (`expo-image`), vibration (`expo-haptics`), location (`expo-location`), notifications (`expo-notifications`), gradients, gestures, animation (`react-native-reanimated`), drawing (`react-native-svg`), kept data (`@react-native-async-storage/async-storage`) and secrets (`expo-secure-store`).
- Add another package with `npx expo install <package>`, which picks the version that fits. Choose only packages that work in Expo Go: a package with native code of its own runs in the app from TestFlight or a store, and not in the preview, on a simulator or in an Android app made in Æven's cloud. Selling something digital in the app needs one: follow `$SKILL/functions/store.md`.
- A few features have no browser version. Where one is missing, such as a vibration, do nothing in the browser (`Platform.OS === 'web'`), so the preview keeps working.
- Data that belongs to one phone, such as a person's own list, goes in `AsyncStorage`. Data that is shared, or must survive a new phone, goes in the cloud database.

## The icon

An app without an icon shows the phone's own empty drawing on the home screen, so make one for every app before you reply, also for an app that exists and has no `icon` in `app.json`:

1. Call `generate_image` once with size `1024x1024`: one simple, bold symbol of what the app does, in the app's own colours, centred with room around it, on a background that fills the whole square. Say in the prompt: no text, no rounded corners, no frame, no phone, not transparent.
2. Run `node "$SKILL/scripts/app-icon.mjs" <folder> <picture>` with the path given beside the picture. It writes `assets/icon.png` and names it in `app.json`. Every build makes the whole set from it: the iPhone sizes, Android's round and layered ones, and the browser's.

When no picture can be made, draw one with Python's Pillow, a plain shape on a full background, and run the same command with it. A picture or logo the person gives is the icon instead. An app already on a phone shows a new icon after it is installed again.

## Check

Run `npm run check` and then `npm run build` after changing the app, and fix what they report before you reply. The build writes the browser version to `dist/`, which the person's other devices show.

## On a simulator or emulator

The preview is the app in a browser. To see it as a real phone app, call `device_open` with the platform and `app`, the app's folder. It starts the simulator or emulator, installs Expo Go there the first time, and opens the app, which then follows your edits too. The person can do the same from the phone's menu in the preview.

Use it when the person asks, and before you say that something works which a browser shows differently: the camera, notifications, vibration, gestures, the keyboard, sign-in. Look with `device_screenshot`. A round gear button over the app belongs to Expo Go, not to the app. An iPhone simulator needs a Mac with Xcode, and an Android emulator needs Android Studio: when `device_list` shows no device, say which of the two is missing, and go on with the preview.

The simulator and emulator have no real camera, and Expo Go gets no push messages on Android. Say so when the app depends on them.

## The cloud backend

Follow `$SKILL/database/backend.md` with these differences:

1. `<folder>/.env` already holds lines that start with `EXPO_PUBLIC_`. Write the three lines `app_database` answers above them, and keep them: the app reads its values through them. Then write `"scheme": ["app", "aeven-<key>"]` in `app.json`, with the value of `VITE_AEVEN_DB_KEY` as `<key>`, so that a sign-in finds its way back to the app once it is installed on a phone.
2. Copy `$SKILL/database/aeven-db.expo.ts` to `<folder>/src/lib/aeven-db.ts` instead of `aeven-db.ts`. Its packages are installed.
3. People sign in with `signIn({ with: 'google' })`, `'x'` or `'apple'`, or `signIn()` for Æven's page with every way in. It opens over the app and answers who signed in, or null when they closed it. Build the app's own welcome screen with a button for each: “Continue with Google”, “Continue with X”, “Continue with Apple”, and “Continue with email” for `signIn()`. The App Store refuses an app that offers Google or X without Apple. Sign-in by a mailed link (`sendSignInLink`) and confirming a row from a mail (`confirmFromLink`) are for web apps only.
4. Call `finishSignIn()` once when the app starts, in `src/app/_layout.tsx`, and draw the first screen after it answers.
5. A photo tracker, such as calories from a picture of the meal, or a hairdresser's app that shows a client with another haircut, uses Æven's AI, which the app's owner pays for: follow “AI in the app” in `backend.md`, with the photo's `uri`.
6. To store a photo from the phone, read it with `await (await fetch(uri)).arrayBuffer()` and pass that to `upload()` with its `contentType`.

## Giving it to people

Three controls above the preview do this, and the person presses them. When they ask you instead, such as “install it on my phone” or “put it in the App Store”, call `phone_app`: it starts the same build and opens the same dialog for them. Say what is next for them, in a sentence, and end your reply: the dialog follows the build. Never ask for an Apple or Google password or key: Æven's own dialogs take what is needed.

- **Install** puts the app on the person's own phone. For Android, Æven builds it on their computer and shows a code that the phone scans on the same Wi-Fi; it needs Android Studio there. In Æven's cloud it builds in about a minute and the phone needs no shared Wi-Fi. Opened on the Android phone itself, the dialog shows no code there: the phone downloads the app when it is ready. For iPhone it goes through TestFlight, which needs a Mac with Xcode and CocoaPods and a paid Apple developer account.
- **Launch app**, in the options menu beside it, prepares the stores: the App Store through the same TestFlight build, which the person then submits for review in App Store Connect, and a file to upload in Google Play Console.
- **Share**, first in the same menu, puts the browser version online in a drawn phone, at an address that opens anywhere.

The first build takes several minutes. When one fails, the dialog names the cause; fix it in the app's own files.

When the person wants to launch, prepare the listing in the app's folder, and leave `ios.bundleIdentifier` and `android.package` in `app.json` as Æven wrote them:

1. The icon, as “The icon” above makes it.
2. `store.config.json` with the name, of up to 30 characters, and the description: `{ "configVersion": 0, "apple": { "info": { "en-US": { "title": "…", "description": "…" } } } }`.
3. Two to eight pictures of the app's real screens in `store/screenshots`, as PNG or JPEG.
