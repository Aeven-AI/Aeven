/** The Report and Block menu beside a person. */
import { useState } from 'react'
import { IconLucideBan, IconLucideEllipsisVertical, IconLucideFlag } from './icons/index.tsx'
import { Menu } from './Menu.tsx'
import { useSafetyActions, type SafetyPerson } from './safety-actions.ts'
import css from './PersonSafetyMenu.module.css'

/** Props of {@link PersonSafetyMenu}. */
export interface PersonSafetyMenuProps {
  /** The person the actions are about. */
  person: SafetyPerson
  /** Runs once the reader blocked the person. */
  onBlocked?: (() => void) | undefined
}

/**
 * The ⋯ button beside a person, opening Report and Block; a person already blocked has Report alone.
 * @param props - the person, and what follows a block.
 * @returns the menu, or null outside the iPhone and iPad app.
 */
export function PersonSafetyMenu({ person, onBlocked }: PersonSafetyMenuProps) {
  const safety = useSafetyActions()
  const [open, setOpen] = useState(false)
  if (safety === undefined) return null
  const label = safety.labels.more(person.name)
  const blocked = 'userId' in person && safety.blocked.has(person.userId)
  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      className={css.root as string}
      align="end"
      portal
      items={[
        { id: 'report', label: safety.labels.report, icon: <IconLucideFlag /> },
        ...blocked ? [] : [{ id: 'block', label: safety.labels.block, icon: <IconLucideBan />, danger: true }],
      ]}
      onSelect={(id) => {
        setOpen(false)
        if (id === 'block') {
          safety.block(person, onBlocked)
          return
        }
        safety.report({
          kind: 'person',
          subject: {
            ...'userId' in person ? { userId: person.userId } : { offerId: person.offerId },
            ...person.projectId === undefined ? {} : { projectId: person.projectId },
          },
        })
      }}
      anchor={(
        <button
          type="button"
          className={css.trigger}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => { setOpen(shown => !shown) }}
        >
          <IconLucideEllipsisVertical />
        </button>
      )}
    />
  )
}
