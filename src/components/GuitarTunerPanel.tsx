"use client";

import React, { useEffect, useRef, useState } from "react";
import { Mic, MicOff, Volume2, CheckCircle2, Radio } from "lucide-react";
import {
  detectPitch,
  PitchStabilizer,
  type TunerReading,
} from "@/lib/audio/live-input-engine";
import { playGuitarString, unlockAudioContext } from "@/lib/audio/strum-synth";

interface GuitarStringTarget {
  stringIndex: number; // 0 = 6th low E .. 5 = 1st high e
  num: number;
  note: string;
  octave: number;
  freq: number;
}

const STANDARD_STRINGS: GuitarStringTarget[] = [
  { stringIndex: 0, num: 6, note: "E", octave: 2, freq: 82.41 },
  { stringIndex: 1, num: 5, note: "A", octave: 2, freq: 110.0 },
  { stringIndex: 2, num: 4, note: "D", octave: 3, freq: 146.83 },
  { stringIndex: 3, num: 3, note: "G", octave: 3, freq: 196.0 },
  { stringIndex: 4, num: 2, note: "B", octave: 3, freq: 246.94 },
  { stringIndex: 5, num: 1, note: "E", octave: 4, freq: 329.63 },
];

function findClosestString(freq: number): {
  target: GuitarStringTarget;
  centsOff: number;
} {
  let best = STANDARD_STRINGS[0];
  let bestAbsCents = Infinity;
  let signedCents = 0;

  for (const s of STANDARD_STRINGS) {
    const cents = Math.round(1200 * Math.log2(freq / s.freq));
    if (Math.abs(cents) < bestAbsCents) {
      bestAbsCents = Math.abs(cents);
      signedCents = cents;
      best = s;
    }
  }
  return { target: best, centsOff: signedCents };
}

export function GuitarTunerPanel() {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockedStringIdx, setLockedStringIdx] = useState<number | null>(null);
  const [reading, setReading] = useState<TunerReading | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [micLabel, setMicLabel] = useState("");
  const [tunedStrings, setTunedStrings] = useState<Set<number>>(new Set());

  const streamRef = useRef<MediaStream | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const silentGainRef = useRef<GainNode | null>(null);
  const bufRef = useRef<Float32Array<ArrayBuffer> | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stabilizerRef = useRef<PitchStabilizer>(new PitchStabilizer());

  const stopListening = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    sourceRef.current?.disconnect();
    analyserRef.current?.disconnect();
    silentGainRef.current?.disconnect();
    sourceRef.current = null;
    analyserRef.current = null;
    silentGainRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    stabilizerRef.current.reset();
    setListening(false);
    setReading(null);
    setMicLevel(0);
    setMicLabel("");
  };

  useEffect(() => () => stopListening(), []);

  const startListening = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("เบราว์เซอร์ไม่รองรับไมค์ (ต้องเปิดผ่าน localhost หรือ HTTPS)");
      return;
    }
    try {
      const ctx = await unlockAudioContext();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      streamRef.current = stream;
      setMicLabel(stream.getAudioTracks()[0]?.label || "Microphone");

      // CRITICAL for iPadOS / iOS Safari: resume AudioContext AFTER getUserMedia
      if (ctx.state !== "running") {
        await ctx.resume();
      }

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 4096;
      // Zero-gain path to destination forces WebKit/Safari to pull mic frames
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      source.connect(analyser);
      analyser.connect(silentGain);
      silentGain.connect(ctx.destination);

      sourceRef.current = source;
      analyserRef.current = analyser;
      silentGainRef.current = silentGain;
      bufRef.current = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      setListening(true);

      timerRef.current = setInterval(() => {
        if (!analyserRef.current || !bufRef.current) return;
        if (ctx.state === "suspended") {
          void ctx.resume();
        }
        analyserRef.current.getFloatTimeDomainData(bufRef.current);
        let peak = 0;
        for (let i = 0; i < bufRef.current.length; i++) {
          const a = Math.abs(bufRef.current[i]);
          if (a > peak) peak = a;
        }
        setMicLevel(Math.min(100, Math.round(peak * 220)));
        const rawPitch = detectPitch(bufRef.current, ctx.sampleRate);
        const stablePitch = stabilizerRef.current.update(rawPitch);
        setReading(stablePitch);
      }, 65);
    } catch (err) {
      setError(err instanceof Error ? err.message : "เปิดไมค์ไม่สำเร็จ");
    }
  };

  const activeEval = (() => {
    if (!reading) return null;
    if (lockedStringIdx !== null) {
      const target = STANDARD_STRINGS[lockedStringIdx];
      const centsOff = Math.round(1200 * Math.log2(reading.frequency / target.freq));
      return { target, centsOff };
    }
    return findClosestString(reading.frequency);
  })();

  const inTune = activeEval !== null && Math.abs(activeEval.centsOff) <= 5;
  const isFlat = activeEval !== null && activeEval.centsOff < -5;
  const isSharp = activeEval !== null && activeEval.centsOff > 5;

  useEffect(() => {
    if (inTune && activeEval) {
      setTunedStrings((prev) => {
        if (prev.has(activeEval.target.stringIndex)) return prev;
        const next = new Set(prev);
        next.add(activeEval.target.stringIndex);
        return next;
      });
    }
  }, [inTune, activeEval]);

  const clampedNeedlePct = activeEval
    ? Math.max(4, Math.min(96, 50 + (activeEval.centsOff / 50) * 46))
    : 50;

  return (
    <div className="studio-surface rounded-2xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#1b1e24] text-amber-400">
            <Radio className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-stone-100">
              ตั้งสายกีตาร์ไฟฟ้า (Standard E–A–D–G–B–E)
            </h3>
            <p className="text-xs text-zinc-400">
              เปิดไมค์แล้วดีดสายเปล่าทีละสาย หรือกดฟังเสียงอ้างอิง
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {lockedStringIdx !== null && (
            <button
              type="button"
              onClick={() => setLockedStringIdx(null)}
              className="cursor-pointer rounded-lg border border-white/10 bg-[#1b1e24] px-3 py-2 text-xs font-medium text-stone-200 hover:border-white/25 transition-colors"
            >
              ตรวจสายอัตโนมัติ
            </button>
          )}
          <button
            type="button"
            onClick={() => (listening ? stopListening() : void startListening())}
            className={`cursor-pointer inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
              listening
                ? "bg-rose-500 text-white hover:bg-rose-400"
                : "bg-amber-500 text-zinc-950 hover:bg-amber-400"
            }`}
          >
            {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            {listening ? "หยุดฟังไมค์" : "เปิดไมค์ตั้งสาย"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* 6 Guitar String Selector + Reference Tone Buttons */}
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {STANDARD_STRINGS.map((s) => {
          const isTarget =
            lockedStringIdx === s.stringIndex ||
            (lockedStringIdx === null && activeEval?.target.stringIndex === s.stringIndex);
          const isDone = tunedStrings.has(s.stringIndex);

          return (
            <div
              key={s.num}
              className={`rounded-xl border p-2.5 text-center transition-colors ${
                isTarget && inTune
                  ? "border-emerald-500/70 bg-emerald-500/15"
                  : isTarget
                  ? "border-amber-500/70 bg-amber-500/10"
                  : "border-white/[0.08] bg-[#0e1013] hover:border-white/20"
              }`}
            >
              <button
                type="button"
                onClick={() =>
                  setLockedStringIdx((prev) =>
                    prev === s.stringIndex ? null : s.stringIndex
                  )
                }
                className="cursor-pointer w-full space-y-0.5"
              >
                <div className="flex items-center justify-between font-mono text-[10px] text-zinc-500">
                  <span>สาย {s.num}</span>
                  {isDone && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                </div>
                <div className="font-mono text-2xl font-bold text-stone-100 leading-tight">
                  {s.note}
                  <span className="text-xs font-normal text-zinc-400">{s.octave}</span>
                </div>
                <div className="font-mono text-[10px] text-zinc-500 tabular-nums">
                  {s.freq.toFixed(1)} Hz
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  void playGuitarString(s.stringIndex, 0, 0, 0.85, {
                    tone: "electric",
                    effect: "clean",
                  })
                }
                className="cursor-pointer mt-2 inline-flex w-full items-center justify-center gap-1 rounded-md bg-[#1b1e24] py-1 text-[11px] font-medium text-zinc-300 hover:bg-[#232730] hover:text-amber-300 transition-colors"
                title="ฟังเสียงอ้างอิงสายนี้"
              >
                <Volume2 className="h-3 w-3" /> ฟังเสียง
              </button>
            </div>
          );
        })}
      </div>

      {listening && (
        <div className="flex items-center gap-3 rounded-lg border border-white/[0.06] bg-[#0e1013] px-3 py-1.5 text-[11px]">
          <span className="text-zinc-400 truncate max-w-[220px]">
            ไมค์: <span className="text-stone-200">{micLabel || "Active"}</span>
          </span>
          <div className="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full bg-emerald-400 transition-all duration-75"
              style={{ width: `${micLevel}%` }}
            />
          </div>
          <span className="font-mono text-zinc-400 tabular-nums w-9 text-right">
            {micLevel}%
          </span>
        </div>
      )}

      {/* Precision Cent Gauge & Guidance */}
      <div className="rounded-xl border border-white/[0.07] bg-[#0e1013] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-baseline gap-3">
            <span
              className={`font-mono text-4xl font-bold tabular-nums ${
                inTune
                  ? "text-emerald-400"
                  : activeEval
                  ? "text-amber-400"
                  : "text-zinc-600"
              }`}
            >
              {activeEval
                ? `${activeEval.target.note}${activeEval.target.octave}`
                : "--"}
            </span>
            <span className="font-mono text-xs text-zinc-400 tabular-nums">
              {reading
                ? `${reading.frequency.toFixed(1)} Hz (${reading.note}${reading.octave})`
                : listening
                ? "กำลังฟัง... ดีดสายเปล่าทีละสาย"
                : "กดปุ่ม 'เปิดไมค์ตั้งสาย' เพื่อเริ่ม"}
            </span>
          </div>

          <div
            className={`rounded-full px-3 py-1 font-mono text-xs font-semibold ${
              inTune
                ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                : isFlat
                ? "bg-amber-500/15 text-amber-300 border border-amber-500/40"
                : isSharp
                ? "bg-rose-500/15 text-rose-300 border border-rose-500/40"
                : "bg-[#1b1e24] text-zinc-400"
            }`}
          >
            {inTune
              ? "ตรงคีย์แล้ว"
              : isFlat
              ? `ต่ำไป (${activeEval?.centsOff}¢) · หมุนขึ้น`
              : isSharp
              ? `สูงไป (+${activeEval?.centsOff}¢) · หมุนลง`
              : "รอสัญญาณสายกีตาร์"}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="relative h-5 rounded-full bg-[#181b21] border border-white/[0.08] overflow-hidden">
            <div className="absolute left-1/2 top-0 h-full w-7 -translate-x-1/2 bg-emerald-500/20 border-x border-emerald-500/40" />
            <div className="absolute left-1/2 top-0 h-full w-0.5 -translate-x-1/2 bg-emerald-400" />
            {activeEval && (
              <div
                className={`absolute top-0.5 h-4 w-3 -translate-x-1/2 rounded-full transition-all duration-75 ${
                  inTune ? "bg-emerald-400" : "bg-amber-400"
                }`}
                style={{ left: `${clampedNeedlePct}%` }}
              />
            )}
          </div>
          <div className="flex justify-between font-mono text-[10px] text-zinc-500 tabular-nums">
            <span>-50¢ ต่ำ</span>
            <span className="text-emerald-400">0¢ ตรง</span>
            <span>+50¢ สูง</span>
          </div>
        </div>
      </div>
    </div>
  );
}
