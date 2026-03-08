export type ParsedBook = {
  id: string;
  title: string;
  sourceName: string;
  text: string;
  coverUrl?: string | null;
};

export type Token = {
  text: string;
  start: number;
  end: number;
};

export type ThemeMode = 'system' | 'light' | 'dark';
export type VoiceEngine = 'browser' | 'local';

export type ReaderPreferences = {
  rate: number;
  pitch: number;
  volume: number;
  voiceURI: string;
  localVoiceId: string;
  voiceEngine: VoiceEngine;
  fontScale: number;
  focusMode: boolean;
  fontFamily: string;
  themeMode: ThemeMode;
};
