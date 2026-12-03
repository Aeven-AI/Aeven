# Agent Note: A cloud Host's own runs reach every device of the account

Status: implemented

English | [中文](2026-12-03-cloud-runs-reach-every-device.zh.md)

## Problem

A bot that runs in Aeven Cloud listed no runs on the desktop: its card read "No runs yet" and the Runs view stayed empty, while the run conversations appeared in the sidebar's Runs folder through account sync. The account's `automations` document carried a run only when a device had requested it as a manual cloud run, so the cloud Host's scheduled, event, webhook, and cloud-side manual runs stayed in its own run table.

## Decision

A cloud Host enters every run it admits as a `run-requests` entry addressed to itself, marked `shared: true`, with its latest snapshot in `run-results`, on every `storeRun`. Opening the document backfills the Host's retained runs that the document does not name, removed ones excluded. Other devices already read requests and results as runs, so they list, stop, and remove these runs through the existing request paths. The Host never admits from a `shared` entry; one whose run record is gone is cleared instead.

## Alternatives considered

- **A separate history map read only by devices.** Rejected: stop and removal from another device already travel through `run-requests`; a second map would need its own stop and removal paths.
- **Read the cloud's run list over the gateway from each device.** Rejected: devices would show cloud runs only while online and could not merge them with their own history.

## Consequences

Shared history stays bounded by the cloud Host's `historyLimit`, since pruning and removal already clear a run's shared entry. Runs a device Host admits on its own stay on that device.

## Verification

After the cloud Host runs this build, open `/bots` on the desktop: a cloud bot's card shows its last result and the Runs view lists its cloud runs.
