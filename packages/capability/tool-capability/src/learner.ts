/**
 * Automatic learning. Completed work that looks like a reusable procedure is distilled by a background model call as
 * soon as its turn ends, into a new procedure or merged into one already learned, so the next request can use it
 * right away. The user's next message refines it: a correction or a complaint that the work was slow re-learns the
 * same work with that feedback. Nobody is asked. With `store: 'memory'` the procedure is a long-term memory that
 * memory recall brings back when a request needs it; with `store: 'capabilities'` it is a candidate capability that
 * the registry's evidence rules validate when it is next used.
 */
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, createUserMessage } from '@aeven/llm'
import type { CapabilityOrigin, CapabilityRecord } from '@aeven/capability'
import { MEMORY_MAINTENANCE_LEASE, type LearnedProcedure, type MemoryDomain, type MemoryItemId, type MemoryScope, type ProcedureStatus } from '@aeven/memory'
import { LeaseHolder } from '@aeven/sync'
import type { SessionId } from '@aeven/session/types'
import { embeddedJsonObject } from '@aeven/util-values'
import type { CompletedWork, WorkInstruction, WorkStep } from './executions.ts'
import { archiveReplacedProcedures, isClipped, LEARNED_DOMAINS, recallLearnedNames, storeLearnedProcedure } from './memory-learning.ts'

/** Learner configuration. */
export interface LearnerConfig {
  /** Tool calls a turn needs, excluding capability and skill bookkeeping, before its work is considered. */
  readonly minSteps: number
  /** Budget of one distillation model call, in milliseconds. */
  readonly timeoutMs: number
  /** Further attempts after a learning run fails, for example on a model call that was refused or timed out. */
  readonly retries: number
  /** Wait before the first further attempt, in milliseconds; each later attempt waits twice as long. */
  readonly retryDelayMs: number
  /** Output token limit of one distillation. */
  readonly maxOutputTokens: number
  /** Input token budget of one distillation; a transcript beyond it is condensed, then cut down to its newest evidence. */
  readonly maxInputTokens: number
  /** Explicit distillation route; absent uses the session's own route. Set together with `model`. */
  readonly provider?: string
  readonly model?: string
  /** Where a learned procedure is kept: long-term memory, or the capability registry. */
  readonly store: 'memory' | 'capabilities'
  /**
   * Memory store only: distinct learned procedures a session sees above which the procedures of one kind of task
   * are merged in the background, once per owner and workspace per process; zero never merges.
   */
  readonly consolidateAbove: number
  /** Lifetime of this device's claim on an account's memory maintenance under account sync, in milliseconds. */
  readonly maintenanceTtlMs: number
  /** Interval between renewals of that claim, in milliseconds. */
  readonly maintenanceRenewMs: number
  /**
   * Memory store only: days a `candidate` procedure waits for confirming work before it is archived; archived
   * procedures are kept for restoring and are neither recalled nor merged into.
   */
  readonly candidateTtlDays: number
  /**
   * Memory store only: longest procedure text stored, in characters. Work that would grow a procedure past it is
   * learned as a procedure of its own variant instead, and a merge that would pass it is not made.
   */
  readonly procedureMaxChars: number
  /** Memory store only: archived revisions kept of each procedure a newer one replaced. */
  readonly keptRevisions: number
}

/** Model route of one session's requests. */
export interface LearnerRoute {
  readonly provider: string
  readonly model: string
}

/** The user's reaction to learned work, in their words. */
export interface LearnerFeedback {
  /**
   * `correction` and `slowness` are recognized reactions to the work; `reply` is any other next message, which the
   * distillation reads for acceptance or rejection.
   */
  readonly kind: 'correction' | 'slowness' | 'reply'
  readonly text: string
}

interface Held {
  readonly owner: string
  readonly route: LearnerRoute
  readonly work: CompletedWork
  /** The session's workspace, which a project procedure is filed under. */
  readonly cwd?: string
}

/** The latest work of a session that was learned from, kept so the user's next message can refine it. */
interface Recent extends Held {
  /** Procedure the work was learned into; absent while learning runs or when the work taught nothing. */
  learned?: { readonly name: string; readonly id?: MemoryItemId }
}

type Decision =
  | { readonly decision: 'skip' }
  | {
    readonly decision: 'create' | 'update'
    readonly name: string
    readonly description: string
    readonly content: string
    /** Memory store only: where the procedure applies. */
    readonly domain?: MemoryDomain
    /** Memory store only: the procedure condensed for recall. */
    readonly summary?: string
    /** Memory store only: other listed procedures this one now covers, which are archived as its revisions. */
    readonly replaces?: readonly string[]
  }

/** Tool calls that record bookkeeping rather than doing the work. */
const BOOKKEEPING = /^(?:skill|capability_manage|todo_write|memory_[a-z_]+|ask_user(?:_question)?|tool_search|job_output)$/

const MAX_EXISTING = 40
const MAX_RELATED = 2

/** Learned procedures, one line each, the memory-store distillation chooses among. */
const MAX_EXISTING_PROCEDURES = 120

/** Learned procedures whose full text the memory-store distillation reads. */
const MAX_RELATED_PROCEDURES = 3

/** Characters of one listed procedure's description. */
const EXISTING_LINE_CHARS = 160

/** Characters of one related procedure's full text in a memory-store distillation. */
const RELATED_PROCEDURE_CHARS = 6_000

/**
 * Characters of one procedure's full text when a distillation is repeated because its decision rewrites or replaces
 * a procedure it had not read whole.
 */
const REWRITTEN_PROCEDURE_CHARS = 24_000

/** Procedures one grouping call sorts; it bounds the call's reply, which names every grouped procedure. */
const GROUP_BATCH = 150

/**
 * Characters per token in the fixed text-density estimate of the input budget. The provider's own
 * tokenizer is not run, so the budget bounds this estimate rather than billed tokens.
 */
const CHARS_PER_TOKEN = 4

/** Marks where a transcript longer than the input budget was cut. */
const CUT_MARKER = '…[transcript cut to the learning input budget]'

/** Per-call character limits tried in turn, longest first, before older calls are dropped. */
const STEP_CLIPS = [1_500, 600, 240, 80] as const satisfies readonly number[]

/** The shortest per-call limit, kept while older calls are dropped. */
const SHORTEST_CLIP = 80

/**
 * Smallest input budget a learning call accepts. It stays above the longest fixed system prompt of about 1,400
 * estimated tokens, so a transcript bounded to any accepted budget still leaves that prompt room.
 */
export const MIN_INPUT_TOKENS = 2_000

/** Instructions both prompts share: what to learn, how fast work is taught, and how the user's feedback applies. */
const LEARNING_RULES = `Learn from successful multi-step operational work: how an application or tool does something (for example how to do a task in Ableton, Figma, or a CLI), setup, build, release, deployment, code changes in a repository, data or file processing, reporting, diagnosis, and similar work that took several tool calls. Learn it even when the work went smoothly, because next time the exploration is skipped; work that needed retries, dead ends, or a correction is the most valuable. Skip one-off questions, explanations, conversation, facts about the user, and work that failed.

The purpose is speed: the next request of this kind must finish in far fewer steps. <timing> gives how long the work took and how much of it was the assistant thinking between calls; each tool call shows the seconds spent before it ("think") and running it ("run"). Every call costs thinking time, so the fewest calls win. Find the time sinks: searches and reads that did not change what was done, checks heavier than the user asked for, work the user did not ask for, and retries. Write the shortest path that would have produced the same result, with the exact files, commands, and settings found, so none of them has to be searched for again. Keep the user's stated preferences for this kind of work (for example which checks they want and which they do not) as rules of the procedure.

<user_feedback> is what the user said next, after the work. A correction means the procedure must change to avoid what they corrected. A complaint about time means the fast path must cut what took the time. With kind "reply", read it as their reaction: when it rejects, disputes, or contradicts the answer, the work did not succeed — skip it.

Never learn from a conversation about the user's own life: relationships, family, feelings, health, money, or how to talk with them, even when it used tools such as reading messages, mail, or files. How to be with this person is not a procedure. Also skip: failures caused by the environment (a missing binary, credentials, an uninstalled package), which the user can fix and which would harden into false rules; negative claims about tools ("X does not work"); transient errors that resolved; one-off tasks that are not a class of work; and work that ended without a method that actually worked.

Lines in <tool_calls> starting "USER (during the work):" are what the user said while the work ran, placed after the calls that preceded them. Each is a requirement of the procedure from its first step: a call that went against one, such as a test run after "no tests", or browser measuring and screenshots after "just make the change", goes under "Avoid", never in the fast path. Repeated complaints or impatience mean the fast path must be far shorter. Tests, browser inspection, screenshots, and measurements belong in the fast path only when the user asked for them.

A choice the user made for this one request (which file, video, image, recipient, account, or wording to use this time) is a value of this instance: write it as a placeholder, never as a requirement, unless the user said it applies every time.

Name a procedure after the kind of task, not this instance (for example "aeven-client-ui-change", not "rename-clear-history-button"). When an existing procedure covers the same kind of task, even with a different instance, update it: return its exact name and the complete merged procedure, keeping what still holds, fixing what the work showed to be wrong, and adding only what this work taught about the kind of task: facts it verified stay literal, values only this request used become placeholders, and this instance is not added as an example. An update extends the procedure: every step, variant, fact, preference, and recovery already in it stays unless this work showed it to be wrong, including the parts this work never reached. Work that did one part of the task (for example drafting a post without publishing it) adds to that part and leaves the others as they are. When the kind of task has variants (a different target, surface, or tool, such as a personal page and a company page, or with and without an image), give each variant its own steps under "Steps" and say in "Fast path" which to take. Create a new one only for a different kind of task.`

/** How a memory-store procedure chooses its domain. */
const DOMAIN_RULE = 'Choose "domain": "world" when it is how an application, tool, service, or environment works and applies in any project; "project" when it only applies to the current workspace\'s code or files; "experience" for other reusable know-how.'

/** Sections every written procedure has. */
const PROCEDURE_SECTIONS = 'in Markdown with these sections: "Fast path" (the minimal numbered sequence of calls for this kind of task, and a short "Avoid" list of the time sinks), "When to use", "Facts" (what the work established about this workspace, application, or account that the steps rely on, such as which file holds a setting, which command works, or how two names map, stated literally and each only when a tool result in the work showed it; omit the section when there are none), "Requirements" (including the user\'s preferences), "Steps" (numbered, with the exact commands, paths, settings, menu items, and tool parameters that worked; replace values that vary between uses with named placeholders), "Verification" (observable success criteria, no heavier than the user asked for), and "Recovery" (known failures and their fixes, from the work). Do not include the dead ends except under "Avoid" or "Recovery".'

const SYSTEM = `You maintain the reusable procedures (capabilities) an assistant learned for one user. You receive one completed piece of work: the user's request, the tool calls that did it with their results and timing, and the final answer. Decide whether it contains a procedure worth reusing, and write it.

${LEARNING_RULES}

Write the procedure so another session can follow it without this conversation, ${PROCEDURE_SECTIONS}

Reply with one JSON object and nothing else:
{"decision":"skip"}
or
{"decision":"create" or "update","name":"kebab-case-name","description":"One line: what it does and when to use it.","content":"The Markdown procedure."}`

/**
 * How long a stored procedure may grow, and what is written instead when it would grow past that.
 * @param maxChars - longest procedure text stored.
 * @returns the rule, one paragraph.
 */
function sizeRule(maxChars: number): string {
  return `"content" is at most ${maxChars} characters. When updating a procedure would take it past that, do not grow it: create a separate procedure for the variant this work did (for example "linkedin-post-video" beside "linkedin-post"), with that variant's own complete steps, and leave the existing procedure as it is.`
}

/** What a summary says about variants, so a reader knows when the full procedure holds more. */
const SUMMARY_VARIANTS = 'When the procedure has variants, end the summary with "Variants:" and their names, so the reader knows the full procedure holds each one\'s steps.'

/**
 * Distillation prompt when learned procedures are kept in long-term memory.
 * @param maxChars - longest procedure text stored.
 * @returns the system prompt.
 */
const memorySystem = (maxChars: number): string => `You maintain the know-how an assistant learned for one user, kept in its long-term memory and recalled when a later request needs it. You receive one completed piece of work: the user's request, the tool calls that did it with their results and timing, and the final answer. Decide whether it taught a procedure worth remembering, and write it.

${LEARNING_RULES}

Write "content" so another session can follow it without this conversation, ${PROCEDURE_SECTIONS}

Write "summary" as the procedure condensed to at most 800 characters that can be followed on its own, because recall shows only the summary: start with the fast path (the minimal steps with their exact commands, files, or settings), then the time sinks to avoid and the user's preferences, then the check. ${SUMMARY_VARIANTS}

${sizeRule(maxChars)}

${DOMAIN_RULE}

When the procedure you write now covers other procedures in <existing_procedures> that are the same kind of task, list their exact names in "replaces"; they are forgotten in favour of this one. List one only when its full text is given in a <procedure> element and what you write keeps its steps, facts, and recoveries.

Reply with one JSON object and nothing else:
{"decision":"skip"}
or
{"decision":"create" or "update","name":"kebab-case-name","description":"One line: what it does and when to use it.","domain":"world" or "project" or "experience","summary":"The condensed procedure.","content":"The Markdown procedure.","replaces":["other-procedure-name"]}`

/** How grouping finds the learned procedures that are one kind of task. */
const GROUP_SYSTEM = `You maintain the procedures an assistant learned for one user. Each line of <procedures> is one procedure: its name and what it does. Many were learned separately from single instances of the same kind of task. Group the procedures that cover the same kind of task so each group can be merged into one procedure; for example "app-button-color-tweak", "settings-focus-style", and "ui-typography-change" in one repository are one kind of task, changing the styling of that application's UI. Keep different kinds of task apart, even within one application or repository. Name each group after its kind of task, in kebab case.

Reply with one JSON object and nothing else, listing only groups of two or more procedures, each procedure in at most one group, with the exact names from <procedures>:
{"groups":[{"name":"kebab-case-name","members":["procedure-name","procedure-name"]}]}`

/**
 * How one group of learned procedures is merged.
 * @param maxChars - longest procedure text stored.
 * @returns the system prompt.
 */
const mergeSystem = (maxChars: number): string => `You maintain the know-how an assistant learned for one user, kept in its long-term memory and recalled when a later request needs it. You receive several procedures learned separately for the same kind of task, newest first, and the name of the kind of task. Merge them into one procedure under that name that another session can follow without the original conversations: keep the steps, commands, settings, user preferences, and recoveries that hold for this kind of task as a whole, keep every fact a procedure verified unless a newer one contradicts it, turn values that differ between the procedures (file names, identifiers, versions, wording) into named placeholders, drop what only one instance needed, and drop repetition. A variant of the task that one procedure covers (a different target, surface, or tool, such as a personal page and a company page, or with and without an image) is not an instance: keep its steps under "Steps" as that variant and say in "Fast path" which to take. A step that only some of the procedures took is a decision: state when to take it. Settle contradictions in favour of the newest procedure. Do not list the instances. The merged procedure is as short as keeping every variant allows. The purpose is speed: the "Fast path" must be the fewest calls that do this kind of task.

Write "content" ${PROCEDURE_SECTIONS}

Write "summary" as the procedure condensed to at most 800 characters that can be followed on its own, because recall shows only the summary: start with the fast path (the minimal steps with their exact commands, files, or settings), then the time sinks to avoid and the user's preferences, then the check. ${SUMMARY_VARIANTS}

The merged "content" is at most ${maxChars} characters. When keeping every variant would not fit, do not merge: reply {"decision":"skip"}.

${DOMAIN_RULE}

Reply with one JSON object and nothing else:
{"decision":"skip"}
or
{"decision":"create","name":"kebab-case-name","description":"One line: what it does and when to use it.","domain":"world" or "project" or "experience","summary":"The condensed procedure.","content":"The Markdown procedure."}`

/**
 * How a procedure whose middle was cut off when it was stored is made whole again.
 * @param maxChars - longest procedure text stored.
 * @returns the system prompt.
 */
const repairSystem = (maxChars: number): string => `You maintain the know-how an assistant learned for one user, kept in its long-term memory and recalled when a later request needs it. One procedure lost the middle of its text when it was stored: "…[truncated]…" marks the cut, and what stood there is gone. Rewrite it as a complete procedure another session can follow: keep every surviving step, command, setting, fact, preference, variant, and recovery literally, mend the sentences the cut broke, and number the steps again. Do not invent what was lost: where the cut removed steps, say under "Steps" which part has to be worked out and checked the next time this kind of task is done. Leave out choices that applied to one request only (which file, video, or wording to use that time) unless the text says they apply every time.

Write "content" ${PROCEDURE_SECTIONS}

Write "summary" as the procedure condensed to at most 800 characters that can be followed on its own, because recall shows only the summary: start with the fast path (the minimal steps with their exact commands, files, or settings), then the time sinks to avoid and the user's preferences, then the check. ${SUMMARY_VARIANTS}

"content" is at most ${maxChars} characters; when the surviving text does not fit, keep the steps that are shared and the variants whose steps survived whole.

${DOMAIN_RULE}

Reply with one JSON object and nothing else:
{"decision":"create","name":"the procedure's name","description":"One line: what it does and when to use it.","domain":"world" or "project" or "experience","summary":"The condensed procedure.","content":"The Markdown procedure."}`

/** A size limit with the most digits a configured one has, so the measured prompts are the longest. */
const WIDEST_LIMIT = 99_999

/** Characters of the longest learning prompt, which every input budget is measured against. */
const PROMPT_CHARS = Math.max(
  SYSTEM.length,
  memorySystem(WIDEST_LIMIT).length,
  GROUP_SYSTEM.length,
  mergeSystem(WIDEST_LIMIT).length,
  repairSystem(WIDEST_LIMIT).length,
)

/** One distillation request: the fixed system prompt and the transcript of the work. */
interface Transcript {
  /** The turn's request, verbatim. */
  readonly request: string
  /** How long the work took, one line. */
  readonly timing: string
  /** The turn's tool calls, oldest first, bookkeeping excluded. */
  readonly steps: readonly WorkStep[]
  /** Direct-user messages that arrived while the work ran, rendered between the calls they followed. */
  readonly instructions: readonly WorkInstruction[]
  /** When the turn started, in epoch milliseconds; the first call's thinking time counts from it. */
  readonly startedAt: number
  /** The turn's final answer, clipped. */
  readonly answer: string
  /** The user's reaction to the work, when it is re-learned for it. */
  readonly feedback?: LearnerFeedback
  /** One line per procedure already learned, or `(none)`. */
  readonly existing: string
  /** Full procedures of the capabilities this work may merge into. */
  readonly related: readonly string[]
  /** Why an earlier decision on this work was refused, when it is decided again. */
  readonly note?: string
}

/**
 * Estimated input tokens of one distillation request, the system prompt and the transcript together, at
 * `CHARS_PER_TOKEN` characters per token. The estimate ignores the provider's tokenizer and message
 * framing, so `maxInputTokens` bounds this estimate rather than the tokens the provider bills.
 * @param transcript - assembled transcript of one turn's work.
 * @returns estimated input tokens of the request.
 */
export function estimateDistillationTokens(transcript: string): number {
  return Math.ceil((PROMPT_CHARS + transcript.length) / CHARS_PER_TOKEN)
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

function seconds(ms: number): string {
  return `${Math.max(0, Math.round(ms / 1000))}s`
}

/**
 * Timing of one turn: wall time, the share spent running tools, and the rest, which is the model thinking.
 * Parallel calls overlap, so tool time is the union of their running intervals.
 * @param work - the turn's work.
 * @param steps - its tool calls, bookkeeping excluded.
 * @returns one line for the distillation transcript.
 */
function timingOf(work: CompletedWork, steps: readonly WorkStep[]): string {
  const total = work.endedAt - work.startedAt
  const intervals = work.steps
    .flatMap(step => step.answeredAt === undefined ? [] : [[step.calledAt, step.answeredAt] as const])
    .sort((a, b) => a[0] - b[0])
  let tools = 0
  let reach = -Infinity
  for (const [start, end] of intervals) {
    const from = Math.max(start, reach)
    if (end > from) tools += end - from
    reach = Math.max(reach, end)
  }
  return `The work took ${seconds(total)} with ${steps.length} tool calls: about ${seconds(total - tools)} the assistant thinking between calls and ${seconds(tools)} running tools.`
}

function instructionLine(instruction: WorkInstruction): string {
  return `USER (during the work): ${clip(instruction.text, 1_000)}`
}

function renderSteps(
  steps: readonly WorkStep[], startedAt: number, max: number, first: number, instructions: readonly WorkInstruction[],
): string[] {
  const lines: string[] = []
  const pending = [...instructions]
  steps.forEach((step, index) => {
    while (pending[0] !== undefined && pending[0].at <= step.calledAt) {
      const instruction = pending.shift()
      if (instruction !== undefined) lines.push(instructionLine(instruction))
    }
    const previous = index === 0 ? undefined : steps[index - 1]
    const since = previous === undefined ? startedAt : previous.answeredAt ?? previous.calledAt
    const run = step.answeredAt === undefined ? '' : `, run ${seconds(step.answeredAt - step.calledAt)}`
    // A failed call keeps more of its result, because its error is what recovery advice is written from.
    const limit = step.failed ? Math.max(max, 600) : max
    lines.push(`${first + index + 1}. [think ${seconds(step.calledAt - since)}${run}] ${step.name} ${clip(step.input, limit)}\n   ${step.failed ? 'FAILED' : 'ok'}: ${clip(step.output ?? '(no result)', limit)}`)
  })
  lines.push(...pending.map(instructionLine))
  return lines
}

function renderTranscript(transcript: Transcript, steps: readonly string[]): string {
  return [
    `<request>\n${transcript.request}\n</request>`,
    `<timing>\n${transcript.timing}\n</timing>`,
    `<tool_calls>\n${steps.join('\n')}\n</tool_calls>`,
    `<answer>\n${transcript.answer}\n</answer>`,
    ...transcript.feedback === undefined ? [] : [`<user_feedback kind="${transcript.feedback.kind}">\n${transcript.feedback.text}\n</user_feedback>`],
    `<existing_procedures>\n${transcript.existing}\n</existing_procedures>`,
    ...transcript.related,
    ...transcript.note === undefined ? [] : [`<refused>\n${transcript.note}\n</refused>`],
  ].join('\n\n')
}

/**
 * Bound one distillation transcript to an input budget.
 *
 * Every call is first shortened, step by step, so the whole run stays visible: the calls that turned out not to be
 * needed are what the fast path is written from. Past the shortest form the oldest calls go, and the model is told
 * how many were left out. Text still above the budget keeps its beginning and ends with the cut marker, so the
 * transcript sent is never above the budget.
 * @param transcript - assembled sections of one turn's work.
 * @param maxInputTokens - input budget of one distillation, system prompt included.
 * @returns the transcript within the budget, and the number of oldest tool calls dropped from it.
 */
function boundTranscript(transcript: Transcript, maxInputTokens: number): { readonly text: string; readonly dropped: number } {
  const fits = (text: string): boolean => estimateDistillationTokens(text) <= maxInputTokens
  for (const max of STEP_CLIPS) {
    const text = renderTranscript(transcript, renderSteps(transcript.steps, transcript.startedAt, max, 0, transcript.instructions))
    if (fits(text)) return { text, dropped: 0 }
  }
  let dropped = 0
  const assembled = (): string => {
    const kept = transcript.steps.slice(dropped)
    const since = transcript.steps[dropped - 1]?.answeredAt ?? transcript.startedAt
    const lines = renderSteps(kept, since, SHORTEST_CLIP, dropped, transcript.instructions)
    return renderTranscript(transcript, dropped === 0 ? lines : [`(${dropped} older tool calls omitted to fit the learning input budget)`, ...lines])
  }
  while (dropped < transcript.steps.length && !fits(assembled())) dropped += 1
  const text = assembled()
  // Transcript characters left once the fixed system prompt is paid for.
  const room = Math.max(0, maxInputTokens * CHARS_PER_TOKEN - PROMPT_CHARS)
  if (text.length <= room) return { text, dropped }
  const cut = room >= CUT_MARKER.length ? `${text.slice(0, room - CUT_MARKER.length)}${CUT_MARKER}` : text.slice(0, room)
  return { text: cut, dropped }
}

const STOP_WORDS = new Set(['that', 'this', 'with', 'from', 'have', 'what', 'when', 'where', 'which', 'your', 'about', 'there', 'their', 'would', 'could', 'should', 'into', 'then', 'them', 'they', 'will', 'just', 'want', 'make', 'like', 'does', 'please'])

/**
 * Significant words of a text, for matching requests with capabilities.
 * @param text - any text.
 * @returns lower-case words of at least four letters, without common stop words.
 */
export function words(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length >= 4 && !STOP_WORDS.has(word)))
}

/**
 * Words a request would share with a capability it matches.
 * @param record - the capability.
 * @returns words of its name, description, and originating request.
 */
export function capabilityWords(record: CapabilityRecord): Set<string> {
  return words(`${record.name.replaceAll('-', ' ')} ${record.description} ${record.origin?.request ?? ''}`)
}

/**
 * The newest procedure under each name.
 * @param procedures - procedures, newest first.
 * @returns the procedures by name.
 */
const DAY_MS = 86_400_000

/**
 * Status of a procedure written from new work. Writing never proves a procedure: it is `active` only when it replaces
 * an active procedure without a correction, because an update extends what that procedure already proved. Anything
 * new or corrected is a `candidate`, which memory recall promotes once it informs work the user does not correct.
 * @param previous - the stored and shipped procedures the new one replaces.
 * @param feedback - the user's next message after the work.
 * @returns the status to store.
 */
function procedureStatusAfter(
  previous: readonly Pick<LearnedProcedure, 'status'>[],
  feedback: LearnerFeedback | undefined,
): ProcedureStatus {
  if (feedback?.kind === 'correction') return 'candidate'
  return previous.some(procedure => procedure.status === 'active') ? 'active' : 'candidate'
}

function latestByName<T extends { readonly name: string }>(procedures: readonly T[]): Map<string, T> {
  const latest = new Map<string, T>()
  for (const procedure of procedures) if (!latest.has(procedure.name)) latest.set(procedure.name, procedure)
  return latest
}

/** What a distillation reads of a procedure it may update: an owner's learned procedure or a shipped one. */
type ProcedureView = Pick<LearnedProcedure, 'name' | 'description' | 'content' | 'time' | 'status'>

function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let count = 0
  for (const word of a) if (b.has(word)) count++
  return count
}

function parseDecision(text: string): Decision | undefined {
  const record = embeddedJsonObject(text)
  if (record === undefined) return undefined
  if (record['decision'] === 'skip') return { decision: 'skip' }
  if (record['decision'] !== 'create' && record['decision'] !== 'update') return undefined
  const { name, description, content, domain, summary, replaces } = record
  if (typeof name !== 'string' || typeof description !== 'string' || typeof content !== 'string') return undefined
  if (!name.trim() || !description.trim() || !content.trim()) return undefined
  const kebab = kebabName(name)
  if (!kebab) return undefined
  const covered = Array.isArray(replaces) ? replaces.flatMap(item => typeof item === 'string' && kebabName(item) ? [kebabName(item)] : []) : []
  return {
    decision: record['decision'],
    name: kebab,
    description: description.trim(),
    content: content.trim(),
    ...typeof domain === 'string' && (LEARNED_DOMAINS as readonly string[]).includes(domain) ? { domain: domain as MemoryDomain } : {},
    ...typeof summary === 'string' && summary.trim() ? { summary: summary.trim() } : {},
    ...covered.length === 0 ? {} : { replaces: covered },
  }
}

function kebabName(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

/** One group of learned procedures to merge, as a grouping call returned it. */
interface ProcedureGroup {
  readonly name: string
  readonly members: readonly string[]
}

function parseGroups(text: string, names: ReadonlySet<string>): ProcedureGroup[] | undefined {
  const groups = embeddedJsonObject(text)?.['groups']
  if (!Array.isArray(groups)) return undefined
  const taken = new Set<string>()
  return groups.flatMap((group: unknown) => {
    if (group === null || typeof group !== 'object') return []
    const { name, members } = group as Record<string, unknown>
    if (typeof name !== 'string' || !kebabName(name) || !Array.isArray(members)) return []
    const kept = members.filter((member): member is string => typeof member === 'string' && names.has(member) && !taken.has(member))
    const distinct = [...new Set(kept)]
    if (distinct.length < 2) return []
    for (const member of distinct) taken.add(member)
    return [{ name: kebabName(name), members: distinct }]
  })
}

/** Learns capabilities from the completed work of every live session this agent runs. */
export class CapabilityLearner {
  /** The latest learned work of each session, until the user's next message or the session's end. */
  private readonly recent = new Map<string, Recent>()
  /** Learning in flight, per owner, so one owner's distillations run one at a time. */
  private readonly owners = new Map<string, Promise<void>>()
  /** Learning in flight, per session, for a run that waits on it before ending the session. */
  private readonly sessions = new Map<string, Promise<void>>()
  /** Merges of learned procedures in flight, per owner, run one at a time beside that owner's learning. */
  private readonly merges = new Map<string, Promise<void>>()
  /** Owner and workspace pairs whose procedures were grouped for merging in this process. */
  private readonly consolidated = new Set<string>()
  /** Owner and workspace pairs whose procedures clipped when stored were queued for repair in this process. */
  private readonly repaired = new Set<string>()
  /** Per owner, this device's claim on the account's memory maintenance while account sync serves the account. */
  private readonly maintenance = new Map<string, LeaseHolder>()
  private disposed = false
  /** Aborted on dispose, so a learning run waiting to retry stops at once. */
  private readonly stopping = new AbortController()
  private readonly logger: ReturnType<Context['logger']>

  /**
   * @param ctx - agent context with the capability registry and the LLM service.
   * @param config - learner configuration.
   */
  constructor(private readonly ctx: Context, private readonly config: LearnerConfig) {
    this.logger = ctx.logger('capability-learner')
  }

  /**
   * Consider one finished turn. Qualifying work is held until the person's next message and learned from with that
   * message as feedback; work still held when a newer turn qualifies is learned from without a reaction.
   * @param owner - account id of the session.
   * @param route - the session's model route.
   * @param work - the turn's work.
   * @param cwd - the session's workspace, when it has one.
   */
  offer(owner: string, route: LearnerRoute | undefined, work: CompletedWork, cwd?: string): void {
    const pending = this.recent.get(work.sessionId)
    this.recent.delete(work.sessionId)
    if (pending !== undefined) this.enqueue(pending)
    if (!this.qualifies(work)) return
    const resolved = this.config.provider !== undefined && this.config.model !== undefined
      ? { provider: this.config.provider, model: this.config.model }
      : route
    if (resolved === undefined) return
    const recent: Recent = { owner, route: resolved, work, ...cwd === undefined ? {} : { cwd } }
    // Held until the user's next message, so their reaction to the answer decides what, if anything, is learned.
    this.recent.set(work.sessionId, recent)
  }

  /**
   * The user's next message arrived: the held work is learned from with that message as its feedback.
   * @param sessionId - the session.
   * @param feedback - the user's next message, classified as a correction, a complaint about time, or a reply.
   */
  next(sessionId: string, feedback: LearnerFeedback): void {
    const recent = this.recent.get(sessionId)
    this.recent.delete(sessionId)
    if (recent !== undefined) this.enqueue(recent, feedback)
  }

  /**
   * A session ended: held work is learned from without a reaction; learning already started still finishes.
   * @param sessionId - the session.
   */
  close(sessionId: string): void {
    const recent = this.recent.get(sessionId)
    this.recent.delete(sessionId)
    if (recent !== undefined) this.enqueue(recent)
  }

  /**
   * Learn from a session's held work and wait for its learning in flight, because its owner is about to end it.
   * @param sessionId - the session.
   * @returns after learning from the session finished or failed.
   */
  async settle(sessionId: string): Promise<void> {
    this.close(sessionId)
    await this.sessions.get(sessionId)
  }

  /** Stop learning: work not yet started is not learned from. */
  dispose(): void {
    this.disposed = true
    this.stopping.abort()
    this.recent.clear()
    for (const holder of this.maintenance.values()) void holder.dispose()
    this.maintenance.clear()
  }

  private qualifies(work: CompletedWork): boolean {
    if (work.endReason !== 'completed' || !work.answer) return false
    const steps = work.steps.filter(step => !BOOKKEEPING.test(step.name))
    if (steps.length < this.config.minSteps || steps.at(-1)?.failed === true) return false
    // Work that followed a learned capability is evidence for it; only work that had to recover teaches more.
    return work.loaded.length === 0 || steps.some(step => step.failed)
  }

  private enqueue(recent: Recent, feedback?: LearnerFeedback): void {
    const { owner, work } = recent
    // One distillation per owner at a time, so two sessions cannot create the same procedure twice.
    const previous = this.owners.get(owner) ?? Promise.resolve()
    const run = previous.then(async () => {
      for (let attempt = 0; !this.disposed; attempt++) {
        try {
          const learned = await this.learn(recent, feedback)
          if (learned !== undefined) recent.learned = learned
          return
        } catch (error) {
          if (attempt >= this.config.retries || this.stopping.signal.aborted) throw error
          const wait = this.config.retryDelayMs * 2 ** attempt
          this.logger.warn(`learning from ${work.sessionId} turn ${work.turn} failed (attempt ${attempt + 1} of ${this.config.retries + 1}), retrying in ${wait}ms: ${error instanceof Error ? error.message : String(error)}`)
          try {
            await delay(wait, undefined, { signal: this.stopping.signal })
          } catch {
            // Only the dispose abort rejects the wait; a disposed learner starts nothing more.
            return
          }
        }
      }
    }).catch((error: unknown) => {
      this.logger.warn(`learning from ${work.sessionId} turn ${work.turn} failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    this.owners.set(owner, run)
    this.sessions.set(work.sessionId, run)
    void run.then(() => {
      if (this.owners.get(owner) === run) this.owners.delete(owner)
      if (this.sessions.get(work.sessionId) === run) this.sessions.delete(work.sessionId)
    })
  }

  private async learn(recent: Recent, feedback: LearnerFeedback | undefined): Promise<Recent['learned']> {
    // A turn memory filed as being about the person is never a procedure, whatever tools it used.
    const domain = await this.ctx.get('memory')?.turnDomain({ sessionId: recent.work.sessionId as SessionId, turn: recent.work.turn })
    if (domain === 'person') {
      this.logger.info(`skipped ${recent.work.sessionId} turn ${recent.work.turn}: a conversation about the person`)
      return undefined
    }
    if (this.config.store === 'memory') return this.learnIntoMemory(recent, feedback)
    const { owner, route, work } = recent
    const records = (await this.ctx.capabilities.list(owner)).filter(record => record.status !== 'retired')
    const requestWords = words(work.request)
    const learnedName = recent.learned?.name
    const related = [
      ...records.filter(record => record.name === learnedName || work.loaded.includes(record.name)),
      ...records
        .filter(record => record.name !== learnedName && !work.loaded.includes(record.name))
        .map(record => ({ record, score: overlap(requestWords, capabilityWords(record)) }))
        .filter(item => item.score >= 2)
        .sort((a, b) => b.score - a.score)
        .map(item => item.record),
    ].slice(0, MAX_RELATED)
    const relatedFull = await Promise.all(related.map(record => this.ctx.capabilities.get(owner, record.name)))
    const existingLines = records.slice(0, MAX_EXISTING).map(record => `- ${record.name}: ${record.description}`).join('\n') || '(none)'
    const decision = await this.distill(route, work, feedback, existingLines, relatedFull.filter(item => item !== undefined), SYSTEM)
    if (decision === undefined) return undefined
    if (decision.decision === 'skip') {
      this.logger.info(`nothing reusable in ${work.sessionId} turn ${work.turn}`)
      return undefined
    }
    const existing = await this.ctx.capabilities.get(owner, decision.name)
    // A capability the user or its own failures retired is not brought back by new work.
    if (existing?.status === 'retired') return undefined
    const draft = { name: decision.name, description: decision.description, content: decision.content }
    if (existing !== undefined) {
      const options = { status: existing.status, source: existing.source, sessionId: work.sessionId }
      const updated = await this.ctx.capabilities.save(owner, draft, options)
      this.logger.info(`updated capability ${updated.name} to revision ${updated.revision} from ${work.sessionId} turn ${work.turn}`)
      return { name: updated.name }
    }
    const steps = work.steps.filter(step => !BOOKKEEPING.test(step.name))
    const origin: CapabilityOrigin = {
      sessionId: work.sessionId,
      turn: work.turn,
      request: work.request.slice(0, 1_000),
      tools: steps.map(step => step.name),
      baseline: {
        durationMs: work.endedAt - work.startedAt,
        toolCalls: steps.length,
        failedToolCalls: steps.filter(step => step.failed).length,
        ...work.tokens === undefined ? {} : { tokens: work.tokens },
      },
    }
    const saved = await this.ctx.capabilities.save(owner, draft, { status: 'candidate', source: 'agent', sessionId: work.sessionId, origin })
    this.logger.info(`learned capability ${saved.name} from ${work.sessionId} turn ${work.turn}`)
    return { name: saved.name }
  }

  /**
   * Learn into long-term memory: list the procedures memory already holds for the session's workspace, rank them
   * against the work, distill the work against them, and store the result as a memory. Every current procedure stored
   * under the result's name, and every procedure the result says it covers, is archived as a revision it replaces.
   * A procedure is rewritten only from its whole text: one the distillation saw clipped, or whose stored text lost its
   * middle, is never replaced by a rewrite. A result longer than `procedureMaxChars` is decided again as a procedure
   * of its own variant, and is not stored when it is still too long.
   * @param recent - the work to learn from, with the procedure it was already learned into.
   * @param feedback - the user's reaction to the work, when it is re-learned for it.
   * @returns the procedure stored, or undefined when the work taught nothing.
   */
  private async learnIntoMemory(recent: Recent, feedback: LearnerFeedback | undefined): Promise<Recent['learned']> {
    const { owner, route, work, cwd } = recent
    const max = this.config.procedureMaxChars
    // Reads and writes each get their own budget: the model calls between them can take most of one.
    const signal = AbortSignal.timeout(this.config.timeoutMs)
    const scope = this.scopeOf(recent)
    const all = await this.ctx.memory.procedures({ owner, scope, signal })
    await this.archiveStaleCandidates(owner, all, signal)
    const cutoff = Date.now() - this.config.candidateTtlDays * DAY_MS
    // Archived and expiring candidates are not offered for merging; work of their kind starts a fresh candidate.
    const owned = latestByName(all.filter(procedure => procedure.status === 'active'
      || (procedure.status === 'candidate' && procedure.time >= cutoff)))
    // The backlog is merged, and clipped procedures repaired, whether or not this work teaches anything new.
    this.consolidateWhenNeeded(recent, owned.size)
    this.repairWhenNeeded(recent, [...owned.values()])
    // A shipped procedure the owner has no procedure of its name for is offered like an active one: an update of it is
    // stored as the owner's own procedure of that name, which supersedes it for this owner.
    const shipped = this.ctx.memory.shipped().filter(procedure => !all.some(own => own.name === procedure.name))
      .map((procedure): ProcedureView => ({ ...procedure, time: 0, status: 'active' }))
    const latest = new Map<string, ProcedureView>([...owned, ...shipped.map(procedure => [procedure.name, procedure] as const)])
    const recalled = await recallLearnedNames(this.ctx, scope, `${work.request}\n\n${work.answer.slice(0, 600)}`, signal)
    const requestWords = words(work.request)
    const rank = (procedure: ProcedureView): number => {
      // The procedure this work was already learned into is the one feedback refines, then what recall ranks.
      if (procedure.name === recent.learned?.name) return Number.MAX_SAFE_INTEGER
      const recalledAt = recalled.indexOf(procedure.name)
      return (recalledAt === -1 ? 0 : 1_000 - recalledAt) + overlap(requestWords, words(`${procedure.name.replaceAll('-', ' ')} ${procedure.description}`))
    }
    const ordered = [...latest.values()]
      .map(procedure => ({ procedure, score: rank(procedure) }))
      .sort((a, b) => b.score - a.score || b.procedure.time - a.procedure.time)
    const existing = ordered.slice(0, MAX_EXISTING_PROCEDURES)
      .map(({ procedure }) => `- ${procedure.name}: ${clip(procedure.description, EXISTING_LINE_CHARS)}`).join('\n') || '(none)'
    const shown = (procedures: readonly ProcedureView[], maxChars: number) => procedures.map(procedure => ({
      name: procedure.name,
      description: procedure.description,
      content: clip(procedure.content, maxChars),
    }))
    const related = ordered.filter(item => item.score >= 2).slice(0, MAX_RELATED_PROCEDURES).map(item => item.procedure)
    /** Names of the procedures a distillation read whole; only these may be rewritten or replaced. */
    const readWhole = (procedures: readonly ProcedureView[], maxChars: number): Set<string> =>
      new Set(procedures
        .filter(procedure => procedure.content.length <= maxChars && !isClipped(procedure.content))
        .map(procedure => procedure.name))
    const coveredBy = (made: Decision & { decision: 'create' | 'update' }): ProcedureView[] => {
      const names = new Set([made.name, ...made.replaces ?? []])
      return [...latest.values()].filter(procedure => names.has(procedure.name))
    }
    const system = memorySystem(max)
    let shownRelated = shown(related, RELATED_PROCEDURE_CHARS)
    let decision = await this.distill(route, work, feedback, existing, shownRelated, system)
    let whole = readWhole(related, RELATED_PROCEDURE_CHARS)
    if (decision !== undefined && decision.decision !== 'skip') {
      const unread = coveredBy(decision).filter(procedure => !whole.has(procedure.name) && !isClipped(procedure.content))
      if (unread.length > 0) {
        // The decision rewrites or replaces procedures it saw one line of, or a clipped text of: an update written
        // that way drops their steps. Decide again with those procedures in full.
        const reread = coveredBy(decision).slice(0, MAX_RELATED_PROCEDURES)
        this.logger.info(`learning from ${work.sessionId} turn ${work.turn} reads ${unread.map(procedure => procedure.name).join(', ')} in full before rewriting`)
        shownRelated = shown(reread, REWRITTEN_PROCEDURE_CHARS)
        decision = await this.distill(route, work, feedback, existing, shownRelated, system)
        whole = readWhole(reread, REWRITTEN_PROCEDURE_CHARS)
      }
    }
    if (decision !== undefined && decision.decision !== 'skip' && decision.content.length > max) {
      // Growing the procedure further would make it too long to store and to read whole: learn the variant instead.
      const note = `Your procedure "${decision.name}" had ${decision.content.length} characters, over the limit of ${max}. Write only the variant of the task this work did, as its own procedure under a new name, and leave "${decision.name}" as it is.`
      this.logger.info(`learning from ${work.sessionId} turn ${work.turn} decides again: ${decision.name} would have ${decision.content.length} characters`)
      decision = await this.distill(route, work, feedback, existing, shownRelated, system, note)
    }
    if (decision === undefined) return undefined
    if (decision.decision === 'skip') {
      this.logger.info(`nothing reusable in ${work.sessionId} turn ${work.turn}`)
      return undefined
    }
    if (decision.content.length > max) {
      this.logger.warn(`learning from ${work.sessionId} turn ${work.turn} skipped: ${decision.name} has ${decision.content.length} characters, over ${max}`)
      return undefined
    }
    if (latest.has(decision.name) && !whole.has(decision.name)) {
      // Storing it would put a rewrite made without the stored steps in front of them.
      this.logger.warn(`learning from ${work.sessionId} turn ${work.turn} skipped: the update of ${decision.name} was written without its full text`)
      return undefined
    }
    const domain: MemoryDomain = decision.domain === 'project' && cwd === undefined ? 'experience' : decision.domain ?? 'experience'
    // A procedure the distillation did not read whole is kept beside the new one instead of being archived.
    const covered = new Set([decision.name, ...(decision.replaces ?? []).filter(name => whole.has(name))])
    const previous = all.filter(procedure => procedure.status !== 'archived' && covered.has(procedure.name))
    const status = procedureStatusAfter([...previous, ...shipped.filter(procedure => covered.has(procedure.name))], feedback)
    const id = await this.storeReplacing(scope, decision, decision.name, domain, status, previous)
    const learnedNote = `learned ${status} procedure ${decision.name} into ${domain} memory ${id} from ${work.sessionId} turn ${work.turn}`
    const feedbackNote = feedback === undefined ? '' : ` with the user's ${feedback.kind} feedback`
    const replacedNote = previous.length > 0 ? `, archiving ${previous.map(procedure => procedure.id).join(', ')}` : ''
    this.logger.info(`${learnedNote}${feedbackNote}${replacedNote}`)
    return { name: decision.name, id }
  }

  /**
   * Archive the candidates no later work confirmed within `candidateTtlDays`.
   * @param owner - account id.
   * @param procedures - the owner's procedures.
   * @param signal - cancellation.
   */
  private async archiveStaleCandidates(owner: string, procedures: readonly LearnedProcedure[], signal: AbortSignal): Promise<void> {
    const cutoff = Date.now() - this.config.candidateTtlDays * DAY_MS
    for (const procedure of procedures) {
      if (procedure.status !== 'candidate' || procedure.time >= cutoff) continue
      await this.ctx.memory.setProcedureStatus({ owner, id: procedure.id, status: 'archived', signal })
      this.logger.info(`archived candidate procedure ${procedure.name}: unconfirmed for ${this.config.candidateTtlDays} days`)
    }
  }

  private scopeOf(recent: Held): MemoryScope {
    const { owner, route, work, cwd } = recent
    return {
      owner,
      sessionId: work.sessionId as SessionId,
      ...cwd === undefined ? {} : { cwd },
      route: { provider: route.provider, model: route.model },
    }
  }

  /**
   * Start merging an owner's procedures of one kind of task when a session sees more than the configured number,
   * once per owner and workspace per process. Merges run on their own queue, so a session's learning and its end
   * never wait for them.
   * @param recent - the work whose learning found the count, which supplies the owner, workspace, and route.
   * @param kinds - distinct procedures the session sees.
   */
  private consolidateWhenNeeded(recent: Recent, kinds: number): void {
    const above = this.config.consolidateAbove
    if (above === 0 || kinds <= above) return
    const key = `${recent.owner}\u0000${recent.cwd ?? ''}`
    if (this.consolidated.has(key) || !this.mayMaintain(recent.owner)) return
    this.consolidated.add(key)
    this.merge(recent.owner, async () => {
      const groups = await this.groupProcedures(recent)
      this.logger.info(`merging ${groups.length} groups of learned procedures of ${recent.owner}`)
      for (const group of groups) this.merge(recent.owner, () => this.mergeGroup(recent, group), `merging procedures into ${group.name}`)
    }, `grouping learned procedures of ${recent.owner}`)
  }

  /**
   * Queue the repair of the procedures whose text lost its middle when it was stored, once per owner and workspace
   * per process, on the merge queue and only where this device maintains the account's memory.
   * @param recent - the work whose learning found them, which supplies the owner, workspace, and route.
   * @param procedures - the current procedures the session sees.
   */
  private repairWhenNeeded(recent: Recent, procedures: readonly LearnedProcedure[]): void {
    const clipped = procedures.filter(procedure => isClipped(procedure.content))
    if (clipped.length === 0) return
    const key = `${recent.owner}\u0000${recent.cwd ?? ''}`
    if (this.repaired.has(key) || !this.mayMaintain(recent.owner)) return
    this.repaired.add(key)
    this.logger.info(`repairing ${clipped.length} learned procedures of ${recent.owner} whose text was clipped: ${clipped.map(procedure => procedure.name).join(', ')}`)
    for (const procedure of clipped) this.merge(recent.owner, () => this.repair(recent, procedure.id), `repairing procedure ${procedure.name}`)
  }

  /**
   * Rewrite one clipped procedure from what survived of it, as a complete procedure under its name, and archive the
   * clipped revision. Its status stays: what survived was proven. A procedure replaced since it was queued is left.
   * @param recent - work that supplies the owner, workspace, session, and route.
   * @param id - the clipped procedure.
   */
  private async repair(recent: Recent, id: MemoryItemId): Promise<void> {
    const scope = this.scopeOf(recent)
    const max = this.config.procedureMaxChars
    const signal = AbortSignal.timeout(this.config.timeoutMs)
    const current = (await this.ctx.memory.procedures({ owner: recent.owner, scope, signal })).find(procedure => procedure.id === id)
    if (current === undefined || current.status === 'archived' || !isClipped(current.content)) return
    const reply = await this.complete(recent.route, repairSystem(max), `<procedure name="${current.name}">\n${current.description}\n\n${current.content}\n</procedure>`)
    const decision = parseDecision(reply)
    if (decision === undefined || decision.decision === 'skip') {
      this.logger.warn(`repairing procedure ${current.name} returned no procedure: ${reply.slice(0, 200)}`)
      return
    }
    if (decision.content.length > max || isClipped(decision.content)) {
      this.logger.warn(`repairing procedure ${current.name} returned ${decision.content.length} characters${isClipped(decision.content) ? ' with the cut marker' : ''}; it stays as it is`)
      return
    }
    const stored = await this.storeReplacing(scope, decision, current.name, current.domain, current.status, [current])
    this.logger.info(`repaired clipped procedure ${current.name} (${current.id}) as ${stored}`)
  }

  /**
   * Whether this device may merge an owner's procedures now. With account sync, every device sees the same
   * procedures, so only the holder of the account's maintenance lease merges them; another device asks again at
   * a later turn.
   * @param owner - the account.
   * @returns whether to merge now.
   */
  private mayMaintain(owner: string): boolean {
    const sync = this.ctx.get('sync')
    if (sync === undefined) return true
    let holder = this.maintenance.get(owner)
    if (holder === undefined) {
      const timing = { ttlMs: this.config.maintenanceTtlMs, renewMs: this.config.maintenanceRenewMs }
      holder = new LeaseHolder(sync, owner, MEMORY_MAINTENANCE_LEASE, timing)
      this.maintenance.set(owner, holder)
      holder.start()
    }
    return holder.held()
  }

  private merge(owner: string, job: () => Promise<void>, label: string): void {
    const previous = this.merges.get(owner) ?? Promise.resolve()
    const run = previous.then(async () => {
      if (!this.disposed) await job()
    }).catch((error: unknown) => {
      this.logger.warn(`${label} failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    this.merges.set(owner, run)
    void run.then(() => { if (this.merges.get(owner) === run) this.merges.delete(owner) })
  }

  /**
   * Forget older copies stored under one name, then sort the remaining procedures into groups of one kind of task.
   * Procedures are sorted by name and grouped in batches, so procedures of one kind in different batches stay apart.
   * @param recent - work that supplies the owner, workspace, and route.
   * @returns groups of two or more procedures to merge.
   */
  private async groupProcedures(recent: Recent): Promise<ProcedureGroup[]> {
    const { owner, route } = recent
    const signal = AbortSignal.timeout(this.config.timeoutMs)
    const scope = this.scopeOf(recent)
    const current = (await this.ctx.memory.procedures({ owner, scope, signal })).filter(procedure => procedure.status !== 'archived')
    const latest = latestByName(current)
    // An older copy stored under the name of a newer one becomes that one's archived revision.
    for (const newest of latest.values()) {
      const copies = current.filter(procedure => procedure.name === newest.name && procedure.id !== newest.id)
      if (copies.length === 0) continue
      await archiveReplacedProcedures(this.ctx, scope, copies, newest.id, this.config.keptRevisions, signal)
      this.logger.info(`archived ${copies.length} older copies of learned procedure ${newest.name} of ${owner}`)
    }
    const sorted = [...latest.values()].sort((a, b) => a.name.localeCompare(b.name))
    const room = Math.max(0, this.config.maxInputTokens * CHARS_PER_TOKEN - PROMPT_CHARS)
    const groups: ProcedureGroup[] = []
    for (let start = 0; start < sorted.length;) {
      const lines: string[] = []
      let chars = 0
      while (start < sorted.length && lines.length < GROUP_BATCH) {
        const procedure = sorted[start]
        if (procedure === undefined) break
        const line = `- ${procedure.name}: ${clip(procedure.description, EXISTING_LINE_CHARS)}`
        if (lines.length > 0 && chars + line.length + 1 > room) break
        lines.push(line)
        chars += line.length + 1
        start += 1
      }
      const names = new Set(lines.map(line => line.slice(2, line.indexOf(':'))))
      const reply = await this.complete(route, GROUP_SYSTEM, `<procedures>\n${lines.join('\n')}\n</procedures>`)
      const found = parseGroups(reply, names)
      if (found === undefined) this.logger.warn(`grouping learned procedures returned no groups: ${reply.slice(0, 200)}`)
      groups.push(...found ?? [])
    }
    return groups
  }

  /**
   * Merge one group into a single procedure and archive its members as revisions it replaces. Members archived or
   * replaced since the grouping, and members whose stored text was clipped, are left out; a group with fewer than two
   * left is not merged, and neither is a merge longer than `procedureMaxChars`.
   * @param recent - work that supplies the owner, workspace, session, and route.
   * @param group - the procedures to merge.
   */
  private async mergeGroup(recent: Recent, group: ProcedureGroup): Promise<void> {
    const { owner, cwd, route } = recent
    const max = this.config.procedureMaxChars
    const scope = this.scopeOf(recent)
    const signal = AbortSignal.timeout(this.config.timeoutMs)
    const procedures = await this.ctx.memory.procedures({ owner, scope, signal })
    const latest = latestByName(procedures.filter(procedure => procedure.status !== 'archived'))
    // A clipped member's missing steps would vanish into the merge without a trace; it is repaired first.
    const members = group.members
      .flatMap(name => latest.get(name) ?? [])
      .filter(member => !isClipped(member.content))
      .sort((a, b) => b.time - a.time)
    if (members.length < 2) return
    const room = Math.max(0, this.config.maxInputTokens * CHARS_PER_TOKEN - PROMPT_CHARS)
    const each = Math.floor(room / members.length) - 200
    const text = [
      `<kind_of_task>${group.name}</kind_of_task>`,
      ...members.map(member => `<procedure name="${member.name}" learned="${new Date(member.time).toISOString().slice(0, 10)}">\n${member.description}\n\n${clip(member.content, Math.max(each, 0))}\n</procedure>`),
    ].join('\n\n')
    const reply = await this.complete(route, mergeSystem(max), text)
    const decision = parseDecision(reply)
    if (decision === undefined) {
      this.logger.warn(`merging procedures into ${group.name} returned no procedure: ${reply.slice(0, 200)}`)
      return
    }
    if (decision.decision === 'skip' || decision.content.length > max) {
      this.logger.info(`procedures of ${group.name} stay apart: merged they would pass ${max} characters`)
      return
    }
    const domain: MemoryDomain = decision.domain === 'project' && cwd === undefined ? 'experience' : decision.domain ?? 'experience'
    // A merge keeps what its members proved, so a group with a proven member stays proven.
    const status: ProcedureStatus = members.some(member => member.status === 'active') ? 'active' : 'candidate'
    const id = await this.storeReplacing(scope, decision, decision.name, domain, status, members)
    this.logger.info(`merged ${members.map(member => member.name).join(', ')} into procedure ${decision.name} (${domain} memory ${id})`)
  }

  /**
   * Store the procedure a decision wrote under `name` and archive the procedures it replaces as its revisions. The
   * write has its own timeout, since the model calls before it may have used most of theirs.
   * @param scope - the session's memory scope.
   * @param decision - the written procedure.
   * @param name - the name it is stored under.
   * @param domain - where it applies.
   * @param status - its status.
   * @param replaced - the procedures it replaces.
   * @returns the stored procedure's id.
   */
  private async storeReplacing(
    scope: MemoryScope,
    decision: Decision & { readonly decision: 'create' | 'update' },
    name: string,
    domain: MemoryDomain,
    status: ProcedureStatus,
    replaced: readonly Pick<LearnedProcedure, 'id' | 'name'>[],
  ): Promise<MemoryItemId> {
    const write = AbortSignal.timeout(this.config.timeoutMs)
    const id = await storeLearnedProcedure(this.ctx, scope, {
      name,
      description: decision.description,
      content: decision.content,
      summary: decision.summary ?? `${decision.description} ${decision.content}`,
      domain,
    }, status, write)
    await archiveReplacedProcedures(this.ctx, scope, replaced, id, this.config.keptRevisions, write)
    return id
  }

  private async distill(
    route: LearnerRoute,
    work: CompletedWork,
    feedback: LearnerFeedback | undefined,
    existing: string,
    related: readonly { name: string; description: string; content: string }[],
    system: string,
    note?: string,
  ): Promise<Decision | undefined> {
    const steps = work.steps.filter(step => !BOOKKEEPING.test(step.name))
    const { text, dropped } = boundTranscript({
      request: work.request,
      timing: timingOf(work, steps),
      steps,
      instructions: work.instructions ?? [],
      startedAt: work.startedAt,
      answer: work.answer.slice(0, 4_000),
      ...feedback === undefined ? {} : { feedback: { kind: feedback.kind, text: feedback.text.slice(0, 2_000) } },
      existing,
      related: related.map(procedure => `<procedure name="${procedure.name}">\n${procedure.description}\n\n${procedure.content}\n</procedure>`),
      ...note === undefined ? {} : { note },
    }, this.config.maxInputTokens)
    if (dropped > 0) this.logger.info(`learning from ${work.sessionId} turn ${work.turn} omitted ${dropped} older tool calls to stay within ${this.config.maxInputTokens} input tokens`)
    const reply = await this.complete(route, system, text)
    const decision = parseDecision(reply)
    if (decision === undefined) this.logger.warn(`learning from ${work.sessionId} turn ${work.turn} returned no decision: ${reply.slice(0, 200)}`)
    return decision
  }

  /**
   * One learning model call.
   * @param route - model route.
   * @param system - system prompt.
   * @param text - the user message.
   * @returns the reply text.
   */
  private async complete(route: LearnerRoute, system: string, text: string): Promise<string> {
    const assembler = new BlockAssembler()
    for await (const chunk of this.ctx.llm.stream({
      provider: route.provider,
      model: route.model,
      system,
      messages: [createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'plugin', plugin: 'tool-capability' } })],
      maxTokens: this.config.maxOutputTokens,
      // Learning runs outside the conversation, so a route that serves only live chats answers it once.
      purpose: 'memory',
      signal: AbortSignal.timeout(this.config.timeoutMs),
    })) assembler.push(chunk)
    return assembler.blocks().map(block => block.type === 'text' ? block.text : '').join('')
  }
}
