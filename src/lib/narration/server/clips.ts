import { prisma } from '@/lib/db';
import { NARRATOR, slideClipHash } from '@/lib/narration/narrator';
import { encodeNarrationMp3 } from './audio-encode';
import { narratePassage, TTS_MODEL } from './tts';

/**
 * Recorded slide narration, made on first listen and kept in Postgres by the
 * fingerprint of its words and voice. The same words are recorded once for
 * every learner who hears them; an edited slide has new words, so a new
 * fingerprint, so a new recording, never stale audio. MP3 at 64 kbps: a
 * 1,200-character slide is about 80 s, ~640 KB. Server-only.
 */

export interface Clip {
  mp3: Buffer;
  seconds: number;
}

/** Recordings already in progress on this instance, so two listeners don't pay twice. */
const inFlight = new Map<string, Promise<Clip>>();

export async function slideClip(speech: string, courseId: string): Promise<Clip> {
  const hash = slideClipHash(speech);
  const stored = await prisma.narrationClip.findUnique({ where: { hash } });
  if (stored) return { mp3: Buffer.from(stored.mp3), seconds: stored.seconds };

  const pending = inFlight.get(hash);
  if (pending) return pending;
  const work = record(speech, hash, courseId).finally(() => inFlight.delete(hash));
  inFlight.set(hash, work);
  return work;
}

async function record(speech: string, hash: string, courseId: string): Promise<Clip> {
  let usage = { inputTokens: 0, outputTokens: 0 };
  let ok = false;
  try {
    const passage = await narratePassage(speech, NARRATOR.voice);
    usage = passage.usage;
    const mp3 = await encodeNarrationMp3([passage.pcm]);
    const seconds = Math.round(passage.seconds * 10) / 10;
    ok = true;
    await prisma.narrationClip
      .upsert({
        where: { hash },
        create: { hash, mp3, seconds, voice: NARRATOR.voice, characters: speech.length },
        update: {},
      })
      .catch((error) => console.error('Narration clip write failed:', error));
    return { mp3, seconds };
  } finally {
    // Metered with the course that first asked for it; cost tracking never fails the recording.
    await prisma.aiUsage
      .create({ data: { courseId, kind: 'narration', model: TTS_MODEL, ...usage, ok } })
      .catch(() => {});
  }
}
