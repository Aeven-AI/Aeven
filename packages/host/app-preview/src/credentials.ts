/**
 * Credentials written into an app's files. Everyone who opens a published app reads its files, so a publish is refused
 * while one of them holds a value only a server may know, such as a Stripe secret key. Values made for pages, such as a
 * Stripe publishable key, a Maps browser key or the database's public key, pass.
 * @module
 */

/** Files a page's code and data are written in; pictures, fonts and media hold no text a key is pasted into. */
const TEXT = /\.(?:html?|[cm]?[jt]sx?|css|json|map|txt|md|xml|svg|ya?ml|toml|ini|env|pem|p8|key)$/i

/** What each credential looks like: a prefix its issuer gives to no public value, and enough characters after it to be a real one. */
const CREDENTIALS: ReadonlyArray<readonly [name: string, form: RegExp]> = [
  ['a Stripe secret key', /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/],
  ['a Stripe webhook secret', /\bwhsec_[A-Za-z0-9+/=]{24,}/],
  ['an AI provider\'s API key', /\bsk-(?:ant-[\w-]{32,}|(?:proj|svcacct|admin)-[\w-]{40,}|or-v1-[0-9a-f]{32,}|[0-9a-f]{32}\b|[A-Za-z0-9]{48}\b)/],
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{60,})/],
  ['an AWS access key', /["'`=\s]A(?:KIA|SIA)[0-9A-Z]{16}["'`\s]/],
  ['a Slack token', /\bxox[abeprs]-[0-9A-Za-z-]{20,}/],
  ['a WhatsApp or Meta access token', /["'`=]EAA[A-Za-z0-9]{80,}["'`\s]/],
  ['a SendGrid key', /\bSG\.[\w-]{22}\.[\w-]{43}/],
  ['a Google client secret', /\bGOCSPX-[\w-]{28}/],
  ['a private key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----(?:\\[rn]|\s)*[A-Za-z0-9+/=]{40,}/],
  ['a database password', /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/[^\s:@/"'`]*:(?!pass|secret|[$<{*])[^\s@/"'`]{6,}@/i],
]

/** A signed token with its payload: Supabase's service key is one that names the `service_role`. */
const TOKEN = /\beyJ[\w-]+\.(eyJ[\w-]+)\.[\w-]{20,}/g

/** Why a publish stopped: one of the files everyone would read holds a credential. */
export class PublishCredentialError extends Error {
  /**
   * @param file - the file's place in the site.
   * @param credential - what it holds, such as `a Stripe secret key`; never the value.
   */
  constructor(readonly file: string, readonly credential: string) {
    super(`${file} holds ${credential}, and everyone who opens a published app can read its files. Take it out of the app's `
      + 'code, keep it with app_database action set_secret, and use it in a server function. Tell the person to replace the key '
      + 'where it was issued if the app was published or shared with it before')
    this.name = 'PublishCredentialError'
  }
}

/**
 * Whether a file can hold a credential as text.
 * @param place - the file's place in the site.
 * @returns true for code, pages and data.
 */
export function holdsText(place: string): boolean {
  return TEXT.test(place)
}

/**
 * The credential a text holds.
 * @param text - a file's text.
 * @returns what it is, such as `a Stripe secret key`, or undefined when the text holds none. Never the value itself.
 */
export function credentialIn(text: string): string | undefined {
  for (const [name, form] of CREDENTIALS) if (form.test(text)) return name
  for (const [, payload] of text.matchAll(TOKEN)) {
    if (/"role"\s*:\s*"service_role"/.test(Buffer.from(payload as string, 'base64url').toString('utf8'))) return 'a database service key'
  }
  return undefined
}
