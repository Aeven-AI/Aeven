/**
 * The modal a phone app is installed and launched from: what it is about on a stage at the left, and at the right a
 * switch between the two systems or stores above the steps that lead there. The step that is next stands open with its
 * explanation and its action; what goes wrong opens the app's error dialog over the modal.
 * @module
 */
import type { ReactNode } from 'react'
import { Button, IconCloseOutline16, IconLucideCheck, Modal, ScrollFade, Spinner } from '@aeven/client-ui-primitives'
import type { TranslateNS } from '@aeven/client-ui-slots'
import css from './PhoneSheet.module.css'

/** One side of the switch. */
export interface SheetWay<Id extends string> {
  readonly id: Id
  readonly label: string
  readonly mark: ReactNode
}

/**
 * The modal.
 * @param props.title - the heading.
 * @param props.stage - what the left side shows.
 * @param props.ways - the two sides of the switch.
 * @param props.way - the chosen side.
 * @param props.onWay - called with the side the reader picks.
 * @param props.children - the chosen side's steps.
 * @param props.problem - what went wrong, shown in a dialog of its own until the reader has read it.
 * @param props.onProblemRead - closes that dialog.
 * @param props.t - namespace-bound translate.
 * @param props.onClose - closes the modal.
 * @returns the modal.
 */
export function PhoneSheet<Id extends string>({ title, stage, ways, way, onWay, children, problem, onProblemRead, t, onClose }: {
  readonly title: string
  readonly stage: ReactNode
  readonly ways: readonly [SheetWay<Id>, SheetWay<Id>]
  readonly way: Id
  readonly onWay: (way: Id) => void
  readonly children: ReactNode
  readonly problem: string | null
  readonly onProblemRead: () => void
  readonly t: TranslateNS<'sidebarFiles'>
  readonly onClose: () => void
}): ReactNode {
  return (
    <>
      {/* Escape reaches every open dialog, so this one stays while the error dialog stands over it. */}
      <Modal open headless onClose={() => { if (problem === null) onClose() }} title={title} width="min(920px, 100%)" className={css.card ?? ''}>
        <div className={css.sheet}>
          <header className={css.header}>
            <h2 className={css.title}>{title}</h2>
            <button type="button" className={css.close} aria-label={t('publish.close')} onClick={onClose}>
              <IconCloseOutline16 size={14} />
            </button>
          </header>
          <ScrollFade className={css.room}>
            <div className={css.stage}>{stage}</div>
            <div className={css.side}>
              <div className={css.ways} role="group">
                {ways.map(({ id, label, mark }) => (
                  <button key={id} type="button" className={css.way} aria-pressed={id === way} onClick={() => { onWay(id) }}>
                    {mark}
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              <div className={css.body}>{children}</div>
            </div>
          </ScrollFade>
        </div>
      </Modal>
      {problem !== null && <SheetProblem problem={problem} onRead={onProblemRead} t={t} />}
    </>
  )
}

/**
 * What went wrong, in a dialog of its own.
 * @param props.problem - the reason.
 * @param props.onRead - closes the dialog.
 * @param props.t - namespace-bound translate.
 * @returns the dialog.
 */
export function SheetProblem({ problem, onRead, t }: {
  readonly problem: string
  readonly onRead: () => void
  readonly t: TranslateNS<'sidebarFiles'>
}): ReactNode {
  return (
    <Modal
      open
      onClose={onRead}
      closeLabel={t('publish.close')}
      title={t('publish.failedTitle')}
      description={problem}
      contentClassName={css.problem ?? ''}
      footer={<Button variant="primary" onClick={onRead}>{t('publish.dismiss')}</Button>}
    />
  )
}

/** The steps of one way, in order. */
export const Steps = ({ children }: { readonly children: ReactNode }): ReactNode => <ol className={css.steps}>{children}</ol>

/**
 * One step.
 * @param props.number - its place, drawn until it is done.
 * @param props.state - done, next, or still to come.
 * @param props.working - whether it is being worked on.
 * @param props.title - what is done in it.
 * @param props.text - how, shown while the step is open.
 * @param props.actions - its buttons.
 * @param props.code - the code it has scanned, at the left of its text and buttons.
 * @param props.children - what it shows below the text.
 * @returns the list item.
 */
export function Step({ number, state, working = false, title, text, actions, code, children }: {
  readonly number: number
  readonly state: 'done' | 'next' | 'later'
  readonly working?: boolean
  readonly title: string
  readonly text?: string
  readonly actions?: ReactNode
  readonly code?: { readonly svg: string; readonly label: string } | undefined
  readonly children?: ReactNode
}): ReactNode {
  return (
    <li className={css.step} data-state={state} aria-current={state === 'next' ? 'step' : undefined}>
      <span className={css.stepMark} aria-hidden="true">
        {working ? <Spinner /> : state === 'done' ? <IconLucideCheck /> : number}
      </span>
      <div className={css.stepBody}>
        <h3 className={css.stepTitle}>{title}</h3>
        {state === 'next' && (
          <div className={css.stepOpen} data-code={code === undefined ? undefined : ''}>
            {text !== undefined && <p className={css.stepText} role={working ? 'status' : undefined}>{text}</p>}
            {code !== undefined && <PhoneCode {...code} />}
            {children}
            {actions !== undefined && <div className={css.actions}>{actions}</div>}
          </div>
        )}
      </div>
    </li>
  )
}

/** What stands in the way on this computer, in place of the steps. */
export const SheetNote = ({ children }: { readonly children: ReactNode }): ReactNode => (
  <p className={css.note}>{children}</p>
)

/**
 * A code a phone's camera reads, dark on white in either theme.
 * @param props.svg - the code as an SVG document.
 * @param props.label - what it opens.
 * @returns the picture.
 */
function PhoneCode({ svg, label }: { readonly svg: string; readonly label: string }): ReactNode {
  return <img className={css.code} src={`data:image/svg+xml,${encodeURIComponent(svg)}`} alt={label} />
}
