# Agent Note: Template Pictures Beyond Covers Load From the Hosted Web App

Status: implemented

English | [中文](2026-12-08-template-pictures-beyond-covers-load-from-the-hosted-web-app.zh.md)

## Problem

The Inspiration galleries ship every picture of every template in the web assets: twenty slide pictures for each of 36 presentation templates and one to four page pictures for each of 40 CV templates, about 12 MB. The desktop installer carries all of them, and each slide template adds about 280 KB, so a gallery of 200 templates would add about 56 MB of pictures a reader only sees after opening a card.

## Decision

A template's cover, its first picture, stays in every deployment's web assets, so the card grid draws without a network. The other pictures are fetched from an origin the deployment names.

`@aeven/client-ui-imagine`'s Host half takes `templatePicturesUrl`, an origin without a path, and states it in the served page as `__AVN_IMAGINE__`. The browser half builds every template picture URL in `templatePictureUrl`: the page's own assets for a cover or when no origin is stated, otherwise that origin. The desktop overlay sets the origin to the hosted web app, `https://chat.aeven.io`, overridable with `AEVEN_TEMPLATE_PICTURES_URL`. The web and hosted compositions leave it unset.

`@aeven/web-frontend`'s `files` excludes `slide-NN.webp` and `page-NN.webp` above `01` under `dist/slide-templates/` and `dist/cv-templates/`. The desktop package set installs that package from its tarball, so the installer holds covers only. The hosted Host runs from a repository checkout whose `dist/` is the whole build, so it keeps serving every picture.

## Alternatives considered

**A dedicated static location outside the repository.** It would also take the pictures out of git, but needs a new upload step and a server route in production. The config names an origin, so moving there later changes one value and deletes the folders.

**Download templates and their skill from the cloud.** New templates would reach the desktop application without a release, but the gallery and the built-in skill would need one version, a cache and an offline fallback. The template list and the design systems are small and stay bundled.

**Prune the pictures in the desktop seed store.** The seed pruning rules apply to third-party packages only; first-party packages ship what they publish.

## Consequences

The hosted web app must keep running from a build that contains every picture: a hosted deployment installed from the published `@aeven/web-frontend` package would serve covers only and needs its own `templatePicturesUrl`. A desktop build shows a template's other pictures only after the hosted web app has deployed that template. Offline, the desktop popup shows the cover and empty pictures for the rest. The repository still holds every picture.

## Verification

`pnpm pack --dry-run` in `apps/web` lists 36 `slide-01.webp` and 40 `page-01.webp` files and no other template picture. The built Host half accepts `https://chat.aeven.io`, refuses an origin with a path or without a scheme, pushes the `__AVN_IMAGINE__` row when configured and subscribes to nothing when not. `https://chat.aeven.io/slide-templates/dark-pills/slide-02.webp` and `https://chat.aeven.io/cv-templates/black/page-02.webp` answer 200 with `image/webp`.
