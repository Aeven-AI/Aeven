/**
 * The dialog the file bar's Share button opens: the message share plugin's file share dialog, which creates a public
 * link to a copy of the file as a message's link is created, and manages the account's links.
 * @module
 */
import { useSyncExternalStore, type ReactNode } from 'react'
import type { ShareLinks } from '@aeven/client-ui-message-share/client'
import type { SessionId } from '@aeven/session/types'

/** The message share plugin's public links, while it is mounted. */
let shareLinks: ShareLinks | undefined
const shareLinksListeners = new Set<() => void>()

/**
 * Offer, or stop offering, public links.
 * @param links - the message share plugin's service, or undefined once it is gone.
 */
export function setShareLinks(links: ShareLinks | undefined): void {
  shareLinks = links
  for (const listener of [...shareLinksListeners]) listener()
}

const subscribeShareLinks = (listener: () => void): (() => void) => {
  shareLinksListeners.add(listener)
  return () => { shareLinksListeners.delete(listener) }
}

/**
 * The message share plugin's public links, re-read when the plugin mounts or goes away.
 * @returns the service, or undefined while the plugin is not mounted.
 */
export function useShareLinks(): ShareLinks | undefined {
  return useSyncExternalStore(subscribeShareLinks, () => shareLinks)
}

/**
 * The share dialog of one workspace file.
 * @param props.sessionId - the conversation whose workspace holds the file.
 * @param props.path - the file's path.
 * @param props.onClose - closes the dialog.
 * @returns the dialog, or nothing while the message share plugin is not mounted.
 */
export function ShareDialog({ sessionId, path, onClose }: {
  sessionId: string
  path: string
  onClose: () => void
}): ReactNode {
  const links = useShareLinks()
  if (links === undefined) return null
  return <links.FileShareDialog sessionId={sessionId as SessionId} path={path} onClose={onClose} />
}
