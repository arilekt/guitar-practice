"use client";

import React, { useState } from "react";
import { Play, Volume2 } from "lucide-react";
import {
  findAnchorFingers,
  getChordDefinition,
  transposeChord,
} from "@/lib/chord-db";
import { strumChord } from "@/lib/audio/strum-synth";
import { BlueprintFretboard } from "@/components/BlueprintFretboard";

interface BlueprintChordGuideProps {
  uniqueChords: string[];
  transpose: number;
}

export function BlueprintChordGuide({
  uniqueChords,
  transpose,
}: BlueprintChordGuideProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [stepLimit, setStepLimit] = useState(0); // 0 = all fingers, 1..4 = step-by-step
  const [isStepping, setIsStepping] = useState(false);

  const transposedList = uniqueChords.map((c) => transposeChord(c, transpose));
  const activeChordName = transposedList[selectedIndex] ?? transposedList[0] ?? "C";
  const nextChordName =
    transposedList[(selectedIndex + 1) % Math.max(1, transposedList.length)] ?? null;

  const activeDef = getChordDefinition(activeChordName);
  const nextDef = nextChordName ? getChordDefinition(nextChordName) : null;
  const anchorWithNext = findAnchorFingers(activeDef, nextDef);

  const runStepAnimation = () => {
    if (isStepping) return;
    setIsStepping(true);
    setStepLimit(1);
    const timers = [
      setTimeout(() => setStepLimit(2), 550),
      setTimeout(() => setStepLimit(3), 1100),
      setTimeout(() => setStepLimit(4), 1650),
      setTimeout(() => {
        setStepLimit(0);
        setIsStepping(false);
        void strumChord(activeDef, "down");
      }, 2200),
    ];
    return () => timers.forEach(clearTimeout);
  };

  if (transposedList.length === 0) {
    return (
      <div className="studio-surface rounded-2xl p-6 text-center text-sm text-zinc-400">
        ยังไม่มีคอร์ดในเพลงนี้ — กลับไปเพิ่มคอร์ดที่หน้าจัดการเพลง
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Focused Interactive Warm-up Card */}
      <div className="studio-surface rounded-2xl p-4 sm:p-5">
        <div className="grid grid-cols-1 gap-5 md:grid-cols-[auto_1fr] items-center">
          <div className="flex flex-col items-center rounded-xl border border-white/[0.08] bg-[#0e1013] p-4">
            <div className="mb-1.5 flex items-center gap-2">
              <span className="font-mono text-2xl font-bold text-amber-400">
                {activeDef.name}
              </span>
              {anchorWithNext.size > 0 && nextDef && (
                <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10px] font-medium text-emerald-400">
                  ค้างนิ้ว → {nextDef.name}
                </span>
              )}
            </div>
            <BlueprintFretboard
              chord={activeDef}
              size="lg"
              layoutScope="warmup-main"
              anchorFingers={anchorWithNext}
              stepLimit={stepLimit}
            />
          </div>

          <div className="space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-stone-100">
                คู่มือวางนิ้วทีละขั้น (นิ้ว 1 → 4)
              </h3>
              <p className="mt-1 text-xs text-zinc-400">
                แตะแต่ละสายบนเฟรตบอร์ดเพื่อเช็กเสียงสายไม่บอด หรือกดเล่นทีละนิ้วเพื่อจำตำแหน่งวางนิ้ว
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={runStepAnimation}
                disabled={isStepping}
                className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400 transition-colors disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                {isStepping ? `นิ้วที่ ${stepLimit}/4...` : "เล่นทีละนิ้ว 1 → 4"}
              </button>

              {[0, 1, 2, 3, 4].map((step) => (
                <button
                  key={step}
                  type="button"
                  onClick={() => setStepLimit(step)}
                  className={`cursor-pointer rounded-lg border px-2.5 py-1.5 font-mono text-xs transition-colors ${
                    stepLimit === step
                      ? "border-amber-500 bg-amber-500/20 text-amber-300 font-bold"
                      : "border-white/10 bg-[#0e1013] text-zinc-400 hover:border-white/25 hover:text-stone-200"
                  }`}
                >
                  {step === 0 ? "ทั้งหมด" : `นิ้ว ${step}`}
                </button>
              ))}

              <button
                type="button"
                onClick={() => void strumChord(activeDef, "down")}
                className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#1b1e24] px-3 py-1.5 text-xs font-medium text-stone-200 hover:border-amber-500/40 hover:text-amber-300 transition-colors"
              >
                <Volume2 className="h-3.5 w-3.5" />
                ฟังเสียงคอร์ด
              </button>
            </div>

            <ul className="space-y-1.5 rounded-xl border border-white/[0.07] bg-[#0e1013] p-3.5 text-sm text-stone-200">
              {activeDef.tips.map((tip, i) => (
                <li key={i} className="flex items-start gap-2.5">
                  <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-amber-500/15 font-mono text-[10px] font-bold text-amber-400">
                    {i + 1}
                  </span>
                  <span>{tip}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {/* All Unique Chords Grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {transposedList.map((chordName, idx) => {
          const def = getChordDefinition(chordName);
          const isSelected = idx === selectedIndex;
          return (
            <div
              key={`${chordName}-${idx}`}
              onClick={() => {
                setSelectedIndex(idx);
                setStepLimit(0);
              }}
              className={`cursor-pointer rounded-xl border p-3 flex flex-col items-center transition-colors ${
                isSelected
                  ? "border-amber-500 bg-amber-500/10"
                  : "border-white/[0.08] bg-[#131519] hover:border-white/20"
              }`}
            >
              <div className="mb-1 flex w-full items-center justify-between">
                <span className="font-mono text-base font-bold text-amber-400">
                  {def.name}
                </span>
                <span className="font-mono text-[10px] text-zinc-500 tabular-nums">
                  #{idx + 1}
                </span>
              </div>
              <BlueprintFretboard chord={def} size="sm" interactive={true} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
