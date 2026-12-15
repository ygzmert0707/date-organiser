const MAX_NOTES = 16;
const MAX_NOTE_LENGTH = 180;

const normalizeText = (value: string) => value.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

/** Keeps only short, general preference notes suitable for later date planning. */
export function sanitizeDateMemoryNotes(value: unknown, sourceText?: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const source = typeof sourceText === 'string'
    ? sourceText.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-GB')
    : undefined;
  const notes: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const note = item.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!note || note.length > MAX_NOTE_LENGTH) continue;
    if (source !== undefined && !source.includes(note.toLocaleLowerCase('en-GB'))) continue;
    // Memory is for broad couple preferences, never personal/contact or credential data.
    if (/https?:\/\/|www\.|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i.test(note)) continue;
    if (/(?:\+?\d[\d ().-]{7,}\d)/.test(note)) continue;
    if (/(?:password|passcode|one[- ]time code|\botp\b|\bpin\b|api[_ -]?key|secret|token|\bssn\b|\bpassport\b|\baccount number\b)/i.test(note)) continue;
    if (/@[\w.-]{2,}/.test(note)) continue;
    const key = note.toLocaleLowerCase('en-GB').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    notes.push(note);
    if (notes.length >= MAX_NOTES) break;
  }
  return notes;
}

/** Extract only explicit, durable couple preferences from a plan-chat user turn. */
export function extractDateMemoryNotes(currentText: unknown, latestAssistantText?: unknown): string[] {
  if (typeof currentText !== 'string') return [];
  const text = normalizeText(currentText);
  if (!text || text.length > 3000) return [];
  const notes: string[] = [];

  // A one-word negative is meaningful only after an assistant asked solely about
  // food allergies or dietary restrictions. Never infer it from a compound ask.
  const answer = text.toLocaleLowerCase('en-GB').replace(/[.!?]+$/g, '').trim();
  const isNegativeAnswer = /^(?:no|nope|none|neither|not really|yok|hayır|hayir|hiçbiri|hicbiri|ikimizde yok|ikimiz için yok|ikimiz icin yok|none for either of us|neither of us)$/.test(answer);
  if (isNegativeAnswer && typeof latestAssistantText === 'string') {
    const question = normalizeText(latestAssistantText).toLocaleLowerCase('en-GB');
    const asksDietary = /\bdietary\s+(?:restrictions?|requirements?|needs?)\b/.test(question);
    const asksFoodAllergy = /\bfood\s+allerg(?:y|ies|en)\b/.test(question)
      || (/\ballerg(?:y|ies|en)\b/.test(question) && asksDietary);
    const onlyFoodNeeds = (asksFoodAllergy || asksDietary)
      && !/\b(?:access|mobility|budget|price|location|area|city|date|timing|transport|origin|duration|hotel|lodging)\b/.test(question)
      && !/\b(?:anything else|other needs|extra needs|all needs)\b/.test(question);
    if (onlyFoodNeeds) {
      const label = asksFoodAllergy ? 'No food allergies reported' : 'No dietary restrictions reported';
      notes.push(label);
    }
  }

  // Save only directly stated couple preferences or actionable food constraints.
  // The source excerpt is retained verbatim; diagnoses about one person are not
  // converted into a claim about both partners.
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    const lower = sentence.toLocaleLowerCase('en-GB');
    const explicitlyCoupleScoped = /\bwe\b|\bboth of us\b|\bfor both of us\b|\bfor us both\b/.test(lower);
    const enduringPreference = /\b(?:like|love|enjoy|prefer|usually choose|always choose|avoid|need|require)\b/.test(lower);
    const sharedMealConstraint = /\b(?:vegan|vegetarian|halal|kosher|gluten[- ]free|dairy[- ]free|nut[- ]free|peanut[- ]free|shellfish[- ]free)\b/.test(lower)
      && /\b(?:we|both of us|for both of us|for us both)\b/.test(lower);
    const explicitSharedAllergy = /\bwe\b.{0,80}\ballerg(?:y|ies|en|ic)\b/.test(lower);
    if (!explicitlyCoupleScoped || (!enduringPreference && !sharedMealConstraint && !explicitSharedAllergy)) continue;
    if (/\b(?:i am|i'm|i have|my diagnosis|my condition)\b/.test(lower)) continue;
    if (/\b(?:budget|£\s?\d|\$\s?\d|€\s?\d|tonight|this week|next week|on \w+day)\b/.test(lower)) continue;
    if (sentence.length <= MAX_NOTE_LENGTH) notes.push(sentence);
  }
  return sanitizeDateMemoryNotes(notes);
}

export function stripDateMemoryMetadata<T extends Record<string, unknown>>(message: T): Omit<T, 'memoryNotes'> {
  const { memoryNotes: _memoryNotes, ...renderable } = message;
  return renderable;
}
