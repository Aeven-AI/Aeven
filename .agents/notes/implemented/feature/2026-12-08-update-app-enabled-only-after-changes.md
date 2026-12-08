# Agent Note: Update App Enabled Only After Changes

Status: implemented

English | [中文](2026-12-08-update-app-enabled-only-after-changes.zh.md)

## Problem

The publish dialog of a published site always enabled Update app, whether or not the site's folder had changed since the publish. The site record held only the published page, time and address, so neither the Host nor the client could tell an unchanged folder from a changed one.

## Decision

A publish records `PublishedSite.digest`: the SHA-256 of each published file's place and hash, in place order. A project this Host builds when it publishes records the digest of its project folder, since only that build writes what is sent; a served build and any other folder record the files sent. The digest travels with the site record, so the account's other devices compare against it too.

`POST /api/app-preview/stage`, which the dialog already posts when it opens, answers `changed`: whether the folder's current files give another digest. For a site the account directory serves, it reuses the listing the transfer ahead of the publish already reads, so the folder is read once. The answer is `null` for a site published before digests were recorded, or for a folder past the publish caps.

While the answer is pending or `false`, the dialog's primary button is Visit app, which opens the published address; `true` or `null` makes it Update app, and a publish turns it back into Visit app. The dialog does not check again while it stays open.

## Consequences

Opening the publish dialog of a published site reads the folder's files once more for a site the directory does not stage, such as a project or a Host's own copy. Sites published before this change keep Update app enabled until their next publish. Edits made while the dialog stays open do not bring Update app back until it is opened again.

## Alternatives considered

**Ask the Aeven API for the live manifest**: the API keeps the served file list, but asking it adds a network round trip on every dialog open and does not cover Hosts that keep their own published copies.

**Disable Update app until a change is found**: a grey button offers nothing; the owner of an unchanged site more likely wants to open it.
