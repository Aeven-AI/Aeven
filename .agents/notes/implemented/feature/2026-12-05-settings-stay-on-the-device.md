# Agent Note: Settings stay on the device; only declared account namespaces sync

Status: implemented

English | [中文](2026-12-05-settings-stay-on-the-device.zh.md)

## Problem

On 2026-12-05 the owner found that the default model, language, transcript view, model selector location, busy-Enter behavior, and media model choices followed the account to every device, and asked that settings stay independent per client. The default model made it a defect: every model pick saves the account default, so a Claude pick on a desktop became the default on Aeven Cloud, which serves no Claude route. New Aeven Web conversations then started on a model the Host could not run, and the [automatic switch to the default](2026-12-05-unavailable-model-switches-to-default.md) had no served default to switch to. A pick forwarded to the device running a conversation also saved that device's default, so input typed on a phone changed a desktop's default.

`reach: 'account'` carried two meanings: account sync mirrors the namespace, and a Host with `accountSections` keeps each account's own section. A `perAccount` device namespace such as the theme reported `account` reach on such a Host, so the hosted Host published it to the `settings/account` document.

## Decision

`SettingsDescriptor.synced` is true only for a namespace its owner registered with `reach: 'account'`, and `@aeven/settings-sync` mirrors `synced` namespaces instead of every `account`-reach one. `agent-default-model`, `locale`, `ui-chat`, `ui-model-selection`, `ui-conversation`, `media`, and `media-video` register with `reach: 'device', perAccount: true`, as `ui-theme` already did, so each device holds its own value and a Host serving many people still keeps one per account. `file-sync` keeps `reach: 'account'`, because two devices with different ignore patterns disagree about one folder's contents.

`@aeven/api-session-controller` saves a model pick as the default of the device where the person picked it: the applying device skips the save for a forwarded `select-model`, and the forwarding device saves the pick when it serves the route. `AgentDefaultModelConfig.servedSelection` answers the composition entry when the stored default's route has no adapter, and the model catalog, new Agents, forks, and a Session without a logged request header read through it.

## Alternatives considered

- **Flip the namespaces to plain `device` reach.** Rejected: on the hosted Host every account would share one section.
- **Rewrite a stored default whose route is unserved.** Rejected: a provider signed out of for a moment would lose the person's choice; resolving at read keeps it.
- **Validate the default inside `currentSelection()`.** Rejected: the service has no account context for per-account routes, so callers that hold it pass the `served` predicate.

## Consequences

A value already mirrored stays where it is on each device and stops following later changes; sections left in the `settings/account` document are ignored. A conversation's own model selection still travels with its session log, so a conversation picked onto a desktop-only route still switches on a Host that cannot run it while that desktop is away. Per-prompt Steer or Queue travels with each forwarded prompt, so the sending device's busy-Enter setting decides it. Connectors do not sync; that remains a separate decision.

## Verification

`pnpm run typecheck`; `settings.spec.ts`, `settings-sync.spec.ts`, and `session-models.host.spec.ts`.
