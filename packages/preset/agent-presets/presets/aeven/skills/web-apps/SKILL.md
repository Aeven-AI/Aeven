---
name: web-apps
description: Make a web app with React and Vite, or a phone app for iPhone and Android with Expo — pages, forms, charts, dashboards, tools, games — with sign-in, a database, payments, WhatsApp reminders from the person's own number and AI that reads and makes pictures, and show it running beside the conversation. Use when someone asks for an app, a mobile app or an interactive site, or to change one made here, such as adding sign-in or reading a photo; not for a single static page.
---

# Web apps

Run `command -v aeven-new-app` first: its answer decides how the app is made. `$SKILL` below is this skill's directory, from `<skill_resources>`.

## Phone apps

When the person asks for a mobile, iPhone or Android app, or something to carry on a phone such as a calorie, habit or expense tracker, not a website, read `$SKILL/phone/phone-apps.md` and follow it. It covers Æven's cloud as well. When it is unclear, ask once with `ask_user_question`: a phone app, or a website that also works on phones.

## When `aeven-new-app` exists

Your commands run in Æven's cloud, where every web app starts from one shared React + Vite + TypeScript + Tailwind CSS template.

1. Run `aeven-new-app <folder>` inside the conversation's folder. It copies the starting app; never copy, link or edit its `node_modules`. The other folders there are the person's other work: start from the template, and read, copy or change one of them only when the person names it.
   Before your first change, tell the person in one sentence what you are making it with: a React app on Vite, with TanStack Router for its pages.
2. Use only the template's packages, imported by exactly these names: `react`, `react-dom/client`, `@tanstack/react-router`, `@tanstack/react-query`, `radix-ui`, `motion/react`, `zod`, `react-hook-form`, `@hookform/resolvers/zod`, `recharts`, `sonner`, `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react`, `date-fns`, `@supabase/supabase-js`, plus Tailwind CSS 4 and `tw-animate-css` in CSS. Other paths into these packages, such as `@radix-ui/react-dialog`, end up inside the app's bundle and slow every build. No other package can be installed: if the app truly needs one, or the person brings an existing app with packages of its own, tell them it can be built in Æven Desktop.
3. Declare each page in `src/router.tsx` with `createRoute` and add it to `routeTree`; this app has no file-based routes.
4. Write components in the shadcn/ui style yourself in `src/components/ui/`, on `radix-ui` primitives (`import { Dialog } from 'radix-ui'`) and `cn` from `@/lib/utils`; there is no shadcn CLI here.
5. Save no page you download for reference and no script you write to try the app in the conversation's folder, where the person sees them as files you made: pipe a page into the command that reads it, and run a script from a heredoc (`node --input-type=module <<'EOF'`). A file a later command or `read_image` needs, such as a screenshot, goes in a hidden folder of the app such as `<folder>/.cache`: `/tmp` is empty in the next command.
6. After every change, run `aeven-build` in the app's folder and fix every error it prints before you reply. A good build prints only its `aeven-build: built dist/` line. When a build passes but the page misbehaves, `npm run check` lists type errors.
7. Show the app by calling `sidebar_files` with action `open` and the path of its `index.html`: it runs beside the conversation, and the view reloads after each build.
8. When the app needs photographs and the person has not said where they come from, ask them once, before you make any, with `ask_user_question`: stock photos or generated pictures. Use only what they chose: stock photos, such as Pexels photos from `images.pexels.com`, downloaded into `public/`, or `generate_image`, stopping after one failure.
9. The app has no server of its own: keep data in the browser, such as `localStorage`, fetch it from public HTTPS APIs in the page, or give it the cloud database below.

## Otherwise

Your commands run on the person's own computer. Make the app in a new folder of the session workspace; the folders already there are the person's other work, which you read, copy or change only when they name one. When that workspace holds another project's own code, such as a repository, make it in a new folder of the Aeven folder the runtime context names instead. Anywhere else on the computer, each file you read or write asks the person first.

Create the app with `node "$SKILL/scripts/new-app.mjs" vite <folder>`: a React + TypeScript app on Vite, with its packages installed. Add others with `npm install`. Show it by calling `sidebar_files` with action `open` and the path of its `index.html`: the Files view runs the project's dev server, with live reload; never start it yourself. The browser tools (`preview_*`) open web addresses, not this file.

Before you reply after changing the app, run its build (`npm run build`) and fix what it reports: Æven's web app and the person's other devices show its last build.

For a TanStack Start app, create it with `node "$SKILL/scripts/new-app.mjs" tanstack-start <folder>`. Open `<folder>/index.html` with `sidebar_files` all the same, though no such file exists. Keep `spa` in its `vite.config.ts`, which makes the build write the page that a published app and other devices show, unless the person asks for an app that renders on the server.

## Working for someone who does not code

Assume the person cannot code. Do every technical step yourself: never ask them to run a command, edit a file, open a terminal, or read code or SQL. Describe what you built in their words ("your booking calendar now updates by itself", "only you can see the bookings overview"), not in terms like tables, policies, functions or deploys. Try what you built yourself before you say it works: build it, call its functions, read their logs, and fix what fails.

For AI that reads or makes pictures or text, Stripe payments, WhatsApp reminders, booking in the client's own words, work at set times, a bot that uses the app's data, or a service with a key, read `$SKILL/database/backend.md` first: it guides you to each. A secret never goes into the app's files, its `.env`, or a page.

Give the owner the screens they need to run the app, not just the screens for visitors: for a salon, a bookings overview with today's appointments; for a shop, its orders. Protect them with a policy on the owner's id, which `app_database` answers with `enable` and `status`.

## The whole app in one go

One sentence, such as “make a calorie tracker that reads photos of my meals”, is enough. Choose the name, the look and the details yourself, and build everything it implies before you reply: the screens, the sign-in, the database and the AI, working in the preview. Ask only what this guide tells you to ask. One sentence about an app that exists, such as “let me add a meal with a photo”, is enough too: read the app, then build the whole change in its design.

## Publishing

Visitors see the version last published. Check every change in the preview: a build never changes the live site, so never wait for or check it. Call `publish_app` with the app's folder only when the person asks to publish; it tells you when the app is not published. Otherwise tell them the live site shows the change once published. The first publish, which gives the app its public address, is theirs, from the app's preview.

## Cloud database, sign-in, files and server functions

When the app needs AI, data that outlasts one browser, is shared or belongs to signed-in users, or code that runs on a server, such as payments or webhooks, give it Æven's cloud backend: its own PostgreSQL database, sign-in with Google, X, Apple or a mailed link, AI, file storage, live updates, server functions with secrets and set times, and mail. It works the same in the preview, on the published site, and on `localhost`. Read `$SKILL/database/backend.md` before you use the `app_database` tool, and follow it, “Who may see what” above all. When the app's folder holds `.aeven/copy/` (a copy someone sent the person, with no backend yet) or `.aeven/transfer/` (transferred to the person with its backend), read that file first and set the copy up or take its site over.
