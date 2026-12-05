---
name: web-apps
description: Make a web app with React and Vite — pages, forms, charts, dashboards, tools, games — and show it running beside the conversation. Use when someone asks for an app or an interactive site, not for a single static page.
---

# Web apps

Run `command -v aeven-new-app` first: its answer decides how the app is made.

## When `aeven-new-app` exists

Your commands run in Æven's cloud, where every app starts from one shared React + Vite + TypeScript + Tailwind CSS template and builds in a fraction of a second.

1. Run `aeven-new-app <folder>` inside the conversation's folder. It copies the starting app; never copy, link or edit its `node_modules`.
2. Use only the template's packages, imported by exactly these names: `react`, `react-dom/client`, `@tanstack/react-router`, `@tanstack/react-query`, `radix-ui`, `motion/react`, `zod`, `react-hook-form`, `@hookform/resolvers/zod`, `recharts`, `sonner`, `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react`, `date-fns`, plus Tailwind CSS 4 and `tw-animate-css` in CSS. Other paths into these packages, such as `@radix-ui/react-dialog`, end up inside the app's bundle and slow every build. No other package can be installed: if the app truly needs one, or the person brings an existing app with packages of its own, tell them it can be built in Æven Desktop.
3. Declare each page in `src/router.tsx` with `createRoute` and add it to `routeTree`; this app has no file-based routes.
4. Write components in the shadcn/ui style yourself in `src/components/ui/`, on `radix-ui` primitives (`import { Dialog } from 'radix-ui'`) and `cn` from `@/lib/utils`; there is no shadcn CLI here.
5. After every change, run `aeven-build` in the app's folder and fix every error it prints before you reply. A good build prints only `aeven-build: built dist/`. When a build passes but the page misbehaves, `npm run check` lists type errors.
6. The app's `index.html` opens it beside the conversation, and the view reloads after each build.
7. The app has no server: keep data in the browser, such as `localStorage`, or fetch it from public HTTPS APIs in the page.

## Otherwise

Your commands run on the person's own computer. Create the app with `npm create vite@latest <folder> -- --template react-ts`, install what it needs, and open its `index.html`: the view beside the conversation runs the project's own dev server, with live reload.

For a TanStack Start app, create it with `npx @tanstack/cli@latest create <folder>`. It has no `index.html`; open `<folder>/index.html` all the same, because that path stands for the running app. A published app is static files, so before the person publishes it, set `spa: { enabled: true, prerender: { outputPath: '/index.html' } }` in the `tanstackStart()` options in `vite.config.ts`.
