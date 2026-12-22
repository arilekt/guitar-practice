"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Play, Pause, RotateCcw, Volume2 } from "lucide-react";
import {
  buildScaleBoxNotes,
  getScaleById,
  SCALE_KEYS,
  SCALES,
  type ScaleId,
} from "@/lib/scale-db";
import { playGuitarString, unlockAudioContext } from "@/lib/audio/strum-synth";

type RunDirection = "up" | "down" | "up-down";

const STRING_META = [
  { num: 6, label: "E", thickness: 2.7 },
  { num: 5, label: "A", thickness: 2.3 },
  { num: 4, label: "D", thickness: 1.9 },
  { num: 3, label: "G", thickness: 1.6 },
  { num: 2, label: "B", thickness: 1.3 },
  { num: 1, label: "e", thickness: 1.05 },
];

const FINGER_COLORS: Record<number, string> = {
  0: "#10b981",
  1: "#f97316",
  2: "#0ea5e9",
  3: "#f43f5e",
  4: "#8b5cf6",
};

const INLAY_FRETS = new Set([3, 5, 7, 9, 12, 15]);
const NECK_LEFT_X = 12;
const NUM_FRETS = 15;
const FRET_W = 42.5;
const NUT_X = NECK_LEFT_X + NUM_FRETS * FRET_W; // ~649.5
const TOP_STRING_Y = 44;
const STRING_GAP = 25;
const stringY = (s: number) => TOP_STRING_Y + s * STRING_GAP;
const fretCenterX = (absFret: number) =>
  absFret === 0 ? NUT_X : NUT_X - (absFret - 0.5) * FRET_W;

export function ScalePracticePanel() {
  const [scaleId, setScaleId] = useState<ScaleId>("major-ionian");
  const [rootKey, setRootKey] = useState<string>("C");
  const [direction, setDirection] = useState<RunDirection>("up-down");
  const [bpm, setBpm] = useState<number>(75);
  const [labelMode, setLabelMode] = useState<"finger" | "note">("finger");
  const [isPlaying, setIsPlaying] = useState(false);
  const [activeStepIdx, setActiveStepIdx] = useState<number>(0);

  const scaleDef = useMemo(() => getScaleById(scaleId), [scaleId]);
  const { notes, boxStartFret, boxEndFret } = useMemo(
    () => buildScaleBoxNotes(scaleId, rootKey),
    [scaleId, rootKey]
  );

  // Ordered sequence of indices into `notes` according to direction
  const runSequence = useMemo(() => {
    if (notes.length === 0) return [];
    const asc = notes.map((_, i) => i);
    if (direction === "up") return asc;
    if (direction === "down") return [...asc].reverse();
    // up-down without repeating top/bottom turnarounds twice
    const desc = [...asc].reverse().slice(1, -1);
    return [...asc, ...desc];
  }, [notes, direction]);

  const stepRef = useRef(0);
  useEffect(() => {
    setActiveStepIdx(0);
    stepRef.current = 0;
  }, [scaleId, rootKey, direction]);

  useEffect(() => {
    if (!isPlaying || runSequence.length === 0) return;

    const playStep = (seqIdx: number) => {
      const noteIdx = runSequence[seqIdx % runSequence.length];
      const n = notes[noteIdx];
      if (!n) return;
      setActiveStepIdx(seqIdx % runSequence.length);
      void playGuitarString(n.stringIndex, n.fret, 0, 0.85, { tone: "electric" });
    };

    // Play current note immediately on start
    playStep(stepRef.current);
    const intervalMs = Math.round(60000 / Math.max(40, bpm)); // quarter-note pace (clear & readable)
    const timer = setInterval(() => {
      stepRef.current = (stepRef.current + 1) % runSequence.length;
      playStep(stepRef.current);
    }, intervalMs);

    return () => clearInterval(timer);
  }, [isPlaying, bpm, runSequence, notes]);

  const activeNoteIdx =
    runSequence.length > 0 ? runSequence[activeStepIdx % runSequence.length] : -1;
  const activeNote = activeNoteIdx >= 0 ? notes[activeNoteIdx] : null;

  const handleSelectScale = (id: ScaleId) => {
    const def = getScaleById(id);
    setIsPlaying(false);
    setScaleId(id);
    setRootKey(def.defaultKey);
  };

  const handleClickNote = async (noteIdx: number) => {
    await unlockAudioContext();
    const n = notes[noteIdx];
    if (!n) return;
    const seqPos = runSequence.indexOf(noteIdx);
    if (seqPos >= 0) {
      stepRef.current = seqPos;
      setActiveStepIdx(seqPos);
    }
    void playGuitarString(n.stringIndex, n.fret, 0, 0.85, { tone: "electric" });
  };

  const handleTogglePlay = async () => {
    await unlockAudioContext();
    setIsPlaying((p) => !p);
  };

  return (
    <div className="studio-surface rounded-2xl p-4 sm:p-5 space-y-4">
      {/* Header + Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-stone-100">
            ฝึกไล่สเกลกีตาร์ (Scale Practice)
          </h3>
          <p className="text-xs text-zinc-400 mt-0.5">{scaleDef.tip}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleTogglePlay()}
            className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400 transition-colors"
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
            {isPlaying ? "หยุดไล่สเกล" : "เริ่มไล่สเกล"}
          </button>
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              stepRef.current = 0;
              setActiveStepIdx(0);
            }}
            className="cursor-pointer inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#181b21] px-2.5 py-2 text-xs text-zinc-300 hover:text-white transition-colors"
            title="เริ่มจากโน้ตแรก"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Scale Cards (Warm-up -> Easy -> Intermediate) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {SCALES.map((sc) => {
          const active = sc.id === scaleId;
          return (
            <button
              key={sc.id}
              type="button"
              onClick={() => handleSelectScale(sc.id)}
              className={`cursor-pointer rounded-xl border p-2.5 text-left transition-colors ${
                active
                  ? "border-amber-500/60 bg-amber-500/12"
                  : "border-white/[0.07] bg-[#0e1013] hover:border-white/20"
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                    sc.level === "วอร์มนิ้ว"
                      ? "bg-amber-500/15 text-amber-300"
                      : sc.level === "ง่าย"
                      ? "bg-emerald-500/15 text-emerald-300"
                      : sc.level === "พื้นฐาน"
                      ? "bg-sky-500/15 text-sky-300"
                      : "bg-violet-500/15 text-violet-300"
                  }`}
                >
                  {sc.level}
                </span>
                <span className="font-mono text-[10px] text-zinc-500">
                  {sc.intervals.length} โน้ต
                </span>
              </div>
              <div
                className={`mt-1.5 text-xs font-semibold truncate ${
                  active ? "text-amber-300" : "text-stone-200"
                }`}
              >
                {sc.name}
              </div>
              <div className="text-[11px] text-zinc-400 truncate">{sc.thaiName}</div>
            </button>
          );
        })}
      </div>

      {/* Key + Direction + BPM + Label Mode */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-[#0e1013] px-3.5 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className="text-zinc-400">คีย์:</span>
            <div className="flex items-center gap-1">
              {SCALE_KEYS.map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setRootKey(k)}
                  className={`cursor-pointer rounded-md px-2 py-1 font-mono text-xs font-semibold transition-colors ${
                    rootKey === k
                      ? "bg-amber-500 text-zinc-950"
                      : "bg-[#181b21] text-zinc-300 hover:text-white"
                  }`}
                >
                  {k}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-[#14171d] p-0.5">
            {(
              [
                { id: "up", label: "ไล่ขึ้น ↑" },
                { id: "down", label: "ไล่ลง ↓" },
                { id: "up-down", label: "ขึ้น–ลง ⇅" },
              ] as const
            ).map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => setDirection(d.id)}
                className={`cursor-pointer rounded-md px-2 py-1 text-[11px] transition-colors ${
                  direction === d.id
                    ? "bg-[#232730] text-amber-400 font-semibold"
                    : "text-zinc-400 hover:text-stone-200"
                }`}
              >
                {d.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-[#14171d] p-0.5">
            <button
              type="button"
              onClick={() => setLabelMode("finger")}
              className={`cursor-pointer rounded-md px-2 py-1 text-[11px] transition-colors ${
                labelMode === "finger"
                  ? "bg-[#232730] text-amber-400 font-semibold"
                  : "text-zinc-400 hover:text-stone-200"
              }`}
            >
              เลขนิ้ว (1–4)
            </button>
            <button
              type="button"
              onClick={() => setLabelMode("note")}
              className={`cursor-pointer rounded-md px-2 py-1 text-[11px] transition-colors ${
                labelMode === "note"
                  ? "bg-[#232730] text-amber-400 font-semibold"
                  : "text-zinc-400 hover:text-stone-200"
              }`}
            >
              ชื่อโน้ต
            </button>
          </div>
        </div>

        <label className="flex items-center gap-2 font-mono">
          <span className="text-zinc-400 font-sans">ความเร็ว</span>
          <input
            type="range"
            min={50}
            max={160}
            step={5}
            value={bpm}
            onChange={(e) => setBpm(parseInt(e.target.value, 10))}
            className="studio-range w-24"
          />
          <span className="text-amber-400 w-14 text-right tabular-nums">{bpm} BPM</span>
        </label>
      </div>

      {/* Realistic Horizontal Rosewood Fretboard (15 Frets, Click any note to hear) */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0e1013] px-3 py-2.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400 px-1">
          <span className="font-mono text-amber-300 font-semibold">
            {rootKey} {scaleDef.name} · เฟรต {boxStartFret === 0 ? "เปิด" : boxStartFret}–{boxEndFret}
          </span>
          <span className="inline-flex items-center gap-1.5 text-zinc-400">
            <Volume2 className="h-3.5 w-3.5 text-amber-400" />
            คลิกที่โน้ตบนคอกีตาร์เพื่อฟังเสียงทีละตัว (วงทอง = โน้ต Root {rootKey})
          </span>
        </div>

        <svg
          viewBox="0 0 772 206"
          className="w-full mx-auto h-auto max-h-[260px] select-none block"
          role="img"
          aria-label={`Guitar scale diagram for ${rootKey} ${scaleDef.name}`}
        >
          <defs>
            <linearGradient id="scaleRosewood" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#3b261b" />
              <stop offset="48%" stopColor="#261710" />
              <stop offset="100%" stopColor="#321f16" />
            </linearGradient>
            <linearGradient id="scalePearl" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#f5f1e6" stopOpacity="0.88" />
              <stop offset="50%" stopColor="#d8d3c5" stopOpacity="0.72" />
              <stop offset="100%" stopColor="#f8f6f0" stopOpacity="0.85" />
            </linearGradient>
          </defs>

          {/* Rosewood neck */}
          <rect
            x={NECK_LEFT_X}
            y={30}
            width={NUT_X - NECK_LEFT_X}
            height={153}
            rx={3}
            fill="url(#scaleRosewood)"
            stroke="#5a4032"
            strokeWidth={1.4}
          />
          <line x1={NECK_LEFT_X} y1={32} x2={NUT_X} y2={32} stroke="#e7dfd1" strokeOpacity={0.42} strokeWidth={1.5} />
          <line x1={NECK_LEFT_X} y1={181} x2={NUT_X} y2={181} stroke="#e7dfd1" strokeOpacity={0.42} strokeWidth={1.5} />

          {/* Subtle highlight box for active scale position */}
          <rect
            x={NUT_X - boxEndFret * FRET_W}
            y={31}
            width={Math.max(FRET_W, (boxEndFret - Math.max(0, boxStartFret - 1)) * FRET_W)}
            height={151}
            fill="#f59e0b"
            fillOpacity={0.08}
          />

          {/* Pearloid trapezoid inlays + side dots */}
          {Array.from({ length: NUM_FRETS }).map((_, i) => {
            const absFret = i + 1;
            if (!INLAY_FRETS.has(absFret)) return null;
            const cx = fretCenterX(absFret);
            const halfW = 10.5;
            return (
              <g key={`sc-inlay-${absFret}`}>
                {absFret === 12 ? (
                  <>
                    <polygon points={`${cx - halfW},65 ${cx + halfW},68 ${cx + halfW},90 ${cx - halfW},93`} fill="url(#scalePearl)" />
                    <polygon points={`${cx - halfW},120 ${cx + halfW},123 ${cx + halfW},145 ${cx - halfW},148`} fill="url(#scalePearl)" />
                    <circle cx={cx - 4.2} cy={32} r={2} fill="#fafaf9" />
                    <circle cx={cx + 4.2} cy={32} r={2} fill="#fafaf9" />
                  </>
                ) : (
                  <>
                    <polygon points={`${cx - halfW},73 ${cx + halfW},75.5 ${cx + halfW},137.5 ${cx - halfW},140`} fill="url(#scalePearl)" />
                    <circle cx={cx} cy={32} r={2} fill="#fafaf9" />
                  </>
                )}
              </g>
            );
          })}

          {/* Fret bars + Nut + Fret numbers */}
          {Array.from({ length: NUM_FRETS + 1 }).map((_, idx) => {
            const x = NUT_X - idx * FRET_W;
            const isNut = idx === 0;
            return (
              <g key={`sc-fr-${idx}`}>
                {isNut ? (
                  <rect x={x - 3} y={30} width={7} height={153} rx={1} fill="#efe9dc" />
                ) : (
                  <>
                    <rect x={x - 1.1} y={31} width={2.2} height={151} rx={0.6} fill="#b8c0cc" />
                    <text
                      x={fretCenterX(idx)}
                      y={19}
                      textAnchor="middle"
                      fill={INLAY_FRETS.has(idx) ? "#fafaf9" : "#71717a"}
                      fontSize={10.5}
                      fontWeight={INLAY_FRETS.has(idx) ? 700 : 500}
                      fontFamily="var(--font-mono), monospace"
                    >
                      {idx}
                    </text>
                  </>
                )}
              </g>
            );
          })}

          {/* Headstock */}
          <path
            d={`M ${NUT_X + 4} 30 L ${NUT_X + 102} 22 Q ${NUT_X + 112} 24 ${NUT_X + 112} 34 L ${NUT_X + 112} 170 Q ${NUT_X + 108} 183 ${NUT_X + 92} 183 L ${NUT_X + 4} 183 Z`}
            fill="#14161b"
            stroke="rgba(255,255,255,0.1)"
            strokeWidth={1.3}
          />

          {/* 6 Strings */}
          {STRING_META.map((meta, s) => {
            const y = stringY(s);
            const isActiveStr = activeNote?.stringIndex === s;
            return (
              <g key={`sc-str-${s}`}>
                {isActiveStr && (
                  <line
                    x1={NECK_LEFT_X}
                    y1={y}
                    x2={NUT_X}
                    y2={y}
                    stroke="#f59e0b"
                    strokeOpacity={0.35}
                    strokeWidth={meta.thickness + 5}
                  />
                )}
                <line
                  x1={NECK_LEFT_X}
                  y1={y}
                  x2={NUT_X}
                  y2={y}
                  stroke={isActiveStr ? "#fde68a" : s < 3 ? "#d8c8b0" : "#e4e4e7"}
                  strokeWidth={isActiveStr ? meta.thickness + 0.9 : meta.thickness}
                />
                <text
                  x={NUT_X + 54}
                  y={y + 4}
                  textAnchor="middle"
                  fill={isActiveStr ? "#fbbf24" : "#a1a1aa"}
                  fontSize={11}
                  fontWeight={isActiveStr ? 700 : 500}
                  fontFamily="var(--font-mono), monospace"
                >
                  {meta.num}:{meta.label}
                </text>
              </g>
            );
          })}

          {/* Scale Notes */}
          {notes.map((n, idx) => {
            const cx = fretCenterX(n.fret);
            const cy = stringY(n.stringIndex);
            const isActive = idx === activeNoteIdx;
            const fill = isActive
              ? "#ef4444"
              : n.isBlueNote
              ? "#06b6d4"
              : n.isRoot
              ? "#f59e0b"
              : FINGER_COLORS[n.finger] ?? "#52525b";
            const displayText =
              labelMode === "note" ? n.noteName : n.finger === 0 ? "O" : String(n.finger);

            return (
              <g
                key={`sc-note-${idx}`}
                onClick={() => void handleClickNote(idx)}
                className="cursor-pointer"
              >
                {isActive && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={16}
                    fill="#ef4444"
                    fillOpacity={0.28}
                    stroke="#fda4af"
                    strokeWidth={1.6}
                  />
                )}
                {n.isRoot && !isActive && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={13}
                    fill="none"
                    stroke="#fbbf24"
                    strokeWidth={1.6}
                  />
                )}
                <circle
                  cx={cx}
                  cy={cy}
                  r={isActive ? 11.5 : 10}
                  fill={fill}
                  stroke={isActive ? "#ffffff" : "#fafaf9"}
                  strokeWidth={isActive ? 2.2 : 1.4}
                />
                <text
                  x={cx}
                  y={cy + 3.6}
                  textAnchor="middle"
                  fill={n.isRoot && !isActive ? "#0b0c0e" : "#ffffff"}
                  fontSize={displayText.length > 1 ? 8.5 : 10}
                  fontWeight={800}
                  fontFamily="var(--font-mono), monospace"
                >
                  {displayText}
                </text>
              </g>
            );
          })}
        </svg>

        {/* Ordered Note Strip */}
        <div className="flex flex-wrap items-center gap-1 pt-1 border-t border-white/[0.06]">
          {notes.map((n, idx) => {
            const isActive = idx === activeNoteIdx;
            return (
              <button
                key={`strip-${idx}`}
                type="button"
                onClick={() => void handleClickNote(idx)}
                className={`cursor-pointer rounded-md border px-2 py-1 font-mono text-[11px] tabular-nums transition-colors ${
                  isActive
                    ? "border-rose-400 bg-rose-500 text-white font-bold"
                    : n.isRoot
                    ? "border-amber-500/45 bg-amber-500/15 text-amber-300 font-semibold"
                    : "border-white/[0.07] bg-[#14171d] text-zinc-300 hover:border-white/20"
                }`}
                title={`สาย ${6 - n.stringIndex} เฟรต ${n.fret} (นิ้ว ${n.finger || "สายเปิด"})`}
              >
                {n.noteName}
                <span className="ml-1 text-[9px] opacity-70">
                  {6 - n.stringIndex}:{n.fret}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
