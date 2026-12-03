import { NextResponse } from 'next/server';
import { handleAuthError, requireUser } from '@/lib/auth/server';
import { deckFromLesson, slideSpeech, type SlideSource } from '@/lib/courses/slides';
import { lessonView } from '@/lib/courses/view';
import { NARRATION_MAX_CHARS, slideClipHash } from '@/lib/narration/narrator';
import { slideClip } from '@/lib/narration/server/clips';

export const dynamic = 'force-dynamic';
/** A first listen records the slide: one TTS call, plus a rate-limit wait at worst. */
export const maxDuration = 60;

/**
 * GET /api/courses/:courseId/lessons/:lessonId/narration?slide&h, one slide read aloud as MP3.
 *
 * The words never come from the request: the server builds the slide from the
 * lesson this learner can open, exactly as the player does, so no one can spend
 * TTS on text of their choosing. `h` is the player's fingerprint of those words;
 * a mismatch (the lesson changed under an open page) is a 409 and the player
 * uses the device voice. A match names one recording forever, so it is cached
 * immutably.
 */
export async function GET(request: Request, { params }: { params: { courseId: string; lessonId: string } }) {
  try {
    const user = await requireUser();
    const q = new URL(request.url).searchParams;
    const slide = Number(q.get('slide'));
    const h = q.get('h') ?? '';
    if (!Number.isInteger(slide) || slide < 0 || slide > 40 || !/^[0-9a-z]{1,16}$/.test(h)) {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });
    }

    const lesson = await lessonView(user, params.courseId, params.lessonId);
    if (!lesson?.content) return NextResponse.json({ error: 'Lesson not found.' }, { status: 404 });
    const target = deckFromLesson({ ...lesson, content: lesson.content as unknown as SlideSource['content'] })[slide];
    if (!target) return NextResponse.json({ error: 'No such slide.' }, { status: 404 });

    const speech = slideSpeech(target);
    if (slideClipHash(speech) !== h) return NextResponse.json({ error: 'This slide has changed.' }, { status: 409 });
    if (!speech.trim() || speech.length > NARRATION_MAX_CHARS) {
      return NextResponse.json({ error: 'Too long to record.' }, { status: 413 });
    }

    const clip = await slideClip(speech, params.courseId);
    return new Response(new Uint8Array(clip.mp3), {
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(clip.mp3.length),
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Audio-Seconds': String(clip.seconds),
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Narration failed')) {
      console.error('Slide narration failed:', error);
      return NextResponse.json({ error: 'Could not record this slide.' }, { status: 502 });
    }
    return handleAuthError(error, 'Slide narration error');
  }
}
