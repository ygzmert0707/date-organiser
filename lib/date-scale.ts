export type DateScale = 'small' | 'medium' | 'large';

const ALL_SIZES: readonly DateScale[] = ['small', 'medium', 'large'];

/** Sizes reflect the described activity, not its broad category. */
export function getDateSizeOptions(title: string, notes = '', preferred?: DateScale): readonly DateScale[] {
  const text = `${title} ${notes}`.toLocaleLowerCase();
  // A substantial trip changes the scope even when its itinerary includes a simple activity.
  if (/\b(?:holiday|vacation|overnight|weekend away|multi[- ]day|abroad|international trip)\b|tatil|yurt dışı|yurtdışı|konaklama/.test(text) || (extractDurationDays(text) ?? 1) > 1) return ['large'];
  if (/\b(?:day trip|full[- ]day outing|whole day out)\b|günübirlik/.test(text)) return ['medium'];
  if (/\b(?:make|making|cook|cooking|bake|baking)\b.{0,30}\b(?:pizza|dinner|meal|cookies|cake)\b|\b(?:pizza|dinner|meal|cookies|cake)\b.{0,30}\b(?:making|cooking|baking)\b|\bminecraft\b|\b(?:movie night|film night|board games?|video games?)\b|pizza yap|film gecesi|kutu oyun/.test(text)) return ['small'];
  // A show itself can range from a nearby evening to an involved trip.
  if (/\b(?:concert|gig|show|festival)\b|konser/.test(text)) {
    if (/\b(?:local|nearby|around the corner|small venue)\b|yakın|yerel/.test(text)) return ['small'];
    if (/\b(?:travel|another city|out of town|expensive|all day)\b|şehir dışı|seyahat/.test(text)) return ['medium', 'large'];
    return ALL_SIZES;
  }
  return [preferred ?? 'small'];
}

/** Retain a supported selection; fixed-scope ideas always use their sole size. */
export function normalizeDateScale(title: string, notes = '', requested?: DateScale): DateScale | undefined {
  const options = getDateSizeOptions(title, notes, requested);
  return requested && options.includes(requested) ? requested : options.length === 1 ? options[0] : undefined;
}

export function explicitDateScale(text: string): DateScale | undefined {
  const value = text.toLocaleLowerCase();
  if (/\b(large|big)\b|büyük|buyuk/.test(value)) return 'large';
  if (/\bmedium\b|orta (?:ölçek|olcek|boy|(?:bir )?date|(?:bir )?buluşma)/.test(value)) return 'medium';
  if (/\bsmall\b|küçük|kucuk/.test(value)) return 'small';
  return undefined;
}

/** A fallback for legacy or manually entered ideas that do not have a saved scale. */
export function inferDateScale(text: string): DateScale | undefined {
  const explicit = explicitDateScale(text);
  if (explicit) return explicit;
  const value = text.toLocaleLowerCase();
  if (/\bday trip\b/.test(value)) return 'medium';
  if (/\b(weekend away|holiday|vacation|trip)\b|tatil/.test(value)) return 'large';
  return undefined;
}

/** A night away spans the arrival and departure calendar days. */
export function extractDurationDays(text: string): number | undefined {
  const match = text.toLocaleLowerCase().match(/(?<![\p{L}\d])(\d{1,2}|one|two|three|four|five|six|seven|bir|iki|üç|uc|dört|dort|beş|bes)\s*[- ]?\s*(nights?|geceliğine|gecelik|gece|days?|günlüğüne|günlük|gün|gun)(?!\p{L})/u);
  if (!match) return undefined;
  const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, bir: 1, iki: 2, 'üç': 3, uc: 3, 'dört': 4, dort: 4, 'beş': 5, bes: 5 };
  const amount = Number(match[1]) || words[match[1]];
  if (!amount || amount > 31) return undefined;
  return amount + (/^(night|gece)/.test(match[2]) ? 1 : 0);
}
