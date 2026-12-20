# Agent Note: What was delivered is read before the history

Status: implemented

English | [中文](2026-12-20-what-was-delivered-is-read-before-the-history.zh.md)

## Problem

Before a device takes a turn, [`session-sync`](../../../../packages/session/session-sync/README.md) reads the conversation's history and decides whether the claim it published under still continues. An event it published that the history lacks is lost once the relay holds everything the device sent, and a new claim then starts at the accepted head. The claim read whether the outbox was empty before the history, and how far it had published after it. A rename or model change published in between, in two batches since a claim's first event travels alone, therefore counted as lost while its second batch was on its way. The new claim started inside that change. Once the batch arrived, the history rejected everything the new claim published: the device stopped its own turn, and the message was asked again later or, when the stored log did not differ from the history, not at all.

A second fault lost a change during recovery. When another device continues a conversation, this device stops its agent, which can store a last event. The append that follows is then refused once and tried again, and the second attempt no longer knew which claim the device had, so the rewrite did not ask its change again.

## Decision

What the relay held of a claim, the claim and one past its last event, is read together with the empty outbox and before the history. Only an event up to there that the history lacks is lost. Events of the same claim that the history holds beyond the recorded position belong to a publication under way, and the claim continues after them. The second attempt of a refused append receives the claim the first one gave up.

## Alternatives considered

**Waiting for the publication under way before claiming** was rejected: a publication can start at any time after the wait, and a message would wait for uploads of attachments.

## Consequences

A claim that an event is missing from is replaced one turn later when its batches were still on their way at the read.
