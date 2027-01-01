/**
 * The signed-in reader, published where a plugin bundle can read it.
 *
 * This library is linked into the boot kernel, because the gate runs before
 * the plugin graph exists; a plugin bundle therefore cannot import it and
 * reach this session. So the gate states the reader on the page, the same way
 * the Host states the endpoints, and any plugin reads it from there.
 * @module
 */

import { helpCenterUrl, pictureUrl, webUrl } from './config.ts'
import { account, cloud, cloudResponse, mfa, removeAvatar, safety, setDisplayName, setLocale as storeLocale, signOut, uploadAvatar } from './api.ts'
import type { SafetyRoute } from './api.ts'
import { session } from './session.ts'
import { readInvitation, type Invitation } from './invitation.ts'
import { tellFileCache } from './file-cache.ts'
import { takePendingAuthLocale } from '../../locales.ts'
import { onAccountLocale, onAccountNotifications } from './watch.ts'
import { installApp, installOffer, type InstallOffer, type InstallOutcome } from './install.ts'
import { takePasskeyUnlock, type PasskeyUnlock } from './passkey-unlock.ts'

/** What a plugin may know about the signed-in reader. */
export interface AevenReader {
  /** Aeven user id. */
  readonly userId: string
  /** Chosen display name, absent until the reader sets one. */
  readonly displayName?: string
  /** Sign-in email address, absent for an account that has none. */
  readonly email?: string
  /** Absolute URL of the uploaded picture, absent until the reader sets one. */
  readonly imageUrl?: string
  /** The Aeven account page, absent when this deployment names no web client. */
  readonly accountUrl?: string
  /** The help center's origin, absent when this deployment names no help center. */
  readonly helpCenterUrl?: string
  /** The language the account reads in, `en`, `es` or `zh`; absent until the reader chooses one. */
  readonly locale?: string
  /**
   * Follow the account's language as it changes on any page of the account, the
   * Aeven website included.
   * @param listener - called with the language id the API stored.
   * @returns disposer removing the listener.
   */
  readonly onLocale: (listener: (locale: string) => void) => () => void
  /**
   * Follow changes to the account's notifications and shared projects: an offer to or from the account, or a change
   * to the members, roles or keys of a project it belongs to, made on any device or by another account.
   * @param listener - called each time the API reports a change.
   * @returns disposer removing the listener.
   */
  readonly onNotifications: (listener: () => void) => () => void
  /**
   * True when the reader signed in through an authentication screen of this page; absent when the page restored
   * an earlier session. A surface that greets a new sign-in reads it.
   */
  readonly signedInThisPage?: true
  /**
   * Take the unlock a passkey sign-in on this page prepared for the account's synced data, once; present only with
   * {@link signedInThisPage}.
   * @returns the unlock, or undefined when the sign-in prepared none.
   */
  readonly takePasskeyUnlock?: () => PasskeyUnlock | undefined
  /**
   * Read an invitation by the id its mail link carries.
   * @param offerId - the id.
   * @returns the invitation, or undefined when none has the id; rejects when the API cannot be reached.
   */
  readonly invitation: (offerId: string) => Promise<Invitation | undefined>
  /**
   * The absolute URL of another account's picture, as the members of a shared project carry it.
   * @param path - the stored path.
   * @returns the URL, or undefined when this deployment names no media origin.
   */
  readonly pictureUrl: (path: string) => string | undefined
  /** End the Aeven session; the caller decides where the reader goes next. */
  readonly signOut: () => Promise<void>
  /**
   * Store the name Aeven calls the reader by — the same account name the
   * sign-up naming step asks for — and restate the reader with it, so the
   * account menu and the next message carry the new name.
   * @param displayName - the name to store, trimmed.
   * @returns the name the API stored.
   */
  readonly setDisplayName: (displayName: string) => Promise<string>
  /**
   * Store the language Aeven writes mail to this account in, so a message sent
   * later arrives in it rather than in whatever was chosen when it was written.
   * @param locale - the app's locale id, one of `en`, `es` or `zh`.
   * @returns the language the API stored.
   */
  readonly setLocale: (locale: string) => Promise<string>
  /**
   * Replace the account's picture with the picture the reader picked, and
   * restate the reader with it, so every surface that draws the reader follows.
   * @param image - the file the reader picked.
   * @returns the picture's absolute URL, absent when the account now has none.
   */
  readonly setImage: (image: Blob) => Promise<string | undefined>
  /**
   * Remove the account's picture, leaving the initial in its place.
   * @returns nothing; the restated reader has no picture.
   */
  readonly removeImage: () => Promise<void>
  /** Authenticator operations authenticated as this reader; secrets remain in server storage. */
  readonly mfa: typeof mfa
  /**
   * Call one of Aeven's `/api/cloud` account routes as this reader.
   * @param path - the route below `/api/cloud`, starting with `/`.
   * @param init - method and body; the credential is supplied.
   * @returns the decoded response body.
   */
  readonly cloud: <T>(path: string, init?: RequestInit) => Promise<T>
  /**
   * Call one of Aeven's `/api/cloud` account routes as this reader and keep the response, for a streamed body.
   * @param path - the route below `/api/cloud`, starting with `/`.
   * @param init - method, body, and signal; the credential is supplied.
   * @returns the response, whatever its status.
   */
  readonly cloudResponse: (path: string, init?: RequestInit) => Promise<Response>
  /**
   * Call one of Aeven's `/api/account` routes — export, deletion, restore — as this reader.
   * @param path - the route below `/api/account`, starting with `/`.
   * @param init - method and body; the credential is supplied.
   * @returns the decoded response body.
   */
  readonly account: <T>(path: string, init?: RequestInit) => Promise<T>
  /**
   * Call one of Aeven's `/api/reports` and `/api/blocks` routes as this reader.
   * @param route - the route below `/api`, starting with `/`.
   * @param init - method and body; the credential is supplied.
   * @returns the decoded response body.
   */
  readonly safety: <T>(route: SafetyRoute, init?: RequestInit) => Promise<T>
  /**
   * What an Install item would do on this page.
   * @returns the offer, or undefined off a phone and inside the installed app.
   */
  readonly installOffer: () => InstallOffer | undefined
  /**
   * Install the app to the home screen.
   * @returns the browser dialog's answer, or the platform whose manual steps to show.
   */
  readonly installApp: () => Promise<InstallOutcome>
}

/** Whether an authentication screen of this page was left signed in. */
let signedInThisPage = false

/** Record that an authentication screen of this page finished with the reader signed in. */
export function markSignedInThisPage(): void {
  signedInThisPage = true
}

/**
 * Give the signed-in account the language the reader picked on the sign-in
 * screens, when one is pending.
 *
 * That pick is newer than the language the account holds, which the profile
 * carries and the app follows once it boots; without this, signing in would
 * switch the app back to the account's older language. The account write is
 * not awaited: the published reader already carries the pick, and a failed
 * write leaves only mail in the older language until the next switch.
 */
export function adoptPendingLocale(): void {
  if (!session.userSignedIn) return
  const picked = takePendingAuthLocale()
  if (picked === undefined || picked === session.locale) return
  session.locale = picked
  void storeLocale(picked).catch(() => undefined)
}

/** Page global carrying the reader. */
interface ReaderScope {
  __AVN_AEVEN_READER__?: AevenReader
}

/**
 * State the restored reader on the page.
 *
 * A page with nobody signed in states nothing, so a plugin reading the global
 * sees the same absence whether the gate ran and found no session or no Aeven
 * authority is configured at all.
 */
export function publishReader(): void {
  const scope = globalThis as ReaderScope
  if (!session.userSignedIn || session.userId === null) {
    delete scope.__AVN_AEVEN_READER__
    return
  }
  tellFileCache(session.userId)
  const web = webUrl()
  const help = helpCenterUrl()
  const imageUrl = imageUrlOf()
  scope.__AVN_AEVEN_READER__ = {
    userId: session.userId,
    ...session.displayName === undefined ? {} : { displayName: session.displayName },
    ...session.email === undefined ? {} : { email: session.email },
    ...imageUrl === undefined ? {} : { imageUrl },
    ...web === undefined ? {} : { accountUrl: `${web}/account/` },
    ...help === undefined ? {} : { helpCenterUrl: help },
    ...session.locale === undefined ? {} : { locale: session.locale },
    onLocale: onAccountLocale,
    onNotifications: onAccountNotifications,
    ...signedInThisPage ? { signedInThisPage: true as const, takePasskeyUnlock } : {},
    invitation: offerId => readInvitation(offerId),
    pictureUrl,
    signOut,
    setDisplayName: async (displayName: string) => {
      const stored = await setDisplayName(displayName)
      publishReader()
      return stored
    },
    setLocale: (locale: string) => storeLocale(locale),
    setImage: async (image: Blob) => {
      await uploadAvatar(image)
      publishReader()
      return imageUrlOf()
    },
    removeImage: async () => {
      await removeAvatar()
      publishReader()
    },
    cloud,
    cloudResponse,
    account,
    safety,
    mfa,
    installOffer,
    installApp,
  }
}

/**
 * The picture URL the account's stored path resolves to.
 * @returns the absolute URL, absent when the account has no picture or the deployment names no media origin.
 */
function imageUrlOf(): string | undefined {
  const path = session.profile?.avatar?.url
  return path === undefined ? undefined : pictureUrl(path)
}

/**
 * Read the stated reader.
 * @returns the reader, or undefined when nobody is signed in.
 */
export function publishedReader(): AevenReader | undefined {
  return (globalThis as ReaderScope).__AVN_AEVEN_READER__
}
