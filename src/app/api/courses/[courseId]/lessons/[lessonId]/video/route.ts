import { NextResponse } from 'next/server';
import { handleAuthError, requireUser } from '@/lib/auth/server';
import { HeygenError } from '@/lib/video/heygen';
import { generateLessonVideo, lessonVideoView, VideoError } from '@/lib/video/lesson-video';

export const dynamic = 'force-dynamic';

type Params = { params: { courseId: string; lessonId: string } };

function fail(error: unknown, context: string) {
  if (error instanceof VideoError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof HeygenError) {
    console.error(`${context}:`, error);
    return NextResponse.json({ error: 'HeyGen could not start this video. Try again in a minute.' }, { status: 502 });
  }
  return handleAuthError(error, context);
}

/** GET: the lesson's video, for anyone who can open the lesson. */
export async function GET(_request: Request, { params }: Params) {
  try {
    const user = await requireUser();
    return NextResponse.json(await lessonVideoView(user, params.courseId, params.lessonId));
  } catch (error) {
    return fail(error, 'Lesson video error');
  }
}

/** POST: an admin starts a HeyGen render of the lesson. */
export async function POST(_request: Request, { params }: Params) {
  try {
    const user = await requireUser();
    return NextResponse.json(await generateLessonVideo(user, params.courseId, params.lessonId));
  } catch (error) {
    return fail(error, 'Lesson video generate error');
  }
}
