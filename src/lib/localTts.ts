export type LocalVoice = {
  id: string;
  label: string;
  engine?: 'qwen' | 'piper' | 'kokoro';
  voiceId?: string;
};

export async function fetchLocalVoices(): Promise<LocalVoice[]> {
  const response = await fetch('/api/local-tts/voices');
  if (!response.ok) {
    throw new Error('Local TTS API indisponible');
  }

  const payload = (await response.json()) as { voices?: LocalVoice[] };
  return payload.voices ?? [];
}

export async function synthesizeLocalAudio(
  text: string,
  voiceId: string,
  rate: number,
  engine?: 'qwen' | 'piper' | 'kokoro',
): Promise<Blob> {
  const response = await fetch('/api/local-tts/synthesize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voiceId, rate, engine }),
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => ({ error: 'Synthesis failed' }))) as { error?: string };
    throw new Error(payload.error ?? 'Synthesis failed');
  }

  return response.blob();
}
