/** The report dialog, the block confirmation, what each answers with, and why one did not go through. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, Input, Modal, SettingsRow, SettingsSelect } from '@aeven/client-ui-primitives'
import type { ReportTarget } from '@aeven/client-ui-primitives'
import type { ObservableSnapshot } from '@aeven/client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import type {} from '@aeven/client-ui-layout/client'
import { NOTE_CHARS, REPORT_REASONS, type ReportReason, type SafetyDialog, type SafetyFailure } from './desk.ts'
import type { NS } from './locales.ts'
import css from './Safety.module.css'

/** Registration-side face of the overlay. */
export interface SafetyDialogsInjected {
  hooks: {
    /** The dialog on show, bound as useDialog. */
    dialog: ObservableSnapshot<SafetyDialog | null>
    /** Why the last call did not go through, bound as useFailure. */
    failure: ObservableSnapshot<SafetyFailure | null>
    /** Whether a call is being sent, bound as useBusy. */
    busy: ObservableSnapshot<boolean>
  }
  /** Send the report on show. */
  report: (reason: ReportReason, note: string) => void
  /** Block the person the dialog asks about. */
  block: () => void
  /** Close the dialog. */
  close: () => void
  /** Close the failure message. */
  closeFailure: () => void
}

/** Full overlay props. */
export type SafetyDialogsProps =
  PropsRuntime<'shell.overlay'>
  & PropsLocale<typeof NS>
  & InjectFace<SafetyDialogsInjected>

type Translate = SafetyDialogsProps['t']

/** The report form, whose choices start afresh for each thing reported. */
function ReportDialog({ target, busy, report, close, t }: {
  target: ReportTarget | undefined
  busy: boolean
  report: SafetyDialogsInjected['report']
  close: () => void
  t: Translate
}): ReactNode {
  const [reason, setReason] = useState<ReportReason | undefined>(undefined)
  const [note, setNote] = useState('')
  useEffect(() => {
    if (target === undefined) return
    setReason(undefined)
    setNote('')
  }, [target])
  return (
    <Modal
      open={target !== undefined}
      onClose={close}
      title={t('report')}
      closeLabel={t('close')}
      {...target === undefined ? {} : { description: t(`report.${target.kind}`) }}
      footer={(
        <>
          <Button variant="outline" onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" disabled={reason === undefined} busy={busy} onClick={() => { if (reason !== undefined) report(reason, note) }}>
            {t('report.send')}
          </Button>
        </>
      )}
    >
      <div className={css.form}>
        <SettingsRow
          title={t('report.reason')}
          control={(
            <SettingsSelect
              items={REPORT_REASONS.map(id => ({ id, label: t(`report.${id}`) }))}
              selectedId={reason ?? ''}
              value={reason === undefined ? t('report.choose') : t(`report.${reason}`)}
              onSelect={(id) => { setReason(REPORT_REASONS.find(known => known === id)) }}
            />
          )}
        />
        <Input
          value={note}
          maxLength={NOTE_CHARS}
          placeholder={t('report.note')}
          aria-label={t('report.note')}
          onChange={(event) => { setNote(event.target.value) }}
        />
      </div>
    </Modal>
  )
}

/** What the failure message says. */
const FAILURE_KEYS = {
  'report-limit': 'failed.reportLimit',
  'block-limit': 'failed.blockLimit',
  'failed': 'failed.body',
} as const satisfies Record<SafetyFailure, string>

/**
 * Render the dialog on show.
 * @param props - composed overlay slot props.
 * @returns the dialogs.
 */
export function SafetyDialogs({ useDialog, useFailure, useBusy, report, block, close, closeFailure, t }: SafetyDialogsProps) {
  const dialog = useDialog(value => value)
  const failure = useFailure(value => value)
  const busy = useBusy(value => value)
  const ok = (onClick: () => void): ReactNode => <Button variant="primary" onClick={onClick}>{t('ok')}</Button>
  return (
    <>
      <ReportDialog target={dialog?.kind === 'report' ? dialog.target : undefined} busy={busy} report={report} close={close} t={t} />
      <Modal
        open={dialog?.kind === 'reported'}
        onClose={close}
        title={t('reported.title')}
        closeLabel={t('close')}
        description={t('reported.body')}
        footer={ok(close)}
      />
      <Modal
        open={dialog?.kind === 'block'}
        onClose={close}
        title={dialog?.kind === 'block' ? t('block.title', { name: dialog.person.name }) : ''}
        closeLabel={t('close')}
        description={t('block.body')}
        footer={(
          <>
            <Button variant="outline" onClick={close}>{t('cancel')}</Button>
            <Button variant="outline" className={css.blockAction} busy={busy} onClick={block}>{t('block')}</Button>
          </>
        )}
      />
      <Modal
        open={dialog?.kind === 'blocked'}
        onClose={close}
        title={dialog?.kind === 'blocked' ? t('blocked.title', { name: dialog.name }) : ''}
        closeLabel={t('close')}
        description={t('blocked.body')}
        footer={ok(close)}
      />
      <Modal
        open={failure !== null}
        onClose={closeFailure}
        title={t('failed.title')}
        closeLabel={t('close')}
        {...failure === null ? {} : { description: t(FAILURE_KEYS[failure]) }}
        footer={ok(closeFailure)}
      />
    </>
  )
}
