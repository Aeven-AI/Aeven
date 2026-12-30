# Agent Note: recall reads the time a message names

Status: implemented

English | [中文](2026-12-30-recall-reads-the-time-a-message-names.zh.md)

## Problem

On 30 December 2026 a person opened a conversation with "Tell me about yesterday". Turn-start recall searches the words of a message, and no word of that one matches what the day held. The block opened with ten memories of earlier greetings, because "hello" and "Good evening" turns are the closest things to a short chatty message. The evening itself had been talked through after midnight in one conversation of some twenty turns; the recent-memory candidates take three memories from one conversation, so the block held three of them and not the one that said where the evening was spent. The model read the rest with four rounds of `memory_search`, `memory_list` and `memory_get`, and the turn took 19 seconds.

Later turns of the same conversation, about the person's father, received a story written for a test, a procedure about messaging connectors and a world model about goal objects. [Recall without a relevance judgment](../architecture/2026-11-18-recall-without-a-relevance-judgment.md) delivers every candidate, a memory an earlier block delivered is left out of later ones, and so what remains for a later block is mostly the task experience and general knowledge every retrieval returns: one block held 17 such lines and no line about the person.

## Decision

[`memory-context`](../../../../packages/memory/memory-context/README.md) reads a past time from the person's message: yesterday, last night, the day before yesterday, a number of days ago and last week, in English, Dutch and Spanish. It sends the window as `period` on the recall request, in the person's zone. A named day runs on until `dayEndHour` (6) of the next morning, because what a person calls yesterday evening is often recorded after midnight. [`memory-memos`](../../../../packages/memory/memory-memos/README.md) lists the person's own memories recorded in the window, the newest `periodItems` (40) of them, and puts them first among the hits, oldest first, with no limit per conversation. When the block leads with such a memory, its first lines name the time and say so. This happens on every turn, not only a session's first.

A block of unjudged candidates gives task experience at most 6 lines and general knowledge 1 (`unjudgedDomainMaxItems`); memories about the person and the project keep the block's own limit.

Automatic recall leaves out a captured turn that tells it nothing: one whose message only greeted while no tool ran, and one MemOS summarised as an empty turn. The trace stays stored, `memory_list` lists it and `memory_search` finds it.

## Alternatives considered

**Date arguments on `memory_search`** would leave the first reply waiting on a tool round, and a model that does not think to pass them gets what it got before.

**Not capturing a greeting** would lose the record that a conversation marked a birthday: `memory-context` reads the day's memories to know that an earlier conversation already congratulated.

**Asking a model which time the message names** would read every language and wording, at the cost of the call the [judgment's removal](../architecture/2026-11-18-recall-without-a-relevance-judgment.md) saved.

**Capping experience and knowledge by a similarity floor** needs scores that listed memories do not have and that differ between retrieval channels.

## Consequences

A message that states something about yesterday, such as "yesterday I went to the gym", also receives that day's memories; they are the person's own and at most `periodItems`. Wordings in other languages, weekday names and calendar dates are not read. A task turn receives at most 6 experience lines where it received every candidate; the count is a judgment from one recorded conversation and is a configuration field. The greeting list covers English, Dutch, Spanish and Chinese.
