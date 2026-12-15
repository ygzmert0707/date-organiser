import type { Category } from './domain';

const coverNames: Record<Category, string> = {
  'At home': 'at-home',
  Food: 'food',
  Outdoors: 'outdoors',
  Culture: 'culture',
  Entertainment: 'entertainment',
  Travel: 'travel',
  Other: 'other',
};

export function dateCardCover(category: Category, title = '', excludedCover?: string): string {
  const isBoardGame = /board[- ]games?|masa oyunu|kutu oyunu/i.test(title);
  const name = isBoardGame ? 'at-home' : coverNames[category];

  let hash = 0;
  for (const character of title.trim().toLowerCase()) {
    hash = (Math.imul(hash, 31) + character.codePointAt(0)!) >>> 0;
  }
  const preferred = isBoardGame ? 0 : hash % 3;
  const path = (variant: number) => `/date-cards/${name}${variant === 0 ? '' : `-${variant + 1}`}.webp`;
  const preferredCover = path(preferred);
  return preferredCover === excludedCover ? path((preferred + 1) % 3) : preferredCover;
}
