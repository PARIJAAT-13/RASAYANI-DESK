import { spawn } from 'node:child_process';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { detectVoiceLocale } from '@rasayani/shared/voiceReminder';
import type { VoiceLocale, VoiceProfile } from '@rasayani/shared/types';

export const DEFAULT_LOCAL_VOICE_CLONE_URL = 'http://127.0.0.1:8020/synthesize';

export const EDGE_NEURAL_VOICE_MAP: Record<Exclude<VoiceLocale, 'auto'>, string> = {
  'en-IN': 'en-IN-NeerjaNeural',
  'hi-IN': 'hi-IN-SwaraNeural',
  'te-IN': 'te-IN-ShrutiNeural',
};

export type VoiceSynthProvider =
  | 'uploaded_clip'
  | 'clone_local'
  | 'clone_cloud'
  | 'edge_tts';

export type VoiceSynthesisResult =
  | {
      ok: true;
      provider: VoiceSynthProvider;
      buffer: Buffer;
      mimetype: string;
      fallbackReason: string | null;
    }
  | {
      ok: false;
      fallbackReason: string;
    };

export type TranscodeFn = (
  inputBuffer: Buffer,
  sourceMimeType: string
) => Promise<{ buffer: Buffer; mimetype: string }>;

export type EdgeSynthesizeFn = (
  script: string,
  locale: Exclude<VoiceLocale, 'auto'>,
  timeoutMs: number
) => Promise<{ buffer: Buffer; mimetype: string }>;

export interface ResolveAndSynthesizeInput {
  script: string;
  locale?: VoiceLocale;
  profile?: VoiceProfile | null;
  vaultConfig?: Record<string, string | undefined>;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  edgeSynthesizeFn?: EdgeSynthesizeFn;
  transcodeFn?: TranscodeFn;
}

let ffmpegAvailableCache: boolean | null = null;

async function checkFfmpegOnPath(): Promise<boolean> {
  if (ffmpegAvailableCache !== null) return ffmpegAvailableCache;
  ffmpegAvailableCache = await new Promise<boolean>((resolve) => {
    try {
      const proc = spawn('ffmpeg', ['-version'], { stdio: 'ignore' });
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        resolve(false);
      }, 2500);
      proc.on('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    } catch {
      resolve(false);
    }
  });
  return ffmpegAvailableCache;
}

/**
 * Transcodes arbitrary audio buffer to WhatsApp-native OGG/Opus PTT if `ffmpeg` is on PATH.
 * If `ffmpeg` is unavailable or fails, returns the raw buffer cleanly without crashing.
 */
export async function defaultTranscodeToOggOpus(
  inputBuffer: Buffer,
  sourceMimeType: string
): Promise<{ buffer: Buffer; mimetype: string }> {
  const normalized = sourceMimeType.toLowerCase();
  if (normalized.includes('ogg') && normalized.includes('opus')) {
    return { buffer: inputBuffer, mimetype: 'audio/ogg; codecs=opus' };
  }

  const hasFfmpeg = await checkFfmpegOnPath();
  if (!hasFfmpeg) {
    return { buffer: inputBuffer, mimetype: sourceMimeType || 'audio/mpeg' };
  }

  return new Promise<{ buffer: Buffer; mimetype: string }>((resolve) => {
    try {
      const proc = spawn(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          'pipe:0',
          '-c:a',
          'libopus',
          '-b:a',
          '32k',
          '-vbr',
          'on',
          '-ac',
          '1',
          '-ar',
          '24000',
          '-f',
          'ogg',
          'pipe:1',
        ],
        { stdio: ['pipe', 'pipe', 'ignore'] }
      );

      const chunks: Buffer[] = [];
      let finished = false;
      const done = (res: { buffer: Buffer; mimetype: string }) => {
        if (finished) return;
        finished = true;
        resolve(res);
      };

      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        done({ buffer: inputBuffer, mimetype: sourceMimeType || 'audio/mpeg' });
      }, 10_000);

      proc.stdout.on('data', (chunk: Buffer) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      proc.on('error', () => {
        clearTimeout(timer);
        done({ buffer: inputBuffer, mimetype: sourceMimeType || 'audio/mpeg' });
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        const out = Buffer.concat(chunks);
        if (code === 0 && out.byteLength > 0) {
          done({ buffer: out, mimetype: 'audio/ogg; codecs=opus' });
        } else {
          done({ buffer: inputBuffer, mimetype: sourceMimeType || 'audio/mpeg' });
        }
      });

      proc.stdin.on('error', () => {
        // Ignore broken pipe on ffmpeg exit
      });
      proc.stdin.end(inputBuffer);
    } catch {
      resolve({ buffer: inputBuffer, mimetype: sourceMimeType || 'audio/mpeg' });
    }
  });
}

/**
 * ₹0 Microsoft Edge Neural TTS synthesizer (`en-IN-NeerjaNeural`, `hi-IN-SwaraNeural`, `te-IN-ShrutiNeural`).
 */
export async function defaultEdgeSynthesize(
  script: string,
  locale: Exclude<VoiceLocale, 'auto'>,
  timeoutMs: number
): Promise<{ buffer: Buffer; mimetype: string }> {
  const voiceName = EDGE_NEURAL_VOICE_MAP[locale] ?? EDGE_NEURAL_VOICE_MAP['en-IN'];
  const tts = new MsEdgeTTS({
    connectionTimeoutMs: timeoutMs,
    synthesisTimeoutMs: timeoutMs,
    enableLogger: false,
  });

  try {
    await tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(script);

    const buffer = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const timer = setTimeout(() => {
        reject(new Error(`Edge TTS synthesis timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      audioStream.on('data', (chunk: Buffer) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      audioStream.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      audioStream.on('end', () => {
        clearTimeout(timer);
        resolve(Buffer.concat(chunks));
      });
      audioStream.on('close', () => {
        clearTimeout(timer);
        resolve(Buffer.concat(chunks));
      });
    });

    if (buffer.byteLength === 0) {
      throw new Error('Edge TTS returned empty audio stream');
    }

    return { buffer, mimetype: 'audio/mpeg' };
  } finally {
    try {
      tts.close();
    } catch {
      // ignore close errors
    }
  }
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves and synthesizes a WhatsApp PTT reminder voice buffer following Update 9's
 * strict Zero-Drop ₹0 Fallback Chain:
 *   Uploaded Voice Clone (local/cloud) -> Uploaded Raw Clip -> Free Microsoft Edge Neural TTS -> Text Card.
 */
export async function resolveAndSynthesizeReminderVoice(
  input: ResolveAndSynthesizeInput
): Promise<VoiceSynthesisResult> {
  const timeoutMs = input.timeoutMs ?? 15_000;
  const fetchImpl = input.fetchFn ?? fetch;
  const edgeImpl = input.edgeSynthesizeFn ?? defaultEdgeSynthesize;
  const transcodeImpl = input.transcodeFn ?? defaultTranscodeToOggOpus;

  const effectiveLocale = detectVoiceLocale(
    input.script,
    input.locale && input.locale !== 'auto'
      ? input.locale
      : input.profile?.language_code ?? 'auto'
  );

  const profile = input.profile ?? null;
  const vault = input.vaultConfig ?? {};
  const reasons: string[] = [];

  // ─── PATH 1: Exact Uploaded Clip (instant ₹0, zero external calls) ───
  if (profile?.mode === 'uploaded_clip') {
    if (profile.audio_base64 && profile.audio_base64.trim().length > 0) {
      const rawBuf = Buffer.from(profile.audio_base64, 'base64');
      if (rawBuf.byteLength > 0) {
        const transcoded = await transcodeImpl(
          rawBuf,
          profile.audio_mime_type || 'audio/ogg; codecs=opus'
        );
        return {
          ok: true,
          provider: 'uploaded_clip',
          buffer: transcoded.buffer,
          mimetype: transcoded.mimetype,
          fallbackReason: null,
        };
      }
    }
    reasons.push('uploaded_clip_missing_audio');
  }

  // ─── PATH 2: Local Voice Clone Microservice (XTTS-v2 / Chatterbox / F5-TTS) ───
  if (profile?.mode === 'clone_local') {
    if (!profile.audio_base64 || profile.audio_base64.trim().length === 0) {
      reasons.push('clone_local_missing_reference_audio');
    } else {
      const cloneUrl =
        (vault.VOICE_CLONE_API_URL ?? process.env.VOICE_CLONE_API_URL ?? '').trim() ||
        DEFAULT_LOCAL_VOICE_CLONE_URL;

      try {
        const res = await fetchWithTimeout(
          fetchImpl,
          cloneUrl,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text: input.script,
              language: effectiveLocale,
              speaker_wav_base64: profile.audio_base64,
            }),
          },
          timeoutMs
        );

        if (!res.ok) {
          reasons.push(`clone_local_http_${res.status}`);
        } else {
          const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
          let audioBuf: Buffer | null = null;
          let sourceMime = 'audio/wav';

          if (contentType.includes('application/json')) {
            const json = (await res.json()) as {
              audio_base64?: string;
              mime_type?: string;
            };
            if (json.audio_base64) {
              audioBuf = Buffer.from(json.audio_base64, 'base64');
              sourceMime = json.mime_type || 'audio/wav';
            }
          } else {
            const arr = await res.arrayBuffer();
            audioBuf = Buffer.from(arr);
            sourceMime = contentType || 'audio/wav';
          }

          if (audioBuf && audioBuf.byteLength > 0) {
            const transcoded = await transcodeImpl(audioBuf, sourceMime);
            return {
              ok: true,
              provider: 'clone_local',
              buffer: transcoded.buffer,
              mimetype: transcoded.mimetype,
              fallbackReason: null,
            };
          }
          reasons.push('clone_local_empty_audio');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        reasons.push(`clone_local_offline:${msg.slice(0, 120)}`);
      }
    }
  }

  // ─── PATH 3: Optional Cloud Voice Clone Provider ───
  if (profile?.mode === 'clone_cloud') {
    const apiKey = (
      vault.VOICE_CLONE_API_KEY ??
      process.env.VOICE_CLONE_API_KEY ??
      ''
    ).trim();
    const voiceId = (
      profile.external_voice_id ??
      vault.VOICE_CLONE_VOICE_ID ??
      process.env.VOICE_CLONE_VOICE_ID ??
      ''
    ).trim();
    const rawEndpoint = (
      vault.VOICE_CLONE_API_URL ??
      process.env.VOICE_CLONE_API_URL ??
      ''
    ).trim();

    if (!apiKey || !rawEndpoint) {
      reasons.push('clone_cloud_unconfigured');
    } else {
      try {
        const isElevenLabs = /elevenlabs\.io/i.test(rawEndpoint);
        const targetUrl =
          isElevenLabs && voiceId && !rawEndpoint.includes(voiceId)
            ? `${rawEndpoint.replace(/\/+$/, '')}/${encodeURIComponent(voiceId)}`
            : rawEndpoint;

        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };
        if (isElevenLabs) {
          headers['xi-api-key'] = apiKey;
        } else {
          headers.Authorization = `Bearer ${apiKey}`;
        }

        const res = await fetchWithTimeout(
          fetchImpl,
          targetUrl,
          {
            method: 'POST',
            headers,
            body: JSON.stringify(
              isElevenLabs
                ? {
                    text: input.script,
                    model_id: 'eleven_multilingual_v2',
                  }
                : {
                    text: input.script,
                    language: effectiveLocale,
                    voice_id: voiceId || undefined,
                  }
            ),
          },
          timeoutMs
        );

        if (!res.ok) {
          reasons.push(`clone_cloud_http_${res.status}`);
        } else {
          const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
          let audioBuf: Buffer | null = null;
          let sourceMime = 'audio/mpeg';

          if (contentType.includes('application/json')) {
            const json = (await res.json()) as {
              audio_base64?: string;
              mime_type?: string;
            };
            if (json.audio_base64) {
              audioBuf = Buffer.from(json.audio_base64, 'base64');
              sourceMime = json.mime_type || 'audio/mpeg';
            }
          } else {
            const arr = await res.arrayBuffer();
            audioBuf = Buffer.from(arr);
            sourceMime = contentType || 'audio/mpeg';
          }

          if (audioBuf && audioBuf.byteLength > 0) {
            const transcoded = await transcodeImpl(audioBuf, sourceMime);
            return {
              ok: true,
              provider: 'clone_cloud',
              buffer: transcoded.buffer,
              mimetype: transcoded.mimetype,
              fallbackReason: null,
            };
          }
          reasons.push('clone_cloud_empty_audio');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        reasons.push(`clone_cloud_error:${msg.slice(0, 120)}`);
      }
    }
  }

  // ─── AUTOMATIC FALLBACK: Free Microsoft Edge Neural TTS (msedge-tts) ───
  try {
    const edgeAudio = await edgeImpl(input.script, effectiveLocale, timeoutMs);
    const transcoded = await transcodeImpl(edgeAudio.buffer, edgeAudio.mimetype);
    return {
      ok: true,
      provider: 'edge_tts',
      buffer: transcoded.buffer,
      mimetype: transcoded.mimetype,
      fallbackReason:
        reasons.length > 0 ? `${reasons.join('; ')} -> edge_tts` : null,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    reasons.push(`edge_tts_failed:${msg.slice(0, 120)}`);
  }

  // Secondary safety net: if Edge TTS is unreachable AND a cloud profile had a raw clip attached, play it
  if (
    profile?.mode === 'clone_cloud' &&
    profile.audio_base64 &&
    profile.audio_base64.trim().length > 0
  ) {
    const rawBuf = Buffer.from(profile.audio_base64, 'base64');
    if (rawBuf.byteLength > 0) {
      const transcoded = await transcodeImpl(
        rawBuf,
        profile.audio_mime_type || 'audio/ogg; codecs=opus'
      );
      return {
        ok: true,
        provider: 'uploaded_clip',
        buffer: transcoded.buffer,
        mimetype: transcoded.mimetype,
        fallbackReason: `${reasons.join('; ')} -> uploaded_clip`,
      };
    }
  }

  return {
    ok: false,
    fallbackReason: reasons.join('; ') || 'voice_synthesis_unavailable',
  };
}
