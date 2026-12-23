"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Magnet, MoveHorizontal, Pin, PinOff, Sparkles, Volume2, VolumeX, Wand2 } from "lucide-react";
import type { ChordEvent, ParsedLine } from "@/types/studio";
import type { SectionAnchorDescriptor } from "@/lib/ai-chord-helper";

export type DragAffectMode = "ripple" | "single" | "all";

interface MultiTrackSyncTimelineProps {
  peaks: Float32Array | null;
  durationMs: number;
  currentMs: number;
  isPlaying: boolean;
  zoom: number;
  lines: ParsedLine[];
  chordEvents: ChordEvent[];
  playingEventIndex: number;
  cursorIndex: number;
  dragAffectMode: DragAffectMode;
  onDragAffectModeChange: (mode: DragAffectMode) => void;
  onSeekMs: (ms: number) => void;
  onSelectEvent: (index: number) => void;
  onBeginDragHistory: () => void;
  onShiftAllLive: (updated: ChordEvent[], msg: string) => void;
  onShiftTime?: (deltaMs: number, mode: DragAffectMode) => void;
  onSnapCursorToNow?: (mode: DragAffectMode) => void;
  onDeleteWaveRange?: (startMs: number, endMs: number) => void;
  /** Optional independent lyric offset (ms) relative to Track 2 chords */
  lyricOffsetMs?: number;
  onLyricOffsetChange?: (nextMs: number) => void;
  /** Optional pre-rendered MIDI / MusicXML notes for the Mini-Track visual strip */
  midiNotes?: Array<{ timeMs: number; durationMs: number; role: string }>;
  midiOffsetMs?: number;
  onMidiOffsetChange?: (nextMs: number) => void;
  mp3AudioEnabled?: boolean;
  onToggleMp3Audio?: () => void;
  midiAudioEnabled?: boolean;
  onToggleMidiAudio?: () => void;
  chordAudioEnabled?: boolean;
  onToggleChordAudio?: () => void;
  onOpenQuickEditLyric?: () => void;
  onOpenDuplicateSection?: () => void;
  onAiDetectSectionPins?: (
    sections: SectionAnchorDescriptor[]
  ) => Promise<{ anchors: Record<string, number>; summary: string } | null>;
  aiPinning?: boolean;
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
  eventIndices: number[];
  firstEventIndex: number;
}

type ActiveDrag =
  | { kind: "none" }
  | {
      kind: "move-events";
      targetIndices: number[];
      anchorMs: number;
      label: string;
      startX: number;
      moved: boolean;
      clickEventIndex: number;
      clickSeekMs: number;
      baseEvents: ChordEvent[];
      pxPerMs: number;
    }
  | {
      kind: "stretch";
      startX: number;
      baseEvents: ChordEvent[];
      minMs: number;
      maxMs: number;
      pxPerMs: number;
    }
  | {
      kind: "resize-lyric";
      startX: number;
      baseEvents: ChordEvent[];
      block: LyricBlock;
      pxPerMs: number;
    };

export function MultiTrackSyncTimeline({
  peaks,
  durationMs,
  currentMs,
  isPlaying,
  zoom,
  lines,
  chordEvents,
  playingEventIndex,
  cursorIndex,
  dragAffectMode,
  onDragAffectModeChange,
  onSeekMs,
  onSelectEvent,
  onBeginDragHistory,
  onShiftAllLive,
  onShiftTime,
  onSnapCursorToNow,
  onDeleteWaveRange,
  lyricOffsetMs = 0,
  onLyricOffsetChange,
  midiNotes = [],
  midiOffsetMs = 0,
  onMidiOffsetChange,
  mp3AudioEnabled = true,
  onToggleMp3Audio,
  midiAudioEnabled = false,
  onToggleMidiAudio,
  chordAudioEnabled = true,
  onToggleChordAudio,
  onOpenQuickEditLyric,
  onOpenDuplicateSection,
  onAiDetectSectionPins,
  aiPinning = false,
}: MultiTrackSyncTimelineProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const midiCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const trackAreaRef = useRef<HTMLDivElement | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [snappedToPlayhead, setSnappedToPlayhead] = useState(false);
  const [lyricAdjustMode, setLyricAdjustMode] = useState<"linked" | "independent">("linked");
  const dragRef = useRef<ActiveDrag>({ kind: "none" });
  const [pinnedSections, setPinnedSections] = useState<Record<string, number>>({});
  const [waveSelection, setWaveSelection] = useState<{
    startMs: number;
    endMs: number;
  } | null>(null);
  const waveSelectRef = useRef<{
    startX: number;
    anchorMs: number;
    moved: boolean;
  } | null>(null);
  const [selectingWave, setSelectingWave] = useState(false);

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

  // Drag-to-select region on Track 1 (Wave MP3) + Delete/Backspace to cut selected range
  useEffect(() => {
    if (!selectingWave) return;
    const clientXToMs = (clientX: number) => {
      const el = trackAreaRef.current;
      if (!el) return 0;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      return Math.min(durationMs || totalAxisMs, Math.round(ratio * totalAxisMs));
    };

    const onMove = (e: PointerEvent) => {
      const st = waveSelectRef.current;
      if (!st) return;
      if (Math.abs(e.clientX - st.startX) >= 5) st.moved = true;
      if (!st.moved) return;
      const cur = clientXToMs(e.clientX);
      setWaveSelection({
        startMs: Math.min(st.anchorMs, cur),
        endMs: Math.max(st.anchorMs, cur),
      });
    };

    const onUp = () => {
      const st = waveSelectRef.current;
      waveSelectRef.current = null;
      setSelectingWave(false);
      if (st && !st.moved) {
        setWaveSelection(null);
        onSeekMs(st.anchorMs);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [selectingWave, durationMs, totalAxisMs, onSeekMs]);

  useEffect(() => {
    if (!waveSelection || !onDeleteWaveRange) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape") {
        setWaveSelection(null);
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        if (waveSelection.endMs - waveSelection.startMs >= 200) {
          e.preventDefault();
          const { startMs, endMs } = waveSelection;
          setWaveSelection(null);
          onDeleteWaveRange(startMs, endMs);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [waveSelection, onDeleteWaveRange]);

  const handleWavePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = trackAreaRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const anchorMs = Math.min(durationMs || totalAxisMs, Math.round(ratio * totalAxisMs));
    waveSelectRef.current = { startX: e.clientX, anchorMs, moved: false };
    setSelectingWave(true);
  };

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
        eventIndices: lineEvents.map((x) => x.idx),
        firstEventIndex: lineEvents[0].idx,
      });
    }

    blocks.sort((a, b) => a.startMs - b.startMs);
    for (let i = 0; i < blocks.length; i++) {
      const nextStart = blocks[i + 1]?.startMs;
      blocks[i].endMs =
        nextStart !== undefined
          ? Math.max(blocks[i].startMs + 200, nextStart)
          : totalAxisMs;
    }
    return blocks;
  }, [lines, chordEvents, totalAxisMs]);

  const widthPct = `${Math.round(zoom * 100)}%`;

  // Group chord events into song sections (Intro, Verse 1, Chorus, ...) for per-section duration scaling
  const sections = useMemo(() => {
    const eventById = new Map<string, number>();
    chordEvents.forEach((ev, idx) => eventById.set(ev.id, idx));

    const result: Array<{
      id: string;
      label: string;
      eventIndices: number[];
      startIndex: number;
      endIndex: number;
    }> = [];

    let currentLabel = "Intro";
    let currentIndices: number[] = [];
    let secCounter = 0;

    const flush = () => {
      if (currentIndices.length === 0) return;
      result.push({
        id: `sec-${secCounter++}`,
        label: currentLabel,
        eventIndices: currentIndices,
        startIndex: currentIndices[0],
        endIndex: currentIndices[currentIndices.length - 1],
      });
      currentIndices = [];
    };

    for (const line of lines) {
      if (line.isSectionHeader) {
        flush();
        currentLabel = line.sectionLabel || `Section ${secCounter + 1}`;
        continue;
      }
      for (const seg of line.segments) {
        if (seg.eventId) {
          const idx = eventById.get(seg.eventId);
          if (idx !== undefined) currentIndices.push(idx);
        }
      }
    }
    flush();
    return result;
  }, [lines, chordEvents]);

  const activeSection = useMemo(() => {
    return (
      sections.find((s) => s.eventIndices.includes(cursorIndex)) ??
      sections.find((s) => s.eventIndices.includes(playingEventIndex)) ??
      sections[0] ??
      null
    );
  }, [sections, cursorIndex, playingEventIndex]);

  const handleScaleSection = (ratio: number, customLabel?: string) => {
    if (!activeSection || activeSection.eventIndices.length < 2) return;
    const startIdx = activeSection.startIndex;
    const endIdx = activeSection.endIndex;
    const startMs = chordEvents[startIdx]?.timestampMs ?? 0;
    const oldEndMs = chordEvents[endIdx]?.timestampMs ?? startMs;
    const oldSpan = Math.max(500, oldEndMs - startMs);
    const newSpan = Math.max(500, oldSpan * ratio);
    const endDeltaMs = newSpan - oldSpan;

    onBeginDragHistory();
    const updated = chordEvents.map((ev, idx) => {
      if (idx > startIdx && idx <= endIdx) {
        return {
          ...ev,
          timestampMs: Math.max(0, Math.round(startMs + (ev.timestampMs - startMs) * ratio)),
        };
      }
      if (idx > endIdx) {
        return {
          ...ev,
          timestampMs: Math.max(0, Math.round(ev.timestampMs + endDeltaMs)),
        };
      }
      return ev;
    });

    onShiftAllLive(
      updated,
      customLabel ||
        `ปรับความยาวท่อน [${activeSection.label}] ${Math.round(ratio * 100)}% (ดันท่อนหลังตาม)`
    );
  };

  const handleFitActiveSectionEndToNow = () => {
    if (!activeSection || activeSection.eventIndices.length < 2) return;
    const startIdx = activeSection.startIndex;
    const endIdx = activeSection.endIndex;
    const startMs = chordEvents[startIdx]?.timestampMs ?? 0;
    const oldEndMs = chordEvents[endIdx]?.timestampMs ?? startMs;
    if (currentMs <= startMs + 400) return;
    const oldSpan = Math.max(500, oldEndMs - startMs);
    const newSpan = currentMs - startMs;
    const ratio = newSpan / oldSpan;
    handleScaleSection(
      ratio,
      `หด/ยืดท่อน [${activeSection.label}] ให้จบตรง ${formatTenths(currentMs)} (${Math.round(
        ratio * 100
      )}%)`
    );
  };

  // Songsterr-style Section Anchor Pin Sync on MP3 waveform:
  // Pinning section starts interpolates all chords + lyrics proportionally between pinned anchors
  // and scales the remaining tail to match the last pinned span's tempo.
  const applySectionPins = (nextPins: Record<string, number>, statusMsg: string) => {
    const anchors = sections
      .filter((s) => nextPins[s.id] !== undefined)
      .map((s) => ({
        sectionId: s.id,
        label: s.label,
        eventIndex: s.startIndex,
        targetMs: nextPins[s.id],
      }))
      .sort((a, b) => a.eventIndex - b.eventIndex);

    if (anchors.length === 0 || chordEvents.length === 0) return;

    onBeginDragHistory();

    const firstA = anchors[0];
    const lastA = anchors[anchors.length - 1];
    const firstOldMs = chordEvents[firstA.eventIndex]?.timestampMs ?? 0;
    const firstDelta = firstA.targetMs - firstOldMs;

    // Tail tempo ratio from the last two pinned anchors (if >= 2 pins)
    let tailRatio = 1;
    if (anchors.length >= 2) {
      const prevA = anchors[anchors.length - 2];
      const oldSpan =
        (chordEvents[lastA.eventIndex]?.timestampMs ?? 0) -
        (chordEvents[prevA.eventIndex]?.timestampMs ?? 0);
      const newSpan = lastA.targetMs - prevA.targetMs;
      if (oldSpan > 500 && newSpan > 500) {
        tailRatio = Math.max(0.4, Math.min(2.5, newSpan / oldSpan));
      }
    }
    const lastOldMs = chordEvents[lastA.eventIndex]?.timestampMs ?? 0;

    const updated = chordEvents.map((ev, idx) => {
      if (idx < firstA.eventIndex) {
        return {
          ...ev,
          timestampMs: Math.max(0, Math.round(ev.timestampMs + firstDelta)),
        };
      }
      if (idx > lastA.eventIndex) {
        const offsetFromLast = ev.timestampMs - lastOldMs;
        return {
          ...ev,
          timestampMs: Math.max(0, Math.round(lastA.targetMs + offsetFromLast * tailRatio)),
        };
      }
      for (let m = 0; m < anchors.length; m++) {
        const a = anchors[m];
        if (idx === a.eventIndex) {
          return { ...ev, timestampMs: a.targetMs };
        }
        const b = anchors[m + 1];
        if (b && idx > a.eventIndex && idx < b.eventIndex) {
          const oldA = chordEvents[a.eventIndex]?.timestampMs ?? 0;
          const oldB = chordEvents[b.eventIndex]?.timestampMs ?? oldA;
          const oldSpan = oldB - oldA;
          const frac =
            oldSpan > 100
              ? (ev.timestampMs - oldA) / oldSpan
              : (idx - a.eventIndex) / Math.max(1, b.eventIndex - a.eventIndex);
          return {
            ...ev,
            timestampMs: Math.max(0, Math.round(a.targetMs + frac * (b.targetMs - a.targetMs))),
          };
        }
      }
      return ev;
    });

    setPinnedSections(nextPins);
    onShiftAllLive(updated, statusMsg);
  };

  const handlePinSectionAtCurrentMs = (targetSec = activeSection) => {
    if (!targetSec || chordEvents.length === 0) return;
    const pinMs = Math.max(0, Math.round(currentMs));

    const nextPins: Record<string, number> = { ...pinnedSections, [targetSec.id]: pinMs };
    for (const s of sections) {
      if (s.id === targetSec.id) continue;
      const existing = nextPins[s.id];
      if (existing === undefined) continue;
      if (s.startIndex < targetSec.startIndex && existing >= pinMs) {
        delete nextPins[s.id];
      } else if (s.startIndex > targetSec.startIndex && existing <= pinMs) {
        delete nextPins[s.id];
      }
    }

    const pinCount = Object.keys(nextPins).length;
    applySectionPins(
      nextPins,
      `ปักหมุด [${targetSec.label}] ตรง ${formatTenths(pinMs)} (${pinCount} หมุด · เฉลี่ยคอร์ด+เนื้ออัตโนมัติ)`
    );
  };

  const handleRunAiPinSections = async () => {
    if (!onAiDetectSectionPins || sections.length === 0) return;
    const descriptors: SectionAnchorDescriptor[] = sections.map((s) => {
      const firstChords = s.eventIndices
        .slice(0, 4)
        .map((idx) => chordEvents[idx]?.chord ?? "")
        .filter(Boolean)
        .join(" ");
      const firstEv = chordEvents[s.startIndex];
      const lyricLine = firstEv
        ? lines.find((l) => !l.isSectionHeader && l.lineIndex === firstEv.lineIndex)
        : undefined;
      const firstLyric = lyricLine
        ? lyricLine.segments
            .map((seg) => seg.lyric.trim())
            .filter(Boolean)
            .join(" ")
            .slice(0, 60)
        : "";
      return {
        id: s.id,
        label: s.label,
        firstChords,
        firstLyric,
      };
    });

    const res = await onAiDetectSectionPins(descriptors);
    if (res && Object.keys(res.anchors).length > 0) {
      applySectionPins(res.anchors, res.summary);
    }
  };

  const handleUnpinSection = (secId: string) => {
    setPinnedSections((prev) => {
      const next = { ...prev };
      delete next[secId];
      return next;
    });
  };

  // Auto-scroll horizontal timeline to keep yellow playhead synced with Note-Time (both playing & seeking)
  useEffect(() => {
    if (isDragging || selectingWave || zoom <= 1) return;
    const scroller = scrollRef.current;
    const trackEl = trackAreaRef.current;
    if (!scroller || !trackEl || totalAxisMs <= 0) return;

    const totalW = trackEl.getBoundingClientRect().width;
    const viewW = scroller.clientWidth;
    if (totalW <= viewW) return;

    const playheadX = (currentMs / totalAxisMs) * totalW;
    if (isPlaying) {
      const targetScrollLeft = Math.max(0, Math.min(totalW - viewW, playheadX - viewW * 0.28));
      if (Math.abs(scroller.scrollLeft - targetScrollLeft) > 8) {
        scroller.scrollLeft = targetScrollLeft;
      }
    } else {
      // When paused/seeking, only scroll if the yellow playhead falls outside the visible viewport
      const margin = viewW * 0.1;
      if (
        playheadX < scroller.scrollLeft + margin ||
        playheadX > scroller.scrollLeft + viewW - margin
      ) {
        scroller.scrollLeft = Math.max(0, Math.min(totalW - viewW, playheadX - viewW * 0.28));
      }
    }
  }, [isPlaying, isDragging, selectingWave, currentMs, totalAxisMs, zoom]);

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

    ctx.fillStyle = "rgba(245, 158, 11, 0.08)";
    ctx.fillRect(0, 0, mp3Width, h);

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

  // Draw Pre-rendered MIDI / MusicXML Mini-Track on the exact same `totalAxisMs` time axis
  useEffect(() => {
    const canvas = midiCanvasRef.current;
    if (!canvas || midiNotes.length === 0 || totalAxisMs <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(36, Math.floor(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    for (let i = 0; i < midiNotes.length; i++) {
      const n = midiNotes[i];
      if (n.role === "vocals" || n.role === "other") continue;
      const shiftedMs = n.timeMs + midiOffsetMs;
      if (shiftedMs + n.durationMs < 0 || shiftedMs > totalAxisMs) continue;
      const x = (shiftedMs / totalAxisMs) * w;
      const nw = Math.max(1.5, Math.min(28, (n.durationMs / totalAxisMs) * w));
      if (n.role === "rhythm") {
        ctx.fillStyle = "rgba(167, 139, 250, 0.9)";
        ctx.fillRect(x, 34, nw, 18);
      } else if (n.role === "lead") {
        ctx.fillStyle = "rgba(56, 189, 248, 0.92)";
        ctx.fillRect(x, 56, nw, 16);
      } else if (n.role === "bass") {
        ctx.fillStyle = "rgba(52, 211, 153, 0.78)";
        ctx.fillRect(x, 76, nw, 12);
      } else if (n.role === "drums") {
        ctx.fillStyle = "rgba(251, 191, 36, 0.75)";
        ctx.fillRect(x, 92, 2.2, 13);
      }
    }
  }, [midiNotes, midiOffsetMs, totalAxisMs, zoom]);

  // Global pointer move/up for dragging individual chords, lyric blocks, or stretch handle
  useEffect(() => {
    if (!isDragging) return;

    const onMove = (e: PointerEvent) => {
      const active = dragRef.current;
      if (active.kind === "none") return;

      const dx = e.clientX - active.startX;

      if (active.kind === "move-events") {
        if (!active.moved && Math.abs(dx) < 4) return;
        if (!active.moved) {
          active.moved = true;
          onBeginDragHistory();
        }

        let deltaMs = dx / active.pxPerMs;

        // Magnetic Snap-to-Playhead (within 10px of yellow playhead line!)
        const projectedAnchorMs = active.anchorMs + deltaMs;
        const distPx = Math.abs((projectedAnchorMs - currentMs) * active.pxPerMs);
        let didSnap = false;
        if (distPx <= 10) {
          deltaMs = currentMs - active.anchorMs;
          didSnap = true;
        }
        setSnappedToPlayhead(didSnap);

        const targetSet = new Set(active.targetIndices);
        const updated = active.baseEvents.map((ev, idx) =>
          targetSet.has(idx)
            ? { ...ev, timestampMs: Math.max(0, Math.round(ev.timestampMs + deltaMs)) }
            : ev
        );
        const sign = deltaMs >= 0 ? "+" : "";
        onShiftAllLive(
          updated,
          didSnap
            ? `ดูดติดเส้นเวลา ${formatTenths(currentMs)} (${active.label})`
            : `ลาก ${active.label} ${sign}${(deltaMs / 1000).toFixed(1)}s → ${formatTenths(
                Math.max(0, active.anchorMs + deltaMs)
              )}`
        );
      } else if (active.kind === "resize-lyric") {
        const b = active.block;
        const deltaRaw = dx / active.pxPerMs;
        let targetEndMs = Math.max(b.startMs + 400, b.endMs + deltaRaw);

        // Magnetic Snap-to-Playhead within 10px
        const distPx = Math.abs((targetEndMs - currentMs) * active.pxPerMs);
        let didSnap = false;
        if (distPx <= 10 && currentMs > b.startMs + 400) {
          targetEndMs = currentMs;
          didSnap = true;
        }
        setSnappedToPlayhead(didSnap);

        const oldSpan = Math.max(400, b.endMs - b.startMs);
        const newSpan = Math.max(400, targetEndMs - b.startMs);
        const ratio = newSpan / oldSpan;
        const endDelta = newSpan - oldSpan;
        const lastIdx = b.eventIndices[b.eventIndices.length - 1] ?? b.firstEventIndex;
        const blockSet = new Set(b.eventIndices);

        const updated = active.baseEvents.map((ev, idx) => {
          if (blockSet.has(idx) && idx !== b.firstEventIndex) {
            return {
              ...ev,
              timestampMs: Math.max(0, Math.round(b.startMs + (ev.timestampMs - b.startMs) * ratio)),
            };
          }
          if (idx > lastIdx) {
            return {
              ...ev,
              timestampMs: Math.max(0, Math.round(ev.timestampMs + endDelta)),
            };
          }
          return ev;
        });

        onShiftAllLive(
          updated,
          didSnap
            ? `ปรับความยาวท่อน “${b.text.slice(0, 16)}” จบตรง ${formatTenths(targetEndMs)}`
            : `ยืด/หดท่อน “${b.text.slice(0, 16)}” → ${(newSpan / 1000).toFixed(1)}s (${Math.round(
                ratio * 100
              )}%)`
        );
      } else if (active.kind === "stretch") {
        const deltaMs = dx / active.pxPerMs;
        const oldSpan = Math.max(1000, active.maxMs - active.minMs);
        const newSpan = Math.max(5000, oldSpan + deltaMs);
        const ratio = newSpan / oldSpan;
        const updated = active.baseEvents.map((ev) => ({
          ...ev,
          timestampMs: Math.max(
            0,
            Math.round(active.minMs + (ev.timestampMs - active.minMs) * ratio)
          ),
        }));
        onShiftAllLive(
          updated,
          `ยืด/หดความยาวเป็น ${formatTenths(active.minMs + newSpan)} (${Math.round(
            ratio * 100
          )}%)`
        );
      }
    };

    const onUp = () => {
      const active = dragRef.current;
      if (active.kind === "move-events" && !active.moved) {
        // Treat as normal click: select & seek
        onSelectEvent(active.clickEventIndex);
        onSeekMs(active.clickSeekMs);
      }
      dragRef.current = { kind: "none" };
      setIsDragging(false);
      setSnappedToPlayhead(false);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [isDragging, currentMs, onBeginDragHistory, onShiftAllLive, onSelectEvent, onSeekMs]);

  const computeTargetIndices = (baseIndices: number[], firstIndex: number): number[] => {
    if (dragAffectMode === "all") {
      return chordEvents.map((_, i) => i);
    }
    if (dragAffectMode === "ripple") {
      return chordEvents.map((_, i) => i).filter((i) => i >= firstIndex);
    }
    return baseIndices;
  };

  const startMoveEventsDrag = (
    e: React.PointerEvent,
    baseIndices: number[],
    firstIndex: number,
    anchorMs: number,
    label: string
  ) => {
    e.stopPropagation();
    const el = trackAreaRef.current;
    if (!el || chordEvents.length === 0) return;
    const widthPx = el.getBoundingClientRect().width;
    if (widthPx <= 0) return;

    dragRef.current = {
      kind: "move-events",
      targetIndices: computeTargetIndices(baseIndices, firstIndex),
      anchorMs,
      label,
      startX: e.clientX,
      moved: false,
      clickEventIndex: firstIndex,
      clickSeekMs: anchorMs,
      baseEvents: chordEvents.map((ev) => ({ ...ev })),
      pxPerMs: widthPx / totalAxisMs,
    };
    setIsDragging(true);
  };

  const activeCursorBlock = useMemo(() => {
    return (
      lyricBlocks.find((b) => b.eventIndices.includes(cursorIndex)) ??
      lyricBlocks.find((b) => b.eventIndices.includes(playingEventIndex)) ??
      lyricBlocks[0] ??
      null
    );
  }, [lyricBlocks, cursorIndex, playingEventIndex]);

  const resizeLyricBlock = (block: LyricBlock, targetEndMs: number, label: string) => {
    const clampedEnd = Math.max(block.startMs + 400, targetEndMs);
    const oldSpan = Math.max(400, block.endMs - block.startMs);
    const newSpan = Math.max(400, clampedEnd - block.startMs);
    const ratio = newSpan / oldSpan;
    const endDelta = newSpan - oldSpan;
    const lastIdx = block.eventIndices[block.eventIndices.length - 1] ?? block.firstEventIndex;
    const blockSet = new Set(block.eventIndices);

    onBeginDragHistory();
    const updated = chordEvents.map((ev, idx) => {
      if (blockSet.has(idx) && idx !== block.firstEventIndex) {
        return {
          ...ev,
          timestampMs: Math.max(
            0,
            Math.round(block.startMs + (ev.timestampMs - block.startMs) * ratio)
          ),
        };
      }
      if (idx > lastIdx) {
        return {
          ...ev,
          timestampMs: Math.max(0, Math.round(ev.timestampMs + endDelta)),
        };
      }
      return ev;
    });
    onShiftAllLive(updated, label);
  };

  const startResizeLyricDrag = (e: React.PointerEvent, block: LyricBlock) => {
    e.stopPropagation();
    const el = trackAreaRef.current;
    if (!el || chordEvents.length === 0) return;
    const widthPx = el.getBoundingClientRect().width;
    if (widthPx <= 0) return;

    onBeginDragHistory();
    dragRef.current = {
      kind: "resize-lyric",
      startX: e.clientX,
      baseEvents: chordEvents.map((ev) => ({ ...ev })),
      block,
      pxPerMs: widthPx / totalAxisMs,
    };
    setIsDragging(true);
  };

  const startStretchDrag = (e: React.PointerEvent) => {
    e.stopPropagation();
    const el = trackAreaRef.current;
    if (!el || chordEvents.length === 0) return;
    const widthPx = el.getBoundingClientRect().width;
    if (widthPx <= 0) return;

    onBeginDragHistory();
    dragRef.current = {
      kind: "stretch",
      startX: e.clientX,
      baseEvents: chordEvents.map((ev) => ({ ...ev })),
      minMs: minChordMs,
      maxMs: maxChordMs,
      pxPerMs: widthPx / totalAxisMs,
    };
    setIsDragging(true);
  };

  const handleFitLengthToMp3 = () => {
    if (!durationMs || chordEvents.length < 2) return;
    const oldSpan = Math.max(1000, maxChordMs - minChordMs);
    const targetEnd = Math.max(minChordMs + 5000, durationMs - 2000);
    const ratio = (targetEnd - minChordMs) / oldSpan;
    onBeginDragHistory();
    const updated = chordEvents.map((ev) => ({
      ...ev,
      timestampMs: Math.max(
        0,
        Math.round(minChordMs + (ev.timestampMs - minChordMs) * ratio)
      ),
    }));
    onShiftAllLive(
      updated,
      `ปรับความยาวคอร์ด+เนื้อเพลงให้พอดี MP3 (${formatTenths(targetEnd)}) แล้ว`
    );
  };

  const handleRulerOrWaveClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = trackAreaRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeekMs(Math.round(ratio * totalAxisMs));
  };

  const rulerTicks = useMemo(() => {
    const stepMs =
      zoom >= 14 ? 1000 : zoom >= 7 ? 2000 : zoom >= 4 ? 5000 : zoom >= 2.5 ? 10000 : zoom >= 1.5 ? 15000 : 30000;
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
      ? Math.max(
          2,
          ((Math.max(maxChordMs, minChordMs + 2000) - minChordMs) / totalAxisMs) * 100
        )
      : 100;

  const lengthDiffSec =
    durationMs > 0 && maxChordMs > 0 ? (maxChordMs - durationMs) / 1000 : null;

  return (
    <div className="rounded-xl border border-white/[0.09] bg-[#0b0d12] overflow-hidden select-none">
      {/* Summary Header + 1-click Fit-to-MP3 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] bg-[#101319] px-3 py-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
          <span className="text-amber-400">
            1. MP3: {formatTenths(durationMs)}
          </span>
          <span className="text-sky-300">
            2–3. คอร์ด/เนื้อ: {formatTenths(minChordMs)} → {formatTenths(maxChordMs)}
          </span>
          {lengthDiffSec !== null && Math.abs(lengthDiffSec) >= 2 && (
            <>
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                  lengthDiffSec > 0
                    ? "bg-rose-500/15 text-rose-300 border border-rose-500/30"
                    : "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                }`}
              >
                {lengthDiffSec > 0
                  ? `ยาวกว่า MP3 +${lengthDiffSec.toFixed(1)}s`
                  : `สั้นกว่า MP3 ${lengthDiffSec.toFixed(1)}s`}
              </span>
              <button
                type="button"
                onClick={handleFitLengthToMp3}
                className="cursor-pointer inline-flex items-center gap-1 rounded bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 font-sans text-[10px] font-semibold text-amber-300 hover:bg-amber-500/30 transition-colors"
                title="ยืด/หดความยาวคอร์ดและเนื้อเพลงทั้งหมดให้จบพอดีกับความยาวไฟล์ MP3"
              >
                <Wand2 className="h-3 w-3" />
                ปรับความยาวให้พอดี MP3
              </button>
            </>
          )}
        </div>
        <span className="font-mono text-[11px] text-amber-300 tabular-nums">
          เส้นเหลือง: {formatTenths(currentMs)}
        </span>
      </div>

      {/* Section Anchor Pin Sync Bar + Per-Section Scaler */}
      {sections.length > 0 && activeSection && (
        <div className="border-b border-white/[0.06] bg-[#0e1117] px-3 py-2 space-y-2 text-[11px]">
          {/* Row 1: Pin current section to yellow playhead on Wave */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 font-medium text-emerald-300">
                <Pin className="h-3.5 w-3.5" />
                ปักหมุดหัวท่อนบน Wave:
              </span>
              <button
                type="button"
                onClick={() => handlePinSectionAtCurrentMs(activeSection)}
                className="cursor-pointer inline-flex items-center gap-1.5 rounded-md border border-emerald-400/60 bg-emerald-500/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/30 transition-colors"
                title="เลื่อนเส้นเหลืองบน Wave ไปยังจุดเริ่มของท่อนนี้ แล้วกดปุ่มนี้เพื่อปักหมุดและเฉลี่ยคอร์ด+เนื้อเพลงระหว่างหมุดอัตโนมัติ"
              >
                <Pin className="h-3 w-3" />
                ปักหมุด [{activeSection.label}] ตรง {formatTenths(currentMs)}
              </button>
              {onAiDetectSectionPins && (
                <button
                  type="button"
                  disabled={aiPinning}
                  onClick={() => void handleRunAiPinSections()}
                  className="cursor-pointer inline-flex items-center gap-1.5 rounded-md border border-violet-400/60 bg-violet-500/20 px-2.5 py-1 text-[11px] font-semibold text-violet-200 hover:bg-violet-500/30 disabled:opacity-50 transition-colors"
                  title="ให้ Gemini AI ฟังไฟล์ MP3 แล้วตรวจจับเวลาเริ่มทุกท่อน (Intro, Verse, Chorus, Solo) ปักหมุดและซิงก์ให้อัตโนมัติ"
                >
                  {aiPinning ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Sparkles className="h-3 w-3" />
                  )}
                  {aiPinning ? "AI กำลังฟังเพลง..." : "AI ปักหมุดทุกท่อน"}
                </button>
              )}
              {Object.keys(pinnedSections).length > 0 && (
                <button
                  type="button"
                  onClick={() => setPinnedSections({})}
                  className="cursor-pointer inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#161a23] px-2 py-1 text-[10px] text-zinc-400 hover:text-white transition-colors"
                  title="ล้างหมุดทั้งหมด (เวลาคอร์ดที่ซิงก์ไว้ยังคงเดิม)"
                >
                  <PinOff className="h-3 w-3" />
                  ล้างหมุด ({Object.keys(pinnedSections).length})
                </button>
              )}
            </div>

            {activeSection.eventIndices.length >= 2 && (
              <div className="flex flex-wrap items-center gap-1">
                {[
                  { label: "หด -5%", ratio: 0.95 },
                  { label: "ยืด +5%", ratio: 1.05 },
                ].map((b) => (
                  <button
                    key={b.label}
                    type="button"
                    onClick={() => handleScaleSection(b.ratio)}
                    className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[10px] font-medium transition-colors ${
                      b.ratio < 1
                        ? "border-sky-500/30 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20"
                        : "border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                    }`}
                  >
                    {b.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={handleFitActiveSectionEndToNow}
                  className="cursor-pointer inline-flex items-center gap-1 rounded border border-white/15 bg-[#161a23] px-2 py-0.5 text-[10px] font-medium text-zinc-300 hover:border-amber-400/50 hover:text-amber-300 transition-colors"
                  title="ยืด/หดคอร์ดในท่อนนี้ให้จบตรงเวลาปัจจุบัน"
                >
                  <Wand2 className="h-3 w-3" />
                  จบตรง {formatTenths(currentMs)}
                </button>
              </div>
            )}
          </div>

          {/* Row 2: Clickable Section Anchor Pills */}
          <div className="flex flex-wrap items-center gap-1">
            {sections.map((s) => {
              const isSelected = s.id === activeSection.id;
              const isPinned = pinnedSections[s.id] !== undefined;
              const secMs = chordEvents[s.startIndex]?.timestampMs ?? 0;
              return (
                <div key={s.id} className="inline-flex items-center">
                  <button
                    type="button"
                    onClick={() => {
                      onSelectEvent(s.startIndex);
                      onSeekMs(secMs);
                    }}
                    className={`cursor-pointer inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[10px] transition-colors ${
                      isPinned
                        ? isSelected
                          ? "border-emerald-400 bg-emerald-500/30 text-white font-semibold"
                          : "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                        : isSelected
                        ? "border-amber-400 bg-amber-500/20 text-amber-200 font-semibold"
                        : "border-white/10 bg-[#14171f] text-zinc-400 hover:border-white/25 hover:text-stone-200"
                    }`}
                    title={`คลิกเพื่อเลือกท่อน [${s.label}] (${s.eventIndices.length} คอร์ด · ${formatTenths(secMs)})`}
                  >
                    {isPinned && <Pin className="h-2.5 w-2.5 text-emerald-300" />}
                    <span className="font-sans">{s.label}</span>
                    <span className="opacity-75 tabular-nums">{formatTenths(secMs)}</span>
                  </button>
                  {isPinned && (
                    <button
                      type="button"
                      onClick={() => handleUnpinSection(s.id)}
                      className="cursor-pointer -ml-1 rounded-r border border-l-0 border-emerald-500/40 bg-emerald-500/10 px-1 py-0.5 text-[9px] text-emerald-300 hover:bg-rose-500/30 hover:text-rose-200"
                      title={`ถอนหมุด [${s.label}]`}
                    >
                      ×
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Scrollable 3-Track Container */}
      <div ref={scrollRef} className="overflow-x-auto">
        <div
          ref={trackAreaRef}
          style={{ width: widthPct, minWidth: "100%" }}
          className="relative"
        >
          {/* Shared Vertical Playhead cutting through all 3 tracks (glows green when snapped!) */}
          <div
            className={`pointer-events-none absolute top-0 bottom-0 z-30 w-[2px] transition-colors ${
              snappedToPlayhead
                ? "bg-emerald-400 shadow-[0_0_14px_rgba(16,185,129,1)]"
                : "bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.9)]"
            }`}
            style={{ left: `${Math.min(100, Math.max(0, playheadPct))}%` }}
          >
            <div
              className={`absolute top-0 -left-[5px] h-2.5 w-3 rounded-b-sm ${
                snappedToPlayhead ? "bg-emerald-400" : "bg-amber-400"
              }`}
            />
          </div>

          {/* Pinned Section Anchor Flags across all 3 tracks */}
          {sections
            .filter((s) => pinnedSections[s.id] !== undefined)
            .map((s) => {
              const pinMs = pinnedSections[s.id];
              const leftPct = totalAxisMs > 0 ? (pinMs / totalAxisMs) * 100 : 0;
              return (
                <div
                  key={`pin-line-${s.id}`}
                  style={{ left: `${Math.min(100, Math.max(0, leftPct))}%` }}
                  className="pointer-events-none absolute top-0 bottom-0 z-20 border-l border-dashed border-emerald-400/80"
                >
                  <span className="absolute top-0.5 left-1 whitespace-nowrap rounded bg-emerald-500/90 px-1 py-px font-sans text-[9px] font-bold text-zinc-950 shadow">
                    {s.label}
                  </span>
                </div>
              );
            })}

          {/* 0. Shared Time Ruler */}
          <div
            onClick={handleRulerOrWaveClick}
            className="relative h-7 cursor-pointer border-b border-white/[0.08] bg-[#12151d] font-mono text-[11px] text-zinc-400"
          >
            {rulerTicks.map((t) => (
              <div
                key={t}
                style={{ left: `${(t / totalAxisMs) * 100}%` }}
                className="absolute top-0 bottom-0 border-l border-white/15 pl-1 pt-1 tabular-nums"
              >
                {formatShort(t)}
              </div>
            ))}
          </div>

          {/* Vertical Timeframe Gridlines spanning Tracks 1, 2, 3 */}
          {rulerTicks.map((t) => (
            <div
              key={`grid-${t}`}
              style={{ left: `${(t / totalAxisMs) * 100}%` }}
              className="pointer-events-none absolute top-7 bottom-0 z-10 border-l border-white/[0.06]"
            />
          ))}

          {/* TRACK 1: MP3 Waveform (Master Axis — Expanded Large for Precision) */}
          <div
            onPointerDown={onDeleteWaveRange ? handleWavePointerDown : undefined}
            onClick={onDeleteWaveRange ? undefined : handleRulerOrWaveClick}
            className="relative h-[108px] cursor-crosshair border-b border-white/[0.08] bg-[#0d1016]"
          >
            <div className="sticky left-2 top-1.5 z-20 inline-flex items-center gap-2 rounded-lg border border-amber-500/30 bg-black/85 px-2 py-0.5 text-[11px]">
              {onToggleMp3Audio && (
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleMp3Audio();
                  }}
                  className={`cursor-pointer inline-flex w-[74px] justify-center items-center gap-1 rounded border px-1.5 py-0.5 font-sans text-[10px] font-semibold transition-colors ${
                    mp3AudioEnabled
                      ? "border-amber-400/60 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
                      : "border-white/15 bg-[#161920] text-zinc-400 hover:text-white"
                  }`}
                  title={mp3AudioEnabled ? "ปิดเสียง Wave MP3" : "เปิดเสียง Wave MP3"}
                >
                  {mp3AudioEnabled ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
                  {mp3AudioEnabled ? "เปิดเสียง" : "ปิดเสียง"}
                </button>
              )}
              <span className="pointer-events-none font-mono font-semibold text-amber-300">
                1 · Wave MP3 (Base · คลิกตั้งเวลา · ลากคลุม Delete เพื่อตัด)
              </span>
            </div>
            <canvas ref={waveCanvasRef} className="h-full w-full block" />
            {waveSelection && waveSelection.endMs - waveSelection.startMs >= 150 && (
              <div
                style={{
                  left: `${(waveSelection.startMs / totalAxisMs) * 100}%`,
                  width: `${((waveSelection.endMs - waveSelection.startMs) / totalAxisMs) * 100}%`,
                }}
                className="absolute inset-y-0 z-20 border-x-2 border-rose-400 bg-rose-500/30 flex items-center justify-center"
                onPointerDown={(e) => e.stopPropagation()}
              >
                <div className="flex items-center gap-1.5 rounded-md bg-zinc-950/90 border border-rose-400/60 px-2 py-0.5 font-mono text-[10px] text-rose-200 shadow-lg whitespace-nowrap">
                  <span>
                    {formatTenths(waveSelection.startMs)}–{formatTenths(waveSelection.endMs)}
                  </span>
                  {onDeleteWaveRange && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        const { startMs, endMs } = waveSelection;
                        setWaveSelection(null);
                        onDeleteWaveRange(startMs, endMs);
                      }}
                      className="cursor-pointer rounded bg-rose-500 px-1.5 py-0.5 font-sans font-semibold text-white hover:bg-rose-400"
                    >
                      Delete ตัดออก
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* TRACK 1b: Pre-rendered MIDI / MusicXML Mini-Track (with inline shift controls synced to /play) */}
          {midiNotes.length > 0 && (
            <div
              onClick={handleRulerOrWaveClick}
              className="relative h-[112px] cursor-pointer border-b border-violet-500/35 bg-[#0d0e1a]"
            >
              <div
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                className="sticky left-2 top-1 z-20 inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-violet-500/35 bg-[#121024]/95 px-2 py-0.5 text-[10px] shadow max-w-[calc(100vw-48px)]"
              >
                {onToggleMidiAudio && (
                  <button
                    type="button"
                    onClick={onToggleMidiAudio}
                    className={`cursor-pointer inline-flex w-[74px] justify-center items-center gap-1 rounded border px-1.5 py-0.5 font-sans text-[10px] font-semibold transition-colors ${
                      midiAudioEnabled
                        ? "border-violet-400/70 bg-violet-500/30 text-violet-100 hover:bg-violet-500/40"
                        : "border-white/15 bg-[#161920] text-zinc-400 hover:text-white"
                    }`}
                    title={midiAudioEnabled ? "ปิดเสียง MIDI" : "เปิดเสียง MIDI (เปิดพร้อม MP3 เพื่อเทียบจังหวะได้)"}
                  >
                    {midiAudioEnabled ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
                    {midiAudioEnabled ? "เปิดเสียง" : "ปิดเสียง"}
                  </button>
                )}
                <span className="font-mono font-bold text-violet-300">
                  MIDI / TAB ({midiNotes.length})
                </span>
                <span className="rounded bg-[#0b0c0e] px-1.5 py-0.5 font-mono font-semibold text-amber-300 tabular-nums">
                  {midiOffsetMs >= 0 ? "+" : ""}
                  {(midiOffsetMs / 1000).toFixed(2)}s
                </span>
                {onMidiOffsetChange && (
                  <div className="flex items-center gap-0.5 font-mono">
                    {[
                      { label: "-1s", ms: -1000 },
                      { label: "-0.1s", ms: -100 },
                      { label: "-25ms", ms: -25 },
                      { label: "+25ms", ms: 25 },
                      { label: "+0.1s", ms: 100 },
                      { label: "+1s", ms: 1000 },
                    ].map((btn) => (
                      <button
                        key={`midi-${btn.label}`}
                        type="button"
                        onClick={() => onMidiOffsetChange(midiOffsetMs + btn.ms)}
                        className={`cursor-pointer rounded border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums transition-colors active:scale-95 ${
                          btn.ms < 0
                            ? "border-sky-500/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25"
                            : "border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                        }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => onMidiOffsetChange(currentMs)}
                      className="cursor-pointer ml-1 rounded border border-violet-400/60 bg-violet-500/25 px-2 py-0.5 font-sans text-[10px] font-semibold text-violet-100 hover:bg-violet-500/35"
                      title="เลื่อนจุดเริ่ม MIDI/TAB ทั้งหมดมาตรงเส้นเหลืองปัจจุบัน (จำค่าใช้ในหน้าห้องซ้อมอัตโนมัติ)"
                    >
                      เริ่มตรงเส้นเหลือง ({formatTenths(currentMs)})
                    </button>
                    {midiOffsetMs !== 0 && (
                      <button
                        type="button"
                        onClick={() => onMidiOffsetChange(0)}
                        className="cursor-pointer rounded border border-white/15 px-1.5 py-0.5 text-[10px] text-zinc-300 hover:text-white"
                      >
                        0
                      </button>
                    )}
                  </div>
                )}
              </div>
              <canvas ref={midiCanvasRef} className="absolute inset-0 h-full w-full block" />
            </div>
          )}

          {/* TRACK 2: Chords Track (Green Accent Frame + Embedded Sticky Shift Controls) */}
          <div className="relative h-[120px] border-b-2 border-emerald-500/40 bg-[#09120e]">
            {/* Sticky Left Embedded Control Strip for Track 2 (Chords) */}
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="sticky left-2 top-1.5 z-20 inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-[#0a1612]/95 px-2 py-1 text-[11px] shadow-md max-w-[calc(100vw-48px)]"
            >
              {onToggleChordAudio && (
                <button
                  type="button"
                  onClick={onToggleChordAudio}
                  className={`cursor-pointer inline-flex w-[74px] justify-center items-center gap-1 rounded border px-1.5 py-0.5 font-sans text-[10px] font-semibold transition-colors ${
                    chordAudioEnabled
                      ? "border-emerald-400/60 bg-emerald-500/25 text-emerald-200 hover:bg-emerald-500/35"
                      : "border-white/15 bg-[#161920] text-zinc-400 hover:text-white"
                  }`}
                  title={chordAudioEnabled ? "ปิดเสียงกีตาร์ไกด์ (คอร์ด)" : "เปิดเสียงกีตาร์ไกด์ (คอร์ด)"}
                >
                  {chordAudioEnabled ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
                  {chordAudioEnabled ? "เปิดเสียง" : "ปิดเสียง"}
                </button>
              )}
              <span className="font-mono font-bold text-emerald-300">
                2 · คอร์ด ({chordEvents.length})
              </span>
              <div className="flex items-center rounded border border-white/10 bg-[#0b0d12] p-0.5 text-[10px]">
                {(
                  [
                    { id: "ripple", label: "ดันหลัง" },
                    { id: "single", label: "เฉพาะชิ้น" },
                    { id: "all", label: "ทั้งเพลง" },
                  ] as Array<{ id: DragAffectMode; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onDragAffectModeChange(opt.id)}
                    className={`cursor-pointer rounded px-1.5 py-0.5 font-medium transition-colors ${
                      dragAffectMode === opt.id
                        ? "bg-emerald-500 text-zinc-950 font-semibold"
                        : "text-zinc-400 hover:text-stone-200"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {onShiftTime && (
                <div className="flex items-center gap-0.5 font-mono">
                  {[
                    { label: "-2s", ms: -2000 },
                    { label: "-0.5s", ms: -500 },
                    { label: "-0.1s", ms: -100 },
                    { label: "+0.1s", ms: 100 },
                    { label: "+0.5s", ms: 500 },
                    { label: "+2s", ms: 2000 },
                  ].map((btn) => (
                    <button
                      key={`t2-${btn.label}`}
                      type="button"
                      onClick={() => onShiftTime(btn.ms, dragAffectMode)}
                      className={`cursor-pointer rounded border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums transition-colors active:scale-95 ${
                        btn.ms < 0
                          ? "border-sky-500/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25"
                          : "border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                      }`}
                    >
                      {btn.label}
                    </button>
                  ))}
                  {onSnapCursorToNow && chordEvents[cursorIndex] && (
                    <button
                      type="button"
                      onClick={() => onSnapCursorToNow(dragAffectMode)}
                      className="cursor-pointer ml-1 rounded border border-emerald-400/60 bg-emerald-500/25 px-2 py-0.5 font-sans text-[10px] font-semibold text-emerald-100 hover:bg-emerald-500/35"
                    >
                      ดึง #{cursorIndex + 1} ({chordEvents[cursorIndex].chord}) → เส้นเหลือง
                    </button>
                  )}
                </div>
              )}
            </div>

            {chordEvents.length > 0 && (
              <>
                {/* Background span bar with right-edge stretch handle */}
                <div
                  style={{
                    left: `${chordStartPct}%`,
                    width: `${chordSpanPct}%`,
                  }}
                  className="pointer-events-none absolute top-11 bottom-2 rounded-md border border-emerald-400/25 bg-emerald-500/[0.06]"
                />
                <div
                  onPointerDown={startStretchDrag}
                  style={{
                    left: `calc(${chordStartPct + chordSpanPct}% - 14px)`,
                  }}
                  className="absolute top-11 bottom-2 z-20 flex w-3.5 cursor-ew-resize items-center justify-center rounded-r bg-emerald-400/60 hover:bg-emerald-300 text-zinc-950"
                  title="ดึงขอบขวาเพื่อยืด/หดความยาวคอร์ดและเนื้อเพลงให้พอดี MP3"
                >
                  <MoveHorizontal className="h-3.5 w-3.5" />
                </div>

                {/* Individually draggable chord items directly on master time axis */}
                {chordEvents.map((ev, idx) => {
                  const leftPct = (ev.timestampMs / totalAxisMs) * 100;
                  const isNow = idx === playingEventIndex;
                  const isCur = idx === cursorIndex;
                  return (
                    <button
                      key={ev.id}
                      type="button"
                      onPointerDown={(e) =>
                        startMoveEventsDrag(
                          e,
                          [idx],
                          idx,
                          ev.timestampMs,
                          `คอร์ด #${idx + 1} (${ev.chord})`
                        )
                      }
                      style={{ left: `${leftPct}%` }}
                      className={`cursor-grab active:cursor-grabbing absolute top-11 bottom-2 flex flex-col items-center justify-center rounded-lg border px-2.5 font-mono text-sm leading-tight whitespace-nowrap transition-colors ${
                        isNow
                          ? "z-20 border-emerald-300 bg-emerald-500/40 text-white font-extrabold shadow-[0_0_12px_rgba(16,185,129,0.55)]"
                          : isCur
                          ? "z-10 border-amber-400 bg-amber-500/35 text-amber-100 font-bold"
                          : "border-emerald-400/45 bg-[#10201a]/95 text-emerald-100 hover:border-emerald-300 hover:bg-emerald-500/25"
                      }`}
                      title={`ลากซ้าย-ขวาเพื่อขยับคอร์ด #${idx + 1} (${ev.chord} @ ${formatTenths(
                        ev.timestampMs
                      )})`}
                    >
                      <span>{ev.chord}</span>
                      {zoom >= 2 && (
                        <span className="text-[10px] opacity-80 tabular-nums">
                          {formatTenths(ev.timestampMs)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </>
            )}
          </div>

          {/* TRACK 3: Lyrics Track (Blue Accent Frame + Embedded Sticky Shift Controls + Independent Lyric Mode) */}
          <div className="relative h-[116px] border-b border-sky-500/40 bg-[#080f18]">
            {/* Sticky Left Embedded Control Strip for Track 3 (Lyrics) */}
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="sticky left-2 top-1.5 z-20 inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-sky-500/35 bg-[#0a1320]/95 px-2 py-1 text-[11px] shadow-md max-w-[calc(100vw-48px)]"
            >
              <span className="font-mono font-bold text-sky-300">
                3 · เนื้อเพลง ({lyricBlocks.length} ท่อน)
              </span>
              {onLyricOffsetChange && (
                <div className="flex items-center rounded border border-white/10 bg-[#0b0d12] p-0.5 text-[10px]">
                  <button
                    type="button"
                    onClick={() => setLyricAdjustMode("linked")}
                    className={`cursor-pointer rounded px-1.5 py-0.5 font-medium transition-colors ${
                      lyricAdjustMode === "linked"
                        ? "bg-sky-500 text-zinc-950 font-semibold"
                        : "text-zinc-400 hover:text-stone-200"
                    }`}
                    title="ขยับเนื้อเพลงพร้อมคอร์ดไปด้วยกัน"
                  >
                    ขยับคู่คอร์ด
                  </button>
                  <button
                    type="button"
                    onClick={() => setLyricAdjustMode("independent")}
                    className={`cursor-pointer rounded px-1.5 py-0.5 font-medium transition-colors ${
                      lyricAdjustMode === "independent"
                        ? "bg-amber-500 text-zinc-950 font-semibold"
                        : "text-zinc-400 hover:text-stone-200"
                    }`}
                    title="ปรับเลื่อนเฉพาะ Track เนื้อเพลงแยกจากคอร์ด"
                  >
                    แยกเฉพาะเนื้อ
                  </button>
                </div>
              )}
              {lyricOffsetMs !== 0 && (
                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300 tabular-nums">
                  Offset {lyricOffsetMs >= 0 ? "+" : ""}
                  {(lyricOffsetMs / 1000).toFixed(1)}s
                </span>
              )}
              <div className="flex items-center gap-0.5 font-mono">
                {[
                  { label: "-2s", ms: -2000 },
                  { label: "-0.5s", ms: -500 },
                  { label: "-0.1s", ms: -100 },
                  { label: "+0.1s", ms: 100 },
                  { label: "+0.5s", ms: 500 },
                  { label: "+2s", ms: 2000 },
                ].map((btn) => (
                  <button
                    key={`t3-${btn.label}`}
                    type="button"
                    onClick={() => {
                      if (lyricAdjustMode === "independent" && onLyricOffsetChange) {
                        onLyricOffsetChange(lyricOffsetMs + btn.ms);
                      } else {
                        onShiftTime?.(btn.ms, dragAffectMode);
                      }
                    }}
                    className={`cursor-pointer rounded border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums transition-colors active:scale-95 ${
                      btn.ms < 0
                        ? "border-sky-500/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25"
                        : "border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                    }`}
                  >
                    {btn.label}
                  </button>
                ))}
                {lyricAdjustMode === "independent" && lyricOffsetMs !== 0 && onLyricOffsetChange && (
                  <button
                    type="button"
                    onClick={() => onLyricOffsetChange(0)}
                    className="cursor-pointer ml-0.5 rounded border border-white/15 px-1.5 py-0.5 text-[10px] text-zinc-300 hover:text-white"
                  >
                    รีเซ็ต 0
                  </button>
                )}
              </div>

              {/* Shrink / Stretch Selected Lyric Block + Fit End to Playhead */}
              {activeCursorBlock && (
                <div className="flex items-center gap-0.5 border-l border-white/10 pl-1.5 font-mono">
                  <button
                    type="button"
                    onClick={() => {
                      const span = Math.max(400, activeCursorBlock.endMs - activeCursorBlock.startMs);
                      resizeLyricBlock(
                        activeCursorBlock,
                        activeCursorBlock.startMs + span * 0.9,
                        `หดท่อน “${activeCursorBlock.text.slice(0, 16)}” -10%`
                      );
                    }}
                    className="cursor-pointer rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200 hover:bg-sky-500/25"
                    title="หดความยาวท่อนเนื้อเพลงที่เลือก -10% (ดันท่อนหลังเข้าตาม)"
                  >
                    หด -10%
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const span = Math.max(400, activeCursorBlock.endMs - activeCursorBlock.startMs);
                      resizeLyricBlock(
                        activeCursorBlock,
                        activeCursorBlock.startMs + span * 1.1,
                        `ยืดท่อน “${activeCursorBlock.text.slice(0, 16)}” +10%`
                      );
                    }}
                    className="cursor-pointer rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25"
                    title="ยืดความยาวท่อนเนื้อเพลงที่เลือก +10% (ดันท่อนหลังออกตาม)"
                  >
                    ยืด +10%
                  </button>
                  <button
                    type="button"
                    disabled={currentMs <= activeCursorBlock.startMs + 400}
                    onClick={() =>
                      resizeLyricBlock(
                        activeCursorBlock,
                        currentMs,
                        `ปรับท่อน “${activeCursorBlock.text.slice(0, 16)}” จบตรง ${formatTenths(currentMs)}`
                      )
                    }
                    className="cursor-pointer rounded border border-emerald-500/45 bg-emerald-500/15 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
                    title="ยืด/หดให้ท่อนที่เลือกจบตรงเส้นเหลืองปัจจุบัน แล้วเลื่อนท่อนถัดไปมาต่อทันที"
                  >
                    จบตรงเส้นเหลือง
                  </button>
                </div>
              )}

              {/* Quick Duplicate Section & Inline Lyric/Chord Edit (no need to go back to Step 1!) */}
              {(onOpenDuplicateSection || onOpenQuickEditLyric) && (
                <div className="flex items-center gap-1 border-l border-white/10 pl-1.5">
                  {onOpenDuplicateSection && (
                    <button
                      type="button"
                      onClick={onOpenDuplicateSection}
                      className="cursor-pointer rounded border border-violet-400/50 bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold text-violet-200 hover:bg-violet-500/25"
                      title="แทรกซ้ำท่อน (เช่น Chorus / Pre-Chorus แทนเครื่องหมาย * **) ตรงตำแหน่งเส้นเหลืองโดยไม่ทับเวลาท่อนอื่น"
                    >
                      + แทรกซ้ำท่อน
                    </button>
                  )}
                  {onOpenQuickEditLyric && (
                    <button
                      type="button"
                      onClick={onOpenQuickEditLyric}
                      className="cursor-pointer rounded border border-white/20 bg-white/10 px-2 py-0.5 text-[10px] font-semibold text-stone-100 hover:bg-white/20"
                      title="แก้ข้อความ/คอร์ด หรือลบบรรทัดที่เลือกในหน้านี้เลย โดยคงเวลาท่อนอื่นไว้ครบ"
                    >
                      แก้เนื้อ/คอร์ด
                    </button>
                  )}
                </div>
              )}
            </div>

            {lyricBlocks.map((b) => {
              const effectiveStartMs = Math.max(0, b.startMs + lyricOffsetMs);
              const effectiveEndMs = Math.max(effectiveStartMs + 200, b.endMs + lyricOffsetMs);
              const leftPct = (effectiveStartMs / totalAxisMs) * 100;
              const blockW = Math.max(
                0.4,
                ((effectiveEndMs - effectiveStartMs) / totalAxisMs) * 100
              );
              const isActive =
                playingEventIndex >= 0 && b.eventIndices.includes(playingEventIndex);
              const isCursorBlock = b.eventIndices.includes(cursorIndex);
              return (
                <div
                  key={b.lineIndex}
                  onPointerDown={(e) =>
                    startMoveEventsDrag(
                      e,
                      b.eventIndices,
                      b.firstEventIndex,
                      b.startMs,
                      `ท่อน “${b.text.slice(0, 18)}”`
                    )
                  }
                  style={{ left: `${leftPct}%`, width: `${blockW}%` }}
                  className={`group cursor-grab active:cursor-grabbing absolute top-11 bottom-2 overflow-hidden rounded-lg border pl-2.5 pr-3.5 flex items-center text-left text-sm transition-colors ${
                    isActive
                      ? "z-20 border-sky-300 bg-sky-500/35 text-white font-semibold shadow-[0_0_12px_rgba(56,189,248,0.4)]"
                      : isCursorBlock
                      ? "z-10 border-amber-400 bg-amber-500/25 text-amber-100 font-medium"
                      : "border-sky-500/40 bg-sky-500/12 text-sky-100/90 hover:border-sky-300 hover:bg-sky-500/20"
                  }`}
                  title={`ลากซ้าย-ขวาเพื่อขยับท่อนนี้ (${formatTenths(effectiveStartMs)}) · ลากขอบขวาเพื่อยืด/หด — ${b.text}`}
                >
                  <span className="truncate">
                    <span className="mr-1.5 font-mono text-[11px] text-amber-300/90 tabular-nums">
                      {formatTenths(effectiveStartMs)}
                    </span>
                    <span>{b.text}</span>
                  </span>
                  {/* Drag Right Edge Handle to Shrink/Stretch Block */}
                  <div
                    onPointerDown={(e) => startResizeLyricDrag(e, b)}
                    title="ลากขอบขวาเพื่อยืด/หดความยาวท่อนนี้"
                    className="cursor-ew-resize absolute right-0 top-0 bottom-0 w-2.5 bg-sky-300/20 hover:bg-amber-400/70 transition-colors flex items-center justify-center"
                  >
                    <span className="h-5 w-0.5 rounded-full bg-white/60" />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
