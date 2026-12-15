export type PlanningPreferenceKey = 'location' | 'budget' | 'access' | 'dietary';
export type PlanningPreferences = Partial<Record<PlanningPreferenceKey, string>>;

export const PLANNING_PREFERENCE_KEYS: readonly PlanningPreferenceKey[] = ['location', 'budget', 'access', 'dietary'];

export const PLANNING_PREFERENCE_LABELS: Readonly<Record<PlanningPreferenceKey, string>> = {
  location: 'Location',
  budget: 'Budget',
  access: 'Access needs',
  dietary: 'Dietary needs',
};

type PreferenceContext = { previousQuestion?: string; review?: PlanningPreferences };
type Extracted = { defaults: PlanningPreferences; current: PlanningPreferences };

const CURRENT_ONLY = /\b(?:for this (?:date|plan|trip)|for tonight|tonight|today|this evening|this date|this trip|this time|just this once|bu (?:randevu|akşam|gezi|seyahat) için|bu akşam|bu seferlik|bugün)\b/i;
const PERSONAL_DATA = /\b(?:my|our|his|her|their)?\s*(?:phone|mobile|email|e-mail|address|postcode|password|passcode|pin|api key|secret|passport|card number|contact details|telephone|telefon|e-posta|şifre|parola|kimlik numarası|ev adresi)\b|\b\d+\s+[\p{L}][\p{L} .'-]*\b(?:street|st\.?|road|rd\.?|avenue|ave\.?|lane|ln\.?|close|court|drive|way)\b|\b\+?\d[\d ().-]{7,}\d\b|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/iu;
const DIAGNOSIS = /\b(?:diagnos(?:ed|is)|condition|disorder|illness|disease|autis(?:m|tic)|adhd|diabetes|epilepsy|anxiety|depression|ptsd|ocd|cancer|asthma|down syndrome|multiple sclerosis|diagnostik|tanı(?:lı)?|hastalık|bozukluk|otizm|diyabet|epilepsi|anksiyete|depresyon)\b/i;
function tidy(value: string): string {
  return value.trim().replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, '').replace(/\s+/g, ' ');
}

function titleCaseFirst(value: string): string {
  const s = tidy(value);
  return s ? s[0].toLocaleUpperCase('en-GB') + s.slice(1) : s;
}

function containsUnsafe(text: string): boolean {
  return PERSONAL_DATA.test(text) || DIAGNOSIS.test(text);
}

function isLocationQuestion(question = ''): boolean {
  return /\b(?:where|which (?:area|city|town)|location|based|live|near|nerede|hangi şehir|hangi bölg|konum|yaşıyor|oturuyor)\b/i.test(question)
    && !/\b(?:restaurant|venue|place to go|where should|where would|nereye gidelim|mekân seç)\b/i.test(question);
}

function isBudgetQuestion(question = ''): boolean {
  return /\b(?:budget|spend|price range|how much|bütçe|harcama|ne kadar)\b/i.test(question);
}

function durableQuestion(question = ''): boolean {
  return /\b(?:usually|typically|generally|usual|normally|in general|regular|often|always|shared|as a couple|our|your preferences|default|genelde|genellikle|normalde|çoğunlukla|birlikte)\b/i.test(question);
}

function isFocusedQuestion(question: string | undefined, field: 'location' | 'budget'): boolean {
  if (!question) return false;
  const focus = field === 'location' ? isLocationQuestion(question) : isBudgetQuestion(question);
  const other = field === 'location' ? isBudgetQuestion(question) : isLocationQuestion(question);
  return focus && !other && !/\b(?:and|also|plus)\b/i.test(question) && !/[?].*[?]/.test(question);
}

function parseBudget(value: string): string | undefined {
  const s = tidy(value);
  const match = s.match(/(?:£|€|\$|\b(?:GBP|EUR|USD|TRY|TL)\s*)\s*\d+(?:[.,]\d+)?(?:\s*(?:-|–|—|to|and|ile)\s*(?:£|€|\$)?\s*\d+(?:[.,]\d+)?)?(?:\s*(?:each|per person|per couple|per date|total|for two|a head|pp|kişi başı|kişi|toplam))?/i)
    ?? s.match(/\b\d+(?:[.,]\d+)?\s*(?:£|€|\$|GBP|EUR|USD|TRY|TL)(?:\s*(?:-|–|—|to|and|ile)\s*\d+(?:[.,]\d+)?\s*(?:£|€|\$|GBP|EUR|USD|TRY|TL))?(?:\s*(?:each|per person|per couple|per date|total|for two|a head|pp|kişi başı|kişi|toplam))?/i);
  if (!match) return undefined;
  let result = match[0].replace(/\s+/g, ' ').trim();
  const rest = s.slice((match.index ?? 0) + match[0].length);
  const flex = /\b(?:flexible|can be flexible|ish|approximately|about|around|esnek|esneyebilir|civarı|yaklaşık)\b/i.test(s);
  if (flex && !/\b(?:flexible|esnek|civarı|yaklaşık)\b/i.test(result)) result += ', flexible';
  else if (/\b(?:flexible|esnek)\b/i.test(rest) && !/\bflexible\b/i.test(result)) result += ', flexible';
  return titleCaseFirst(result);
}

function parseLocation(value: string): string | undefined {
  const s = tidy(value).replace(/^(?:we(?:'re| are)?\s+(?:based|located|living)\s+in|we are in|we're in|we live in|our current location is|our location is|current location is|location is|i(?:'m| am) in|i live in|we moved to|we(?:['’]ve| have) moved to|we are now in|we(?:'re| are) now in|based in|in|konumumuz|şu anda|taşındık|taşındığımız yer)\s+/i, '');
  const place = s.match(/[\p{L}\p{M}][\p{L}\p{M}'’.-]*(?:\s+[\p{L}\p{M}][\p{L}\p{M}'’.-]*){0,5}(?:\s+(?:city centre|city center|centre|center|town centre|town center|şehir merkezi|merkez))?/iu)?.[0];
  if (!place) return undefined;
  return titleCaseFirst(place);
}

function parseAccess(value: string): string | undefined {
  const s = tidy(value).split(/\s+(?:and|but|ve)\s+/i)[0];
  if (explicitAbsence(s, 'access')) return 'No access needs';
  if (/\b(?:wheelchair|step[- ]free|accessible|mobility|limited mobility|hearing|visual|blind|deaf|quiet space|low sensory|easy access|tekerlekli sandalye|basamaksız|erişilebilir|hareket kısıtlılığı|işitme|görme|sessiz alan)\b/i.test(s)) return titleCaseFirst(s.replace(/^(?:we )?need\s+/i, ''));
  return undefined;
}

function parseDietary(value: string): string | undefined {
  const parts = tidy(value).split(/\s+(?:and|but|ve)\s+/i);
  const s = parts.find((part) => /\b(?:vegetarian|vegan|halal|kosher|gluten[- ]free|dairy[- ]free|lactose[- ]free|nut[- ]free|pescatarian|plant[- ]based|vejetaryen|helal|koşer|glütensiz|laktozsuz|sütsüz|kuruyemişsiz|diet|food|dietary|beslenme|yemek)\b/i.test(part)) ?? parts.at(-1) ?? tidy(value);
  if (explicitAbsence(s, 'dietary')) return 'No dietary needs';
  if (/\b(?:no|without)\s+(?:any\s+)?food allergies\b/i.test(s)) return 'No food allergies reported';
  if (/\b(?:vegetarian|vegan|halal|kosher|gluten[- ]free|dairy[- ]free|lactose[- ]free|nut[- ]free|pescatarian|plant[- ]based|vejetaryen|vegan|helal|koşer|glütensiz|laktozsuz|sütsüz|kuruyemişsiz)\b/i.test(s)) return titleCaseFirst(s.replace(/^(?:we need|we prefer)\s+/i, '').replace(/\s+tercih ediyoruz$/i, ''));
  return undefined;
}

function explicitAbsence(text: string, field: 'access' | 'dietary'): boolean {
  if (field === 'access') {
    return /\b(?:no|none|without)\s+(?:(?:any|special)\s+)?(?:access(?:ibility)?|mobility)(?:\s+(?:needs?|requirements?))?\b|\b(?:access(?:ibility)?|mobility)\s+(?:needs?|requirements?)\s+(?:none|no|yok)\b|\b(?:erişim|erişilebilirlik)\s+ihtiyaç(?:larımız|ımız)?\s+yok\b|\b(?:erişim|erişilebilirlik)\s+(?:ihtiyacımız|ihtiyacım)\s+yok\b/i.test(text);
  }
  return /\b(?:no|none|without)\s+(?:(?:any|special)\s+)?(?:dietary|food)\s+(?:needs?|requirements?|restrictions?)\b|\b(?:dietary|food)\s+(?:needs?|requirements?|restrictions?)\s+(?:none|no)\b|\b(?:beslenme|yemek)\s+(?:ihtiyaç(?:larımız|ımız)?|kısıtlamalarımız)\s+yok\b/i.test(text);
}

function preferenceFromClause(text: string, field: PlanningPreferenceKey): string | undefined {
  if (containsUnsafe(text)) return undefined;
  if (field === 'budget') return parseBudget(text);
  if (field === 'location') return parseLocation(text);
  if (field === 'access') return parseAccess(text) ?? (explicitAbsence(text, 'access') ? 'No access needs' : undefined);
  return parseDietary(text) ?? (explicitAbsence(text, 'dietary') ? 'No dietary needs' : undefined);
}

function identifyClauses(text: string): Partial<Record<PlanningPreferenceKey, string>> {
  const result: Partial<Record<PlanningPreferenceKey, string>> = {};
  const patterns: Array<[PlanningPreferenceKey, RegExp]> = [
    ['location', /(?:our current location is|our location is|current location is|location\s*(?:is|:)|we(?:'re| are) (?:based in|in)|we live in|we moved to|we(?:['’]ve| have) moved to|we(?:'re| are) now in|based in|konumumuz|şu anda|taşındık)\s*([^,;.]+)?/i],
    ['budget', /(?:our usual budget is|usual budget is|our budget is|budget is now|budget is|usually|typically|budget|bütçemiz|bütçe(?:miz)?(?:\s+şu an)?|harcama limitimiz)\s*([^,;.]+)?/i],
    ['access', /(?:access needs?|accessibility needs?|mobility needs?|need\s+[^,;.]{1,50}?(?:access|accessibility)|erişim ihtiyaç(?:larımız)?|erişilebilirlik ihtiyaç(?:larımız)?|access|erişim)\s*([^,;.]+)?/i],
    ['dietary', /(?:dietary needs?|food requirements?|diet|dietary|(?:need|prefer)\s+[^,;.]{1,50}?(?:food|vegetarian|vegan|halal|gluten)|beslenme ihtiyaç(?:larımız)?|beslenme|yemek tercihleri|helal|vejetaryen|glütensiz|laktozsuz|kuruyemişsiz)\s*([^,;.]+)?/i],
  ];
  for (const [field, pattern] of patterns) {
    const match = text.match(pattern);
    if (match) result[field] = match[0];
  }
  // Explicit statements in the requested natural form need not repeat a field label in the value.
  if (!result.location && /\b(?:we(?:['’]ve| have) moved to|we moved to|we are now in|we're now in)\b/i.test(text)) result.location = text;
  if (explicitAbsence(text, 'access')) result.access = text;
  if (explicitAbsence(text, 'dietary')) result.dietary = text;
  if (!result.dietary && /\b(?:no|without)\s+(?:any\s+)?food allergies\b/i.test(text)) result.dietary = text;
  return result;
}

function stripFieldLead(clause: string, field: PlanningPreferenceKey): string {
  const leads: Record<PlanningPreferenceKey, RegExp> = {
    location: /^(?:our current location is|our location is|current location is|location\s*(?:is|:)|we(?:'re| are) (?:based in|in)|we live in|we moved to|we(?:['’]ve| have) moved to|we(?:'re| are) now in|based in|konumumuz|şu anda|taşındık)\s*/i,
    budget: /^(?:our usual budget is|usual budget is|our budget is|budget is now|budget is|usually|typically|budget|bütçemiz|bütçe(?:miz)?(?:\s+şu an)?|harcama limitimiz)\s*/i,
    access: /^(?:access needs?|accessibility needs?|mobility needs?|erişim ihtiyaç(?:larımız)?|erişilebilirlik ihtiyaç(?:larımız)?|access|erişim)\s*/i,
    dietary: /^(?:dietary needs?|food requirements?|dietary|diet|beslenme ihtiyaç(?:larımız)?|beslenme|yemek tercihleri)\s*/i,
  };
  return tidy(clause.replace(leads[field], '').replace(/^(?:is|are|now|usually|normally|genellikle|için)\s+/i, ''));
}

function keyFromQuestion(question = ''): PlanningPreferenceKey | undefined {
  if (isBudgetQuestion(question)) return 'budget';
  if (isLocationQuestion(question)) return 'location';
  if (/access|erişim|erişilebilir/i.test(question)) return 'access';
  if (/diet|food|beslenme|yemek/i.test(question)) return 'dietary';
  return undefined;
}

/** Extracts explicit shared planning defaults and values relevant to the current plan. */
export function extractPlanningPreferences(text: string, context: PreferenceContext = {}): Extracted {
  const defaults: PlanningPreferences = {};
  const current: PlanningPreferences = {};
  const input = tidy(text);
  if (!input || PERSONAL_DATA.test(input)) return { defaults, current };

  const clauses = identifyClauses(input);
  const hasMultipleFields = Object.keys(clauses).length > 1;
  const temporary = CURRENT_ONLY.test(input);

  for (const field of PLANNING_PREFERENCE_KEYS) {
    const clause = clauses[field];
    if (!clause) continue;
    const value = preferenceFromClause(stripFieldLead(clause, field), field)
      ?? preferenceFromClause(clause, field);
    if (!value) continue;
    current[field] = value;
    if (!temporary && (field === 'access' || field === 'dietary' || /\b(?:usual|usually|typically|generally|normally|our|shared|genellikle|genelde|normalde|bütçemiz|konumumuz|moved to|we live in|based in|taşındık|budget is now|location is now)\b/i.test(clause))) {
      defaults[field] = value;
    }
  }

  if (!hasMultipleFields && context.previousQuestion) {
    const field = keyFromQuestion(context.previousQuestion);
    if ((field === 'location' || field === 'budget') && isFocusedQuestion(context.previousQuestion, field)) {
      const value = preferenceFromClause(input, field);
      if (value) {
        current[field] = value;
        if (!temporary && durableQuestion(context.previousQuestion)) defaults[field] = value;
      }
    } else if (field === 'access' || field === 'dietary') {
      const value = preferenceFromClause(input, field);
      if (value) {
        current[field] = value;
        if (!temporary && (durableQuestion(context.previousQuestion) || value.startsWith('No '))) defaults[field] = value;
      }
    }
  }

  if (!hasMultipleFields && context.review) {
    const candidates = PLANNING_PREFERENCE_KEYS.filter((field) => context.review?.[field]);
    const match = candidates.flatMap(field => {
      const value = preferenceFromClause(input, field);
      return value ? [[field, value] as const] : [];
    });
    if (match.length === 1) {
      const [field, value] = match[0];
      if (!temporary) defaults[field] = value;
      current[field] = value;
    }
  }

  return { defaults, current };
}

/** Marks likely old, unstructured shared defaults for review, excluding activity likes. */
export function isPlanningPreferenceNote(note: string): boolean {
  const text = tidy(note);
  if (!text || PERSONAL_DATA.test(text) || DIAGNOSIS.test(text)) return false;
  if (/\b(?:like|likes|love|loves|enjoy|enjoys|prefer|prefers|favourite|favorite|keen on|into|hoşlan|seviyor|tercih ediyor)\b/i.test(text)
    && !/\b(?:budget|bütçe|location|based in|live in|access needs?|accessibility|dietary|food requirements|erişim ihtiyac|beslenme ihtiyac)\b/i.test(text)) return false;
  return /\b(?:budget|bütçe|£\s*\d|€\s*\d|\$\s*\d|\d+\s*(?:£|€|\$)|location|based in|live in|moved to|current location|konumumuz|access needs?|accessibility needs?|no access needs|erişim ihtiyac|erişilebilirlik|dietary needs?|dietary restrictions?|food requirements?|no dietary needs|food allergies?|allerg(?:y|ies)|shellfish allergy|beslenme ihtiyac|beslenme tercihi)\b/i.test(text);
}
