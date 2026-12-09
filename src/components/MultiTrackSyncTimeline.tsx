"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { GripHorizontal, MoveHorizontal } from "lucide-react";
import type { ChordEvent, ParsedLine } from "@/types/studio";

interface MultiTrackSyncTimelineProps {
  peaks: Float32Array | null;
  durationMs: number;
  currentMs: number;
  zoom: number;
  lines: ParsedLine[];
  chordEvents: ChordEvent[];
  playingEventIndex: number;
  cursorIndex: number;
  onSeekMs: (ms: number) => void;
  onSelectEvent: (index: number) => void;
  onBeginDragHistory: () => void;
  onShiftAllLive: (updated: ChordEvent[], msg: string) => void;
}

function formatShort(ms: number): string {
  const safe = Math.max(0, ms);
  const totalSec = Math.floor(safe / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function formatTenths(ms: number): string {
  const safe = Math.max(0, ms);
  const totalSec = Math.floor(safe / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  const t = Math.floor((safe % 1000) / 100);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${t}`;
}

interface LyricBlock {
  lineIndex: number;
  startMs: number;
  endMs: number;
  text: string;
  firstEventIndex: number;
}

export function MultiTrackSyncTimeline({
  peaks,
  durationMs,
  currentMs,
  zoom,
  lines,
  chordEvents,
  playingEventIndex,
  cursorIndex,
  onSeekMs,
  onSelectEvent,
  onBeginDragHistory,
  onShiftAllLive,
}: MultiTrackSyncTimelineProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const trackAreaRef = useRef<HTMLDivElement | null>(null);

  const [dragMode, setDragMode] = useState<"none" | "move" | "stretch">("none");
  const dragOriginRef = useRef<{
    startX: number;
    baseEvents: ChordEvent[];
    minMs: number;
    maxMs: number;
    pxPerMs: number;
  } | null>(null);

  // Compute span of chord track vs master MP3 duration
  const { minChordMs, maxChordMs, totalAxisMs } = useMemo(() => {
    if (chordEvents.length === 0) {
      const axis = Math.max(30000, durationMs || 180000);
      return { minChordMs: 0, maxChordMs: 0, totalAxisMs: axis };
    }
    let min = Infinity;
    let max = 0;
    for (const ev of chordEvents) {
      if (ev.timestampMs < min) min = ev.timestampMs;
      if (ev.timestampMs > max) max = ev.timestampMs;
    }
    const safeMin = Number.isFinite(min) ? min : 0;
    const axis = Math.max(30000, durationMs || 0, max + 6000);
    return { minChordMs: safeMin, maxChordMs: max, totalAxisMs: axis };
  }, [chordEvents, durationMs]);

  // Build lyric blocks mapped to the exact same time axis
  const lyricBlocks = useMemo<LyricBlock[]>(() => {
    const eventById = new Map<string, { ev: ChordEvent; idx: number }>();
    chordEvents.forEach((ev, idx) => eventById.set(ev.id, { ev, idx }));

    const blocks: LyricBlock[] = [];
    for (const line of lines) {
      if (line.isSectionHeader) continue;
      const lineEvents: Array<{ ev: ChordEvent; idx: number }> = [];
      for (const seg of line.segments) {
        if (seg.eventId) {
          const found = eventById.get(seg.eventId);
          if (found) lineEvents.push(found);
        }
      }
      if (lineEvents.length === 0) continue;
      const startMs = Math.min(...lineEvents.map((x) => x.ev.timestampMs));
      const text = line.segments
        .map((s) => s.lyric.trim())
        .filter(Boolean)
        .join(" ")
        .trim();
      const chordSummary = lineEvents.map((x) => x.ev.chord).join(" ");
      blocks.push({
        lineIndex: line.lineIndex,
        startMs,
        endMs: startMs + 4000,
        text: text || chordSummary,
        firstEventIndex: lineEvents[0].idx,
      });
    }

    blocks.sort((a, b) => a.startMs - b.startMs);
    for (let i = 0; i < blocks.length; i++) {
      const nextStart = blocks[i + 1]?.startMs;
      blocks[i].endMs =
        nextStart !== undefined
          ? Math.max(blocks[i].startMs + 800, nextStart - 80)
          : Math.min(totalAxisMs, blocks[i].startMs + 5000);
    }
    return blocks;
  }, [lines, chordEvents, totalAxisMs]);

  const widthPct = `${Math.round(zoom * 100)}%`;

  // Draw Track 1 MP3 Waveform across `0 -> durationMs` inside `totalAxisMs`
  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(48, Math.floor(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const mp3Width =
      totalAxisMs > 0 && durationMs > 0 ? (durationMs / totalAxisMs) * w : w;

    // Subtle MP3 track background span
    ctx.fillStyle = "rgba(245, 158, 11, 0.08)";
    ctx.fillRect(0, 0, mp3Width, h);

    // Center line
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    if (peaks && peaks.length > 0) {
      const barCount = Math.min(peaks.length, Math.max(80, Math.floor(mp3Width / 2)));
      const step = peaks.length / barCount;
      const barW = Math.max(1, mp3Width / barCount - 0.5);
      ctx.fillStyle = "#f59e0b";
      for (let i = 0; i < barCount; i++) {
        const val = peaks[Math.min(peaks.length - 1, Math.floor(i * step))] || 0;
        const barH = Math.max(2, val * (h - 10));
        const x = (i / barCount) * mp3Width;
        ctx.fillRect(x, (h - barH) / 2, barW, barH);
      }
    } else {
      ctx.fillStyle = "rgba(161,161,170,0.45)";
      ctx.font = "11px monospace";
      ctx.fillText("ยังไม่ได้อัปโหลดไฟล์ MP3 (ใช้แกนเวลาจำลอง)", 12, h / 2 + 4);
    }
  }, [peaks, durationMs, totalAxisMs, zoom]);

  // Pointer drag handlers for moving or stretching Track 2/3
  useEffect(() => {
    if (dragMode === "none") return;

    const onMove = (e: PointerEvent) => {
      const origin = dragOriginRef.current;
      if (!origin) return;
      const dx = e.clientX - origin.startX;
      const deltaMs = dx / origin.pxPerMs;

      if (dragMode === "move") {
        // Clamp shift so minimum chord never goes below 0 (preserves relative spacing!)
        const safeDelta = Math.max(-origin.minMs, deltaMs);
        const updated = origin.baseEvents.map((ev) => ({
          ...ev,
          timestampMs: Math.max(0, Math.round(ev.timestampMs + safeDelta)),
        }));
        const sign = safeDelta >= 0 ? "+" : "";
        onShiftAllLive(
          updated,
          `ลากขยับคอร์ด+เนื้อเพลง ${sign}${(safeDelta / 1000).toFixed(1)}s`
        );
      } else if (dragMode === "stretch") {
        const oldSpan = Math.max(1000, origin.maxMs - origin.minMs);
        const newSpan = Math.max(5000, oldSpan + deltaMs);
        const ratio = newSpan / oldSpan;
        const updated = origin.baseEvents.map((ev) => ({
          ...ev,
          timestampMs: Math.max(
            0,
            Math.round(origin.minMs + (ev.timestampMs - origin.minMs) * ratio)
          ),
        }));
        onShiftAllLive(
          updated,
          `ยืด/หดความยาวคอร์ด+เนื้อเพลงเป็น ${formatTenths(
            origin.minMs + newSpan
          )} (${Math.round(ratio * 100)}%)`
        );
      }
    };

    const onUp = () => {
      setDragMode("none");
      dragOriginRef.current = null;
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragMode, onShiftAllLive]);

  const startTrackDrag = (mode: "move" | "stretch", e: React.PointerEvent) => {
    e.stopPropagation();
    const el = trackAreaRef.current;
    if (!el || chordEvents.length === 0) return;
    const widthPx = el.getBoundingClientRect().width;
    if (widthPx <= 0) return;

    onBeginDragHistory();
    dragOriginRef.current = {
      startX: e.clientX,
      baseEvents: chordEvents.map((ev) => ({ ...ev })),
      minMs: minChordMs,
      maxMs: maxChordMs,
      pxPerMs: widthPx / totalAxisMs,
    };
    setDragMode(mode);
  };

  const handleRulerOrWaveClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = trackAreaRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeekMs(Math.round(ratio * totalAxisMs));
  };

  // Ruler tick marks every 15s or 30s depending on duration/zoom
  const rulerTicks = useMemo(() => {
    const stepMs = zoom >= 2.5 ? 10000 : zoom >= 1.5 ? 15000 : 30000;
    const ticks: number[] = [];
    for (let t = 0; t <= totalAxisMs; t += stepMs) {
      ticks.push(t);
    }
    return ticks;
  }, [totalAxisMs, zoom]);

  const playheadPct = totalAxisMs > 0 ? (currentMs / totalAxisMs) * 100 : 0;
  const chordStartPct = totalAxisMs > 0 ? (minChordMs / totalAxisMs) * 100 : 0;
  const chordSpanPct =
    totalAxisMs > 0
      ? Math.max(2, ((Math.max(maxChordMs, minChordMs + 2000) - minChordMs) / totalAxisMs) * 100)
      : 100;

  const lengthDiffSec =
    durationMs > 0 && maxChordMs > 0 ? (maxChordMs - durationMs) / 1000 : null;

  return (
    <div className="rounded-xl border border-white/[0.09] bg-[#0b0d12] overflow-hidden select-none">
      {/* Summary Header comparing MP3 length vs Chords/Lyrics span */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] bg-[#101319] px-3 py-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
          <span className="text-amber-400">
            1. MP3: 00:00.0 → {formatTenths(durationMs)}
          </span>
          <span className="text-sky-300">
            2–3. คอร์ด/เนื้อเพลง: {formatTenths(minChordMs)} → {formatTenths(maxChordMs)}
          </span>
          {lengthDiffSec !== null && Math.abs(lengthDiffSec) >= 1 && (
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                lengthDiffSec > 0
                  ? "bg-rose-500/15 text-rose-300 border border-rose-500/30"
                  : "bg-sky-500/15 text-sky-300 border border-sky-500/30"
              }`}
            >
              {lengthDiffSec > 0
                ? `คอร์ดยาวกว่าเพลง +${lengthDiffSec.toFixed(1)}s`
                : `คอร์ดสั้นกว่าเพลง ${lengthDiffSec.toFixed(1)}s`}
            </span>
          )}
        </div>
        <span className="text-zinc-400">
          ลากแถบสีฟ้า/เขียวซ้าย-ขวาเพื่อเลื่อน · ดึงขอบขวาเพื่อยืด/หดให้ยาวเท่า MP3
        </span>
      </div>

      {/* Scrollable 3-Track Container */}
      <div ref={scrollRef} className="overflow-x-auto">
        <div
          ref={trackAreaRef}
          style={{ width: widthPct, minWidth: "100%" }}
          className="relative"
        >
          {/* Shared Vertical Playhead cutting through all 3 tracks */}
          <div
            className="pointer-events-none absolute top-0 bottom-0 z-30 w-[2px] bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.9)]"
            style={{ left: `${Math.min(100, Math.max(0, playheadPct))}%` }}
          >
            <div className="absolute top-0 -left-[5px] h-2.5 w-3 rounded-b-sm bg-amber-400" />
          </div>

          {/* 0. Shared Time Ruler */}
          <div
            onClick={handleRulerOrWaveClick}
            className="relative h-6 cursor-pointer border-b border-white/[0.08] bg-[#12151d] font-mono text-[10px] text-zinc-400"
          >
            {rulerTicks.map((t) => (
              <div
                key={t}
                style={{ left: `${(t / totalAxisMs) * 100}%` }}
                className="absolute top-0 bottom-0 border-l border-white/15 pl-1 pt-0.5 tabular-nums"
              >
                {formatShort(t)}
              </div>
            ))}
          </div>

          {/* TRACK 1: MP3 Waveform (Master Axis) */}
          <div
            onClick={handleRulerOrWaveClick}
            className="relative h-[62px] cursor-pointer border-b border-white/[0.08] bg-[#0d1016]"
          >
            <span className="pointer-events-none absolute left-2 top-1 z-20 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
              1 · Wave MP3 (แกนหลัก)
            </span>
            <canvas ref={waveCanvasRef} className="h-full w-full block" />
          </div>

          {/* TRACK 2: Chords Track (Draggable + Right-Edge Stretch Handle) */}
          <div className="relative h-[54px] border-b border-white/[0.08] bg-[#0b0e14]">
            <span className="pointer-events-none absolute left-2 top-1 z-20 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-300">
              2 · คอร์ด ({chordEvents.length})
            </span>

            {chordEvents.length > 0 && (
              <div
                onPointerDown={(e) => startTrackDrag("move", e)}
                style={{
                  left: `${chordStartPct}%`,
                  width: `${chordSpanPct}%`,
                }}
                className={`absolute top-5 bottom-1.5 rounded-md border bg-sky-500/15 transition-colors ${
                  dragMode === "move"
                    ? "cursor-grabbing border-sky-300 bg-sky-500/25"
                    : "cursor-grab border-sky-400/45 hover:border-sky-300/80"
                }`}
                title="ลากซ้าย-ขวาเพื่อเลื่อนตำแหน่งคอร์ดและเนื้อเพลงทั้งหมด"
              >
                {/* Individual chord pins along the clip */}
                <div className="relative h-full w-full overflow-hidden">
                  {chordEvents.map((ev, idx) => {
                    const span = Math.max(2000, maxChordMs - minChordMs);
                    const relPct = ((ev.timestampMs - minChordMs) / span) * 100;
                    const isNow = idx === playingEventIndex;
                    const isCur = idx === cursorIndex;
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectEvent(idx);
                          onSeekMs(ev.timestampMs);
                        }}
                        style={{ left: `${relPct}%` }}
                        className={`cursor-pointer absolute top-1 bottom-1 -ml-px border-l pl-1 font-mono text-[10px] leading-none whitespace-nowrap ${
                          isNow
                            ? "z-20 border-emerald-400 text-emerald-200 font-bold"
                            : isCur
                            ? "z-10 border-amber-400 text-amber-200 font-bold"
                            : "border-sky-300/35 text-sky-200/85 hover:text-white"
                        }`}
                        title={`#${idx + 1} ${ev.chord} @ ${formatTenths(ev.timestampMs)}`}
                      >
                        {ev.chord}
                      </button>
                    );
                  })}
                </div>

                {/* Right-edge stretch handle to scale tempo/length to MP3 */}
                <div
                  onPointerDown={(e) => startTrackDrag("stretch", e)}
                  className="absolute right-0 top-0 bottom-0 z-20 flex w-3 cursor-ew-resize items-center justify-center rounded-r bg-sky-400/40 hover:bg-sky-300/80 text-zinc-950"
                  title="ดึงขอบขวาเพื่อยืด/หดความยาวคอร์ดและเนื้อเพลงให้พอดีความยาว MP3"
                >
                  <MoveHorizontal className="h-3 w-3" />
                </div>
              </div>
            )}
          </div>

          {/* TRACK 3: Lyrics Track (Aligned to same time axis, draggable) */}
          <div className="relative h-[54px] bg-[#0a0d12]">
            <span className="pointer-events-none absolute left-2 top-1 z-20 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
              3 · เนื้อเพลง ({lyricBlocks.length} ท่อน)
            </span>

            {lyricBlocks.length > 0 && (
              <div
                onPointerDown={(e) => startTrackDrag("move", e)}
                style={{
                  left: `${chordStartPct}%`,
                  width: `${chordSpanPct}%`,
                }}
                className={`absolute top-5 bottom-1.5 rounded-md border bg-emerald-500/10 ${
                  dragMode === "move"
                    ? "cursor-grabbing border-emerald-300 bg-emerald-500/20"
                    : "cursor-grab border-emerald-500/40 hover:border-emerald-400/80"
                }`}
                title="ลากซ้าย-ขวาเพื่อเลื่อนเนื้อเพลงและคอร์ดให้ตรงกับเสียงร้องบน MP3"
              >
                <div className="relative h-full w-full overflow-hidden">
                  {lyricBlocks.map((b) => {
                    const span = Math.max(2000, maxChordMs - minChordMs);
                    const leftPct = ((b.startMs - minChordMs) / span) * 100;
                    const blockW = Math.max(
                      1.5,
                      ((b.endMs - b.startMs) / span) * 100
                    );
                    const isActive =
                      currentMs >= b.startMs && currentMs < b.endMs;
                    return (
                      <button
                        key={b.lineIndex}
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectEvent(b.firstEventIndex);
                          onSeekMs(b.startMs);
                        }}
                        style={{ left: `${leftPct}%`, width: `${blockW}%` }}
                        className={`cursor-pointer absolute top-0.5 bottom-0.5 overflow-hidden rounded-sm border px-1 text-left text-[10px] truncate transition-colors ${
                          isActive
                            ? "z-10 border-emerald-400 bg-emerald-500/35 text-white font-semibold"
                            : "border-emerald-500/25 bg-emerald-500/10 text-emerald-200/80 hover:bg-emerald-500/20"
                        }`}
                        title={`${formatTenths(b.startMs)} — ${b.text}`}
                      >
                        {b.text}
                      </button>
                    );
                  })}
                </div>
                <div className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 opacity-40">
                  <GripHorizontal className="h-3 w-3 text-emerald-300" />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
