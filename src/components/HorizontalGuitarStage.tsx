"use client";

import React, { memo, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { ArrowDown, ArrowUp } from "lucide-react";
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
  strumSweepDirection: "down" | "up" | null;
  strumSweepKey: number;
  lastPluckedString: number | null;
  synthSettings?: Partial<GuitarSynthSettings>;
  /** Active Solo/TAB event & full track for continuous 60fps scrolling TAB highway */
  activeTabEvent?: TabEvent | null;
  upcomingTabEvents?: TabEvent[];
  allTabEvents?: TabEvent[];
  tabTrackRef?: React.RefObject<HTMLDivElement | null>;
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

const NECK_LEFT_X = 84;
const TOP_STRING_Y = 44;
const STRING_GAP = 25;
const stringY = (s: number) => TOP_STRING_Y + s * STRING_GAP; // 44 .. 169
const INLAY_FRETS = new Set([3, 5, 7, 9, 12, 15]);

export const HorizontalGuitarStage = memo(function HorizontalGuitarStage({
  mode,
  prevChord,
  currentChord,
  nextChord,
  anchorFingers,
  showNextGhost,
  strumSweepDirection,
  strumSweepKey,
  lastPluckedString,
  synthSettings,
  activeTabEvent = null,
  upcomingTabEvents = [],
  allTabEvents = [],
  tabTrackRef,
  onSeekTabMs,
}: HorizontalGuitarStageProps) {
  const [activeStringIdx, setActiveStringIdx] = useState<number | null>(null);
  const [localSweep, setLocalSweep] = useState<{
    dir: "down" | "up";
    key: number;
  } | null>(null);

  useEffect(() => {
    if (lastPluckedString === null) return;
    setActiveStringIdx(lastPluckedString);
    const t = setTimeout(() => setActiveStringIdx(null), 150);
    return () => clearTimeout(t);
  }, [lastPluckedString, strumSweepKey]);

  const activeSweep =
    strumSweepDirection !== null
      ? { dir: strumSweepDirection, key: strumSweepKey }
      : localSweep;

  // Chord mode: 7 wide frets (1..7). Solo mode: STATIC 15 frets (1..15) — NEVER jumps or shifts!
  const numFrets = mode === "solo" ? 15 : 7;
  const fretW = mode === "solo" ? 36.4 : 78;
  const nutX = NECK_LEFT_X + numFrets * fretW; // 630 in both modes!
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

  const triggerManualStrum = (dir: "down" | "up") => {
    setLocalSweep((prev) => ({ dir, key: (prev?.key ?? 0) + 1 }));
    setTimeout(() => setLocalSweep(null), 260);
    void strumChord(
      currentChord,
      dir,
      (s) => {
        setActiveStringIdx(s);
        setTimeout(() => setActiveStringIdx(null), 150);
      },
      synthSettings
    );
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

  // Solo mode: continuous 3-step sequence path on the static 15-fret neck (NOW -> +1 -> +2)
  const soloSequencePoints: Array<{
    step: number;
    cx: number;
    cy: number;
    fret: number;
    stringIndex: number;
  }> = [];

  if (mode === "solo" && upcomingTabEvents.length > 0) {
    upcomingTabEvents.slice(0, 3).forEach((ev, stepIdx) => {
      const fretted = ev.notes.filter((n) => n.fret > 0 && n.fret <= numFrets);
      if (fretted.length > 0) {
        const lead = fretted[fretted.length - 1];
        soloSequencePoints.push({
          step: stepIdx,
          cx: fretCenterX(lead.fret),
          cy: stringY(lead.stringIndex),
          fret: lead.fret,
          stringIndex: lead.stringIndex,
        });
      }
    });
  }

  return (
    <div className="space-y-2">
      {/* Chord / Solo Stage Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {mode === "solo" ? (
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="rounded-md bg-amber-500/15 px-2.5 py-1 font-mono text-xs font-semibold text-amber-400">
              SOLO / TAB
            </span>
            <span className="text-xl font-semibold tracking-tight text-stone-100">
              {activeTabEvent?.section ?? "รอเข้าช่วงโซโล่"}
            </span>
            <span className="font-mono text-xs text-zinc-400">
              Fret 1–15 (คอกีตาร์นิ่ง ไม่กระโดด)
            </span>
          </div>
        ) : (
          <div className="flex flex-wrap items-baseline gap-5">
            <div className="hidden sm:flex items-baseline gap-2 text-zinc-500">
              <span className="text-xs">ก่อนหน้า</span>
              <span className="font-mono text-base font-medium text-zinc-400">
                {prevChord ? prevChord.name : "—"}
              </span>
            </div>

            <div className="flex items-baseline gap-3">
              <span className="font-mono text-3xl sm:text-4xl font-bold tracking-tight text-amber-400 leading-none">
                {currentChord.name}
              </span>
              {anchorFingers.size > 0 && nextChord && (
                <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-400">
                  ค้างนิ้วไป {nextChord.name}
                </span>
              )}
            </div>

            <div className="flex items-baseline gap-2">
              <span className="text-xs text-zinc-500">ถัดไป</span>
              <span className="font-mono text-xl font-semibold text-stone-200">
                {nextChord ? nextChord.name : "—"}
              </span>
            </div>
          </div>
        )}

        {mode === "chord" && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => triggerManualStrum("down")}
              className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#1b1e24] px-3 py-2 text-xs font-medium text-stone-200 hover:border-amber-500/40 hover:text-amber-300 transition-colors"
            >
              <ArrowDown className="h-3.5 w-3.5" />
              ดีดลง
            </button>
            <button
              type="button"
              onClick={() => triggerManualStrum("up")}
              className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#1b1e24] px-3 py-2 text-xs font-medium text-stone-200 hover:border-white/25 hover:text-white transition-colors"
            >
              <ArrowUp className="h-3.5 w-3.5" />
              ดีดขึ้น
            </button>
          </div>
        )}
      </div>

      {/* SOLO MODE: Smooth 60fps Continuous Scrolling TAB Highway (placed ABOVE neck for instant reading!) */}
      {mode === "solo" && (
        <div className="rounded-xl border border-white/[0.08] bg-[#0e1013] overflow-hidden">
          <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#131519] px-3.5 py-1.5 text-[11px] text-zinc-400">
            <span>แถบ TAB ไหลต่อเนื่อง (ดีดเมื่อโน้ตวิ่งชนเส้นเหลือง)</span>
            <span className="font-mono text-zinc-500">คลิกที่โน้ตเพื่อข้ามไปจุดนั้น</span>
          </div>

          <div className="relative h-[138px] select-none overflow-hidden">
            {/* Fixed Left String Labels (e B G D A E) */}
            <div className="absolute inset-y-0 left-0 z-20 flex w-9 flex-col justify-between bg-[#131519]/95 border-r border-white/10 py-3 text-center font-mono text-xs font-bold">
              {TAB_STRINGS.map((st) => (
                <span key={st.label} style={{ color: st.color }}>
                  {st.label}
                </span>
              ))}
            </div>

            {/* 6 Static Horizontal TAB Lines */}
            <div className="pointer-events-none absolute inset-y-0 left-9 right-0 flex flex-col justify-between py-[19px]">
              {TAB_STRINGS.map((st) => (
                <div
                  key={st.label}
                  className="h-px w-full bg-white/[0.12]"
                />
              ))}
            </div>

            {/* Fixed Vertical Playhead Line */}
            <div
              className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.8)]"
              style={{ left: `${TAB_PLAYHEAD_X}px` }}
            >
              <div className="absolute -top-0.5 -left-[5px] h-2.5 w-3 rounded-b-sm bg-amber-400" />
            </div>

            {/* 60fps DOM-translated Continuous Note Track */}
            <div
              ref={tabTrackRef}
              className="absolute inset-y-0 left-0 will-change-transform"
              style={{ transform: "translate3d(0px, 0, 0)" }}
            >
              {allTabEvents.map((ev) => {
                const x = TAB_PLAYHEAD_X + ev.timestampMs * TAB_PX_PER_MS;
                const isCurrent = activeTabEvent?.id === ev.id;
                return (
                  <React.Fragment key={ev.id}>
                    {ev.notes.map((n, nIdx) => {
                      // Map stringIndex (5=e top .. 0=E bottom) to vertical row (0..5)
                      const row = 5 - n.stringIndex;
                      const topPx = 19 + row * 26;
                      const stMeta = TAB_STRINGS[row];
                      return (
                        <button
                          key={`${ev.id}-${nIdx}`}
                          type="button"
                          onClick={() => onSeekTabMs?.(ev.timestampMs)}
                          style={{
                            left: `${x}px`,
                            top: `${topPx}px`,
                            borderColor: isCurrent ? "#fbbf24" : stMeta.color,
                            backgroundColor: isCurrent ? "#f59e0b" : "#181b21",
                            color: isCurrent ? "#0b0c0e" : "#f5f5f4",
                          }}
                          className={`cursor-pointer absolute -translate-x-1/2 -translate-y-1/2 flex h-6 min-w-[26px] items-center justify-center rounded-md border px-1 font-mono text-xs font-bold tabular-nums transition-transform ${
                            isCurrent ? "scale-125 z-10 shadow-md" : "hover:scale-110"
                          }`}
                          title={`${ev.section} · สาย ${6 - n.stringIndex} เฟรต ${n.fret}`}
                        >
                          {n.fret}
                          {n.technique ?? ""}
                        </button>
                      );
                    })}
                  </React.Fragment>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Recessed Rosewood Electric Guitar Neck Bay (compact for iPad/laptop single-screen fit) */}
      <div className="rounded-xl border border-white/[0.07] bg-[#0e1013] px-2.5 py-2">
        <svg
          viewBox="0 0 750 206"
          className="w-full max-w-[660px] max-h-[168px] mx-auto h-auto select-none block"
          role="img"
          aria-label={`Electric guitar fretboard for ${mode === "solo" ? "Solo TAB" : currentChord.name}`}
        >
          <defs>
            <linearGradient id="rosewoodNeck" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#3b261b" />
              <stop offset="48%" stopColor="#261710" />
              <stop offset="100%" stopColor="#321f16" />
            </linearGradient>
          </defs>

          {/* LEFT: Strum Direction Indicator (Chord mode) or Sequence Legend (Solo mode) */}
          <g>
            <rect
              x={8}
              y={30}
              width={60}
              height={153}
              rx={10}
              fill="#131519"
              stroke="rgba(255,255,255,0.08)"
              strokeWidth={1.2}
            />
            {mode === "chord" ? (
              <>
                <g opacity={activeSweep?.dir === "down" ? 1 : 0.2}>
                  <path
                    d="M 38 52 L 38 90 M 28 80 L 38 92 L 48 80"
                    fill="none"
                    stroke={activeSweep?.dir === "down" ? "#10b981" : "#a1a1aa"}
                    strokeWidth={3.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </g>
                <line
                  x1={20}
                  y1={106}
                  x2={56}
                  y2={106}
                  stroke="rgba(255,255,255,0.08)"
                  strokeWidth={1}
                />
                <g opacity={activeSweep?.dir === "up" ? 1 : 0.2}>
                  <path
                    d="M 38 160 L 38 122 M 28 132 L 38 120 L 48 132"
                    fill="none"
                    stroke={activeSweep?.dir === "up" ? "#10b981" : "#a1a1aa"}
                    strokeWidth={3.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </g>
              </>
            ) : (
              <g>
                <text
                  x={38}
                  y={62}
                  textAnchor="middle"
                  fill="#fbbf24"
                  fontSize={10}
                  fontWeight={700}
                  fontFamily="var(--font-mono), monospace"
                >
                  SOLO
                </text>
                <circle cx={38} cy={90} r={10} fill="#f59e0b" stroke="#fafaf9" strokeWidth={1.5} />
                <text
                  x={38}
                  y={93.5}
                  textAnchor="middle"
                  fill="#0b0c0e"
                  fontSize={9}
                  fontWeight={800}
                  fontFamily="var(--font-mono), monospace"
                >
                  NOW
                </text>
                <line
                  x1={38}
                  y1={104}
                  x2={38}
                  y2={128}
                  stroke="#38bdf8"
                  strokeWidth={1.5}
                  strokeDasharray="3 2"
                />
                <circle
                  cx={38}
                  cy={142}
                  r={9}
                  fill="#0e1013"
                  stroke="#38bdf8"
                  strokeWidth={1.6}
                />
                <text
                  x={38}
                  y={145.5}
                  textAnchor="middle"
                  fill="#38bdf8"
                  fontSize={9}
                  fontWeight={700}
                  fontFamily="var(--font-mono), monospace"
                >
                  +1
                </text>
              </g>
            )}
          </g>

          {/* CENTER: Warm Rosewood Electric Guitar Neck */}
          <rect
            x={NECK_LEFT_X}
            y={30}
            width={nutX - NECK_LEFT_X}
            height={153}
            rx={3}
            fill="url(#rosewoodNeck)"
            stroke="#5a4032"
            strokeWidth={1.4}
          />
          <line
            x1={NECK_LEFT_X}
            y1={32}
            x2={nutX}
            y2={32}
            stroke="#e7dfd1"
            strokeOpacity={0.42}
            strokeWidth={1.5}
          />
          <line
            x1={NECK_LEFT_X}
            y1={181}
            x2={nutX}
            y2={181}
            stroke="#e7dfd1"
            strokeOpacity={0.42}
            strokeWidth={1.5}
          />

          {/* Pearloid Fret Inlays */}
          {Array.from({ length: numFrets }).map((_, i) => {
            const absFret = i + 1;
            if (!INLAY_FRETS.has(absFret)) return null;
            const cx = fretCenterX(absFret);
            const r = mode === "solo" ? 4.5 : 6.5;
            if (absFret === 12) {
              return (
                <g key={`inlay-${absFret}`}>
                  <circle cx={cx} cy={80} r={r} fill="#e7e2d3" fillOpacity={0.38} />
                  <circle cx={cx} cy={133} r={r} fill="#e7e2d3" fillOpacity={0.38} />
                </g>
              );
            }
            return (
              <circle
                key={`inlay-${absFret}`}
                cx={cx}
                cy={106.5}
                r={r}
                fill="#e7e2d3"
                fillOpacity={0.34}
              />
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
                  <text
                    x={fretCenterX(absFret)}
                    y={19}
                    textAnchor="middle"
                    fill={INLAY_FRETS.has(absFret) ? "#e4e4e7" : "#71717a"}
                    fontSize={mode === "solo" ? 10 : 11.5}
                    fontWeight={INLAY_FRETS.has(absFret) ? 700 : 500}
                    fontFamily="var(--font-mono), monospace"
                  >
                    {absFret}
                  </text>
                )}
              </g>
            );
          })}

          {/* RIGHT: 6-in-Line Electric Headstock */}
          <path
            d={`M ${nutX + 4} 30 L 732 22 Q 742 24 742 34 L 742 170 Q 738 183 722 183 L ${nutX + 4} 183 Z`}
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
                  x={NECK_LEFT_X}
                  y={y - 10}
                  width={nutX - NECK_LEFT_X + 95}
                  height={20}
                  fill="transparent"
                />

                <line
                  x1={NECK_LEFT_X}
                  y1={y}
                  x2={nutX}
                  y2={y}
                  stroke={
                    isMuted
                      ? "rgba(161, 161, 170, 0.24)"
                      : isPlucked
                      ? "#f59e0b"
                      : s < 3
                      ? "#d8c8b0"
                      : "#e4e4e7"
                  }
                  strokeWidth={isPlucked ? meta.thickness + 1 : meta.thickness}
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

          {/* SOLO MODE: Static 15-Fret Neck Sequence (NOW -> +1 -> +2) */}
          {mode === "solo" && soloSequencePoints.length > 1 && (
            <g>
              {soloSequencePoints.slice(0, -1).map((pt, idx) => {
                const next = soloSequencePoints[idx + 1];
                if (pt.cx === next.cx && pt.cy === next.cy) return null;
                return (
                  <line
                    key={`seq-line-${idx}`}
                    x1={pt.cx}
                    y1={pt.cy}
                    x2={next.cx}
                    y2={next.cy}
                    stroke={idx === 0 ? "#38bdf8" : "rgba(56, 189, 248, 0.35)"}
                    strokeWidth={idx === 0 ? 2 : 1.3}
                    strokeDasharray="4 3"
                  />
                );
              })}
            </g>
          )}

          {mode === "solo" &&
            soloSequencePoints
              .filter((pt) => pt.step > 0)
              .reverse()
              .map((pt) => (
                <g key={`seq-up-${pt.step}`} opacity={pt.step === 1 ? 0.9 : 0.48}>
                  <circle
                    cx={pt.cx}
                    cy={pt.cy}
                    r={9.5}
                    fill="#131519"
                    stroke="#38bdf8"
                    strokeWidth={pt.step === 1 ? 1.8 : 1.2}
                  />
                  <text
                    x={pt.cx}
                    y={pt.cy + 3.5}
                    textAnchor="middle"
                    fill="#7dd3fc"
                    fontSize={9.5}
                    fontWeight={700}
                    fontFamily="var(--font-mono), monospace"
                  >
                    {pt.fret}
                  </text>
                </g>
              ))}

          {mode === "solo" &&
            activeTabEvent?.notes.map((n, idx) => {
              if (n.fret <= 0 || n.fret > numFrets) return null;
              const cx = fretCenterX(n.fret);
              const cy = stringY(n.stringIndex);
              return (
                <g key={`solo-dot-${idx}`}>
                  <circle
                    cx={cx}
                    cy={cy}
                    r={14}
                    fill="none"
                    stroke="#fbbf24"
                    strokeOpacity={0.5}
                    strokeWidth={2}
                  />
                  <circle
                    cx={cx}
                    cy={cy}
                    r={10.5}
                    fill="#f59e0b"
                    stroke="#fafaf9"
                    strokeWidth={1.8}
                  />
                  <text
                    x={cx}
                    y={cy + 3.5}
                    textAnchor="middle"
                    fill="#0b0c0e"
                    fontSize={10}
                    fontWeight={800}
                    fontFamily="var(--font-mono), monospace"
                  >
                    {n.fret}
                  </text>
                </g>
              );
            })}
        </svg>

        {mode === "chord" && (
          <div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-5 gap-y-1.5 text-xs text-zinc-400">
            {[1, 2, 3, 4].map((num) => (
              <span key={num} className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: FINGER_COLORS[num].fill }}
                />
                {FINGER_COLORS[num].label}
              </span>
            ))}
            <span className="inline-flex items-center gap-1.5 text-emerald-400">
              <span className="inline-block h-2.5 w-2.5 rounded-full border border-dashed border-emerald-400" />
              ค้างนิ้ว
            </span>
          </div>
        )}
      </div>
    </div>
  );
});
