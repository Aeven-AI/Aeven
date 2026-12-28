/**
 * Sidebar shell: column geometry only, ported from the Aeven client's sidebar.
 * Collapse is one CSS state (`.visible`). Above 1024px the in-flow column
 * snaps to its new width while its clipped content transitions; below it the
 * column overlays, and folds again once a click in it opens a Session or a
 * surface. The shell repositions and remounts nothing.
 *
 * The header row holds the `sidebar.header.leading` seat at its leading edge —
 * the browsing region's search field (ui-workspace) — and the
 * `sidebar.header.action` cluster at its trailing one (ui-workspace's view
 * options and add workspace), and the
 * workspace/session browsing region between the New Session link and the foot
 * is the `sidebar.workspaces` registrant's, while the foot holds
 * `sidebar.settings` plus `sidebar.footer.action`; the shell hands them the
 * wide flag (plus an expand request callback for the browser). That flag stays
 * true for the whole collapse, so the wide arrangement stays mounted while the
 * column width is what moves.
 *
 * The fold control is not here: it sits in the conversation's navigation band
 * (ui-conversation's ConversationRoot), where it travels with the column it
 * folds instead of leaving the column with no way back in.
 *
 * Everything below the header row up to the foot scrolls as one body: the New
 * Session link, the `sidebar.nav` rows and the browsing region. The body draws
 * no bar, fades in at its top once scrolled, and passes under the foot, which
 * stays pinned at the bottom.
 */
import clsx from 'clsx'
import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import {
  AevenMark, IconChatPlusAnimated, Tooltip,
} from '@aeven/client-ui-primitives'
import type { SidebarRootComponentProps, SidebarSectionOwnerProps } from './contract/slots.ts'
import css from './SidebarRoot.module.css'

/**
 * Whether an activation is the browser's own navigation, and so ours to handle.
 *
 * Only an unmodified primary pointer click is. Middle click, the context menu's
 * "Open link in new window", and Cmd/Ctrl/Shift/Alt-click each mean "somewhere
 * else", and swallowing them would leave a link that behaves like a button.
 * @param event - the React activation event on the link.
 * @returns true when the shell should open the Session in place instead.
 */
function isPlainActivation(event: ReactMouseEvent | ReactKeyboardEvent): boolean {
  // React's MouseEvent does not carry `button`, so this both narrows the union
  // and rejects a synthetic click; a real primary click reports 0.
  if (!('button' in event) || event.button !== 0) return false
  return !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}

/**
 * The interactive elements a click inside the column can land on. A row that
 * opens something is a same-tab link (New Session, Bots, Imagine, a Session, a
 * Workspace's New Session icon) or a tree row that is not a fold toggle (a
 * Session row's padding, a search result); everything else — buttons, menus,
 * folding Workspace rows — keeps the column open.
 */
const ACTIVATOR = 'a[href], button, [role="treeitem"]'

/**
 * Whether a click inside the column opens something in place, so an overlaid
 * column has done its job and should get out of the way.
 * @param event - the click, seen in the capture phase.
 * @returns true when the click's nearest interactive element navigates.
 */
function opensInPlace(event: ReactMouseEvent): boolean {
  if (!isPlainActivation(event) || !(event.target instanceof Element)) return false
  const activator = event.target.closest(ACTIVATOR)
  if (activator === null) return false
  if (activator.matches('a[href]')) return activator.getAttribute('target') !== '_blank'
  return activator.getAttribute('role') === 'treeitem' && !activator.hasAttribute('aria-expanded')
}

/**
 * Everything the column shows. It takes no fold state and renders for its own changes only, so opening and closing the
 * column moves it without rendering its rows.
 */
const SidebarContents = memo(function SidebarContents({
  startSession,
  chooseWorkspace,
  newSessionHref,
  expandSidebar,
  t,
  renderSlot,
}: Pick<SidebarRootComponentProps, 'startSession' | 'chooseWorkspace' | 'newSessionHref' | 't' | 'renderSlot'>
  & Pick<SidebarSectionOwnerProps, 'expandSidebar'>) {
  /**
   * The address a browser-owned open of the New Session link starts: a middle
   * click, "Open link in new window", a copied address.
   *
   * Asked once and held in state, not re-asked every render: the address has to
   * hold still while the reader looks at it, or it could not be copied or
   * opened deliberately.
   */
  const [target, setTarget] = useState(newSessionHref)

  /**
   * Ask which Workspace a New Session from this link starts in; the chat then
   * opens in place there.
   *
   * Reuse comes first: the flow returns to the picked Workspace's chat that
   * nobody has prompted yet, so text left unsent there comes back instead of
   * being stranded behind a second empty chat. The link then names a fresh
   * chat, because the address it shows is what the browser would start
   * elsewhere.
   */
  const activate = (): void => {
    chooseWorkspace()
    setTarget(newSessionHref())
  }

  return (
    <>
      {/* The replaceable brand remains available to deployments; Aeven's
          presentation hides it behind the full-width menu row. */}
      <button
        type="button"
        className={css.brand}
        aria-label={t('session.new.label')}
        onClick={() => { startSession() }}
      >
        <span className={css.brandIdentity} aria-hidden="true">
          <span className={css.brandMark}>
            {renderSlot('sidebar.brand.mark', { size: 24 }, { fallback: <AevenMark size={24} /> })}
          </span>
          {/* No fallback: unoccupied, the brand is the mark alone. A
              deployment that wants wording here registers an occupant. */}
          <span className={css.brandName}>
            {renderSlot('sidebar.brand.name', {})}
          </span>
        </span>
      </button>

      <div className={css.header}>
        {/* The row's leading seat takes the room the trailing cluster leaves:
            the browsing region's search field opens across it. Both are
            clipped by the collapsing column exactly as the body is. */}
        <div className={css.headerLeading}>
          {renderSlot('sidebar.header.leading', {})}
        </div>
        <div className={css.headerActions}>
          {renderSlot('sidebar.header.action', {})}
        </div>
      </div>

      {/* Aeven `.side-content`: everything below the menu button narrows and
          fades as one body. */}
      <div className={css.sideContent}>
        {/* Tracks the column so trailing row icons stay on the moving edge. */}
        <div className={css.sideContentInner}>
          <div className={css.topFade} aria-hidden="true" />
          <Tooltip label={t('session.new.label')} disabled>
            {/* A real anchor, not a button with a click handler: the browser
                then owns middle-click, "Open link in new window" and the
                status-bar address, which no scripted `window.open` gives
                back. Plain activation is intercepted so the SPA still
                creates the Session, opens it and pushes history in place;
                every modified activation is left to the browser. */}
            <a
              className={css.newSession}
              href={target.href}
              aria-label={t('session.new.label')}
              onClick={(event) => { if (!isPlainActivation(event)) return; event.preventDefault(); activate() }}
              onKeyDown={(event) => {
                // Enter is a real navigation for a link, so it needs the same
                // interception a plain click gets; Space already scrolls
                // rather than activating, and this does not add it.
                if (!isPlainActivation(event)) return
                event.preventDefault()
                activate()
              }}
            >
              <IconChatPlusAnimated className={css.newSessionIcon} />
              <span className={css.newSessionLabel}>{t('session.new')}</span>
            </a>
          </Tooltip>

          {/* Rows contributed under the New Session link, such as Imagine,
              drawn with the same row geometry. */}
          {renderSlot('sidebar.nav', {
            rowClassName: css.newSession ?? '',
            iconClassName: css.newSessionIcon ?? '',
            labelClassName: css.newSessionLabel ?? '',
          })}

          {/* The gap above the browsing region is its own box: neither the
              Imagine row nor the region's first row carries the other's
              spacing, so either can change height without moving the gap. */}
          <div className={css.spacer} aria-hidden="true" />

          {/* The browsing region fills the column between the controls and
              the foot; its occupant rides the same slot. */}
          <div className={css.regionArea}>
            {renderSlot('sidebar.workspaces', {
              wide: true,
              expandSidebar,
            })}
          </div>

          {/* Footer actions stack above Settings. */}
          <div className={css.footArea}>
            <div className={css.footerActions}>
              {renderSlot('sidebar.footer.action', { wide: true })}
            </div>
            <div className={css.settingsArea}>
              {renderSlot('sidebar.settings', { wide: true })}
            </div>
          </div>
        </div>
      </div>
    </>
  )
})

/**
 * Render the sidebar column shell.
 * @param props - composed slot props (runtime share + injected callbacks, contract/slots.ts).
 * @returns the sidebar element tree.
 */
export function SidebarRoot({
  collapsed,
  startSession,
  chooseWorkspace,
  newSessionHref,
  toggleSidebar,
  t,
  renderSlot,
}: SidebarRootComponentProps) {
  // The open width is the theme's Aeven token, exactly as the client's
  // `$widthSidebar` is. Nothing measures or publishes it: collapsing is the
  // `.visible` class alone, so no render writes a width during the transition.

  /**
   * The content blocker, whose display is the breakpoint's own answer to
   * whether the column overlays the conversation.
   */
  const blocker = useRef<HTMLDivElement | null>(null)

  const folded = useRef(collapsed)
  folded.current = collapsed
  const expandSidebar = useCallback(() => { if (folded.current) toggleSidebar() }, [toggleSidebar])

  /**
   * Fold an overlaid column once a click inside it opens something, so the
   * opened Session or surface is not left behind the panel. Capture phase,
   * because row controls such as a Workspace's New Session icon stop
   * propagation; React carries portaled descendants (the search dialog) here
   * too.
   * @param event - the click anywhere in the column.
   */
  const foldAfterOpen = (event: ReactMouseEvent): void => {
    if (collapsed || blocker.current === null) return
    if (getComputedStyle(blocker.current).display === 'none') return
    if (opensInPlace(event)) toggleSidebar()
  }

  // A menu's card is drawn outside the column, so a row of it that opens something, such as New chat in a Workspace's
  // options, is heard on the document: it carries `data-opens-in-place` (see `MenuItem.opens`).
  useEffect(() => {
    const foldAfterMenu = (event: MouseEvent): void => {
      if (folded.current || blocker.current === null || getComputedStyle(blocker.current).display === 'none') return
      if (event.target instanceof Element && event.target.closest('[data-opens-in-place]') !== null) toggleSidebar()
    }
    document.addEventListener('click', foldAfterMenu, true)
    return () => { document.removeEventListener('click', foldAfterMenu, true) }
  }, [toggleSidebar])

  return (
    <div className={clsx(css.root, !collapsed && css.visible)}>
      <div className={css.content} onClickCapture={foldAfterOpen}>
        <SidebarContents
          startSession={startSession}
          chooseWorkspace={chooseWorkspace}
          newSessionHref={newSessionHref}
          expandSidebar={expandSidebar}
          t={t}
          renderSlot={renderSlot}
        />

        {/* Aeven keeps the translucent panel last inside the content column so
            it paints under the z-indexed button and body above it. */}
        <div className={css.panel} aria-hidden="true" />
      </div>

      {/* Aeven `.content-blocker`: below the med breakpoint the column overlays
          the conversation instead of pushing it, and this dims and blurs what
          it covers. Display is a CSS decision, so the node is always mounted;
          above the breakpoint it is `display: none` and reachable by nothing. */}
      <div
        ref={blocker}
        className={css.contentBlocker}
        role="presentation"
        onClick={() => { toggleSidebar() }}
      />
    </div>
  )
}
