import type { ChatMessage } from './domain';

export function canFinalizePlanReply(message: ChatMessage): boolean {
  if (message.role !== 'assistant' || !message.planId || typeof message.content !== 'string' || !message.content.trim()) return false;
  if (message.missingQuestions?.length) return false;
  if (typeof message.planningReady === 'boolean') return message.planningReady;

  // Existing chat replies predate the readiness flag. Recognize usable plans
  // with steps, research sources, or practical instructions in a longer reply.
  const content = message.content.trim();
  if (content.length < 140) return false;
  if (message.researched === true && message.sources?.length) return true;
  const steps = content.match(/^\s*(?:[-*•]|\d+[.)])\s+/gm);
  if (steps && steps.length >= 2) return true;
  return /\b(?:suggested plan|itinerary|first|start (?:with|by|at)|meet at)\b/i.test(content)
    && /\b(?:then|next|after|before|finish)\b/i.test(content);
}
