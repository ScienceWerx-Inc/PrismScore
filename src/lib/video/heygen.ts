/**
 * HeyGen's video API: render a presenter avatar speaking a script, lip-synced,
 * and ask how the render is going. Server-only; needs HEYGEN_API_KEY.
 *
 * - POST /v2/video/generate   one scene (video_input) per slide, max 50
 * - GET  /v1/video_status.get  status, and a download link that expires
 *   (about 7 days), so callers ask again for a fresh link instead of keeping it
 */

const API = 'https://api.heygen.com';

/** HeyGen's stock presenter and voice from its API docs; set your own in Vercel. */
export const HEYGEN_AVATAR_ID = process.env.HEYGEN_AVATAR_ID || 'Daisy-inskirt-20220818';
export const HEYGEN_VOICE_ID = process.env.HEYGEN_VOICE_ID || '2d5b0e6cf36f460aa7fc47e3eee4ba54';
const BACKGROUND = process.env.HEYGEN_BACKGROUND || '#0f172a';

/** HeyGen's per-scene text limit. */
export const SCENE_MAX_CHARS = 5_000;
export const MAX_SCENES = 50;

export function heygenConfigured(): boolean {
  return Boolean(process.env.HEYGEN_API_KEY);
}

export class HeygenError extends Error {}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const key = process.env.HEYGEN_API_KEY;
  if (!key) throw new HeygenError('HEYGEN_API_KEY is not set.');
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { 'X-Api-Key': key, Accept: 'application/json', 'Content-Type': 'application/json', ...init?.headers },
    cache: 'no-store',
  });
  const text = await res.text();
  let body: { error?: unknown; message?: string; data?: T } = {};
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: reported below with the status.
  }
  if (!res.ok || body.error) {
    const detail = typeof body.error === 'object' && body.error ? JSON.stringify(body.error) : String(body.error ?? body.message ?? text);
    throw new HeygenError(`HeyGen ${res.status}: ${detail.slice(0, 300)}`);
  }
  return body.data as T;
}

/** The request body for a render: one scene per script part. Pure, for tests. */
export function renderRequest(scenes: string[], title: string) {
  return {
    title: title.slice(0, 100),
    caption: false,
    dimension: { width: 1280, height: 720 },
    video_inputs: scenes.slice(0, MAX_SCENES).map((text) => ({
      character: { type: 'avatar', avatar_id: HEYGEN_AVATAR_ID, avatar_style: 'normal' },
      voice: { type: 'text', voice_id: HEYGEN_VOICE_ID, input_text: text.slice(0, SCENE_MAX_CHARS) },
      background: { type: 'color', value: BACKGROUND },
    })),
  };
}

/** Starts a render; returns HeyGen's video id. */
export async function startRender(scenes: string[], title: string): Promise<string> {
  const data = await call<{ video_id?: string }>('/v2/video/generate', {
    method: 'POST',
    body: JSON.stringify(renderRequest(scenes, title)),
  });
  if (!data?.video_id) throw new HeygenError('HeyGen returned no video id.');
  return data.video_id;
}

export interface RenderStatus {
  state: 'PROCESSING' | 'READY' | 'FAILED';
  videoUrl?: string;
  thumbnailUrl?: string;
  durationSec?: number;
  error?: string;
}

/** HeyGen's statuses (pending, waiting, processing, completed, failed) as ours. Pure, for tests. */
export function toStatus(data: {
  status?: string;
  video_url?: string | null;
  thumbnail_url?: string | null;
  duration?: number | null;
  error?: unknown;
}): RenderStatus {
  if (data.status === 'completed' && data.video_url) {
    return {
      state: 'READY',
      videoUrl: data.video_url,
      thumbnailUrl: data.thumbnail_url ?? undefined,
      durationSec: data.duration ?? undefined,
    };
  }
  if (data.status === 'failed') {
    const e = data.error as { message?: string; detail?: string } | string | null | undefined;
    const message = typeof e === 'string' ? e : e?.detail || e?.message;
    return { state: 'FAILED', error: (message || 'HeyGen could not render this video.').slice(0, 300) };
  }
  return { state: 'PROCESSING' };
}

export async function renderStatus(videoId: string): Promise<RenderStatus> {
  const data = await call<Parameters<typeof toStatus>[0]>(`/v1/video_status.get?video_id=${encodeURIComponent(videoId)}`);
  return toStatus(data ?? {});
}
