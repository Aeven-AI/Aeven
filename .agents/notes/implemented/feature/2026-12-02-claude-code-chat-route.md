# Agent Note: Claude Code as a chat route

Status: implemented

English | [中文](2026-12-02-claude-code-chat-route.zh.md)

## Problem

People who pay for a Claude subscription want to use it from Aeven. Calling Claude's API with the subscription's OAuth token is not an option: Anthropic bills that use outside its own apps against usage credits rather than the plan's limits, which is why `avn-subscription-auth` dropped its Claude route. Claude Code itself uses the plan. Aeven could only delegate one-shot tasks to it through `avn-subagent-claude-code`, which shows the person nothing but the final answer.

Tools such as t3code run the person's installed Claude Code as the agent of a whole thread. The question here was where such an engine plugs into Aeven, so that a chat on Claude Code still renders, logs, approves, and resumes like any other chat.

## Decision

`avn-llm-claude-code` registers a `claude-code` LLM route. Each chat that selects one of its models gets one long-lived Claude Code CLI, driven through the official Agent SDK in streaming-input mode, and the Aeven agent loop keeps driving the turn:

- A request forwards only the messages the person wrote since the last assistant message or tool result. Claude Code keeps the conversation and builds its own context.
- One Claude API response is one Aeven step. Content streams out as text, reasoning, and tool-call chunks from the SDK's partial-message events. A response that calls tools finishes the step with `tool-calls`; a response without tool calls finishes at the turn's result.
- Claude Code runs its tools itself. For each tool name it uses, the runtime registers a mirror tool in the chat's agent scope. The loop dispatches the logged call to that mirror, which waits for the result Claude Code's tool produced and returns it, so the call and result land in the session log and the UI draws its card.
- Claude Code's permission callback calls `ctx.approval.request` for the chat with the tool-use id as `callId`, so the question appears in the approval prompt next to the call it concerns.
- Each finished step stores the Claude session id in the assistant message's replay state. After a restart, the first request resumes that Claude session.
- The route never retries, because a retry would resend the person's message.

The web application bundle mounts the route. The hosted bundle disables it, because a CLI holding one person's Claude sign-in and one disk cannot serve every account of a shared Host.

## Alternatives considered

**A second agent factory or loop, chosen per chat.** The `Agent` interface is swappable, but `ctx.agents` holds exactly one factory for the Host. Choosing an engine per session would change core lifecycle code, the SDK projections, and session-log semantics for every chat. The route needs none of that: the existing loop already logs steps, dispatches tool calls, opens approval prompts, and handles cancellation. It only needs each Claude response to arrive as a model step.

**Copying t3code's Claude adapter.** That adapter is one 700 KB file inside t3code's Effect-based orchestration and event model. Only its mapping ideas transfer: partial-message streaming, permission bridging, and resume by Claude session id.

**Calling the Messages API with the subscription's OAuth token.** Rejected for the billing reason in the Problem section: it does not use the plan's limits.

**Registering mirror tools globally or under prefixed names.** A global registration would put Claude Code's tool schemas in every chat's catalog. Prefixing would change the names the cards and approval prompts show. Scoped registration keeps both to the chats that use Claude Code.

**Folding Claude's tool activity into assistant text.** This needs no mirror tools, but the person loses tool cards and approval context, and the log loses structured tool calls and results.

## Consequences

A Claude Code chat renders, logs, approves, and resumes through the same paths as every other chat. The person's Claude Code settings, CLAUDE.md files, and skills apply unchanged.

The chat's model request is not reconstructable from the session log. The log mirrors Claude Code's conversation: every message, tool call, and tool result the person sees, plus the Claude session id. Claude Code's own system prompt, tool definitions, and context stay inside Claude Code. This is a deliberate exception to model-visible ⟺ logged, limited to this route.

The route reports no token usage, so Aeven's context measurement does not reflect Claude Code's context. Sign-in, plan usage, and model selection live on the Claude card of the Subscriptions group, which reads them through the CLI's own `auth` commands, the SDK's usage reading with `/usage` as the fallback, and `supportedModels()`, none of which calls the model. The remaining limits are listed in the package README.
