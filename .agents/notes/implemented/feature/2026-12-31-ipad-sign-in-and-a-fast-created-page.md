# Agent Note: The iPad in the first store version, and a Created page that opens at once

Status: implemented

English | [中文](2026-12-31-ipad-sign-in-and-a-fast-created-page.zh.md)

## Problem

The phone app's first store version runs on the iPad as well. There the sign-in screens had no animated mark in their black half, and a popup whose blur fades showed square corners. On the web the mark's arrival dropped frames, because every step redrew two large blurred layers.

The Created page took 1.6 to 1.8 seconds from a tap to visible cards on a simulator, and froze for up to 1.8 seconds while scrolling. The server answered in 0.2 seconds. SVG files showed a file icon instead of a picture.

## Decision

**The mark.** The arrival and the breathing are CSS animations of opacity and transform with the website's values; GSAP moves only the light. The phone app draws the same layers from pictures in `mobile/assets/sign-in/`, above 1024 points only.

**The consent screen.** Its points are centred with their icons, and Sign out is the light button the other sign-in screens use.

**Fading blurs on iOS.** The blur is cut to its box's corners, and the box's own colour is painted over it, as a browser paints them.

**Created, in the shared page.** It opens with 24 cards and adds 12 at a time, two screens ahead. A card is memoized and gets the same address list for the same artifact, so a new batch draws only its own cards. A list read again keeps unchanged artifacts, and the same list when nothing changed. The addresses handed to the service worker are built only where one exists.

**Created, in the phone app.** The native stylesheet property `entered` tells a box that its entry fade is over, because `@starting-style` has no native equivalent and the page waited for the end of that fade until its time limit. A picture that covers a stated box reports its load without reading the file a second time on iOS. The app reports its connection to an `https` server as multiplexed, so eight pictures load at once.

**SVG files.** The Host draws their card picture (`artifact-previews/src/drawing.ts`). The phone app reads a file of its server that the system cannot draw as a picture as a drawing, since a stored copy's address does not name its type.

## Alternatives considered

**Filling the card with every SVG**, as with photos, was rejected: it cuts logos off at both sides.

**Keeping batches of 48 cards** was rejected: a phone draws a batch in one go, which held it for 0.37 seconds even with memoized cards.

## Consequences

Measured on simulators: Created opens in 0.2 to 0.4 seconds, and the longest freeze while scrolling is 0.1 to 0.4 seconds. A real phone and Android were not measured. A change to the website's mark has to be copied to the stylesheet, and its pictures to the phone app.
