import type { Token } from './types';

const WORD_REGEX = /\S+/g;

export function tokenizeWithOffsets(text: string): Token[] {
  const tokens: Token[] = [];

  for (const match of text.matchAll(WORD_REGEX)) {
    const m = match[0];
    if (!m || match.index === undefined) continue;

    tokens.push({
      text: m,
      start: match.index,
      end: match.index + m.length,
    });
  }

  return tokens;
}
