import { ChangeEvent, useEffect, useMemo, useRef, useState } from 'react';
import { parseBook } from './lib/documentParsers';
import { listLibraryBooks, saveBookToLibrary, type StoredBook } from './lib/libraryStore';
import { fetchLocalVoices, synthesizeLocalAudio, type LocalVoice } from './lib/localTts';
import { loadPreferences, savePreferences, saveBookState, loadBookState } from './lib/storage';
import { loadVoices, SpeechOrchestrator, testVoice } from './lib/speech';
import { extractChapters, extractSentences, findIndexByChar } from './lib/structure';
import { tokenizeWithOffsets } from './lib/tokenize';
import type { ParsedBook, ReaderPreferences, ThemeMode, Token, VoiceEngine } from './lib/types';
import { ElevenAudioPlayer } from './components/eleven/AudioPlayer';

const FONT_OPTIONS = [
  { label: 'Literata', value: '"Literata", serif' },
  { label: 'Atkinson Hyperlegible', value: '"Atkinson Hyperlegible", sans-serif' },
  { label: 'Merriweather', value: '"Merriweather", serif' },
  { label: 'Lexend', value: '"Lexend", sans-serif' },
  { label: 'Source Sans 3', value: '"Source Sans 3", sans-serif' },
];

const THEME_OPTIONS: Array<{ label: string; value: ThemeMode }> = [
  { label: 'System', value: 'system' },
  { label: 'Light', value: 'light' },
  { label: 'Dark', value: 'dark' },
];

const ENGINE_OPTIONS: Array<{ label: string; value: VoiceEngine }> = [
  { label: 'Browser', value: 'browser' },
  { label: 'Local AI (Qwen + Piper + Kokoro)', value: 'local' },
];

const VOICE_COLOR_PALETTE = ['#5bc0de', '#f7b267', '#8bd3dd', '#f08080', '#b8e986', '#c3aed6', '#70c1b3', '#ffd166'];

function hashString(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) hash = (hash << 5) - hash + input.charCodeAt(i);
  return Math.abs(hash);
}

function colorForVoice(voiceId: string): string {
  return VOICE_COLOR_PALETTE[hashString(voiceId) % VOICE_COLOR_PALETTE.length];
}

function previewWaveForVoice(voiceId: string): number[] {
  const seed = hashString(voiceId) % 97;
  return new Array(20).fill(0).map((_, i) => {
    const t = (i + 1) * (0.23 + (seed % 7) * 0.04);
    return Math.min(0.95, Math.max(0.12, 0.28 + Math.abs(Math.sin(t + seed * 0.01)) * 0.64));
  });
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mm = Math.floor(safe / 60);
  const ss = safe % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

function resolveTheme(themeMode: ThemeMode): 'light' | 'dark' {
  if (themeMode === 'light' || themeMode === 'dark') return themeMode;
  if (window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  return 'light';
}

function nextThemeMode(current: ThemeMode): ThemeMode {
  if (current === 'light') return 'dark';
  if (current === 'dark') return 'light';
  return resolveTheme(current) === 'dark' ? 'light' : 'dark';
}

function pickChunk(text: string, startAt: number, maxChars = 1200): { text: string; end: number } {
  const part = text.slice(startAt, startAt + maxChars + 220);
  if (!part.trim()) return { text: '', end: startAt };

  const punctuation = [...part.matchAll(/[.!?]\s/g)];
  const best = punctuation.find((match) => (match.index ?? 0) > 650);
  const cut = best?.index ? best.index + 1 : Math.min(maxChars, part.length);

  const chunk = part.slice(0, cut).trim();
  return {
    text: chunk,
    end: startAt + Math.max(1, chunk.length),
  };
}

export default function App(): JSX.Element {
  const [book, setBook] = useState<ParsedBook | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [localVoices, setLocalVoices] = useState<LocalVoice[]>([]);
  const [libraryBooks, setLibraryBooks] = useState<StoredBook[]>([]);
  const [prefs, setPrefs] = useState<ReaderPreferences>(() => loadPreferences());
  const [isParsing, setIsParsing] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [activeTokenIndex, setActiveTokenIndex] = useState(0);
  const [currentChar, setCurrentChar] = useState(0);
  const [showSettings, setShowSettings] = useState(false);
  const [liveWaveformData, setLiveWaveformData] = useState<number[]>(() => new Array(56).fill(0.06));

  const orchestratorRef = useRef(new SpeechOrchestrator());
  const sentenceRefs = useRef<Map<string, HTMLParagraphElement>>(new Map());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const localAudioRef = useRef<HTMLAudioElement | null>(null);
  const localTimerRef = useRef<number | null>(null);
  const localUrlRef = useRef<string | null>(null);
  const localStopRef = useRef(false);
  const localVoicesRetryRef = useRef<number>(0);
  const localVoicesRetryTimerRef = useRef<number | null>(null);
  const rateRef = useRef<number>(prefs.rate);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);
  const visualizerFrameRef = useRef<number | null>(null);

  const tokens = useMemo(() => (book ? tokenizeWithOffsets(book.text) : []), [book]);
  const chapters = useMemo(() => (book ? extractChapters(book.text) : []), [book]);
  const sentences = useMemo(() => (book ? extractSentences(book.text, chapters) : []), [book, chapters]);

  const selectedVoice = useMemo(() => {
    if (voices.length === 0) return null;
    return voices.find((voice) => voice.voiceURI === prefs.voiceURI) ?? voices[0];
  }, [voices, prefs.voiceURI]);

  const activeToken = useMemo<Token | null>(() => tokens[activeTokenIndex] ?? null, [tokens, activeTokenIndex]);

  const activeChapterIndex = useMemo(() => {
    if (!chapters.length) return 0;
    return findIndexByChar(chapters, currentChar);
  }, [chapters, currentChar]);

  const activeSentenceIndex = useMemo(() => {
    if (!sentences.length) return 0;
    return findIndexByChar(sentences, currentChar);
  }, [sentences, currentChar]);

  const chapterSentences = useMemo(
    () => sentences.filter((sentence) => sentence.chapterIndex === activeChapterIndex),
    [sentences, activeChapterIndex],
  );

  const progress = useMemo(() => {
    if (!book?.text.length) return 0;
    return Math.round((currentChar / book.text.length) * 100);
  }, [book, currentChar]);

  const approxTotalSeconds = useMemo(() => {
    if (!tokens.length) return 0;
    const wordsPerMinute = 180 * prefs.rate;
    return (tokens.length / wordsPerMinute) * 60;
  }, [tokens.length, prefs.rate]);

  const approxCurrentSeconds = useMemo(() => {
    if (!tokens.length) return 0;
    const clampedIndex = clamp(activeTokenIndex, 0, Math.max(0, tokens.length - 1));
    return (clampedIndex / Math.max(1, tokens.length - 1)) * approxTotalSeconds;
  }, [activeTokenIndex, tokens.length, approxTotalSeconds]);

  const resolvedLocalVoiceId = useMemo(() => {
    if (localVoices.length === 0) return prefs.localVoiceId;
    const match = localVoices.find((voice) => voice.id === prefs.localVoiceId);
    return match ? match.id : localVoices[0].id;
  }, [localVoices, prefs.localVoiceId]);

  const selectedLocalVoice = useMemo(
    () => localVoices.find((voice) => voice.id === resolvedLocalVoiceId) ?? localVoices[0],
    [localVoices, resolvedLocalVoiceId],
  );

  const playerVoiceOptions = useMemo(() => {
    if (prefs.voiceEngine === 'local') {
      return localVoices.map((voice) => ({
        id: voice.id,
        label: voice.label,
        color: colorForVoice(voice.id),
        waveformData: previewWaveForVoice(voice.id),
      }));
    }
    return voices.map((voice) => ({
      id: voice.voiceURI,
      label: voice.name,
      color: colorForVoice(voice.voiceURI),
      waveformData: previewWaveForVoice(voice.voiceURI),
    }));
  }, [prefs.voiceEngine, localVoices, voices]);

  const playerSelectedVoiceId = prefs.voiceEngine === 'local' ? resolvedLocalVoiceId : selectedVoice?.voiceURI ?? '';

  const syntheticWaveformData = useMemo(() => {
    const base = new Array(56).fill(0).map((_, i) => {
      if (!isPlaying) return 0.08;
      const t = i / 3 + currentChar / 35;
      return Math.min(1, 0.3 + Math.abs(Math.sin(t)) * 0.62);
    });
    return base;
  }, [isPlaying, currentChar]);

  const waveformData = prefs.voiceEngine === 'local' ? liveWaveformData : syntheticWaveformData;

  const stopVisualizer = (): void => {
    if (visualizerFrameRef.current !== null) {
      window.cancelAnimationFrame(visualizerFrameRef.current);
      visualizerFrameRef.current = null;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // no-op
      }
      sourceNodeRef.current = null;
    }
    if (analyserRef.current) {
      try {
        analyserRef.current.disconnect();
      } catch {
        // no-op
      }
      analyserRef.current = null;
    }
    setLiveWaveformData(new Array(56).fill(0.06));
  };

  const startVisualizer = (audio: HTMLAudioElement): void => {
    stopVisualizer();
    const AudioCtor =
      window.AudioContext ||
      (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;

    const ctx = audioCtxRef.current ?? new AudioCtor();
    audioCtxRef.current = ctx;
    if (ctx.state === 'suspended') void ctx.resume();

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.75;

    const source = ctx.createMediaElementSource(audio);
    source.connect(analyser);
    analyser.connect(ctx.destination);

    analyserRef.current = analyser;
    sourceNodeRef.current = source;

    const freq = new Uint8Array(analyser.frequencyBinCount);
    const bars = 56;

    const loop = (): void => {
      const node = analyserRef.current;
      if (!node) return;
      node.getByteFrequencyData(freq);
      const bucket = Math.max(1, Math.floor(freq.length / bars));
      const next = new Array(bars).fill(0).map((_, i) => {
        const start = i * bucket;
        const end = Math.min(freq.length, start + bucket);
        let sum = 0;
        for (let j = start; j < end; j += 1) sum += freq[j];
        const avg = sum / Math.max(1, end - start);
        return Math.min(1, Math.max(0.05, avg / 255));
      });
      setLiveWaveformData(next);
      visualizerFrameRef.current = window.requestAnimationFrame(loop);
    };

    visualizerFrameRef.current = window.requestAnimationFrame(loop);
  };

  const cleanupLocalAudio = (): void => {
    if (localTimerRef.current !== null) {
      window.clearInterval(localTimerRef.current);
      localTimerRef.current = null;
    }
    if (localAudioRef.current) {
      localAudioRef.current.pause();
      localAudioRef.current.src = '';
      localAudioRef.current = null;
    }
    if (localUrlRef.current) {
      URL.revokeObjectURL(localUrlRef.current);
      localUrlRef.current = null;
    }
    stopVisualizer();
  };

  const loadBrowserVoices = async (): Promise<void> => {
    const list = await loadVoices();
    setVoices(list);

    if (!prefs.voiceURI && list[0]) {
      const nextPrefs = { ...prefs, voiceURI: list[0].voiceURI };
      setPrefs(nextPrefs);
      savePreferences(nextPrefs);
    }
  };

  const loadLocalVoiceList = async (): Promise<void> => {
    try {
      const list = await fetchLocalVoices();
      setLocalVoices(list);
      setErrorMessage('');
      localVoicesRetryRef.current = 0;
      if (localVoicesRetryTimerRef.current !== null) {
        window.clearTimeout(localVoicesRetryTimerRef.current);
        localVoicesRetryTimerRef.current = null;
      }
      if (list.length > 0) {
        const preferredVoice = list.find((voice) => voice.engine === 'piper') ?? list[0];
        setPrefs((prev) => ({
          ...prev,
          voiceEngine: 'local',
          localVoiceId: list.some((voice) => voice.id === prev.localVoiceId) ? prev.localVoiceId : preferredVoice.id,
        }));
      } else if (prefs.voiceEngine === 'local') {
        setErrorMessage('Aucune voix locale détectée. Vérifie le serveur local TTS.');
      }
    } catch (error) {
      if (localVoicesRetryRef.current < 8) {
        localVoicesRetryRef.current += 1;
        const delay = Math.min(3500, 400 * localVoicesRetryRef.current);
        localVoicesRetryTimerRef.current = window.setTimeout(() => {
          void loadLocalVoiceList();
        }, delay);
      }
      setErrorMessage(`${error instanceof Error ? error.message : 'Local TTS indisponible'} (moteurs locaux indisponibles).`);
    }
  };

  const refreshLibrary = async (): Promise<void> => {
    try {
      const books = await listLibraryBooks();
      setLibraryBooks(books);
    } catch {
      setLibraryBooks([]);
    }
  };

  useEffect(() => {
    void loadBrowserVoices();
    void loadLocalVoiceList();
    void refreshLibrary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    savePreferences(prefs);
  }, [prefs]);

  useEffect(() => {
    if (!book) return;
    saveBookState(book.id, { currentChar });
  }, [book, currentChar]);

  useEffect(() => {
    return () => {
      orchestratorRef.current.stop();
      cleanupLocalAudio();
      if (localVoicesRetryTimerRef.current !== null) {
        window.clearTimeout(localVoicesRetryTimerRef.current);
      }
      if (audioCtxRef.current) {
        void audioCtxRef.current.close();
        audioCtxRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const activeSentence = sentences[activeSentenceIndex];
    if (!activeSentence) return;

    const element = sentenceRefs.current.get(activeSentence.id);
    if (!element) return;

    element.scrollIntoView({ block: 'center', behavior: isPlaying ? 'smooth' : 'auto' });
  }, [activeSentenceIndex, sentences, isPlaying]);

  useEffect(() => {
    const theme = resolveTheme(prefs.themeMode);
    document.documentElement.setAttribute('data-theme', theme);
  }, [prefs.themeMode]);

  useEffect(() => {
    const previousRate = rateRef.current;
    rateRef.current = prefs.rate;
    if (Math.abs(previousRate - prefs.rate) < 1e-3) return;

    if (prefs.voiceEngine === 'local') {
      if (localAudioRef.current) localAudioRef.current.playbackRate = prefs.rate;
      return;
    }

    if (!book || !isPlaying || isPaused) return;
    startBrowserPlayback(currentChar);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefs.rate]);

  const stopAllPlayback = (): void => {
    localStopRef.current = true;
    orchestratorRef.current.stop();
    cleanupLocalAudio();
    setIsPlaying(false);
    setIsPaused(false);
  };

  const startBrowserPlayback = (safeStart: number): void => {
    if (!book || tokens.length === 0) return;

    orchestratorRef.current.start({
      text: book.text,
      startAtChar: safeStart,
      voice: selectedVoice,
      rate: prefs.rate,
      pitch: prefs.pitch,
      volume: prefs.volume,
      tokens,
      callbacks: {
        onStart: () => {
          setIsPlaying(true);
          setIsPaused(false);
        },
        onEnd: () => {
          setIsPlaying(false);
          setIsPaused(false);
        },
        onError: (message) => {
          setErrorMessage(message);
          setIsPlaying(false);
          setIsPaused(false);
        },
        onWordChange: (tokenIndex, charIndex) => {
          setActiveTokenIndex(tokenIndex);
          setCurrentChar(charIndex);
        },
      },
    });
  };

  const startLocalPlayback = async (startAt: number): Promise<void> => {
    if (!book || tokens.length === 0) return;

    const safeStart = clamp(startAt, 0, Math.max(0, book.text.length - 1));
    const voiceId = selectedLocalVoice?.id || localVoices[0]?.id || 'piper:fr_FR-siwis-medium';
    const voiceEngine = selectedLocalVoice?.engine;
    const chunk = pickChunk(book.text, safeStart, 1200);

    if (!chunk.text) {
      setIsPlaying(false);
      setIsPaused(false);
      return;
    }

    try {
      setIsPlaying(true);
      setIsPaused(false);
      const blob = await synthesizeLocalAudio(chunk.text, voiceId, 1, voiceEngine);
      if (localStopRef.current) return;

      cleanupLocalAudio();
      const url = URL.createObjectURL(blob);
      localUrlRef.current = url;

      const audio = new Audio(url);
      audio.volume = prefs.volume;
      audio.playbackRate = prefs.rate;
      localAudioRef.current = audio;
      startVisualizer(audio);

      const chunkStart = safeStart;
      const chunkEnd = chunk.end;

      audio.addEventListener('ended', () => {
        if (localStopRef.current) return;
        setCurrentChar(chunkEnd);

        if (chunkEnd >= book.text.length - 1) {
          setIsPlaying(false);
          setIsPaused(false);
          cleanupLocalAudio();
          return;
        }

        void startLocalPlayback(chunkEnd);
      });

      localTimerRef.current = window.setInterval(() => {
        if (!audio.duration || Number.isNaN(audio.duration)) return;
        const ratio = clamp(audio.currentTime / audio.duration, 0, 1);
        const charIndex = Math.round(chunkStart + ratio * (chunkEnd - chunkStart));
        setCurrentChar(charIndex);
        setActiveTokenIndex(findIndexByChar(tokens, charIndex));
      }, 90);

      await audio.play();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Erreur Local AI TTS');
      setIsPlaying(false);
      setIsPaused(false);
      cleanupLocalAudio();
    }
  };

  const startPlayback = (startAt: number): void => {
    if (!book || tokens.length === 0) return;

    const safeStart = clamp(startAt, 0, Math.max(0, book.text.length - 1));
    setErrorMessage('');
    stopAllPlayback();
    localStopRef.current = false;

    if (prefs.voiceEngine === 'local') {
      void startLocalPlayback(safeStart);
      return;
    }

    startBrowserPlayback(safeStart);
  };

  const onFileChange = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    if (!file) return;

    setErrorMessage('');
    setIsParsing(true);

    try {
      const parsed = await parseBook(file);
      if (!parsed.text) throw new Error('Impossible d’extraire du texte lisible depuis ce fichier.');
      const parsedTokens = tokenizeWithOffsets(parsed.text);
      await saveBookToLibrary(parsed);
      await refreshLibrary();

      setBook(parsed);
      const bookState = loadBookState(parsed.id);
      const restoredChar = bookState?.currentChar ?? 0;

      setCurrentChar(restoredChar);
      const restoredToken = parsedTokens.findIndex((t) => t.start >= restoredChar);
      setActiveTokenIndex(restoredToken < 0 ? 0 : restoredToken);
      stopAllPlayback();
      setShowSettings(false);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Erreur inconnue pendant l’import.');
    } finally {
      setIsParsing(false);
      event.target.value = '';
    }
  };

  const toggleTheme = (): void => {
    updatePref('themeMode', nextThemeMode(prefs.themeMode));
  };

  const togglePlayPause = (): void => {
    if (!book) return;

    if (!isPlaying) {
      startPlayback(currentChar);
      return;
    }

    if (prefs.voiceEngine === 'local') {
      if (!localAudioRef.current) return;
      if (!isPaused) {
        localAudioRef.current.pause();
        setIsPaused(true);
      } else {
        void localAudioRef.current.play();
        setIsPaused(false);
      }
      return;
    }

    if (!isPaused) {
      speechSynthesis.pause();
      setIsPaused(true);
      return;
    }

    speechSynthesis.resume();
    setIsPaused(false);
  };

  const seekTo = (nextChar: number, restartIfPlaying: boolean): void => {
    const normalized = Math.max(0, nextChar);
    setCurrentChar(normalized);

    const nextToken = tokens.findIndex((token) => token.start >= normalized);
    setActiveTokenIndex(nextToken === -1 ? Math.max(0, tokens.length - 1) : nextToken);

    if (restartIfPlaying && isPlaying && !isPaused) {
      startPlayback(normalized);
    }
  };

  const updatePref = <K extends keyof ReaderPreferences>(key: K, value: ReaderPreferences[K]): void => {
    setPrefs((prev) => ({ ...prev, [key]: value }));
  };

  const openFilePicker = (): void => {
    fileInputRef.current?.click();
  };

  const openStoredBook = (storedBook: StoredBook): void => {
    setBook(storedBook);
    const restoredChar = loadBookState(storedBook.id)?.currentChar ?? 0;
    setCurrentChar(restoredChar);
    const restoredToken = tokenizeWithOffsets(storedBook.text).findIndex((token) => token.start >= restoredChar);
    setActiveTokenIndex(restoredToken < 0 ? 0 : restoredToken);
    stopAllPlayback();
  };

  const runVoiceTest = async (): Promise<void> => {
    if (prefs.voiceEngine === 'local') {
      try {
        const voiceId = selectedLocalVoice?.id || localVoices[0]?.id || 'piper:fr_FR-siwis-medium';
        const voiceEngine = selectedLocalVoice?.engine;
        const blob = await synthesizeLocalAudio('Test de voix locale immersive.', voiceId, 1, voiceEngine);
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        audio.volume = prefs.volume;
        audio.playbackRate = prefs.rate;
        audio.addEventListener('ended', () => URL.revokeObjectURL(url));
        await audio.play();
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : 'Test local TTS impossible');
      }
      return;
    }

    testVoice(selectedVoice, prefs.rate, prefs.pitch, prefs.volume);
  };

  const refreshVoices = async (): Promise<void> => {
    if (prefs.voiceEngine === 'local') {
      await loadLocalVoiceList();
      return;
    }
    await loadBrowserVoices();
  };

  const renderSentence = (start: number, end: number): JSX.Element => {
    if (!book) return <span />;

    const sentenceText = book.text.slice(start, end);
    if (!activeToken) return <span>{sentenceText}</span>;
    if (activeToken.start < start || activeToken.end > end) return <span>{sentenceText}</span>;

    const relativeStart = clamp(activeToken.start - start, 0, sentenceText.length);
    const relativeEnd = clamp(activeToken.end - start, relativeStart, sentenceText.length);

    return (
      <>
        <span>{sentenceText.slice(0, relativeStart)}</span>
        <span className="active-word">{sentenceText.slice(relativeStart, relativeEnd)}</span>
        <span>{sentenceText.slice(relativeEnd)}</span>
      </>
    );
  };

  return (
    <div className={`reader-app ${prefs.focusMode ? 'focus' : ''}`}>
      <header className="topbar">
        <button className="top-icon" aria-label="Back">
          ‹
        </button>
        <h1>{book?.title ?? 'Library'}</h1>
        <div className="top-actions">
          <button className="top-link" onClick={toggleTheme}>
            {resolveTheme(prefs.themeMode) === 'dark' ? 'Light' : 'Dark'}
          </button>
          <button className="top-link" onClick={openFilePicker}>
            Import
          </button>
          <button className="top-icon" onClick={() => setShowSettings((prev) => !prev)} aria-label="More">
            ⋯
          </button>
        </div>
      </header>

      <div className="reader-body">
        <aside className="chapters-sidebar">
          <p>Library</p>
          <div className="chapter-list library-list">
            {libraryBooks.length === 0 && <span className="empty-library">Aucun livre sauvegardé</span>}
            {libraryBooks.map((storedBook) => (
              <button
                key={storedBook.id}
                className={`chapter-row library-row ${book?.id === storedBook.id ? 'active' : ''}`}
                onClick={() => openStoredBook(storedBook)}
              >
                {storedBook.coverUrl ? (
                  <img className="library-cover" src={storedBook.coverUrl} alt={`Couverture ${storedBook.title}`} />
                ) : (
                  <div className="library-cover placeholder" />
                )}
                <span className="library-title">{storedBook.title}</span>
              </button>
            ))}
          </div>
          <p>Chapters</p>
          <div className="chapter-list">
            {chapters.map((chapter, index) => (
              <button
                key={chapter.id}
                className={`chapter-row ${index === activeChapterIndex ? 'active' : ''}`}
                onClick={() => seekTo(chapter.start, true)}
              >
                {chapter.title}
              </button>
            ))}
          </div>
        </aside>

        <main className="reading-pane-shell">
          <div className="reading-pane" style={{ fontFamily: prefs.fontFamily, fontSize: `${1.12 * prefs.fontScale}rem` }}>
            {!book && (
              <div className="empty-card">
                <p>Importe un livre pour commencer.</p>
                <button onClick={openFilePicker}>Importer un livre</button>
                {libraryBooks.length > 0 && (
                  <div className="empty-library-grid">
                    {libraryBooks.slice(0, 8).map((storedBook) => (
                      <button key={storedBook.id} className="empty-library-item" onClick={() => openStoredBook(storedBook)}>
                        {storedBook.coverUrl ? (
                          <img className="empty-library-cover" src={storedBook.coverUrl} alt={`Couverture ${storedBook.title}`} />
                        ) : (
                          <div className="empty-library-cover placeholder" />
                        )}
                        <span>{storedBook.title}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {book && (
              <div className="text-column">
                {chapterSentences.map((sentence) => {
                  const isActiveSentence = currentChar >= sentence.start && currentChar < sentence.end;
                  return (
                    <p
                      key={sentence.id}
                      ref={(node) => {
                        if (node) sentenceRefs.current.set(sentence.id, node);
                        else sentenceRefs.current.delete(sentence.id);
                      }}
                      className={`sentence-line ${isActiveSentence ? 'active' : ''}`}
                      onClick={() => seekTo(sentence.start, true)}
                    >
                      {renderSentence(sentence.start, sentence.end)}
                    </p>
                  );
                })}
              </div>
            )}
          </div>
          {book && <div className="reading-fade reading-fade-top" aria-hidden="true" />}
          {book && <div className="reading-fade reading-fade-bottom" aria-hidden="true" />}
        </main>
      </div>

      <footer className="player-dock">
        <ElevenAudioPlayer
          currentTimeLabel={formatClock(approxCurrentSeconds)}
          remainingTimeLabel={`-${formatClock(Math.max(0, approxTotalSeconds - approxCurrentSeconds))}`}
          currentChar={currentChar}
          maxChar={book?.text.length ?? 0}
          disabled={!book}
          onSeekChange={(value) => seekTo(value, false)}
          onSeekCommit={(value) => seekTo(value, true)}
          coverUrl={book?.coverUrl}
          title={book?.title ?? 'No book selected'}
          subtitle={book?.sourceName ?? 'Import EPUB, PDF, TXT...'}
          isPlaying={isPlaying}
          isPaused={isPaused}
          isParsing={isParsing}
          speedLabel={`${prefs.rate.toFixed(2)}x`}
          onSpeedDown={() => updatePref('rate', clamp(Number((prefs.rate - 0.1).toFixed(2)), 0.7, 1.7))}
          onSpeedUp={() => updatePref('rate', clamp(Number((prefs.rate + 0.1).toFixed(2)), 0.7, 1.7))}
          onBack15={() => seekTo(Math.max(0, currentChar - 1500), true)}
          onTogglePlayPause={togglePlayPause}
          onForward15={() => seekTo(currentChar + 1500, true)}
          waveformData={waveformData}
          speakerPrefix={prefs.voiceEngine === 'local' ? 'Local AI' : 'Read by'}
          voiceOptions={playerVoiceOptions}
          selectedVoiceId={playerSelectedVoiceId}
          onVoiceChange={(voiceId) => {
            if (prefs.voiceEngine === 'local') updatePref('localVoiceId', voiceId);
            else updatePref('voiceURI', voiceId);
          }}
        />

        {showSettings && (
          <div className="settings-panel">
            <label>
              Theme
              <select value={prefs.themeMode} onChange={(event) => updatePref('themeMode', event.target.value as ThemeMode)}>
                {THEME_OPTIONS.map((mode) => (
                  <option key={mode.value} value={mode.value}>
                    {mode.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Voice Engine
              <select
                value={prefs.voiceEngine}
                onChange={(event) => updatePref('voiceEngine', event.target.value as VoiceEngine)}
              >
                {ENGINE_OPTIONS.map((engine) => (
                  <option key={engine.value} value={engine.value}>
                    {engine.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Font
              <select value={prefs.fontFamily} onChange={(event) => updatePref('fontFamily', event.target.value)}>
                {FONT_OPTIONS.map((font) => (
                  <option key={font.value} value={font.value}>
                    {font.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Size {prefs.fontScale.toFixed(2)}
              <input
                type="range"
                min={0.9}
                max={1.7}
                step={0.05}
                value={prefs.fontScale}
                onChange={(event) => updatePref('fontScale', Number(event.target.value))}
              />
            </label>
            <label>
              Speed {prefs.rate.toFixed(2)}
              <input
                type="range"
                min={0.7}
                max={1.7}
                step={0.05}
                value={prefs.rate}
                onChange={(event) => updatePref('rate', Number(event.target.value))}
              />
            </label>
            <label>
              Pitch {prefs.pitch.toFixed(2)}
              <input
                type="range"
                min={0.8}
                max={1.2}
                step={0.05}
                value={prefs.pitch}
                onChange={(event) => updatePref('pitch', Number(event.target.value))}
              />
            </label>
            <label>
              Volume {prefs.volume.toFixed(2)}
              <input
                type="range"
                min={0.1}
                max={1}
                step={0.05}
                value={prefs.volume}
                onChange={(event) => updatePref('volume', Number(event.target.value))}
              />
            </label>
            <div className="settings-actions">
              <button onClick={() => void runVoiceTest()}>Test voice</button>
              <button onClick={() => void refreshVoices()}>Refresh voices</button>
              <label>
                Focus
                <input
                  type="checkbox"
                  checked={prefs.focusMode}
                  onChange={(event) => updatePref('focusMode', event.target.checked)}
                />
              </label>
            </div>
          </div>
        )}

        <div className="status-line">
          <span>{progress}%</span>
          {errorMessage && <span className="error">{errorMessage}</span>}
        </div>

        <input
          ref={fileInputRef}
          className="hidden-file-input"
          type="file"
          onChange={onFileChange}
          accept=".epub,.pdf,.txt,.md,.html,.htm,.xhtml"
        />
      </footer>
    </div>
  );
}
