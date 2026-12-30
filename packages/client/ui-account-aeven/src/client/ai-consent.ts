/**
 * Taking back the agreement to how Æven's AI uses data, which the phone app asks for before it starts and announces as
 * `window.avnAiConsent`.
 * @module
 */

/** The phone app's half. */
export interface AiConsentShell {
  /** Forget the reader's agreement on this device and return to the screen that asks for it. */
  readonly withdraw: () => void
}

/**
 * The agreement the phone app announces.
 * @returns it, or undefined in a client that does not ask for one.
 */
export function aiConsentShell(): AiConsentShell | undefined {
  return (window as { avnAiConsent?: AiConsentShell }).avnAiConsent
}
