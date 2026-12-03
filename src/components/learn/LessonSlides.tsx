'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Info,
  ListChecks,
  Pause,
  Play,
  UserRound,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { deckFromLesson, slideSpeech, type Slide, type SlideSource } from '@/lib/courses/slides';
import { NARRATION_MAX_CHARS, NARRATOR, slideClipUrl } from '@/lib/narration/narrator';
import { pickNaturalVoice } from '@/lib/narration/speech-voice';
import { createVoiceContext, MediaVoice, SyntheticVoice, type VoiceSource } from '@/components/talking-avatar/levels';
import { einsteinPersona, type NarratorPhase } from '@/components/talking-avatar/personas';
import { TalkingAvatar } from '@/components/talking-avatar/talking-avatar';
import MermaidView from './MermaidView';

const PERSONA = einsteinPersona();
const noSubscribe = () => () => {};
/** A first recording takes a few seconds; past this the device voice reads the slide instead. */
const RECORDING_PATIENCE_MS = 20_000;
const SWIPE_PX = 50;

function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia('(prefers-reduced-motion: reduce)');
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    () => false,
  );
}

/**
 * The lesson as slides. Arrow keys, swipe and buttons move between them;
 * nothing here affects progress.
 *
 * "Narrate" reads each slide aloud: a recorded Gemini voice (made on first
 * listen, then cached by /api/courses/…/narration), shown as a holographic
 * Einstein whose lips follow the real audio, with captions. Without a
 * recording the device's most natural voice reads it and the face keeps a
 * speaking rhythm. "Auto-play" moves on when a slide ends. Ported from
 * iStartup's lesson-slides.
 */
export default function LessonSlides({ lesson, courseId, lessonId }: { lesson: SlideSource; courseId?: string; lessonId?: string }) {
  const slides = useMemo(() => deckFromLesson(lesson), [lesson]);
  const last = slides.length - 1;
  const [i, setI] = useState(0);
  const go = useCallback((d: number) => setI((n) => Math.min(last, Math.max(0, n + d))), [last]);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input, textarea, button')) return;
      if (e.key === 'ArrowRight') go(1);
      if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go]);

  // Swipe on phones.
  const touchX = useRef<number | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    touchX.current = e.touches[0]?.clientX ?? null;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const from = touchX.current;
    touchX.current = null;
    const to = e.changedTouches[0]?.clientX;
    if (from == null || to == null || Math.abs(to - from) < SWIPE_PX) return;
    go(to < from ? 1 : -1);
  };

  /* ---- narration: the slide's recording, else the most natural voice on the device ---- */
  const s = slides[i];
  const speech = useMemo(() => slideSpeech(s), [s]);
  const [narrate, setNarrate] = useState(false);
  const [autoplay, setAutoplay] = useState(false);
  const [showFace, setShowFace] = useState(true);
  /** Where the narrator is, set only from audio callbacks; the phase is derived from it. */
  const [said, setSaid] = useState<{ at: number; state: 'speaking' | 'done' } | null>(null);
  const [voice, setVoice] = useState<VoiceSource | null>(null);
  const phase: NarratorPhase = !narrate ? 'idle' : said?.at !== i ? 'thinking' : said.state === 'speaking' ? 'speaking' : 'idle';
  const indexRef = useRef(i);
  const autoplayRef = useRef(autoplay);
  useEffect(() => {
    indexRef.current = i;
    autoplayRef.current = autoplay;
  }, [i, autoplay]);
  /** One <audio> for every clip: an element can be routed into Web Audio only once. */
  const player = useRef<{ audio: HTMLAudioElement; lips: MediaVoice | null } | null>(null);
  const synthetic = useRef<SyntheticVoice | null>(null);
  const recordable = Boolean(courseId && lessonId);

  const startNarrating = () => {
    // Inside the tap: iOS only lets audio start, and an AudioContext run, from a gesture.
    if (!player.current) {
      const audio = new Audio();
      audio.preload = 'auto';
      audio.setAttribute('playsinline', '');
      let lips: MediaVoice | null = null;
      try {
        lips = new MediaVoice(audio, createVoiceContext());
      } catch {
        // No Web Audio: the clip still plays, and the face keeps a speaking rhythm instead.
      }
      player.current = { audio, lips };
    }
    void player.current.lips?.ctx.resume().catch(() => undefined);
    setSaid(null);
    setNarrate(true);
  };

  useEffect(() => {
    if (!narrate) return;
    const at = i;
    const audio = player.current?.audio;
    const synth = (synthetic.current ??= new SyntheticVoice());
    let finished = false;
    let fellBack = false;

    const advance = () => {
      if (autoplayRef.current && indexRef.current === at && at < last) {
        setTimeout(() => {
          if (indexRef.current === at) setI(at + 1);
        }, 700);
      }
    };
    const done = () => {
      if (finished) return;
      finished = true;
      synth.stop();
      setSaid({ at, state: 'done' });
      advance();
    };

    const speakWithDevice = () => {
      if (fellBack || finished) return;
      fellBack = true;
      if (audio) {
        audio.pause();
        audio.removeAttribute('src');
      }
      if (!('speechSynthesis' in window)) {
        setSaid({ at, state: 'done' });
        return;
      }
      const synthApi = window.speechSynthesis;
      const utterance = new SpeechSynthesisUtterance(speech);
      const best = pickNaturalVoice(synthApi.getVoices(), document.documentElement.lang || navigator.language || 'en-US');
      if (best) {
        utterance.voice = best;
        utterance.lang = best.lang;
      }
      utterance.onstart = () => {
        synth.start();
        setVoice(synth);
        setSaid({ at, state: 'speaking' });
      };
      utterance.onboundary = () => synth.boundary();
      utterance.onend = done;
      utterance.onerror = () => {
        synth.stop();
        setSaid({ at, state: 'done' });
      };
      // A tick's delay: Chrome drops an utterance queued in the same task as cancel().
      setTimeout(() => !finished && synthApi.speak(utterance), 60);
    };

    if ('speechSynthesis' in window) window.speechSynthesis.cancel();

    let patience: ReturnType<typeof setTimeout> | undefined;
    if (recordable && audio && speech.trim() && speech.length <= NARRATION_MAX_CHARS) {
      audio.src = slideClipUrl(courseId!, lessonId!, at, speech);
      audio.onplaying = () => {
        clearTimeout(patience);
        // Real lip-sync from the audio when Web Audio is there; a speaking rhythm otherwise.
        if (player.current?.lips) setVoice(player.current.lips);
        else {
          synth.start();
          setVoice(synth);
        }
        setSaid({ at, state: 'speaking' });
      };
      audio.onended = done;
      audio.onerror = speakWithDevice;
      patience = setTimeout(() => audio.readyState < 3 && speakWithDevice(), RECORDING_PATIENCE_MS);
      audio.play().catch((error: unknown) => {
        // A newer slide replacing this one aborts the play; anything else means no recording.
        if (!(error instanceof DOMException && error.name === 'AbortError')) speakWithDevice();
      });
      // Record the next slide while this one plays, so moving on doesn't wait.
      const next = slides[at + 1];
      const nextSpeech = next ? slideSpeech(next) : '';
      if (nextSpeech.trim() && nextSpeech.length <= NARRATION_MAX_CHARS) {
        void fetch(slideClipUrl(courseId!, lessonId!, at + 1, nextSpeech)).catch(() => undefined);
      }
    } else {
      speakWithDevice();
    }

    return () => {
      finished = true;
      clearTimeout(patience);
      if (audio) {
        audio.onplaying = audio.onended = audio.onerror = null;
        audio.pause();
      }
      synth.stop();
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    };
  }, [narrate, i, speech, slides, last, recordable, courseId, lessonId]);

  // Leaving the slides: silence, and release the audio graph.
  useEffect(
    () => () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
      const p = player.current;
      if (p) {
        p.audio.pause();
        p.lips?.dispose();
        void p.lips?.ctx.close().catch(() => undefined);
        player.current = null;
      }
    },
    [],
  );

  // Read after hydration, so the server and the first client render agree.
  const deviceVoice = useSyncExternalStore(noSubscribe, () => 'speechSynthesis' in window, () => false);
  const narrationSupported = recordable || deviceVoice;
  const toggleBtn = (on: boolean) =>
    `inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-sm font-semibold transition-colors ${
      on ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-slate-300 text-slate-700 hover:bg-slate-50'
    }`;

  return (
    <div className="space-y-3">
      {narrationSupported && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => (narrate ? setNarrate(false) : startNarrating())}
            aria-pressed={narrate}
            className={toggleBtn(narrate)}
            title={`${NARRATOR.name} reads each slide aloud`}
          >
            {narrate ? <Volume2 className={`h-4 w-4 ${phase === 'speaking' && !reduceMotion ? 'animate-pulse' : ''}`} /> : <VolumeX className="h-4 w-4" />}
            {narrate ? 'Narrating' : 'Narrate'}
          </button>
          <button
            type="button"
            onClick={() => {
              setAutoplay((a) => !a);
              if (!narrate) startNarrating();
            }}
            aria-pressed={autoplay}
            className={toggleBtn(autoplay)}
            title="Move to the next slide when the narration ends"
          >
            {autoplay ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            Auto-play
          </button>
        </div>
      )}

      {/* The narrator: Einstein's face, lip-synced to the voice, and live captions. */}
      {narrate && (
        <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-slate-950 p-2.5 pr-3 text-white">
          {showFace && !reduceMotion && (
            <TalkingAvatar
              persona={PERSONA}
              voice={voice}
              phase={phase}
              label={`${NARRATOR.name}, narrating`}
              className="h-20 w-20 shrink-0 rounded-xl ring-1 ring-sky-400/30 sm:h-28 sm:w-28"
            />
          )}
          <div className="min-w-0 flex-1" aria-live="polite">
            <p className="text-xs font-medium text-sky-300">
              {NARRATOR.name}
              <span className="text-slate-400">
                {' · '}
                {phase === 'thinking' ? 'getting ready…' : phase === 'speaking' ? 'speaking' : autoplay ? 'auto-play on' : 'finished this slide'}
              </span>
            </p>
            <p className="mt-0.5 line-clamp-3 text-sm leading-snug text-slate-100">{speech}</p>
          </div>
          {!reduceMotion && (
            <button
              type="button"
              onClick={() => setShowFace((v) => !v)}
              aria-pressed={showFace}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800"
              aria-label={showFace ? 'Hide the narrator' : 'Show the narrator'}
              title={showFace ? 'Hide the narrator' : 'Show the narrator'}
            >
              <UserRound className={`h-4 w-4 ${showFace ? '' : 'opacity-50'}`} />
            </button>
          )}
        </div>
      )}

      <div
        className="relative rounded-3xl bg-white border border-slate-200 shadow-sm min-h-[340px] sm:aspect-[16/9] p-6 sm:p-10 flex flex-col justify-center touch-pan-y"
        aria-live="polite"
        aria-roledescription="slide"
        aria-label={`Slide ${i + 1} of ${slides.length}`}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <SlideBody slide={s} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => go(-1)}
          disabled={i === 0}
          className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-sm font-semibold border border-slate-300 disabled:opacity-40"
        >
          <ChevronLeft className="w-4 h-4" /> Back
        </button>
        <div className="flex flex-wrap justify-center gap-1.5" aria-hidden="true">
          {slides.map((_, n) => (
            <span key={n} className={`h-1.5 rounded-full transition-all ${n === i ? 'w-5 bg-brand-600' : 'w-1.5 bg-slate-300'}`} />
          ))}
        </div>
        <button
          type="button"
          onClick={() => go(1)}
          disabled={i === last}
          className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-sm font-semibold bg-brand-600 text-white disabled:opacity-40"
        >
          Next <ChevronRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

function SlideBody({ slide }: { slide: Slide }) {
  switch (slide.kind) {
    case 'title':
      return (
        <div className="text-center">
          <div className="text-xs font-bold uppercase tracking-widest text-brand-700">{slide.subtitle}</div>
          <h2 className="mt-3 text-2xl sm:text-4xl font-extrabold text-slate-900 tracking-tight">{slide.title}</h2>
        </div>
      );
    case 'concept':
      return (
        <div>
          <h3 className="text-lg sm:text-2xl font-bold text-slate-900 leading-snug">{slide.title}</h3>
          {slide.points.length > 0 && (
            <ul className="mt-4 space-y-2 text-sm sm:text-base text-slate-700 list-disc pl-5">
              {slide.points.map((p, n) => <li key={n}>{p}</li>)}
            </ul>
          )}
        </div>
      );
    case 'highlight':
      return (
        <div className={`flex gap-4 items-start text-base sm:text-xl ${slide.tone === 'warning' ? 'text-amber-900' : 'text-brand-900'}`}>
          {slide.tone === 'warning' ? <AlertTriangle className="w-8 h-8 shrink-0" /> : <Info className="w-8 h-8 shrink-0" />}
          <p className="font-semibold leading-relaxed">{slide.text}</p>
        </div>
      );
    case 'diagram':
      return <MermaidView source={slide.source} title="Lesson diagram" />;
    case 'list':
      return (
        <div>
          <h3 className="text-xl sm:text-2xl font-bold text-slate-900 flex items-center gap-2">
            <ListChecks className="w-6 h-6 text-brand-600" /> {slide.title}
          </h3>
          <ul className="mt-4 space-y-2 text-sm sm:text-base text-slate-700 list-disc pl-5">
            {slide.points.map((p, n) => <li key={n}>{p}</li>)}
          </ul>
        </div>
      );
    case 'task':
      return (
        <div>
          <h3 className="text-xl sm:text-2xl font-bold text-slate-900 flex items-center gap-2">
            <ClipboardList className="w-6 h-6 text-brand-600" /> {slide.title}
          </h3>
          <p className="mt-4 text-sm sm:text-base text-slate-700 leading-relaxed">{slide.text}</p>
        </div>
      );
  }
}
