"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Play,
  Pause,
  RotateCcw,
  Save,
  ZoomIn,
  ZoomOut,
  Hand,
  Undo2,
  Sliders,
} from "lucide-react";
import type { ChordEvent } from "@/types/studio";
import { BackingAudioEngine, type WaveformData } from "@/lib/audio/backing-engine";
import { WaveformCanvas } from "@/components/WaveformCanvas";

interface TapToSyncEditorProps {
  songId: string;
  bpm: number;
  chordEvents: ChordEvent[];
  waveform: WaveformData | null;
  backingBlob: Blob | null;
  onEventsChange: (events: ChordEvent[]) => void;
  onSaveToDb: (events: ChordEvent[]) => Promise<void>;
}

function formatMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  const tenths = Math.floor((ms % 1000) / 100);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
}

export function TapToSyncEditor({
  bpm,
  chordEvents,
  waveform,
  backingBlob,
  onEventsChange,
  onSaveToDb,
}: TapToSyncEditorProps) {
  const engineRef = useRef<BackingAudioEngine | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [cursorIndex, setCursorIndex] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [vocalCut, setVocalCut] = useState(0);
  const [lowCutHz, setLowCutHz] = useState(200);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // Fallback virtual timer when no local audio blob is uploaded
  const timerStartRef = useRef<number>(0);
  const timerBaseMsRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const engine = new BackingAudioEngine({
      onTimeUpdate: (ms) => setCurrentMs(ms),
      onEnded: () => setIsPlaying(false),
    });
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (backingBlob && engineRef.current) {
      engineRef.current.loadBackingBlob(backingBlob).then((dur) => {
        if (!cancelled) {
          setDurationMs(dur || (waveform ? waveform.durationSec * 1000 : 0));
        }
      });
    } else {
      const estimatedMs = Math.max(
        30000,
        chordEvents.length * ((60000 / Math.max(40, bpm)) * 4)
      );
      setDurationMs(estimatedMs);
    }
    return () => {
      cancelled = true;
    };
  }, [backingBlob, waveform, chordEvents.length, bpm]);

  useEffect(() => {
    engineRef.current?.setVocalRemoval(vocalCut, lowCutHz, 6500);
  }, [vocalCut, lowCutHz]);

  const stopVirtualClock = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const togglePlay = useCallback(async () => {
    if (backingBlob && engineRef.current) {
      if (isPlaying) {
        engineRef.current.pause();
        setIsPlaying(false);
      } else {
        await engineRef.current.play();
        setIsPlaying(true);
      }
      return;
    }

    // Virtual timer mode
    if (isPlaying) {
      stopVirtualClock();
      timerBaseMsRef.current = currentMs;
      setIsPlaying(false);
    } else {
      timerStartRef.current = performance.now();
      timerBaseMsRef.current = currentMs;
      setIsPlaying(true);
      const tick = () => {
        const nextMs = timerBaseMsRef.current + (performance.now() - timerStartRef.current);
        setCurrentMs(nextMs);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    }
  }, [backingBlob, isPlaying, currentMs, stopVirtualClock]);

  useEffect(() => () => stopVirtualClock(), [stopVirtualClock]);

  const handleSeek = (ms: number) => {
    setCurrentMs(ms);
    timerBaseMsRef.current = ms;
    timerStartRef.current = performance.now();
    engineRef.current?.seekMs(ms);
  };

  const handleStampChord = useCallback(() => {
    if (chordEvents.length === 0 || cursorIndex >= chordEvents.length) return;
    const stampMs = Math.round(
      backingBlob && engineRef.current
        ? engineRef.current.getCurrentTimeMs()
        : currentMs
    );
    const updated = chordEvents.map((ev, idx) =>
      idx === cursorIndex ? { ...ev, timestampMs: stampMs } : ev
    );
    onEventsChange(updated);
    setCursorIndex((prev) => Math.min(chordEvents.length, prev + 1));
    setSavedNotice(false);
  }, [backingBlob, chordEvents, cursorIndex, currentMs, onEventsChange]);

  const handleUndo = () => {
    setCursorIndex((prev) => Math.max(0, prev - 1));
  };

  const handleReset = () => {
    setCursorIndex(0);
    handleSeek(0);
  };

  const handleResetToBpm = () => {
    const msPerBar = (60000 / Math.max(40, bpm)) * 4;
    const resetEvents = chordEvents.map((ev, idx) => ({
      ...ev,
      timestampMs: Math.round(idx * msPerBar),
    }));
    onEventsChange(resetEvents);
    setCursorIndex(0);
    handleSeek(0);
    setSavedNotice(false);
  };

  const handleNudgeAll = (deltaMs: number) => {
    const nudged = chordEvents.map((ev) => ({
      ...ev,
      timestampMs: Math.max(0, ev.timestampMs + deltaMs),
    }));
    onEventsChange(nudged);
    setSavedNotice(false);
  };

  // Spacebar shortcut to tap-sync while focused on editor
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT")
      ) {
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        handleStampChord();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleStampChord]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveToDb(chordEvents);
      setSavedNotice(true);
    } finally {
      setSaving(false);
    }
  };

  const activeChord = chordEvents[cursorIndex];
  const nextChord = chordEvents[cursorIndex + 1];

  return (
    <div className="studio-surface rounded-2xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-stone-100">
            Waveform &amp; Tap-to-Sync
          </h3>
          <p className="text-xs text-zinc-400">
            กดเล่นแล้วกด{" "}
            <kbd className="rounded bg-[#1b1e24] border border-white/10 px-1.5 py-0.5 font-mono text-amber-300">
              Spacebar
            </kbd>{" "}
            หรือปุ่ม Tap ด้านล่างเพื่อประทับเวลาคอร์ดทีละตัว
          </p>
        </div>

        <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
          <span className="rounded-lg border border-white/10 bg-[#0e1013] px-2.5 py-1.5 text-amber-400">
            {formatMs(currentMs)} / {formatMs(durationMs)}
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(1, z - 0.5))}
            className="cursor-pointer rounded-lg border border-white/10 bg-[#1b1e24] p-1.5 text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
            title="Zoom Out"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="text-zinc-300 w-8 text-center">{zoom.toFixed(1)}x</span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(4, z + 0.5))}
            className="cursor-pointer rounded-lg border border-white/10 bg-[#1b1e24] p-1.5 text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
            title="Zoom In"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-white/[0.08]">
        <WaveformCanvas
          peaks={waveform?.peaks ?? null}
          durationMs={durationMs}
          currentTimeMs={currentMs}
          zoom={zoom}
          chordEvents={chordEvents}
          activeEventIndex={cursorIndex}
          onSeekMs={handleSeek}
          height={110}
        />
      </div>

      {/* Real-time AudioWorklet Phase Cancellation preview */}
      {backingBlob && (
        <div className="flex flex-wrap items-center gap-4 rounded-xl border border-white/[0.07] bg-[#0e1013] px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-1.5 text-zinc-300 font-medium">
            <Sliders className="h-3.5 w-3.5 text-amber-400" />
            <span>ตัดเสียงร้อง (Phase Cut)</span>
          </div>
          <label className="flex items-center gap-2">
            <span className="text-zinc-400">ระดับ</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={vocalCut}
              onChange={(e) => setVocalCut(parseFloat(e.target.value))}
              className="studio-range w-28"
            />
            <span className="font-mono text-amber-400 w-9 tabular-nums">
              {Math.round(vocalCut * 100)}%
            </span>
          </label>
          <label className="flex items-center gap-2">
            <span className="text-zinc-400">เก็บย่านเบส</span>
            <input
              type="range"
              min={80}
              max={450}
              step={10}
              value={lowCutHz}
              onChange={(e) => setLowCutHz(parseInt(e.target.value, 10))}
              className="studio-range w-24"
            />
            <span className="font-mono text-zinc-300 w-14 tabular-nums">
              {lowCutHz} Hz
            </span>
          </label>
        </div>
      )}

      {/* Transport + Tap Pad */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[auto_1fr_auto] items-center">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            className="cursor-pointer flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 transition-colors"
          >
            {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            {isPlaying ? "หยุด" : "เล่น"}
          </button>
          <button
            type="button"
            onClick={handleUndo}
            className="cursor-pointer rounded-lg border border-white/10 bg-[#1b1e24] p-2.5 text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
            title="ย้อนกลับ 1 คอร์ด"
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="cursor-pointer rounded-lg border border-white/10 bg-[#1b1e24] p-2.5 text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
            title="กลับไป 00:00"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => handleNudgeAll(-100)}
            className="cursor-pointer rounded-lg border border-white/10 bg-[#1b1e24] px-2 py-2 font-mono text-xs text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
            title="เลื่อนคอร์ดทั้งหมดเร็วขึ้น 100ms"
          >
            -0.1s
          </button>
          <button
            type="button"
            onClick={() => handleNudgeAll(100)}
            className="cursor-pointer rounded-lg border border-white/10 bg-[#1b1e24] px-2 py-2 font-mono text-xs text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
            title="เลื่อนคอร์ดทั้งหมดช้าลง 100ms"
          >
            +0.1s
          </button>
          <button
            type="button"
            onClick={handleResetToBpm}
            className="cursor-pointer rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20 transition-colors"
            title="ล้างค่าที่เคาะไว้ กลับเป็นค่า BPM เริ่มต้น"
          >
            ล้าง Sync
          </button>
        </div>

        <button
          type="button"
          onClick={handleStampChord}
          disabled={!activeChord}
          className="cursor-pointer flex items-center justify-center gap-3 rounded-xl border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-center transition-all active:scale-[0.99] hover:bg-amber-500/20 disabled:opacity-40"
        >
          <Hand className="h-5 w-5 text-amber-400" />
          <div className="text-left">
            <div className="text-xs text-zinc-400 font-mono tabular-nums">
              กด Tap / Spacebar ({Math.min(cursorIndex + 1, chordEvents.length)} / {chordEvents.length})
            </div>
            <div className="text-base font-bold text-amber-400 font-mono">
              {activeChord ? `คอร์ดถัดไป: ${activeChord.chord}` : "ประทับเวลาครบทุกคอร์ดแล้ว"}
              {nextChord && (
                <span className="ml-2 text-xs font-normal text-zinc-400">
                  → {nextChord.chord}
                </span>
              )}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="cursor-pointer flex items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-emerald-400 transition-colors disabled:opacity-50"
        >
          <Save className="h-4 w-4" />
          {saving ? "กำลังบันทึก..." : savedNotice ? "บันทึกแล้ว" : "บันทึก Sync"}
        </button>
      </div>

      {/* Scrollable chord event chips */}
      <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto pt-1">
        {chordEvents.map((ev, idx) => (
          <button
            key={ev.id}
            type="button"
            onClick={() => {
              setCursorIndex(idx);
              handleSeek(ev.timestampMs);
            }}
            className={`cursor-pointer rounded-md px-2 py-1 font-mono text-xs border transition-colors tabular-nums ${
              idx === cursorIndex
                ? "border-amber-500 bg-amber-500/20 text-amber-300 font-bold"
                : idx < cursorIndex
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "border-white/[0.08] bg-[#0e1013] text-zinc-400 hover:text-stone-200"
            }`}
          >
            {ev.chord} <span className="opacity-65">{formatMs(ev.timestampMs)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
