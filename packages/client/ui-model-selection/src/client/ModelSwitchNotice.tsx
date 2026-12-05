/**
 * The notice that a conversation's model is not available on this device and the conversation now uses the Host's
 * default model.
 */
import { Button, Modal } from '@aeven/client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import type {} from '@aeven/client-ui-layout/client'
import type { ModelSwitchNotice as Notice } from './service.ts'

/** Registration-side business face for the notice. */
export interface ModelSwitchNoticeInjected {
  hooks: {
    /** The latest switch away from an unavailable model, bound by the renderer as useSwitched. */
    switched: {
      getSnapshot(): Notice | null
      subscribe(listener: () => void): () => void
    }
  }
  /** Dismiss the notice. */
  close: () => void
}

/** Composed props: standard kit, this entry's injected share, and the `model` dictionaries. */
export type ModelSwitchNoticeProps = PropsRuntime<'shell.overlay'> & InjectFace<ModelSwitchNoticeInjected> & PropsLocale<'model'>

/**
 * Render the switch notice; nothing while no switch awaits dismissal.
 * @param props - standard kit, the injected notice and dismissal, and the `model` dictionaries.
 * @returns the dialog, or null.
 */
export function ModelSwitchNotice({ useSwitched, close, t }: ModelSwitchNoticeProps) {
  const notice = useSwitched(snapshot => snapshot)
  if (notice === null) return null
  return (
    <Modal
      open
      onClose={close}
      closeLabel={t('error.close')}
      title={t('switched.title', { model: notice.from })}
      description={t('switched.description', { model: notice.to })}
      footer={<Button variant="primary" onClick={close}>{t('error.dismiss')}</Button>}
    />
  )
}
