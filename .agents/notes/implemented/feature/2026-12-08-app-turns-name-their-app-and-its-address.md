# Agent Note: App Turns Name Their App and Its Address

Status: implemented

English | [中文](2026-12-08-app-turns-name-their-app-and-its-address.zh.md)

## Problem

On 2026-12-07 a hosted conversation built a salon booking app over eight Turns. Four things in it stopped a person who does not code:

- The first `app_database` `sql` call of a new app asked for approval. `deletesData` matched the bare word `delete`, which a foreign key's `on delete set null` and a policy's `for delete` both hold. The approval named the site's generated name, such as "talent-beef-drive", which the person had never seen.
- Only the first Turn showed the app card. Later Turns changed `.tsx` and `.css` files through `bash` and built; the produced-files check records the watched file types a command's text names, and no command named `.html`, so those Turns recorded no page and the newest Turn had no Preview button.
- Asked for the app's sign-in address, the model answered `https://something.aeven.app`. No tool result or prompt text held the site's address or whether it was published.
- Scripts the model wrote to try the app were saved in the conversation's folder, which lists them for the person beside their app.

## Decision

`deletesData` leaves out quoted names, `on delete` and `for delete` clauses, and `grant` statements before it looks for `drop`, `truncate` and `revoke`, and for a `delete` whose statement has no `where`. A `delete` with a `where` runs without asking: the second conversation stopped a second time when the model removed the booking its own test had made, and the owner asked for a build that never waits on a card. Such a `delete` can still remove rows the model did not make. The approval names the app by the folder the model passed.

`tool-bash` gains `detectAppBuildOutputs` (default `dist`, `build`). A foreground command without `output_files` that works in a folder holding an `index.html` is checked for `<folder>/<output>/index.html`; when the command leaves one new or changed, the folder's own `index.html` joins `producedFiles` as changed. No copy of it is stored or shared, so the model-visible result is unchanged. The existing app card then shows on every Turn that builds the app.

`app_database` `enable` and `status` end with whether the app is published and at which address, and say that visitors see the version last published. The web-apps skill's `backend.md` tells the model to name that address and never guess one, and the skill tells it to run its own test scripts from a heredoc. The skill also tells it to use stock photographs and to call `generate_image` only when the person asks for generated pictures: a second conversation the same day generated one picture after another for an app nobody had asked pictures for.

A third conversation, run after these changes, asked for no approval and generated no picture, and spent ten calls on a visitor's booking that PostgreSQL refused with `42501`: the page inserted with `.select()`, which needs a select policy, and the policy's free-time function read bookings as the visitor. `backend.md` now states both rules and that `app_database` cannot act as a visitor. The skill also says that `/tmp` is empty in the next command, after four `read_image` calls on photos saved there failed. The owner then asked that the choice between stock photographs and generated pictures be the person's: the skill has the model ask once before it makes any.

In that conversation's preview the app's menu links to parts of its home page, such as `/#shop`, did nothing. The page script handed every link to an `.html` page other than `location.pathname` to the app, and a folder's index is shown at `/` while the link resolves to `/index.html`. The script now compares both as page files, so a link to the page already shown scrolls it.

## Alternatives considered

**Derive the app from the Turn's commands in `session-turn-outline`.** The projection reads events only; it cannot tell that a folder is an app or that a build ran, and a `cd` target does not give a path in the form the other produced files use.

**Record the build page `dist/index.html`.** The card would be named `dist` and open the build output, not the app's page the preview serves.

**Ask for approval only when the database holds rows.** It needs a second request to the Aeven API before each statement and still asks for the same setup statements on a second migration.

## Consequences

Each foreground command in an app folder costs two more `stat` calls per build output before and after it. A build a command runs in the background or after detaching records no page. An app without a database still has no tool that answers its address.
