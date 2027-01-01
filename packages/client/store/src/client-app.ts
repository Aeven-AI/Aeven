/** Which app this client is: the one place that recognises Æven's iPhone and iPad app. */

/** A client app that names itself to the Host; `ios` is the iPhone and iPad app. The Host's record is `ClientApp` of `@aeven/llm`. */
export type NamedClientApp = 'ios'

/** How the native app names itself on an iPhone and, being the same build, on an iPad (`mobile/src/native/shell.tsx`). */
const IOS_APP = 'AevenNative (iPhone)'

/**
 * Name this client when it is the iPhone and iPad app.
 * @returns `ios` in that app; undefined in a browser, Safari on an iPhone included, in the desktop app and on Android.
 */
export function clientApp(): NamedClientApp | undefined {
  return typeof navigator !== 'undefined' && navigator.userAgent === IOS_APP ? 'ios' : undefined
}

/**
 * The {@link clientApp} of a request, as a spreadable field that is left out where there is none.
 * @returns the field, or an empty object.
 */
export function clientAppField(): { readonly clientApp?: NamedClientApp } {
  const app = clientApp()
  return app === undefined ? {} : { clientApp: app }
}
