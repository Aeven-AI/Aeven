/**
 * Exact Æven web design tokens from `packages/client/ui-theme/src/styles/aeven-language.css`.
 */

export const FONT_REGULAR = 'GoogleSansFlex-Regular'
export const FONT_MEDIUM = 'GoogleSansFlex-Medium'

export interface Theme {
  readonly dark: boolean
  /** `--dsw-alias-bg-base` (canvas behind chat & composer) */
  readonly bg: string
  /** `--dsw-alias-bg-layer-1` / `--dsw-specific-input-major` / `--dsw-specific-bubble` */
  readonly surface: string
  /** `--dsw-specific-sidebar-fill` */
  readonly sidebar: string
  /** `--dsw-alias-bg-layer-2` (Settings sheet) */
  readonly sheet: string
  /** `--dsw-alias-bg-layer-3` / `--dsw-specific-menu` */
  readonly elevated: string
  /** `--dsw-aeven-disc` (40px header circular controls) */
  readonly disc: string
  /** `--dsw-aeven-disc-ink` */
  readonly discInk: string
  /** `--dsw-alias-label-primary` */
  readonly text: string
  /** `--dsw-alias-label-secondary` */
  readonly textSecondary: string
  /** `--dsw-alias-label-tertiary` */
  readonly textTertiary: string
  /** `--dsw-alias-border-l2` */
  readonly border: string
  /** `--dsw-alias-border-l1` */
  readonly borderSubtle: string
  /** `--dsw-alias-interactive-bg-hover` */
  readonly hover: string
  /** `--dsw-alias-button-primary-fill` (monochrome ink in Æven) */
  readonly accent: string
  /** `--dsw-tint-business-10` */
  readonly accentSoft: string
  /** `--dsw-alias-state-error-primary` */
  readonly danger: string
  /** `--dsw-tint-error-10` */
  readonly dangerSoft: string
  /** `--dsw-specific-bubble` */
  readonly userBubble: string
  /** `--dsw-alias-markdown-code-block` */
  readonly codeBg: string
  /** `--dsw-alias-markdown-code-block-banner` */
  readonly codeBanner: string
  /** `--dsw-alias-bg-mask-1` */
  readonly scrim: string
  /** `--dsw-static-neutral-1000` (fixed black for Settings close/back circles) */
  readonly fixedBlack: string
  /** `--dsw-static-neutral-00` */
  readonly fixedWhite: string
  /** `--dsw-alias-button-primary-fill` */
  readonly inverse: string
  /** `--dsw-alias-label-primary-foreground` */
  readonly onInverse: string
  /** `--dsw-specific-login-input` */
  readonly loginInput: string
}

export const LIGHT_THEME: Theme = {
  dark: false,
  bg: '#f2f2f2',
  surface: '#ffffff',
  sidebar: '#ffffff',
  sheet: '#ffffff',
  elevated: '#ffffff',
  disc: '#ffffff',
  discInk: '#000000',
  text: '#000000',
  textSecondary: 'rgb(80, 80, 80)',
  textTertiary: 'rgb(150, 150, 150)',
  border: 'rgba(0, 0, 0, 0.1)',
  borderSubtle: 'rgba(0, 0, 0, 0.04)',
  hover: 'rgba(0, 0, 0, 0.05)',
  accent: '#000000',
  accentSoft: 'rgba(0, 0, 0, 0.08)',
  danger: 'rgb(236, 19, 19)',
  dangerSoft: 'rgba(236, 19, 19, 0.1)',
  userBubble: '#ffffff',
  codeBg: '#ffffff',
  codeBanner: '#ffffff',
  scrim: 'rgba(0, 0, 0, 0.24)',
  fixedBlack: '#000000',
  fixedWhite: '#ffffff',
  inverse: '#000000',
  onInverse: '#ffffff',
  loginInput: '#f2f2f2',
}

export const DARK_THEME: Theme = {
  dark: true,
  bg: '#111111',
  surface: '#222222',
  sidebar: '#222222',
  sheet: '#1e1e1e',
  elevated: '#242424',
  disc: '#222222',
  discInk: '#ffffff',
  text: '#ffffff',
  textSecondary: '#ffffff',
  textTertiary: 'rgb(165, 165, 165)',
  border: 'rgba(255, 255, 255, 0.12)',
  borderSubtle: 'rgba(255, 255, 255, 0.06)',
  hover: 'rgba(255, 255, 255, 0.08)',
  accent: '#f5f5f5',
  accentSoft: 'rgba(245, 245, 245, 0.1)',
  danger: 'rgb(242, 90, 90)',
  dangerSoft: 'rgba(242, 90, 90, 0.1)',
  userBubble: '#222222',
  codeBg: '#222222',
  codeBanner: '#242424',
  scrim: 'rgba(0, 0, 0, 0.48)',
  fixedBlack: '#000000',
  fixedWhite: '#ffffff',
  inverse: '#f5f5f5',
  onInverse: '#000000',
  loginInput: '#222222',
}
