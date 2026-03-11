import { useEffect, useMemo, useRef, useState } from 'react';
import { ElevenWaveform } from './Waveform';

type VoiceOption = {
  id: string;
  label: string;
  color?: string;
  waveformData?: number[];
};

type ElevenAudioPlayerProps = {
  currentTimeLabel: string;
  remainingTimeLabel: string;
  currentChar: number;
  maxChar: number;
  disabled: boolean;
  onSeekChange: (value: number) => void;
  onSeekCommit: (value: number) => void;
  coverUrl?: string | null;
  title: string;
  subtitle: string;
  isPlaying: boolean;
  isPaused: boolean;
  isParsing: boolean;
  speedLabel: string;
  onSpeedDown: () => void;
  onSpeedUp: () => void;
  onBack15: () => void;
  onTogglePlayPause: () => void;
  onForward15: () => void;
  waveformData: number[];
  speakerPrefix: string;
  voiceOptions: VoiceOption[];
  selectedVoiceId: string;
  onVoiceChange: (voiceId: string) => void;
};

export function ElevenAudioPlayer(props: ElevenAudioPlayerProps): JSX.Element {
  const {
    currentTimeLabel,
    remainingTimeLabel,
    currentChar,
    maxChar,
    disabled,
    onSeekChange,
    onSeekCommit,
    coverUrl,
    title,
    subtitle,
    isPlaying,
    isPaused,
    isParsing,
    speedLabel,
    onSpeedDown,
    onSpeedUp,
    onBack15,
    onTogglePlayPause,
    onForward15,
    waveformData,
    speakerPrefix,
    voiceOptions,
    selectedVoiceId,
    onVoiceChange,
  } = props;

  const [isVoiceOpen, setIsVoiceOpen] = useState(false);
  const voiceMenuRef = useRef<HTMLDivElement | null>(null);

  const selectedVoice = useMemo(
    () => voiceOptions.find((voice) => voice.id === selectedVoiceId) ?? voiceOptions[0],
    [voiceOptions, selectedVoiceId],
  );

  useEffect(() => {
    const onWindowClick = (event: MouseEvent): void => {
      const target = event.target as Node | null;
      if (!target) return;
      if (!voiceMenuRef.current?.contains(target)) setIsVoiceOpen(false);
    };

    window.addEventListener('click', onWindowClick);
    return () => window.removeEventListener('click', onWindowClick);
  }, []);

  return (
    <>
      <div className="elv-scrub-bar">
        <span>{currentTimeLabel}</span>
        <input
          type="range"
          min={0}
          max={maxChar}
          value={currentChar}
          onChange={(event) => onSeekChange(Number(event.target.value))}
          onMouseUp={(event) => onSeekCommit(Number((event.target as HTMLInputElement).value))}
          onTouchEnd={(event) => onSeekCommit(Number((event.target as HTMLInputElement).value))}
          disabled={disabled}
        />
        <span>{remainingTimeLabel}</span>
      </div>

      <div className="elv-player-main">
        <div className="elv-track-meta">
          {coverUrl ? <img className="cover-image" src={coverUrl} alt={`Couverture ${title}`} /> : <div className="cover" />}
          <div>
            <strong>{title}</strong>
            <p>{subtitle}</p>
          </div>
        </div>

        <div className="elv-center-stack">
          <div className="controls-center">
            <button className="circle-btn" onClick={onBack15}>
              ↺15
            </button>
            <button className="play-btn" onClick={onTogglePlayPause} disabled={disabled || isParsing}>
              {!isPlaying ? '▶' : isPaused ? '▶' : '❚❚'}
            </button>
            <button className="circle-btn" onClick={onForward15}>
              15↻
            </button>
            <div className="speed-control" aria-label="Playback speed">
              <button className="speed-btn" onClick={onSpeedDown} type="button">
                −
              </button>
              <span className="speed-tag">{speedLabel}</span>
              <button className="speed-btn" onClick={onSpeedUp} type="button">
                +
              </button>
            </div>
          </div>
        </div>

        <div className="voice-chip" ref={voiceMenuRef}>
          <span>{speakerPrefix}</span>
          <button
            type="button"
            className="voice-chip-trigger"
            onClick={(event) => {
              event.stopPropagation();
              setIsVoiceOpen((open) => !open);
            }}
          >
            <span className="voice-dot" style={{ background: selectedVoice?.color ?? 'var(--active-word)' }} />
            <span className="voice-chip-label">{selectedVoice?.label ?? 'Select voice'}</span>
            <span className="voice-caret">▾</span>
          </button>

          {isVoiceOpen && (
            <div className="voice-dropdown" onClick={(event) => event.stopPropagation()}>
              {voiceOptions.map((voice) => (
                <button
                  key={voice.id}
                  type="button"
                  className={`voice-option ${voice.id === selectedVoiceId ? 'active' : ''}`}
                  onClick={() => {
                    onVoiceChange(voice.id);
                    setIsVoiceOpen(false);
                  }}
                >
                  <span className="voice-dot" style={{ background: voice.color ?? 'var(--active-word)' }} />
                  <span className="voice-option-label">{voice.label}</span>
                  {voice.id === selectedVoiceId && (
                    <ElevenWaveform
                      className="voice-option-wave"
                      height={18}
                      barWidth={2}
                      barGap={2}
                      data={waveformData}
                      barColor="var(--text)"
                    />
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
