/**
 * Who reads the slides aloud: a recorded Gemini voice, shown as a holographic
 * Einstein (components/talking-avatar). Shared by server and client: the player
 * fingerprints each slide's words with this voice, and the narration route
 * refuses a request whose fingerprint isn't the one it would record, so a clip
 * URL names exactly one recording and can be cached forever.
 */

import { narrationFingerprint } from './narration';

export const NARRATOR = {
  name: 'Einstein',
  /** A Gemini prebuilt voice: knowledgeable, male, to suit the face. */
  voice: 'Sadaltager',
} as const;

/** Longer than this and a slide is read by the device voice instead. */
export const NARRATION_MAX_CHARS = 1_200;

export function slideClipHash(speech: string): string {
  return narrationFingerprint(speech, NARRATOR.voice);
}

export function slideClipUrl(courseId: string, lessonId: string, slide: number, speech: string): string {
  const q = new URLSearchParams({ slide: String(slide), h: slideClipHash(speech) });
  return `/api/courses/${courseId}/lessons/${lessonId}/narration?${q}`;
}
