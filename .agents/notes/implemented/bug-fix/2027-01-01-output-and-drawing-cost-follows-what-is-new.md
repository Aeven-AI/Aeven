# Agent Note: Output and drawing cost follows what is new

Status: implemented

English | [中文](2027-01-01-output-and-drawing-cost-follows-what-is-new.zh.md)

## Problem

Three places redid work over everything they held whenever a little was added:

- `terminal-bash` trimmed its bounded output for every chunk. Once a command had printed more than `maxReadBytes`, each chunk split the whole kept text into characters and measured them one by one, which held the Host's event loop for 7 ms per 4 KB chunk.
- The Sketch sheet cleared its canvas and painted every stroke again on each pointer move: 36 ms for a drawing of 50 strokes in a software-rendered browser.
- The recorder wrote its level variables on the pane's root 60 times a second. Custom properties inherit, so each write restyled the whole transcript.

## Decision

`BoundedTextBuffer` trims when its text is read, and otherwise once per `maxBytes` of appended characters. The returned text and its `truncated` flag are the same as when every chunk was trimmed, because each limit keeps an end of the text. The buffer holds a little over twice its limit at most for single-byte text.

The Sketch sheet draws the stroke in progress on a second canvas above the drawing and paints it onto the drawing when it ends. The exported picture comes from the drawing's canvas. Both canvases are positioned over the sheet: in flow, the canvas took its height from its own width and height attributes, so only the top 75 px of the 320 px sheet could be drawn on.

The recorder writes the levels on the meters' row.

## Alternatives considered

**Keep terminal output as a queue of chunks with byte and line counts.** It trims without reading kept text, but every read then joins the chunks and a limit inside a chunk needs its own handling. Trimming less often costs 0.02 ms per chunk.

**Extend the sketch's path on the same canvas.** Painting only the newest segment doubles the soft edge where segments meet, and the phone app keeps every painted path as an element of its own.

**Redraw the sketch once per animation frame.** Browsers already deliver pointer moves once per frame, so the cost of one redraw stays.

## Consequences

Sketch keeps two canvases of the sheet's size in memory while it is open.
