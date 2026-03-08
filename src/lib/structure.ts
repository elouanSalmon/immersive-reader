export type Chapter = {
  id: string;
  title: string;
  start: number;
  end: number;
};

export type Sentence = {
  id: string;
  text: string;
  start: number;
  end: number;
  chapterIndex: number;
};

const CHAPTER_REGEX = /(?:^|\n)\s*(chapter|chapitre)\s+([0-9]+|[ivxlcdm]+)\b[^\n]*/gim;

function normalizeSpaces(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

function fallbackChapters(text: string): Chapter[] {
  const paragraphStarts: number[] = [];
  let cursor = 0;
  const paragraphs = text.split(/\n\n+/);

  for (const paragraph of paragraphs) {
    const length = paragraph.length;
    paragraphStarts.push(cursor);
    cursor += length + 2;
  }

  const chunks = 18;
  const bucketSize = Math.max(1, Math.floor(paragraphs.length / chunks));
  const chapters: Chapter[] = [];

  for (let i = 0; i < paragraphs.length; i += bucketSize) {
    const startParagraph = i;
    const endParagraph = Math.min(paragraphs.length, i + bucketSize);
    const start = paragraphStarts[startParagraph] ?? 0;
    const lastParagraph = endParagraph - 1;
    const end = Math.min(text.length, (paragraphStarts[lastParagraph] ?? text.length) + (paragraphs[lastParagraph]?.length ?? 0));

    chapters.push({
      id: `chapter-${chapters.length + 1}`,
      title: `Chapter ${chapters.length + 1}`,
      start,
      end,
    });
  }

  if (chapters.length === 0) {
    chapters.push({ id: 'chapter-1', title: 'Chapter 1', start: 0, end: text.length });
  }

  return chapters;
}

export function extractChapters(text: string): Chapter[] {
  const matches = [...text.matchAll(CHAPTER_REGEX)];
  if (matches.length === 0) return fallbackChapters(text);

  const chapters: Chapter[] = matches.map((match, index) => {
    const title = normalizeSpaces(match[0]) || `Chapter ${index + 1}`;
    const start = match.index ?? 0;
    const nextStart = matches[index + 1]?.index;
    const end = typeof nextStart === 'number' ? nextStart : text.length;

    return {
      id: `chapter-${index + 1}`,
      title,
      start,
      end,
    };
  });

  if (chapters[0] && chapters[0].start > 0) {
    chapters.unshift({
      id: 'chapter-0',
      title: 'Preface',
      start: 0,
      end: chapters[0].start,
    });
  }

  return chapters;
}

export function extractSentences(text: string, chapters: Chapter[]): Sentence[] {
  const sentenceRegex = /[^.!?\n]+(?:[.!?]+|$)/g;
  const sentences: Sentence[] = [];

  chapters.forEach((chapter, chapterIndex) => {
    const section = text.slice(chapter.start, chapter.end);

    for (const match of section.matchAll(sentenceRegex)) {
      const raw = match[0];
      const leading = raw.match(/^\s*/)?.[0].length ?? 0;
      const trailing = raw.match(/\s*$/)?.[0].length ?? 0;
      const body = raw.slice(leading, Math.max(leading, raw.length - trailing));
      const cleaned = body.trim();
      if (!cleaned) continue;

      const localStart = match.index ?? 0;
      const start = chapter.start + localStart + leading;
      const end = chapter.start + localStart + raw.length - trailing;

      sentences.push({
        id: `${chapter.id}-s${sentences.length + 1}`,
        text: cleaned,
        start,
        end,
        chapterIndex,
      });
    }
  });

  if (sentences.length === 0) {
    sentences.push({
      id: 'chapter-1-s1',
      text: normalizeSpaces(text),
      start: 0,
      end: text.length,
      chapterIndex: 0,
    });
  }

  return sentences;
}

export function findIndexByChar<T extends { start: number; end: number }>(items: T[], charIndex: number): number {
  let low = 0;
  let high = items.length - 1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const item = items[mid];

    if (charIndex < item.start) {
      high = mid - 1;
    } else if (charIndex >= item.end) {
      low = mid + 1;
    } else {
      return mid;
    }
  }

  return Math.max(0, Math.min(items.length - 1, low));
}
