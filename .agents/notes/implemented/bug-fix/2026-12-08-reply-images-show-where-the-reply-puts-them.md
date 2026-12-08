# Agent Note: Reply Images Show Where the Reply Puts Them

Status: implemented

English | [中文](2026-12-08-reply-images-show-where-the-reply-puts-them.zh.md)

## Problem

A reply that showed screenshots a command of its Turn had produced lost them once the Turn closed. `replyImageVisible` hid a reply image that the closed Turn's tail also draws, so a grid of screenshots turned into empty 4:3 tiles with only their captions, and a single image read "Image not shown" with its path. The tail row drew the images at the end of the Turn, away from the text that named them.

## Decision

- A reply always draws the images it shows. `replyImageVisible` hides only an image whose source is neither a generated image nor a stored attachment of the Turn.
- The `read-images` Turn data records `shown`: the attachment ids `reply-images/stored` recorded for the replies of the Turn. `TurnTailNodeView` passes them to the tail owner as `shownImages`.
- The deliverables tail row leaves out of its image block a produced image whose stored copy is in `shownImages`; its row stays in the file table.

## Alternatives considered

**Keep the tail as the only place an image shows and drop it from the reply.** The reply's captions and order describe the images; moving them to the end of the Turn leaves the text naming pictures that are not there.

**Draw the image in both places.** The same screenshot would appear twice in one Turn.

## Consequences

- An image a reply shows by its workspace path without a stored copy is not in `shownImages`, so the tail draws it as well.
