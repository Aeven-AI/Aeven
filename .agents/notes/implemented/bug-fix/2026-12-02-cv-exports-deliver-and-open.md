# Agent Note: CV exports deliver their page, list a first build as created, and open a PDF in the browser on Aeven Web

Status: implemented

English | [中文](2026-12-02-cv-exports-deliver-and-open.zh.md)

## Problem

A CV built in Aeven Cloud on 2026-12-02 showed four faults. The exporter's `read_image` calls on its page previews failed with `EACCES`: `mkdtemp` creates each preview folder with mode `0700`, which clears the ACL mask under the shared `.aeven-previews` root, so the Host's user could not open the pictures in the same turn. The turn-end repair recorded in [the Host-access note](2026-11-28-sandbox-files-open-to-the-host.md) covers later reads only, and the folders of that turn were still closed afterwards. The first export failed on a full account disk and left an empty `cv.pdf`, so the next export listed the PDF as edited and the Word file as created, one first build split across two blocks. The CV skill listed `cv.pdf`, `cv.docx` and `cv.pages` as outputs, so `cv.html` never reached the file list. On Aeven Web a PDF in the file list downloaded, because the Files sidebar has no viewer for documents and the web has no desktop application to hand them to.

## Decision

The CV and slides exporters create preview folders through `scripts/preview-folder.mjs`, which gives a folder under a configured `AVN_EXPORT_PREVIEW_DIR` mode `0770`; a folder in the system temp folder stays `0700`. The bash tool counts a declared or detected output that was empty before the command as created, so a file a failed write left behind joins its first build's created block. The CV skill runs render and export in one call with `cv.html` among the outputs, hands the page over with the other files, and says that the Pages file is made only on a Mac with Pages. On a page where the Host cannot open paths, a produced PDF opens in a new browser tab, from its stored copy when one was recorded; the tab opens within the click, before the sidebar is asked, so the browser keeps the user activation it needs.

## Alternatives considered

- **Repair every preview folder from the Host.** Rejected: only a file's owner may change its mode, and the exporter owns the folder at the moment it creates it.
- **Show a PDF in the Files sidebar.** Rejected for now: it needs a document viewer in the sidebar, while the browser's own viewer is already present on every web reader.
- **Write Pages files without the Pages app.** Rejected: the open-source writers are alpha or read-only and do not reproduce a template's layout; Pages files stay tied to a Mac.

## Consequences

The model reads CV and slide previews in the turn that made them on the hosted Host. A file that was empty before a command now reports created even when the user had made it empty on purpose. Aeven Web opens PDFs in new tabs; the desktop app still hands them to the default application. A cloud-built CV delivers HTML, PDF and Word; a Mac with Pages adds the Pages file. `packages/preset/agent-presets/tests/preview-folders.spec.ts`, the empty-file cases in `packages/shell/tool-bash/tests/tools.spec.ts`, and the PDF cases in `packages/client/ui-deliverables/tests/file-links.client.spec.ts` cover the three behaviors.
