/**
 * Aeven: limits of a dedicated model slot (`l3Llm`, `skillEvolver`) that names no model of its own. Such a slot runs
 * on the shared `llm` provider and model, and keeps its own output cap and timeout: world-model abstraction and skill
 * crystallization write several thousand tokens of JSON, which the shared 1024-token cap cuts off.
 */

/** The fields of a dedicated slot this module reads. */
export interface SlotLimits {
  provider?: string;
  model?: string;
  maxTokens?: number;
  timeoutMs?: number;
}

/**
 * The shared settings with a blank slot's limits applied.
 * @param shared - the resolved `llm` settings.
 * @param slot - the dedicated slot's settings.
 * @returns the settings for the slot's own client, or null when the slot names its own provider and model, or its
 * limits equal the shared ones, so the shared client already serves it.
 */
export function sharedWithSlotLimits<T extends { maxTokens?: number; timeoutMs?: number }>(
  shared: T,
  slot: SlotLimits | undefined,
): T | null {
  if (!slot) return null;
  if ((slot.provider ?? "").trim() && (slot.model ?? "").trim()) return null;
  const maxTokens = slot.maxTokens ?? shared.maxTokens;
  const timeoutMs = slot.timeoutMs ?? shared.timeoutMs;
  if (maxTokens === shared.maxTokens && timeoutMs === shared.timeoutMs) return null;
  return { ...shared, maxTokens, timeoutMs };
}
