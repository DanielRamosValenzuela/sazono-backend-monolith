const SHORT_WORD = 4;
const LONG_WORD = 8;

export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function allowedTypos(length: number): number {
  if (length < SHORT_WORD) {
    return 0;
  }

  return length < LONG_WORD ? 1 : 2;
}

function prefixDistance(a: string, b: string, slack: number): number {
  let beforePrevious: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);

  for (let i = 1; i <= a.length; i++) {
    const current = [i];

    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost,
      );

      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, beforePrevious[j - 2] + 1);
      }

      current.push(best);
    }

    beforePrevious = previous;
    previous = current;
  }

  return Math.min(...previous.slice(Math.max(0, a.length - slack)));
}

function isClose(typed: string, candidate: string): boolean {
  const limit = allowedTypos(typed.length);

  if (candidate.includes(typed)) {
    return true;
  }

  if (limit === 0 || candidate.length < typed.length - limit) {
    return false;
  }

  const head = candidate.slice(0, typed.length + limit);

  return prefixDistance(typed, head, limit) <= limit;
}

export function matchScore(query: string, name: string): number | null {
  const typed = normalizeSearchText(query);
  const target = normalizeSearchText(name);
  const typedCompact = typed.replaceAll(' ', '');
  const targetCompact = target.replaceAll(' ', '');

  if (typedCompact.length < 2) {
    return null;
  }

  if (targetCompact.startsWith(typedCompact)) {
    return 0;
  }

  if (targetCompact.includes(typedCompact)) {
    return 1;
  }

  const words = target.split(' ');
  const typedWords = typed.split(' ');

  if (typedWords.every((word) => target.includes(word))) {
    return 1.5;
  }

  const everyWordIsClose = typedWords.every((word) =>
    words.some((candidate) => isClose(word, candidate)),
  );

  return everyWordIsClose || isClose(typedCompact, targetCompact) ? 2 : null;
}
