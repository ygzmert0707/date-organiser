import type { ChatMessage, PlanningPreferenceDecision, PlanningPreferenceReview, ResearchMode } from '@/lib/domain';
import { extractPlanningPreferences, PLANNING_PREFERENCE_KEYS, PLANNING_PREFERENCE_LABELS, type PlanningPreferences } from '@/lib/planning-preferences';

function fields(values: PlanningPreferences): string {
  return PLANNING_PREFERENCE_KEYS.flatMap(key => values[key] ? [`- **${PLANNING_PREFERENCE_LABELS[key]}** ${values[key]}`] : []).join('\n');
}

export function planningPreferenceAnswer(text: string): 'approve' | 'decline' | undefined {
  const answer = text.toLocaleLowerCase('en-GB').replace(/[.!?]+$/g, '').trim();
  if (/^(?:yes(?:,? (?:please|go ahead|use these preferences|use them|use those))?|go ahead|sounds good|confirmed|use these preferences|evet(?:,? devam et)?|tamam(?:,? devam et)?|olur|onaylıyorum)$/.test(answer)) return 'approve';
  if (/^(?:no(?: thanks)?|skip|use different details|don['’]t use (?:these|them)(?: preferences)?|hayır|hayir|kullanma|farklı bilgiler kullan)$/.test(answer)) return 'decline';
}

/** Replays explicit user statements only. Each question belongs to a single conversation. */
export function planningDetailsFromHistory(messages: ChatMessage[], mode: 'defaults' | 'current'): PlanningPreferences {
  const assistantByConversation = new Map<string, ChatMessage>();
  const result: PlanningPreferences = {};
  for (const message of messages) {
    const scope = message.planId ?? message.chatId ?? '';
    if (message.role === 'assistant') {
      assistantByConversation.set(scope, message);
      continue;
    }
    const assistant = assistantByConversation.get(scope);
    assistantByConversation.delete(scope);
    if (assistant?.planningPreferenceReview && planningPreferenceAnswer(message.content)) continue;
    const captured = extractPlanningPreferences(message.content, {
      previousQuestion: assistant?.content,
      review: assistant?.planningPreferenceReview?.values,
    });
    Object.assign(result, captured[mode]);
  }
  return result;
}

type ReviewResult = {
  userText: string;
  details: PlanningPreferences;
  researchMode?: ResearchMode;
  decision?: PlanningPreferenceDecision;
  reply?: { content: string; planningPreferenceReview?: PlanningPreferenceReview };
};

export function reviewPlanningPreferences(input: {
  text: string;
  messages: ChatMessage[];
  preferences: PlanningPreferences;
  supplied: PlanningPreferences;
  memoryRevision: number;
  planId: string | null;
  researchMode?: ResearchMode;
}): ReviewResult {
  const { text, messages, preferences, supplied, memoryRevision } = input;
  const details = { ...planningDetailsFromHistory(messages.slice(-20), 'current'), ...supplied };
  const base: ReviewResult = { userText: text, details, researchMode: input.researchMode };
  const last = messages.at(-1);
  const pending = last?.role === 'assistant' ? last.planningPreferenceReview : undefined;
  const normalized = text.toLocaleLowerCase('en-GB').replace(/[.!?]+$/g, '').trim();
  const answer = pending ? planningPreferenceAnswer(text) : undefined;
  const profileText = fields(preferences);
  const decisions = messages.flatMap(message => message.planningPreferenceDecision?.memoryRevision === memoryRevision ? [message.planningPreferenceDecision] : []);
  const unreviewed: PlanningPreferences = {};
  for (const key of PLANNING_PREFERENCE_KEYS) {
    const value = preferences[key];
    if (!value) continue;
    const decision = decisions.findLast(item => item.values[key] === value);
    if (!details[key] && decision?.use) details[key] = value;
    if (!details[key] && !decision) unreviewed[key] = value;
  }

  const ask = (values: PlanningPreferences, requestText: string, researchMode?: ResearchMode): ReviewResult => ({
    ...base,
    reply: {
      content: `I have these shared preferences saved:\n\n${fields(values)}\n\nShould I use them ${researchMode ? 'for this research' : 'for this plan'}? Tell me if any have changed.`,
      planningPreferenceReview: { values, requestText, researchMode },
    },
  });

  if (pending && answer === 'decline') {
    return { ...base, decision: { values: pending.values, use: false, memoryRevision }, reply: { content: 'What details should I use for this plan instead?' } };
  }
  if (pending && (answer === 'approve' || Object.keys(supplied).length)) {
    const currentReview: PlanningPreferences = { ...unreviewed };
    for (const key of PLANNING_PREFERENCE_KEYS) {
      if (pending.values[key] && preferences[key]) currentReview[key] = preferences[key];
    }
    const request = pending.requestText ?? text;
    const researchMode = input.researchMode ?? pending.researchMode;
    if (answer === 'approve' && PLANNING_PREFERENCE_KEYS.every(key => currentReview[key] === pending.values[key])) {
      return { ...base, userText: request, researchMode, details: { ...currentReview, ...details }, decision: { values: currentReview, use: true, memoryRevision } };
    }
    for (const key of PLANNING_PREFERENCE_KEYS) {
      if (supplied[key] && supplied[key] !== preferences[key]) delete currentReview[key];
    }
    if (Object.keys(currentReview).length) return ask(currentReview, request, researchMode);
    if (Object.keys(supplied).length) return { ...base, userText: request, researchMode };
    return { ...base, reply: { content: 'The saved details have changed. What details should I use for this plan?' } };
  }

  if (profileText && /\b(?:what do you remember|what (?:are|is) (?:our|the saved) preferences|(?:see|find|have|get) (?:them|it|those|our preferences) (?:from|in) (?:your |the )?memory|saved preferences)\b/i.test(text)) {
    return { ...base, reply: { content: `Here’s what I have saved for planning:\n\n${profileText}\n\nI’ll check with you before using these details in a new plan.` } };
  }
  const greeting = /^(?:hi|hello|hey|thanks|thank you|ok|okay|merhaba|selam|teşekkürler)$/i.test(normalized);
  const planningRequest = !greeting && (input.planId || /\b(?:plan|suggest|recommend|research|find|book|where (?:can|should)|what (?:should|could) we do|restaurant|caf[eé]|hotel|venue|tatil|planla|öner)\b/i.test(text));
  if ((input.researchMode || planningRequest) && Object.keys(unreviewed).length) return ask(unreviewed, text, input.researchMode);
  return base;
}
