# Agent Note: Explicit app previews

Status: implemented

English | [中文](2026-12-14-explicit-app-previews.zh.md)

## Problem

A downloaded index can outrank the page the user asked the agent to build. A command can also build a finished page with any HTML filename.

## Decision

Successful writes and edits record an optional preview choice per HTML file. Bash records the choice on verified outputs. Chat and Created use the last explicit choice for each path in a turn. A final destination marked for preview takes precedence over inferred pages and folder moves.

## Alternatives considered

Ranking filenames or command origins alone cannot distinguish a copied reference from a generated site.

## Consequences

Unmarked turns retain automatic selection. Agents mark each finished app and classify intermediate copies as references. Multiple marked pages produce separate cards.
