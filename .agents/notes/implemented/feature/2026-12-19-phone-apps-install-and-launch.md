# Agent Note: A phone app is installed and launched

Status: implemented

English | [中文](2026-12-19-phone-apps-install-and-launch.zh.md)

## Problem

The preview of a phone app ended its bar with Publish, as a website does, and Publish put the browser version online. Nobody makes a phone app to visit it as a page. Lovable offers two other actions there: try the app on a phone, and bring it to the app stores.

## Decision

The bar of a phone app, and of its code, ends with Install instead of Publish, and its options menu begins with Share and Launch app. Install tries the app on an iPhone through TestFlight or on an Android phone by direct download. Launch shows the app's store listing, where it stands in the App Store, and the file for Google Play. Share puts the browser version online with the phone drawn around it, so no second action does.

- **The build runs where the app and the tools are.** The desktop Host already holds the project, the device service already finds the Android SDK and Java, and a Mac with Xcode builds for iPhone. No build service or extra account is involved.
- **It runs in a folder of its own.** `expo prebuild` writes native projects and changes `app.json`, and the builds write gigabytes. In the app's folder all of it would show in the file tree, reach file sync and the kept versions, and invite the agent to edit generated code. The copy keeps its packages and native projects, so a later build is much shorter than the first.
- **Only public values are copied.** Of the project's `.env` files the copy takes the `EXPO_PUBLIC_` lines, which Expo compiles into the app.
- **An Android phone downloads from the computer.** The file is served on the computer's own network, at an address with 128 random bits, for 15 minutes. It is about 40 MB, and it never leaves the network.
- **The person's own developer accounts are used, through a key.** The app goes to the stores under the person's name. An App Store Connect key lets Xcode make the certificates, sign and upload without Apple's password or a sign-in. Apple lets no key create an app's record, so the modal asks the person to add it. Submitting for review stays in App Store Connect.
- **The iPhone app is archived unsigned and signed on export.** Signing while archiving needs a development certificate and a registered iPhone, which a person who only wants TestFlight has not got. The archived app carries its entitlements in an ad hoc signature, which the export reads.
- **Each action is one modal of ordered steps.** The ways to a phone and to a store are sequences the person leaves and comes back to, and a popover closes at the first click outside it. The modal opens at the step that is next. A problem opens the app's error dialog over it, as everywhere in the app.
- **The store page's pictures travel by address.** The Host names each icon and screenshot with a stamp and the page loads it as any file of the app, so a change of words sends no picture.
- **The agent prepares what the stores ask for.** The modal writes the request into the composer and the person sends it, so it costs nothing until then.
- **The cloud fills in an app built before.** The hosted machine has an ARM processor, on which Google's Android build tools do not run, and every phone app made there has exactly the template's packages. One Android app with those packages is compiled once on a developer's computer. The cloud bundles the project's code in the account's jail and puts it, with the name, icon, identifier and link scheme, into that app with Node.js alone, then signs it with the test key the desktop uses. It takes about 10 seconds instead of minutes and compiles nothing. The phone downloads it from the app's preview site, so it needs no shared network.
- **Build numbers are minutes since 1970.** The stores refuse a number that does not rise, and this one rises on every device without a stored counter.

## How its data synchronizes

| Data | Where it is kept | How another device has it |
| --- | --- | --- |
| Name, description, icon, screenshots | `store.config.json`, `assets/icon.png` and `store/screenshots` in the app's folder | With the project, as every file of it |
| The app's identifier | `app.json` in the app's folder | With the project; two devices that start at once derive the same one from the conversation and folder |
| Where the app stands at Apple | Apple | Each device with the key asks Apple |
| App Store Connect key, Google Play upload key | The person's credentials on the device | It does not: signing keys stay on the computer they were entered or made on |
| A running build, the Android download | The Host's memory | It does not: the file and its address belong to this computer |

Open pages read the state while the modal shows. Aeven Web edits the listing and makes the Android download for an app whose folder it holds; for the stores, and on a Host without the folder, the modals send the person to their computer.

## Alternatives considered

- **Expo's build service.** It needs an Expo account, counts builds against a plan and uploads the source. It would give Aeven Web iPhone builds, which it cannot make.
- **Building in the app's folder.** It saves the copy and its second `node_modules`, and has the effects named above.
- **Signing in with the Apple account in Xcode.** It needs no key, and its session expires without notice; the upload then fails with an error the person cannot read.
- **Sending the listing to the stores.** Apple and Google ask for screenshots in exact sizes and for answers about age, privacy and content that only the person can give.
- **Emulating an x86 processor in the cloud, or a second machine with one.** Either runs Google's tools and takes minutes of two processors for every build; nothing but the code and a few texts differs between the apps.

## Consequences

- The first build of an app takes about five minutes and several gigabytes in `AVN_HOME/app-preview/phone-builds`.
- A store refuses the file made for direct download, and an installed store version must be removed before that file installs.
- Updates for Google Play have to be built on the computer that holds the upload key; without it the person asks Google to reset the key.
- An app of the cloud starts its code without Hermes bytecode, whose compiler is made for other processors too, so it starts somewhat slower than a desktop build. Settings of `app.json` outside its name, icon, identifier, scheme, version, orientation and color scheme stay the template's.
- The app the cloud fills in has to be built again when the template's packages change.
- The phone must be on the computer's network for the desktop's direct download, and Android asks once to allow installing from the browser.
- The modal names what Google Play asks for; the listing is entered in the stores by the person.
