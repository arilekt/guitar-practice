"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  Crosshair,
  Clock,
  SkipBack,
  SkipForward,
} from "lucide-react";
import type { ChordEvent, ParsedLine } from "@/types/studio";
import { BackingAudioEngine, type WaveformData } from "@/lib/audio/backing-engine";
import { WaveformCanvas } from "@/components/WaveformCanvas";

interface TapToSyncEditorProps {
  songId: string;
  bpm: number;
  lines: ParsedLine[];
  chordEvents: ChordEvent[];
  waveform: WaveformData | null;
  backingBlob: Blob | null;
  onEventsChange: (events: ChordEvent[]) => void;
  onSaveToDb: (events: ChordEvent[]) => Promise<void>;
}

type ShiftScope = "all" | "from-cursor" | "single";

function formatMs(ms: number): string {
  const safe = Math.max(0, ms);
  const totalSec = Math.floor(safe / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  const tenths = Math.floor((safe % 1000) / 100);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
}

export function TapToSyncEditor({
  bpm,
  lines,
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
  const [shiftScope, setShiftScope] = useState<ShiftScope>("from-cursor");
  const [zoom, setZoom] = useState(1);
  const [vocalCut, setVocalCut] = useState(0);
  const [lowCutHz, setLowCutHz] = useState(200);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [lastShiftMsg, setLastShiftMsg] = useState<string | null>(null);

  const lineRowRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  // Fallback virtual timer when no local audio blob is uploaded
  const timerStartRef = useRef<number>(0);
  const timerBaseMsRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);

  // Map eventId -> index in chordEvents for O(1) lookups
  const eventIndexById = useMemo(() => {
    const map = new Map<string, number>();
    chordEvents.forEach((ev, idx) => map.set(ev.id, idx));
    return map;
  }, [chordEvents]);

  // Map eventId -> lyric context snippet (for Tap Pad)
  const lyricSnippetByEventId = useMemo(() => {
    const map = new Map<string, string>();
    for (const line of lines) {
      if (line.isSectionHeader) continue;
      for (let i = 0; i < line.segments.length; i++) {
        const seg = line.segments[i];
        if (!seg.eventId) continue;
        const own = seg.lyric.trim();
        const next = line.segments[i + 1]?.lyric?.trim() || "";
        const combined = own || next;
        map.set(seg.eventId, combined.slice(0, 32));
      }
    }
    return map;
  }, [lines]);

  // Which chord event is currently active at `currentMs` (live playback sync check)
  const playingEventIndex = useMemo(() => {
    if (chordEvents.length === 0) return -1;
    let active = -1;
    for (let i = 0; i < chordEvents.length; i++) {
      if (chordEvents[i].timestampMs <= currentMs + 40) {
        active = i;
      } else {
        break;
      }
    }
    return active;
  }, [chordEvents, currentMs]);

  const playingEvent = playingEventIndex >= 0 ? chordEvents[playingEventIndex] : null;
  const playingLineIndex = playingEvent ? playingEvent.lineIndex : -1;

  // Find current and next non-header lyric lines for the Live Teleprompter
  const { currentLyricLine, nextLyricLine, currentSectionLabel } = useMemo(() => {
    let secLabel = "";
    let curLine: ParsedLine | null = null;
    let nextLine: ParsedLine | null = null;

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.isSectionHeader && l.sectionLabel) {
        if (playingLineIndex === -1 || l.lineIndex <= playingLineIndex) {
          secLabel = l.sectionLabel;
        }
      }
      if (l.lineIndex === playingLineIndex) {
        curLine = l;
        for (let j = i + 1; j < lines.length; j++) {
          if (!lines[j].isSectionHeader) {
            nextLine = lines[j];
            break;
          }
        }
        break;
      }
    }

    if (!curLine) {
      const firstPlayable = lines.find((l) => !l.isSectionHeader) ?? null;
      curLine = firstPlayable;
      if (firstPlayable) {
        const idx = lines.indexOf(firstPlayable);
        nextLine = lines.slice(idx + 1).find((l) => !l.isSectionHeader) ?? null;
      }
    }

    return {
      currentLyricLine: curLine,
      nextLyricLine: nextLine,
      currentSectionLabel: secLabel,
    };
  }, [lines, playingLineIndex]);

  // Auto-scroll lyric sheet to follow active playing line
  useEffect(() => {
    if (!isPlaying || playingLineIndex < 0) return;
    const el = lineRowRefs.current.get(playingLineIndex);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [isPlaying, playingLineIndex]);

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
    const clamped = Math.max(0, Math.min(durationMs || ms, ms));
    setCurrentMs(clamped);
    timerBaseMsRef.current = clamped;
    timerStartRef.current = performance.now();
    engineRef.current?.seekMs(clamped);
  };

  const getLiveMs = useCallback(() => {
    return Math.round(
      backingBlob && engineRef.current
        ? engineRef.current.getCurrentTimeMs()
        : currentMs
    );
  }, [backingBlob, currentMs]);

  const handleStampChord = useCallback(() => {
    if (chordEvents.length === 0 || cursorIndex >= chordEvents.length) return;
    const stampMs = getLiveMs();
    const updated = chordEvents.map((ev, idx) =>
      idx === cursorIndex ? { ...ev, timestampMs: stampMs } : ev
    );
    onEventsChange(updated);
    setCursorIndex((prev) => Math.min(chordEvents.length - 1, prev + 1));
    setSavedNotice(false);
    setLastShiftMsg(`ประทับเวลา ${chordEvents[cursorIndex].chord} = ${formatMs(stampMs)}`);
  }, [chordEvents, cursorIndex, getLiveMs, onEventsChange]);

  const handleShiftTime = (deltaMs: number) => {
    if (chordEvents.length === 0) return;
    const updated = chordEvents.map((ev, idx) => {
      const shouldShift =
        shiftScope === "all" ||
        (shiftScope === "from-cursor" && idx >= cursorIndex) ||
        (shiftScope === "single" && idx === cursorIndex);
      if (!shouldShift) return ev;
      return {
        ...ev,
        timestampMs: Math.max(0, ev.timestampMs + deltaMs),
      };
    });
    onEventsChange(updated);
    setSavedNotice(false);
    const sign = deltaMs >= 0 ? "+" : "";
    const scopeLabel =
      shiftScope === "all"
        ? "ทั้งเพลง"
        : shiftScope === "from-cursor"
        ? `ตั้งแต่ #${cursorIndex + 1} (${chordEvents[cursorIndex]?.chord ?? ""}) ลงไป`
        : `เฉพาะ #${cursorIndex + 1} (${chordEvents[cursorIndex]?.chord ?? ""})`;
    setLastShiftMsg(`เลื่อนเวลา ${sign}${(deltaMs / 1000).toFixed(1)}s (${scopeLabel})`);
  };

  const handleSnapCursorToNow = (shiftFollowing: boolean) => {
    const target = chordEvents[cursorIndex];
    if (!target) return;
    const nowMs = getLiveMs();
    const deltaMs = nowMs - target.timestampMs;

    const updated = chordEvents.map((ev, idx) => {
      if (idx === cursorIndex) return { ...ev, timestampMs: nowMs };
      if (shiftFollowing && idx > cursorIndex) {
        return { ...ev, timestampMs: Math.max(0, ev.timestampMs + deltaMs) };
      }
      return ev;
    });
    onEventsChange(updated);
    setSavedNotice(false);
    const sign = deltaMs >= 0 ? "+" : "";
    setLastShiftMsg(
      shiftFollowing
        ? `ดึง ${target.chord} มาตรง ${formatMs(nowMs)} และเลื่อนท่อนหลังตาม (${sign}${(deltaMs / 1000).toFixed(1)}s)`
        : `ตั้งเวลา ${target.chord} = ${formatMs(nowMs)}`
    );
  };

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
    setLastShiftMsg(`รีเซ็ตเวลาเป็นค่า BPM (${bpm}) แล้ว`);
  };

  // Spacebar shortcut to tap-sync while focused on editor
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.tagName === "BUTTON")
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
      setLastShiftMsg("บันทึกเวลา Sync เรียบร้อย");
    } finally {
      setSaving(false);
    }
  };

  const selectedEvent = chordEvents[cursorIndex] ?? null;
  const nextEvent = chordEvents[cursorIndex + 1] ?? null;
  const selectedSnippet = selectedEvent
    ? lyricSnippetByEventId.get(selectedEvent.id) || ""
    : "";

  return (
    <div className="studio-surface rounded-2xl p-3.5 sm:p-5 space-y-4">
      {/* Header + Timecode + Zoom */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-stone-100">
            ซิงก์คอร์ดและเนื้อเพลงให้ตรงเสียงร้อง
          </h3>
          <p className="text-xs text-zinc-400">
            กดเล่นเพื่อดูเนื้อเพลงที่กำลังวิ่ง ถ้าเนื้อร้องมาก่อนหรือมาช้ากว่าเสียงจริง ให้คลิกเลือกบรรทัดแล้วกดปุ่มเลื่อนเวลา +- หรือปุ่มดึงให้ตรงเวลาปัจจุบัน
          </p>
        </div>

        <div className="flex items-center gap-1.5 font-mono text-xs tabular-nums">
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

      {/* Waveform */}
      <div className="overflow-hidden rounded-xl border border-white/[0.08]">
        <WaveformCanvas
          peaks={waveform?.peaks ?? null}
          durationMs={durationMs}
          currentTimeMs={currentMs}
          zoom={zoom}
          chordEvents={chordEvents}
          activeEventIndex={playingEventIndex >= 0 ? playingEventIndex : cursorIndex}
          onSeekMs={handleSeek}
          height={96}
        />
      </div>

      {/* Live Now-Playing Lyric Teleprompter */}
      <div className="rounded-xl border border-emerald-500/25 bg-[#0c1110] px-4 py-3 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-mono uppercase tracking-wider text-emerald-400">
            <span
              className={`h-2 w-2 rounded-full ${
                isPlaying ? "bg-emerald-400 animate-pulse" : "bg-zinc-500"
              }`}
            />
            กำลังแสดงตามเวลาเพลง {formatMs(currentMs)}
            {currentSectionLabel ? ` · [${currentSectionLabel}]` : ""}
          </span>
          {playingEvent && (
            <span className="font-mono text-zinc-400">
              คอร์ดปัจจุบัน:{" "}
              <strong className="text-amber-400">{playingEvent.chord}</strong>{" "}
              ({formatMs(playingEvent.timestampMs)})
            </span>
          )}
        </div>

        {/* Active lyric line */}
        {currentLyricLine ? (
          <div className="flex flex-wrap items-end gap-x-1.5 gap-y-1 pt-0.5">
            {currentLyricLine.segments.map((seg) => {
              const evIdx = seg.eventId ? eventIndexById.get(seg.eventId) ?? -1 : -1;
              const isNow = evIdx !== -1 && evIdx === playingEventIndex;
              return (
                <span
                  key={`${currentLyricLine.lineIndex}-${seg.segmentIndex}`}
                  className="inline-flex flex-col"
                >
                  {seg.chord && (
                    <span
                      className={`font-mono text-xs font-bold leading-tight ${
                        isNow ? "text-emerald-300" : "text-amber-400/80"
                      }`}
                    >
                      {seg.chord}
                    </span>
                  )}
                  <span
                    className={`text-sm sm:text-base whitespace-pre ${
                      isNow
                        ? "text-white font-semibold underline decoration-emerald-400/70 underline-offset-4"
                        : "text-stone-200"
                    }`}
                  >
                    {seg.lyric || " "}
                  </span>
                </span>
              );
            })}
          </div>
        ) : (
          <div className="text-xs text-zinc-500">ยังไม่มีเนื้อเพลงและคอร์ด</div>
        )}

        {/* Next lyric line preview */}
        {nextLyricLine && (
          <div className="truncate text-xs text-zinc-500 pt-0.5">
            ถัดไป:{" "}
            {nextLyricLine.segments
              .map((s) => `${s.chord ? `[${s.chord}]` : ""}${s.lyric}`)
              .join("")}
          </div>
        )}
      </div>

      {/* Transport + Quick Seek + Save */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={togglePlay}
            className="cursor-pointer inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-amber-400 transition-colors"
          >
            {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            {isPlaying ? "หยุด" : "เล่น"}
          </button>
          <button
            type="button"
            onClick={() => handleSeek(currentMs - 3000)}
            className="cursor-pointer inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#1b1e24] px-2.5 py-2 font-mono text-xs text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
            title="ถอยหลัง 3 วินาที"
          >
            <SkipBack className="h-3.5 w-3.5" />
            -3s
          </button>
          <button
            type="button"
            onClick={() => handleSeek(currentMs + 3000)}
            className="cursor-pointer inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#1b1e24] px-2.5 py-2 font-mono text-xs text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
            title="เดินหน้า 3 วินาที"
          >
            +3s
            <SkipForward className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="cursor-pointer rounded-lg border border-white/10 bg-[#1b1e24] p-2 text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
            title="กลับไป 00:00"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleUndo}
            className="cursor-pointer rounded-lg border border-white/10 bg-[#1b1e24] p-2 text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
            title="ย้อนเคอร์เซอร์กลับ 1 คอร์ด"
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleResetToBpm}
            className="cursor-pointer rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20 transition-colors"
            title="ล้างค่าที่ตั้งไว้ กลับเป็นค่า BPM เริ่มต้น"
          >
            ล้าง Sync
          </button>
        </div>

        <div className="flex items-center gap-2">
          {lastShiftMsg && (
            <span className="hidden md:inline text-xs text-amber-300">
              {lastShiftMsg}
            </span>
          )}
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="cursor-pointer inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400 transition-colors disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {saving ? "กำลังบันทึก..." : savedNotice ? "บันทึกแล้ว" : "บันทึก Sync"}
          </button>
        </div>
      </div>

      {/* Time Shift +- Panel + Snap-to-Now */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0e1013] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-200">
            <Clock className="h-3.5 w-3.5 text-amber-400" />
            <span>ขยับเวลาคอร์ด (+ ช้าลง / - เร็วขึ้น)</span>
          </div>

          <div className="flex items-center rounded-lg border border-white/10 bg-[#14171d] p-0.5 text-[11px]">
            {(
              [
                { id: "all", label: "ทั้งเพลง" },
                { id: "from-cursor", label: "ตั้งแต่จุดที่เลือกลงไป" },
                { id: "single", label: "เฉพาะคอร์ดนี้" },
              ] as Array<{ id: ShiftScope; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setShiftScope(opt.id)}
                className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                  shiftScope === opt.id
                    ? "bg-amber-500 text-zinc-950 font-semibold"
                    : "text-zinc-400 hover:text-stone-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { label: "-2.0s", ms: -2000 },
            { label: "-0.5s", ms: -500 },
            { label: "-0.1s", ms: -100 },
            { label: "+0.1s", ms: 100 },
            { label: "+0.5s", ms: 500 },
            { label: "+2.0s", ms: 2000 },
          ].map((btn) => (
            <button
              key={btn.label}
              type="button"
              onClick={() => handleShiftTime(btn.ms)}
              className={`cursor-pointer rounded-lg border px-2.5 py-1.5 font-mono text-xs font-medium transition-colors tabular-nums ${
                btn.ms < 0
                  ? "border-sky-500/30 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
              }`}
            >
              {btn.label}
            </button>
          ))}

          {selectedEvent && (
            <button
              type="button"
              onClick={() => handleSnapCursorToNow(true)}
              className="cursor-pointer ml-auto inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 transition-colors"
              title="เมื่อได้ยินเสียงร้องถึงท่อนที่เลือก ให้กดปุ่มนี้เพื่อดึงคอร์ดนี้และท่อนหลังทั้งหมดให้ตรงกับเวลาเพลงตอนนี้ทันที"
            >
              <Crosshair className="h-3.5 w-3.5" />
              ดึง #{cursorIndex + 1} ({selectedEvent.chord}) มาตรง {formatMs(currentMs)} + เลื่อนท่อนหลังตาม
            </button>
          )}
        </div>

        {/* Tap-to-Sync Pad with Lyric Context */}
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-white/[0.06]">
          <button
            type="button"
            onClick={handleStampChord}
            disabled={!selectedEvent}
            className="cursor-pointer flex-1 min-w-[240px] flex items-center justify-center gap-3 rounded-xl border border-amber-500/45 bg-amber-500/10 px-4 py-2.5 text-left transition-all active:scale-[0.99] hover:bg-amber-500/20 disabled:opacity-40"
          >
            <Hand className="h-5 w-5 text-amber-400 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="text-[11px] text-zinc-400 font-mono tabular-nums">
                เคาะ Tap / Spacebar ({Math.min(cursorIndex + 1, chordEvents.length)} /{" "}
                {chordEvents.length})
              </div>
              <div className="truncate text-sm font-bold text-amber-300">
                {selectedEvent ? (
                  <>
                    <span className="font-mono">{selectedEvent.chord}</span>
                    {selectedSnippet && (
                      <span className="ml-2 font-sans font-normal text-stone-200">
                        “{selectedSnippet}”
                      </span>
                    )}
                    {nextEvent && (
                      <span className="ml-2 font-mono text-xs font-normal text-zinc-400">
                        → {nextEvent.chord}
                      </span>
                    )}
                  </>
                ) : (
                  "ประทับเวลาครบทุกคอร์ดแล้ว"
                )}
              </div>
            </div>
          </button>

          {lastShiftMsg && (
            <div className="w-full md:hidden text-xs text-amber-300">{lastShiftMsg}</div>
          )}
        </div>
      </div>

      {/* Interactive Lyric + Chord Sheet Timeline */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-zinc-300">
            เนื้อเพลงพร้อมเวลาเปลี่ยนคอร์ด (คลิกที่คอร์ดเพื่อเลือกจุดและกระโดดไปฟัง)
          </span>
          <div className="flex items-center gap-3 text-[11px] text-zinc-400">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-emerald-400" /> กำลังเล่นตอนนี้
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-amber-400" /> จุดที่เลือกไว้ขยับเวลา
            </span>
          </div>
        </div>

        <div className="max-h-[380px] overflow-y-auto rounded-xl border border-white/[0.08] bg-[#0b0d11] p-3.5 sm:p-4 space-y-2.5">
          {lines.map((line) => {
            if (line.isSectionHeader) {
              return (
                <div
                  key={line.lineIndex}
                  className="pt-2 first:pt-0 font-mono text-[11px] font-semibold uppercase tracking-wider text-zinc-500"
                >
                  [{line.sectionLabel}]
                </div>
              );
            }

            const isPlayingLine = line.lineIndex === playingLineIndex;
            const hasSelectedEvent = line.segments.some(
              (s) => s.eventId && eventIndexById.get(s.eventId) === cursorIndex
            );

            return (
              <div
                key={line.lineIndex}
                ref={(el) => {
                  if (el) lineRowRefs.current.set(line.lineIndex, el);
                  else lineRowRefs.current.delete(line.lineIndex);
                }}
                className={`rounded-lg px-2.5 py-2 transition-colors ${
                  isPlayingLine
                    ? "bg-emerald-500/10 ring-1 ring-emerald-500/35"
                    : hasSelectedEvent
                    ? "bg-amber-500/[0.07] ring-1 ring-amber-500/30"
                    : "hover:bg-white/[0.03]"
                }`}
              >
                <div className="flex flex-wrap items-end gap-x-1 gap-y-1.5 leading-snug">
                  {line.segments.map((seg) => {
                    const evIdx = seg.eventId
                      ? eventIndexById.get(seg.eventId) ?? -1
                      : -1;
                    const ev = evIdx >= 0 ? chordEvents[evIdx] : null;
                    const isCursor = evIdx === cursorIndex;
                    const isPlayingEv = evIdx !== -1 && evIdx === playingEventIndex;

                    return (
                      <span
                        key={`${line.lineIndex}-${seg.segmentIndex}`}
                        className="inline-flex flex-col items-start"
                      >
                        {seg.chord && ev && (
                          <button
                            type="button"
                            onClick={() => {
                              setCursorIndex(evIdx);
                              handleSeek(ev.timestampMs);
                            }}
                            className={`cursor-pointer mb-0.5 inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] border transition-colors tabular-nums ${
                              isPlayingEv
                                ? "border-emerald-400 bg-emerald-500/25 text-emerald-200 font-bold"
                                : isCursor
                                ? "border-amber-400 bg-amber-500/25 text-amber-200 font-bold"
                                : "border-white/10 bg-[#161920] text-amber-400/90 hover:border-amber-400/60"
                            }`}
                            title={`คลิกเพื่อเลือก #${evIdx + 1} (${ev.chord}) และข้ามไปฟังที่ ${formatMs(ev.timestampMs)}`}
                          >
                            <span>{ev.chord}</span>
                            <span className="text-[10px] opacity-75">
                              {formatMs(ev.timestampMs)}
                            </span>
                          </button>
                        )}
                        <span
                          className={`text-sm whitespace-pre ${
                            isPlayingEv
                              ? "text-white font-semibold"
                              : isPlayingLine
                              ? "text-stone-100"
                              : "text-zinc-300"
                          }`}
                        >
                          {seg.lyric || " "}
                        </span>
                      </span>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Real-time AudioWorklet Phase Cancellation preview (compact at bottom) */}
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
    </div>
  );
}
