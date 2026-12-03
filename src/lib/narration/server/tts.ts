/**
 * Reads a passage aloud with Gemini's TTS, over the Gemini API with the same
 * key the course writer uses (GOOGLE_GENERATIVE_AI_API_KEY). Ported from
 * iStartup's lib/narration/server/tts.ts, which goes through Genkit + Vertex.
 *
 * The model returns raw 16-bit PCM, never a playable file; `audio-encode.ts`
 * makes the MP3. Server-only.
 *
 * NO STYLE INSTRUCTION IS SENT: on a short passage Gemini's TTS sometimes reads
 * the instruction out loud. Narration here is one slide at a time, so the text
 * goes to the model bare and the voice carries the character.
 */

import { pcmFromDataUri, pcmSeconds } from './audio-encode';

export const TTS_MODEL = process.env.TTS_MODEL || 'gemini-2.5-flash-preview-tts';

const ATTEMPTS = 2;
const RATE_LIMIT_WAITS = 2;
const RATE_LIMIT_MAX_WAIT_MS = 20_000;

/** How long to wait before retrying a rate-limit refusal, else null. */
export function rateLimitWaitMs(status: number, message: string): number | null {
  if (status !== 429 && !/RESOURCE_EXHAUSTED|rate.?limit|quota/i.test(message)) return null;
  const suggested = /retry in ([\d.]+)s/i.exec(message) ?? /"retryDelay":\s*"(\d+)s"/i.exec(message);
  const seconds = suggested ? Number(suggested[1]) : 10;
  const ms = Math.min((Number.isFinite(seconds) ? seconds : 10) * 1000, RATE_LIMIT_MAX_WAIT_MS);
  return Math.round(ms + Math.random() * 1_500);
}

export interface NarratedPassage {
  /** Raw 16-bit little-endian PCM at 24 kHz, mono. */
  pcm: Buffer;
  seconds: number;
  usage: { inputTokens: number; outputTokens: number };
}

interface GeminiResponse {
  candidates?: { content?: { parts?: { inlineData?: { mimeType?: string; data?: string } }[] } }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

/** Synthesises one passage. Throws when no audio comes back twice; the player then uses the device voice. */
export async function narratePassage(text: string, voice: string): Promise<NarratedPassage> {
  const key = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!key) throw new Error('GOOGLE_GENERATIVE_AI_API_KEY is not set.');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${TTS_MODEL}:generateContent`;
  let lastError = '';
  let rateWaits = 0;

  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ text }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
        },
      }),
    }).catch((error: unknown) => ({ ok: false, status: 0, text: async () => String(error) }) as const);

    if (!res.ok) {
      lastError = `${res.status} ${(await res.text()).slice(0, 400)}`;
      const wait = rateLimitWaitMs(res.status, lastError);
      if (wait !== null && rateWaits < RATE_LIMIT_WAITS) {
        rateWaits += 1;
        attempt -= 1;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
      continue;
    }

    const body = (await (res as Response).json()) as GeminiResponse;
    const part = body.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
    const pcm = part ? pcmFromDataUri(`data:${part.mimeType ?? 'audio/L16'};base64,${part.data}`) : null;
    if (pcm) {
      return {
        pcm,
        seconds: pcmSeconds(pcm.length),
        usage: {
          inputTokens: body.usageMetadata?.promptTokenCount ?? 0,
          outputTokens: body.usageMetadata?.candidatesTokenCount ?? 0,
        },
      };
    }
    // Audio was asked for and something else came back: a refusal or a safety block.
    lastError = part?.mimeType ? `unexpected audio format ${part.mimeType}` : 'no audio in the response';
  }

  throw new Error(`Narration failed: ${lastError}`);
}
