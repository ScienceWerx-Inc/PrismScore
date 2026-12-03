import type { LessonVideo } from '@prisma/client';
import { AuthError, type User } from '@/lib/auth/server';
import { learnerCourse } from '@/lib/courses/service';
import { deckFromLesson, slideSpeech, type SlideSource } from '@/lib/courses/slides';
import { prisma } from '@/lib/db';
import { narrationFingerprint } from '@/lib/narration/narration';
import { HEYGEN_AVATAR_ID, HEYGEN_VOICE_ID, heygenConfigured, renderStatus, startRender } from './heygen';

/**
 * Lesson videos: an admin asks for one, HeyGen renders a presenter reading the
 * lesson's slides (the same words the narrator says, one scene per slide), and
 * every learner who can open the lesson can watch it.
 *
 * Nothing waits on HeyGen: whoever looks at a processing video triggers at most
 * one status check every CHECK_EVERY_MS, and a ready video's expiring link is
 * renewed the same way after URL_MAX_AGE_MS.
 */

const CHECK_EVERY_MS = 15_000;
const URL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Renders a company may start per day; videos cost money per minute. */
const DAILY_CAP = Number(process.env.HEYGEN_DAILY_CAP) || 10;

/** Who may start a render: the company's admin, or a platform admin. */
export function canMakeVideos(user: User): boolean {
  return user.role === 'ADMIN' || user.role === 'PLATFORM_ADMIN';
}

/** The lesson's video script: one scene per slide. Pure, so the hash is stable. */
export function videoScenes(lesson: SlideSource): string[] {
  return deckFromLesson(lesson).map(slideSpeech).filter((s) => s.trim());
}

export function scriptHash(scenes: string[]): string {
  return narrationFingerprint(scenes.join('\n\n'), `heygen:${HEYGEN_AVATAR_ID}:${HEYGEN_VOICE_ID}`);
}

export interface VideoView {
  status: 'NONE' | 'PROCESSING' | 'READY' | 'FAILED';
  videoUrl?: string;
  thumbnailUrl?: string;
  durationSec?: number;
  error?: string;
  /** The lesson changed since this video was made. */
  outdated: boolean;
  canGenerate: boolean;
  configured: boolean;
}

async function lessonFor(user: User, courseId: string, lessonId: string) {
  const course = await learnerCourse(courseId, user);
  const lesson = await prisma.lesson.findUnique({ where: { id: lessonId }, include: { module: true, video: true } });
  if (!lesson || lesson.courseId !== course.id || lesson.kind !== 'LESSON' || lesson.status !== 'DONE' || !lesson.content) {
    throw new AuthError(404, 'Lesson not found.');
  }
  const source: SlideSource = {
    title: lesson.title,
    moduleTitle: lesson.module.title,
    durationMin: lesson.durationMin,
    isWorkshop: lesson.isWorkshop,
    content: lesson.content as unknown as SlideSource['content'],
  };
  return { course, lesson, source };
}

/** Asks HeyGen how a render is going, at most every CHECK_EVERY_MS, and keeps its link fresh. */
async function refresh(video: LessonVideo): Promise<LessonVideo> {
  const now = Date.now();
  const stale =
    (video.status === 'PROCESSING' && now - video.checkedAt.getTime() > CHECK_EVERY_MS) ||
    (video.status === 'READY' && (!video.urlFetchedAt || now - video.urlFetchedAt.getTime() > URL_MAX_AGE_MS));
  if (!stale || !heygenConfigured()) return video;

  // Claim the check so concurrent viewers don't all call HeyGen.
  const claimed = await prisma.lessonVideo.updateMany({
    where: { lessonId: video.lessonId, checkedAt: video.checkedAt },
    data: { checkedAt: new Date() },
  });
  if (claimed.count === 0) return (await prisma.lessonVideo.findUnique({ where: { lessonId: video.lessonId } })) ?? video;

  try {
    const s = await renderStatus(video.providerId);
    if (s.state === 'PROCESSING') return { ...video, checkedAt: new Date() };
    return await prisma.lessonVideo.update({
      where: { lessonId: video.lessonId },
      data:
        s.state === 'READY'
          ? { status: 'READY', videoUrl: s.videoUrl, thumbnailUrl: s.thumbnailUrl ?? null, durationSec: s.durationSec ?? null, urlFetchedAt: new Date(), error: null }
          : { status: 'FAILED', error: s.error ?? 'Render failed.' },
    });
  } catch (error) {
    console.error('HeyGen status check failed:', error);
    return video;
  }
}

export async function lessonVideoView(user: User, courseId: string, lessonId: string): Promise<VideoView> {
  const { course, lesson, source } = await lessonFor(user, courseId, lessonId);
  const canGenerate = canMakeVideos(user) && (user.role === 'PLATFORM_ADMIN' || course.companyId === user.companyId);
  const configured = heygenConfigured();
  if (!lesson.video) return { status: 'NONE', outdated: false, canGenerate, configured };

  const v = await refresh(lesson.video);
  return {
    status: v.status as VideoView['status'],
    videoUrl: v.status === 'READY' ? v.videoUrl ?? undefined : undefined,
    thumbnailUrl: v.thumbnailUrl ?? undefined,
    durationSec: v.durationSec ?? undefined,
    // A learner sees "could not be made"; only an admin needs HeyGen's reason.
    error: v.status === 'FAILED' && canGenerate ? v.error ?? undefined : undefined,
    outdated: v.scriptHash !== scriptHash(videoScenes(source)),
    canGenerate,
    configured,
  };
}

/** Starts (or restarts) a lesson's render. Admins only; one at a time per lesson; capped per company per day. */
export async function generateLessonVideo(user: User, courseId: string, lessonId: string): Promise<VideoView> {
  const { course, lesson, source } = await lessonFor(user, courseId, lessonId);
  if (!canMakeVideos(user) || (user.role !== 'PLATFORM_ADMIN' && course.companyId !== user.companyId)) {
    throw new AuthError(403, 'Only an admin can make lesson videos.');
  }
  if (!heygenConfigured()) throw new VideoError(503, 'Lesson videos are not set up yet (HEYGEN_API_KEY).');

  const scenes = videoScenes(source);
  const hash = scriptHash(scenes);
  const existing = lesson.video;
  if (existing?.status === 'PROCESSING') throw new VideoError(409, 'This video is already being made.');
  if (existing?.status === 'READY' && existing.scriptHash === hash) throw new VideoError(409, 'This lesson already has an up-to-date video.');

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const today = await prisma.lessonVideo.count({ where: { companyId: course.companyId, createdAt: { gte: since } } });
  if (today >= DAILY_CAP) throw new VideoError(429, `Your company has made ${DAILY_CAP} videos in the last 24 hours. Try again tomorrow.`);

  const providerId = await startRender(scenes, `${lesson.title} (PrismScore)`);
  const data = {
    companyId: course.companyId,
    providerId,
    status: 'PROCESSING',
    error: null,
    scriptHash: hash,
    videoUrl: null,
    thumbnailUrl: null,
    urlFetchedAt: null,
    durationSec: null,
    checkedAt: new Date(),
    requestedById: user.id,
    createdAt: new Date(),
  };
  await prisma.lessonVideo.upsert({ where: { lessonId }, create: { lessonId, ...data }, update: data });
  return lessonVideoView(user, courseId, lessonId);
}

export class VideoError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
