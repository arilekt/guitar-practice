"use client";

import React, { memo, useEffect, useState } from "react";
import { motion } from "framer-motion";
import type { ChordDefinition } from "@/lib/chord-db";
import type { TabEvent } from "@/types/studio";
import {
  playGuitarString,
  strumChord,
  type GuitarSynthSettings,
} from "@/lib/audio/strum-synth";

export const TAB_PX_PER_MS = 0.16; // 160 px per second -> smooth readable scroll speed
export const TAB_PLAYHEAD_X = 110; // Fixed playhead offset from left of TAB track

interface HorizontalGuitarStageProps {
  mode: "chord" | "solo";
  prevChord: ChordDefinition | null;
  currentChord: ChordDefinition;
  nextChord: ChordDefinition | null;
  anchorFingers: Set<string>;
  showNextGhost: boolean;
  showStrumArrow?: boolean;
  strumSweepDirection: "down" | "up" | "mute" | null;
  strumSweepKey: number;
  lastPluckedString: number | null;
  synthSettings?: Partial<GuitarSynthSettings>;
  /** Active Solo/TAB event & full track for continuous 60fps scrolling TAB highway */
  activeTabEvent?: TabEvent | null;
  upcomingTabEvents?: TabEvent[];
  allTabEvents?: TabEvent[];
  tabTrackRef?: React.RefObject<HTMLDivElement | null>;
  bpm?: number;
  onSeekTabMs?: (ms: number) => void;
}

const STRING_META = [
  { num: 6, label: "E", thickness: 2.7 },
  { num: 5, label: "A", thickness: 2.3 },
  { num: 4, label: "D", thickness: 1.9 },
  { num: 3, label: "G", thickness: 1.6 },
  { num: 2, label: "B", thickness: 1.3 },
  { num: 1, label: "e", thickness: 1.05 },
];

const FINGER_COLORS: Record<number, { fill: string; label: string }> = {
  1: { fill: "#f97316", label: "1 ชี้" },
  2: { fill: "#0ea5e9", label: "2 กลาง" },
  3: { fill: "#f43f5e", label: "3 นาง" },
  4: { fill: "#8b5cf6", label: "4 ก้อย" },
};

// Tab staff row colors (high e at top -> low E at bottom)
const TAB_STRINGS = [
  { stringIndex: 5, label: "e", color: "#38bdf8" },
  { stringIndex: 4, label: "B", color: "#a78bfa" },
  { stringIndex: 3, label: "G", color: "#f59e0b" },
  { stringIndex: 2, label: "D", color: "#fb7185" },
  { stringIndex: 1, label: "A", color: "#34d399" },
  { stringIndex: 0, label: "E", color: "#fb923c" },
];

const TOP_STRING_Y = 44;
const STRING_GAP = 25;
const stringY = (s: number) => TOP_STRING_Y + s * STRING_GAP; // 44 .. 169
const INLAY_FRETS = new Set([3, 5, 7, 9, 12, 15]);

/** Compact horizontal chord diagram matching the main guitar orientation (nut on right, strings 6->1 top->bottom) */
function MiniHorizontalChordDiagram({
  chord,
  anchorFingers,
  synthSettings,
}: {
  chord: ChordDefinition;
  anchorFingers?: Set<string>;
  synthSettings?: Partial<GuitarSynthSettings>;
}) {
  const numFrets = 5;
  const startFret = Math.max(1, chord.baseFret || 1);
  const leftX = 12;
  const fretW = 36;
  const nutX = leftX + numFrets * fretW; // 192
  const topY = 24;
  const gap = 16;
  const sY = (s: number) => topY + s * gap; // 24..104
  const fCenterX = (absFret: number) => {
    const rel = absFret - startFret + 1;
    return nutX - (rel - 0.5) * fretW;
  };

  return (
    <svg
      viewBox="0 0 228 118"
      className="w-full h-auto select-none block cursor-pointer"
      role="img"
      aria-label={`Horizontal chord diagram for ${chord.name}`}
      onClick={() => void strumChord(chord, "down", undefined, synthSettings)}
    >
      <title>คลิกเพื่อฟังเสียงคอร์ด {chord.name}</title>
      {/* Rosewood mini board */}
      <rect
        x={leftX}
        y={topY - 8}
        width={nutX - leftX}
        height={gap * 5 + 16}
        rx={3}
        fill="#2b1b13"
        stroke="#5a4032"
        strokeWidth={1.2}
      />

      {/* Fret bars + Nut + Fret numbers */}
      {Array.from({ length: numFrets + 1 }).map((_, idx) => {
        const x = nutX - idx * fretW;
        const isNut = idx === 0 && startFret === 1;
        const absFret = startFret + idx - 1;
        return (
          <g key={`mf-${idx}`}>
            {isNut ? (
              <rect x={x - 2} y={topY - 8} width={5} height={gap * 5 + 16} rx={1} fill="#efe9dc" />
            ) : (
              <rect
                x={x - 0.8}
                y={topY - 7}
                width={1.8}
                height={gap * 5 + 14}
                fill="#a1a1aa"
                fillOpacity={0.75}
              />
            )}
            {idx > 0 && (
              <text
                x={fCenterX(absFret)}
                y={12}
                textAnchor="middle"
                fill={INLAY_FRETS.has(absFret) ? "#e4e4e7" : "#71717a"}
                fontSize={9}
                fontWeight={INLAY_FRETS.has(absFret) ? 700 : 500}
                fontFamily="var(--font-mono), monospace"
              >
                {absFret}
              </text>
            )}
          </g>
        );
      })}

      {/* 6 horizontal strings + open/muted indicators */}
      {STRING_META.map((meta, s) => {
        const y = sY(s);
        const fret = chord.frets[s];
        const isMuted = fret < 0;
        const isOpen = fret === 0;
        return (
          <g key={`ms-${s}`}>
            <line
              x1={leftX}
              y1={y}
              x2={nutX}
              y2={y}
              stroke={isMuted ? "rgba(161,161,170,0.22)" : "#d4d4d8"}
              strokeWidth={Math.max(0.85, meta.thickness * 0.6)}
            />
            {isMuted ? (
              <text
                x={nutX + 14}
                y={y + 3.5}
                textAnchor="middle"
                fill="#ef4444"
                fontSize={10}
                fontWeight={700}
                fontFamily="var(--font-mono), monospace"
              >
                ×
              </text>
            ) : isOpen ? (
              <circle
                cx={nutX + 14}
                cy={y}
                r={3.5}
                fill="none"
                stroke="#10b981"
                strokeWidth={1.6}
              />
            ) : (
              <circle cx={nutX + 14} cy={y} r={1.8} fill="#52525b" />
            )}
          </g>
        );
      })}

      {/* Barres */}
      {chord.barres?.map((b, idx) => {
        if (b.fret < startFret || b.fret >= startFret + numFrets) return null;
        const x = fCenterX(b.fret);
        const yTop = Math.min(sY(b.fromString), sY(b.toString));
        const yBot = Math.max(sY(b.fromString), sY(b.toString));
        const fColor = FINGER_COLORS[b.finger] ?? FINGER_COLORS[1];
        return (
          <rect
            key={`mb-${idx}`}
            x={x - 6.5}
            y={yTop - 6.5}
            width={13}
            height={yBot - yTop + 13}
            rx={6.5}
            fill={fColor.fill}
            fillOpacity={0.48}
          />
        );
      })}

      {/* Finger Dots */}
      {chord.frets.map((fret, s) => {
        const finger = chord.fingers[s];
        if (fret < startFret || fret >= startFret + numFrets || finger < 1 || finger > 4) {
          return null;
        }
        const cx = fCenterX(fret);
        const cy = sY(s);
        const fColor = FINGER_COLORS[finger] ?? FINGER_COLORS[1];
        const isAnchor = anchorFingers?.has(`${s}-${fret}-${finger}`) ?? false;
        return (
          <g key={`md-${s}`}>
            {isAnchor && (
              <circle
                cx={cx}
                cy={cy}
                r={8.5}
                fill="none"
                stroke="#10b981"
                strokeWidth={1.5}
                strokeDasharray="2.5 2"
              />
            )}
            <circle cx={cx} cy={cy} r={6.5} fill={fColor.fill} stroke="#fafaf9" strokeWidth={1.2} />
            <text
              x={cx}
              y={cy + 3}
              textAnchor="middle"
              fill="#ffffff"
              fontSize={8}
              fontWeight={700}
              fontFamily="var(--font-mono), monospace"
            >
              {finger}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

const STANDARD_OPEN_MIDI = [40, 45, 50, 55, 59, 64] as const;
const PC_TO_DIATONIC: ReadonlyArray<{ step: number; sharp: boolean }> = [
  { step: 0, sharp: false }, // C
  { step: 0, sharp: true },  // C#
  { step: 1, sharp: false }, // D
  { step: 1, sharp: true },  // D#
  { step: 2, sharp: false }, // E
  { step: 3, sharp: false }, // F
  { step: 3, sharp: true },  // F#
  { step: 4, sharp: false }, // G
  { step: 4, sharp: true },  // G#
  { step: 5, sharp: false }, // A
  { step: 5, sharp: true },  // A#
  { step: 6, sharp: false }, // B
];

function midiToGuitarSheetPos(soundingMidi: number): {
  diatonic: number;
  yPx: number;
  sharp: boolean;
} {
  // Guitar is notated 1 octave higher than sounding pitch (Treble Clef 8vb)
  const written = soundingMidi + 12;
  const octave = Math.floor(written / 12) - 1;
  const pc = ((written % 12) + 12) % 12;
  const info = PC_TO_DIATONIC[pc];
  const diatonic = octave * 7 + info.step;
  // Bottom staff line E4 = diatonic 30 @ y=80px; top staff line F5 = diatonic 38 @ y=32px (6px/step)
  const yPx = Math.max(10, Math.min(132, 80 - (diatonic - 30) * 6));
  return { diatonic, yPx, sharp: info.sharp };
}

export const HorizontalGuitarStage = memo(function HorizontalGuitarStage({
  mode,
  prevChord,
  currentChord,
  nextChord,
  anchorFingers,
  showNextGhost,
  showStrumArrow = false,
  strumSweepDirection,
  strumSweepKey,
  lastPluckedString,
  synthSettings,
  activeTabEvent = null,
  upcomingTabEvents = [],
  allTabEvents = [],
  tabTrackRef,
  bpm = 97,
  onSeekTabMs,
}: HorizontalGuitarStageProps) {
  const [activeStringIdx, setActiveStringIdx] = useState<number | null>(null);
  const [notationView, setNotationView] = useState<"tab" | "sheet">("tab");

  useEffect(() => {
    if (lastPluckedString === null) return;
    setActiveStringIdx(lastPluckedString);
    const t = setTimeout(() => setActiveStringIdx(null), 150);
    return () => clearTimeout(t);
  }, [lastPluckedString, strumSweepKey]);

  // Chord mode: 7 wide frets (1..7); reserve left arrow lane only when showStrumArrow is enabled.
  const hasArrowLane = mode === "chord" && showStrumArrow;
  const neckLeftX = hasArrowLane ? 62 : 12;
  const numFrets = mode === "solo" ? 15 : 7;
  const fretW = mode === "solo" ? 42.5 : hasArrowLane ? 84 : 91;
  const nutX = neckLeftX + numFrets * fretW; // ~650 in all modes
  const fretCenterX = (absFret: number) => nutX - (absFret - 0.5) * fretW;

  const triggerManualPluck = (s: number) => {
    if (mode === "solo" && activeTabEvent) {
      const note = activeTabEvent.notes.find((n) => n.stringIndex === s);
      const fret = note ? note.fret : 0;
      setActiveStringIdx(s);
      setTimeout(() => setActiveStringIdx(null), 180);
      void playGuitarString(s, fret, 0, 0.8, synthSettings);
      return;
    }
    const fret = currentChord.frets[s];
    if (fret < 0) return;
    setActiveStringIdx(s);
    setTimeout(() => setActiveStringIdx(null), 180);
    void playGuitarString(s, fret, 0, 0.78, synthSettings);
  };

  const fingerDots: Array<{
    key: string;
    finger: number;
    stringIndex: number;
    fret: number;
    isAnchor: boolean;
  }> = [];

  if (mode === "chord") {
    for (let s = 0; s < 6; s++) {
      const fret = currentChord.frets[s];
      const finger = currentChord.fingers[s];
      if (fret > 0 && fret <= numFrets && finger >= 1 && finger <= 4) {
        const isBarreExtra =
          currentChord.barres?.some(
            (b) => b.finger === finger && b.fret === fret && s !== b.fromString
          ) ?? false;
        fingerDots.push({
          key: isBarreExtra ? `barre-${finger}-${s}` : `finger-${finger}`,
          finger,
          stringIndex: s,
          fret,
          isAnchor: anchorFingers.has(`${s}-${fret}-${finger}`),
        });
      }
    }
  }

  // Solo mode: clean next-note preview (+1) on the static 15-fret neck
  const nextSoloEvent =
    mode === "solo"
      ? upcomingTabEvents.find((ev) => ev.id !== activeTabEvent?.id) ?? null
      : null;

  // Bar / measure grid for the scrolling TAB staff (4 beats per bar)
  const barDurationMs = (60000 / Math.max(40, bpm)) * 4;
  const maxTabMs =
    allTabEvents.length > 0
      ? allTabEvents[allTabEvents.length - 1].timestampMs + barDurationMs
      : barDurationMs * 4;
  const totalBars = Math.max(1, Math.ceil(maxTabMs / barDurationMs));
  const anchorMs = activeTabEvent?.timestampMs ?? upcomingTabEvents[0]?.timestampMs ?? 0;
  const currentBar = activeTabEvent
    ? Math.min(totalBars, Math.floor(activeTabEvent.timestampMs / barDurationMs) + 1)
    : 1;

  // Virtualized 20-second sliding window around current playhead (~60 DOM nodes instead of 10,000!)
  const windowBucketMs = Math.floor(anchorMs / 4000) * 4000;
  const visibleWindowStartMs = Math.max(0, windowBucketMs - 5000);
  const visibleWindowEndMs = windowBucketMs + 15000;

  const visibleTabEvents = React.useMemo(() => {
    if (allTabEvents.length <= 120) return allTabEvents;
    let lo = 0;
    let hi = allTabEvents.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (allTabEvents[mid].timestampMs < visibleWindowStartMs) lo = mid + 1;
      else hi = mid;
    }
    const startIdx = Math.max(0, lo - 1);
    const out: TabEvent[] = [];
    for (let i = startIdx; i < allTabEvents.length; i++) {
      if (allTabEvents[i].timestampMs > visibleWindowEndMs) break;
      out.push(allTabEvents[i]);
    }
    return out;
  }, [allTabEvents, visibleWindowStartMs, visibleWindowEndMs]);

  const visibleBarIndices = React.useMemo(() => {
    const startBar = Math.max(0, Math.floor(visibleWindowStartMs / barDurationMs) - 1);
    const endBar = Math.min(totalBars - 1, Math.ceil(visibleWindowEndMs / barDurationMs) + 1);
    const bars: number[] = [];
    for (let b = startBar; b <= endBar; b++) bars.push(b);
    return bars;
  }, [visibleWindowStartMs, visibleWindowEndMs, barDurationMs, totalBars]);

  const formatTechnique = (tech?: string) => {
    if (!tech) return "";
    if (tech === "h") return "H";
    if (tech === "p") return "P";
    if (tech === "b") return "B";
    return tech;
  };

  return (
    <div className="space-y-2.5">
      {/* Solo Stage Header (Chord mode moved into right-side chord panel to eliminate clutter) */}
      {mode === "solo" && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="rounded-md bg-rose-500/15 px-2.5 py-1 font-mono text-xs font-semibold text-rose-400">
              SOLO / TAB
            </span>
            <span className="text-xl font-semibold tracking-tight text-stone-100">
              {activeTabEvent?.section ?? "รอเข้าช่วงโซโล่"}
            </span>
            <span className="rounded bg-white/[0.06] px-2 py-0.5 font-mono text-xs text-zinc-300 tabular-nums">
              Bar {currentBar} / {totalBars}
            </span>
            <span className="font-mono text-xs text-zinc-500">
              {bpm} BPM · Fret 1–15
            </span>
          </div>
          <div className="flex items-center gap-3 text-[11px] font-mono text-zinc-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-rose-500 ring-1 ring-white" />
              NOW
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full border border-dashed border-rose-300" />
              +1 ถัดไป
            </span>
          </div>
        </div>
      )}

      {/* SOLO MODE: Smooth 60fps Continuous Scrolling TAB or Standard 5-Line Sheet Music */}
      {mode === "solo" && (
        <div className="rounded-xl border border-white/[0.08] bg-[#0b0d11] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#12141a] px-3.5 py-1.5 text-[11px] text-zinc-400">
            <div className="flex items-center gap-2">
              <span>
                {notationView === "tab"
                  ? "แถบ TAB ไหลต่อเนื่อง (ดีดเมื่อโน้ตชนเส้นแดง)"
                  : "แถบโน้ต 5 เส้น (Guitar Treble 8vb · ดีดเมื่อโน้ตชนเส้นแดง)"}
              </span>
              <div className="flex items-center rounded-md border border-white/10 bg-[#0b0d11] p-0.5 text-[10px]">
                <button
                  type="button"
                  onClick={() => setNotationView("tab")}
                  className={`cursor-pointer rounded px-2 py-0.5 font-semibold transition-colors ${
                    notationView === "tab"
                      ? "bg-rose-500 text-white"
                      : "text-zinc-400 hover:text-stone-200"
                  }`}
                >
                  TAB
                </button>
                <button
                  type="button"
                  onClick={() => setNotationView("sheet")}
                  className={`cursor-pointer rounded px-2 py-0.5 font-semibold transition-colors ${
                    notationView === "sheet"
                      ? "bg-amber-500 text-zinc-950"
                      : "text-zinc-400 hover:text-stone-200"
                  }`}
                >
                  Sheet Note
                </button>
              </div>
            </div>
            <span className="font-mono text-zinc-500">คลิกที่โน้ตเพื่อข้ามไปจุดนั้น</span>
          </div>

          <div className="relative h-[142px] select-none overflow-hidden">
            {notationView === "tab" ? (
              <>
                {/* Fixed Left String Labels (e B G D A E) */}
                <div className="absolute inset-y-0 left-0 z-20 flex w-9 flex-col justify-between bg-[#12141a]/95 border-r border-white/10 py-3.5 text-center font-mono text-xs font-bold">
                  {TAB_STRINGS.map((st) => (
                    <span key={st.label} style={{ color: st.color }}>
                      {st.label}
                    </span>
                  ))}
                </div>

                {/* 6 Static Horizontal TAB Staff Lines */}
                <div className="pointer-events-none absolute inset-y-0 left-9 right-0 flex flex-col justify-between py-[21px]">
                  {TAB_STRINGS.map((st) => (
                    <div
                      key={st.label}
                      className="h-px w-full bg-white/[0.15]"
                    />
                  ))}
                </div>
              </>
            ) : (
              <>
                {/* Fixed Left Treble Clef (8vb) Column */}
                <div className="absolute inset-y-0 left-0 z-20 flex w-10 flex-col items-center justify-start bg-[#12141a]/95 border-r border-white/10 pt-[22px] text-amber-300/90">
                  <span className="text-[46px] leading-[48px] font-serif select-none">𝄞</span>
                  <span className="-mt-1 font-mono text-[9px] font-bold text-amber-400/80">8vb</span>
                </div>

                {/* 5 Standard Sheet Music Staff Lines (F5=32px .. E4=80px) */}
                <div className="pointer-events-none absolute inset-0 left-10">
                  {[32, 44, 56, 68, 80].map((y) => (
                    <div
                      key={`staff-${y}`}
                      style={{ top: `${y}px` }}
                      className="absolute inset-x-0 h-px bg-white/[0.22]"
                    />
                  ))}
                </div>
              </>
            )}

            {/* Fixed Vertical Crimson Playhead Beam */}
            <div
              className="pointer-events-none absolute inset-y-0 z-10 w-[2px] bg-rose-500 shadow-[0_0_14px_rgba(244,63,94,0.95)]"
              style={{ left: `${TAB_PLAYHEAD_X}px` }}
            >
              <div className="absolute -top-0.5 -left-[5px] h-2.5 w-3 rounded-b-sm bg-rose-500" />
            </div>

            {/* 60fps DOM-translated Continuous Note & Bar Track */}
            <div
              ref={tabTrackRef}
              className="absolute inset-y-0 left-0 will-change-transform"
              style={{ transform: "translate3d(0px, 0, 0)" }}
            >
              {/* Measure / Bar Lines (virtualized to visible window) */}
              {visibleBarIndices.map((bIdx) => {
                const barX = TAB_PLAYHEAD_X + bIdx * barDurationMs * TAB_PX_PER_MS;
                return (
                  <div
                    key={`bar-${bIdx}`}
                    className={`pointer-events-none absolute w-px bg-white/[0.18] ${
                      notationView === "tab" ? "top-[21px] bottom-[21px]" : "top-[32px] h-[48px]"
                    }`}
                    style={{ left: `${barX}px` }}
                  >
                    <span className="absolute -top-4 left-1 font-mono text-[9px] text-zinc-500 tabular-nums">
                      {bIdx + 1}
                    </span>
                  </div>
                );
              })}

              {notationView === "sheet"
                ? visibleTabEvents.map((ev) => {
                    const x = TAB_PLAYHEAD_X + ev.timestampMs * TAB_PX_PER_MS;
                    const isCurrent = activeTabEvent?.id === ev.id;
                    const positions = ev.notes.map((n) => {
                      const soundingMidi =
                        n.midi ?? (STANDARD_OPEN_MIDI[n.stringIndex] ?? 40) + n.fret;
                      return {
                        n,
                        ...midiToGuitarSheetPos(soundingMidi),
                      };
                    });
                    const minY = Math.min(...positions.map((p) => p.yPx));
                    const maxY = Math.max(...positions.map((p) => p.yPx));
                    const primaryType = ev.notes[0]?.noteType ?? "eighth";
                    const isHollow = primaryType === "whole" || primaryType === "half";
                    const hasStem = primaryType !== "whole";
                    const stemUp = (minY + maxY) / 2 >= 56;

                    return (
                      <React.Fragment key={`sheet-${ev.id}`}>
                        {/* Shared Chord/Note Stem */}
                        {hasStem && (
                          <div
                            className={`pointer-events-none absolute w-[1.5px] ${
                              isCurrent ? "bg-rose-400" : "bg-stone-200/80"
                            }`}
                            style={{
                              left: `${stemUp ? x + 4.5 : x - 5.5}px`,
                              top: `${stemUp ? Math.max(6, minY - 26) : minY}px`,
                              height: `${Math.max(24, maxY - minY + 26)}px`,
                            }}
                          />
                        )}

                        {positions.map(({ n, diatonic, yPx, sharp }, nIdx) => {
                          const ledgerYs: number[] = [];
                          if (diatonic <= 28) {
                            for (let d = 28; d >= diatonic; d -= 2) {
                              const ly = 80 - (d - 30) * 6;
                              if (ly <= 134) ledgerYs.push(ly);
                            }
                          } else if (diatonic >= 40) {
                            for (let d = 40; d <= diatonic; d += 2) {
                              const ly = 80 - (d - 30) * 6;
                              if (ly >= 8) ledgerYs.push(ly);
                            }
                          }

                          return (
                            <React.Fragment key={`sn-${ev.id}-${nIdx}`}>
                              {ledgerYs.map((ly) => (
                                <div
                                  key={`lg-${ev.id}-${nIdx}-${ly}`}
                                  style={{ left: `${x - 8}px`, top: `${ly}px` }}
                                  className="pointer-events-none absolute h-px w-4 bg-white/35"
                                />
                              ))}
                              {sharp && n.technique !== "x" && (
                                <span
                                  style={{ left: `${x - 13}px`, top: `${yPx - 8}px` }}
                                  className={`pointer-events-none absolute font-serif text-[11px] font-bold ${
                                    isCurrent ? "text-rose-300" : "text-amber-300/90"
                                  }`}
                                >
                                  ♯
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => onSeekTabMs?.(ev.timestampMs)}
                                style={{ left: `${x}px`, top: `${yPx}px` }}
                                className={`cursor-pointer absolute -translate-x-1/2 -translate-y-1/2 flex items-center justify-center transition-transform ${
                                  n.technique === "x"
                                    ? `h-3 w-3 font-mono text-[11px] font-bold ${
                                        isCurrent ? "text-rose-400 scale-125" : "text-amber-300/85"
                                      }`
                                    : isHollow
                                    ? `h-[9px] w-[12px] rounded-full border-2 -rotate-12 ${
                                        isCurrent
                                          ? "z-10 scale-125 border-rose-400 bg-rose-500/30 shadow-[0_0_10px_rgba(244,63,94,0.9)]"
                                          : "border-stone-100 bg-[#0b0d11]"
                                      }`
                                    : `h-[9px] w-[11px] rounded-full -rotate-12 ${
                                        isCurrent
                                          ? "z-10 scale-125 bg-rose-500 ring-2 ring-rose-300/80 shadow-[0_0_10px_rgba(244,63,94,0.9)]"
                                          : "bg-stone-100 hover:bg-amber-300"
                                      }`
                                }`}
                                title={`${ev.section} · สาย ${6 - n.stringIndex} เฟรต ${n.fret}`}
                              >
                                {n.technique === "x" ? "×" : ""}
                              </button>
                            </React.Fragment>
                          );
                        })}
                      </React.Fragment>
                    );
                  })
                : /* TAB Notes + Technique Badges (virtualized to visible window) */
                  visibleTabEvents.map((ev, evIdx) => {
                const x = TAB_PLAYHEAD_X + ev.timestampMs * TAB_PX_PER_MS;
                const isCurrent = activeTabEvent?.id === ev.id;
                const prevEv = evIdx > 0 ? visibleTabEvents[evIdx - 1] : null;
                return (
                  <React.Fragment key={ev.id}>
                    {ev.notes.map((n, nIdx) => {
                      // Map stringIndex (5=e top .. 0=E bottom) to vertical row (0..5)
                      const row = 5 - n.stringIndex;
                      const topPx = 21 + row * 20;
                      const techLabel = formatTechnique(n.technique);
                      const prevSameString =
                        n.technique && prevEv
                          ? prevEv.notes.find((pn) => pn.stringIndex === n.stringIndex)
                          : null;
                      const prevX =
                        prevSameString && prevEv
                          ? TAB_PLAYHEAD_X + prevEv.timestampMs * TAB_PX_PER_MS
                          : null;
                      const arcWidth = prevX !== null ? Math.max(12, x - prevX) : 0;

                      return (
                        <React.Fragment key={`${ev.id}-${nIdx}`}>
                          {prevX !== null && arcWidth > 12 && arcWidth < 160 && (
                            <svg
                              className="pointer-events-none absolute overflow-visible"
                              style={{
                                left: `${prevX}px`,
                                top: `${topPx - 14}px`,
                                width: `${arcWidth}px`,
                                height: "14px",
                              }}
                            >
                              {n.technique === "/" || n.technique === "\\" ? (
                                <line
                                  x1={10}
                                  y1={n.technique === "/" ? 12 : 4}
                                  x2={arcWidth - 10}
                                  y2={n.technique === "/" ? 4 : 12}
                                  stroke={isCurrent ? "#fb7185" : "rgba(255,255,255,0.45)"}
                                  strokeWidth={1.4}
                                />
                              ) : (
                                <path
                                  d={`M 8 11 Q ${arcWidth / 2} 0 ${arcWidth - 8} 11`}
                                  fill="none"
                                  stroke={isCurrent ? "#fb7185" : "rgba(255,255,255,0.45)"}
                                  strokeWidth={1.3}
                                />
                              )}
                            </svg>
                          )}

                          <button
                            type="button"
                            onClick={() => onSeekTabMs?.(ev.timestampMs)}
                            style={{
                              left: `${x}px`,
                              top: `${topPx}px`,
                            }}
                            className={`cursor-pointer absolute -translate-x-1/2 -translate-y-1/2 flex h-[22px] min-w-[22px] items-center justify-center rounded-full px-1 font-mono text-[12px] font-bold tabular-nums transition-transform ${
                              isCurrent
                                ? "z-10 scale-125 bg-rose-500 text-white ring-2 ring-rose-300/80 shadow-[0_0_12px_rgba(244,63,94,0.9)]"
                                : n.technique === "x"
                                ? "bg-[#0b0d11]/95 text-amber-300/85 hover:scale-110 hover:text-amber-200"
                                : "bg-[#0b0d11]/95 text-stone-100 hover:scale-110 hover:text-rose-300"
                            }`}
                            title={
                              n.technique === "x"
                                ? `${ev.section} · สาย ${6 - n.stringIndex} อุดสาย (X)`
                                : `${ev.section} · สาย ${6 - n.stringIndex} เฟรต ${n.fret}`
                            }
                          >
                            {n.technique === "x" ? "X" : n.fret}
                            {techLabel && n.technique !== "x" && (
                              <span
                                className={`ml-0.5 text-[9px] font-semibold ${
                                  isCurrent ? "text-rose-100" : "text-rose-400"
                                }`}
                              >
                                {techLabel}
                              </span>
                            )}
                          </button>
                        </React.Fragment>
                      );
                    })}
                  </React.Fragment>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Main Guitar Stage: Full-Width Expanded Fretboard + Right-Side Next/Prev Horizontal Chord Panel */}
      <div
        className={
          mode === "chord"
            ? "grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_248px] xl:grid-cols-[minmax(0,1fr)_268px] gap-2.5 items-stretch"
            : ""
        }
      >
        {/* Recessed Rosewood Electric Guitar Neck Bay (Expanded large & clean) */}
        <div className="rounded-xl border border-white/[0.07] bg-[#0e1013] px-2.5 py-2 flex flex-col justify-center">
          <svg
            viewBox="0 0 772 206"
            className={`w-full mx-auto h-auto select-none block ${
              mode === "solo" ? "max-h-[260px]" : "max-h-[305px]"
            }`}
            role="img"
            aria-label={`Electric guitar fretboard for ${mode === "solo" ? "Solo TAB" : currentChord.name}`}
          >
          <defs>
            <linearGradient id="rosewoodNeck" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#3b261b" />
              <stop offset="48%" stopColor="#261710" />
              <stop offset="100%" stopColor="#321f16" />
            </linearGradient>
            <linearGradient id="pearlInlay" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#f5f1e6" stopOpacity="0.88" />
              <stop offset="45%" stopColor="#d8d3c5" stopOpacity="0.72" />
              <stop offset="100%" stopColor="#f8f6f0" stopOpacity="0.85" />
            </linearGradient>
            <radialGradient id="soloSparkGlow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#fda4af" stopOpacity="0.95" />
              <stop offset="45%" stopColor="#f43f5e" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#ef4444" stopOpacity="0" />
            </radialGradient>
          </defs>

          {/* LEFT: Single Bold Strum Direction Arrow (Chord mode only, opt-in via showStrumArrow) */}
          {hasArrowLane && (
            <g>
              <rect
                x={8}
                y={30}
                width={44}
                height={153}
                rx={10}
                fill="#12141a"
                stroke="rgba(255,255,255,0.07)"
                strokeWidth={1.1}
              />
              {strumSweepDirection === "down" ? (
                <motion.g
                  key={`arrow-down-${strumSweepKey}`}
                  initial={{ y: -12, opacity: 0.4 }}
                  animate={{ y: 0, opacity: 1 }}
                  transition={{ duration: 0.14, ease: "easeOut" }}
                >
                  <line
                    x1={30}
                    y1={44}
                    x2={30}
                    y2={156}
                    stroke="#22c55e"
                    strokeOpacity={0.28}
                    strokeWidth={13}
                    strokeLinecap="round"
                  />
                  <line
                    x1={30}
                    y1={44}
                    x2={30}
                    y2={156}
                    stroke="#22c55e"
                    strokeWidth={5.5}
                    strokeLinecap="round"
                  />
                  <polygon points="30,174 18,150 42,150" fill="#22c55e" />
                </motion.g>
              ) : strumSweepDirection === "up" ? (
                <motion.g
                  key={`arrow-up-${strumSweepKey}`}
                  initial={{ y: 12, opacity: 0.4 }}
                  animate={{ y: 0, opacity: 1 }}
                  transition={{ duration: 0.14, ease: "easeOut" }}
                >
                  <line
                    x1={30}
                    y1={169}
                    x2={30}
                    y2={57}
                    stroke="#22c55e"
                    strokeOpacity={0.28}
                    strokeWidth={13}
                    strokeLinecap="round"
                  />
                  <line
                    x1={30}
                    y1={169}
                    x2={30}
                    y2={57}
                    stroke="#22c55e"
                    strokeWidth={5.5}
                    strokeLinecap="round"
                  />
                  <polygon points="30,39 18,63 42,63" fill="#22c55e" />
                </motion.g>
              ) : strumSweepDirection === "mute" ? (
                <motion.g
                  key={`arrow-mute-${strumSweepKey}`}
                  initial={{ scale: 1.25, opacity: 0.45 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={{ duration: 0.14, ease: "easeOut" }}
                  style={{ transformOrigin: "30px 106px" }}
                >
                  <circle cx={30} cy={106} r={17} fill="#f59e0b" fillOpacity={0.2} stroke="#f59e0b" strokeWidth={2} />
                  <line x1={21} y1={97} x2={39} y2={115} stroke="#fbbf24" strokeWidth={4.2} strokeLinecap="round" />
                  <line x1={39} y1={97} x2={21} y2={115} stroke="#fbbf24" strokeWidth={4.2} strokeLinecap="round" />
                  <text
                    x={30}
                    y={144}
                    textAnchor="middle"
                    fill="#fbbf24"
                    fontSize={9}
                    fontWeight={700}
                    fontFamily="var(--font-sans), sans-serif"
                  >
                    ตบ
                  </text>
                </motion.g>
              ) : (
                <g opacity={0.22}>
                  <line
                    x1={30}
                    y1={56}
                    x2={30}
                    y2={152}
                    stroke="#a1a1aa"
                    strokeWidth={3}
                    strokeLinecap="round"
                    strokeDasharray="4 4"
                  />
                  <polygon points="30,164 23,149 37,149" fill="#a1a1aa" />
                  <polygon points="30,44 23,59 37,59" fill="#a1a1aa" />
                </g>
              )}
            </g>
          )}

          {/* CENTER: Warm Rosewood Electric Guitar Neck */}
          <rect
            x={neckLeftX}
            y={30}
            width={nutX - neckLeftX}
            height={153}
            rx={3}
            fill="url(#rosewoodNeck)"
            stroke="#5a4032"
            strokeWidth={1.4}
          />
          <line
            x1={neckLeftX}
            y1={32}
            x2={nutX}
            y2={32}
            stroke="#e7dfd1"
            strokeOpacity={0.42}
            strokeWidth={1.5}
          />
          <line
            x1={neckLeftX}
            y1={181}
            x2={nutX}
            y2={181}
            stroke="#e7dfd1"
            strokeOpacity={0.42}
            strokeWidth={1.5}
          />

          {/* Realistic Pearloid Fret Inlays (Trapezoid / Crown style + Side-Dot Binding Markers) */}
          {Array.from({ length: numFrets }).map((_, i) => {
            const absFret = i + 1;
            if (!INLAY_FRETS.has(absFret)) return null;
            const cx = fretCenterX(absFret);
            const halfW = mode === "solo" ? Math.min(10.5, fretW * 0.29) : 14;
            const halfH = absFret === 12 ? 42 : 34;
            const topInset = mode === "solo" ? 2.2 : 3.2;

            return (
              <g key={`inlay-${absFret}`}>
                {/* Pearloid trapezoid inlay on the rosewood board */}
                {absFret === 12 ? (
                  <>
                    <polygon
                      points={`${cx - halfW},${79 - 14} ${cx + halfW},${79 - 11} ${cx + halfW},${79 + 11} ${cx - halfW},${79 + 14}`}
                      fill="url(#pearlInlay)"
                      stroke="#ffffff"
                      strokeOpacity={0.35}
                      strokeWidth={0.8}
                    />
                    <polygon
                      points={`${cx - halfW},${134 - 14} ${cx + halfW},${134 - 11} ${cx + halfW},${134 + 11} ${cx - halfW},${134 + 14}`}
                      fill="url(#pearlInlay)"
                      stroke="#ffffff"
                      strokeOpacity={0.35}
                      strokeWidth={0.8}
                    />
                  </>
                ) : (
                  <polygon
                    points={`${cx - halfW},${106.5 - halfH} ${cx + halfW},${106.5 - halfH + topInset} ${cx + halfW},${106.5 + halfH - topInset} ${cx - halfW},${106.5 + halfH}`}
                    fill="url(#pearlInlay)"
                    stroke="#ffffff"
                    strokeOpacity={0.35}
                    strokeWidth={0.8}
                  />
                )}

                {/* Real-guitar side-dot markers on the top cream binding edge */}
                {absFret === 12 ? (
                  <>
                    <circle cx={cx - 4.2} cy={32} r={2} fill="#fafaf9" />
                    <circle cx={cx + 4.2} cy={32} r={2} fill="#fafaf9" />
                  </>
                ) : (
                  <circle cx={cx} cy={32} r={2} fill="#fafaf9" />
                )}
              </g>
            );
          })}

          {/* ALWAYS-VISIBLE METALLIC FRET BARS (rect) + Ivory Nut */}
          {Array.from({ length: numFrets + 1 }).map((_, idx) => {
            const x = nutX - idx * fretW;
            const isNut = idx === 0;
            const absFret = idx;
            return (
              <g key={`fr-${idx}`}>
                {isNut ? (
                  <>
                    <rect x={x - 3} y={30} width={7} height={153} rx={1} fill="#efe9dc" />
                    <rect
                      x={x - 4.5}
                      y={30}
                      width={1.5}
                      height={153}
                      fill="#140c08"
                      fillOpacity={0.65}
                    />
                  </>
                ) : (
                  <>
                    <rect
                      x={x + 1.2}
                      y={31}
                      width={1.6}
                      height={151}
                      fill="#120a06"
                      fillOpacity={0.6}
                    />
                    <rect
                      x={x - 1.2}
                      y={31}
                      width={mode === "solo" ? 2.2 : 3}
                      height={151}
                      rx={0.8}
                      fill="#b8c0cc"
                    />
                    <rect
                      x={x - 0.4}
                      y={31}
                      width={0.9}
                      height={151}
                      fill="#f8fafc"
                      fillOpacity={0.85}
                    />
                  </>
                )}

                {idx > 0 && (
                  <>
                    <text
                      x={fretCenterX(absFret)}
                      y={19}
                      textAnchor="middle"
                      fill={INLAY_FRETS.has(absFret) ? "#fafaf9" : "#71717a"}
                      fontSize={mode === "solo" ? 10.5 : 11.5}
                      fontWeight={INLAY_FRETS.has(absFret) ? 700 : 500}
                      fontFamily="var(--font-mono), monospace"
                    >
                      {absFret}
                    </text>
                    {INLAY_FRETS.has(absFret) && (
                      <text
                        x={fretCenterX(absFret)}
                        y={198}
                        textAnchor="middle"
                        fill="#a1a1aa"
                        fontSize={9.5}
                        fontWeight={600}
                        fontFamily="var(--font-mono), monospace"
                      >
                        {absFret}
                      </text>
                    )}
                  </>
                )}
              </g>
            );
          })}

          {/* RIGHT: 6-in-Line Electric Headstock */}
          <path
            d={`M ${nutX + 4} 30 L ${nutX + 102} 22 Q ${nutX + 112} 24 ${nutX + 112} 34 L ${nutX + 112} 170 Q ${nutX + 108} 183 ${nutX + 92} 183 L ${nutX + 4} 183 Z`}
            fill="#14161b"
            stroke="rgba(255,255,255,0.1)"
            strokeWidth={1.3}
          />
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <circle
              key={`peg-${i}`}
              cx={nutX + 18 + i * 16.5}
              cy={15}
              r={4.2}
              fill="#1f232c"
              stroke="#a1a1aa"
              strokeWidth={1.2}
            />
          ))}

          {/* 6 Static Brushed-Steel Strings */}
          {STRING_META.map((meta, s) => {
            const y = stringY(s);
            const soloNote =
              mode === "solo"
                ? activeTabEvent?.notes.find((n) => n.stringIndex === s)
                : undefined;
            const chordFret = currentChord.frets[s];
            const isMuted = mode === "chord" ? chordFret < 0 : !soloNote;
            const isOpen = mode === "chord" ? chordFret === 0 : soloNote?.fret === 0;
            const isPlucked =
              (activeStringIdx === s && !isMuted) || (mode === "solo" && Boolean(soloNote));

            return (
              <g
                key={`s-${s}`}
                onClick={() => triggerManualPluck(s)}
                className="cursor-pointer"
              >
                <rect
                  x={neckLeftX}
                  y={y - 10}
                  width={nutX - neckLeftX + 95}
                  height={20}
                  fill="transparent"
                />

                {/* Solo active string glowing crimson guideline (lightweight layered stroke, no SVG blur filter) */}
                {mode === "solo" && soloNote && (
                  <line
                    x1={neckLeftX}
                    y1={y}
                    x2={nutX}
                    y2={y}
                    stroke="#f43f5e"
                    strokeOpacity={0.38}
                    strokeWidth={meta.thickness + 6}
                  />
                )}

                <line
                  x1={neckLeftX}
                  y1={y}
                  x2={nutX}
                  y2={y}
                  stroke={
                    isMuted
                      ? "rgba(161, 161, 170, 0.24)"
                      : mode === "solo" && soloNote
                      ? "#fda4af"
                      : isPlucked
                      ? "#f59e0b"
                      : s < 3
                      ? "#d8c8b0"
                      : "#e4e4e7"
                  }
                  strokeWidth={
                    mode === "solo" && soloNote
                      ? meta.thickness + 1.2
                      : isPlucked
                      ? meta.thickness + 1
                      : meta.thickness
                  }
                />

                {mode === "chord" && isMuted ? (
                  <text
                    x={nutX + 24}
                    y={y + 4.5}
                    textAnchor="middle"
                    fill="#ef4444"
                    fontSize={13}
                    fontWeight={700}
                    fontFamily="var(--font-mono), monospace"
                  >
                    ×
                  </text>
                ) : isOpen ? (
                  <circle
                    cx={nutX + 24}
                    cy={y}
                    r={5}
                    fill="none"
                    stroke="#10b981"
                    strokeWidth={2}
                  />
                ) : (
                  <circle cx={nutX + 24} cy={y} r={2.5} fill="#52525b" />
                )}

                <text
                  x={nutX + 64}
                  y={y + 4}
                  textAnchor="middle"
                  fill={isMuted ? "#52525b" : "#d4d4d8"}
                  fontSize={11}
                  fontWeight={500}
                  fontFamily="var(--font-mono), monospace"
                >
                  {meta.num}:{meta.label}
                </text>
              </g>
            );
          })}

          {/* CHORD MODE: Ghost Preview + Barre + Color-Coded Finger Dots */}
          {mode === "chord" && nextChord && showNextGhost && (
            <g opacity={0.55}>
              {nextChord.frets.map((fret, s) => {
                if (fret <= 0 || fret > numFrets) return null;
                return (
                  <circle
                    key={`ng-${s}-${fret}`}
                    cx={fretCenterX(fret)}
                    cy={stringY(s)}
                    r={10.5}
                    fill="none"
                    stroke="#e5e7eb"
                    strokeWidth={1.6}
                    strokeDasharray="3 3"
                  />
                );
              })}
            </g>
          )}

          {mode === "chord" &&
            currentChord.barres?.map((barre, idx) => {
              if (barre.fret <= 0 || barre.fret > numFrets) return null;
              const x = fretCenterX(barre.fret);
              const yTop = Math.min(stringY(barre.fromString), stringY(barre.toString));
              const yBot = Math.max(stringY(barre.fromString), stringY(barre.toString));
              const fColor = FINGER_COLORS[barre.finger] ?? FINGER_COLORS[1];
              return (
                <rect
                  key={`b-${idx}`}
                  x={x - 10}
                  y={yTop - 10}
                  width={20}
                  height={yBot - yTop + 20}
                  rx={10}
                  fill={fColor.fill}
                  fillOpacity={0.42}
                />
              );
            })}

          {mode === "chord" &&
            fingerDots.map((dot) => {
              const cx = fretCenterX(dot.fret);
              const cy = stringY(dot.stringIndex);
              const fColor = FINGER_COLORS[dot.finger] ?? FINGER_COLORS[1];

              return (
                <motion.g
                  key={dot.key}
                  initial={false}
                  animate={{ x: cx, y: cy }}
                  transition={{ type: "spring", stiffness: 360, damping: 28 }}
                >
                  {dot.isAnchor && (
                    <circle
                      cx={0}
                      cy={0}
                      r={14.5}
                      fill="none"
                      stroke="#10b981"
                      strokeWidth={2}
                      strokeDasharray="3 2"
                    />
                  )}
                  <circle
                    cx={0}
                    cy={0}
                    r={11.5}
                    fill={fColor.fill}
                    stroke="#fafaf9"
                    strokeWidth={1.8}
                  />
                  <text
                    x={0}
                    y={4}
                    textAnchor="middle"
                    fill="#ffffff"
                    fontSize={11.5}
                    fontWeight={700}
                    fontFamily="var(--font-mono), monospace"
                  >
                    {dot.finger}
                  </text>
                </motion.g>
              );
            })}

          {/* SOLO MODE: Subtle Upcoming (+1) Preview Ring */}
          {mode === "solo" &&
            nextSoloEvent?.notes.map((n, idx) => {
              if (n.fret < 0 || n.fret > numFrets) return null;
              const cx = n.fret === 0 ? nutX : fretCenterX(n.fret);
              const cy = stringY(n.stringIndex);
              const isSameAsActive = activeTabEvent?.notes.some(
                (an) => an.stringIndex === n.stringIndex && an.fret === n.fret
              );
              if (isSameAsActive) return null;
              return (
                <g key={`solo-next-${nextSoloEvent.id}-${idx}`} opacity={0.78}>
                  <circle
                    cx={cx}
                    cy={cy}
                    r={9.5}
                    fill="#12141a"
                    fillOpacity={0.85}
                    stroke="#fda4af"
                    strokeWidth={1.5}
                    strokeDasharray="3 2"
                  />
                  <text
                    x={cx}
                    y={cy + 3.5}
                    textAnchor="middle"
                    fill="#fda4af"
                    fontSize={9.5}
                    fontWeight={700}
                    fontFamily="var(--font-mono), monospace"
                  >
                    {n.fret}
                  </text>
                </g>
              );
            })}

          {/* SOLO MODE: Glowing Crimson Active Note Marker + Spark Burst */}
          {mode === "solo" &&
            activeTabEvent?.notes.map((n, idx) => {
              if (n.fret < 0 || n.fret > numFrets) return null;
              const cx = n.fret === 0 ? nutX : fretCenterX(n.fret);
              const cy = stringY(n.stringIndex);
              const techLabel = formatTechnique(n.technique);
              return (
                <g key={`solo-hit-${activeTabEvent.id}-${idx}`}>
                  {/* Soft radial crimson glow behind active note */}
                  <circle cx={cx} cy={cy} r={22} fill="url(#soloSparkGlow)" />

                  {/* Animated hit ripple + spark burst on every note trigger */}
                  <motion.circle
                    cx={cx}
                    cy={cy}
                    r={11}
                    fill="none"
                    stroke="#fda4af"
                    strokeWidth={2.2}
                    initial={{ scale: 0.9, opacity: 0.95 }}
                    animate={{ scale: 2.1, opacity: 0 }}
                    transition={{ duration: 0.34, ease: "easeOut" }}
                    style={{ transformOrigin: `${cx}px ${cy}px` }}
                  />
                  {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => {
                    const rad = (deg * Math.PI) / 180;
                    const x1 = cx + Math.cos(rad) * 11;
                    const y1 = cy + Math.sin(rad) * 11;
                    const x2 = cx + Math.cos(rad) * 20;
                    const y2 = cy + Math.sin(rad) * 20;
                    return (
                      <motion.line
                        key={`sp-${deg}`}
                        x1={x1}
                        y1={y1}
                        x2={x2}
                        y2={y2}
                        stroke="#fda4af"
                        strokeWidth={1.6}
                        strokeLinecap="round"
                        initial={{ opacity: 0.95, scale: 0.7 }}
                        animate={{ opacity: 0, scale: 1.25 }}
                        transition={{ duration: 0.28, ease: "easeOut" }}
                        style={{ transformOrigin: `${cx}px ${cy}px` }}
                      />
                    );
                  })}

                  {/* Main bright crimson active marker with bold white fret number */}
                  <motion.g
                    initial={{ scale: 1.25 }}
                    animate={{ scale: 1 }}
                    transition={{ type: "spring", stiffness: 460, damping: 22 }}
                    style={{ transformOrigin: `${cx}px ${cy}px` }}
                  >
                    <circle
                      cx={cx}
                      cy={cy}
                      r={11.5}
                      fill="#ef4444"
                      stroke="#ffffff"
                      strokeWidth={2}
                    />
                    <text
                      x={cx}
                      y={cy + 3.8}
                      textAnchor="middle"
                      fill="#ffffff"
                      fontSize={10.5}
                      fontWeight={800}
                      fontFamily="var(--font-mono), monospace"
                    >
                      {n.fret}
                    </text>
                    {techLabel && (
                      <g>
                        <rect
                          x={cx + 8}
                          y={cy - 16}
                          width={13}
                          height={12}
                          rx={3}
                          fill="#18181b"
                          stroke="#fb7185"
                          strokeWidth={1}
                        />
                        <text
                          x={cx + 14.5}
                          y={cy - 7}
                          textAnchor="middle"
                          fill="#fda4af"
                          fontSize={8.5}
                          fontWeight={700}
                          fontFamily="var(--font-mono), monospace"
                        >
                          {techLabel}
                        </text>
                      </g>
                    )}
                  </motion.g>
                </g>
              );
            })}
        </svg>

        {mode === "chord" && (
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-zinc-400">
            <div className="flex items-center gap-2">
              <span className="rounded bg-amber-500/15 px-2 py-0.5 font-mono text-sm font-bold text-amber-400 leading-none">
                {currentChord.name}
              </span>
              {anchorFingers.size > 0 && nextChord && (
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-400">
                  ค้างนิ้วไป {nextChord.name}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {[1, 2, 3, 4].map((num) => (
                <span key={num} className="inline-flex items-center gap-1">
                  <span
                    className="inline-block h-2 w-2 rounded-full"
                    style={{ backgroundColor: FINGER_COLORS[num].fill }}
                  />
                  {FINGER_COLORS[num].label}
                </span>
              ))}
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <span className="inline-block h-2 w-2 rounded-full border border-dashed border-emerald-400" />
                ค้างนิ้ว
              </span>
            </div>
          </div>
        )}
        </div>

        {/* RIGHT SUB-SECTION (Desktop) / COMPACT STRIP (Mobile): Prev + Next Chord (smaller than main guitar) */}
        {mode === "chord" && (
          <div className="rounded-xl border border-white/[0.08] bg-[#0e1013] p-2 lg:p-2.5 flex flex-row lg:flex-col items-center lg:items-stretch justify-between gap-2.5">
            {/* Desktop: Small Previous Chord Row at top */}
            <div className="hidden lg:flex items-center justify-between gap-2 border-b border-white/[0.06] pb-1.5 text-[11px] text-zinc-500">
              <span>ก่อนหน้า</span>
              <span className="font-mono text-xs font-semibold text-zinc-400">
                {prevChord ? prevChord.name : "—"}
              </span>
            </div>

            {/* Mobile: Compact left info column (Prev + Next name) */}
            <div className="flex flex-col justify-center gap-0.5 min-w-0 lg:hidden">
              <div className="flex items-baseline gap-1.5 text-[10px] text-zinc-500">
                <span>ก่อนหน้า</span>
                <span className="font-mono font-semibold text-zinc-400">
                  {prevChord ? prevChord.name : "—"}
                </span>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-[11px] text-zinc-400">ถัดไป</span>
                <span className="font-mono text-2xl font-bold tracking-tight text-amber-400 leading-none">
                  {nextChord ? nextChord.name : "—"}
                </span>
              </div>
            </div>

            {/* Desktop: Prominent Next Chord header */}
            <div className="hidden lg:flex items-baseline justify-between gap-2">
              <span className="text-xs font-medium text-zinc-400">คอร์ดถัดไป</span>
              <span className="font-mono text-3xl font-bold tracking-tight text-amber-400 leading-none">
                {nextChord ? nextChord.name : "—"}
              </span>
            </div>

            {/* Mini Horizontal Fretboard (small 132px on mobile, full column width on desktop) */}
            {nextChord ? (
              <div className="w-[136px] shrink-0 lg:w-full rounded-lg border border-white/[0.06] bg-[#13151b] p-1 lg:p-1.5">
                <MiniHorizontalChordDiagram
                  chord={nextChord}
                  anchorFingers={anchorFingers}
                  synthSettings={synthSettings}
                />
              </div>
            ) : (
              <div className="w-[120px] lg:w-full flex items-center justify-center rounded-lg border border-white/[0.05] bg-[#13151b]/60 py-3 lg:py-6 font-mono text-xs text-zinc-600">
                จบเพลง
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
