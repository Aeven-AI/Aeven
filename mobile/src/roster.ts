/**
 * The client plugins the native app runs, in the order the web app's Host serves them.
 *
 * The list is the one Æven Cloud composes (`packages/bundle/hosted-app/cordis.patch.yml`): what it switches off (devices,
 * plugin settings, permission presets) is off here, and its hand-off to the desktop app is on.
 * Left out: the module loader and hot reload (Metro does both), the plugin runner, and the desktop's updater and
 * folder picker: a new workspace is named here, as on every surface Æven Cloud serves.
 */

import * as p0 from '@aeven/api-gateway/client'
import * as p1 from '@aeven/api-job-controller/client'
import * as p2 from '@aeven/client-ui-theme/client'
import * as p3 from '@aeven/client-locale/client'
import * as p4 from '@aeven/client-ui-layout/client'
import * as p5 from '@aeven/client-ui-renderer/client'
import * as p6 from '@aeven/client-ui-session/client'
import * as p7 from '@aeven/client-ui-sidebar/client'
import * as p8 from '@aeven/client-ui-sidebar-right/client'
import * as p9 from '@aeven/client-ui-sidebar-select/client'
import * as p10 from '@aeven/client-ui-sidebar-browser/client'
import * as p11 from '@aeven/client-ui-sidebar-files/client'
import * as p12 from '@aeven/client-ui-sidebar-terminal/client'
import * as p13 from '@aeven/client-ui-sidebar-meeting/client'
import * as p14 from '@aeven/client-ui-desktop-handoff/client'
import * as p15 from '@aeven/client-ui-settings/client'
import * as p16 from '@aeven/client-ui-settings-general/client'
import * as p17 from '@aeven/client-ui-settings-models/client'
import * as p18 from '@aeven/client-ui-settings-integrations/client'
import * as p19 from '@aeven/client-ui-settings-memory/client'
import * as p20 from '@aeven/client-ui-settings-sync/client'
import * as p21 from '@aeven/client-ui-settings-personalization/client'
import * as p22 from '@aeven/client-ui-conversation/client'
import * as p23 from '@aeven/client-ui-approval/client'
import * as p24 from '@aeven/client-ui-location/client'
import * as p25 from '@aeven/client-ui-push/client'
import * as p26 from '@aeven/client-ui-chat/client'
import * as p27 from '@aeven/client-ui-imagine/client'
import * as p28 from '@aeven/client-ui-brand-official/client'
import * as p29 from '@aeven/client-ui-attachment/client'
import * as p30 from '@aeven/client-ui-tool/client'
import * as p31 from '@aeven/client-ui-workflow-run/client'
import * as p32 from '@aeven/client-ui-deliverables/client'
import * as p33 from '@aeven/client-ui-workspace/client'
import * as p34 from '@aeven/client-ui-input-trigger/client'
import * as p35 from '@aeven/client-ui-commands/client'
import * as p36 from '@aeven/client-ui-skill/client'
import * as p37 from '@aeven/client-ui-subagent/client'
import * as p38 from '@aeven/client-ui-reference/client'
import * as p39 from '@aeven/client-ui-account-aeven/client'
import * as p40 from '@aeven/client-ui-jobs/client'
import * as p41 from '@aeven/client-ui-voice-input/client'
import * as p42 from '@aeven/client-ui-tts/client'
import * as p43 from '@aeven/client-ui-goal/client'
import * as p44 from '@aeven/client-ui-message-feedback/client'
import * as p45 from '@aeven/client-ui-message-share/client'
import * as p46 from '@aeven/client-ui-artifacts/client'
import * as p47 from '@aeven/client-ui-model-selection/client'
import * as p50 from '@aeven/client-ui-plan/client'
import * as p51 from '@aeven/client-ui-user-questions/client'
import * as p52 from '@aeven/client-ui-trajectory/client'
import * as p53 from '@aeven/client-ui-automations/client'
import * as p54 from '@aeven/api-remotes/client'
import * as p55 from '@aeven/typert-registry/client'
import * as p56 from '@aeven/api-session-controller/client'
import * as p57 from '@aeven/api-workspace-controller/client'
import * as p58 from '@aeven/client-connection/client'
import * as p59 from '@aeven/api-terminal-controller/client'
import * as p60 from '@aeven/subscription-auth/client'
import * as p61 from '@aeven/client-ui-workspace-name/client'
import * as p62 from '@aeven/client-ui-safety/client'
import * as phoneWorkspace from './native/phone-workspace'

/** Plugin modules by package name. */
export const ROSTER: readonly (readonly [name: string, plugin: unknown])[] = [
  ['@aeven/api-gateway', p0],
  ['@aeven/api-job-controller', p1],
  ['@aeven/client-ui-theme', p2],
  ['@aeven/client-locale', p3],
  ['@aeven/client-ui-layout', p4],
  ['@aeven/client-ui-renderer', p5],
  ['@aeven/client-ui-session', p6],
  ['@aeven/client-ui-sidebar', p7],
  ['@aeven/client-ui-sidebar-right', p8],
  ['@aeven/client-ui-sidebar-select', p9],
  ['@aeven/client-ui-sidebar-browser', p10],
  ['@aeven/client-ui-sidebar-files', p11],
  ['@aeven/client-ui-sidebar-terminal', p12],
  ['@aeven/client-ui-sidebar-meeting', p13],
  ['@aeven/client-ui-desktop-handoff', p14],
  ['@aeven/client-ui-settings', p15],
  ['@aeven/client-ui-settings-general', p16],
  ['@aeven/client-ui-settings-models', p17],
  ['@aeven/client-ui-settings-integrations', p18],
  ['@aeven/client-ui-settings-memory', p19],
  ['@aeven/client-ui-settings-sync', p20],
  ['@aeven/client-ui-settings-personalization', p21],
  ['@aeven/client-ui-conversation', p22],
  ['@aeven/client-ui-approval', p23],
  ['@aeven/client-ui-location', p24],
  ['@aeven/client-ui-push', p25],
  ['@aeven/client-ui-chat', p26],
  ['@aeven/client-ui-imagine', p27],
  ['@aeven/client-ui-brand-official', p28],
  ['@aeven/client-ui-attachment', p29],
  ['@aeven/client-ui-tool', p30],
  ['@aeven/client-ui-workflow-run', p31],
  ['@aeven/client-ui-deliverables', p32],
  ['@aeven/client-ui-workspace', p33],
  ['@aeven/client-ui-input-trigger', p34],
  ['@aeven/client-ui-commands', p35],
  ['@aeven/client-ui-skill', p36],
  ['@aeven/client-ui-subagent', p37],
  ['@aeven/client-ui-reference', p38],
  ['@aeven/client-ui-account-aeven', p39],
  ['@aeven/client-ui-jobs', p40],
  ['@aeven/client-ui-voice-input', p41],
  ['@aeven/client-ui-tts', p42],
  ['@aeven/client-ui-goal', p43],
  ['@aeven/client-ui-message-feedback', p44],
  ['@aeven/client-ui-message-share', p45],
  ['@aeven/client-ui-artifacts', p46],
  ['@aeven/client-ui-model-selection', p47],
  ['@aeven/client-ui-plan', p50],
  ['@aeven/client-ui-user-questions', p51],
  ['@aeven/client-ui-trajectory', p52],
  ['@aeven/client-ui-automations', p53],
  ['@aeven/api-remotes', p54],
  ['@aeven/typert-registry', p55],
  ['@aeven/api-session-controller', p56],
  ['@aeven/api-workspace-controller', p57],
  ['@aeven/client-connection', p58],
  ['@aeven/api-terminal-controller', p59],
  ['@aeven/subscription-auth', p60],
  ['@aeven/client-ui-workspace-name', p61],
  // Report and block, which only the iPhone and iPad app offers; on Android the plugin does nothing.
  ['@aeven/client-ui-safety', p62],
  // The app's own: the open chat's workspace is kept as a folder on the phone.
  ['phone-workspace', phoneWorkspace],
]
