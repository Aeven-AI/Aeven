# Agent Note: Share dialogs open on what the page knows

Status: implemented

English | [中文](2026-12-17-share-dialogs-open-on-what-the-page-knows.zh.md)

## Problem

The Created page asks the Host which of its cards have a public link, to draw their badges, and kept only each link's URL. Its share dialog then asked the Host again, so a shared file's dialog opened without its link and its picture for about 300 ms. A file without a link waited 430 to 640 ms for the Aeven API to draw its card. The link manager showed every link by its link card, a coloured 1200×800 image, in a 60px disc, where a file's own thumbnail was already in the browser.

## Decision

The message share plugin keeps the last answer about each message's and file's link for as long as the page is open, from the Created page's badge lookup, from earlier dialogs, and from creating and deleting links. A dialog opens on that answer before its first paint and takes over what the Host finds when asked again behind it, unless the reader created or deleted the link meanwhile.

`shareLinks.prepare` readies a file's dialog. The Created popup calls it as it opens, which loads the stored card of a link that exists. With `draw`, called when the pointer or the focus reaches Share, it also has the API draw the card of a file without a link; the dialog then waits for that drawing instead of asking for a second one.

The link manager shows a shared file by the picture its Created card shows. A listed link names its file only by a hash of its workspace path, so the Created page registers the files that have pictures through `shareLinks.registerPictures`, and the Host's file lookup, the one the badges use, says which link is whose. A shared message, and a file without a picture, shows its link card cropped to its text, on the disc's grey.

## Alternatives considered

**Draw the card of every file whose popup opens.** It would remove the remaining wait for a file without a link, but it sends the file's picture and name to the Aeven API for files the reader never shares. Drawing starts when the reader reaches for Share instead.

**Have the Host name each link's file in its list.** The Host would have to scan every Session's files and hash their paths on each list call, while the browser already holds the Created list and asks the same lookup for its badges.

**Crop the link card for files as well.** A card shows a file's picture inside a white sheet on a coloured ground, so a disc of it shows little of the file.
