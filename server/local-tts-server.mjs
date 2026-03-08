import cors from 'cors';
import express from 'express';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { spawn } from 'node:child_process';

const app = express();
const port = Number(process.env.LOCAL_TTS_PORT || 8787);

const projectRoot = process.cwd();
const pythonBin = process.env.LOCAL_TTS_PYTHON || join(projectRoot, 'local-tts', 'venv', 'bin', 'python3');
const pythonSynthScript = process.env.LOCAL_TTS_PYTHON_SCRIPT || join(projectRoot, 'server', 'piper_synth.py');
const modelsDir = process.env.PIPER_MODELS_DIR || join(projectRoot, 'local-tts', 'models');

app.use(cors());
app.use(express.json({ limit: '2mb' }));

function listVoices() {
  if (!existsSync(modelsDir)) return [];

  return readdirSync(modelsDir)
    .filter((file) => file.endsWith('.onnx'))
    .filter((file) => statSync(join(modelsDir, file)).size > 1024 * 1024)
    .map((file) => {
      const id = basename(file, '.onnx');
      return { id, label: id };
    });
}

app.get('/api/local-tts/health', (_req, res) => {
  res.json({
    ok: true,
    pythonFound: existsSync(pythonBin),
    voices: listVoices(),
  });
});

app.get('/api/local-tts/voices', (_req, res) => {
  res.json({ voices: listVoices() });
});

app.post('/api/local-tts/synthesize', async (req, res) => {
  const text = String(req.body?.text || '').trim();
  const voiceId = String(req.body?.voiceId || 'fr_FR-siwis-medium').trim();
  const rate = Number(req.body?.rate || 1);

  if (!text) {
    res.status(400).json({ error: 'Text is required.' });
    return;
  }

  if (!existsSync(pythonBin)) {
    res.status(500).json({
      error: `Python TTS introuvable: ${pythonBin}. Lance npm run setup:local-tts`,
    });
    return;
  }

  const modelPath = join(modelsDir, `${voiceId}.onnx`);
  if (!existsSync(modelPath)) {
    res.status(404).json({
      error: `Modèle introuvable: ${modelPath}. Lance npm run setup:local-tts`,
    });
    return;
  }

  const tempDir = await mkdtemp(join(tmpdir(), 'immersive-tts-'));
  const outputFile = join(tempDir, 'speech.wav');

  try {
    const lengthScale = 1 / Math.max(0.7, Math.min(1.7, rate));

    await new Promise((resolve, reject) => {
      const args = [pythonSynthScript, '--model', modelPath, '--output_file', outputFile, '--length_scale', String(lengthScale)];
      const child = spawn(pythonBin, args, { stdio: ['pipe', 'pipe', 'pipe'] });

      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });

      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve(null);
        else reject(new Error(stderr || `Python synth exited with code ${code}`));
      });

      child.stdin.write(text);
      child.stdin.end();
    });

    res.setHeader('Content-Type', 'audio/wav');
    const fileStream = createReadStream(outputFile);
    fileStream.on('error', (err) => {
      res.status(500).json({ error: String(err) });
    });
    fileStream.pipe(res);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Synthesis failed.' });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

app.listen(port, () => {
  console.log(`Local TTS API running on http://localhost:${port}`);
});
