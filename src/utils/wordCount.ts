export interface WordFrequency {
  word: string;
  count: number;
}

export interface WordStats {
  totalWords: number;
  uniqueWords: number;
  totalLines: number;
  totalCommas: number;
  repeatedWords: WordFrequency[];
  allFrequencies: WordFrequency[];
}

/**
 * Unicode-aware word tokenizer that preserves English words,
 * Hindi/Devanagari words with matras, and numbers cleanly.
 */
export function tokenizeWords(text: string): string[] {
  if (!text) return [];
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];
  const matches = cleaned.match(/[\p{L}\p{M}\p{N}]+(?:['’\-/][\p{L}\p{M}\p{N}]+)*/gu);
  return matches ? matches.filter((w) => w.length > 0) : [];
}

/**
 * Splits a line into whitespace-separated verbatim tokens keeping
 * exact spelling, commas, periods, dandas, semicolons, colons, etc. attached
 * so the user can inspect that zero spellings or commas are missing.
 */
export function tokenizeExactWithPunctuation(line: string): string[] {
  if (!line) return [];
  return line
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

export function countWordsInLine(line: string): number {
  return tokenizeWords(line).length;
}

export function countCommas(text: string): number {
  if (!text) return 0;
  const matches = text.match(/[,،]/g);
  return matches ? matches.length : 0;
}

export function computeWordStats(text: string): WordStats {
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const tokens = tokenizeWords(normalized);
  const map = new Map<string, { display: string; count: number }>();

  for (const token of tokens) {
    const key = token.toLocaleLowerCase();
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      map.set(key, { display: token, count: 1 });
    }
  }

  const allFrequencies: WordFrequency[] = Array.from(map.values())
    .map((entry) => ({ word: entry.display, count: entry.count }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));

  const repeatedWords = allFrequencies.filter((item) => item.count > 1);

  return {
    totalWords: tokens.length,
    uniqueWords: map.size,
    totalLines: lines.length,
    totalCommas: countCommas(normalized),
    repeatedWords,
    allFrequencies,
  };
}
