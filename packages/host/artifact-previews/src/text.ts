/**
 * A Markdown or plain text file set as a document page for its card picture: white paper, document type, the file's
 * opening only. The page loads nothing from the network, so it draws the same offline.
 * @module @aeven/host-artifact-previews/text
 */
import { marked } from 'marked'

/**
 * The page's own styles: a plain document on white paper, in the system's sans face. The page is laid out 960px wide and
 * its side margins are 7.14% of that, so its text starts where the card's 16px-inset title starts on a 224px card.
 */
const STYLE = `
html,body{margin:0;background:#fff}
body{padding:69px;color:#1f1f1f;font:28px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;overflow-wrap:anywhere}
h1{font-size:48px;line-height:1.2;margin:0 0 28px;font-weight:650}
h2{font-size:36px;line-height:1.25;margin:40px 0 16px;font-weight:650}
h3{font-size:31px;margin:32px 0 12px;font-weight:650}
p,ul,ol,blockquote,pre,table{margin:0 0 22px}
ul,ol{padding-left:40px}
blockquote{padding-left:14px;border-left:3px solid #e2e2e2;color:#555}
code{font:24px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;background:#f3f3f3;border-radius:4px;padding:1px 4px}
pre{white-space:pre-wrap;background:#f6f6f6;border-radius:6px;padding:12px}
pre code{background:none;padding:0}
table{border-collapse:collapse}th,td{border:1px solid #e2e2e2;padding:5px 9px;text-align:left}
img{display:none}
a{color:#1f1f1f}
hr{border:0;border-top:1px solid #e2e2e2;margin:18px 0}
pre.plain{background:none;padding:0;border-radius:0;font:28px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
`

/** Escape text for an HTML text node. */
function escape(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/**
 * The document page for a file's opening.
 * @param text - the file's opening.
 * @param markdown - whether to read it as Markdown; plain text keeps its lines.
 * @returns a complete HTML document.
 */
export function documentPage(text: string, markdown: boolean): string {
  // A Markdown file's YAML front matter is metadata for a site generator, not the document's opening.
  const opening = text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u, '')
  // Raw HTML in a Markdown file is shown as text: the picture never runs or loads what a file embeds.
  const body = markdown
    ? marked.parse(opening, {
      async: false,
      gfm: true,
      renderer: Object.assign(new marked.Renderer(), { html: ({ text: raw }: { text: string }) => escape(raw) }),
    })
    : `<pre class="plain">${escape(text)}</pre>`
  return `<!doctype html><html><head><meta charset="utf-8"><style>${STYLE}</style></head><body>${body}</body></html>`
}
