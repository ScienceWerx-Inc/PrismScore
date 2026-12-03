'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, Clapperboard, Loader2, RefreshCw } from 'lucide-react';

export interface VideoView {
  status: 'NONE' | 'PROCESSING' | 'READY' | 'FAILED';
  videoUrl?: string;
  thumbnailUrl?: string;
  durationSec?: number;
  error?: string;
  outdated: boolean;
  canGenerate: boolean;
  configured: boolean;
}

const POLL_MS = 15_000;

/**
 * The lesson's video, fetched once and polled while HeyGen renders. Returns the
 * view so the page can decide whether to show a Video tab at all.
 */
export function useLessonVideo(courseId: string, lessonId: string) {
  const [view, setView] = useState<VideoView | null>(null);
  const url = `/api/courses/${courseId}/lessons/${lessonId}/video`;

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const res = await fetch(url).catch(() => null);
      if (!alive || !res?.ok) return;
      const v = (await res.json()) as VideoView;
      setView(v);
      if (v.status === 'PROCESSING') timer = setTimeout(load, POLL_MS);
    };
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [url, view?.status === 'PROCESSING']); // eslint-disable-line react-hooks/exhaustive-deps

  const generate = async (): Promise<string | null> => {
    const res = await fetch(url, { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return body.error ?? 'Could not start the video.';
    setView(body as VideoView);
    return null;
  };

  return { view, generate };
}

function minutes(sec?: number) {
  if (!sec) return '';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function LessonVideo({ view, generate }: { view: VideoView; generate: () => Promise<string | null> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    if (!confirm('Make a presenter video of this lesson with HeyGen? It takes a few minutes and is billed per minute of video.')) return;
    setBusy(true);
    setError(await generate());
    setBusy(false);
  };

  const adminPanel = view.canGenerate && (
    <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="text-sm text-slate-700">
        <p className="font-bold text-slate-900">Lesson video (admin)</p>
        {!view.configured ? (
          <p>Not set up yet: HEYGEN_API_KEY is missing on the server.</p>
        ) : view.status === 'NONE' ? (
          <p>A presenter reads this lesson&apos;s slides, lip-synced. Everyone who can open the lesson can watch it.</p>
        ) : view.status === 'PROCESSING' ? (
          <p>HeyGen is rendering. This page checks every few seconds; you can leave and come back.</p>
        ) : view.status === 'FAILED' ? (
          <p className="text-red-700">The last render failed{view.error ? `: ${view.error}` : '.'}</p>
        ) : view.outdated ? (
          <p className="text-amber-800">The lesson changed after this video was made.</p>
        ) : (
          <p>Up to date{view.durationSec ? ` · ${minutes(view.durationSec)}` : ''}.</p>
        )}
        {error && <p className="mt-1 text-red-700">{error}</p>}
      </div>
      {view.configured && (view.status === 'NONE' || view.status === 'FAILED' || (view.status === 'READY' && view.outdated)) && (
        <button
          type="button"
          onClick={start}
          disabled={busy}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : view.status === 'NONE' ? <Clapperboard className="h-4 w-4" /> : <RefreshCw className="h-4 w-4" />}
          {view.status === 'NONE' ? 'Generate video' : 'Generate again'}
        </button>
      )}
    </div>
  );

  return (
    <div className="space-y-3">
      {view.status === 'READY' && view.videoUrl ? (
        <video
          key={view.videoUrl}
          src={view.videoUrl}
          poster={view.thumbnailUrl}
          controls
          playsInline
          preload="metadata"
          className="aspect-video w-full rounded-2xl bg-slate-950 sm:rounded-3xl"
        />
      ) : view.status === 'PROCESSING' ? (
        <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-2xl bg-slate-950 text-slate-200 sm:rounded-3xl">
          <Loader2 className="h-8 w-8 animate-spin text-sky-400" />
          <p className="text-sm">The video is being made. It usually takes a few minutes.</p>
        </div>
      ) : view.status === 'FAILED' && !view.canGenerate ? (
        <div className="flex items-center gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <AlertTriangle className="h-5 w-5 shrink-0" /> The video for this lesson could not be made. Read it or use Slides instead.
        </div>
      ) : null}
      {adminPanel}
    </div>
  );
}
