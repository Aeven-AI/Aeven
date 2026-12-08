---
name: visual-work
description: The build-and-look loop for anything a person looks at — a web page, an app screen, a slide deck, a document layout, a poster, a chart. Use before building or restyling a visual artifact, and whenever a request is judged by how something looks.
---

# Visual work

Visual work follows one loop, and the loop is the work.

1. **Recon first.** Verify the renderer, the browser and the network before building anything. Treat a capability as unproven until you have seen it work in the renderer you will ship to.
2. **Choose real type.** Self-host two or three variable fonts; the system font stack is the clearest sign that nobody decided.
3. **Build in separate files.** Split markup, styles and scripts by concern rather than writing one oversized document.
4. **Capture, look, fix, repeat.** Render it, look at the capture, fix what is wrong, and look again. Ten looks is the floor and twenty is ordinary; a visual artifact you have looked at twice is unfinished.
5. **Report once the render is right.**

When the work needs photographs and the person has not said where they come from, ask them once, before you make or fetch any, with `ask_user_question`: stock photos or generated pictures. Use only what they chose: stock photos, such as Pexels photos from `images.pexels.com`, saved beside the work, or `generate_image`, stopping after one failure.

Make the work in a new folder of its own. The folders already in the conversation's folder are the person's other work: read, copy or change one only when the person names it.

Generated images are displayed at their tool calls; do not embed them again in the reply.
