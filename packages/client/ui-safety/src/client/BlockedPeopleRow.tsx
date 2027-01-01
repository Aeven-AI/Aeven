/** The Settings row that opens the list of blocked people. */
import { useState } from 'react'
import { Button, Modal, SettingsRow } from '@aeven/client-ui-primitives'
import type { ObservableSnapshot } from '@aeven/client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import type {} from '@aeven/client-ui-settings/client'
import type { BlockedPerson } from './desk.ts'
import type { NS } from './locales.ts'
import css from './Safety.module.css'

/** Registration-side face of the row. */
export interface BlockedPeopleRowInjected {
  hooks: {
    /** The people the account blocked, bound as usePeople. */
    people: ObservableSnapshot<readonly BlockedPerson[]>
  }
  /** Unblock one person. */
  unblock: (userId: string) => Promise<void>
}

/** Full Settings-row props. */
export type BlockedPeopleRowProps =
  PropsRuntime<'settings.general.item'>
  & PropsLocale<typeof NS>
  & InjectFace<BlockedPeopleRowInjected>

/**
 * Render the row and its list.
 * @param props - composed Settings slot props.
 * @returns the row.
 */
export function BlockedPeopleRow({ usePeople, unblock, t }: BlockedPeopleRowProps) {
  const people = usePeople(value => value)
  const [open, setOpen] = useState(false)
  const [waiting, setWaiting] = useState<string | undefined>(undefined)
  return (
    <>
      <SettingsRow
        title={t('people.title')}
        description={t('people.description')}
        control={<Button variant="outline" onClick={() => { setOpen(true) }}>{t('people.view')}</Button>}
      />
      <Modal
        open={open}
        onClose={() => { setOpen(false) }}
        title={t('people.title')}
        closeLabel={t('close')}
        {...people.length === 0 ? { description: t('people.empty') } : {}}
      >
        {people.length > 0 && (
          <ul className={css.people}>
            {people.map(person => (
              <li key={person.userId} className={css.person}>
                <span className={css.name}>{person.name}</span>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={waiting !== undefined && waiting !== person.userId}
                  busy={waiting === person.userId}
                  onClick={() => {
                    setWaiting(person.userId)
                    void unblock(person.userId).finally(() => { setWaiting(undefined) })
                  }}
                >
                  {t('people.unblock')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </>
  )
}
