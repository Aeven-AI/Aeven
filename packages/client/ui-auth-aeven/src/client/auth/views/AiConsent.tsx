/**
 * The screen that asks a reader to agree to how Æven's AI uses what they send, before the application starts. It is laid
 * out as the sign-in screens are, in their own frame, title, note, button and footer classes.
 *
 * Apple's review guideline 5.1.2 asks for this permission inside the app. The screen states where messages go and
 * offers two ways out: agree, or sign out.
 * @module
 */

import { useCallback, useState } from 'react'
import type React from 'react'

import Button from '../com/Button.tsx'
import { HeaderMenu } from '../com/HeaderMenu.tsx'
import { MarkBackdrop } from '../com/MarkBackdrop.tsx'
import { AevenMark, LegalFooter } from './Authenticate.tsx'

import * as api from '../services/api.ts'
import { AUTH_ROUTES } from '../services/routes.ts'
import { t } from '../../locales.ts'

/** The points the screen makes, each with its Lucide glyph: `message-circle`, `key-round` and `undo-2`. */
const POINTS = [
  { title: 'aiConsent.ownTitle', note: 'aiConsent.own', glyph: ['M7.9 20A9 9 0 1 0 4 16.1L2 22Z'] },
  {
    title: 'aiConsent.providerTitle',
    note: 'aiConsent.provider',
    glyph: ['M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z', 'M16.5 7.5h.01'],
  },
  { title: 'aiConsent.controlTitle', note: 'aiConsent.control', glyph: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'] },
] as const

/** What the gate hands the screen. */
export interface AiConsentProps {
  /** Called when the reader agrees, before {@link onDone}. */
  readonly onAgree: () => void
  /** Called once the reader agreed or signed out, so the gate re-reads the session. */
  readonly onDone: () => void
}

/**
 * Render the consent screen.
 * @param props - the agreement and completion callbacks.
 * @returns the screen: where messages go, Agree and continue, Sign out, and the legal pages.
 */
export function AiConsent({ onAgree, onDone }: AiConsentProps): React.JSX.Element {
  // The header's menu changes the language, which this screen then draws again in.
  const [, setLocaleRevision] = useState(0)

  const agree = useCallback((): void => {
    onAgree()
    onDone()
  }, [onAgree, onDone])

  const signOut = useCallback((): void => {
    void api.signOut().finally(onDone)
  }, [onDone])

  return (
    <div className="authenticate view">
      <div id="main-content" className="main-content">
        <div className="auth-header">
          <span className="auth-mark"><AevenMark /></span>
          <HeaderMenu onLocaleChange={() => { setLocaleRevision(revision => revision + 1) }} />
        </div>
        <div className="content-container">
          <div className="form-container">
            <form className="form" onSubmit={(event) => { event.preventDefault() }}>
              <span className="form-title">{t('aiConsent.title')}</span>
              <div className="consent-points">
                {POINTS.map(point => (
                  <div className="consent-point" key={point.title}>
                    <span className="consent-point-icon" aria-hidden="true">
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                        {point.glyph.map(path => <path key={path} d={path} />)}
                      </svg>
                    </span>
                    <span className="consent-point-text">
                      <span className="consent-point-title">{t(point.title)}</span>
                      <span className="consent-point-note">{t(point.note)}</span>
                    </span>
                  </div>
                ))}
              </div>
              <div className="action-container">
                <div className="button-container">
                  <Button
                    type={'loaderButton'}
                    cssClass={'loader-button large center'}
                    label={t('aiConsent.agree')}
                    loading={false}
                    onClick={(event) => {
                      event.preventDefault()
                      agree()
                    }}
                  />
                </div>
              </div>
              <div className="subtext">
                <span className="txt">
                  <a
                    href={AUTH_ROUTES.signIn}
                    onClick={(event) => {
                      event.preventDefault()
                      signOut()
                    }}
                  >
                    {t('restore.signOut')}
                  </a>
                </span>
              </div>
            </form>
            <LegalFooter />
          </div>
          <div className="graphics-container">
            <MarkBackdrop />
          </div>
        </div>
      </div>
    </div>
  )
}

export default AiConsent
