/**
 * The `phone_app` tool: the conversation does what the Install and Launch windows of a phone app do. It starts the
 * same builds as their buttons, opens the window beside the chat, where the person follows the build and finds the
 * code to scan or the store's page, and says what is still needed. What only the person can do stays theirs: entering
 * their App Store Connect key, adding the app there, and submitting it for review. A start that sends the app to
 * Apple waits for the person's approval.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@aeven/agent'
import { defineTool, type PreToolDecision } from '@aeven/tools'
import { assertNever } from '@aeven/util-values'
import type { PhoneBuildRefusal, PhoneBuildState } from './phone-builds.ts'
import type { ListingGap } from './phone-listing.ts'
import type { PhoneStoreState } from './phone-store.ts'

/** What a build came to when one was asked for or asked after; `cloud` for one made away from the person's computer. */
export type PhoneBuildAnswer =
  | { readonly refused: PhoneBuildRefusal }
  | { readonly refused?: undefined; readonly build: PhoneBuildState; readonly cloud: boolean }

/** A phone app the tool acts on. */
export interface PhoneAppTarget {
  /** What its store page lacks, in the order the Launch window names it. */
  readonly missing: readonly ListingGap[]
  /**
   * Tell how a build for Android stands, or start one; one already running goes on.
   * @param target - the file for one's own phone, or for Google Play.
   * @param start - whether to start one.
   * @returns the answer.
   */
  readonly android: (target: 'android' | 'play', start: boolean) => Promise<PhoneBuildAnswer>
  /**
   * Tell where the app stands with Apple, or take it one build further.
   * @param start - whether to take it further.
   * @returns the state, or undefined where this Host sends no app to Apple.
   */
  readonly apple: (start: boolean) => Promise<PhoneStoreState | undefined>
  /**
   * Open the app's window beside the chat.
   * @param sheet - the Install or the Launch window.
   * @param platform - the phone or store it is on.
   * @returns whether a window of Æven showed it.
   */
  readonly show: (sheet: 'install' | 'launch', platform: 'ios' | 'android') => Promise<boolean>
}

/** What the tool needs from the plugin that registers it. */
export interface PhoneAppToolDeps {
  /**
   * The phone app in a folder the model names.
   * @param agent - the calling agent.
   * @param app - the folder as the model wrote it.
   * @param signal - the call's cancellation.
   * @returns the app, or undefined when the folder holds no Expo project this Host can read.
   */
  readonly find: (agent: Agent, app: string, signal: AbortSignal) => Promise<PhoneAppTarget | undefined>
}

/** Each part of a store page as the model reads it. */
const PARTS: { readonly [P in ListingGap]: string } = {
  icon: 'an icon', name: 'a name of up to 30 characters', description: 'a description', screenshots: 'two screenshots',
}

/** What a started build asks of the model: the window follows it, so nothing waits for it. */
const FOLLOWS = 'It takes a few minutes and the window follows it. Finish your reply now; never wait for it or ask again by yourself.'

const ELSEWHERE = 'It cannot be built here: its folder or its packages are on the person\'s computer. Ask them to open this conversation in Æven Desktop.'

/** How an Android build stands, for a person's own phone or for Google Play. */
function androidText(answer: PhoneBuildAnswer, target: 'android' | 'play'): string {
  if (answer.refused !== undefined) {
    switch (answer.refused) {
      case 'no-android-tools': return 'Android apps are built here with Android Studio, which is not installed. Ask the person to install it.'
      case 'not-phone-app':
      case 'unavailable': return ELSEWHERE
      default: return assertNever(answer)
    }
  }
  const { build, cloud } = answer
  switch (build.state) {
    case 'none': return 'No Android build was made since Æven started, or its address has ended.'
    case 'building': return `The app is being built for ${target === 'play' ? 'Google Play' : 'Android'}. ${FOLLOWS}`
    case 'ready': return `The Android app is ready. Opened on the phone, ${build.url} downloads it${cloud ? '' : ', while the phone is on the same Wi-Fi as this computer'}; the window shows the address as a code to scan.`
    case 'made': return 'The file for Google Play is ready. The window downloads it and opens the Play Console, where the person uploads it.'
    // Only a build for iPhone is sent.
    case 'sent': return 'The build was sent.'
    case 'failed': return `The build failed${build.detail === '' ? '.' : `: ${build.detail}`} Fix the cause in the app's own files, then start it again.`
    default: return assertNever(build)
  }
}

/** Where an app stands with Apple. */
function appleText(state: PhoneStoreState | undefined, sheet: 'install' | 'launch'): string {
  if (state === undefined) return ELSEWHERE
  switch (state.step) {
    case 'no-mac': return 'iPhone apps are built on a Mac only. Ask the person to open this conversation in Æven Desktop on a Mac.'
    case 'no-tools': return 'iPhone apps are built here with Xcode and CocoaPods, and one of them is missing. Ask the person to install it.'
    case 'key': return `${state.problem === undefined ? 'Apple needs the person\'s App Store Connect key first' : 'Apple did not accept the App Store Connect key'}. They enter it in the window's first step, which starts the build. Never ask for it in the chat.`
    case 'start': return 'Nothing is on its way to Apple yet.'
    case 'record': return `The person adds the app in App Store Connect once, with the bundle ID ${state.identifier}, and then presses Continue in the window. Only they can do this.`
    case 'building': return `The app is being built for iPhone and goes to TestFlight. ${FOLLOWS}`
    case 'processing': return 'Apple has the build and prepares it for TestFlight, which takes up to half an hour. The window follows it.'
    case 'failed': return `It did not reach Apple${state.detail === '' ? '.' : `: ${state.detail}`} Fix the cause in the app's own files, then start it again.`
    case 'testing': return sheet === 'install'
      ? 'The app is in TestFlight: the person opens TestFlight on their iPhone and installs it from there.'
      : `The build is in App Store Connect${state.store === undefined ? '' : `, where Apple says ${state.store}`}. The person submits it for review there, which the window opens.`
    default: return assertNever(state)
  }
}

/**
 * The approval a call asks for before it sends the app to Apple, with the person's own key and in their account.
 * @param args - the call's arguments.
 * @returns the ask, or undefined for a call that sends nothing.
 */
export function appleApproval(args: unknown): Extract<PreToolDecision, { kind: 'ask' }> | undefined {
  const { app, action, platform } = (args ?? {}) as { app?: unknown; action?: unknown; platform?: unknown }
  if (platform !== 'ios' || action === 'status') return undefined
  return { kind: 'ask', reason: `Build the app "${typeof app === 'string' ? app : ''}" for iPhone and send it to your App Store Connect.` }
}

/**
 * Register the `phone_app` tool.
 * @param ctx - a context holding the tool registry.
 * @param deps - how an app is found.
 */
export function registerPhoneAppTool(ctx: Context, deps: PhoneAppToolDeps): void {
  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next()
    return decision.kind === 'allow' && exec.name === 'phone_app' ? appleApproval(exec.arguments) ?? decision : decision
  })
  ctx.tools.register(defineTool({
    name: 'phone_app',
    description: 'Install a phone app made in this conversation on the person\'s own phone, or bring it into the App Store or '
      + 'Google Play. install and launch start the build and open the app\'s Install or Launch window beside the chat, where '
      + 'the person follows it and finds the code to scan or the store\'s page; status only tells how both stand. Call '
      + 'install or launch only when the person asks for it, and ask which phone or store when they did not say. They '
      + 'enter their Apple key, add the app in App Store Connect and submit it for review themselves; the answer says '
      + 'when one of these is next.',
    parameters: {
      app: { type: 'string' as const, required: true, description: 'The app\'s folder: the folder holding its package.json.' },
      action: { type: 'string' as const, required: true, enum: ['install', 'launch', 'status'] },
      platform: {
        type: 'string' as const, required: true, enum: ['ios', 'android'],
        description: 'ios for iPhone, TestFlight and the App Store; android for Android phones and Google Play.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
    },
    async execute({ app, action, platform }, { agent, signal }) {
      if (agent === undefined) throw new Error('phone_app needs a conversation to act for')
      const target = await deps.find(agent, app, signal)
      if (target === undefined) throw new Error(`"${app}" holds no phone app made with Expo here: name the folder with its package.json.`)
      const gaps = target.missing.map(part => PARTS[part]).join(', ')
      if (action === 'status') {
        const now = platform === 'ios'
          ? [appleText(await target.apple(false), 'launch')]
          : [`Own phone: ${androidText(await target.android('android', false), 'android')}`, `Google Play: ${androidText(await target.android('play', false), 'play')}`]
        return [...now, gaps === '' ? 'Its store page is complete.' : `Its store page still needs ${gaps}.`].join('\n')
      }
      // Without one the phone shows its system's own drawing under the app's name, which reads as a broken app.
      if (target.missing.includes('icon')) {
        throw new Error('the app has no icon yet, so nothing was built. Make one as “The icon” in the web-apps skill\'s phone guide says, then call this again.')
      }
      const told = platform === 'ios'
        ? appleText(await target.apple(true), action)
        : androidText(await target.android(action === 'install' ? 'android' : 'play', true), action === 'install' ? 'android' : 'play')
      signal.throwIfAborted()
      const shown = await target.show(action, platform)
      return [
        told,
        shown
          ? `The ${action === 'install' ? 'Install' : 'Launch'} window is open beside the chat.`
          : `No window shows this chat, so nothing was opened. The person finds the same in the app's preview, under ${action === 'install' ? 'Install' : 'Launch'}.`,
        ...action === 'launch' && gaps !== '' ? [`Its store page still needs ${gaps}: prepare them as the web-apps skill's phone guide says.`] : [],
      ].join('\n')
    },
  }))
}
