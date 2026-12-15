import OpenAI from 'openai';
import { z } from 'zod';
import { CATEGORIES, type ChatMessage, type DateCard, type DateCardSource, type Idea, type Plan, type ResearchMode, type Suggestion, type Workspace } from './domain';
import { addDays, getJointAvailability, getOccupiedPlanDates, getTonightSavedSuggestion, selectSuggestedDate, evaluateSuggestedDate, isSuggestedWindowAvailable } from './rules';
import { explicitDateScale, extractDurationDays, getDateSizeOptions, normalizeDateScale, type DateScale } from './date-scale';
import { normalizeIdeaTitle } from './idea-title';
import { isPlanningPreferenceNote, type PlanningPreferences } from './planning-preferences';

const DEFAULT_FAST_MODEL = 'gpt-6-luna';
const DEFAULT_RESEARCH_MODEL = 'gpt-6.1-terra';

const activityMemory = (workspace: Workspace) => (workspace.dateMemory ?? []).filter(note => !isPlanningPreferenceNote(note));

// Use the concise, natural voice only for generated prose, not structured metadata.
const NATURAL_VOICE = 'Write warm, plain English in complete sentences. Use concrete, relevant details and preserve supplied facts and original quotes. Avoid stock openers, hype, and generic sign-offs.';
const COMPACT_VOICE = 'Lead with the answer or first useful action. Cut filler and repeated points while keeping facts the reader needs.';

export type AiOptions = {
  getApiKey: () => string | undefined | Promise<string | undefined>;
  hasApiKey?: () => boolean;
  fastModel?: string;
  researchModel?: string;
};

export type AiService = ReturnType<typeof createAi>;

export class AIServiceError extends Error {
  constructor(public readonly code: 'AI_CONFIG_MISSING' | 'AI_REFUSED' | 'AI_INCOMPLETE' | 'AI_INVALID_OUTPUT' | 'AI_PLAN_REQUIRED' | 'AI_RESEARCH_ASYNC_REQUIRED', message: string) {
    super(message);
    this.name = 'AIServiceError';
  }
}

const openAiBillingCodes = new Set([
  'api_key_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'organization_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
  'credit_balance_exhausted',
  'insufficient_quota',
]);

export function isOpenAiBillingError(error: unknown): boolean {
  return error instanceof OpenAI.APIError && error.status === 429
    && (openAiBillingCodes.has(error.code ?? '') || error.type === 'insufficient_quota');
}

const CategorySchema = z.enum(CATEGORIES);
const ScaleSchema = z.enum(['small', 'medium', 'large']);
const ClassificationSchema = z.object({
  scale: ScaleSchema.optional(),
  category: CategorySchema,
  leadDays: z.number().int().min(0).max(365),
  durationDays: z.number().int().min(1).max(30),
  months: z.array(z.number().int().min(1).max(12)).max(12),
}).strict();

const ChatOutputSchema = z.object({
  content: z.string().min(1).max(9000),
  decision: z.object({
    title: z.string().min(1).max(160),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    notes: z.string().max(1000).nullable(),
    scale: ScaleSchema.nullable().optional(),
    durationDays: z.number().int().min(1).max(31).nullable().optional(),
  }).strict().nullable(),
  sources: z.array(z.object({ title: z.string().min(1), url: z.string().url() }).strict()).max(8),
  missingQuestions: z.array(z.string().min(1).max(300)).max(6),
  researched: z.boolean(),
}).strict();

// Older background research responses may not contain this field, so parsing
// accepts it as optional even though new plan-chat requests require it.
const PlanChatOutputSchema = ChatOutputSchema.extend({ planningReady: z.boolean().optional() }).strict();

const OrdinaryChatOutputSchema = ChatOutputSchema.extend({
  memoryNotes: z.array(z.string().min(1).max(180)).max(3),
  newSuggestion: z.object({ title: z.string().min(1).max(120), detail: z.string().min(1).max(500), scale: ScaleSchema.nullable().optional(), durationDays: z.number().int().min(1).max(31).nullable().optional(), dateOpen: z.boolean().optional() }).strict().nullable(),
}).strict();

const TonightSchema = z.object({
  title: z.string().min(1).max(120),
  detail: z.string().min(1).max(500),
}).strict();

const InspiredSuggestionSchema = TonightSchema.extend({ scale: ScaleSchema.optional(), durationDays: z.number().int().min(1).max(31).optional() });

const cardAnswers = { what: z.string().trim().min(1).max(360), fit: z.string().trim().min(1).max(360), start: z.string().trim().min(1).max(360) };
const SavedCardsSchema = z.object({ cards: z.array(z.object(cardAnswers).strict()).max(2) }).strict();
const NewCardsSchema = z.object({ cards: z.array(z.object({ title: z.string().trim().min(1).max(120), category: CategorySchema, scale: ScaleSchema.optional(), durationDays: z.number().int().min(1).max(31).optional(), ...cardAnswers }).strict()).min(1).max(2) }).strict();
const cardTextProperties = Object.fromEntries(['what', 'fit', 'start'].map(key => [key, { type: 'string', minLength: 1, maxLength: 360 }]));
function cardJsonSchema(source: DateCardSource, count: 1 | 2, requiredCount = 1) {
  const properties = source === 'saved' ? cardTextProperties : { title: { type: 'string', minLength: 1, maxLength: 120 }, category: { type: 'string', enum: [...CATEGORIES] }, scale: { type: 'string', enum: ['small', 'medium', 'large'] }, durationDays: { type: 'integer', minimum: 1, maximum: 31 }, ...cardTextProperties };
  return { type: 'object', additionalProperties: false, properties: { cards: { type: 'array', minItems: requiredCount, maxItems: count, items: { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) } } }, required: ['cards'] };
}

const classificationJsonSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    category: { type: 'string', enum: [...CATEGORIES] },
    scale: { type: 'string', enum: ['small', 'medium', 'large'] },
    leadDays: { type: 'integer', minimum: 0, maximum: 365 },
    durationDays: { type: 'integer', minimum: 1, maximum: 30 },
    months: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 12 }, maxItems: 12 },
  },
  required: ['category', 'scale', 'leadDays', 'durationDays', 'months'],
} as const;

const chatJsonSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    content: { type: 'string', maxLength: 9000 },
    decision: {
      anyOf: [
        { type: 'null' },
        { type: 'object', additionalProperties: false, properties: {
          title: { type: 'string' }, date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, notes: { anyOf: [{ type: 'string' }, { type: 'null' }] }, scale: { anyOf: [{ type: 'string', enum: ['small', 'medium', 'large'] }, { type: 'null' }] }, durationDays: { anyOf: [{ type: 'integer', minimum: 1, maximum: 31 }, { type: 'null' }] },
        }, required: ['title', 'date', 'notes', 'scale', 'durationDays'] },
      ],
    },
    sources: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { title: { type: 'string' }, url: { type: 'string' } }, required: ['title', 'url'] } },
    missingQuestions: { type: 'array', items: { type: 'string' }, maxItems: 6 },
    researched: { type: 'boolean' },
  },
  required: ['content', 'decision', 'sources', 'missingQuestions', 'researched'],
} as const;

const ordinaryChatJsonSchema = {
  ...chatJsonSchema,
  properties: {
    ...chatJsonSchema.properties,
    memoryNotes: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 180 }, maxItems: 3 },
    newSuggestion: { anyOf: [
      { type: 'null' },
      { type: 'object', additionalProperties: false, properties: { title: { type: 'string', minLength: 1, maxLength: 120 }, detail: { type: 'string', minLength: 1, maxLength: 500 }, scale: { anyOf: [{ type: 'string', enum: ['small', 'medium', 'large'] }, { type: 'null' }] }, durationDays: { anyOf: [{ type: 'integer', minimum: 1, maximum: 31 }, { type: 'null' }] }, dateOpen: { type: 'boolean' } }, required: ['title', 'detail', 'scale', 'durationDays', 'dateOpen'] },
    ] },
  },
  required: [...chatJsonSchema.required, 'memoryNotes', 'newSuggestion'],
} as const;

const planChatJsonSchema = {
  ...chatJsonSchema,
  properties: {
    ...chatJsonSchema.properties,
    planningReady: { type: 'boolean' },
  },
  required: [...chatJsonSchema.required, 'planningReady'],
} as const;

const tonightJsonSchema = {
  type: 'object', additionalProperties: false,
  properties: { title: { type: 'string' }, detail: { type: 'string' } },
  required: ['title', 'detail'],
} as const;

function getText(response: OpenAI.Responses.Response): string {
  if (response.status === 'incomplete' || response.incomplete_details?.reason) {
    throw new AIServiceError('AI_INCOMPLETE', 'The AI response ended before it was complete.');
  }
  if (response.output.some((item) => item.type === 'message' && item.content.some((part) => part.type === 'refusal'))) {
    throw new AIServiceError('AI_REFUSED', 'The AI could not complete this request.');
  }
  const text = response.output_text?.trim();
  if (!text) throw new AIServiceError('AI_INVALID_OUTPUT', 'The AI returned no usable response.');
  return text;
}

function parseOutput<T>(schema: z.ZodType<T>, response: OpenAI.Responses.Response): T {
  try {
    return schema.parse(JSON.parse(getText(response)));
  } catch (error) {
    if (error instanceof AIServiceError) throw error;
    throw new AIServiceError('AI_INVALID_OUTPUT', 'The AI returned an invalid response.');
  }
}

function extractSources(response: OpenAI.Responses.Response) {
  const annotations: { title: string; url: string }[] = [];
  for (const item of response.output) {
    if (item.type !== 'message') continue;
    for (const part of item.content) {
      if (part.type !== 'output_text') continue;
      for (const annotation of part.annotations) {
        if (annotation.type === 'url_citation' && annotation.url) {
          try {
            const url = new URL(annotation.url);
            if (url.protocol === 'https:' || url.protocol === 'http:') {
              annotations.push({ title: annotation.title || annotation.url, url: annotation.url });
            }
          } catch { /* Ignore malformed citation metadata. */ }
        }
      }
    }
  }
  return annotations.filter((source, index) => annotations.findIndex((item) => item.url === source.url) === index).slice(0, 8);
}

function assertNewSuggestionTitle(workspace: Workspace, title: string): void {
  const normalize = (value: string) => value.trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const existing = [
    ...workspace.ideas.map((idea) => idea.title),
    ...workspace.plans.map((plan) => plan.title),
    ...(workspace.suggestion ? [workspace.suggestion.title] : []),
    ...(workspace.previousSuggestions ?? []).map((suggestion) => suggestion.title),
  ];
  if (!normalize(title) || existing.some((value) => normalize(value) === normalize(title))) {
    throw new AIServiceError('AI_INVALID_OUTPUT', 'The AI returned an existing date idea. Please try again.');
  }
}

function planFor(workspace: Workspace, planId: string): Plan {
  const plan = workspace.plans.find((item) => item.id === planId);
  if (!plan) throw new AIServiceError('AI_PLAN_REQUIRED', 'This chat must be attached to an existing plan.');
  return plan;
}

const MAX_CHAT_AVAILABILITY_DATES = 40;

function isCalendarDate(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const dateChoiceRequest = /^(?:(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:pick|choose|suggest|find)\s+(?:a\s+|the\s+|another\s+)?(?:(?:new|different|another|good|suitable)\s+)?(?:day|date)(?:\s+for us)?|(?:bize\s+)?(?:(?:başka|yeni|uygun)\s+)?(?:bir\s+)?gün\s+(?:seç|öner)(?:er misin|ebilir misin)?)[.!?]*$/iu;
const differentDateRequest = /\b(?:another|different|new)\s+(?:day|date)\b|(?:başka|yeni)\s+(?:bir\s+)?gün/iu;

function scopeFromChat(input: PlanChatInput, plan: Plan | null) {
  const texts = [input.userText, ...input.messages.filter(message => message.role === 'user' && message.planId === input.planId).slice(-8).reverse().map(message => message.content)];
  const explicitScale = texts.map(explicitDateScale).find(Boolean);
  const duration = texts.map(text => extractDurationDays(text) ?? (extractChatDateRange(text, input.workspace.today).length || undefined)).find(Boolean);
  const linked = input.workspace.ideas.find(idea => idea.id === plan?.ideaId);
  return { scale: explicitScale ?? plan?.scale ?? linked?.scale, duration: duration ?? plan?.durationDays ?? linked?.durationDays, linked };
}

function recommendedChatDate(input: PlanChatInput, plan: Plan | null) {
  const { workspace, userText, messages } = input;
  const { linked, scale, duration } = scopeFromChat(input, plan);
  const excludedDates: string[] = [];
  if (differentDateRequest.test(userText)) {
    if (plan?.date) excludedDates.push(plan.date);
    const latest = messages.filter(message => message.role === 'assistant' && message.planId === input.planId).at(-1)?.content;
    if (latest) {
      const names = new Intl.DateTimeFormat('en-GB', { month: 'long', timeZone: 'UTC' });
      for (const date of new Set(workspace.members[0]?.availableDates ?? [])) {
        if (!isCalendarDate(date)) continue;
        const month = names.format(new Date(date + 'T00:00:00Z'));
        const day = Number(date.slice(8, 10));
        const spokenDate = new RegExp(`\\b(?:${month}\\s+${day}(?:st|nd|rd|th)?|${day}(?:st|nd|rd|th)?\\s+${month})\\b`, 'i');
        if (latest.includes(date) || spokenDate.test(latest)) excludedDates.push(date);
      }
    }
  }
  const requirements = linked || scale || duration ? { leadDays: linked?.leadDays ?? 0, durationDays: duration ?? 1, months: linked?.months ?? [], scale } : undefined;
  return evaluateSuggestedDate(workspace, requirements, { excludedPlanId: plan?.id, excludedDates, allowSingleDayLarge: duration === 1 });
}

/** Expand a compact explicit range without claiming dates outside the calendar horizon are known. */
export function extractChatDateRange(text: string, today: string): string[] {
  const iso = text.match(/\b(\d{4}-\d{2}-\d{2})\s*(?:–|—|to|-)\s*(\d{4}-\d{2}-\d{2})\b/i);
  let start = iso?.[1], end = iso?.[2];
  if (!start || !end) {
    const monthNames: Record<string, number> = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12, ocak: 1, şubat: 2, subat: 2, mart: 3, nisan: 4, mayıs: 5, mayis: 5, haziran: 6, temmuz: 7, ağustos: 8, agustos: 8, eylül: 9, eylul: 9, ekim: 10, kasım: 11, kasim: 11, aralık: 12, aralik: 12 };
    const match = text.toLocaleLowerCase().match(/(?:^|\s)(\d{1,2})\s*(?:–|—|-)\s*(\d{1,2})\s+([a-zçğıöşü]+)(?:\s+(\d{4}))?(?=$|[\s,.!?])/u);
    if (!match || !monthNames[match[3]] || !isCalendarDate(today)) return [];
    const month = monthNames[match[3]];
    let year = match[4] ? Number(match[4]) : Number(today.slice(0, 4));
    const format = (day: number) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (!match[4] && format(Number(match[2])) < today) year += 1;
    start = format(Number(match[1])); end = format(Number(match[2]));
  }
  if (!isCalendarDate(start) || !isCalendarDate(end)) return [];
  const days = (Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86400000;
  if (!Number.isInteger(days) || days < 0 || days > 30) return [];
  return Array.from({ length: days + 1 }, (_, i) => new Date(Date.parse(start + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
}

/** A small, identity-free summary of the dates the couple actually marked free. */
export function buildChatAvailabilityContext(workspace: Workspace, userText = '', planDate: string | null = null) {
  const hasBothCalendars = workspace.members.length === 2;
  const validHorizons = workspace.members.map((member) => member.knownThrough);
  const mutuallyKnownThrough = hasBothCalendars
    && validHorizons.every(isCalendarDate)
    ? validHorizons.sort()[0]
    : null;
  const sharedDates = hasBothCalendars
    ? [...new Set(workspace.members[0].availableDates.filter((date) =>
      isCalendarDate(date)
      && date > workspace.today
      && workspace.members.every((member) => member.availableDates.includes(date)),
    ))].sort()
    : [];
  const explicitlyMentioned = new Set([planDate, ...(userText.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [])]
    .filter((date): date is string => isCalendarDate(date) && date > workspace.today)
    .slice(0, 12));
  const range = extractChatDateRange(userText, workspace.today);
  const prioritized = sharedDates.filter((date) => explicitlyMentioned.has(date));
  const nearby = sharedDates.filter((date) => !explicitlyMentioned.has(date));
  const jointlyAvailableDates = [...prioritized, ...nearby]
    .slice(0, MAX_CHAT_AVAILABILITY_DATES)
    .sort();

  return {
    mutuallyKnownThrough: mutuallyKnownThrough && mutuallyKnownThrough >= workspace.today
      ? mutuallyKnownThrough
      : null,
    jointlyAvailableDates,
    jointlyAvailableDatesComplete: sharedDates.length <= MAX_CHAT_AVAILABILITY_DATES,
    ...(range.length ? { requestedRange: range.map(date => ({ date, ...(hasBothCalendars ? getJointAvailability(workspace, date) : { known: false, available: false }) })) } : {}),
    requestedDates: [...explicitlyMentioned].map((date) => ({
      date,
      ...(hasBothCalendars ? getJointAvailability(workspace, date) : { known: false, available: false }),
    })),
  };
}

export function isTonightRequest(text: string): boolean {
  const normalized = text
    .trim()
    .replace(/^(?:hey|hi|please)[,!. ]+/i, '')
    .replace(/[?!.,;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('en-GB');
  return /^(?:what\s+(?:should|can)\s+we\s+do\s+(?:tonight|this\s+evening)(?:\s+together)?|any\s+(?:quick\s+)?ideas\s+for\s+tonight|tonight\s+date\s+idea|bu\s+akşam\s+(?:birlikte\s+)?ne\s+(?:yapalım|yapabiliriz)|bu\s+aksam\s+(?:birlikte\s+)?ne\s+(?:yapalım|yapabiliriz)|bu\s+akşam\s+için\s+(?:ne\s+yapalım|bir\s+önerin\s+var\s+mı)|bu\s+aksam\s+icin\s+(?:ne\s+yapalim|bir\s+onerin\s+var\s+mi))$/i.test(normalized);
}

export type PlanChatResult = {
  content: string;
  model?: string;
  suggestion?: Suggestion;
  memoryNotes?: string[];
  newSuggestion?: { title: string; detail: string; scale?: DateScale; durationDays?: number; dateOpen?: boolean; fixedStart?: string };
  decision?: { title: string; date: string | null; notes?: string; scale?: DateScale; durationDays?: number };
  sources?: { title: string; url: string }[];
  missingQuestions?: string[];
  planningReady?: boolean;
  researched?: boolean;
};

export type PlanChatInput = {
  workspace: Workspace;
  planId: string | null;
  messages: ChatMessage[];
  userText: string;
  planningDetails?: PlanningPreferences;
};

export type PlanChatReplyInput = PlanChatInput & { research?: boolean };
export type ResearchPlanChatInput = PlanChatInput & { planId: string; researchMode?: ResearchMode };

const STANDARD_RESEARCH_TIER = 'default';
const FLEX_RESEARCH_TIER = 'flex';
const NORMAL_RESEARCH_MAX_OUTPUT_TOKENS = 3_200;
const DEEP_RESEARCH_MAX_OUTPUT_TOKENS = 6_000;
type ResearchRequestSettings = {
  reasoningEffort: 'medium' | 'high';
  serviceTier: 'default' | 'flex';
  maxOutputTokens: number;
  searchContextSize: 'low' | 'medium';
  maxToolCalls: 2 | 4;
};
type ResearchMetadata = { model?: string; reasoningEffort?: string; serviceTier?: string };
type ResearchPoll =
  | ({ status: 'pending'; providerStatus: 'queued' | 'in_progress' } & ResearchMetadata)
  | { status: 'complete'; reply: PlanChatResult }
  | { status: 'cancelled' | 'failed' };

function responseResearchMetadata(response: OpenAI.Responses.Response): ResearchMetadata {
  return {
    ...(response.model ? { model: response.model } : {}),
    ...(response.reasoning?.effort ? { reasoningEffort: response.reasoning.effort } : {}),
    ...(response.service_tier ? { serviceTier: response.service_tier } : {}),
  };
}

function getResearchRequestSettings(input: ResearchPlanChatInput): ResearchRequestSettings {
  const scope = input.userText.toLocaleLowerCase('en-GB');
  const asksForTravelPlan = /\b(?:plan|research|find|suggest|recommend|organise|organize|itinerary|help us plan|looking for|planla|planlayalım|araştır|bul|düzenle|rota)\b/.test(scope)
    || /(?:^|[^\p{L}\p{N}])(?:öner)(?:[^\p{L}\p{N}]|$)/u.test(scope);
  const mentionsTravel = /\b(?:trip|holiday|vacation|travel|itinerary|hotel|stay|away|tatil|gezi|seyahat|konaklama|otel|yolculuk)\b/.test(scope);
  const plan = planFor(input.workspace, input.planId);
  const linked = input.workspace.ideas.find(idea => idea.id === plan.ideaId);
  const planScope = `${plan.title} ${plan.notes}`.toLocaleLowerCase('en-GB');
  const durationScope = `${scope} ${asksForTravelPlan && mentionsTravel ? planScope : ''}`;
  const hasMultiDayDuration = /\b(?:overnight|multi[- ]day|[2-9]\s*-?\s*(?:days?|nights?)|(?:two|three|four|five|six|seven)\s*-?\s*(?:days?|nights?)|one\s+night|[2-9]\s*(?:gün|gece)|bir\s+gece|birden\s+fazla\s+gün)\b/.test(durationScope)
    || /(?:^|[^\p{L}\p{N}])(?:iki|üç|uc|dört|dort|beş|bes|altı|alti|yedi)\s*(?:gün|gece)(?:[^\p{L}\p{N}]|$)/u.test(durationScope);
  const asksForWholePlan = /\b(?:itinerary|whole (?:thing|plan|trip)|full (?:plan|itinerary)|plan (?:it|everything|this|our date)|tam plan|her şeyi|baştan sona|planla)\b/u.test(scope);
  const broad = asksForWholePlan || (asksForTravelPlan && mentionsTravel);
  const deep = broad && (hasMultiDayDuration || (plan.scale ?? linked?.scale) === 'large' || (plan.durationDays ?? linked?.durationDays ?? 1) > 1);
  const researchMode = input.researchMode ?? 'standard';

  return {
    reasoningEffort: deep ? 'high' : 'medium',
    serviceTier: researchMode === 'flex' ? FLEX_RESEARCH_TIER : STANDARD_RESEARCH_TIER,
    maxOutputTokens: deep ? DEEP_RESEARCH_MAX_OUTPUT_TOKENS : NORMAL_RESEARCH_MAX_OUTPUT_TOKENS,
    searchContextSize: deep ? 'medium' : 'low',
    maxToolCalls: deep ? 4 : 2,
  };
}

export function createAi(options: AiOptions) {
  const fastModel = options.fastModel || DEFAULT_FAST_MODEL;
  const researchModel = options.researchModel || DEFAULT_RESEARCH_MODEL;
  const hasOpenAiKey = () => options.hasApiKey
    ? options.hasApiKey()
    : (() => {
      const value = options.getApiKey();
      return typeof value === 'string' && Boolean(value);
    })();

  async function getClient(): Promise<OpenAI> {
    const apiKey = await options.getApiKey();
    if (!apiKey) throw new AIServiceError('AI_CONFIG_MISSING', 'AI is not configured.');
    return new OpenAI({ apiKey, maxRetries: 1, timeout: 30_000 });
  }

  async function generateDateCards(workspace: Workspace, source: DateCardSource, seenTitles: string[], count: 1 | 2 = 2, retry = false): Promise<DateCard[]> {
    const seen = new Set(seenTitles.map(normalizeIdeaTitle));
    const livePlans = workspace.plans.filter(plan => !plan.done);
    const plannedIds = new Set(livePlans.map(plan => plan.ideaId).filter(Boolean));
    const plannedTitles = new Set(livePlans.map(plan => normalizeIdeaTitle(plan.title)));
    const chosen = source === 'saved' ? workspace.ideas
      .filter(idea => {
        const title = normalizeIdeaTitle(idea.title);
        return !seen.has(title) && !plannedIds.has(idea.id) && !plannedTitles.has(title);
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, count) : [];
    if (source === 'saved' && !chosen.length) return [];
    const requestedCount = source === 'saved' ? (chosen.length === 1 ? 1 : 2) : count;
    const rotation: DateScale[] = ['large', 'small', 'medium'];
    const previousSize = workspace.dateDeck?.cards.filter(card => !card.ideaId && card.scale).at(-1)?.scale;
    const start = previousSize ? (rotation.indexOf(previousSize) + 1) % rotation.length : 0;
    const requestedSizes = Array.from({ length: requestedCount }, (_, index) => rotation[(start + index) % rotation.length]);

    const context = {
      preferences: (workspace.ideaPreferences ?? []).slice(0, 8).map(value => value.slice(0, 180)),
      memory: activityMemory(workspace).slice(0, 12).map(value => value.slice(0, 180)),
      ...(source === 'saved' ? { selectedIdeas: chosen.map(idea => ({ title: idea.title.slice(0, 160), notes: idea.notes.slice(0, 300), category: idea.category, scale: idea.scale, durationDays: idea.durationDays })) } : {
        savedIdeas: workspace.ideas.slice(-36).map(idea => ({ title: idea.title.slice(0, 160), category: idea.category })),
        decisions: livePlans.slice(-20).map(plan => plan.title.slice(0, 160)),
        recentlySeen: seenTitles.slice(-24).map(title => title.slice(0, 160)), requestedSizes,
      }),
    };
    const client = await getClient();
    const response = await client.responses.create({
      model: fastModel, service_tier: 'default', reasoning: { effort: source === 'saved' || retry ? 'high' : 'xhigh' },
      // This ceiling includes both reasoning and the card text.
      max_output_tokens: retry ? 4000 : source === 'saved' ? 3000 : 5000, store: false,
      text: { format: { type: 'json_schema', name: 'date_cards', strict: true, schema: cardJsonSchema(source, requestedCount, source === 'saved' ? requestedCount : 1) } },
      input: [
        { role: 'system', content: [source === 'saved'
          ? 'Write one card for each selected saved idea, in the same order. Return only what, fit and start for each. Explain the activity, why it may suit the couple, and one concrete first step. Respect the supplied idea and notes; do not invent preferences or claim verified details. Write concise English.'
          : `Create ${count === 1 ? 'one specific, useful date idea' : 'two specific, useful, distinct date ideas'} guided by the couple’s broad preferences. Follow requestedSizes in order: choose an activity that naturally fits each requested size, not the same small activity relabelled. For large suggest a concrete substantial overnight or multi-day plan, such as a weekend visiting York if it fits; do not claim it is booked or verified. Small is simple and local; medium is a more involved outing. Use a specific activity and place when appropriate without inventing facts about the couple. Include estimated whole durationDays (one night spans two days). Avoid ideas substantially similar to saved ideas, decisions, or recently seen titles. For each give a concise title, category, what the activity involves, why it may fit, and a concrete first step. Do not invent preferences or claim verified venue details. Write concise English.`,
          NATURAL_VOICE].join('\n') },
        { role: 'user', content: JSON.stringify(context) },
      ],
    }, { maxRetries: 0 });
    if (response.status === 'incomplete') {
      console.warn('Date Cards response incomplete', {
        source, retry, count: requestedCount,
        reason: response.incomplete_details?.reason,
        outputTokens: response.usage?.output_tokens,
        reasoningTokens: response.usage?.output_tokens_details?.reasoning_tokens,
      });
    }
    if (source === 'saved') {
      const parsed = parseOutput(SavedCardsSchema, response);
      if (parsed.cards.length !== chosen.length) throw new AIServiceError('AI_INVALID_OUTPUT', 'The AI returned an incomplete set of date cards.');
      return parsed.cards.map((card, index) => ({ id: globalThis.crypto.randomUUID(), title: chosen[index].title, category: chosen[index].category, ideaId: chosen[index].id, scale: chosen[index].scale, durationDays: chosen[index].durationDays, ...card, model: response.model || fastModel }));
    }
    const parsed = parseOutput(NewCardsSchema, response);
    const forbidden = new Set([...workspace.ideas.map(idea => idea.title), ...workspace.plans.map(plan => plan.title), ...seenTitles].map(normalizeIdeaTitle));
    const cards = parsed.cards.flatMap((card, index) => {
      const key = normalizeIdeaTitle(card.title);
      if (!key || forbidden.has(key)) return [];
      forbidden.add(key);
      const scale = normalizeDateScale(card.title, card.what, card.scale);
      if (card.scale && (scale !== requestedSizes[index] || !getDateSizeOptions(card.title, card.what, card.scale).includes(card.scale))) {
        throw new AIServiceError('AI_INVALID_OUTPUT', 'The AI returned a date idea with a different scope. Please retry.');
      }
      return [{ id: globalThis.crypto.randomUUID(), ideaId: null, ...card, scale, durationDays: scale === 'large' ? card.durationDays : 1, model: response.model || fastModel }];
    });
    if (!cards.length) throw new AIServiceError('AI_INVALID_OUTPUT', 'The AI returned duplicate date ideas. Please try again.');
    return cards.slice(0, count);
  }

  async function classifyIdea(input: Pick<Idea, 'title' | 'notes'>): Promise<Pick<Idea, 'category' | 'leadDays' | 'durationDays' | 'months' | 'scale'>> {
    const client = await getClient();
    const response = await client.responses.create({
      model: fastModel,
      service_tier: 'default',
      reasoning: { effort: 'low' },
      max_output_tokens: 160,
      store: false,
      text: { format: { type: 'json_schema', name: 'idea_classification', strict: true, schema: classificationJsonSchema } },
      input: [
        { role: 'system', content: 'Classify a date idea from its original title and notes, which may be written in English or Turkish. Choose one category from the supplied English category list by the primary activity: Food when cooking or dining is the purpose (including at home), Travel when travel or a stay is the purpose, and At home only when the setting is central and no more specific category fits. Infer the selected scale from the actual activity, preparation, locality, cost and duration rather than category: small is simple and local, medium is more involved or a day outing, large is substantial or overnight. A requested size must fit the described activity; do not call making pizza large merely because the user says large. A concert can vary by venue and travel, while a holiday is substantial. Estimate leadDays separately from durationDays. Use leadDays 0 only when it can be done the same day with ordinary supplies, no advance booking, and no substantial travel; use a positive estimate when meaningful preparation, booking, or travel is needed. Follow any stated lead time. durationDays is the activity length in whole days; one evening is 1. Use months only when explicitly stated or clearly required by the activity, otherwise return []. Example: “Evde film gecesi” is typically leadDays 0, durationDays 1, months []; a four-day Arctic holiday requiring bookings has positive leadDays and durationDays 4, with months only if the notes or defined activity establish a season. These are typical estimates, not additional facts. Do not invent venue details or restrictions. Output only the requested structured fields.' },
        { role: 'user', content: JSON.stringify({ title: input.title, notes: input.notes }) },
      ],
    });
    const parsed = parseOutput(ClassificationSchema, response);
    const text = `${input.title} ${input.notes}`;
    const explicitScale = explicitDateScale(text);
    const scale = normalizeDateScale(input.title, input.notes, explicitScale ?? parsed.scale);
    return { ...parsed, scale, durationDays: scale === 'large' ? parsed.durationDays : 1 };
  }

function makePlanChatRequest(input: PlanChatInput, requestResearch: boolean): OpenAI.Responses.ResponseCreateParamsNonStreaming {
  if (requestResearch && !input.planId) throw new AIServiceError('AI_PLAN_REQUIRED', 'Research requires an existing plan chat.');
  const researchSettings = requestResearch ? getResearchRequestSettings(input as ResearchPlanChatInput) : null;
  const plan = input.planId ? planFor(input.workspace, input.planId) : null;
  const scopedMessages = input.messages.filter(message => message.planId === input.planId && !message.planningPreferenceReview).slice(-8);
  const scheduledDates = getOccupiedPlanDates(input.workspace, plan?.id);
  const recommendation = recommendedChatDate(input, plan);
  const scope = scopeFromChat(input, plan);
  const system = [
    'You are a helpful English-language date planning assistant for a couple. The user may write in English or Turkish, but always answer in English. If quoting a user-authored idea or note, preserve its original wording. This is research and discussion only: never book, purchase, reserve, contact anyone, or claim you took an action.',
    'Each particular idea has naturally supported sizes determined by its actual activity, place, travel, cost and duration; category alone does not decide. Making pizza or playing Minecraft is small; a European holiday is large; a concert could be small, medium or large depending on the full plan. Distinguish supported sizes from the currently selected size. Never relabel a fixed-scope activity to fit a requested size: propose an actually different scope or explain the mismatch. When the user changes scope, adapt the substance and planning detail accordingly, remembering the existing facts. Only large plans need multi-day duration controls. For small give a concise practical suggestion; for medium give a short itinerary; for large consider overnight or multi-day plans. Ask about size only when genuinely ambiguous and useful. Research only when explicitly requested. Do not invent venue details. Keep exact dates open unless asked to choose. Set newSuggestion.dateOpen true when the user wants flexible dates or the duration of a large plan is unknown.',
    'For ordinary chat, the newest explicit user constraints (including budget, duration, indoor/outdoor preference, and location) and relevant recent context take priority over saved tastes. When asked what to do without specifying a number, give one specific recommendation with a practical first step. Prefer a saved idea that fits. Otherwise adapt one saved theme. Avoid follow-up questions for simple, no-prep recommendations.',
    ...(!requestResearch && !plan ? [
      'Extract up to three durable dating preferences explicitly stated in currentMessage alone into memoryNotes. Each item must be a verbatim contiguous clause or excerpt copied from currentMessage, in its original language, at most 180 characters, with no paraphrase. Include concrete corrections exactly as stated. Never infer preferences from assistant suggestions or prior messages; exclude one-off dates, temporary budgets, guesses, sensitive information and private identifiers. Never turn a scoped reply such as “no extra needs” into an enduring preference or a medical claim; only record a dietary/allergy absence when the current user turn itself explicitly states that fact. Return [] if none. When asked what you remember, answer from the explicitly saved dateMemory.',
      'When the user explicitly asks for a new date idea they have not saved, use saved ideas, memory and conversation to avoid duplicates. If essential preferences are missing, ask at most two focused questions together in one turn. Prefer questions about lasting tastes if they would also help future dates. If the user has already answered, is unsure, or says to choose for them (for example “bilmiyorum”, “fark etmez”, “sen seç”, or “you decide”), offer one new practical idea without further questions unless the user explicitly requested a list. Let the most recent explicit preference override older notes. Put the chosen title and actionable detail in newSuggestion, or return null while asking questions. Never claim live venue availability, prices or opening hours.',
    ] : []),
    'For a same-evening recommendation, use the supplied leadDays and durationDays for saved ideas. A suitable idea has leadDays 0 and durationDays 1. Exclude activities that depend on advance bookings, substantial travel, or specialist supplies. Do not claim to have checked current opening hours, weather, prices, or availability unless you have a source for that claim.',
    'Before research, collect only missing essential facts using the attached plan facts and scoped messages. For a short date, ask only for the date or timing, location, budget, and necessary dietary or access needs if they are not already clear. For overnight or longer travel, also establish the origin, dates or duration, budget, transport constraints, and lodging needs. Do not ask again for facts already supplied. If an essential fact is missing, ask concise questions and do not search yet.',
    'Confirmed planningDetails contains location, budget, access or dietary details given in this conversation or approved by the couple to use here. Treat those fields as already answered. When the user supplies a different value for this outing, use that value. Other saved memory describes activity tastes. Do not infer planning defaults from activity memories, earlier assistant suggestions, or other plans. The app asks for confirmation before supplying saved defaults.',
    requestResearch
      ? 'The user explicitly requested current research in an attached plan chat. Once essential details are present, return one coherent, tailored plan. For overnight travel, choose a specific real hotel and give transport legs, an hour-by-hour/day-by-day itinerary, activities, and reservations that depend on the stay. For a date out or dinner, recommend a specific real restaurant when wanted, with address or neighbourhood, a realistic schedule, a nearby activity, and transport. Fit recommendations to stated budget, dietary needs, and preferences. Verify important options, source-supported costs, and availability separately; do not invent prices, opening hours, or availability. Mark estimates and assumptions clearly, list useful booking links from sources, and give actionable first steps. Cite factual claims with source URLs. Search only with relevant public trip constraints; never put personal names, email addresses, phone numbers, or private home addresses in a search query. Never book, reserve, or contact anyone.'
      : 'This ordinary chat has no web search. Do not search or present unverified information as current research. Never book, purchase, or contact anyone.',
    ...(!requestResearch ? [plan
      ? 'When asked to find a particular real-world place or verify current details such as opening hours, prices, menus or availability, explicitly tell the couple to turn on Add live research in this plan chat and send the request again so you can look it up. Give that next step even if an essential detail is missing, and ask only for that detail.'
      : 'When asked to look up a particular real-world place or verify current information, tell the couple to open a saved plan from Decisions with Plan together, then turn on Add live research and send the request there. Offer to help make a plan draft if they need one.'] : []),
    ...(requestResearch ? ['If the couple gives only a duration or a flexible window, label the itinerary by day number and leave exact dates open unless they specifically ask you to choose dates. For date-dependent costs, hours, and availability, say what still needs checking once they choose dates.'] : []),
    'For a user-specified range, check every calendar day of the range using futureAvailability.requestedRange when supplied, otherwise against the supplied availability and known horizon; do not infer that a whole range is free from the start date alone. For a range without a year, requestedRange uses the next occurrence; state the year and ask for confirmation if unclear. If other dates or the year are ambiguous, ask rather than assume. If any date is unknown, say the range is not yet confirmed and suggest updating availability. If any date is known unavailable, say which and do not call the range free. Use tonightAvailability for tonight. For later dates, use the exact status in futureAvailability.requestedDates when present. A date with known false has unknown availability. jointlyAvailableDates only reports calendar marks; it may include days already booked in Decisions. scheduledDates contains the occupied days of other saved dates. A date can be marked free and still have a saved plan. When the list is complete, an unlisted date on or before mutuallyKnownThrough is unavailable. If the list is incomplete or the date falls beyond the horizon, treat omitted dates as unknown unless they have an exact status.',
    'For an automatic date choice, use only recommendedDate if it fits the activity and constraints. It excludes occupied dates and avoids a third date within any rolling seven-day period. If it is absent or unsuitable, leave timing open or ask for the missing constraint. Do not substitute a date from the raw availability list or earlier assistant replies. Keep an attached plan’s chosen date unless the user asks to change it. If the user specifically chooses a date, respect that choice, mention relevant conflicts, and let them decide. Keep options tentative until the user commits. Never send calendar entries, saved decision details or availability lists to web search. For date-specific searches, use only trip or outing dates the user explicitly provided or confirmed.',
    'Return decision metadata only when the user clearly commits to a specific plan and provides an unambiguous calendar date. Normalize a clearly supplied date to YYYY-MM-DD, using today only to resolve an unambiguous relative date. Do not record suggestions, hypotheticals, tentative dates, or inferred details as decisions. Decision metadata is a draft for user review; the application will not save it automatically.',
    ...(plan ? ['Set planningReady to true only when your reply contains a concrete proposal the couple can follow, including what to do and practical steps or timing, with all necessary planning questions answered. Set it to false for confirmations, reactions, tentative suggestions without actionable details, or clarifying questions. If missingQuestions is non-empty, planningReady must be false.'] : []),
    `For content and any generated suggestion prose: ${NATURAL_VOICE}`,
    ...(!plan && !requestResearch ? [COMPACT_VOICE] : []),
    requestResearch
      ? 'Give a usable itinerary and the practical details. Keep source links, prices, timing, and meaningful uncertainty. Use headings and lists when they make the plan easier to follow.'
      : plan
        ? 'Ask unresolved questions directly. When the plan is ready to propose, include the practical details needed to follow it. Use headings or bullets only when they help someone use the plan.'
        : 'For simple questions, aim for one to three sentences. Give more detail when the user asks for it. When proposing a new idea, use one short sentence for its detail and avoid repeating the same pitch in content.',
    'Write assistant prose in English. Output only the required JSON.',
  ].join('\n');

  return {
    model: requestResearch ? researchModel : fastModel,
    service_tier: 'default',
    reasoning: { effort: researchSettings?.reasoningEffort ?? 'medium' },
    max_output_tokens: researchSettings?.maxOutputTokens ?? 850,
    store: requestResearch,
    ...(researchSettings ? { background: true, service_tier: researchSettings.serviceTier, tools: [{ type: 'web_search' as const, search_context_size: researchSettings.searchContextSize }], tool_choice: 'auto' as const, max_tool_calls: researchSettings.maxToolCalls } : {}),
    text: { format: { type: 'json_schema', name: 'plan_chat_reply', strict: true, schema: requestResearch ? planChatJsonSchema : plan ? planChatJsonSchema : ordinaryChatJsonSchema } },
    input: [
      { role: 'system', content: system },
      { role: 'user', content: JSON.stringify({ today: input.workspace.today, tonightAvailability: getJointAvailability(input.workspace, input.workspace.today), futureAvailability: buildChatAvailabilityContext(input.workspace, input.userText, plan?.date), scheduledDates: [...scheduledDates], recommendedDate: recommendation.date, recommendationReason: recommendation.reason, currentScope: { scale: scope.scale ?? null, durationDays: scope.duration ?? null }, plan: plan ? { title: plan.title.slice(0, 160), notes: plan.notes.slice(0, 2000), date: plan.date, endDate: plan.date && isCalendarDate(plan.date) && scope.duration ? new Date(Date.parse(plan.date + 'T00:00:00Z') + (scope.duration - 1) * 86400000).toISOString().slice(0, 10) : null, durationDays: scope.duration ?? null, scale: scope.scale ?? null, done: plan.done } : null, planningDetails: input.planningDetails ?? {}, ideaPreferences: input.workspace.ideaPreferences ?? [], ...(!requestResearch ? { dateMemory: activityMemory(input.workspace) } : {}), ...(!requestResearch && !plan ? { workspaceIdeas: input.workspace.ideas.slice(0, 20).map((idea) => ({ title: idea.title.slice(0, 160), notes: idea.notes.slice(0, 300), category: idea.category, leadDays: idea.leadDays, durationDays: idea.durationDays, months: idea.months })) } : {}), priorMessages: scopedMessages.map((message) => ({ role: message.role, content: message.content.slice(0, 1200) })), currentMessage: input.userText.slice(0, 3000), researchRequested: requestResearch }) },
    ],
  };
}

function parsePlanReply(response: OpenAI.Responses.Response, ordinaryGeneral = false, requestedModel?: string): PlanChatResult {
  const ordinary = ordinaryGeneral ? parseOutput(OrdinaryChatOutputSchema, response) : null;
  const parsed = ordinary ?? parseOutput(PlanChatOutputSchema, response);
  const planningReady = ordinary ? undefined : (parsed as z.infer<typeof PlanChatOutputSchema>).planningReady;
  const actuallySearched = response.output.some((item) => item.type === 'web_search_call');
  const sources = actuallySearched ? extractSources(response) : [];
  return {
    content: parsed.content,
    model: response.model || requestedModel,
    ...(ordinary?.memoryNotes.length ? { memoryNotes: ordinary.memoryNotes } : {}),
    ...(ordinary?.newSuggestion ? { newSuggestion: { title: ordinary.newSuggestion.title, detail: ordinary.newSuggestion.detail, ...(ordinary.newSuggestion.scale ? { scale: ordinary.newSuggestion.scale } : {}), ...(ordinary.newSuggestion.durationDays ? { durationDays: ordinary.newSuggestion.durationDays } : {}), ...(ordinary.newSuggestion.dateOpen ? { dateOpen: true } : {}) } } : {}),
    ...(parsed.decision ? { decision: {
      title: parsed.decision.title,
      date: parsed.decision.date,
      ...(parsed.decision.notes ? { notes: parsed.decision.notes } : {}),
      ...(parsed.decision.scale ? { scale: parsed.decision.scale } : {}),
      ...(parsed.decision.durationDays ? { durationDays: parsed.decision.durationDays } : {}),
    } } : {}),
    ...(sources.length > 0 ? { sources } : {}),
    ...(parsed.missingQuestions.length > 0 ? { missingQuestions: parsed.missingQuestions } : {}),
    ...(!ordinary && (parsed.missingQuestions.length > 0 || planningReady !== undefined)
      ? { planningReady: parsed.missingQuestions.length > 0 ? false : planningReady }
      : {}),
    researched: actuallySearched,
  };
}

async function startPlanResearch(input: ResearchPlanChatInput) {
  const settings = getResearchRequestSettings(input);
  const client = await getClient();
  const response = await client.responses.create(makePlanChatRequest(input, true), { timeout: 15_000, maxRetries: 0 });
  return {
    responseId: response.id,
    requestedModel: researchModel,
    requestedReasoningEffort: settings.reasoningEffort,
    requestedServiceTier: settings.serviceTier,
    model: researchModel,
    reasoningEffort: settings.reasoningEffort,
    serviceTier: settings.serviceTier,
    ...responseResearchMetadata(response), status: response.status,
  };
}

function readResearchResponse(response: OpenAI.Responses.Response): ResearchPoll {
  if (response.status === 'queued' || response.status === 'in_progress') {
    return { status: 'pending', providerStatus: response.status, ...responseResearchMetadata(response) };
  }
  if (response.status === 'cancelled') return { status: 'cancelled' };
  if (response.status !== 'completed') return { status: 'failed' };
  try {
    return { status: 'complete', reply: parsePlanReply(response, false, researchModel) };
  } catch {
    return { status: 'failed' };
  }
}

async function pollPlanResearch(responseId: string): Promise<ResearchPoll> {
  let response: OpenAI.Responses.Response;
  try {
    const client = await getClient();
    response = await client.responses.retrieve(responseId, {}, { timeout: 5_000, maxRetries: 0 });
  } catch (error) {
    if (error instanceof OpenAI.APIError && error.status === 404) return { status: 'failed' };
    throw error;
  }
  return readResearchResponse(response);
}

async function cancelPlanResearch(responseId: string): Promise<ResearchPoll> {
  const client = await getClient();
  try {
    return readResearchResponse(await client.responses.cancel(responseId, { timeout: 5_000, maxRetries: 0 }));
  } catch (error) {
    if (!(error instanceof OpenAI.APIError) || ![400, 404, 409].includes(error.status ?? 0)) throw error;
    return pollPlanResearch(responseId);
  }
}

async function forgetPlanResearch(responseId: string): Promise<void> {
  try {
    const client = await getClient();
    await client.responses.delete(responseId, { timeout: 5_000, maxRetries: 0 });
  } catch { /* Best-effort cleanup; the completed chat reply is already saved. */ }
}

async function replyToPlanChat(input: PlanChatReplyInput): Promise<PlanChatResult> {
  const requestResearch = input.research === true;
  if (requestResearch) throw new AIServiceError('AI_RESEARCH_ASYNC_REQUIRED', 'Research must use the background research flow.');
  if (!input.planId && isTonightRequest(input.userText)) {
    const saved = getTonightSavedSuggestion(input.workspace);
    const suggestion = saved ?? await recommendTonight(input.workspace);
    return { content: suggestion.detail, ...(suggestion.model ? { model: suggestion.model } : {}), suggestion };
  }
  if (dateChoiceRequest.test(input.userText.trim())) {
    const plan = input.planId ? planFor(input.workspace, input.planId) : null;
    const duration = scopeFromChat(input, plan).duration ?? 1;
    if (plan?.date && !differentDateRequest.test(input.userText)) {
      return { content: `This date is already set for ${formatChatDateRange(plan.date, duration)}.` };
    }
    const result = recommendedChatDate(input, plan);
    return { content: result.date
      ? `How about ${formatChatDateRange(result.date, duration)}? You’re both marked free for the required dates and it fits around your saved dates.`
      : result.reason === 'duration' ? 'How many days would you like the plan to last? We can leave the date open until then.'
      : result.reason === 'availability' ? 'I can’t find a suitable shared window in the availability known so far. We can leave the date open and update availability when you know more.'
      : 'I couldn’t find a shared free window that fits the current constraints. We can leave the date open for now.' };
  }
  const client = await getClient();
  const response = await client.responses.create(makePlanChatRequest(input, false));

  const reply = parsePlanReply(response, !input.planId, fastModel);
  const scope = scopeFromChat(input, input.planId ? planFor(input.workspace, input.planId) : null);
  const currentExplicitScale = explicitDateScale(input.userText);
  const requestedRange = extractChatDateRange(input.userText, input.workspace.today);
  const explicitDuration = requestedRange.length || extractDurationDays(input.userText);
  if (reply.newSuggestion) {
    reply.newSuggestion.scale = normalizeDateScale(reply.newSuggestion.title, reply.newSuggestion.detail, currentExplicitScale ?? reply.newSuggestion.scale ?? scope.scale);
    reply.newSuggestion.durationDays = reply.newSuggestion.scale === 'large' ? explicitDuration ?? reply.newSuggestion.durationDays ?? scope.duration : 1;
    if (/\b(?:leave|keep) (?:the )?(?:date|dates|timing) open\b|\b(?:no fixed dates?|flexible dates?)\b|tarih(?:i|leri)? (?:açık|acik|belirsiz)/iu.test(input.userText) || (reply.newSuggestion.scale === 'large' && !reply.newSuggestion.durationDays)) reply.newSuggestion.dateOpen = true;
    if (requestedRange.length && !reply.newSuggestion.dateOpen) {
      if (isSuggestedWindowAvailable(input.workspace, requestedRange[0], requestedRange.length, input.planId ?? undefined)) {
        reply.newSuggestion.fixedStart = requestedRange[0];
      } else {
        reply.newSuggestion.dateOpen = true;
      }
    }
  }
  if (reply.decision) {
    reply.decision.scale = normalizeDateScale(reply.decision.title, reply.decision.notes, currentExplicitScale ?? reply.decision.scale ?? scope.scale);
    reply.decision.durationDays = reply.decision.scale === 'large' ? explicitDuration ?? reply.decision.durationDays ?? scope.duration : 1;
  }
  if (reply.newSuggestion) assertNewSuggestionTitle(input.workspace, reply.newSuggestion.title);
  return reply;
}

function formatChatDay(date: string): string {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(date + 'T00:00:00Z'));
}

function formatChatDateRange(start: string, duration: number): string {
  return duration > 1 ? `${formatChatDay(start)} to ${formatChatDay(addDays(start, duration - 1))}` : formatChatDay(start);
}

async function suggestDateIdea(workspace: Workspace): Promise<Suggestion> {
  const client = await getClient();
  const context = {
    dateMemory: activityMemory(workspace),
    ideaPreferences: workspace.ideaPreferences ?? [],
    savedIdeas: workspace.ideas.slice(0, 80).map(({ title, category }) => ({ title: title.slice(0, 120), category })),
    plannedTitles: workspace.plans.slice(-30).map(({ title }) => title.slice(0, 120)),
    currentSuggestion: workspace.suggestion?.title ?? null,
    earlierSuggestions: (workspace.previousSuggestions ?? []).map(({ title }) => title),
  };
  const response = await client.responses.create({
    model: fastModel, service_tier: 'default', reasoning: { effort: 'medium' },
    max_output_tokens: 700, store: false,
    text: { format: { type: 'json_schema', name: 'new_date_idea', strict: true, schema: { ...tonightJsonSchema, properties: { ...tonightJsonSchema.properties, scale: { type: 'string', enum: ['small', 'medium', 'large'] }, durationDays: { type: 'integer', minimum: 1, maximum: 31 } }, required: ['title', 'detail', 'scale', 'durationDays'] } } },
    input: [
      { role: 'system', content: [
        'Suggest exactly one practical, specific date activity for this couple, guided by their durable preferences and saved ideas. It must be genuinely different from their saved ideas, plans and recent suggestions. Choose an appropriate small, medium or large activity based on preparation, locality, cost and duration; a large idea can include an overnight stay. Return scale and durationDays, counting one night as two calendar days. Leave timing to the application. Avoid claims about specific venues, prices, opening hours or live availability.',
        NATURAL_VOICE,
        COMPACT_VOICE,
        'Use a short, literal title. Write the detail as one short sentence with a concrete first step. Skip a second sentence about why the idea is fun or why it fits. Output only JSON.',
      ].join('\n') },
      { role: 'user', content: JSON.stringify(context) },
    ],
  });
  const parsed = parseOutput(InspiredSuggestionSchema, response);
  assertNewSuggestionTitle(workspace, parsed.title);
  const scale = normalizeDateScale(parsed.title, parsed.detail, parsed.scale);
  const durationDays = scale === 'large' ? parsed.durationDays ?? 1 : 1;
  const date = selectSuggestedDate(workspace, { leadDays: 0, durationDays, months: [], scale });
  return { id: globalThis.crypto.randomUUID(), title: parsed.title.trim(), detail: parsed.detail.trim(), ideaId: null, date, scale, durationDays, origin: 'inspired', model: response.model || fastModel };
}

async function recommendTonight(workspace: Workspace): Promise<Suggestion> {
  const saved = getTonightSavedSuggestion(workspace);
  if (saved) return saved;

  const availability = getJointAvailability(workspace, workspace.today);
  const client = await getClient();
  const response = await client.responses.create({
    model: fastModel,
    service_tier: 'default',
    reasoning: { effort: 'medium' },
    max_output_tokens: 850,
    store: false,
    text: { format: { type: 'json_schema', name: 'quick_date_idea', strict: true, schema: tonightJsonSchema } },
    input: [
      { role: 'system', content: [
        'Choose exactly one concrete activity from a preference theme in the supplied ideas and plans. Give special priority to something feasible now if a saved plan needs bookings or travel. Read original English or Turkish notes, but write in English and preserve original user-authored wording when quoting a title or note.',
        'Begin the detail with the first practical action the couple can take. Keep it to at most two concise sentences. Exclude activities that depend on advance bookings, venue opening hours, tickets, substantial travel, or specialist supplies. Do not state unverified prices or invent budget, location, dates, or other facts. Do not mention calendar availability; the application adds the appropriate condition.',
        'Do not suggest an activity that takes more than one day. For example, if the saved idea is a four-day Arctic holiday requiring bookings, a feasible theme-based fallback could be to put on a northern-lights documentary at home.',
        NATURAL_VOICE,
        COMPACT_VOICE,
        'Respond in English. Output only JSON.',
      ].join('\n') },
      { role: 'user', content: JSON.stringify({ today: workspace.today, availability, dateMemory: activityMemory(workspace), ideaPreferences: workspace.ideaPreferences ?? [], ideas: workspace.ideas.slice(0, 20).map((idea) => ({ title: idea.title.slice(0, 160), notes: idea.notes.slice(0, 300), category: idea.category, leadDays: idea.leadDays, durationDays: idea.durationDays, months: idea.months })), plans: workspace.plans.slice(-20).map((plan) => ({ title: plan.title.slice(0, 160), notes: plan.notes.slice(0, 300), date: plan.date, done: plan.done })), previousSuggestion: workspace.suggestion ? { title: workspace.suggestion.title.slice(0, 160), detail: workspace.suggestion.detail.slice(0, 300) } : null }) },
    ],
  });
  const parsed = parseOutput(TonightSchema, response);
  let detail = parsed.detail.trim().replace(/\s+/g, ' ');
  if (!availability.known) detail += ' If you’re both free tonight, you could try it.';
  else if (!availability.available) detail += ' Since you’re not both free tonight, keep it for another evening.';
  else detail += ' You can do this tonight.';
  return {
    id: globalThis.crypto.randomUUID(),
    title: parsed.title.trim(),
    detail,
    ideaId: null,
    scale: 'small', durationDays: 1,
    date: availability.known && availability.available ? workspace.today : null,
    ...(availability.known && availability.available ? { fixedDate: true } : {}),
    origin: 'inspired',
    model: response.model || fastModel,
  };
}

  return {
    hasOpenAiKey,
    classifyIdea,
    startPlanResearch,
    pollPlanResearch,
    cancelPlanResearch,
    forgetPlanResearch,
    replyToPlanChat,
    recommendTonight,
    suggestDateIdea,
    generateDateCards,
  };
}
