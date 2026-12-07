"use client";

import React, { useState } from "react";
import { motion } from "framer-motion";
import {
  type ChordDefinition,
  getChordFingerPositions,
} from "@/lib/chord-db";
import { playGuitarString, strumChord } from "@/lib/audio/strum-synth";

interface BlueprintFretboardProps {
  chord: ChordDefinition;
  size?: "sm" | "md" | "lg";
  /** Optional Framer Motion layout scope to enable smooth finger sliding between chords */
  layoutScope?: string;
  /** Set of `${stringIndex}-${fret}-${finger}` keys that remain anchored from previous chord */
  anchorFingers?: Set<string>;
  /** 0 = show all fingers; 1..4 = highlight/show fingers up to that step */
  stepLimit?: number;
  /** Allow tapping individual strings to hear plucked note */
  interactive?: boolean;
  /** External strum sweep trigger (increment to animate sweep) */
  strumSweepDirection?: "down" | "up" | null;
  strumSweepKey?: number;
}

const STRING_LABELS = ["E", "A", "D", "G", "B", "e"];

const FINGER_FILL: Record<number, string> = {
  1: "#f97316",
  2: "#0ea5e9",
  3: "#f43f5e",
  4: "#8b5cf6",
};

export function BlueprintFretboard({
  chord,
  size = "md",
  layoutScope,
  anchorFingers,
  stepLimit = 0,
  interactive = true,
  strumSweepDirection = null,
  strumSweepKey = 0,
}: BlueprintFretboardProps) {
  const [vibratingStrings, setVibratingStrings] = useState<Record<number, number>>({});
  const [localSweep, setLocalSweep] = useState<{
    dir: "down" | "up";
    key: number;
  } | null>(null);

  const dims =
    size === "sm"
      ? { w: 124, h: 136, padX: 24, padTop: 26, padBottom: 14, dotR: 7, fontSize: 9 }
      : size === "lg"
      ? { w: 236, h: 248, padX: 44, padTop: 42, padBottom: 24, dotR: 12, fontSize: 12 }
      : { w: 178, h: 192, padX: 32, padTop: 34, padBottom: 20, dotR: 10, fontSize: 10 };

  const numFrets = 5;
  const gridW = dims.w - dims.padX * 2;
  const gridH = dims.h - dims.padTop - dims.padBottom;
  const stringGap = gridW / 5;
  const fretGap = gridH / numFrets;

  const baseFret = chord.baseFret || 1;
  const fingerPositions = getChordFingerPositions(chord);

  const triggerStringVibe = (s: number) => {
    setVibratingStrings((prev) => ({ ...prev, [s]: (prev[s] ?? 0) + 1 }));
  };

  const handleStringClick = (s: number) => {
    if (!interactive) return;
    const fret = chord.frets[s];
    if (fret < 0) return;
    triggerStringVibe(s);
    void playGuitarString(s, fret);
  };

  const handleQuickStrum = (dir: "down" | "up") => {
    setLocalSweep((prev) => ({ dir, key: (prev?.key ?? 0) + 1 }));
    void strumChord(chord, dir, triggerStringVibe);
  };

  const activeSweep =
    strumSweepDirection && strumSweepKey > 0
      ? { dir: strumSweepDirection, key: strumSweepKey }
      : localSweep;

  const stringX = (s: number) => dims.padX + s * stringGap;
  const fretY = (f: number) => dims.padTop + f * fretGap;
  const dotY = (absoluteFret: number) => {
    const rel = absoluteFret - baseFret + 1;
    return dims.padTop + (rel - 0.5) * fretGap;
  };

  return (
    <div className="inline-flex flex-col items-center select-none">
      <svg
        width={dims.w}
        height={dims.h}
        viewBox={`0 0 ${dims.w} ${dims.h}`}
        className="overflow-visible"
        role="img"
        aria-label={`Guitar chord diagram for ${chord.name}`}
      >
        <defs>
          <linearGradient id="pickGlowDown" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#fbbf24" stopOpacity="0" />
            <stop offset="50%" stopColor="#fbbf24" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#10b981" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Warm rosewood fretboard backdrop */}
        <rect
          x={dims.padX - 4}
          y={dims.padTop}
          width={gridW + 8}
          height={gridH}
          rx={3}
          fill="#261710"
          stroke="#5a4032"
          strokeWidth={1}
        />

        {/* Nut or baseFret indicator */}
        {baseFret === 1 ? (
          <line
            x1={dims.padX - 2}
            y1={dims.padTop}
            x2={dims.padX + gridW + 2}
            y2={dims.padTop}
            stroke="#efe9dc"
            strokeWidth={size === "sm" ? 3 : 4}
            strokeLinecap="round"
          />
        ) : (
          <text
            x={dims.padX - dims.dotR - 5}
            y={dims.padTop + fretGap * 0.65}
            textAnchor="end"
            fill="#fbbf24"
            fontSize={dims.fontSize}
            fontFamily="var(--font-mono), monospace"
            fontWeight={700}
          >
            {baseFret}fr
          </text>
        )}

        {/* Horizontal fret wires */}
        {Array.from({ length: numFrets + 1 }).map((_, f) => (
          <line
            key={`fret-${f}`}
            x1={dims.padX}
            y1={fretY(f)}
            x2={dims.padX + gridW}
            y2={fretY(f)}
            stroke="rgba(226, 232, 240, 0.45)"
            strokeWidth={f === 0 && baseFret === 1 ? 0 : 1}
          />
        ))}

        {/* Vertical guitar strings (6 to 1) with damped oscillation on pluck */}
        {[0, 1, 2, 3, 4, 5].map((s) => {
          const x = stringX(s);
          const fret = chord.frets[s];
          const isMuted = fret < 0;
          const isOpen = fret === 0;
          const strokeWidth = Math.max(1, 2.4 - s * 0.28);
          const vibeKey = vibratingStrings[s] ?? 0;

          return (
            <g
              key={`string-${s}`}
              onClick={() => handleStringClick(s)}
              className={interactive && !isMuted ? "cursor-pointer" : undefined}
            >
              {/* Invisible wider hit target for touch/mouse */}
              {interactive && (
                <rect
                  x={x - stringGap * 0.4}
                  y={dims.padTop - 16}
                  width={stringGap * 0.8}
                  height={gridH + 28}
                  fill="transparent"
                />
              )}

              <motion.line
                key={`vibe-${s}-${vibeKey}`}
                x1={x}
                y1={dims.padTop}
                x2={x}
                y2={dims.padTop + gridH}
                stroke={
                  isMuted
                    ? "rgba(161, 161, 170, 0.28)"
                    : vibeKey > 0
                    ? "#f59e0b"
                    : s < 3
                    ? "#d8c8b0"
                    : "#e4e4e7"
                }
                strokeWidth={strokeWidth}
                initial={vibeKey > 0 ? { x: -2.2 } : false}
                animate={
                  vibeKey > 0
                    ? { x: [0, -2.2, 2, -1.4, 1, -0.5, 0] }
                    : { x: 0 }
                }
                transition={{ duration: 0.42, ease: "easeOut" }}
              />

              {/* Open (O) or Mute (X) marker above nut */}
              {isMuted ? (
                <text
                  x={x}
                  y={dims.padTop - 8}
                  textAnchor="middle"
                  fill="rgba(248, 113, 113, 0.85)"
                  fontSize={dims.fontSize}
                  fontFamily="var(--font-mono), monospace"
                  fontWeight={700}
                >
                  ×
                </text>
              ) : isOpen ? (
                <circle
                  cx={x}
                  cy={dims.padTop - 11}
                  r={size === "sm" ? 3 : 4}
                  fill="none"
                  stroke="#10b981"
                  strokeWidth={1.6}
                />
              ) : null}

              {/* String name footer (E A D G B e) */}
              {size !== "sm" && (
                <text
                  x={x}
                  y={dims.padTop + gridH + 13}
                  textAnchor="middle"
                  fill="rgba(148, 163, 184, 0.7)"
                  fontSize={dims.fontSize - 1}
                  fontFamily="var(--font-mono), monospace"
                >
                  {STRING_LABELS[s]}
                </text>
              )}
            </g>
          );
        })}

        {/* Barre bars */}
        {chord.barres?.map((barre, idx) => {
          const visible = stepLimit === 0 || barre.finger <= stepLimit;
          if (!visible) return null;
          const x1 = stringX(barre.fromString);
          const x2 = stringX(barre.toString);
          const y = dotY(barre.fret);
          return (
            <motion.rect
              key={`barre-${idx}`}
              initial={{ opacity: 0, scaleX: 0.5 }}
              animate={{ opacity: 0.92, scaleX: 1 }}
              transition={{ type: "spring", stiffness: 320, damping: 26 }}
              x={x1 - dims.dotR * 0.7}
              y={y - dims.dotR * 0.72}
              width={x2 - x1 + dims.dotR * 1.4}
              height={dims.dotR * 1.44}
              rx={dims.dotR * 0.72}
              fill={FINGER_FILL[barre.finger] ?? "#f97316"}
              fillOpacity={0.6}
              stroke="#fafaf9"
              strokeWidth={1.2}
            />
          );
        })}

        {/* Finger dots with Framer Motion layoutId sliding & Anchor Finger glow */}
        {fingerPositions.map((pos) => {
          const hiddenByStep = stepLimit > 0 && pos.finger > stepLimit;
          const isCurrentStep = stepLimit > 0 && pos.finger === stepLimit;
          const anchorKey = `${pos.stringIndex}-${pos.fret}-${pos.finger}`;
          const isAnchor = anchorFingers?.has(anchorKey) ?? false;

          const cx = stringX(pos.stringIndex);
          const cy = dotY(pos.fret);
          // Avoid duplicate layoutId if barre uses finger 1 on multiple strings
          const layoutId =
            layoutScope && !pos.isBarre
              ? `${layoutScope}-finger-${pos.finger}`
              : undefined;

          return (
            <motion.g
              key={`${pos.stringIndex}-${pos.fret}-${pos.finger}`}
              layoutId={layoutId}
              initial={false}
              animate={{
                opacity: hiddenByStep ? 0.15 : 1,
                scale: isCurrentStep ? 1.18 : 1,
              }}
              transition={{ type: "spring", stiffness: 340, damping: 28 }}
              style={{ originX: `${cx}px`, originY: `${cy}px` }}
            >
              {isAnchor && (
                <circle
                  cx={cx}
                  cy={cy}
                  r={dims.dotR + 4}
                  fill="none"
                  stroke="#10b981"
                  strokeWidth={2}
                  strokeDasharray="3 2"
                />
              )}
              <circle
                cx={cx}
                cy={cy}
                r={dims.dotR}
                fill={FINGER_FILL[pos.finger] ?? "#f59e0b"}
                stroke="#fafaf9"
                strokeWidth={1.6}
              />
              <text
                x={cx}
                y={cy + dims.fontSize * 0.35}
                textAnchor="middle"
                fill="#ffffff"
                fontSize={dims.fontSize}
                fontFamily="var(--font-mono), monospace"
                fontWeight={800}
              >
                {pos.finger}
              </text>
            </motion.g>
          );
        })}

        {/* Directional Pick Sweep Glow (6->1 downstroke, 1->6 upstroke) */}
        {activeSweep && (
          <motion.rect
            key={`sweep-${activeSweep.key}`}
            y={dims.padTop}
            width={18}
            height={gridH}
            fill="url(#pickGlowDown)"
            initial={{
              x: activeSweep.dir === "down" ? dims.padX - 14 : dims.padX + gridW,
              opacity: 0.9,
            }}
            animate={{
              x: activeSweep.dir === "down" ? dims.padX + gridW : dims.padX - 14,
              opacity: 0,
            }}
            transition={{ duration: 0.28, ease: "easeOut" }}
          />
        )}
      </svg>

      {interactive && size !== "sm" && (
        <div className="mt-1.5 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => handleQuickStrum("down")}
            className="cursor-pointer rounded-md border border-white/10 bg-[#1b1e24] px-2.5 py-1 font-mono text-[11px] font-medium text-amber-300 hover:border-amber-500/40 transition-colors"
          >
            ↓ ดีดลง
          </button>
          <button
            type="button"
            onClick={() => handleQuickStrum("up")}
            className="cursor-pointer rounded-md border border-white/10 bg-[#1b1e24] px-2.5 py-1 font-mono text-[11px] font-medium text-stone-200 hover:border-white/25 transition-colors"
          >
            ↑ ดีดขึ้น
          </button>
        </div>
      )}
    </div>
  );
}
