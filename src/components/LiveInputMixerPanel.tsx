"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Mic,
  MicOff,
  Circle,
  Square,
  Headphones,
  Trash2,
  Play,
  Pause,
  AlertTriangle,
  Activity,
} from "lucide-react";
import type { RecordingTake } from "@/types/studio";
import {
  LiveInputEngine,
  PitchStabilizer,
  type InputMeterState,
  type TunerReading,
} from "@/lib/audio/live-input-engine";
import {
  extractWaveformPeaks,
  type WaveformData,
} from "@/lib/audio/backing-engine";
import {
  deleteRecordingTake,
  listRecordingTakes,
  saveRecordingTake,
} from "@/lib/local-db";
import { WaveformCanvas } from "@/components/WaveformCanvas";

interface LiveInputMixerPanelProps {
  songId: string;
  backingWaveform: WaveformData | null;
  hasVocalStem: boolean;
  vocalStemBlob: Blob | null;
  getBackingOutputNode: () => Promise<GainNode | null>;
  onStartRecordingPlayback?: () => Promise<void>;
  onStopRecordingPlayback?: () => void;
  /** Optional main stage (Guitar + Lyrics) rendered between the compact Dual-Track header and bottom mixer controls */
  stageContent?: React.ReactNode;
}

export function LiveInputMixerPanel({
  songId,
  backingWaveform,
  hasVocalStem,
  vocalStemBlob,
  getBackingOutputNode,
  onStartRecordingPlayback,
  onStopRecordingPlayback,
  stageContent,
}: LiveInputMixerPanelProps) {
  const engineRef = useRef<LiveInputEngine | null>(null);
  const [armed, setArmed] = useState(false);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [meter, setMeter] = useState<InputMeterState>({
    peak: 0,
    rms: 0,
    gateOpen: false,
  });
  const [tuner, setTuner] = useState<TunerReading | null>(null);

  // Input Chain Controls (Gate OFF by default so quiet acoustic mics aren't muted)
  const [inputGain, setInputGain] = useState(1.6);
  const [gateEnabled, setGateEnabled] = useState(false);
  const [gateThresholdDb, setGateThresholdDb] = useState(-58);
  const [reverbMix, setReverbMix] = useState(0.08);
  const [monitorVol, setMonitorVol] = useState(0);
  const [latencyOffsetMs, setLatencyOffsetMs] = useState(0);
  const [activeMicLabel, setActiveMicLabel] = useState("");
  const lastWorkletMeterAtRef = useRef<number>(0);
  const tunerStabilizerRef = useRef<PitchStabilizer>(new PitchStabilizer());

  // Post-Take Self-Evaluation
  const [takes, setTakes] = useState<RecordingTake[]>([]);
  const [selectedTakeId, setSelectedTakeId] = useState<string | null>(null);
  const [reviewMode, setReviewMode] = useState<"master" | "dry" | "ab-vocal">("master");
  const [reviewPlaying, setReviewPlaying] = useState(false);
  const [reviewTimeMs, setReviewTimeMs] = useState(0);
  const [dryPeaks, setDryPeaks] = useState<Float32Array | null>(null);
  const reviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const reviewUrlRef = useRef<string | null>(null);

  useEffect(() => {
    const engine = new LiveInputEngine((m) => {
      lastWorkletMeterAtRef.current = performance.now();
      setMeter(m);
    });
    engineRef.current = engine;
    return () => {
      engine.disarm();
      engineRef.current = null;
    };
  }, []);

  // Load saved takes from IndexedDB
  useEffect(() => {
    let cancelled = false;
    listRecordingTakes(songId).then((list) => {
      if (!cancelled) {
        setTakes(list);
        if (list[0]) setSelectedTakeId(list[0].id);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [songId]);

  // Chromatic tuner + fallback meter polling when armed
  useEffect(() => {
    if (!armed) {
      tunerStabilizerRef.current.reset();
      setTuner(null);
      return;
    }
    const id = setInterval(() => {
      const eng = engineRef.current;
      if (!eng) return;
      const raw = eng.readTuner();
      setTuner(tunerStabilizerRef.current.update(raw));
      // Fallback meter via AnalyserNode if AudioWorklet didn't emit on iOS Safari
      if (performance.now() - lastWorkletMeterAtRef.current > 300) {
        const fb = eng.readAnalyserMeter();
        if (fb) setMeter(fb);
      }
    }, 65);
    return () => clearInterval(id);
  }, [armed]);

  // Sync input chain parameters
  useEffect(() => {
    engineRef.current?.setInputGain(inputGain);
  }, [inputGain]);

  useEffect(() => {
    engineRef.current?.setNoiseGate(gateEnabled, gateThresholdDb);
  }, [gateEnabled, gateThresholdDb]);

  useEffect(() => {
    engineRef.current?.setReverbMix(reverbMix);
  }, [reverbMix]);

  useEffect(() => {
    engineRef.current?.setMonitorVolume(monitorVol);
  }, [monitorVol]);

  // Decode selected take dry waveform for Dual Waveform comparison
  const selectedTake = takes.find((t) => t.id === selectedTakeId) ?? null;

  useEffect(() => {
    let cancelled = false;
    if (!selectedTake) {
      setDryPeaks(null);
      return;
    }
    extractWaveformPeaks(selectedTake.dryInputBlob, 600)
      .then((wf) => {
        if (!cancelled) setDryPeaks(wf.peaks);
      })
      .catch(() => {
        if (!cancelled) setDryPeaks(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTake]);

  const handleTogglePassthrough = async () => {
    setError(null);
    const engine = engineRef.current;
    if (!engine) return;

    if (monitorVol > 0 && armed) {
      setMonitorVol(0);
      engine.setMonitorVolume(0);
      return;
    }

    try {
      if (!armed) {
        await engine.arm();
        engine.setInputGain(inputGain);
        engine.setNoiseGate(gateEnabled, gateThresholdDb);
        engine.setReverbMix(reverbMix);
        setActiveMicLabel(engine.getActiveMicLabel());
        setArmed(true);
      }
      const nextVol = monitorVol > 0 ? monitorVol : 0.85;
      setMonitorVol(nextVol);
      engine.setMonitorVolume(nextVol);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "ไม่สามารถเปิด Passthrough ได้"
      );
    }
  };

  const handleToggleArm = async () => {
    setError(null);
    const engine = engineRef.current;
    if (!engine) return;
    if (armed) {
      engine.disarm();
      setArmed(false);
      setRecording(false);
    } else {
      try {
        await engine.arm();
        engine.setInputGain(inputGain);
        engine.setNoiseGate(gateEnabled, gateThresholdDb);
        engine.setReverbMix(reverbMix);
        engine.setMonitorVolume(monitorVol);
        setActiveMicLabel(engine.getActiveMicLabel());
        setArmed(true);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "ไม่สามารถเปิดไมค์/อินพุตได้"
        );
      }
    }
  };

  const handleToggleRecord = async () => {
    setError(null);
    const engine = engineRef.current;
    if (!engine) return;

    if (recording) {
      onStopRecordingPlayback?.();
      const result = await engine.stopDualRecording();
      setRecording(false);
      if (result) {
        const take: RecordingTake = {
          id: crypto.randomUUID(),
          songId,
          createdAt: Date.now(),
          durationMs: result.durationMs,
          latencyOffsetMs,
          masterMixBlob: result.masterMixBlob,
          dryInputBlob: result.dryInputBlob,
          label: `Take #${takes.length + 1}`,
        };
        await saveRecordingTake(take);
        setTakes((prev) => [take, ...prev]);
        setSelectedTakeId(take.id);
      }
    } else {
      try {
        if (!armed) {
          await handleToggleArm();
        }
        const backingOut = await getBackingOutputNode();
        await engine.startDualRecording(backingOut);
        setRecording(true);
        await onStartRecordingPlayback?.();
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "เริ่มอัดเสียงไม่สำเร็จ"
        );
      }
    }
  };

  const stopReviewAudio = () => {
    if (reviewAudioRef.current) {
      reviewAudioRef.current.pause();
      reviewAudioRef.current = null;
    }
    if (reviewUrlRef.current) {
      URL.revokeObjectURL(reviewUrlRef.current);
      reviewUrlRef.current = null;
    }
    setReviewPlaying(false);
  };

  useEffect(() => () => stopReviewAudio(), []);

  const handleToggleReviewPlay = () => {
    if (!selectedTake) return;
    if (reviewPlaying) {
      stopReviewAudio();
      return;
    }

    const blob =
      reviewMode === "dry"
        ? selectedTake.dryInputBlob
        : reviewMode === "ab-vocal" && vocalStemBlob
        ? vocalStemBlob
        : selectedTake.masterMixBlob;

    if (!blob || blob.size < 100) {
      setError("ไฟล์ที่อัดไม่มีข้อมูลเสียง (ลองตรวจสิทธิ์ไมค์หรือปิด Noise Gate แล้วอัดใหม่)");
      return;
    }

    setError(null);
    const url = URL.createObjectURL(blob);
    reviewUrlRef.current = url;
    const audio = new Audio();
    audio.preload = "auto";
    audio.src = url;
    audio.ontimeupdate = () => setReviewTimeMs(audio.currentTime * 1000);
    audio.onended = () => stopReviewAudio();
    audio.onerror = () => {
      setError("เบราว์เซอร์ไม่สามารถเล่นไฟล์เสียงที่อัดไว้ได้ (ลองสลับเป็น Master Mix หรืออัดใหม่)");
      stopReviewAudio();
    };
    reviewAudioRef.current = audio;
    setReviewPlaying(true);
    audio.play().catch((err) => {
      setError(
        err instanceof Error
          ? `เล่นเสียงที่อัดไม่สำเร็จ: ${err.message}`
          : "เล่นเสียงที่อัดไม่สำเร็จ"
      );
      stopReviewAudio();
    });
  };

  const handleDeleteTake = async (id: string) => {
    stopReviewAudio();
    await deleteRecordingTake(id);
    setTakes((prev) => {
      const next = prev.filter((t) => t.id !== id);
      if (selectedTakeId === id) setSelectedTakeId(next[0]?.id ?? null);
      return next;
    });
  };

  const meterPct = Math.min(100, Math.round(meter.peak * 140));
  const inTune = tuner !== null && Math.abs(tuner.cents) <= 6;

  return (
    <div className="space-y-2.5">
      {/* Compact Top Recording Bar (Mobile-friendly: stays ABOVE Guitar & Lyrics) */}
      <div className="studio-surface rounded-xl sm:rounded-2xl px-3 py-2.5 sm:px-4 sm:py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#1b1e24] text-rose-400">
              <Activity className="h-3.5 w-3.5" />
            </div>
            <div className="min-w-0">
              <h3 className="truncate text-xs sm:text-sm font-semibold text-stone-100">
                บันทึกเสียงกีตาร์ &amp; ไมค์ (Dual-Track)
              </h3>
              <p className="hidden sm:block text-[11px] text-zinc-400 truncate">
                บันทึกแยก 2 แทร็ก: Master Mix + เสียงกีตาร์ดิบ (Dry)
                {armed && activeMicLabel ? ` · ไมค์: ${activeMicLabel}` : ""}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleTogglePassthrough()}
              className={`cursor-pointer inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] sm:text-xs font-semibold transition-colors border ${
                armed && monitorVol > 0
                  ? "border-amber-400 bg-amber-500/20 text-amber-200"
                  : "border-white/10 bg-[#1b1e24] text-stone-200 hover:border-amber-400/50"
              }`}
              title="เปิดเสียงกีตาร์สด (Passthrough) ให้ได้ยินพร้อมกับเพลงที่เล่นอยู่"
            >
              <Headphones className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
              <span className="hidden xs:inline">Passthrough:</span> {armed && monitorVol > 0 ? "เปิด" : "ปิด"}
            </button>

            <button
              type="button"
              onClick={() => void handleToggleArm()}
              className={`cursor-pointer inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] sm:text-xs font-semibold transition-colors border ${
                armed
                  ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-300"
                  : "border-white/10 bg-[#1b1e24] text-stone-200 hover:border-white/25"
              }`}
            >
              {armed ? <Mic className="h-3 w-3 sm:h-3.5 sm:w-3.5" /> : <MicOff className="h-3 w-3 sm:h-3.5 sm:w-3.5" />}
              {armed ? "พร้อมรับเสียง" : "เปิดอินพุต"}
            </button>

            <button
              type="button"
              onClick={() => void handleToggleRecord()}
              className={`cursor-pointer inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-[11px] sm:text-xs font-semibold transition-colors ${
                recording
                  ? "bg-rose-500 text-white animate-pulse"
                  : "bg-rose-600 text-white hover:bg-rose-500"
              }`}
            >
              {recording ? (
                <Square className="h-3 w-3 fill-current" />
              ) : (
                <Circle className="h-3 w-3 fill-current" />
              )}
              {recording ? "หยุดอัด" : "เริ่มอัด"}
            </button>
          </div>
        </div>
        {error && (
          <div className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300">
            {error}
          </div>
        )}
      </div>

      {/* Main Guitar + Lyrics Stage injected right below the compact Record Bar */}
      {stageContent}

      {/* Detailed Mixer, Tuner, Latency & Takes moved BELOW the Guitar & Lyrics */}
      <div className="studio-surface rounded-2xl p-3.5 sm:p-5 space-y-4">
        {/* Hardware Latency Notice */}
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-200/90">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span>
            แนะนำใช้หูฟังมีสาย + อินเทอร์เฟซแบบสาย (TRRS / USB-C) — หลีกเลี่ยงหูฟัง Bluetooth ขณะอัดสด (ดีเลย์ ~150–250ms)
          </span>
        </div>

      {/* Meter + Built-in Chromatic Tuner */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {/* Input Meter + Gate */}
        <div className="rounded-xl border border-white/[0.07] bg-[#0e1013] p-3.5 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-stone-200">ระดับสัญญาณอินพุต</span>
            <span
              className={`font-mono text-[11px] ${
                meter.gateOpen ? "text-emerald-400" : "text-zinc-500"
              }`}
            >
              {meter.gateOpen ? "GATE OPEN" : "GATE CLOSED"}
            </span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#1b1e24]">
            <div
              className={`h-full transition-all duration-75 ${
                meterPct > 88
                  ? "bg-rose-500"
                  : meterPct > 65
                  ? "bg-amber-400"
                  : "bg-emerald-400"
              }`}
              style={{ width: `${meterPct}%` }}
            />
          </div>

          <div className="grid grid-cols-2 gap-3 pt-1 text-xs">
            <label className="space-y-1.5">
              <div className="flex justify-between text-zinc-400">
                <span>Gain</span>
                <span className="font-mono text-amber-400 tabular-nums">
                  {inputGain.toFixed(1)}x
                </span>
              </div>
              <input
                type="range"
                min={0.2}
                max={3}
                step={0.1}
                value={inputGain}
                onChange={(e) => setInputGain(parseFloat(e.target.value))}
                className="studio-range w-full"
              />
            </label>
            <label className="space-y-1.5">
              <div className="flex justify-between text-zinc-400">
                <span>Gate ({gateEnabled ? "ON" : "OFF"})</span>
                <span className="font-mono text-stone-300 tabular-nums">
                  {gateThresholdDb} dB
                </span>
              </div>
              <input
                type="range"
                min={-75}
                max={-20}
                step={1}
                value={gateThresholdDb}
                onChange={(e) => setGateThresholdDb(parseInt(e.target.value, 10))}
                className="studio-range w-full"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="space-y-1.5">
              <div className="flex justify-between text-zinc-400">
                <span>Reverb</span>
                <span className="font-mono text-stone-300 tabular-nums">
                  {Math.round(reverbMix * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={0.45}
                step={0.03}
                value={reverbMix}
                onChange={(e) => setReverbMix(parseFloat(e.target.value))}
                className="studio-range w-full"
              />
            </label>
            <label className="space-y-1.5">
              <div className="flex justify-between text-zinc-400">
                <span className="inline-flex items-center gap-1">
                  <Headphones className="h-3 w-3" /> Monitor
                </span>
                <span className="font-mono text-amber-400 tabular-nums">
                  {Math.round(monitorVol * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={monitorVol}
                onChange={(e) => setMonitorVol(parseFloat(e.target.value))}
                className="studio-range w-full"
              />
            </label>
          </div>
        </div>

        {/* Built-in Chromatic Tuner + Latency Slider */}
        <div className="rounded-xl border border-white/[0.07] bg-[#0e1013] p-3.5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-stone-200">Chromatic Tuner</span>
            <button
              type="button"
              onClick={() => setGateEnabled((v) => !v)}
              className="cursor-pointer text-[11px] text-zinc-400 hover:text-stone-200 underline underline-offset-2"
            >
              {gateEnabled ? "ปิด Noise Gate" : "เปิด Noise Gate"}
            </button>
          </div>

          <div className="flex items-center justify-between gap-3 py-1">
            <div
              className={`font-mono text-3xl font-bold w-16 text-center rounded-lg border py-1.5 tabular-nums ${
                inTune
                  ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-300"
                  : "border-white/10 bg-[#131519] text-amber-400"
              }`}
            >
              {tuner ? `${tuner.note}${tuner.octave}` : "--"}
            </div>
            <div className="flex-1 space-y-1.5">
              <div className="relative h-3 rounded-full bg-[#1b1e24] border border-white/[0.06]">
                <div className="absolute left-1/2 top-0 h-full w-0.5 -translate-x-1/2 bg-emerald-400/80" />
                {tuner && (
                  <div
                    className={`absolute top-0.5 h-2 w-2 -translate-x-1/2 rounded-full transition-all duration-75 ${
                      inTune ? "bg-emerald-400" : "bg-amber-400"
                    }`}
                    style={{
                      left: `${Math.max(5, Math.min(95, 50 + tuner.cents))}%`,
                    }}
                  />
                )}
              </div>
              <div className="flex justify-between font-mono text-[10px] text-zinc-500 tabular-nums">
                <span>-50¢</span>
                <span className="text-zinc-300">
                  {tuner
                    ? `${tuner.frequency.toFixed(1)} Hz (${tuner.cents > 0 ? "+" : ""}${tuner.cents}¢)`
                    : armed
                    ? "ดีดสายเปล่าเพื่อตั้งสาย"
                    : "กดเปิดอินพุตเพื่อใช้จูนเนอร์"}
                </span>
                <span>+50¢</span>
              </div>
            </div>
          </div>

          <label className="space-y-1.5 pt-2 border-t border-white/[0.07] text-xs">
            <div className="flex justify-between text-zinc-400">
              <span>ชดเชยดีเลย์ (Latency Offset)</span>
              <span className="font-mono text-amber-400 tabular-nums">
                {latencyOffsetMs > 0 ? "+" : ""}
                {latencyOffsetMs} ms
              </span>
            </div>
            <input
              type="range"
              min={-200}
              max={200}
              step={5}
              value={latencyOffsetMs}
              onChange={(e) => setLatencyOffsetMs(parseInt(e.target.value, 10))}
              className="studio-range w-full"
            />
          </label>
        </div>
      </div>

      {/* Post-Take Self-Evaluation */}
      {takes.length > 0 && (
        <div className="space-y-3 border-t border-white/[0.08] pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-stone-200">
              ฟังเทคที่อัดไว้ ({takes.length} เทค)
            </span>

            <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0e1013] p-1 font-mono text-[11px]">
              <button
                type="button"
                onClick={() => {
                  stopReviewAudio();
                  setReviewMode("master");
                }}
                className={`cursor-pointer rounded-md px-2.5 py-1 transition-colors ${
                  reviewMode === "master"
                    ? "bg-amber-500 text-zinc-950 font-semibold"
                    : "text-zinc-400 hover:text-stone-200"
                }`}
              >
                Master Mix
              </button>
              <button
                type="button"
                onClick={() => {
                  stopReviewAudio();
                  setReviewMode("dry");
                }}
                className={`cursor-pointer rounded-md px-2.5 py-1 transition-colors ${
                  reviewMode === "dry"
                    ? "bg-emerald-500 text-zinc-950 font-semibold"
                    : "text-zinc-400 hover:text-stone-200"
                }`}
              >
                Solo Dry
              </button>
              {hasVocalStem && (
                <button
                  type="button"
                  onClick={() => {
                    stopReviewAudio();
                    setReviewMode("ab-vocal");
                  }}
                  className={`cursor-pointer rounded-md px-2.5 py-1 transition-colors ${
                    reviewMode === "ab-vocal"
                      ? "bg-amber-500 text-zinc-950 font-semibold"
                      : "text-zinc-400 hover:text-stone-200"
                  }`}
                >
                  A/B Vocal
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedTakeId ?? ""}
              onChange={(e) => {
                stopReviewAudio();
                setSelectedTakeId(e.target.value);
              }}
              className="rounded-lg border border-white/10 bg-[#0e1013] px-3 py-2 font-mono text-xs text-stone-200 focus:border-amber-500 focus:outline-none"
            >
              {takes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label ?? "Take"} · {(t.durationMs / 1000).toFixed(1)}s (offset{" "}
                  {t.latencyOffsetMs}ms)
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleToggleReviewPlay}
              className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400 transition-colors"
            >
              {reviewPlaying ? (
                <Pause className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              {reviewPlaying ? "หยุดฟัง" : "ฟังเทคนี้"}
            </button>

            {selectedTake && (
              <button
                type="button"
                onClick={() => void handleDeleteTake(selectedTake.id)}
                className="cursor-pointer rounded-lg border border-rose-500/30 p-2 text-rose-400 hover:bg-rose-500/15 transition-colors"
                title="ลบเทคนี้"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <span>บน: Backing Track (Amber) · ล่าง: เสียงกีตาร์ดิบ (Emerald)</span>
            </div>
            <div className="overflow-hidden rounded-xl border border-white/[0.08]">
              <WaveformCanvas
                peaks={backingWaveform?.peaks ?? dryPeaks}
                secondaryPeaks={backingWaveform ? dryPeaks : null}
                durationMs={
                  selectedTake?.durationMs ||
                  (backingWaveform ? backingWaveform.durationSec * 1000 : 1000)
                }
                currentTimeMs={reviewTimeMs}
                height={96}
                label="Recorded take waveform"
              />
            </div>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
