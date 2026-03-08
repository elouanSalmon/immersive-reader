import type { ReaderPreferences } from './types';

const PREF_KEY = 'immersive-reader:preferences:v4';

export type ReadingState = {
  currentChar: number;
};

export const defaultPreferences: ReaderPreferences = {
  rate: 1,
  pitch: 1,
  volume: 1,
  voiceURI: '',
  localVoiceId: '',
  voiceEngine: 'local',
  fontScale: 1,
  focusMode: false,
  fontFamily: '"Literata", serif',
  themeMode: 'system',
};

export function loadPreferences(): ReaderPreferences {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (!raw) return defaultPreferences;
    return { ...defaultPreferences, ...(JSON.parse(raw) as Partial<ReaderPreferences>) };
  } catch {
    return defaultPreferences;
  }
}

export function savePreferences(prefs: ReaderPreferences): void {
  localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
}

function bookStateKey(bookId: string): string {
  return `immersive-reader:book:${bookId}:v1`;
}

export function saveBookState(bookId: string, state: ReadingState): void {
  localStorage.setItem(bookStateKey(bookId), JSON.stringify(state));
}

export function loadBookState(bookId: string): ReadingState | null {
  try {
    const raw = localStorage.getItem(bookStateKey(bookId));
    if (!raw) return null;
    return JSON.parse(raw) as ReadingState;
  } catch {
    return null;
  }
}
