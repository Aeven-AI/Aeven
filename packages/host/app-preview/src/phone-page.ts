/**
 * The script a phone app's pages carry, published, shared, or opened from the preview in a browser. On a computer it
 * draws the app in the phone the preview shows, over the switch between light and dark and the turn; on a phone the
 * app runs alone. Published files are static, so the page does this itself, and a share link's page, which frames the
 * site, shows the same phone.
 * @module
 */
import { createHash } from 'node:crypto'
import { READY_PART, PHONE_FRAME, PHONE_PART, CHANNEL, phoneRoom } from './pages.ts'

/** The windows that show the app alone: those the size of a phone, upright or turned. */
const PHONE_SIZED = '(max-width: 640px), (max-height: 500px)'

/** The controls' names in each product locale, English first. */
const LABELS = {
  en: { dark: 'Switch to dark mode', light: 'Switch to light mode', turn: 'Rotate preview', phone: 'Phone' },
  zh: { dark: '切换到深色模式', light: '切换到浅色模式', turn: '旋转预览', phone: '手机' },
  es: { dark: 'Cambiar a modo oscuro', light: 'Cambiar a modo claro', turn: 'Girar la vista previa', phone: 'Teléfono' },
}

/** The preview's own phone and bar (ui-sidebar-files `PhoneFrame.module.css`), on the page's own field. */
const STYLE = `
:root { color-scheme: light dark; --ap-field: #f2f2f2; --ap-card: #ffffff; --ap-ink: #000000; --ap-hover: rgba(0, 0, 0, 0.05); }
@media (prefers-color-scheme: dark) { :root { --ap-field: #141414; --ap-card: #222222; --ap-ink: #ffffff; --ap-hover: rgba(255, 255, 255, 0.08); } }
body { margin: 0 !important; background: var(--ap-field) !important; }
.ap-stage, .ap-stage * { box-sizing: border-box; }
.ap-stage { position: fixed; inset: 0; display: flex; flex-direction: column; align-items: center; padding: 10px 0 16px; background: var(--ap-field); }
.ap-stage[data-framed] { padding-top: 70px; }
.ap-room { position: relative; flex: 1 1 auto; align-self: stretch; min-height: 0; }
.ap-phone { position: absolute; top: 50%; left: 50%; width: 426px; height: 898px; padding: 12px; border-radius: 74px; background: #000; box-shadow: inset 0 0 0 1px #8e8e93, inset 0 0 0 2px #e5e5ea, inset 0 0 0 3px #aeaeb2, 0 12px 32px rgba(0, 0, 0, 0.12); transform: translate(-50%, -50%) scale(var(--ap-scale, 1)); }
.ap-phone[data-turned] { width: 898px; height: 426px; }
.ap-screen { display: block; width: 100%; height: 100%; border: none; border-radius: 62px; background: #fff; color-scheme: light; }
.ap-phone[data-dark] .ap-screen { background: #000; color-scheme: dark; }
.ap-island { position: absolute; top: 26px; left: 50%; width: 126px; height: 37px; border-radius: 19px; background: #000; transform: translateX(-50%); pointer-events: none; }
.ap-phone[data-turned] .ap-island { top: 50%; left: 26px; width: 37px; height: 126px; transform: translateY(-50%); }
.ap-home { position: absolute; bottom: 20px; left: 50%; width: 139px; height: 5px; border-radius: 3px; background: #1c1c1e; transform: translateX(-50%); pointer-events: none; }
.ap-phone[data-dark] .ap-home { background: #f2f2f7; }
.ap-phone[data-turned] .ap-home { width: 234px; }
.ap-keys { position: absolute; top: 183px; left: -3px; width: 4px; height: 34px; border-radius: 2px 0 0 2px; background: #aeaeb2; box-shadow: 0 72px #aeaeb2, 0 106px #aeaeb2, 0 158px #aeaeb2, 0 192px #aeaeb2; }
.ap-phone[data-turned] .ap-keys { top: auto; bottom: -3px; left: 183px; width: 34px; height: 4px; border-radius: 0 0 2px 2px; box-shadow: 72px 0 #aeaeb2, 106px 0 #aeaeb2, 158px 0 #aeaeb2, 192px 0 #aeaeb2; }
.ap-keys::after { position: absolute; top: 97px; left: 428px; width: 4px; height: 108px; border-radius: 0 2px 2px 0; background: #aeaeb2; content: ''; }
.ap-phone[data-turned] .ap-keys::after { top: -428px; left: 97px; width: 108px; height: 4px; border-radius: 2px 2px 0 0; }
.ap-bar { display: flex; flex: none; align-items: center; gap: 4px; height: 40px; margin-top: 16px; padding: 0 5px; border-radius: 20px; background: var(--ap-card); }
.ap-bar button { display: flex; flex: none; align-items: center; justify-content: center; width: 30px; height: 30px; padding: 0; border: none; border-radius: 15px; background: transparent; color: var(--ap-ink); cursor: pointer; transition: background-color 150ms ease; }
.ap-bar button:hover { background: var(--ap-hover); }
.ap-bar button:focus-visible { outline: 2px solid var(--ap-ink); outline-offset: -2px; }
.ap-bar svg { display: block; width: 16px; height: 16px; }
.ap-bar [data-on] .ap-moon, .ap-bar button:not([data-on]) .ap-sun { display: none; }
@media ${PHONE_SIZED} {
  .ap-stage, .ap-stage[data-framed] { padding: 0; }
  .ap-bar, .ap-island, .ap-home, .ap-keys { display: none; }
  .ap-phone, .ap-phone[data-turned] { position: static; width: 100%; height: 100%; padding: 0; border-radius: 0; background: none; box-shadow: none; transform: none; }
  .ap-screen, .ap-phone[data-dark] .ap-screen { border-radius: 0; color-scheme: light dark; }
}
`

/** One Lucide glyph as the app draws it. */
const glyph = (name: string, body: string): string =>
  `<svg class="${name}" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`

/** The phone and its bar; the script fills in the screen's address and the controls' names. */
const MARKUP = '<div class="ap-stage"><div class="ap-room"><div class="ap-phone"><span class="ap-keys" aria-hidden="true"></span>'
  + `<iframe class="ap-screen" name="${PHONE_FRAME}" allow="fullscreen; autoplay; clipboard-write; camera; microphone; geolocation"></iframe>`
  + '<span class="ap-island" aria-hidden="true"></span><span class="ap-home" aria-hidden="true"></span></div></div><div class="ap-bar">'
  + `<button type="button">${glyph('ap-moon', '<path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"/>')}`
  + `${glyph('ap-sun', '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>')}</button>`
  + `<button type="button">${glyph('ap-turn', '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>')}</button></div></div>`

/** A value as a script's literal, with nothing in it that could end the script element. */
const literal = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c')

/**
 * The script. In the drawn phone's screen it runs the app and takes the phone's insets. In a window of its own the
 * size of a phone it does nothing. Elsewhere it draws the phone with the same address on its screen: the parser is still at the
 * script, so what follows, the app's own scripts included, is written off as the text of a hidden element.
 * @param place - `online` for published files, which a share link's page frames and which draw the phone there too;
 * `preview` for the preview site, whose frame is the app's own and has the phone around it already.
 */
const scriptFor = (place: PhonePlace): string => `(() => {
  const KEY = ${literal(CHANNEL)};
  const MARK = ${literal(PHONE_FRAME)};
  if (window.name === MARK && parent !== window) {
    // The screen's address carries a mark, since a browser may refuse a frame its parent's own address.
    const here = new URL(location.href);
    if (here.searchParams.has(MARK)) {
      here.searchParams.delete(MARK);
      history.replaceState(history.state, '', here.pathname + here.search + here.hash);
    }
${READY_PART}${PHONE_PART}    return;
  }
${place === 'preview' ? '  if (parent !== window) return;\n' : ''}  // A framed page may run this before its frame has a size, so it draws the phone, which its styles drop in a small frame.
  if (parent === window && matchMedia(${literal(PHONE_SIZED)}).matches) return;
  document.write('<style>' + ${literal(STYLE)} + '</style><body>' + ${literal(MARKUP)} + '<plaintext hidden>');
  const stage = document.querySelector('.ap-stage');
  const room = stage.querySelector('.ap-room');
  const phone = stage.querySelector('.ap-phone');
  const screen = stage.querySelector('.ap-screen');
  const bar = stage.querySelector('.ap-bar');
  const [theme, turn] = bar.querySelectorAll('button');
  const labels = ${literal(LABELS)};
  const words = labels[(navigator.languages || [navigator.language]).map((tag) => tag.slice(0, 2)).find((tag) => labels[tag])] || labels.en;
  // A share link's page keeps its own pill at the top of the window.
  if (parent !== window) stage.setAttribute('data-framed', '');
  let dark = false;
  let turned = false;
  const name = () => {
    theme.setAttribute('aria-label', dark ? words.light : words.dark);
    theme.title = dark ? words.light : words.dark;
  };
  name();
  turn.setAttribute('aria-label', words.turn);
  turn.title = words.turn;
  screen.title = document.title || words.phone;
  const tell = () => {
    const alone = getComputedStyle(bar).display === 'none';
    const room = alone ? { top: 0, right: 0, bottom: 0, left: 0 }
      : turned ? { top: 0, right: 62, bottom: 21, left: 62 } : { top: 62, right: 0, bottom: 34, left: 0 };
    screen.contentWindow.postMessage({ [KEY]: 'insets', ...room }, location.origin);
  };
  const fit = () => {
    const [width, height] = turned ? [898, 426] : [426, 898];
    const scale = Math.min(1, (room.clientWidth - 40) / width, (room.clientHeight - 20) / height);
    room.style.setProperty('--ap-scale', String(Math.max(scale, 0)));
  };
  new ResizeObserver(() => { fit(); tell(); }).observe(room);
  addEventListener('message', (event) => {
    if (event.source === screen.contentWindow && event.data && event.data[KEY] === 'ready') tell();
  });
  theme.addEventListener('click', () => {
    dark = !dark;
    phone.toggleAttribute('data-dark', dark);
    theme.toggleAttribute('data-on', dark);
    name();
  });
  turn.addEventListener('click', () => {
    turned = !turned;
    phone.toggleAttribute('data-turned', turned);
    fit();
    tell();
  });
  const address = new URL(location.href);
  address.searchParams.set(MARK, '1');
  screen.src = address.href;
})();`

/** How a phone app's still picture is taken: its screen first, alone, then that picture set in the phone. */
export interface PhonePicture {
  /** The size of the phone's screen, in CSS pixels. */
  readonly screen: { readonly width: number; readonly height: number }
  /** Styles for the app's page that keep it clear of the phone's island and home bar. */
  readonly style: string
  /**
   * The document that shows the phone with a picture on its screen.
   * @param image - address of the screen's picture, such as a data URL.
   * @param size - the window the document is drawn in, in CSS pixels; the whole phone fits it.
   * @returns the document.
   */
  page(image: string, size: { readonly width: number; readonly height: number }): string
}

/** The part of the window's shorter room that a phone's picture leaves clear around the phone. */
const PICTURE_MARGIN = 0.06

/** The phone the preview and the shared page draw, as a still picture. */
export const PHONE_PICTURE: PhonePicture = {
  screen: { width: 402, height: 874 },
  style: phoneRoom('62px 0px 34px 0px'),
  page: (image, size) => {
    const scale = Math.min(size.width / 426, size.height / 898) * (1 - 2 * PICTURE_MARGIN)
    return `<!doctype html><html><head><style>${STYLE}.ap-stage { padding: 0; --ap-scale: ${String(scale)}; }</style></head><body><div class="ap-stage"><div class="ap-room">`
      + `<div class="ap-phone"><span class="ap-keys"></span><img class="ap-screen" alt="" src="${image}"><span class="ap-island"></span><span class="ap-home"></span></div></div></div></body></html>`
  },
}

/** Where a page that draws its phone is served: see {@link scriptFor}. */
export type PhonePlace = 'online' | 'preview'

const SCRIPTS: Readonly<Record<PhonePlace, string>> = { online: scriptFor('online'), preview: scriptFor('preview') }

/** Version of the preview's script, part of a served page's tag, so a browser drops a page with another one. */
export const PHONE_PAGE_VERSION = createHash('sha256').update(SCRIPTS.preview).digest('base64url').slice(0, 8)

/**
 * Add the phone to a phone app's page.
 * @param html - the app's document.
 * @param place - where the page is served.
 * @returns the document with the script at the end of its head, after its title and icon and before the app's own
 * scripts in its body; a document without a head end gets it first.
 */
export function withPhonePage(html: string, place: PhonePlace): string {
  const element = `<script>${SCRIPTS[place]}</script>`
  const end = /<\/head\s*>/i.exec(html)
  return end === null ? element + html : html.slice(0, end.index) + element + html.slice(end.index)
}
