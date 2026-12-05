# Agent Note: A conversation on a model this device cannot run switches to the default

Status: implemented

English | [中文](2026-12-05-unavailable-model-switches-to-default.zh.md)

## Problem

On 2026-12-05 the owner opened on Aeven Web a conversation whose desktop had selected a Claude model, which no adapter of the hosted Host serves. The composer went inert and its placeholder read `This model is unavailable — select one to continue`. The owner called this bad UX and asked for a dialog and an automatic switch to Aeven Flash.

## Decision

`@aeven/client-ui-model-selection` switches such a session to the Host's default selection, which is `Aeven-1.0-Flash` in every shipped profile, when an adapter here serves it. The switch runs once per unavailable selection and page, through the same `session.selectModel` call a person's pick uses, and a `shell.overlay` dialog built on the `Modal` primitive names the model the session had and the one it now uses. The composer block remains for a Host whose default is not served either and for a failed switch.

## Alternatives considered

- **Name `Aeven-1.0-Flash` in the plugin.** The Host's default is already the configured choice, so a fixed id would duplicate it and break a deployment with another default.
- **Switch only for the next request on this device.** A selection is durable in the session log; a device-local override would make the log and the model request disagree, which the model-visible ⟺ logged rule forbids.

## Consequences

The switch is recorded in the session, so the conversation uses the default on its desktop too until someone selects another model. A route an account's present desktop serves counts as available, so a Claude conversation is not switched while that desktop is online.

## Verification

`tsc` for the package; checked live on Aeven Web.
