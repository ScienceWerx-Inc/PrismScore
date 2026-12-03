import { describe, expect, it } from 'vitest';

import { deckFromLesson, slideSpeech, type SlideSource } from '../courses/slides';
import { narrationFingerprint, speakable } from '../narration/narration';
import { NARRATION_MAX_CHARS, NARRATOR, slideClipHash, slideClipUrl } from '../narration/narrator';
import { pcmFromDataUri, pcmSeconds, encodeNarrationMp3 } from '../narration/server/audio-encode';
import { rateLimitWaitMs } from '../narration/server/tts';

const lesson: SlideSource = {
  title: 'Pricing for outcomes',
  moduleTitle: 'Revenue',
  durationMin: 12,
  isWorkshop: false,
  content: {
    body: 'Customers pay for outcomes. Features are only the means, e.g. a dashboard.\n\nInterview five customers before you set a price.',
    keyPoints: ['Talk to customers first', 'Sell outcomes, not features.'],
    callout: { kind: 'warning', text: 'Discounting early teaches buyers to wait.' },
    exercise: 'Write down the outcome your first customer pays for.',
  },
};

describe('slideSpeech', () => {
  const deck = deckFromLesson(lesson);

  it('gives every slide words to say, inside the recording limit', () => {
    for (const slide of deck) {
      const speech = slideSpeech(slide);
      expect(speech.trim().length).toBeGreaterThan(0);
      expect(speech.length).toBeLessThanOrEqual(NARRATION_MAX_CHARS);
    }
  });

  it('is the same every time, so the player and the narration route agree on fingerprints', () => {
    const a = deck.map(slideSpeech);
    const b = deckFromLesson({ ...lesson, content: { ...lesson.content } }).map(slideSpeech);
    expect(a).toEqual(b);
  });

  it('reads lists as a spoken run and shorthand the way a person says it', () => {
    expect(slideSpeech({ kind: 'list', title: 'Key points', points: ['Ship early', 'Measure it.'] })).toBe(
      'The key points. First, Ship early. Second, Measure it.',
    );
    expect(speakable('Fast vs. cheap, e.g. this & that')).toBe('Fast versus cheap, for example, this and that');
    expect(slideSpeech({ kind: 'highlight', tone: 'warning', text: 'Do not discount.' })).toBe('Watch out. Do not discount.');
  });
});

describe('clip fingerprints', () => {
  it('change with the words and the voice', () => {
    expect(slideClipHash('Hello.')).toBe(narrationFingerprint('Hello.', NARRATOR.voice));
    expect(slideClipHash('Hello.')).not.toBe(slideClipHash('Hello!'));
    expect(narrationFingerprint('Hello.', 'Kore')).not.toBe(slideClipHash('Hello.'));
  });

  it('builds the route URL the server checks', () => {
    const url = slideClipUrl('c1', 'l1', 3, 'Hello.');
    expect(url).toBe(`/api/courses/c1/lessons/l1/narration?slide=3&h=${slideClipHash('Hello.')}`);
    expect(slideClipHash('Hello.')).toMatch(/^[0-9a-z]{1,16}$/);
  });
});

describe('audio', () => {
  it('decodes Gemini PCM and encodes a playable MP3', async () => {
    const pcm = Buffer.alloc(24_000 * 2); // one second of silence
    const decoded = pcmFromDataUri(`data:audio/L16;codec=pcm;rate=24000;base64,${pcm.toString('base64')}`);
    expect(decoded?.length).toBe(pcm.length);
    expect(pcmSeconds(pcm.length)).toBe(1);
    const mp3 = await encodeNarrationMp3([decoded!]);
    expect(mp3.length).toBeGreaterThan(100);
    expect(pcmFromDataUri('data:text/plain;base64,aGk=')).toBeNull();
  });

  it('waits on rate limits and not on other errors', () => {
    expect(rateLimitWaitMs(429, 'Please retry in 2s')).toBeGreaterThanOrEqual(2000);
    expect(rateLimitWaitMs(500, 'internal')).toBeNull();
  });
});
