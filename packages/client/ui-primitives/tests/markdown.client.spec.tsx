// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { JsonBlock, MarkdownText } from './markdown-test-components.tsx'
import { defuseClosingTag, reasoningSource } from '../src/markdown/MarkdownText.tsx'
import { imageFileName } from '../src/ImageLightbox.tsx'
import { markdownLabels as baseMarkdownLabels } from './labels.client.ts'

/** The label fixture plus the reasoning chrome the engine reads. */
const reasoningLabels = {
  ...baseMarkdownLabels,
  reasoning: { thinking: '思考', thoughtFor: '思考了 {seconds} 秒' },
}

/** The label fixture plus the enlarged-image dialog copy that opens an image on click. */
const imageLightboxLabels = {
  ...baseMarkdownLabels,
  image: {
    dialog: '原图预览',
    close: '关闭原图预览',
    previous: '上一张图片',
    next: '下一张图片',
    download: '下载图片',
    info: '图片信息',
    infoType: '图片类型：',
    infoSize: '文件大小：',
    infoName: '文件名：',
    unknown: '未知',
    megabytes: (value: string) => `${value} MB`,
  },
}
import { cjkFriendlyStrong } from '../src/markdown/cjkFriendlyStrong.ts'

afterEach(cleanup)

describe('MarkdownText', () => {

  it('renders CommonMark and GFM elements as semantic DOM', () => {
    const markdown = [
      '# Heading',
      '',
      'Paragraph with **strong**, *emphasis*, ~~deleted~~, `inline`, and [safe](https://example.com).  ',
      'Hard break.',
      '',
      '> Quote',
      '',
      '- parent',
      '  - child',
      '',
      '1. first',
      '2. second',
      '',
      '- [x] done',
      '- [ ] pending',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| alpha | beta |',
      '',
      '---',
      '',
      '```ts',
      'const answer = 42',
      '```',
      '',
      '<https://deepseek.com>',
    ].join('\n')
    const { container } = render(<MarkdownText text={markdown} />)

    expect(screen.getByRole('heading', { level: 1, name: 'Heading' })).toBeTruthy()
    expect(container.querySelector('strong')?.textContent).toBe('strong')
    expect(container.querySelector('em')?.textContent).toBe('emphasis')
    expect(container.querySelector('del')?.textContent).toBe('deleted')
    expect(container.querySelector('blockquote')?.textContent?.trim()).toBe('Quote')
    expect(container.querySelectorAll('ul')).toHaveLength(3)
    expect(container.querySelector('ol')).not.toBeNull()
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2)
    expect(container.querySelector('table')?.textContent).toContain('alphabeta')
    expect(container.querySelector('hr')).not.toBeNull()
    expect(container.querySelector('pre code')?.textContent).toContain('const answer = 42')
    expect(screen.getByText('ts')).toBeTruthy()
    // Scoped to the fence: the table renders a copy button of its own, so the
    // name alone no longer identifies one element.
    const fence = container.querySelector('.codeblock-wrapper')
    expect(within(fence as HTMLElement).getByRole('button', { name: '复制' })).toBeTruthy()
    expect(container.querySelector('br')).not.toBeNull()
    expect(screen.getByRole('link', { name: 'safe' }).getAttribute('target')).toBe('_blank')
    expect(screen.getByRole('link', { name: 'https://deepseek.com' })).toBeTruthy()
  })

  it('closes punctuation-terminated strong emphasis before adjacent CJK text', () => {
    const cases = [
      ['**注意：**内容', '注意：'],
      ['**Notice:**内容', 'Notice:'],
      ['**事件中间件（waterfall）**实现', '事件中间件（waterfall）'],
      ['**事件中间件(waterfall)**实现', '事件中间件(waterfall)'],
      ['**句号。**后续', '句号。'],
      ['**Period.**后续', 'Period.'],
      ['**提醒！**继续', '提醒！'],
      ['**Warning!**继续', 'Warning!'],
    ] as const
    // A trailing paragraph closes the last case's block. While streaming, an
    // unterminated final block is still open and its emphasis is withheld —
    // correct, but not what this test is about.
    const source = `${cases.map(([markdown]) => markdown).join('\n\n')}\n\nend`

    for (const streaming of [false, true]) {
      const rendered = render(<MarkdownText text={source} streaming={streaming} />)
      expect([...rendered.container.querySelectorAll('strong')].map(node => node.textContent))
        .toEqual(cases.map(([, strong]) => strong))
      rendered.unmount()
    }
  })

  it('keeps CJK-friendly emphasis out of escaped, code, math, and ASCII contexts', () => {
    // The renderer's CJK support is the published proposal, not a strong-only
    // subset: a single marker closes before CJK too, so `*提醒！*继续` is
    // emphasis by design. What stays excluded is an escaped marker, a code
    // span, a fence, math, and ASCII text after the closer.
    const source = [
      String.raw`\**注意：**内容`,
      '`**注意：**内容`',
      '**Notice:**text',
      '*提醒！*继续',
      '$**注意：**内容$',
      '```md',
      '**注意：**内容',
      '```',
      '**普通**内容',
      '*普通*内容',
    ].join('\n\n')
    const { container } = render(<MarkdownText text={source} />)

    expect([...container.querySelectorAll('strong')].map(node => node.textContent)).toEqual(['普通'])
    expect([...container.querySelectorAll('em')].map(node => node.textContent)).toEqual(['提醒！', '普通'])
    expect(container.querySelector('code')?.textContent).toBe('**注意：**内容')
    expect(container.querySelector('.katex annotation')?.textContent).toBe('**注意：**内容')
    expect(container.querySelector('pre code')?.textContent).toContain('**注意：**内容')
    expect(container.textContent).toContain('**Notice:**text')
    expect(container.textContent).toContain('**注意：**内容')
  })

  it('links complete HTTP(S) inline code without promoting commands, unsafe schemes, or fences', () => {
    const localUrl = 'http://127.0.0.1:3199/?demo=1'
    const remoteUrl = 'https://example.com/preview?q=one%20two#result'
    const source = [
      `\`${localUrl}\``,
      `\`${remoteUrl}\``,
      '`curl http://127.0.0.1:3199/?demo=1`',
      '`javascript:alert(1)`',
      '`mailto:dev@example.com`',
      `\`  ${localUrl}  \``,
      '```',
      localUrl,
      '```',
    ].join('\n\n')
    const { container } = render(<MarkdownText text={source} />)

    const links = screen.getAllByRole('link')
    expect(links.map(link => link.getAttribute('href'))).toEqual([localUrl, remoteUrl])
    for (const link of links) {
      expect(link.closest('code')).not.toBeNull()
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    }
    links[0]?.focus()
    expect(document.activeElement).toBe(links[0])
    expect(screen.getByText('curl http://127.0.0.1:3199/?demo=1').closest('a')).toBeNull()
    expect(screen.getByText('javascript:alert(1)').closest('a')).toBeNull()
    expect(screen.getByText('mailto:dev@example.com').closest('a')).toBeNull()
    const paddedCode = [...container.querySelectorAll('code')]
      .find(code => code.textContent === ` ${localUrl} `)
    expect(paddedCode?.querySelector('a')).toBeNull()
    expect(container.querySelector('pre code a')).toBeNull()
  })

  it('links inline code through the file-mention resolver: URL first, settled only, never inside links', () => {
    const opened: string[] = []
    const fileMentions = {
      resolve: (value: string) => value === 'index.html' || value === 'out/index.html'
        ? { open: () => { opened.push(value) }, label: 'Open out/index.html', title: 'out/index.html' }
        : undefined,
    }
    const source = [
      '`index.html`',
      '`other.css`',
      '`https://example.com/`',
      // Inside an anchor the mention stays inert code: a button cannot nest there.
      '[see `out/index.html`](https://example.com/doc)',
      '[ref `out/index.html`][target]',
      '[target]: https://example.com/ref',
      '```',
      'index.html',
      '```',
    ].join('\n\n')
    const { container } = render(<MarkdownText text={source} fileMentions={fileMentions} />)

    const mention = screen.getByRole('button', { name: 'Open out/index.html' })
    expect(mention.closest('code')).not.toBeNull()
    // The full path rides title, the same disambiguator the row's chips carry.
    expect(mention.getAttribute('title')).toBe('out/index.html')
    fireEvent.click(mention)
    expect(opened).toEqual(['index.html'])
    // Exactly one live mention: the two inside anchors declined, and an
    // unresolved token plus fenced code stay inert.
    expect(container.querySelectorAll('code button')).toHaveLength(1)
    expect(container.querySelectorAll('a code button, a button')).toHaveLength(0)
    expect(screen.getByText('other.css').closest('button')).toBeNull()
    // URL promotion wins before the resolver sees a token.
    expect(screen.getByText('https://example.com/').closest('a')).not.toBeNull()

    // Streaming renders keep mentions off — the one gate lives here: cached
    // frozen elements must not bake in handlers that could go stale.
    const streamed = render(
      <MarkdownText text={'`index.html`\n\nmore\n\n'} streaming fileMentions={fileMentions} />,
    )
    expect(streamed.container.querySelector('button')).toBeNull()
  })

  it('opens local-path links through the file-link resolver and leaves web links and footnotes to the engine', () => {
    const opened: string[] = []
    const fileLinks = {
      resolve: (href: string) => href === 'Applications/Open/Letter%20Open.pdf'
        ? {
          href: 'https://app.test/api/workspace-file?path=letter',
          title: 'Applications/Open/Letter Open.pdf',
          open: () => { opened.push(href) },
        }
        : undefined,
    }
    const source = [
      '[letter](Applications/Open/Letter%20Open.pdf) [gone](missing.pdf) [web](https://example.com/) [jump][^1]',
      '| file |',
      '| --- |',
      '| [cell](Applications/Open/Letter%20Open.pdf) |',
      '[^1]: The note.',
    ].join('\n\n')
    const { container } = render(<MarkdownText text={source} fileLinks={fileLinks} />)

    // The resolved link carries the owner's URL, stays in this tab, and opens through the owner on click.
    const letter = screen.getByRole('link', { name: 'letter' })
    expect(letter.getAttribute('href')).toBe('https://app.test/api/workspace-file?path=letter')
    expect(letter.getAttribute('title')).toBe('Applications/Open/Letter Open.pdf')
    expect(letter.getAttribute('target')).toBeNull()
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    letter.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
    expect(opened).toEqual(['Applications/Open/Letter%20Open.pdf'])
    // A table cell's link resolves the same way.
    fireEvent.click(screen.getByRole('link', { name: 'cell' }))
    expect(opened).toHaveLength(2)
    // A path the owner does not resolve is text: the browser would send it to this app's origin.
    expect(screen.getByText('gone').closest('a')).toBeNull()
    // Web links and footnote references are the engine's own.
    expect(screen.getByRole('link', { name: 'web' }).getAttribute('target')).toBe('_blank')
    expect(container.querySelector('a[data-footnote-ref]')?.getAttribute('href')).toMatch(/#user-content-fn-1$/)
  })

  it('a mention with its own menu suppresses the platform menu; one without leaves it alone', () => {
    const menus: string[] = []
    const open = () => {}
    const owning = {
      resolve: (value: string) => (value === 'index.html'
        ? { open, label: 'Open index.html', title: 'index.html', menu: () => { menus.push(value) } }
        : undefined),
    }
    const inert = {
      resolve: (value: string) => (value === 'index.html'
        ? { open, label: 'Open index.html', title: 'index.html' }
        : undefined),
    }
    // An owner with no menu to offer intercepts nothing: the platform's own
    // right-click menu is what its reader gets there.
    const plain = render(<MarkdownText text={'`index.html`'} fileMentions={inert} />)
    const plainEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    plain.getByRole('button', { name: 'Open index.html' }).dispatchEvent(plainEvent)
    expect(plainEvent.defaultPrevented).toBe(false)
    plain.unmount()

    const owned = render(<MarkdownText text={'`index.html`'} fileMentions={owning} />)
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    owned.getByRole('button', { name: 'Open index.html' }).dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(menus).toEqual(['index.html'])
  })

  it('exposes the CJK strong syntax as a micromark extension needing CommonMark attention markers', () => {
    const extension = cjkFriendlyStrong()
    expect(cjkFriendlyStrong()).toBe(extension)
    const construct = extension.text?.[42]
    const tokenizer = Array.isArray(construct) ? construct[0]?.tokenize : construct?.tokenize
    expect(tokenizer).toBeTypeOf('function')
    expect(() => tokenizer?.call({
      parser: { constructs: { attentionMarkers: {} } },
      previous: null,
    } as never, {} as never, () => undefined, () => undefined)).toThrow(
      'micromark CommonMark attention markers are unavailable',
    )
  })

  it('a fence labeled with an inherited object key renders plain without crashing', () => {
    for (const label of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      const { container, unmount } = render(<MarkdownText text={'```' + label + '\ncode body\n```'} />)
      const code = container.querySelector('pre code')
      expect(code?.childElementCount).toBe(0)
      expect(code?.textContent).toContain('code body')
      unmount()
    }
  })

  it('an empty fence keeps the stock pre; a language-less fence renders the plain CodeBlock arm', () => {
    // The engine gives every fence its toolbar and line gutter, so the stock
    // `pre` is no longer bare markup: what matters is that an empty fence
    // renders an empty code element rather than inventing content.
    const empty = render(<MarkdownText text={'```\n```'} />)
    const emptyCode = empty.container.querySelector('pre code')
    expect(emptyCode).not.toBeNull()
    expect(emptyCode?.textContent).toBe('')
    expect(emptyCode?.className).toBe('')

    const plain = render(<MarkdownText text={'```\nno language here\n```'} />)
    const code = plain.container.querySelector('pre code')
    expect(code?.childElementCount).toBe(0)
    expect(code?.textContent).toContain('no language here')
  })

  it('streaming renders a registered-grammar fence; the finalize swap keeps its content', () => {
    const fence = '```ts\nconst answer = 42\n```'
    const live = render(<MarkdownText text={fence} streaming />)
    const code = live.container.querySelector('pre code')
    expect(code).not.toBeNull()
    expect(code?.textContent).toContain('const answer = 42')
    live.rerender(<MarkdownText text={fence} />)
    expect(live.container.querySelector('pre code')?.textContent).toContain('const answer = 42')
  })

  it('a growing unclosed fence extends its rendered content', () => {
    const live = render(<MarkdownText text={'```ts\nconst a = 1\nlet partial'} streaming />)
    const initial = live.container.querySelector('pre code')
    expect(initial?.textContent).toBe('const a = 1\nlet partial')
    live.rerender(<MarkdownText text={'```ts\nconst a = 1\nlet partial = 2\n// tail\n```'} streaming />)
    const grown = live.container.querySelector('pre code')
    expect(grown?.textContent).toBe('const a = 1\nlet partial = 2\n// tail\n')
  })

  it('a fence whose info string is still mid-chunk has no content to color, so no wrong grammar ever paints', () => {
    // '```t' could complete to ts, toml, … so the fence is withheld until its
    // info string ends: nothing is painted with a grammar that may turn out to
    // be the wrong one, and no half-written marker reaches the reader.
    const live = render(<MarkdownText text={'```t'} streaming />)
    expect(live.container.querySelector('pre')).toBeNull()
    expect(live.container.querySelector('[class*="language-"]')).toBeNull()
    expect(live.container.textContent).not.toContain('```')

    live.rerender(<MarkdownText text={'```ts\nconst answer = 42'} streaming />)
    expect(live.container.querySelector('pre code')?.textContent).toBe('const answer = 42')
  })

  it('streaming keeps unknown and language-less fences on the plain arm, and ```math literal until settle', () => {
    const live = render(
      <MarkdownText text={'```cobol\nDISPLAY "X".\n```\n\n```\nno language\n```\n\n```math\n\\sqrt{2}\n```'} streaming />,
    )
    expect(live.container.querySelector('.katex')).toBeNull()
    expect(live.container.textContent).toContain('\\sqrt{2}')
  })

  it('forwards localized labels to fenced code blocks', () => {
    render(<MarkdownText text={'```ts\nconst answer = 42\n```'} codeLabels={{ copyLabel: 'Copy code', copiedLabel: 'Copied' }} />)
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeTruthy()
  })

  it('names the enlarged image after the file its resolved source carries', () => {
    const view = render(
      <MarkdownText text={'![workspace diagram](/workspace/private.png)'} labels={imageLightboxLabels} />,
    )
    const workspaceImage = view.container.querySelector('img')
    expect(workspaceImage?.getAttribute('src')).toBe('http://localhost:3000/api/file?path=%2Fworkspace%2Fprivate.png')
    fireEvent.click(workspaceImage!)
    fireEvent.click(screen.getByRole('button', { name: '图片信息' }))
    expect(screen.getByText('private.png')).toBeTruthy()
    view.unmount()

    // A remote source names the file its own path ends in.
    const remote = render(
      <MarkdownText text={'![remote diagram](https://example.com/chart.png)'} labels={imageLightboxLabels} />,
    )
    fireEvent.click(remote.container.querySelector('img')!)
    fireEvent.click(screen.getByRole('button', { name: '图片信息' }))
    expect(screen.getByText('chart.png')).toBeTruthy()
  })

  it('names no file for an image source that names none', () => {
    expect(imageFileName('blob:http://localhost:3000/4f9c')).toBeUndefined()
    expect(imageFileName('https://example.com/')).toBeUndefined()
    expect(imageFileName('http://[')).toBeUndefined()
    expect(imageFileName('api/file?path=%2Fworkspace%2Fprivate.png')).toBe('private.png')
    expect(imageFileName('https://example.com/chart.png?v=2')).toBe('chart.png')
  })

  it('renders remote https images and refuses http, which this app serves its own files over', () => {
    const markdown = [
      '![secure diagram](https://example.com/secure.png)',
      '![plain diagram](http://example.com/plain.png)',
    ].join('\n\n')
    const { container } = render(<MarkdownText text={markdown} />)
    const images = [...container.querySelectorAll('img')]
    expect(images.map(image => image.getAttribute('src'))).toEqual(['https://example.com/secure.png'])
    for (const image of images) {
      expect(image.getAttribute('loading')).toBe('lazy')
      expect(image.getAttribute('decoding')).toBe('async')
      expect(image.getAttribute('referrerpolicy')).toBe('no-referrer')
    }
  })

  it('keeps a suppressed image silent, which is not the unloadable state', () => {
    // The transcript shows this artifact beside the reply, so dropping it here
    // is deliberate: it must not read as a source that failed to load.
    const { container } = render(
      <MarkdownText
        text={'![generated chart](https://example.com/chart.png)'}
        imageVisible={() => false}
      />,
    )

    expect(container.querySelector('.markdown-image-unavailable')).toBeNull()
    expect(container.querySelector('.markdown-image-alt')?.textContent).toBe('generated chart')
  })

  it('neutralizes raw HTML, unsafe or relative links, and unsupported images', () => {
    const markdown = [
      '<script>globalThis.compromised = true</script>',
      '<img src="x" onerror="globalThis.compromised = true">',
      '[script](javascript:alert(1)) [relative](/settings)',
      '[mail](mailto:dev@example.com) [web](http://example.com) [upper](HTTPS://example.com)',
      '![relative diagram](private.png)',
      '![absolute diagram](/workspace/private.png)',
      '![file diagram](file:///workspace/private.png)',
      '![script diagram](javascript:alert(1))',
      '![mail diagram](mailto:dev@example.com)',
    ].join('\n\n')
    const { container } = render(<MarkdownText text={markdown} />)

    expect(container.querySelector('script')).toBeNull()
    // An absolute local IMAGE path is allowed, through this app's authenticated file route;
    // relative, `file:` and other-scheme IMAGE destinations are not, because
    // they would either resolve against this app's own origin or hand the
    // reader a broken <img>.
    const imageSources = [...container.querySelectorAll('img')].map(image => image.getAttribute('src'))
    expect(imageSources).not.toContain('private.png')
    expect(imageSources).not.toContain('/workspace/private.png')
    expect(imageSources).not.toContain('file:///workspace/private.png')
    expect(imageSources.some(source => source?.startsWith('javascript:'))).toBe(false)
    // The https-only image prefix also closes the old `mailto:` gap, which the
    // shared protocol list used to let through as a broken <img>.
    expect(imageSources).not.toContain('mailto:dev@example.com')
    // Exactly one destination survives: the absolute local path, resolved
    // against the app's own file route.
    expect(imageSources).toEqual([
      `${location.origin}/api/file?path=${encodeURIComponent('/workspace/private.png')}`,
    ])
    const neutralized = [...container.querySelectorAll('p')]
      .find(paragraph => paragraph.textContent === 'script relative')
    // The unsafe destination is dropped rather than the element: an anchor
    // with no href navigates nowhere and carries no link role, so nothing
    // reaches the reader as a link. A local path with no file-link resolver
    // renders as its text, since this app's origin serves no page there.
    expect([...neutralized?.querySelectorAll('a') ?? []].map(anchor => anchor.getAttribute('href')))
      .toEqual([null])
    expect(screen.getByText('relative').tagName).toBe('SPAN')
    // `noreferrer` implies `noopener` in every browser this ships to, so an
    // external destination still cannot reach the opener or the referrer.
    expect(screen.getByRole('link', { name: 'web' }).getAttribute('rel')).toBe('noreferrer')
    expect(screen.getByRole('link', { name: 'web' }).getAttribute('target')).toBe('_blank')
    // KNOWN GAP: the engine gives every anchor `target="_blank"`, including a
    // scheme that hands off to another application rather than navigating, so
    // `mailto:` leaves a blank tab behind.
    expect(screen.getByRole('link', { name: 'mail' }).getAttribute('target')).toBe('_blank')
    // KNOWN GAP: schemes are case-insensitive per RFC 3986, but the engine
    // sanitizes before it canonicalizes, and hast-util-sanitize compares the
    // scheme byte for byte — so a valid `HTTPS://` destination is dropped.
    expect(screen.getByText('upper').getAttribute('href')).toBeNull()
    // A refused image becomes the question-mark frame named by its alt text
    // rather than a broken <img>, so the words the author wrote still reach the
    // reader; the one destination that survives draws a real image instead.
    expect(screen.getByRole('img', { name: /relative diagram$/ })).toBeTruthy()
    expect(screen.getByAltText('absolute diagram')).toBeTruthy()
    expect(screen.getByRole('img', { name: /mail diagram$/ })).toBeTruthy()
    expect(screen.getByRole('img', { name: /file diagram$/ })).toBeTruthy()
    expect(screen.getByRole('img', { name: /script diagram$/ })).toBeTruthy()
  })

  it('keeps incomplete streaming Markdown renderable', () => {
    const { container } = render(<MarkdownText text={'## Streaming\n\n- first\n- **unfinished'} />)
    expect(screen.getByRole('heading', { level: 2, name: 'Streaming' })).toBeTruthy()
    expect(container.querySelectorAll('li')).toHaveLength(2)
    expect(screen.getByText('**unfinished')).toBeTruthy()
  })

  it('renders inline and display TeX through KaTeX without enabling trusted commands', () => {
    const source = [
      'Einstein wrote $E = mc^2$.',
      '',
      '$$',
      '\\frac{\\partial \\mathbf{u}}{\\partial t} + (\\mathbf{u} \\cdot \\nabla)\\mathbf{u} = -\\frac{1}{\\rho}\\nabla p',
      '$$',
      '',
      '$\\href{javascript:alert(1)}{unsafe}$',
    ].join('\n')
    const { container } = render(<MarkdownText text={source} />)

    expect(container.querySelectorAll('.katex')).toHaveLength(3)
    expect(container.querySelectorAll('.katex-display')).toHaveLength(1)
    expect(container.querySelector('.katex-display annotation')?.textContent).toContain('\\frac{\\partial \\mathbf{u}}')
    expect(container.querySelector('a')).toBeNull()
  })

  it('renders common TeX delimiters and same-line tagged display blocks after the reply settles', () => {
    const source = [
      'Inline dollar $\\theta$ and backslash \\(\\frac{1}{5}\\).',
      '',
      '\\[\\frac{\\pi}{4} < \\theta < \\frac{\\pi}{2}\\]',
      '',
      '$$\\theta \\in \\left(\\frac{\\pi}{4}, \\frac{\\pi}{2}\\right). \\tag{1}$$',
      '',
      '| Symbol | Value |',
      '| --- | --- |',
      '| $\\theta$ | \\(\\frac{1}{5}\\) |',
    ].join('\n')
    const { container } = render(<MarkdownText text={source} />)

    expect(container.querySelectorAll('.katex')).toHaveLength(6)
    expect(container.querySelectorAll('.katex-display')).toHaveLength(2)
    expect(container.querySelector('.katex-display annotation')?.textContent).toContain('\\frac{\\pi}{4}')
    expect([...container.querySelectorAll('.katex-display')].at(-1)?.querySelector('annotation')?.textContent)
      .toContain('\\tag{1}')
    expect(container.querySelector('.katex-error')).toBeNull()
    expect(container.querySelector('table .katex')).not.toBeNull()
  })

  it('keeps backslash delimiters correct across Markdown boundaries and malformed candidates', () => {
    const cases = [
      {
        source: '\\(\\alpha \\, \\beta\\)',
        math: 1,
        display: 0,
      },
      {
        source: String.raw`\\\(x\)`,
        math: 1,
        display: 0,
        value: 'x',
      },
      {
        source: '\\(\\frac{1}{5}\n+\\frac{1}{7}\\)',
        math: 1,
        display: 0,
        value: '\\frac{1}{5}\n+\\frac{1}{7}',
      },
      {
        source: '\\[a\\\\\nb\\]',
        math: 1,
        display: 1,
        value: 'a\\\\\nb',
      },
      {
        source: '> \\[\n> \\frac{1}{5}\n> \\]',
        math: 1,
        display: 1,
      },
      {
        source: '- \\[\n  \\frac{1}{5}\n  \\]',
        math: 1,
        display: 1,
      },
    ]

    for (const item of cases) {
      const rendered = render(<MarkdownText text={item.source} />)
      expect(rendered.container.querySelectorAll('.katex')).toHaveLength(item.math)
      expect(rendered.container.querySelectorAll('.katex-display')).toHaveLength(item.display)
      expect(rendered.container.querySelector('.katex-error')).toBeNull()
      if ('value' in item) {
        expect(rendered.container.querySelector('annotation')?.textContent).toBe(item.value)
      }
      rendered.unmount()
    }

    const literal = render(<MarkdownText text={'\\\\(x\\)\n\n\\[x'} />)
    expect(literal.container.querySelectorAll('.katex')).toHaveLength(0)
    expect(literal.container.querySelector('.katex-display')).toBeNull()
    expect(literal.container.textContent).toContain('[x')
  })

  it('keeps ordinary dollar blocks and incomplete delimiter candidates parseable', () => {
    const cases = [
      { source: '$$\n\\theta\n$$', math: 1, display: 1 },
      { source: '$$$\\theta$$$', math: 1, display: 0 },
      { source: '$$a$b\nc', math: 0, display: 0 },
      { source: '  \\[\n  \\theta\n  \\]', math: 1, display: 1 },
      { source: '\\(\\theta', math: 0, display: 0 },
      { source: String.raw`\(a\\)`, math: 0, display: 0 },
      { source: '\\[\n\\[', math: 0, display: 0 },
      { source: '> \\[\nnot a quoted continuation\n\\]', math: 0, display: 0 },
    ]

    for (const item of cases) {
      const rendered = render(<MarkdownText text={item.source} />)
      expect(rendered.container.querySelectorAll('.katex')).toHaveLength(item.math)
      expect(rendered.container.querySelectorAll('.katex-display')).toHaveLength(item.display)
      expect(rendered.container.querySelector('.katex-error')).toBeNull()
      rendered.unmount()
    }
  })

  it('lets display math interrupt an open paragraph', () => {
    // A one-line `\[…\]` is only display math when its body reads as math:
    // `\[` is also Markdown's escape for a literal bracket, so `\[see notes\]`
    // stays prose. The bodies here carry math syntax for that reason — a bare
    // `\[x\]` is the ambiguous case and renders as text.
    for (const source of ['Prose line\n\\[x^2\\]', 'Prose line\n$$x$$']) {
      const rendered = render(<MarkdownText text={source} />)
      expect(rendered.container.querySelectorAll('p')).toHaveLength(1)
      expect(rendered.container.querySelectorAll('.katex-display')).toHaveLength(1)
      rendered.unmount()
    }
  })

  it('leaves a dollar block with trailing text to upstream inline math', () => {
    const { container } = render(<MarkdownText text="$$x$$ trailing" />)

    expect(container.querySelectorAll('.katex')).toHaveLength(1)
    expect(container.querySelector('.katex-display')).toBeNull()
    expect(container.querySelector('annotation')?.textContent).toBe('x')
    expect(container.textContent).toContain('trailing')
  })

  it('renders escaped dollars and even backslash pairs before closing fences', () => {
    // The display body carries an `=` so it reads as math; the point under test
    // is the even backslash pair, which must not escape the closing delimiter.
    const source = [
      String.raw`$$100\$$$`,
      '',
      String.raw`\(a\\\)`,
      '',
      String.raw`\[b = c\\\]`,
    ].join('\n')
    const { container } = render(<MarkdownText text={source} />)
    const values = [...container.querySelectorAll('annotation')].map(node => node.textContent)

    expect(values).toEqual([String.raw`100\$`, String.raw`a\\`, String.raw`b = c\\`])
    expect(container.querySelector('.katex-error')).toBeNull()
  })

  it('bounds fallback work for repeated unclosed backslash delimiters', () => {
    const startedAt = performance.now()
    const { container } = render(<MarkdownText text={'\\(x '.repeat(6_400)} />)

    expect(performance.now() - startedAt).toBeLessThan(3_000)
    expect(container.querySelector('.katex')).toBeNull()
  })

  it('leaves TeX-looking fenced code literal', () => {
    const source = '```tex\n\\[\\frac{1}{5}\\]\n$$x \\tag{1}$$\n```'
    const { container } = render(<MarkdownText text={source} />)

    expect(container.querySelector('.katex')).toBeNull()
    expect(container.querySelector('pre code')?.textContent).toContain('\\[\\frac{1}{5}\\]')
    expect(container.querySelector('pre code')?.textContent).toContain('$$x \\tag{1}$$')
  })

  it('defers TeX rendering while streaming so incomplete formulas never flash KaTeX errors', () => {
    const partial = '$$\n\\frac{\\partial \\mathbf{u}}{\\partial'
    const complete = '$$\n\\frac{\\partial \\mathbf{u}}{\\partial t}\n$$'
    const live = render(<MarkdownText text={partial} streaming />)

    // Incomplete maths is withheld behind a placeholder rather than shown as
    // its source: no KaTeX to error, and no half-written formula on screen.
    expect(live.container.querySelector('.katex')).toBeNull()
    expect(live.container.querySelector('.katex-error')).toBeNull()
    expect(live.container.querySelector('.math-pending')).not.toBeNull()
    expect(live.container.textContent).not.toContain('\\frac')

    live.rerender(<MarkdownText text={complete} />)
    expect(live.container.querySelectorAll('.katex')).toHaveLength(1)
    expect(live.container.querySelectorAll('.katex-display')).toHaveLength(1)
    expect(live.container.querySelector('.katex-error')).toBeNull()
  })
})

describe('JsonBlock', () => {
  it('collapsed by default; toggle reveals pretty-printed payload', () => {
    render(<JsonBlock label="args" payload={{ a: 1 }} />)
    expect(screen.queryByText(/"a": 1/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /args/ }))
    expect(screen.getByText(/"a": 1/)).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: /args/ }))
    expect(screen.queryByText(/"a": 1/)).toBeNull()
  })

  it('defaultOpen renders the body immediately', () => {
    const { container } = render(<JsonBlock label="args" payload={[1, 2]} defaultOpen />)
    expect(container.querySelector('pre')?.textContent).toContain('1')
  })

  it('stringifies undefined payloads via String()', () => {
    const { container } = render(<JsonBlock label="x" payload={undefined} defaultOpen />)
    expect(container.querySelector('pre')?.textContent).toBe('undefined')
  })

  it('falls back to String() for circular payloads', () => {
    const circular: { self?: unknown } = {}
    circular.self = circular
    const { container } = render(<JsonBlock label="x" payload={circular} defaultOpen />)
    expect(container.querySelector('pre')?.textContent).toBe('[object Object]')
  })

  it('truncates beyond the size cap with a suffix note', () => {
    const big = 'x'.repeat(30_000)
    const { container } = render(<JsonBlock label="x" payload={big} defaultOpen />)
    const body = container.querySelector('pre')!.textContent
    expect(body.length).toBeLessThan(30_000)
    expect(body).toContain('截断')
  })
})

describe('reasoning blocks in the markdown source', () => {
  it('renders a wrapped reasoning body inside the engine, not beside it', () => {
    const view = render(<MarkdownText text={`${reasoningSource('Let me look at the file.', false)}The answer is 42.`} />)
    const wrapper = view.container.querySelector('.reasoning-wrapper')

    expect(wrapper).not.toBeNull()
    expect(wrapper?.textContent).not.toContain('The answer is 42.')
    expect(view.container.textContent).toContain('The answer is 42.')
  })

  it('leaves a still-open block running', () => {
    const view = render(
      <MarkdownText text={reasoningSource('Half a thought', true)} streaming labels={reasoningLabels} />,
    )

    expect(view.container.querySelector('.reasoning-wrapper')?.className).toContain('stream-active')
    expect(view.container.textContent).toContain('思考')
    expect(view.container.textContent).toContain('Half a thought')
  })

  it('closes a settled block', () => {
    const view = render(
      <MarkdownText text={reasoningSource('Done thinking.', false)} labels={reasoningLabels} />,
    )

    expect(view.container.querySelector('.reasoning-wrapper')?.className).not.toContain('stream-active')
    expect(view.container.textContent).toContain('思考了')
  })

  it('keeps a reasoning body from closing its own block', () => {
    const view = render(
      <MarkdownText
        text={`${reasoningSource('Read the tag </think> in the file.', false)}The answer.`}
        labels={reasoningLabels}
      />,
    )
    const wrapper = view.container.querySelector('.reasoning-wrapper') as HTMLElement

    // One block, and the answer is outside it.
    expect(view.container.querySelectorAll('.reasoning-wrapper')).toHaveLength(1)
    fireEvent.click(within(wrapper).getByRole('button'))
    expect(wrapper.textContent).toContain('Read the tag')
    expect(wrapper.textContent).not.toContain('The answer.')
    expect(view.container.textContent).toContain('The answer.')
  })

  it('leaves a body without the closing tag exactly as it arrived', () => {
    expect(defuseClosingTag('No delimiter here.')).toBe('No delimiter here.')
  })

  it('defuses only the tag that would end the block', () => {
    expect(defuseClosingTag('a </think b </THINK c')).toBe('a ＜/think b </THINK c')
  })
})
