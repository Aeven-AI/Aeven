/**
 * The phone platform this page runs on. A page on a phone cannot have that phone scan a code it shows.
 * @returns `ios` or `android`, or undefined on any other device.
 */
export function phonePlatform(): 'ios' | 'android' | undefined {
  const agent = navigator.userAgent
  // iPadOS reports a desktop Mac agent; touch points tell the two apart.
  if (/iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)) return 'ios'
  if (/Android/.test(agent)) return 'android'
  return undefined
}
