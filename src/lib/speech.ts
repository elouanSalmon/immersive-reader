import type { Token } from './types';

export type SpeechCallbacks = {
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (message: string) => void;
  onWordChange?: (tokenIndex: number, charIndex: number) => void;
};

type SpeechOptions = {
  text: string;
  startAtChar: number;
  voice: SpeechSynthesisVoice | null;
  rate: number;
  pitch: number;
  volume: number;
  tokens: Token[];
  callbacks: SpeechCallbacks;
};

type SpeechChunk = {
  text: string;
  start: number;
};

const CHUNK_SIZE = 260;

function findTokenIndexByChar(tokens: Token[], charIndex: number): number {
  let low = 0;
  let high = tokens.length - 1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const token = tokens[mid];

    if (charIndex < token.start) high = mid - 1;
    else if (charIndex >= token.end) low = mid + 1;
    else return mid;
  }

  return Math.max(0, Math.min(tokens.length - 1, low));
}

function buildChunks(text: string, startAtChar: number): SpeechChunk[] {
  const part = text.slice(startAtChar);
  const chunks: SpeechChunk[] = [];
  let cursor = 0;

  while (cursor < part.length) {
    const nextSlice = part.slice(cursor, cursor + CHUNK_SIZE + 80);
    if (!nextSlice.trim()) break;

    let cut = nextSlice.length;
    const sentenceCut = nextSlice.search(/[.!?]\s+[A-ZÀ-ÖØ-Ý0-9"'“‘]/);
    if (sentenceCut > 80) {
      cut = sentenceCut + 1;
    } else {
      const punctuationMatches = [...nextSlice.matchAll(/[,;:]\s/g)];
      const fallbackMatch =
        punctuationMatches.length > 0 ? punctuationMatches[punctuationMatches.length - 1] : undefined;
      if (fallbackMatch?.index && fallbackMatch.index > 120) {
        cut = fallbackMatch.index + 1;
      } else if (nextSlice.length > CHUNK_SIZE) {
        const whitespace = nextSlice.lastIndexOf(' ', CHUNK_SIZE);
        cut = whitespace > 80 ? whitespace : CHUNK_SIZE;
      }
    }

    const chunkText = nextSlice.slice(0, cut).trim();
    if (!chunkText) break;

    const offsetInSlice = nextSlice.indexOf(chunkText);
    const absoluteStart = startAtChar + cursor + Math.max(0, offsetInSlice);

    chunks.push({
      text: chunkText,
      start: absoluteStart,
    });

    cursor += Math.max(1, cut);
  }

  return chunks;
}

export class SpeechOrchestrator {
  private timer: number | null = null;
  private currentChar = 0;
  private isManualStop = false;
  private queue: SpeechChunk[] = [];
  private queueIndex = 0;
  private lastBoundaryAt = 0;
  private lastReportedToken = -1;

  private clearTimer(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private updateWord(tokens: Token[], charIndex: number, callbacks: SpeechCallbacks): void {
    if (charIndex < this.currentChar) return;
    const tokenIndex = findTokenIndexByChar(tokens, charIndex);
    if (tokenIndex === this.lastReportedToken) return;
    this.lastReportedToken = tokenIndex;
    this.currentChar = charIndex;
    callbacks.onWordChange?.(tokenIndex, charIndex);
  }

  private startFallbackTimer(tokens: Token[], rate: number, callbacks: SpeechCallbacks): void {
    this.clearTimer();

    let fallbackWordIndex = findTokenIndexByChar(tokens, this.currentChar);
    this.timer = window.setInterval(() => {
      if (speechSynthesis.paused) return;
      if (Date.now() - this.lastBoundaryAt < 1300) return;
      fallbackWordIndex = Math.min(tokens.length - 1, fallbackWordIndex + 1);
      const token = tokens[fallbackWordIndex];
      if (!token) return;
      this.updateWord(tokens, token.start, callbacks);
    }, Math.max(140, Math.floor(430 / rate)));
  }

  private speakNextChunk(
    voice: SpeechSynthesisVoice | null,
    rate: number,
    pitch: number,
    volume: number,
    tokens: Token[],
    callbacks: SpeechCallbacks,
  ): void {
    if (this.queueIndex >= this.queue.length) {
      this.clearTimer();
      callbacks.onEnd?.();
      return;
    }

    const chunk = this.queue[this.queueIndex];
    const utterance = new SpeechSynthesisUtterance(chunk.text);
    if (voice) utterance.voice = voice;
    utterance.rate = rate;
    utterance.pitch = pitch;
    utterance.volume = volume;

    utterance.onboundary = (event: SpeechSynthesisEvent) => {
      if (event.name && event.name !== 'word') return;
      if (typeof event.charIndex !== 'number') return;
      this.lastBoundaryAt = Date.now();
      const absoluteChar = chunk.start + event.charIndex;
      this.updateWord(tokens, absoluteChar, callbacks);
    };

    utterance.onerror = (event: SpeechSynthesisErrorEvent) => {
      this.clearTimer();

      if (this.isManualStop || event.error === 'canceled' || event.error === 'interrupted') {
        return;
      }

      callbacks.onError?.(`Erreur de synthèse vocale (${event.error}). Change de voix ou de navigateur.`);
    };

    utterance.onend = () => {
      if (this.isManualStop) return;
      this.updateWord(tokens, chunk.start + chunk.text.length, callbacks);
      this.queueIndex += 1;
      this.speakNextChunk(voice, rate, pitch, volume, tokens, callbacks);
    };

    speechSynthesis.speak(utterance);
  }

  stop(): void {
    this.isManualStop = true;
    this.queue = [];
    this.queueIndex = 0;
    this.lastReportedToken = -1;
    this.lastBoundaryAt = 0;
    this.clearTimer();
    speechSynthesis.cancel();
  }

  getCurrentChar(): number {
    return this.currentChar;
  }

  start(options: SpeechOptions): void {
    this.stop();

    const { text, startAtChar, voice, rate, pitch, volume, tokens, callbacks } = options;

    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      callbacks.onError?.('La synthèse vocale n’est pas disponible sur ce navigateur.');
      return;
    }

    if (!text.trim()) {
      callbacks.onError?.('Le livre est vide.');
      return;
    }

    this.queue = buildChunks(text, startAtChar);
    if (this.queue.length === 0) {
      callbacks.onError?.('Impossible de générer les segments de lecture.');
      return;
    }

    this.queueIndex = 0;
    this.isManualStop = false;
    this.currentChar = startAtChar;
    this.lastBoundaryAt = 0;
    this.lastReportedToken = -1;

    this.startFallbackTimer(tokens, rate, callbacks);
    callbacks.onStart?.();
    this.speakNextChunk(voice, rate, pitch, volume, tokens, callbacks);
  }
}

export function testVoice(voice: SpeechSynthesisVoice | null, rate: number, pitch: number, volume: number): void {
  const sample = new SpeechSynthesisUtterance('Test de voix immersive.');
  if (voice) sample.voice = voice;
  sample.rate = rate;
  sample.pitch = pitch;
  sample.volume = volume;
  speechSynthesis.cancel();
  speechSynthesis.speak(sample);
}

export function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  return new Promise((resolve) => {
    let tries = 0;
    const toFrenchVoices = (voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice[] =>
      voices.filter((voice) => {
        const lang = (voice.lang || '').toLowerCase();
        const name = (voice.name || '').toLowerCase();
        return lang.startsWith('fr') || name.includes('french') || name.includes('francais') || name.includes('français');
      });

    const finish = (): void => {
      resolve(toFrenchVoices(speechSynthesis.getVoices()));
    };

    const attempt = (): void => {
      const voices = speechSynthesis.getVoices();
      if (voices.length > 0) {
        resolve(toFrenchVoices(voices));
        return;
      }

      tries += 1;
      if (tries >= 16) {
        finish();
        return;
      }

      window.setTimeout(attempt, 150);
    };

    const onVoicesChanged = (): void => {
      const voices = speechSynthesis.getVoices();
      if (voices.length > 0) {
        speechSynthesis.removeEventListener('voiceschanged', onVoicesChanged);
        resolve(toFrenchVoices(voices));
      }
    };

    speechSynthesis.addEventListener('voiceschanged', onVoicesChanged);
    attempt();
  });
}
