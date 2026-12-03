import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ prisma: {} }));

import { MAX_SCENES, renderRequest, SCENE_MAX_CHARS, toStatus } from '../video/heygen';
import { canMakeVideos, scriptHash, videoScenes } from '../video/lesson-video';
import type { SlideSource } from '../courses/slides';
import type { User } from '../auth/server';

const lesson: SlideSource = {
  title: 'Pricing for outcomes',
  moduleTitle: 'Revenue',
  durationMin: 12,
  isWorkshop: false,
  content: {
    body: 'Customers pay for outcomes. Features are only the means.\n\nInterview five customers before you set a price.',
    keyPoints: ['Talk to customers first'],
    callout: { kind: 'note', text: 'Price the result, not the hours.' },
    exercise: 'Write down the outcome your first customer pays for.',
  },
};

describe('video script', () => {
  it('has one scene per slide, each with words', () => {
    const scenes = videoScenes(lesson);
    expect(scenes.length).toBeGreaterThan(3);
    expect(scenes.every((s) => s.trim().length > 0)).toBe(true);
    expect(scenes[0]).toContain('Pricing for outcomes');
  });

  it('hashes the same script the same way, and a changed lesson differently', () => {
    const a = scriptHash(videoScenes(lesson));
    expect(scriptHash(videoScenes({ ...lesson }))).toBe(a);
    expect(scriptHash(videoScenes({ ...lesson, title: 'Pricing for results' }))).not.toBe(a);
  });
});

describe('HeyGen request', () => {
  it('sends one avatar scene per part, within HeyGen limits', () => {
    const body = renderRequest(['Hello.', 'x'.repeat(SCENE_MAX_CHARS + 10)], 'T'.repeat(200));
    expect(body.title.length).toBe(100);
    expect(body.video_inputs).toHaveLength(2);
    expect(body.video_inputs[0].character.type).toBe('avatar');
    expect(body.video_inputs[0].voice).toMatchObject({ type: 'text', input_text: 'Hello.' });
    expect(body.video_inputs[1].voice.input_text.length).toBe(SCENE_MAX_CHARS);
    expect(renderRequest(Array(60).fill('a'), 't').video_inputs).toHaveLength(MAX_SCENES);
  });

  it('maps HeyGen statuses to ours', () => {
    expect(toStatus({ status: 'processing' }).state).toBe('PROCESSING');
    expect(toStatus({ status: 'pending' }).state).toBe('PROCESSING');
    expect(toStatus({ status: 'completed', video_url: 'https://x/v.mp4', duration: 61.5 })).toMatchObject({
      state: 'READY',
      videoUrl: 'https://x/v.mp4',
      durationSec: 61.5,
    });
    expect(toStatus({ status: 'completed', video_url: null }).state).toBe('PROCESSING');
    expect(toStatus({ status: 'failed', error: { message: 'bad avatar' } })).toMatchObject({ state: 'FAILED', error: 'bad avatar' });
  });
});

describe('who may make videos', () => {
  const user = (role: string) => ({ role }) as User;
  it('is admins only', () => {
    expect(canMakeVideos(user('ADMIN'))).toBe(true);
    expect(canMakeVideos(user('PLATFORM_ADMIN'))).toBe(true);
    expect(canMakeVideos(user('EXECUTIVE'))).toBe(false);
    expect(canMakeVideos(user('STAFF'))).toBe(false);
  });
});
