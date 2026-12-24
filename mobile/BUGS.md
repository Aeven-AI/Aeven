# Native app: open bugs

Everything reported, compared with the web app. `[x]` = compared with web on the emulator and equal. `[~]` = changed, not yet proven. `[ ]` = open. Nothing goes on the phone while a line that worked before is broken.

## Now

- [x] Terminal: opening it crashes the app (native screen now; opens, takes the keyboard and typing)
- [~] Any pane that fails takes the whole app down
- [x] Menus look half transparent (account menu): their tint lay over the text
- [x] Right sidebar: nothing native in it got touches (terminal, browser, previews, scrolling), because its column has no width
- [~] Parts inside something that lets touches through caught them themselves
- [~] Endless animations ran on for parts nobody sees
- [x] The Back button does not close an open menu (all four seen closing)
- [x] Account menu: content behind it blurs
- [x] Composer popups: the conversation behind them blurs but the composer and its to-dos do not; popups now lie in a layer of their own over the whole app
- [x] Composer input and buttons stay blurred after a popup was open (blur drew past its edges)
- [x] Settings popup in the composer: compared with web, equal to the pixel
- [x] Browser: nothing shows between entering an address and the page; show the app's spinner in the page area
- [x] Browser menu: zoom and clear cache (seen; clear cache not pressed)
- [x] Opening a menu over a web page turned the page white; Back left the page instead of closing the menu
- [x] Right sidebar: its content did not wait for the slide and fade in as on web (`calc()` in transition times was not read)
- [x] Right sidebar with a web page in it opened in 3 frames; the page did not fade along (60 frames a second now)
- [ ] Browser menu: clear cookies (Android keeps the app's own sign-in in the same store, so it must spare that) and appearance (Android's web view follows the app and has no switch per page)
- [~] Browser: the address field shows the end of a long address, web shows the start
- [~] App icon: the logo a little smaller, as large as the web app's
- [x] Popups and dialogs move as web does now (popup grows from 80%, dialog from 85%, to-do list opens in height; web branch feat/todo-panel-motion). Popups filmed on Android on 2026-12-23, frame by frame as web
- [x] Browser: white background in dark mode, on web as well
- [x] Terminal: the key row lies behind the keyboard, as everything at the foot of the page: the page now ends above the keyboard as on web
- [x] Formulas are not drawn: KaTeX's layout is now drawn natively (seen in the app; a long one scrolls sideways)
- [x] Diagrams (Mermaid) are not drawn natively: a hidden page only lays them out, the app draws them (seen in the app; its box was 10 px too wide, so the right edge was cut off)
- [x] Taps right after starting are missed or late (a page in the closed sidebar loaded at the start; it now waits until its pane is seen. Most of the lateness measured on 2026-12-22 was macOS slowing down the hidden emulator)
- [~] The app stands still for seconds when a page of older messages comes in (searches of the page about 3 times faster; pages of 50 messages instead of 150 were measured and are worse, 2 to 3 times the total)
- [x] App card: icons drawn over the file names; folded-out files at the wrong x position
- [ ] Fades: conversation top and bottom, left sidebar top and bottom, top pill (agent) cut off hard
- [x] Settings: odd animation on opening and closing (filmed)

## Sidebars

- [x] Left toggle stays above the avatar while the sidebar opens and closes
- [x] Search button keeps its end position; only its alpha changes, with the content
- [x] Content behind the left sidebar blurs
- [x] Right sidebar: a strip stays visible at the edge after a quick close
- [x] Right sidebar lies under the left toggle button. Seen right on 2026-12-23
- [ ] Right sidebar: design and speed equal to web
- [ ] Both sidebars as smooth on the phone as on web
- [~] iOS: left and right sidebar, showing and hiding: on web the content fades, on the iPhone simulator it did not (reported 2026-12-23; that was the build of 2026-12-22, 20:23, from before the right sidebar's fade times were read. Filmed on the build of 2026-12-23: both fade, as on Android)
- [x] iOS: preview of every app failed: BiteCount and Salmon Run "Can't open index.html. No longer exists", ZenWax an empty page (reported 2026-12-23). A web view on iOS has no service workers, which the preview site needs; it now takes a cookie there. Needs the server half live — live since 2026-12-23, 12:11; BiteCount, Salmon Run and ZenWax seen in the simulator
- [x] Check Salmon Run and ZenWax on iOS once the server half is live — both open. The 3D part of Salmon Run asks for WebGPU, which the simulator does not offer
- [x] The left sidebar listed BiteCount twice: the second, "(1)", was a branch of the first made 2026-12-22, 19:34, without messages of its own; it is in Deleted conversations
- [~] Workspace (work folder) selection. Android, 2026-12-23: the folder button opens "New workspace", the list options open, and a tapped folder now shows its menu and New Session buttons, as on the mobile web; before, nothing on the phone could reach them. The menu opens in the right place; its entries (Rename, Send a copy, Work together, Link workspace) were not tried, since they act on real workspaces. On the desktop the button picks a folder; for the phone see "Local workspaces"

## Settings

- [~] Rounded top under the status bar
- [x] Dragging down to close: sheet follows the finger, content does not bounce (filmed)
- [x] Pulling the sheet by its header did nothing once the content was scrolled
- [x] Opening, closing and switching tabs fast (60 frames a second, filmed)
- [x] Every tab: labels, switches, spacing. Positions and sizes of all parts of all seven tabs compared with web at 360 × 840: equal up to rounding of lines to whole screen pixels
- [x] Memory: the category names broke inside words, on web the last ones ran out of the screen; the strip scrolls sideways now, on both
- [x] Personalization: text fields are as tall as their `rows` says (the master prompt was one line)

## Conversation

- [ ] Markdown: everything web renders, looking exactly the same: chips, lists, task lists, tables, quotes, footnotes, code blocks with colours, formulas (KaTeX), diagrams (Mermaid), images, spacing
- [~] Words and tokens fade in while a reply arrives (seen on Android and iOS, 2026-12-23)
- [x] Long file paths and code chips overlap the text (a chip wider than the line now has lines of its own, as on web); code in a heading was cut at its edges
- [x] Loader with fade when a conversation opens (screenshots every 0.25 s: loader, fade, content at its end)
- [~] Long conversations load without jumping up and down. The native scroller now holds the row at its top edge inside every layout change, with the flick going on (before, JavaScript corrected it a frame or more later). Android, chat of 255 rows filmed frame by frame, 2026-12-23: hard flicks right after opening and back, no step back, no stop at the top, no empty stretch (55 empty frames before); one frame in five runs looked like a step back and did not come again. iPhone: a list that grows above the reader stands still to the pixel; a real chat there still to be tried, signed in
- [x] Thinking and reasoning rows: icons and dots stood 2 px above their text (a line is as high as its CSS line now, also in a lower row; the tabs in Settings sit right by it too), and while thinking the row showed the first words with "…" where the web follows the newest. Compared with web's boxes and filmed on Android and the iPhone simulator, 2026-12-23, 14:45
- [x] Scroll-down button and scroll behaviour. It cut to just before the end, waited and then glided; now it travels all the way natively, in the time and on the curve of a browser. Filmed 2026-12-23, 15:10: Android ten screens without a gap or an empty frame, a finger stops it; iPhone with rows arriving meanwhile
- [x] Goals and to-dos in the composer: the goal bar drawn from the same sample on web and Android, every box within 0.2 points (active, paused, blocked, editing; 2026-12-23). To-dos were compared before
- [x] Text alignment and font size on buttons (sizes and places equal to web in the conversation, composer, menus and Settings)

## Browser, previews, terminal

- [~] Browser buttons and icons aligned; back arrow in line with the icon above it
- [x] Browser in the sidebar does not work; nu.nl loads very slowly
- [x] Files: the tabs and the search field scrolled away with the list
- [x] Right sidebar's tabs stayed scrolled out of view after closing one
- [x] Web preview. Android, 2026-12-23: a website project opens from its files with its picture, fonts and scrolling; the list of pages, code and back, the menu (Share, Download source, Earlier versions) and the globe (the live site) work. "Published" was not pressed
- [x] App preview (does nothing, crashed before)
- [x] File details alignment (2026-12-23, 16:42). The path bar scrolled 24 px past its end, so the file's name stood away from the buttons and folders were hidden for nothing: a sideways scroller narrower than the page took the page's width for its content. All sideways scrollers fixed. The app card's file icons stand 2 px in, as on web

## Whole app

- [ ] Behaves like the desktop app; the web app sets the design
- [ ] Speed: every tap answers at once, all animations on the GPU
- [ ] Meeting recorder
- [x] Spinners: all of the web's 65 named animations gone through on 2026-12-24. Everything that turns, fades, grows or slides runs natively. One did not: see the row that says a request is tried again
- [x] Splash and light, dark and system mode (2026-12-23, 16:35, filmed in light and dark on both). In light mode the start screen was white and the app's own light grey, so the colour jumped; both are the same grey now. On Android the start screen follows the mode chosen in the app; iOS shows it before the app runs, in the system's mode
- [ ] iOS build
- [ ] Workspace buttons, popups and menus: labels and positions equal to web

## On the phone itself, as the desktop app does on a computer

Asked for on 2026-12-22. The desktop app is the reference for what the app can do, the web app for how it looks.

- [~] Terminal screen drawn natively on both systems, with Ghostty's engine (module from t3code, MIT). First for the shells web and desktop already have. Android had it; the iPhone has it since 2026-12-24 (the same module's iOS half, on Ghostty's official library for iOS 1.0.2). Seen on the iPhone simulator: a shell starts, output scrolls, colours, bold and inverse, lines wrap at the grid the shell was told (82 × 16 sideways), the key row's arrow, closing ends it. Not seen, as the simulator runs without a window: typing with the iPhone's own keyboard, scrolling by finger, selecting text
- [ ] A shell on the phone itself. Android: works in the app's own files, with the commands the app ships. iOS: only commands built into the app, since Apple lets no app start other programs
- [~] Dictation with a local model: Whisper, the desktop's own model file (190 MB, downloaded once). Android has it since 2026-12-23, 17:10; it takes the same way as the Recorder, tested there. iOS has the engine too (17:15). Still to do: a real phone, and one dictation in the app itself
- [ ] Meeting recorder and transcription with the same local model; goes on with the screen locked. A phone lets no app record calls. Sound of other apps: on Android after the system's prompt, unless that app forbids it; on iOS only through Apple's screen recording
- [ ] Speaker labels in meetings with a local model (32 MB). The desktop labels only the sound of the computer, never the microphone, and the phone records the microphone alone, as the mobile web does: everybody in a meeting reads as "You". Labels on the phone would be new, to be decided by the user
- [ ] Memory on the device
- [ ] File browser for the phone's own files. iOS: only folders the user picks. Started 2026-12-24: the web's own Files pane works over a folder on the phone (`mobile/src/native/phone-files.ts` answers it as a Host does). Seen on the Android emulator in an own sample folder (`__dom.sample('files')`): the tree, a folder opening, a Markdown file drawn; and all 29 answers of list, open, save, a save over a changed file refused, new file and folder, rename, copy, delete, count, search and paths outside the folder refused. Still to do: where it opens in the app (asked the user), pictures and other files that are not text, a folder the user picks, the iPhone, changes made by other apps
- [ ] Local workspaces: a folder on the phone as a workspace, where the system gives access to it. Decided 2026-12-24 (user: "1A. 2. Own folde4"): the folder lives in Æven's own folder on the phone and is mirrored with the workspace's copy in Æven Cloud over the app's existing connection; the cloud passes it on to desktops. Built and proven on the emulator between two own folders (`workspace-mirror.ts`, `workspace-mirror-ends.ts`): copies each way, idle passes move nothing, deletes each way, a file changed on both sides keeps both (conflict copy named as file sync names them), folders, ignored names. The Host now takes a file's bytes (`POST /api/workspace-file`, 64 MiB by default, earlier version kept; specs in `packages/api/workspace-files/tests/edit.spec.ts`; live only after a merge and deploy), the app has the transfer for it (`hostTransfer`), a file above the limit is left alone and a failing file no longer stops the rest. Open: a run against a real cloud workspace, which workspaces are kept on the phone and when, triggers, the Files app on iPhone. Asked 2026-12-24 whether the phone can be a full sync device: Android could run Syncthing in the background, iPhone only while the app is open; account data needs the Host's sync on the phone. Decided 2026-12-24 (user: "Keep things lean. No full sync device only for android"): no Syncthing on Android; the cloud mirror is the one way on both platforms, kept small

## Reported 2026-12-22, 16:00

- [x] Glass of the composer's "+" and send buttons gone, the placeholder gone (the "+" button's blur filled the whole composer)
- [~] Bottom corners of the composer 20 px instead of web's 30 px (same cause)
- [x] Avatar popup and composer settings popup do not open; the "+" popup does (popup layer lost its place while the button redrew)
- [x] Composer settings popup 32 px too far left (a parent without an overflow rule counted as clipping)
- [~] "Create link" label outside its button in Share (boxes stacked in one grid cell were laid below each other; 8 places)
- [~] Popups and dialogs open and close with main's new motion (closing was skipped natively)
- [x] To-dos fold open and closed with main's motion — filmed on Android 2026-12-23: a new frame every 16 ms
- [~] Flashes while content loads: opening a chat from the sidebar made the closing sidebar jump ahead for one frame and back (views were placed by the clock on the wall after a mount, which is ahead of the frame when mounting takes long). Android filmed frame by frame, 2026-12-23, 15:00: two chats open without a jump; the iPhone got the same change. Other flashes still to look for
- [x] Switching conversations fades with the loader, as on web
- [x] Created and edited files fold open and closed with the to-dos' motion, on web and native — filmed on Android 2026-12-23: a new frame every 16 ms
- [x] A popup shows fully for one frame before its opening motion starts (seen on film: account menu, image viewer). Gone in the films of 2026-12-23 (account menu, + menu)
- [x] Left sidebar: the content fades in as one; the options and folder icons at the top show at full strength from the start (filmed)
- [x] Left sidebar closing: the options and folder icons stayed in place over the right toggle instead of leaving with the edge
- [x] A movement jumped ahead one frame at its start and stepped back (two clocks: a view placed late was placed by the time on the wall)
- [x] Sign-in on iOS: the heading was cut off at the top and bottom
- [x] The conversation's top fade vanished at once when the left sidebar opened (web hides it too; natively it can stay)
- [~] The conversation scrolls far too fast: a short scroll moves it many times as far. Measured on Android on 2026-12-23: a slow drag of 200 points moves it 194, a flick of 200 points runs on for 465, as the system's own scrolling
- [~] Loading a conversation shifts its layout and does not end at the end of the conversation (0 px moved after the fade; paragraphs were laid out twice, images forgot their size, an old scroll order overtook a newer one)
- [x] Switches in Settings: the knob stood outside the track
- [x] The "?" beside a settings label stands too low (at Recovery key it takes a line of its own, as web's rules give at this width)
- [x] Settings: buttons and the close button are black in dark mode (as on web, whose Settings sets #111 and #000)
- [~] Scrolling the Settings content is janky (Account: 3 of 285 frames late now)
- [x] Bullets and numbers of lists in the conversation are missing (bullets seen; numbers use a CSS counter the app did not know, now added, not seen yet)
- [x] A hard band appears under the top bar after opening and closing the left or right sidebar (React Native cleared every mask and blur with each update of its view). Proven on 2026-12-24: with text under the bar no pixel changes after either sidebar, the options and the composer settings (Android)
- [x] App card: the file details were broken when folded out (row height on touch screens; folding is plain CSS now) — filmed on Android 2026-12-23: a new frame every 16 ms
- [x] App card: long paths scroll sideways instead of ending in …
- [x] App card: the name's pill shows while the header is not pinned. Checked on 2026-12-24 at 12 scroll places: on only while the header is pinned under the top bar
- [x] Starting: opens on the last chat after 1.3 s on the emulator, was 3 s (2026-12-23). The chat and workspace lists and the opened chats are kept on the phone and checked with the server afterwards; signing out deletes them
- [~] App card: its title lies over the buttons right after the conversation loads (sticky parts are placed natively before each frame now)
- [~] Connecting a service (Settings › Connectors) opens an empty page in the phone's browser instead of the sign-in page
- [x] Caching: the last conversations and lists are kept since 2026-12-23. Parsed Markdown is not: measured 2026-12-24, it takes about 10 ms of a switch to a long conversation (400 ms of work on the slow emulator)
- [x] Conversation loader: the avatar and the right toggle disappear for a few seconds after choosing a conversation in the left sidebar
- [x] A conversation can jump away from its end after loading (an old scroll order overtook a newer one)
- [x] Splash logo is larger than the start screen's logo, so one fades into the other at two sizes — same size and place now, and the splash goes only when the start screen stands under it (it faded to an empty screen first); filmed on Android
- [~] Black half circle left of the refresh icon in the scrolled left sidebar. Not seen any more on 2026-12-23
- [x] Grids with explicit rows and columns (versions dialog, phone sheet) were not laid out as grids wider than 768 points. Both have their two columns there since 2026-12-24, seen at tablet size
- [x] An image shown before takes its size from its first frame, also after a restart (sizes of the last 1000 images are kept; on web too). Its loading frame has that size as well, it was 320 points at 4:3. iPhone 2026-12-23, 15:50. An image never shown before still grows from its placeholder, as on web: nothing knows its size yet
- [~] Saving a file opens the share sheet with "attachment-file" as its name instead of the file's own
- [x] Numbered lists that start at another number than 1 restarted at 1 on web (its CSS counter ignored `start`); seen right in Chrome's and Safari's engine
- [x] Sign-in with email: the two lines of the heading stood too far apart (from the fix for code cut off in headings, 2026-12-23; the phone build of 10:11 still has it)
- [x] Web and native: from 10 on, the number of a list item touches its text (room for two characters, `10.` needs three) — the list makes room for its longest number; seen natively, web with the next merge to main
- [~] Scroll to end: button, smooth travel, fading button seen right on Android (filmed 2026-12-23). Following the end while a reply arrives still to compare
- [x] App card: the file details fold open and closed in 360 ms, the conversation stays at its end in every frame (filmed)
- [x] Device Emulator in the right sidebar threw an error; it now opens web's "Continue in Æven Desktop" dialog
- [x] Plugin settings and permission presets were loaded too, though Æven Cloud switches them off
- [x] Recorder: square behind the round glass buttons, the conversation's picture seen through them, buttons cut off at the bottom
- [~] Recorder records on Android: live transcript, on with the screen off, one AAC file (tested on the emulator). Still to test: saving, other apps' sound after the system's prompt, a real phone. iOS has a recorder since 2026-12-23, 16:20, which goes on with the screen locked and after a phone call; it is built and opens, but nobody has recorded with it yet: Apple's microphone question has to be answered by the user first
- [x] Every pane of the right sidebar opened, used and closed on the emulator, 2026-12-23: Files, website and app previews, Browser, Recorder, Terminal, Device Emulator
- [ ] Meeting recorder like the desktop: local Whisper, local speaker labels (asked again 2026-12-22, 18:35, and 2026-12-23, 16:45). No sound of other apps: it needs the screen share question
- [x] The conversation jumped 120 px while the file details unfolded and stopped short of its end; the native scroller now keeps it there in the same frame (filmed)
- [ ] Recorder like Granola: in-person meetings through the microphone, on with the screen locked, transcript and notes afterwards. Calls inside the app (Granola's dialer, iPhone only) need a telephony service: to be decided by the user
- [~] A conversation stood in the wrong place for one frame while older messages loaded (an order for a layout that came late was applied to the old one)
- [~] A tap right after a conversation opens arrives late: JavaScript drew older messages nobody saw. Work after the start 7.6 → 4.6 s on the slow emulator (rows measured 3 screens around the reader instead of 9, unmeasured rows counted). Left: one block of about 2 s when a page of older messages comes in

## Reported 2026-12-22, 19:45

- [x] Sign-in: button text hangs low (web too on phones: 17 px text in lines meant for 16; fixed in the shared stylesheet)
- [x] Sign-in on iOS: the notes are white, web has them black
- [x] Sign-in: inputs (text centred, no automatic capital letters, email keyboard, autofill), field labels 3 px too tall, footer narrower than web's
- [x] Sign-in: band at the status bar is dark on the light page
- [x] Markdown: nested rules of the stylesheet were left out (lists, tables, quotes, diagrams)
- [x] Markdown: table without columns, code and formulas wrapped instead of scrolling sideways, check boxes too small
- [x] A numbered formula on its own line broke in two
- [x] App crashed on a table without a heading row (text size 0)
- [x] Web: exponents at full size, last letter of diagram labels cut off (native draws them right). Formulas were built by KaTeX 0.16 under the stylesheet of 0.19 (since the December dependency update, on main too): both are 0.19.1 now. Diagrams sized their labels with Mermaid's own typeface and drew them in the product's: Mermaid is told the product typeface. Seen on the web page (exponents 14 px at a 20 px base; "Start", "Is it ok?", "Yes", "No" whole) and unchanged on the Android emulator. Reaches web and desktop with the merge to main.

## Found 2026-12-22, evening

- [x] Right sidebar opens with nothing in it: the code button of a preview crashed the whole pane, the web's editor needs a browser page. The code view is native now: colours, line numbers, wrapping, typing, undo, selection, menu, change marks
- [x] Code view: Enter, Backspace at the start of a line and a tap on another line keep the keyboard, the colours and the caret
- [x] Keyboard stays over the conversation after the sidebar with its field closed
- [x] Terminal: keys typed fast went out one request at a time (about 150 ms each); they leave together now, 21 characters in about 0.35 s instead of 3 s
- [x] A new tab in the right sidebar opened out of sight (again on 2026-12-23, 16:42: the Recorder tab without its ×). Android got the order to scroll before it had the tab, or before the strip itself existed; the order waits for both now. Seen right 3 of 3 times after a start and 3 of 3 for a tab just opened
- [x] The chosen tab of the right sidebar was out of sight after a start
- [x] File search: letters typed fast came out scrambled ("app.json" as ".jsonapp") and found the wrong files
- [x] File search: the typed text was invisible (a one-line field without a stated height was 0 high)
- [ ] Code view: in the line being typed in a tab is narrower than in the others
- [ ] Code view: a selection over several lines cannot be stretched with handles
- [x] Versions of a file ("what changed"): crashed the same way; lines, folds and colours are native now, checked with texts of its own
- [x] Versions dialog: the changes covered the versions and the buttons (the row that takes what is left did not give way)
- [x] A tap on a popup also reached what lies under it: the terminal opened its keyboard, a page or list could take the tap
- [x] Settings: logos of the connectors were black discs (pictures that are vector drawings)
- [x] Settings: the chosen tab stood cut off at the left edge
- [x] Things placed at a share of a padded box stood too high, as in "unchanged lines" cut off at the foot
- [x] Right sidebar: a tab whose name gets longer was cut off at the edge (web too)
- [x] App preview: the globe did nothing; it opens the page in a browser over the app
- [x] App preview checked: spinner, light and dark, turning, code, menu, Back
- [x] Install: the dialog opened unseen, under its own blur; also its phone had oval corners and iPhone was chosen on Android
- [x] Text sat up to 3 px low in small discs and buttons whose line is taller than they are
- [x] Start took 2.7 to 7 s before the conversation showed: the Files tab in the closed sidebar had the server walk every project folder at each start (4 s of its time; web too with a Files tab open), and Android sent only 5 requests at a time. Now 1.8 to 2.8 s, the server works 0.4 to 1.6 s instead of 4.7 s
- [x] Æven Cloud: a closed terminal was never ended on the server and closing was tried again at every start. #1243, live since 2026-12-23, 00:54 UTC; checked from the emulator, all five processes gone within 3 s
- [ ] Æven Cloud: opening the Files tab still has the server walk all folders (about 4 s of its time); keep the watch for a while, or watch only the folders shown
- [x] Start from what the phone still knows (list and last conversation) and refresh it then: the rest of the start is waiting for the server
- [ ] A page that has no site of its own (never on Æven Cloud) cannot be opened with the globe
- [x] Opened from a notification or a link, Back closed the app instead of putting it away, so it started from nothing next time (2026-12-23: put away with everything loaded)
- [~] The keyboard sometimes comes up by itself on return to the app (one cause was the tap through a popup)
- [x] A newly opened tab in the right sidebar is wholly in sight, its × clear of the fade (web too); closing it takes the left fade away.
- [ ] The first terminal after a long pause showed its loader for more than 17 s once, while the Mac under the emulator was dozing; the next one started in about 1 s. Measure again with the Mac awake.
- [x] Swiping a long file path of the app card sideways past its end closed the app (Android's stretch effect crashed its renderer). No scroller stretches now, as on web
- [x] Every blur (top bar, popups, behind the left sidebar) was gone after the app had been in the background: Android drops the picture and it was not drawn again
- [x] Back closes the list of agents ("1 agent") instead of doing nothing or leaving the app
- [x] Menus (options, account, +, composer settings), conversation, app card, action row, to-dos and composer compared with web at 360 × 840: same places and sizes
- [x] Switching between chats: the left sidebar's toggle and the options button disappeared for a moment (reported 2026-12-23, 10:20); the loading cover lay over them. Filmed on Android
- [x] The same on web and desktop ("fix everywhere", 2026-12-23): the cover now lies under the bar and still over a docked right sidebar. Checked on the live page with the changed rules, phone and desktop width; not live yet — live since 2026-12-23, 12:11, seen on chat.aeven.io in every frame of five switches; the desktop app gets it with its next build
- [x] A line with a code chip stood 2 to 3 px lower than web's, and lower than the number or the cell beside it
- [x] Footnote markers: the number was not to be seen; in dark mode on web either (white on white)
- [x] Footnote markers sat about 3 points lower than on web: the raise of the text around them (`top`) was not used, and the digit was taken to fill its box. Now within a point of the web's, measured on both (Android, 2026-12-24)
- [x] With a popup open, a tap on the avatar first closed that popup and only then opened the account menu, as if queued (reported 2026-12-23, 10:30): its opening waited for the server's answer about notifications. Filmed: both move at once, and the menu opens 0.3 s sooner on its own as well
- [~] Dragging the left or the right sidebar to its side closes it, following the finger (asked 2026-12-23, 10:35). Seen on Android: slow, flicked, let go early, held, and scrolling the list still scrolls; the same on iOS. A web page or preview in the right sidebar keeps the finger for itself
- [~] Left sidebar: opening and closing a workspace was not smooth natively (reported 2026-12-23, 10:45); every frame laid out the whole list. The GPU now moves the rows (Android, filmed: also at the end of the list and with a quick second tap; iOS, seen in pictures, slowed down)
- [x] iOS: a drag on a sidebar stuck halfway and left the app half covered (reported 2026-12-23, 10:55, simulator). The gesture belongs to the window now; slow pull, early release, flick and scrolling checked with real touches on both sidebars
- [x] iOS: the blur behind the left sidebar goes at once when a pull starts, instead of with the finger. It fades with the finger, and with a tap
- [x] Left sidebar: its content does not fade (reported 2026-12-23, 11:06). While pulled, the text stayed bright almost to the end: the fade followed the slide's time instead of the finger. Seen on Android and iOS. Tapped, it fades as web does: 77 % left after 0.1 s on both, when the panel's edge has nearly passed it
- [x] Left sidebar: Show all and Show fewer do not fade (reported 2026-12-23, 11:14). Filmed both ways on Android, Show fewer slowed down on iOS
- [x] Left sidebar: the Show fewer button "dances" while scrolling (reported 2026-12-23, 11:15). Same place during slow scrolling and a fling, on Android and iOS
- [~] Android: a tap on the composer's + within a second or so of closing Settings is lost (found in the screen comparison) — only seen while the computer was very busy; works on a quiet one
- [x] iOS: inline code in a sentence sits a few points lower than the words around it, also math and footnote marks (seen 2026-12-23, 11:24). Compared with Android in text, lists, quotes, headings and tables
- [x] iOS: a footnote mark stands against the word before it; its 4 points of space are missing (seen 2026-12-23, 11:33)
- [x] A conversation's rows touch where hidden rows stand between them: a picture and the reply below it, no space (web 12 and 16 px). The native CSS read `A ~ B` as `A + B` (found 2026-12-23, 12:08) — 12 and 16 px measured on Android
- [x] The "Published" label of an app's bar lies above its button, which stands empty (labels stacked over each other were not held by their own box; found on iOS 2026-12-23, 12:15); seen right on Android and iOS
- [x] While a reply arrives it jumped 24 points down for a moment at each new block (found 2026-12-23, 12:40)
- [x] While a reply arrives, the words of a list faded in up to three times, and bullets vanished for a moment when a numbered list followed them (found 2026-12-23, 12:45). Android seen right; web has the same fault and gets the fix with the next merge to main
- [x] A list did not grow natively while its reply arrived; its items came all at once at the end (found 2026-12-23, 12:40)
- [ ] A website's bar at 360 px has 45 points for the word "Homepage", which needs 67: natively "Hom…", on web cut on both sides (found 2026-12-23, 12:50). Same CSS, so a change is for both
- [~] Phone: dragging a sidebar to its side does not close it (reported 2026-12-23, 13:03, Galaxy Z Flip7). A finger that starts on the blurred part beside the sidebar was not counted; it is now, seen from eight starting places on the emulator, to be tried on the phone
- [~] Phone: the drag starts unreliably and lags behind the finger (reported 2026-12-23, 13:06): nothing moves until JavaScript has closed the sidebar, and one steep first movement refuses the drag. The native side pulls it alone now, on Android and on the iPhone (there measured with a pretend finger on every frame, 2026-12-23, 14:10; a real finger still to try)
- [~] Phone: buttons react late, as if presses are queued (reported 2026-12-23, 13:05 and 13:35 "no delays etc"). Both sidebars start in the native code the moment they are tapped, ahead of JavaScript: filmed at 60 frames a second with JavaScript frozen for 700 ms (Android; the iPhone the same, measured on every frame; the first opening after a start still waits for JavaScript). Left: the first opening, the time menus and popups take in JavaScript (45 to 95 ms on the emulator), iPhone
- [x] A command's terminal block: the first line stood empty and the mark hung low, because the command wrapped letter by letter; long output lines wrapped instead of scrolling sideways (found 2026-12-23, 12:59). Both seen right on Android
- [~] Phone: two rows of a conversation lie on top of each other: "Took 2m 22s" under the next message (reported 2026-12-23, 13:06, with picture). The stray row belongs to the second turn and stands where the list begins, as it does for a moment while the rows above it are not measured yet. Not reproduced on the emulator in 16 openings with other timings: a row that appears now gets a view of its own instead of the hidden one, which stood at the beginning of the list. To be looked at on the phone
- [~] The word fade is hardly there and not smooth at all (reported 2026-12-23, 13:09 and 13:12): JavaScript stepped it 20 times on a timer. Android fades each word itself now, on every frame (`Ink.kt`; seen right on the emulator, phone build to come). The iPhone fades it through a mask that Core Animation drives (`Ink.swift`; seen right on the simulator). The first paragraph of a reply fades in as a whole, not by word, on the web as well: ask whether it should go by word everywhere

- [~] Every animation runs natively, none stepped by JavaScript (user 2026-12-23, 13:15 and 13:30). Went through all of the web's CSS on 2026-12-23, 16:30: what still changes height (file tree, to-dos, the app card's files) is moved by the UI thread, a new frame every 17 ms without a gap on the emulator. Left: the recorder's wave, drawn from sound as it comes in, and the first opening of a sidebar after a start, which waits for JavaScript once (~0.2 s). To see on a real phone

- [x] iPhone: signed out after the app is ended shortly after a renewal of the sign-in (found 2026-12-23, simulator). iOS keeps the new sign-in cookie in memory for a while before it stores it; an app that ends in those seconds starts later with the old one, which the server refuses (renewed 11:52:09, restarted a few seconds later, refused at 13:50). The app stores its cookies itself at every change now and puts them back at the start (`modules/cookies`). Seen with a local test server: the app ended right after a new cookie started with the old one before, with the new one now. Android kept it already.
- [x] iPhone: the sign-in was renewed every 5 seconds for over two minutes (11:49–11:52 on 2026-12-23, 26 times), until the app was restarted. The account socket tried again every 5 seconds and renewed the sign-in each time, also when the network was what stopped it. It renews once now until a socket opens (shared code: web and desktop get it with the merge; test added). Why the socket did not open in those minutes is not known.

- [x] After closing a sidebar by dragging it, the button that opens and closes it does nothing (reported 2026-12-23). The build of 13:11 kept taking "open" for old news after a pull; `09f0125b6a` replaced that. Emulator, 15:07: opens and closes after six kinds of pull, left and right
- [x] iPhone, long conversation: older messages that load while it scrolls up move the rows about 220 px in one frame (seen in a film, 2026-12-23 15:16). The page corrected the scroll a second time when the row at the top edge was inside a folded group. Seen right in the same chat, 15:28
- [x] iPhone: the scroll-down button stops 68 px before the end after older messages were loaded (7499 of 7567). A message taller than the screen was measured as tall as the screen, so every vertical scroller with one was too short. Now 11047 of 11047; the sidebars also open, close and follow the finger there (19 steps, 15:12)
- [x] iPhone, dark: "Context compacted" is black on the dark background; the summary beside it has the right colour. The web's own CSS says `#000`, so web and Android had it too; the same in the queued message preview (that one not seen on screen)
- [x] iPhone, start: a black flash between the system's start screen and the app's own, in about four of ten starts. The start screen was taken away before the app's was attached; now it waits until that is on the screen (8 of 8 filmed starts clean, 2026-12-23, 16:20)
- [x] Recorder, most important: neither the recording nor the app may go to sleep while it records (2026-12-23, 16:05). As on the web the screen now stays on while recording and while a reply runs. With the screen off or another app in front, the microphone, the app's timers and the network go on (emulator, forced into deep sleep: every second counted, every request answered). Before, all timers stopped, and with them reconnecting. Still to test: a real phone, an hour long
- [~] Recorder: when the system ends the app during a recording, the recording was lost. Since 2026-12-24 its sound is written in a form that can be read however far it got, and the transcript so far lies beside it; the next start saves both to Recordings. A recording that could not be saved, as without a connection, is kept the same way. Seen: 8 of 8 seconds left after the Android app was killed, and the iPhone app finished a file whose writer was killed. Not seen yet: the recording turning up in Recordings, as that saves to the user's account
- [x] Recorder: the screen share popup when a recording starts is weird (2026-12-23, 16:00). It is gone: Android asks to share the whole screen before it gives other apps' sound, and the web on a phone records the microphone alone. Other apps' sound comes back only as an own choice, if wanted
- [~] Recorder: never asks to share the screen (user 2026-12-23, 16:45: "I do not want the question asked", "Follow mobile web"). It records the microphone, as the mobile web does; the switch "Sound of other apps" of 16:25 and the screen share behind it are gone on both systems
- [~] Recorder and dictation: transcribe with local Whisper, as the desktop does (asked again 2026-12-23, 16:45: "with local whisper like desktop"). Android: the desktop's engine and settings run in the app; the Recorder wrote a spoken sample down right, with nothing sent to a server; 11 s of speech take about 4 s on the emulator. Settings › Voice shows "Whisper small" as on the desktop. The model comes when the Recorder is opened or voice input is switched on, with its progress. A phone without a 64-bit processor keeps the server's recognizer. iOS (17:15): the same engine wrote the sample down right in the simulator; it computes on the graphics chip in front and on the processor with the screen locked, where Apple forbids the other. Still to do: a real phone, on both systems; a recording on the iPhone
- [x] Created (reported 2026-12-23, 17:50: "created us spinners etc"): the page did not scroll and pushed the composer off the screen, because only a conversation was allowed to scroll; the cards showed spinners for ever, because reading the colour under the title crashed before the picture was shown. Android: seen right 2026-12-23, 18:02, with the colours of the web, the tabs and both popups
- [x] Inspiration does not load at all (reported 2026-12-23, 17:50): one name of the browser (`HTMLMediaElement`) was missing. All names the web client uses were compared with the app's; no other one takes a page down. Android: all three tabs and their popups seen 2026-12-23, 18:02
- [~] iPhone: the same two pages, with the picture's colour read by its own native code (built for, not seen)
- [x] Popups: an app's popup on Created was as tall as the screen; pictures were cropped to their middle instead of the web's place; a tall popup ran under the status bar
- [x] The first tap within half a second after a start was lost: the start screen took it while fading out
- [x] Android: the app crashed on leaving the screen (home, another app, a site opened in the browser) with a long conversation or a full Created page open, and so started again from nothing. Android stored the state of every view, 644 KB, past its limit; it stores none of them now. Three times out and back on a full Created page without a crash (2026-12-23, 18:07); before, the first time crashed
- [x] Pictures opened from Files never showed, only their spinner: the viewer hides a picture until it has loaded, and natively a hidden picture was not there at all, so it never did. It loads by its address now, as in a browser. Seen right on Android with a PNG and a vector, 2026-12-23
- [x] Pictures drawn as vectors (`.svg`) from the server went without the sign-in and were refused. Their file is read with the app's sign-in now (Android, 2026-12-23)
- [~] Launch dialog: choosing an app icon needed a canvas and `createImageBitmap`, which the phone does not have (found 2026-12-23). The phone's own picture reader makes the icon now (`store-icon.ts`, 2026-12-24): right on Android with own samples (a photo lying on its side, a transparent picture, a file that is none); not tried in the dialog, where it would change the user's app
- [x] Browser: after a page that could not open, the loading line and the reload button never stopped, and a raw white "Error loading page" view covered the pane. Android announces its own error page as one more load that never ends; that signal is left out, and the system's reason stands on the pane's own background. Seen right on Android and the iPhone simulator for a failed page, a reload and a working page after it. The iPhone also lost the failed address; it stays now and the reload button tries it again.
- [x] After a restart on Created, Inspiration or Bots the app opened a new chat; a web reload keeps the page. The app now keeps its address when it leaves the screen and starts there once. Seen right on Android for Created and Inspiration, on the iPhone simulator for Inspiration.
- [x] The name is spelled "Æven" wherever a user reads it (confirmed by the user 2026-12-23, 18:26): 214 lines in 13 of the client's dictionaries said "Aeven", such as "Available in Aeven Desktop". Web and desktop get it with the merge to main.
- [~] The server's own texts: the credit message and the pages after connecting Slack say "Æven" now. Still "Aeven": the names of the models (Aeven Flash, Aeven Image Pro and so on), which many recorded test runs quote, and the question before setting up computer use
- [x] Website preview: after choosing a page the address field keeps its cursor and shows "/" instead of "Homepage" until something else is typed in (found 2026-12-23). A tap takes the focus from a field as in a browser now, unless the page keeps it; scrolling leaves the keyboard. Seen right on Android 2026-12-23, 21:49
- [~] Left sidebar: its opacity fade is to follow the right sidebar's: visible later, with that curve. Hiding should take about as long as showing; it felt shorter (reported 2026-12-23, 18:57, on the phone). Done on Android and filmed: showing 0.58 s, hiding 0.47 s with the rows fading along; before, hiding was over in 0.12 s, because the native side closed it with the opening's timing. The iPhone has the same change, still to be seen
- [~] Settings: opening and closing seem delayed (reported 2026-12-23, 18:59, on the phone with the build of 18:56). Closing redrew all 3,653 elements of the window, since each inherited its "takes no presses"; the window itself refuses them now. Busy after ×, on the emulator: 0.1 to 0.2 s instead of 0.6 to 1 s. Opening: the connector logos had their whole address parsed again at every draw (0.2 s in all), which is gone, and the hidden pages are built in slices that let a tap through (web too). Still there once after a start: 0.9 s of work at the second opening. To be tried on the phone
- [~] Settings: "Getting voice model ready" stood there twice (reported 2026-12-23, 19:01, on the phone): once as the row's state and once over its progress bar. The phone prepares no model any more since dictation is online, so neither shows there; the desktop still says it twice while it downloads
- [~] No pricing in the native app (reported 2026-12-23, 19:03: "still no pricing on native???"). The cause: the live server sells through neither store yet (`billing.store.mode` at its start on 2026-12-23: apple false, google false), so it names no products and the app shows no prices. To do outside the app: create the products in Google Play Console and App Store Connect at the prices of `StoreCatalog.js`, put the stores' keys on the server, and install the app from a test track, since a store tells its prices only to an app it knows. Until then the cards show the web's monthly prices without a button to buy (the user, 2026-12-24: yes); seen on the emulator
- [x] Dictation with the local Whisper was extremely slow on the phone (reported 2026-12-23, 19:05). The user: "lets switch to the web version with deepseek". Dictation and the Recorder transcribe online again, as on the web: `src/roster.ts` leaves the phone's recognizer out. Seen right in the composer on the emulator: 11 s of speech were text after 2.9 s
- [ ] Local Whisper on the phone, to be made fast before it returns: the phone took the build for its newest processor features (ARMv9.2 with SME); the number of threads, that build and the fixed 30 s window are not measured yet. `src/native/whisper.ts` and its module stay for that
- [x] The keyboard stayed open when a sidebar opened while the composer had the cursor (reported 2026-12-23, 19:08). A tap that moves a sidebar closes it now, on film together with the sidebar (Android, 2026-12-23)
- [~] No "…" after status texts and no big dots, anywhere, on web and desktop too (reported 2026-12-23, 19:09 and 19:10, with pictures of the Recorder). Gone: 236 texts end without "…"; the dot beside the Recorder's status and the camera's recording time; the knobs of the sound and video players, whose bars fill without one. The black dot above the play button was that knob, placed natively from the player instead of from its bar. Seen right on Android with a saved recording at rest and playing. Web and desktop get it with the merge to main. Left: the small marks that stand for an error or a warning in lists and beside a failed reply
- [~] Closing the keyboard: the composer jumped down about 0.2 s after the keyboard left, and a sidebar opened then was short for that time (found on film 2026-12-23). The page follows the keyboard frame by frame now, up and down, off the JavaScript thread. Seen right on film on Android with the composer, a list with a search field and the left sidebar; the iPhone still to be seen
- [ ] Connector "Close" (the sales app): its sign-in page answers "invalid_client: The client does not exist on this server" (found by accident 2026-12-23, 19:21; not checked on web). **Cause found 2026-12-24, in the server's code (servers/node `ConnectorService.client`), so web and desktop have it too:** the server registered itself with Close once and keeps that registration for good. Close has dropped it. The server only forgets a dropped registration when Close refuses a token, and a sign-in that fails on Close's own page never gets that far. Needs a change in servers/node and, for now, removing the stored registration on the live server
- [x] Composer settings: Image model, Video model and System voice opened their list below the screen, so nothing seemed to happen (found 2026-12-23, 19:27). `offsetParent` now names the nearest positioned box, as a browser does. Seen right on the emulator for all three
- [x] System voice named the languages by their codes ("af", "am") where the web says "Afrikaans" (found 2026-12-23, 19:44): the engine has no `Intl.DisplayNames`, the system names them now. Seen right on Android; the iPhone has the same change, still to be seen
- [~] Left sidebar: hiding it is too slow, for example after a tap on a session (reported 2026-12-23, 19:52). The slide waited until the new conversation was built; now it starts in the frame of the tap, for everything that folds the sidebar (film on Android: 0.4 s, no gap)
- [x] Choosing a session: "make the transition quick and nice" (reported 2026-12-23, 19:54). The old conversation cuts to an empty page, and the new one shows only 1.6 s after the tap on the emulator **Changed 2026-12-23, 20:20:** every switch redrew all ~400 rows of the sidebar's chat list two to four times (5,000 of 5,170 elements); a row now draws again only when it shows something else (web and desktop too), and a drawing no longer redraws for a variable it does not read. On the emulator a short chat is there 0.85 s after the tap, a long one after 1.5 s, before 1.7 to 3 s. The old conversation now fades out natively with the sidebar until the cover is up.
- [~] iPhone: the app is signed out within two hours after aeven.io was open in its browser (found 2026-12-23, 19:47, from the simulator's own sign-out at 19:07). The site renews the shared sign-in; iOS keeps the cookies of web pages and of the app in two stores, so the app was left with the renewal token the site had used. Android has one store **Changed 2026-12-23, 20:30:** the newest token goes to both cookie stores, before and after a renewal and whenever a page changes one. The simulator's app, signed out by this at 19:07, was signed in again at its next start. To be seen: a renewal after the two hours.
- [~] Both sidebars: the slide itself is too slow, left and right (reported 2026-12-23, 20:01: "again left sidebar animation quicker. it is too slow. same for the right sidebar"). Both take 0.25 s now, in and out, as Android's own drawers do; it was 0.4 s in and 0.6 s out on the left, 0.46 s on the right. The file in `resources/chatgtp` is the Uptodown store app, so ChatGPT's own timing is still to be read
- [x] "the settings modal open and close takes way too long" (reported 2026-12-23, 20:23, with the build of 20:03 on the phone). The web's springs spend half their time on the last pixels, and the section faded in only after the sheet had come. It now rises in 0.28 s with its contents and sinks in 0.2 s; on film 0.31 s and 0.20 s, before 0.92 and 0.45 s. Seen on the phone, 20:47: up in about 0.25 s, gone in 0.19 s, no gap over 10 ms.
- [x] A tap on the avatar shortly after a start can be lost (found 2026-12-23, 20:26, on the emulator: 1 s after the app was ready, and once after 5 s). Tried on 2026-12-23, 21:36, at 21 moments between 1.2 and 5 s after a start: a tap is dropped only while the launch logo covers the page; from the first faint picture of the page every one works.
- [~] "check what happens when clicking another session in the left sidebar. there is jank, selected icon abruptly changes etc. make it smooth" (reported 2026-12-23, 20:32). The ring and the ring with the arrow were two icons that replaced each other. One ring now stays and brightens or dims, and the arrow fades over it (web and desktop too). Filmed frame by frame on Android and iPhone: no gap in the slide. To be seen on the phone.
- [ ] Phone: a motion that starts after a pause often begins with 2 or 3 late frames of 45 to 55 ms (frame statistics of real use, 2026-12-23, 20:48: half of all frames take 8 ms, 5.6 % are late). One part waits on layout and drawing (30 ms), another on the GPU (40 ms).
- [x] "the settings are loading ugly when loaded the first time" (reported 2026-12-23, 20:50). Done: the avatar menu reads the page as it opens, and a page whose answers are there draws at once. Filmed on the emulator: the sheet slides in complete, no spinner
- [~] Landscape ("did you check the phone in landscape??", "there is a lot to be fixed in landscape", 20:50; phone pictures "Left menu needs a max width. Right menu is aligned wrong. Also it does not go to the end of the screen, right side", 20:58; "and check the popups", 21:01). A phone turned sideways keeps the phone's layout now, and widths no longer count the strip beside the camera. Seen on the emulator with the camera on either side:
  - [x] Settings is the phone's sheet, fits, × in reach
  - [x] Conversation: composer on one row, no status bar
  - [x] Keyboard: Android's own editor with DONE no longer replaces the app; to-dos hide while typing
  - [x] Left sidebar 320 px wide, its button beside it, filled up to the edge beside the camera
  - [x] Right sidebar filled to both edges, its rows clear of the camera
  - [x] Popups: "+", composer settings and side lists, avatar, options, agents, sidebar options, browser menu
  - [x] Dialogs: rename (above the keyboard), options, members, workspace choice, camera (shutter was cut off), search
  - [x] Created, Inspiration, Bots, Files, browser with a page, recorder
  - [x] Share dialog, earlier versions, an open file beside its folder tree, pages of Settings, sign-in
  - [x] iPhone 16 Pro simulator: conversation, left sidebar, avatar popup, Settings
  - [x] Device pane, recorder and list of recordings on Android, right sidebar and its menu on the iPhone: seen right 2026-12-23, 21:38
  - [ ] Mobile web sideways has the same faults (Settings, popups; the sidebar's width and the shared dialogs are done; the composer stays as it is)
- [x] Sideways: "fix the alignment!": the right sidebar's "+" menu lay over the tabs, because the keyboard had squeezed the window. A menu now puts the keyboard away first.
- [x] Sideways: "the left sidebar should have a max width. now it just covers everything". At most 320 px on a phone turned sideways, now in the shared style, so the mobile web gets it too.
- [x] The keyboard stayed up after closing the right sidebar while its terminal was in use.
- [x] Folding the phone (inner to cover screen, another density) while the app runs cuts a label that was measured before: "1 age…" with room beside it. Right after a restart. A text is measured anew for each density now. Seen right with the cover screen's size on the emulator, 2026-12-23, 22:01.
- [x] Folding or unfolding started the whole app again beside the one that ran: 1 to 3 s blank, and every fold left one more client at work (found 2026-12-23, 22:01). The client starts once now, and a new window draws it again; keyboard, both sidebars, terminal and Settings work afterwards. The page is still blank for up to a second while it is drawn again.
- [x] The launch logo stood for about 3 s after a visit shorter than 4 s: what the phone keeps for a quick start was deleted, as after a crash. Leaving the app counts as a good start now (found 2026-12-23, 21:37; four short visits in a row: 2.9 to 3.5 s before, 1.1 to 1.2 s after, on the emulator).
- [x] The left sidebar upright has no maximum width: 72 px less than the screen, as before (user 2026-12-23, 22:00: "in portrait mode the left sidebar should not have a max width", "it should behave like it did before"). A narrower one was tried and taken back; the maximum of 320 px is for sideways only.
- [x] Dialogs: "the title stays of the modal. the content scrolls. top and bottom fade" (user 2026-12-23, 22:20, on the phone, sideways). A card taller than the window scrolled as a whole, its title with it. Seen right on the emulator: Rename (with its keyboard), Options, Members, Share, Publish, Launch app, Earlier versions, Inspiration's image, slides and résumé popups. The device setup is changed the same way and not seen yet.
- [x] Sideways with the keyboard up the web's composer is taller than the room left, so its text field lay under the top bar. The top bar hides while one types sideways (user 2026-12-23: "yes"); the composer stays as it is.
- [~] Sideways in light mode: a thin grey line left of the conversation (user and phone 2026-12-23, 22:19). It was the rule of the web's handle for dragging the conversation's width: a touch there left it hovered. Phones have no such handles now, web and native; look on the phone.
- [x] Sideways the composer is the web's own again (user 2026-12-23: "do not change the composer! never asked for that!"). The one-row composer is gone.
- [x] The Files list in the closed right sidebar was drawn again with every change of a workspace file, a few times a second while something builds (web and desktop too). It waits while hidden and reads the changed folders as it shows.
- [x] A tap on a sidebar button drew every column again, the closed Settings window and all rows of the sidebar with it: 400 elements. The frame keeps the columns that did not change, and Settings and the sidebar's contents draw for their own changes only: 56 for the left sidebar, 201 for the right one.
- [x] Every change high up in the page (a sidebar, the keyboard, a popup) gave all 4,100 elements their style anew. It now reaches only those whose rules ask about the change: 16 to 250. With the entry above, the app's own work after a tap on the left button went from about 102 to 35 ms, and its two pauses of up to 167 ms are gone (emulator, 2026-12-23).
- [x] Opening a long conversation blocked taps for 0.8 s: the steps of finished turns, folded under "Took 2m", were all drawn though nobody sees them, 2,400 elements in BiteCount. They are drawn when the fold opens, the first screenful at once. The block is 0.1 s now, 0.5 s the first time a conversation loads (emulator, 2026-12-23).
- [x] The app could stand still for good: no tap arrived any more and a chosen conversation kept its loader (found 2026-12-24, 00:01). When a timer or a listener ended in an error nobody caught, React Native dropped every other task that waited, touches included. Such an error now costs only its own work, as in a browser. Seen on Android with 40 errors a second; before, the same test left the app dead
- [x] Every switch to another conversation also redrew the closed Settings window, on web and desktop too (found 2026-12-24). Going to a long conversation now draws 2,100 elements instead of 4,500 to 5,700
- [~] The left sidebar stuttered as it began to open (found by the test set, 2026-12-24): every session of an open workspace was mounted, 397 rows with 13 on the screen, and the frame that shows them drew all of them. Only the rows near the reader are mounted now, and the longest wait between two frames went from 50 to 67 ms to 17 ms on the emulator. To be seen on the phone and the iPhone
- [~] Tablet size: layout and the rest like the desktop (user 2026-12-24: "also check tablet size. should be like desktop. layout etc"). Follows the web's own widths: above 1024 points both sidebars stand beside the conversation, below that they lie over it. Seen right on the emulator at 1280×800 and 800×1280: sidebars down to the edge, full screen in place with a way back (Back too), Settings clear of the status bar, equal cards in a row, pictures that follow their column, the versions and setup dialogs in two columns, the left toggle above the fade, blur after the window changes its density. The sign-in screen fits an iPad (simulator). Open: a real tablet, and the rest on an iPad
- [x] Between 769 and 1024 wide, web and native alike: in the versions dialog "Close" and "Restore this version" do not fit beside each other, and in the setup dialog the words beside a code get a column of 50 points. Since 2026-12-24 the × closes the versions window there and Restore has the row; up to 900 the code stands below its words. Seen at 800 and 1280 points in the app, at 834 and 1000 on the web
- [x] A switch between conversations still drew each hidden step of a finished turn three times, and every row of the closed Files list four times (found 2026-12-24). Now once each: to a long conversation 1,850 elements instead of 2,170, to a short one 620 instead of 1,120. The Files part helps web and desktop too
- [x] "Something went wrong, trying again in 9s" could not be seen: its letters were see-through, as the web draws them over a moving gradient (found 2026-12-24). The white band moves over grey letters now, and the row unfolds
- [x] Created: its filter pills were cut off hard at the edge; on web they fade where more lie past it (found 2026-12-24)
- [x] Settings could open by itself on a start: the app kept the page it was left at also after the reader had come back and closed it, and an app that then ended at once started there (found 2026-12-24)
- [x] Coming back to the app (and to the web page) made every Files pill of the right sidebar read its folder again and redraw, twice each, also the ones not on show: six pills gave 12 requests and about 80 drawings with the sidebar closed. A pill that is not on show now waits and reads once when it shows; a pane is also no longer drawn again when only the column around it is. Measured on the emulator: 78 drawings on return before, 0 after; a menu draws only its own rows.
- [x] Sign-up screen compared with the web's (2026-12-24): on Android every box stands within 0.1 point of the web's at a phone's 17 px base; the iPhone simulator has the same sizes and gaps (fields 50 high and 86 apart, button 48). The 17 px text in the fields is the web's own rule for touch screens. Still to compare on the iPhone: typing in the fields, the Email label
- [~] Files written, copied or moved by the app were used before the phone had finished them (found 2026-12-24 with the file browser: in this version of the phone's file library these finish later). Two places: the page that lays out diagrams could be opened before it was written, and a downloaded voice model was reported ready before it stood under its name. Both wait now; diagrams seen drawing afterwards, the download not run again
- [x] Menus drew their rows twice on opening (found 2026-12-24 while counting drawings): the list is measured hidden and then shown, "hidden" is inherited, and every row was drawn again for that one word although the hiding is done once on the list. The comparison now leaves it out: the "+" menu opens with 67 drawings instead of 97, the session options with 51 instead of 92; all 13 screens unchanged. In the shared menu the rows are also no longer rebuilt when the list is placed (spec in `atoms.client.spec.tsx`, fails on the old code). Left: closing a menu still draws its rows once more, and the avatar menu draws about 200 elements while closing
- [x] The avatar menu was drawn again whole every time the notifications were read, also when the answer was the same as before: three times while opening and more around closing (found 2026-12-24 by recording what changed per drawing). It keeps the list it shows when a read returns the same values, on web and in the app: 50 drawings to open instead of 122, 50 to close instead of about 230 (emulator). Spec in `account-menu.client.spec.tsx`, fails on the old code
- [~] The left and the right sidebar open and close in the same time and feel the same in speed (user 2026-12-24: "The left and right sidebar should open and close in the same time. They should feel the same in speed"). Both took 250 ms already but ran on three different curves (left opening, left closing, right). Now one curve for both, opening and closing (user, same day: "Same easing curves"). Emulator 2026-12-24: both open in 30 frames and close in 16, no late frame; 13 screens unchanged. To be felt on the phone
- [ ] Told of a state above: an element whose style depends on an attribute of an element above it (the left sidebar's header, its content, the cluster, on `data-sidebar-collapsed` of the frame) is only restyled when a value it reads changes with that attribute. Found 2026-12-24: giving both sidebars one curve took that changing value away and the left sidebar opened empty (pushed for some minutes in `2a232b6fe3`, repaired in the next commit by writing the same curve apart for the closed state). The engine has to tell these elements by their selectors alone; the two rules in `AppFrame.module.css` can then be one
- [ ] Touch screens, web and native: the New Session and options buttons of a workspace show only on hover (user 2026-12-23, 18:37: "Touch screens on web.. yes no hover. What would be the most elegant solution"). Proposed: an open folder shows both, a closed one stays clean; one CSS rule for both, which replaces the app's own `keeps-hover`. The user: put it at the end of the list, the bugs come first (2026-12-23, 18:44)
