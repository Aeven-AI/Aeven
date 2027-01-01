/**
 * The dialog a followed invitation shows: joining, the question after a tapped notification, the wait for a member's
 * device, and why an invitation could not be taken up.
 */
import type { ReactNode } from 'react'
import { Button, Modal, PersonSafetyMenu, Spinner } from '@aeven/client-ui-primitives'
import type { ObservableSnapshot } from '@aeven/client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import type {} from '@aeven/client-ui-layout/client'
import { Avatar } from './Avatar.tsx'
import type { InvitationSender, InvitationState } from './invitation.ts'
import type { NS } from './locales.ts'
import css from './AccountMenu.module.css'

/** Registration-side face of the overlay. */
export interface InvitationDialogInjected {
  hooks: {
    /** What the dialog shows, bound as useInvitation; null while it is closed. */
    invitation: ObservableSnapshot<InvitationState | null>
  }
  /** Accept the invitation under review. */
  accept: () => void
  /** Decline the invitation under review. */
  decline: () => void
  /** Try once more what failed. */
  retry: () => void
  /** Sign out, and return to the invitation to sign in with its address. */
  switchAccount: () => void
  /** Close the dialog. */
  close: () => void
}

/** Full overlay props. */
export type InvitationDialogProps =
  PropsRuntime<'shell.overlay'>
  & PropsLocale<typeof NS>
  & InjectFace<InvitationDialogInjected>

/** What the dialog says in one state. */
interface Content {
  readonly title: string
  readonly description?: string
  /** Who invited the reader, drawn beside the description. */
  readonly from?: InvitationSender
  /** The invitation to report or block its sender by, while the reader decides on it. */
  readonly offerId?: string
  readonly body?: ReactNode
  readonly footer?: ReactNode
}

/**
 * Render the dialog while an invitation is taken up.
 * @param props - composed overlay slot props.
 * @returns the dialog.
 */
export function InvitationDialog({ useInvitation, accept, decline, retry, switchAccount, close, t }: InvitationDialogProps) {
  const state = useInvitation(value => value)
  const closeButton = <Button variant="primary" onClick={close}>{t('notifications.close')}</Button>
  const contentOf = (shown: InvitationState): Content => {
    switch (shown.kind) {
      case 'joining':
        return {
          title: shown.title === undefined ? t('invitation.opening') : t('invitation.joining', { title: shown.title }),
          body: <span className={css.invitationProgress}><Spinner /></span>,
        }
      case 'review': {
        const { from, offerId, title, projectKind } = shown.invitation
        return {
          title: t('invitation.review', { title }),
          from,
          offerId,
          description: t(projectKind === 'chat' ? 'notifications.chatInvite.offer' : 'notifications.invite.offer', { name: from.name, title }),
          footer: (
            <>
              <Button variant="outline" onClick={decline}>{t('notifications.decline')}</Button>
              <Button variant="primary" onClick={accept}>{t('notifications.accept')}</Button>
            </>
          ),
        }
      }
      case 'waiting':
        return {
          title: t('invitation.waiting', { name: shown.from.name }),
          from: shown.from,
          description: t(shown.projectKind === 'chat' ? 'invitation.waiting.chat' : 'invitation.waiting.workspace', {
            name: shown.from.name, title: shown.title,
          }),
          footer: closeButton,
        }
      case 'other-account': {
        const { from, email, title } = shown.invitation
        return {
          title: t('invitation.other'),
          from,
          description: shown.email === undefined
            ? t('invitation.other.noEmail', { name: from.name, email, title })
            : t('invitation.other.body', { name: from.name, email, title, you: shown.email }),
          footer: (
            <>
              <Button variant="outline" onClick={close}>{t('invitation.other.later')}</Button>
              <Button variant="primary" onClick={switchAccount}>{t('invitation.other.switch')}</Button>
            </>
          ),
        }
      }
      case 'gone':
        return { title: t('invitation.gone'), description: t('invitation.gone.body'), footer: closeButton }
      case 'failed':
        return {
          title: t('invitation.failed'),
          description: t(shown.failure === 'locked' ? 'notifications.locked' : 'invitation.failed.body'),
          footer: (
            <>
              <Button variant="outline" onClick={close}>{t('notifications.close')}</Button>
              <Button variant="primary" onClick={retry}>{t('invitation.retry')}</Button>
            </>
          ),
        }
    }
  }
  const content = state === null ? undefined : contentOf(state)
  const from = content?.from
  return (
    <Modal
      open={content !== undefined}
      onClose={close}
      title={content?.title ?? ''}
      closeLabel={t('notifications.close')}
      {...content?.description === undefined || from !== undefined ? {} : { description: content.description }}
      {...content?.footer === undefined ? {} : { footer: content.footer }}
    >
      {from === undefined
        ? content?.body
        : (
          <div className={css.invitation}>
            <Avatar name={from.name} {...from.imageUrl === undefined ? {} : { imageUrl: from.imageUrl }} alt="" />
            <p className={css.invitationText}>{content?.description}</p>
            {content?.offerId !== undefined && (
              <PersonSafetyMenu person={{ offerId: content.offerId, name: from.name }} onBlocked={close} />
            )}
          </div>
        )}
    </Modal>
  )
}
