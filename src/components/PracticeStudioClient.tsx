"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  Play,
  Pause,
  RotateCcw,
  Repeat,
  Volume2,
  VolumeX,
  Guitar,
  Mic2,
  Sliders,
  Radio,
  Sparkles,
  Loader2,
} from "lucide-react";
import type { ChordEvent, ParsedLine, Song, StrumPatternId, TrackMode } from "@/types/studio";
import { parseChordSheet } from "@/lib/chord-parser";
import { getSoloTrackForSong } from "@/lib/tab-presets";
import {
  findAnchorFingers,
  getChordDefinition,
  simplifyChordName,
  transposeChord,
} from "@/lib/chord-db";
import {
  FINGERPICK_PATTERNS,
  getStrumPattern,
  pickStepLabel,
  STRUM_PATTERNS,
  strokeSymbol,
  type FingerpickPatternId,
  type PickStep,
  type StrumStroke,
} from "@/lib/strum-patterns";
import { saveBackingTrack, updateSong } from "@/lib/local-db";
import { parseMusicXmlScore, type XmlTabTrack } from "@/lib/musicxml-parser";
import { parseMidiFile } from "@/lib/audio/midi-parser";
import { BandScorePlayer } from "@/lib/audio/band-synth";
import type { TabEvent } from "@/types/studio";
import { resolveSongMedia, updateCloudSong } from "@/lib/cloud-songs";
import { useAuth } from "@/lib/auth-context";
import { withBasePath } from "@/lib/asset-path";
import {
  BackingAudioEngine,
  extractWaveformPeaks,
  type WaveformData,
} from "@/lib/audio/backing-engine";
import {
  playChuckMute,
  playGuitarString,
  playMetronomeClick,
  pluckFingerpickStep,
  preloadGuitarSamples,
  strumChord,
  unlockAudioContext,
  type GuitarEffect,
  type GuitarTone,
} from "@/lib/audio/strum-synth";
import { BlueprintChordGuide } from "@/components/BlueprintChordGuide";
import { AboutGuideModal } from "@/components/AboutGuideModal";
import { AppFooter } from "@/components/AppFooter";
import {
  HorizontalGuitarStage,
  TAB_PX_PER_MS,
} from "@/components/HorizontalGuitarStage";
import { LiveInputMixerPanel } from "@/components/LiveInputMixerPanel";
import { GuitarTunerPanel } from "@/components/GuitarTunerPanel";

interface PracticeStudioClientProps {
  song: Song;
}

function formatTime(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function PracticeStudioClient({ song }: PracticeStudioClientProps) {
  const { user } = useAuth();
  const persistSongPatch = useCallback(
    async (patch: Partial<Song>) => {
      if (user) {
        await updateCloudSong(user.uid, song.id, patch).catch(() => undefined);
      } else {
        await updateSong(song.id, patch).catch(() => undefined);
      }
    },
    [user, song.id]
  );

  const [drawer, setDrawer] = useState<"none" | "chords" | "tuner" | "rec" | "synth">("none");

  const [isPlaying, setIsPlaying] = useState(false);
  const [startingAudio, setStartingAudio] = useState(false);
  const [mediaLoaded, setMediaLoaded] = useState(false);
  const [durationMs, setDurationMs] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1.0);

  // Discrete React state (updates ONLY when chord/beat/line actually changes — ZERO 60fps or 1Hz stutter!)
  const [activeEventIdx, setActiveEventIdx] = useState(0);
  const [currentStepIdx, setCurrentStepIdx] = useState(0);
  const [showNextGhost, setShowNextGhost] = useState(false);

  // Right Control Rail / Audio Mix state
  const [trackMode, setTrackMode] = useState<TrackMode>("chord");
  const [activeTabIdx, setActiveTabIdx] = useState(-1);
  // Audio source mode: "backing" = MP3 only, "guide" = Synth only (MP3 muted), "mix" = MP3 + Synth together
  const [audioMixMode, setAudioMixMode] = useState<"backing" | "guide" | "mix">("backing");
  const audioMixModeRef = useRef(audioMixMode);
  audioMixModeRef.current = audioMixMode;
  const synthEnabled = audioMixMode !== "backing";
  const [backingVolume, setBackingVolume] = useState(0.9);
  const [guitarTone, setGuitarTone] = useState<GuitarTone>("acoustic");
  const [guitarEffects, setGuitarEffects] = useState<GuitarEffect[]>([]);
  const [synthVolume, setSynthVolume] = useState(0.85);
  const [playTechnique, setPlayTechnique] = useState<"strum" | "pick">("strum");
  const [strumSubdivision, setStrumSubdivision] = useState<1 | 2>(1);
  const [countInEnabled, setCountInEnabled] = useState(false);
  const [countInBeat, setCountInBeat] = useState<number | null>(null);
  const countInTimerRef = useRef<number | null>(null);
  const [metronomeEnabled, setMetronomeEnabled] = useState(false);
  const [simplifyChords, setSimplifyChords] = useState(false);
  const [showSubLyrics, setShowSubLyrics] = useState(true);
  const [showStrumGuide, setShowStrumGuide] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("guitar-studio-show-strum-guide") === "1";
  });
  const toggleStrumGuide = useCallback(() => {
    setShowStrumGuide((prev) => {
      const next = !prev;
      if (typeof window !== "undefined") {
        window.localStorage.setItem("guitar-studio-show-strum-guide", next ? "1" : "0");
      }
      if (!next) {
        setSweepState((s) => ({ dir: null, key: s.key }));
      }
      return next;
    });
  }, []);
  const [fingerpickPatternId, setFingerpickPatternId] =
    useState<FingerpickPatternId>("pick-basic");
  const [customPickSteps, setCustomPickSteps] = useState<PickStep[] | null>(null);
  const [strumPatternId, setStrumPatternId] = useState<StrumPatternId>(
    (song.strumPattern as StrumPatternId) || "pop"
  );
  const [sectionStrums, setSectionStrums] = useState<Record<string, StrumPatternId>>(
    song.sectionStrums ?? {}
  );
  const [customSteps, setCustomSteps] = useState<StrumStroke[] | null>(null);
  const [transpose, setTranspose] = useState(song.transpose);

  // Backing track / stems / MusicXML full-band score
  const [vocalCut, setVocalCut] = useState(0);
  const [vocalStemMix, setVocalStemMix] = useState(0);
  const [hasLocalBacking, setHasLocalBacking] = useState(false);
  const [cloudMediaStatus, setCloudMediaStatus] = useState<string | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [vocalStemBlob, setVocalStemBlob] = useState<Blob | null>(null);
  const [waveform, setWaveform] = useState<WaveformData | null>(null);
  const [xmlSoloTabEvents, setXmlSoloTabEvents] = useState<TabEvent[] | null>(null);
  const [xmlTabTracks, setXmlTabTracks] = useState<XmlTabTrack[]>([]);
  const [selectedTabPartId, setSelectedTabPartId] = useState<string>("");
  const [hasBandScore, setHasBandScore] = useState(false);
  const [bandSourceLabel, setBandSourceLabel] = useState<"MIDI" | "MusicXML" | "">("");
  const [bandEngineStatus, setBandEngineStatus] = useState<{
    mode: "idle" | "sf2" | "smplr";
    detail: string;
  }>({ mode: "idle", detail: "" });
  const [bandTracks, setBandTracks] = useState<
    Array<{ trackId: string; name: string; role: string; noteCount: number }>
  >([]);
  const [mutedTracks, setMutedTracks] = useState<Record<string, boolean>>({});
  const [soloTrackId, setSoloTrackId] = useState<string | null>(null);
  // Start offset (ms) aligning MIDI/MusicXML score (which starts at 0ms) to MP3 intro silence
  const [scoreOffsetMs, setScoreOffsetMs] = useState<number>(() => {
    if (typeof window === "undefined") return 0;
    const saved = window.localStorage.getItem(`guitar-studio-score-offset-${song.id}`);
    const parsedNum = saved ? parseInt(saved, 10) : 0;
    return Number.isFinite(parsedNum) ? parsedNum : 0;
  });
  const scoreOffsetMsRef = useRef(scoreOffsetMs);
  scoreOffsetMsRef.current = scoreOffsetMs;
  const bandPlayerRef = useRef<BandScorePlayer | null>(null);

  const updateScoreOffsetMs = useCallback(
    (nextMs: number) => {
      const rounded = Math.round(nextMs);
      setScoreOffsetMs(rounded);
      scoreOffsetMsRef.current = rounded;
      if (typeof window !== "undefined") {
        window.localStorage.setItem(`guitar-studio-score-offset-${song.id}`, String(rounded));
      }
      bandPlayerRef.current?.syncClock(currentMsRef.current - rounded);
    },
    [song.id]
  );

  // A-B Loop
  const [loopStartMs, setLoopStartMs] = useState<number | null>(null);
  const [loopEndMs, setLoopEndMs] = useState<number | null>(null);
  const [loopSelectMode, setLoopSelectMode] = useState<"idle" | "pick-a" | "pick-b">("idle");

  // Strum visuals
  const [sweepState, setSweepState] = useState<{
    dir: "down" | "up" | "mute" | null;
    key: number;
  }>({ dir: null, key: 0 });
  const [lastPluckedString, setLastPluckedString] = useState<number | null>(null);

  // Direct DOM refs for butter-smooth 60fps scrubber, clock, TAB highway & lyric sweep without React re-renders
  const currentMsRef = useRef(0);
  const scrubberRef = useRef<HTMLInputElement | null>(null);
  const timeDisplayRef = useRef<HTMLSpanElement | null>(null);
  const tabTrackRef = useRef<HTMLDivElement | null>(null);
  const activeSweepSpanRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const activeLineContainerRef = useRef<HTMLDivElement | null>(null);

  const engineRef = useRef<BackingAudioEngine | null>(null);
  const virtualRafRef = useRef<number | null>(null);
  const virtualStartRef = useRef(0);
  const virtualBaseMsRef = useRef(0);
  const lastGlobalStepRef = useRef(-1);
  const lastEventIdxRef = useRef(0);
  const lastTabIdxRef = useRef(-1);
  const lastSecRef = useRef(0);
  const lastGhostRef = useRef(false);

  const parsed = useMemo(
    () => parseChordSheet(song.rawChordText, song.bpm, song.chordEvents),
    [song.rawChordText, song.bpm, song.chordEvents]
  );

  const soloTabEvents = useMemo(() => {
    if (xmlTabTracks.length > 0) {
      const picked =
        xmlTabTracks.find((t) => t.partId === selectedTabPartId) ?? xmlTabTracks[0];
      if (picked && picked.events.length > 0) return picked.events;
    }
    return xmlSoloTabEvents && xmlSoloTabEvents.length > 0
      ? xmlSoloTabEvents
      : getSoloTrackForSong(song.title, song.bpm);
  }, [xmlTabTracks, selectedTabPartId, xmlSoloTabEvents, song.title, song.bpm]);

  const events = parsed.chordEvents;
  const msPerMeasure = (60000 / Math.max(40, song.bpm)) * 4;
  const msPerEighth = msPerMeasure / 8;

  const lyricLines = useMemo(() => {
    const result: Array<{ line: ParsedLine; sectionLabel?: string }> = [];
    let currentSection: string | undefined;
    for (const line of parsed.lines) {
      if (line.isSectionHeader) {
        currentSection = line.sectionLabel;
        continue;
      }
      result.push({ line, sectionLabel: currentSection });
    }
    return result;
  }, [parsed.lines]);

  const lineToSection = useMemo(() => {
    const map = new Map<number, string>();
    let sec = "";
    for (const line of parsed.lines) {
      if (line.isSectionHeader && line.sectionLabel) {
        sec = line.sectionLabel.trim();
      } else if (sec) {
        map.set(line.lineIndex, sec);
      }
    }
    return map;
  }, [parsed.lines]);

  const activeSectionLabel = useMemo(() => {
    const ev = events[activeEventIdx];
    return ev ? lineToSection.get(ev.lineIndex) ?? "" : "";
  }, [events, activeEventIdx, lineToSection]);

  const effectiveSectionPatternId: StrumPatternId = useMemo(() => {
    if (activeSectionLabel && sectionStrums[activeSectionLabel]) {
      return sectionStrums[activeSectionLabel];
    }
    return strumPatternId;
  }, [activeSectionLabel, sectionStrums, strumPatternId]);

  const strumPattern = useMemo(
    () => getStrumPattern(effectiveSectionPatternId),
    [effectiveSectionPatternId]
  );

  const activeSteps: StrumStroke[] = useMemo(
    () => customSteps ?? [...strumPattern.steps],
    [customSteps, strumPattern.steps]
  );

  const activePickSteps: PickStep[] = useMemo(
    () => customPickSteps ?? [...FINGERPICK_PATTERNS[fingerpickPatternId].steps],
    [customPickSteps, fingerpickPatternId]
  );

  const handleCycleBeatStep = (idx: number) => {
    const order: StrumStroke[] = ["D", "U", "M", "-"];
    const base = customSteps ? [...customSteps] : [...strumPattern.steps];
    const curIdx = order.indexOf(base[idx]);
    base[idx] = order[(curIdx + 1) % order.length];
    setCustomSteps(base);
  };

  const handleCyclePickStep = (idx: number) => {
    const order: PickStep[] = ["B", "3", "2", "1", "P", "-"];
    const base = customPickSteps
      ? [...customPickSteps]
      : [...FINGERPICK_PATTERNS[fingerpickPatternId].steps];
    const curIdx = order.indexOf(base[idx]);
    base[idx] = order[(curIdx + 1) % order.length];
    setCustomPickSteps(base);
  };

  const lineTimings = useMemo(() => {
    const map = new Map<number, { startMs: number; endMs: number }>();
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      const next = events[i + 1];
      const existing = map.get(ev.lineIndex);
      const segEnd = next ? next.timestampMs : ev.timestampMs + msPerMeasure;
      if (!existing) {
        map.set(ev.lineIndex, { startMs: ev.timestampMs, endMs: segEnd });
      } else {
        existing.endMs = Math.max(existing.endMs, segEnd);
      }
    }
    return map;
  }, [events, msPerMeasure]);

  // Ref for latest synth settings so the 60fps tick never needs to tear down the engine
  const synthConfigRef = useRef({
    enabled: synthEnabled,
    tone: guitarTone,
    effects: guitarEffects,
    volume: synthVolume,
    transpose,
    steps: activeSteps,
    customSteps,
    sectionStrums,
    fallbackPatternId: strumPatternId,
    playTechnique,
    strumSubdivision,
    metronomeEnabled,
    simplifyChords,
    showStrumGuide,
    pickSteps: activePickSteps,
    trackMode,
  });
  synthConfigRef.current = {
    enabled: synthEnabled,
    tone: guitarTone,
    effects: guitarEffects,
    volume: synthVolume,
    transpose,
    steps: activeSteps,
    customSteps,
    sectionStrums,
    fallbackPatternId: strumPatternId,
    playTechnique,
    strumSubdivision,
    metronomeEnabled,
    simplifyChords,
    showStrumGuide,
    pickSteps: activePickSteps,
    trackMode,
  };

  // High-frequency 60fps tick handler: mutates DOM directly for sweep & scrubber,
  // and ONLY calls React setState when a discrete event (chord/beat/second) changes!
  const handleTickMs = useCallback(
    (ms: number, triggerAudio: boolean) => {
      currentMsRef.current = ms;

      // 1. Update scrubber & continuous 60fps Solo TAB highway smoothly via DOM refs
      const scoreMs = ms - scoreOffsetMsRef.current;
      if (scrubberRef.current) {
        scrubberRef.current.value = String(Math.round(ms));
      }
      if (tabTrackRef.current) {
        tabTrackRef.current.style.transform = `translate3d(${(-Math.max(0, scoreMs) * TAB_PX_PER_MS).toFixed(1)}px, 0, 0)`;
      }
      if (triggerAudio && hasBandScoreRef.current && audioMixModeRef.current === "mix") {
        // Only slave BandScorePlayer to MP3 clock in Mix mode; in Guide-only mode SF2 IS the Master Clock!
        bandPlayerRef.current?.syncClock(scoreMs);
      }

      // 2. Update displayed second directly via DOM ref (zero React re-renders!)
      const sec = Math.floor(ms / 1000);
      if (sec !== lastSecRef.current) {
        lastSecRef.current = sec;
        if (timeDisplayRef.current) {
          timeDisplayRef.current.textContent = formatTime(sec * 1000);
        }
      }

      // 3. Find active chord event index
      let evIdx = 0;
      for (let i = 0; i < events.length; i++) {
        if (ms >= events[i].timestampMs) evIdx = i;
        else break;
      }
      if (evIdx !== lastEventIdxRef.current) {
        lastEventIdxRef.current = evIdx;
        setActiveEventIdx(evIdx);
      }

      // 3b. Track active Solo/TAB event index (aligned with scoreOffsetMs)
      if (soloTabEvents.length > 0) {
        let tIdx = -1;
        for (let i = 0; i < soloTabEvents.length; i++) {
          if (scoreMs >= soloTabEvents[i].timestampMs) tIdx = i;
          else break;
        }
        // Expire solo event if more than 2.5s past its timestamp
        if (tIdx >= 0 && scoreMs - soloTabEvents[tIdx].timestampMs > 2500) {
          tIdx = -1;
        }
        if (tIdx !== lastTabIdxRef.current) {
          lastTabIdxRef.current = tIdx;
          setActiveTabIdx(tIdx);
          if (
            triggerAudio &&
            tIdx >= 0 &&
            synthConfigRef.current.enabled &&
            !hasBandScoreRef.current &&
            synthConfigRef.current.trackMode !== "chord"
          ) {
            const cfg = synthConfigRef.current;
            for (const n of soloTabEvents[tIdx].notes) {
              void playGuitarString(n.stringIndex, n.fret, 0, 0.8, {
                tone: cfg.tone,
                effects: cfg.effects,
                volume: cfg.volume,
              });
            }
          }
        }
      }

      // 4. Ghost preview boolean (1 measure ahead of next chord)
      const nextEv = events[evIdx + 1];
      const ghost =
        Boolean(nextEv) &&
        nextEv.timestampMs - ms <= msPerMeasure &&
        nextEv.timestampMs - ms >= 0;
      if (ghost !== lastGhostRef.current) {
        lastGhostRef.current = ghost;
        setShowNextGhost(ghost);
      }

      // 5. Update 60fps lyric highlight sweep sequentially across segments (skip redundant DOM writes)
      const curEv = events[evIdx];
      if (curEv) {
        const timing = lineTimings.get(curEv.lineIndex);
        const rawSpans = activeSweepSpanRefs.current;
        if (timing && rawSpans.length > 0) {
          const linePct =
            ms >= timing.endMs
              ? 1
              : ms <= timing.startMs
              ? 0
              : (ms - timing.startMs) / Math.max(1, timing.endMs - timing.startMs);

          let totalWeight = 0;
          for (let i = 0; i < rawSpans.length; i++) {
            const el = rawSpans[i];
            if (!el) continue;
            const cached = Number(el.dataset.w);
            const w = cached > 0 ? cached : Math.max(1, (el.textContent ?? "").trim().length);
            if (!cached) el.dataset.w = String(w);
            totalWeight += w;
          }

          if (totalWeight > 0) {
            let acc = 0;
            for (let i = 0; i < rawSpans.length; i++) {
              const el = rawSpans[i];
              if (!el) continue;
              const w = Number(el.dataset.w) || 1;
              const segStart = acc / totalWeight;
              acc += w;
              const segEnd = acc / totalWeight;
              const segPct =
                linePct >= segEnd
                  ? 100
                  : linePct <= segStart
                  ? 0
                  : ((linePct - segStart) / Math.max(0.0001, segEnd - segStart)) * 100;
              const rounded = Math.round(segPct * 2) / 2; // 0.5% precision avoids needless repaints
              const prevPct = el.dataset.p;
              if (prevPct !== String(rounded)) {
                el.dataset.p = String(rounded);
                el.style.backgroundImage = `linear-gradient(90deg, #fbbf24 0%, #fbbf24 ${rounded}%, #f5f5f4 ${rounded}%, #f5f5f4 100%)`;
              }
            }
          }
        }
      }

      // 6. Bar-locked rhythmic subdivision: computes real musical bar count (0.5 / 1 / 2 / 4 bars)
      // inside each chord span so 2-bar chords loop the pattern twice cleanly & 2x mode gives crisp 16th-note groove!
      if (curEv) {
        const cfg = synthConfigRef.current;
        const elapsedInChord = Math.max(0, ms - curEv.timestampMs);
        const chordDur = nextEv ? Math.max(400, nextEv.timestampMs - curEv.timestampMs) : msPerMeasure;
        const estimatedBars = Math.max(
          0.5,
          Math.min(4, Math.round((chordDur / Math.max(1000, msPerMeasure)) * 2) / 2)
        );
        const stepMs = chordDur / (estimatedBars * 8 * cfg.strumSubdivision);
        const localStep = Math.floor(elapsedInChord / Math.max(65, stepMs));
        const uniqueStepKey = evIdx * 1000 + localStep;
        if (uniqueStepKey !== lastGlobalStepRef.current) {
          lastGlobalStepRef.current = uniqueStepKey;
          const stepIdx = ((localStep % 8) + 8) % 8;
          if (cfg.showStrumGuide) {
            setCurrentStepIdx(stepIdx);
          }

          if (triggerAudio) {
            // Optional Metronome click on quarter-note beats (steps 0, 2, 4, 6; accented on Beat 1)
            if (cfg.metronomeEnabled && stepIdx % 2 === 0) {
              void playMetronomeClick(stepIdx === 0, 0.7);
            }

            const soloActiveNow =
              cfg.trackMode === "solo" ||
              (cfg.trackMode === "auto" && lastTabIdxRef.current >= 0);

            if (cfg.playTechnique === "pick") {
              const pStep = cfg.pickSteps[stepIdx] ?? "-";
              if (cfg.showStrumGuide) {
                setSweepState((prev) => ({ dir: null, key: prev.key }));
              }
              if (pStep !== "-" && !soloActiveNow) {
                const chordName = transposeChord(curEv.chord, cfg.transpose);
                const def = getChordDefinition(chordName);
                const accent = stepIdx === 0 ? 1.0 : stepIdx === 4 ? 0.88 : 0.72;
                if (cfg.enabled && !hasBandScoreRef.current) {
                  void pluckFingerpickStep(def, pStep, {
                    tone: cfg.tone,
                    effects: cfg.effects,
                    volume: cfg.volume,
                    accent,
                  }).then((plucked) => {
                    if (plucked !== null && cfg.showStrumGuide) setLastPluckedString(plucked);
                  });
                } else if (cfg.showStrumGuide) {
                  const bassIdx = def.frets.findIndex((f) => f >= 0);
                  const visIdx =
                    pStep === "B"
                      ? bassIdx >= 0
                        ? bassIdx
                        : 0
                      : pStep === "3"
                      ? 3
                      : pStep === "2"
                      ? 4
                      : 5;
                  setLastPluckedString(visIdx);
                }
              }
            } else {
              const secLabel = lineToSection.get(curEv.lineIndex);
              const secPatId =
                secLabel && cfg.sectionStrums[secLabel]
                  ? cfg.sectionStrums[secLabel]
                  : cfg.fallbackPatternId;
              const beatSteps = cfg.customSteps ?? getStrumPattern(secPatId).steps;
              const stroke = beatSteps[stepIdx];
              if (stroke === "D" || stroke === "U") {
                const dir = stroke === "D" ? "down" : "up";
                if (cfg.showStrumGuide) {
                  setSweepState((prev) => ({ dir, key: prev.key + 1 }));
                }
                if (cfg.enabled && !soloActiveNow && !hasBandScoreRef.current) {
                  const chordName = transposeChord(curEv.chord, cfg.transpose);
                  const def = getChordDefinition(chordName);
                  // Musical MIDI accent: Beat 1 strongest (1.0), Beat 3 medium (0.88), Beat 2/4 (0.76), Upstrokes light (0.65)
                  const accent =
                    stepIdx === 0
                      ? 1.0
                      : stepIdx === 4
                      ? 0.88
                      : stroke === "D"
                      ? 0.76
                      : 0.65;
                  void strumChord(def, dir, undefined, {
                    tone: cfg.tone,
                    effects: cfg.effects,
                    volume: cfg.volume,
                    accent,
                    chokePrevious: localStep === 0,
                  });
                }
              } else if (stroke === "M") {
                // Chuck / Mute stroke ("ตบสายหยุดเสียง" — chokes ringing strings!)
                if (cfg.showStrumGuide) {
                  setSweepState((prev) => ({ dir: "mute", key: prev.key + 1 }));
                }
                if (cfg.enabled && !soloActiveNow && !hasBandScoreRef.current) {
                  void playChuckMute({
                    tone: cfg.tone,
                    effects: cfg.effects,
                    volume: cfg.volume,
                  });
                }
              } else if (cfg.showStrumGuide) {
                // Rest beat: dim the up/down indicator instead of leaving the previous arrow stuck lit
                setSweepState((prev) => ({ dir: null, key: prev.key }));
              }
            }
          }
        }
      }
    },
    [events, soloTabEvents, lineTimings, lineToSection, msPerMeasure, msPerEighth]
  );

  const hasBandScoreRef = useRef(false);
  hasBandScoreRef.current = hasBandScore;

  // Keep a ref to latest handleTickMs for BackingAudioEngine callback
  const tickRef = useRef(handleTickMs);
  tickRef.current = handleTickMs;

  useEffect(() => {
    const engine = new BackingAudioEngine({
      onTimeUpdate: (ms) => tickRef.current(ms, true),
      onEnded: () => setIsPlaying(false),
    });
    engineRef.current = engine;

    let cancelled = false;
    resolveSongMedia(song, (msg) => {
      if (!cancelled) setCloudMediaStatus(msg);
    }).then(async (asset) => {
      if (cancelled) return;
      if (asset?.syncMeta) {
        if (
          typeof asset.syncMeta.scoreOffsetMs === "number" &&
          Number.isFinite(asset.syncMeta.scoreOffsetMs)
        ) {
          const rounded = Math.round(asset.syncMeta.scoreOffsetMs);
          setScoreOffsetMs(rounded);
          scoreOffsetMsRef.current = rounded;
        }
        if (asset.syncMeta.strumPattern) {
          setStrumPatternId(asset.syncMeta.strumPattern as StrumPatternId);
        }
        if (asset.syncMeta.sectionStrums && Object.keys(asset.syncMeta.sectionStrums).length > 0) {
          setSectionStrums(asset.syncMeta.sectionStrums);
        }
      }
      let backingBlob = asset?.backingTrackBlob ?? null;

      if (!backingBlob && song.title.includes("แพ้ทาง")) {
        try {
          const res = await fetch(withBasePath("/dev-audio/pae-tang.mp3"));
          if (res.ok) {
            const fetched = await res.blob();
            await saveBackingTrack(song.id, fetched, "แพ้ทาง - LABANOON.mp3", "audio/mpeg");
            backingBlob = fetched;
          }
        } catch {
          // ignore
        }
      }

      if (cancelled) return;
      if (backingBlob) {
        setHasLocalBacking(true);
        setAudioMixMode("backing"); // MP3 is loaded -> play backing by default
        const dur = await engine.loadBackingBlob(backingBlob);
        if (!cancelled && dur > 0) setDurationMs(dur);
        try {
          const wf = await extractWaveformPeaks(backingBlob, 600);
          if (!cancelled) {
            setWaveform(wf);
            if (dur <= 0) setDurationMs(wf.durationSec * 1000);
          }
        } catch {
          // ignore
        }
      } else {
        setAudioMixMode("guide"); // No MP3 -> guide synth only
        const lastEv = parsed.chordEvents[parsed.chordEvents.length - 1];
        const fallbackDur = lastEv
          ? lastEv.timestampMs + (60000 / Math.max(40, song.bpm)) * 6
          : 60000;
        setDurationMs(fallbackDur);
      }

      if (asset?.vocalStemBlob) {
        setVocalStemBlob(asset.vocalStemBlob);
        await engine.loadVocalStemBlob(asset.vocalStemBlob);
      }

      let loadedBandFromMidi = false;
      if (asset?.midiBlob) {
        try {
          const midiBuf = await asset.midiBlob.arrayBuffer();
          const midiScore = parseMidiFile(midiBuf);
          if (!cancelled && midiScore.notes.length > 0) {
            const bp = new BandScorePlayer();
            bp.setStatusListener((st) => {
              if (!cancelled) setBandEngineStatus(st);
            });
            bp.setNotes(midiScore.notes, true);
            const trackChMap: Record<string, number[]> = {};
            for (const t of midiScore.tracks) trackChMap[t.trackId] = t.channels;
            bp.setMidiBinary(midiBuf, trackChMap);
            bandPlayerRef.current = bp;
            void bp.preload();
            loadedBandFromMidi = true;
            setHasBandScore(true);
            setBandSourceLabel("MIDI");
            setBandTracks(
              midiScore.tracks.map((t) => ({
                trackId: t.trackId,
                name: t.name,
                role: t.role,
                noteCount: t.noteCount,
              }))
            );
            // Default mute vocals/other so backing sounds clean
            const initMuted: Record<string, boolean> = {};
            for (const t of midiScore.tracks) {
              if (t.role === "vocals" || t.role === "other") initMuted[t.trackId] = true;
            }
            setMutedTracks(initMuted);
            if (!backingBlob && midiScore.durationMs > 0) {
              setDurationMs(midiScore.durationMs);
            }
          }
        } catch {
          // fall back to MusicXML below
        }
      }

      if (asset?.musicXmlBlob) {
        try {
          const xmlText = await asset.musicXmlBlob.text();
          const score = parseMusicXmlScore(xmlText);
          if (!cancelled) {
            if (score.tabTracks.length > 0) {
              setXmlTabTracks(score.tabTracks);
              const defaultTrack =
                score.tabTracks.find((t) => t.role === "rhythm") ?? score.tabTracks[0];
              setSelectedTabPartId(defaultTrack.partId);
            }
            if (score.soloTabEvents.length > 0) {
              setXmlSoloTabEvents(score.soloTabEvents);
            }
            if (!loadedBandFromMidi && score.bandNotes.length > 0) {
              const bp = new BandScorePlayer();
              bp.setStatusListener((st) => {
                if (!cancelled) setBandEngineStatus(st);
              });
              bp.setNotes(score.bandNotes, false);
              bandPlayerRef.current = bp;
              void bp.preload();
              setHasBandScore(true);
              setBandSourceLabel("MusicXML");
              const playableParts = score.parts.filter(
                (p) =>
                  p.noteCount > 0 &&
                  (p.role === "lead" ||
                    p.role === "rhythm" ||
                    p.role === "bass" ||
                    p.role === "drums")
              );
              setBandTracks(
                playableParts.map((p) => ({
                  trackId: p.id,
                  name: p.name.replace(/\s*\(retranscribed\)\s*/gi, "").trim() || p.id,
                  role: p.role,
                  noteCount: p.noteCount,
                }))
              );
              if (!backingBlob && score.durationMs > 0) {
                setDurationMs(score.durationMs);
              }
            }
          }
        } catch {
          // ignore invalid xml
        }
      }

      if (!cancelled) {
        setMediaLoaded(true);
      }
    });

    return () => {
      cancelled = true;
      bandPlayerRef.current?.dispose();
      bandPlayerRef.current = null;
      engine.dispose();
      engineRef.current = null;
    };
  }, [song.id, song.title, song.bpm, parsed.chordEvents]);

  // Preload real Electric & Acoustic SoundFont samples on mount
  useEffect(() => {
    void preloadGuitarSamples();
  }, []);

  useEffect(() => {
    engineRef.current?.setPlaybackRate(playbackRate);
  }, [playbackRate]);

  useEffect(() => {
    engineRef.current?.setVocalRemoval(vocalCut, 280, 4500);
  }, [vocalCut]);

  // Sync backing MP3 volume with selected audio mix mode ("backing" | "guide" | "mix")
  useEffect(() => {
    const vol =
      audioMixMode === "guide"
        ? 0
        : audioMixMode === "mix"
        ? Math.min(backingVolume, 0.75)
        : backingVolume;
    engineRef.current?.setBackingVolume(vol);
  }, [audioMixMode, backingVolume]);

  useEffect(() => {
    engineRef.current?.setVocalStemVolume(vocalStemMix);
  }, [vocalStemMix]);

  useEffect(() => {
    if (engineRef.current) {
      engineRef.current.loopStartMs = loopStartMs;
      engineRef.current.loopEndMs = loopEndMs;
    }
  }, [loopStartMs, loopEndMs]);

  const stopVirtualClock = useCallback(() => {
    if (virtualRafRef.current !== null) {
      cancelAnimationFrame(virtualRafRef.current);
      virtualRafRef.current = null;
    }
  }, []);

  useEffect(() => () => stopVirtualClock(), [stopVirtualClock]);

  const loopBoundsRef = useRef({ start: loopStartMs, end: loopEndMs, duration: durationMs, rate: playbackRate });
  loopBoundsRef.current = { start: loopStartMs, end: loopEndMs, duration: durationMs, rate: playbackRate };

  // Starts the 60fps visual clock driven by either SF2 AudioWorklet (Guide Master Clock) or virtual wall clock
  const startMasterRafLoop = useCallback(
    (useBandMaster: boolean) => {
      stopVirtualClock();
      virtualStartRef.current = performance.now();
      virtualBaseMsRef.current = currentMsRef.current;

      const tick = () => {
        const { start: lStart, end: lEnd, duration: dur, rate } = loopBoundsRef.current;
        let nextMs: number;
        const bpMaster = useBandMaster ? bandPlayerRef.current?.getMasterTimeMs() ?? null : null;

        if (bpMaster !== null) {
          nextMs = Math.max(0, bpMaster + scoreOffsetMsRef.current);
          virtualBaseMsRef.current = nextMs;
          virtualStartRef.current = performance.now();
        } else {
          const elapsed = (performance.now() - virtualStartRef.current) * rate;
          nextMs = virtualBaseMsRef.current + elapsed;
        }

        if (lStart !== null && lEnd !== null && lEnd > lStart + 200 && nextMs >= lEnd) {
          virtualBaseMsRef.current = lStart;
          virtualStartRef.current = performance.now();
          nextMs = lStart;
          if (useBandMaster) {
            bandPlayerRef.current?.syncClock(lStart - scoreOffsetMsRef.current, true);
          }
        } else if (dur > 0 && nextMs >= dur) {
          tickRef.current(dur, false);
          bandPlayerRef.current?.pause();
          stopVirtualClock();
          setIsPlaying(false);
          return;
        }

        tickRef.current(nextMs, true);
        virtualRafRef.current = requestAnimationFrame(tick);
      };
      virtualRafRef.current = requestAnimationFrame(tick);
    },
    [stopVirtualClock]
  );

  // Sync BandScorePlayer volume without restarting playback
  useEffect(() => {
    if (!hasBandScore) return;
    bandPlayerRef.current?.setVolume(synthVolume);
  }, [hasBandScore, synthVolume]);

  // Sync BandScorePlayer playback speed
  useEffect(() => {
    if (!hasBandScore) return;
    bandPlayerRef.current?.setPlaybackRate(playbackRate);
  }, [hasBandScore, playbackRate]);

  // Sync per-track Solo/Mute & Mix mode instantaneously via channel mute (no play/pause restart!)
  useEffect(() => {
    const bp = bandPlayerRef.current;
    if (!bp || !hasBandScore || bandTracks.length === 0) return;

    if (soloTrackId) {
      bp.setEnabledTrackIds([soloTrackId]);
    } else if (audioMixMode === "mix") {
      // In Mix mode (MP3 + Guide), default to Guitar tracks only so Drums/Bass don't clash with MP3
      const guitarTracks = bandTracks.filter(
        (t) => (t.role === "rhythm" || t.role === "lead") && !mutedTracks[t.trackId]
      );
      const rhythmOnly = guitarTracks.filter((t) => t.role === "rhythm");
      const chosen =
        rhythmOnly.length > 0
          ? rhythmOnly
          : guitarTracks.length > 0
          ? guitarTracks
          : bandTracks.filter((t) => !mutedTracks[t.trackId]);
      bp.setEnabledTrackIds(chosen.map((t) => t.trackId));
    } else {
      // In Guide-only mode, play all unmuted band tracks
      bp.setEnabledTrackIds(
        bandTracks.filter((t) => !mutedTracks[t.trackId]).map((t) => t.trackId)
      );
    }
  }, [hasBandScore, audioMixMode, bandTracks, mutedTracks, soloTrackId]);

  // Seamless handoff when user switches Backing <-> Guide <-> Mix while already playing
  const prevMixModeRef = useRef(audioMixMode);
  useEffect(() => {
    const prev = prevMixModeRef.current;
    prevMixModeRef.current = audioMixMode;
    if (prev === audioMixMode || !isPlaying) return;

    const posMs = currentMsRef.current;
    const bp = bandPlayerRef.current;

    if (audioMixMode === "guide" && hasBandScore && bp) {
      // Hand off Master Clock from MP3 -> SF2 AudioWorklet
      engineRef.current?.pause();
      void bp.play(posMs - scoreOffsetMsRef.current, playbackRate).then(() => {
        startMasterRafLoop(true);
      });
    } else if (audioMixMode === "backing") {
      // Hand off Master Clock -> MP3 (mute/stop BandScorePlayer)
      stopVirtualClock();
      bp?.pause();
      if (hasLocalBacking && engineRef.current) {
        engineRef.current.seekMs(posMs);
        void engineRef.current.play();
      } else {
        startMasterRafLoop(false);
      }
    } else if (audioMixMode === "mix") {
      // Hand off Master Clock -> MP3 with BandScorePlayer slaved at posMs
      stopVirtualClock();
      if (hasLocalBacking && engineRef.current) {
        engineRef.current.seekMs(posMs);
        void engineRef.current.play();
      } else {
        startMasterRafLoop(Boolean(hasBandScore && bp));
      }
      if (hasBandScore && bp) {
        void bp.play(posMs - scoreOffsetMsRef.current, playbackRate);
      }
    }
  }, [audioMixMode, isPlaying, hasBandScore, hasLocalBacking, playbackRate, startMasterRafLoop, stopVirtualClock]);

  const handleSeekMs = useCallback(
    (ms: number) => {
      const clamped = Math.max(0, Math.min(durationMs || ms, ms));
      virtualBaseMsRef.current = clamped;
      virtualStartRef.current = performance.now();
      lastGlobalStepRef.current = -1;
      if (hasLocalBacking && engineRef.current) {
        engineRef.current.seekMs(clamped);
      }
      bandPlayerRef.current?.syncClock(clamped - scoreOffsetMsRef.current, true);
      tickRef.current(clamped, false);
    },
    [hasLocalBacking, durationMs]
  );

  const startPlayback = useCallback(async () => {
    if (startingAudio) return;
    setStartingAudio(true);
    try {
      await unlockAudioContext();
      lastGlobalStepRef.current = -1;
      const posMs = currentMsRef.current;
      const bp = bandPlayerRef.current;
      const useGuideMaster = audioMixModeRef.current === "guide" && hasBandScoreRef.current && Boolean(bp);

      if (useGuideMaster && bp) {
        // Single Master Clock: SF2 AudioWorklet drives playback & visual timeline directly!
        engineRef.current?.pause();
        await bp.play(posMs - scoreOffsetMsRef.current, playbackRate);
        setIsPlaying(true);
        startMasterRafLoop(true);
        return;
      }

      if (hasLocalBacking && engineRef.current) {
        engineRef.current.seekMs(posMs);
        await engineRef.current.play();
        if (audioMixModeRef.current === "mix" && hasBandScoreRef.current && bp) {
          void bp.play(posMs - scoreOffsetMsRef.current, playbackRate);
        }
        setIsPlaying(true);
        return;
      }

      // Chord-only fallback (no MP3 and no MIDI/MusicXML)
      setIsPlaying(true);
      startMasterRafLoop(false);
    } finally {
      setStartingAudio(false);
    }
  }, [startingAudio, hasLocalBacking, playbackRate, startMasterRafLoop]);

  const clearCountIn = useCallback(() => {
    if (countInTimerRef.current !== null) {
      window.clearInterval(countInTimerRef.current);
      countInTimerRef.current = null;
    }
    setCountInBeat(null);
  }, []);

  useEffect(() => () => clearCountIn(), [clearCountIn]);

  const pausePlayback = useCallback(() => {
    clearCountIn();
    engineRef.current?.pause();
    bandPlayerRef.current?.pause();
    stopVirtualClock();
    virtualBaseMsRef.current = currentMsRef.current;
    setIsPlaying(false);
  }, [stopVirtualClock, clearCountIn]);

  const togglePlay = () => {
    if (isPlaying || countInBeat !== null) {
      pausePlayback();
      return;
    }
    if (!countInEnabled) {
      void startPlayback();
      return;
    }
    // Songsterr-style 1-2-3-4 Count-in before playback starts
    void unlockAudioContext().then(() => {
      clearCountIn();
      const beatMs = Math.round((60000 / Math.max(45, song.bpm)) / Math.max(0.5, playbackRate));
      let beat = 1;
      setCountInBeat(1);
      void playMetronomeClick(true, 0.85);
      countInTimerRef.current = window.setInterval(() => {
        beat += 1;
        if (beat <= 4) {
          setCountInBeat(beat);
          void playMetronomeClick(false, 0.7);
        } else {
          clearCountIn();
          void startPlayback();
        }
      }, beatMs);
    });
  };

  const togglePlayRef = useRef(togglePlay);
  togglePlayRef.current = togglePlay;
  const seekStartRef = useRef(() => handleSeekMs(loopStartMs ?? 0));
  seekStartRef.current = () => handleSeekMs(loopStartMs ?? 0);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        togglePlayRef.current();
      } else if (e.code === "Backspace") {
        e.preventDefault();
        seekStartRef.current();
      } else if (e.key === "c" || e.key === "C") {
        setCountInEnabled((v) => !v);
      } else if (e.key === "n" || e.key === "N") {
        setMetronomeEnabled((v) => !v);
      } else if (e.key === "s" || e.key === "S") {
        setSimplifyChords((v) => !v);
      } else if (e.key === "v" || e.key === "V") {
        setAudioMixMode((m) => (m === "backing" ? "guide" : m === "guide" ? "mix" : "backing"));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Current / Prev / Next chord definitions (memoized — only recompute on chord change!)
  const prevEvent = activeEventIdx > 0 ? events[activeEventIdx - 1] : null;
  const activeEvent = events[activeEventIdx] ?? null;
  const nextEvent = events[activeEventIdx + 1] ?? null;

  const formatPracticeChord = useCallback(
    (raw: string) => {
      const transposed = transposeChord(raw, transpose);
      return simplifyChords ? simplifyChordName(transposed) : transposed;
    },
    [transpose, simplifyChords]
  );

  const prevChordName = prevEvent ? formatPracticeChord(prevEvent.chord) : null;
  const currentChordName = activeEvent
    ? formatPracticeChord(activeEvent.chord)
    : formatPracticeChord(parsed.uniqueChords[0] ?? "C");
  const nextChordName = nextEvent ? formatPracticeChord(nextEvent.chord) : null;

  const prevChordDef = useMemo(
    () => (prevChordName ? getChordDefinition(prevChordName) : null),
    [prevChordName]
  );
  const currentChordDef = useMemo(
    () => getChordDefinition(currentChordName),
    [currentChordName]
  );
  const nextChordDef = useMemo(
    () => (nextChordName ? getChordDefinition(nextChordName) : null),
    [nextChordName]
  );
  const anchorWithNext = useMemo(
    () => findAnchorFingers(currentChordDef, nextChordDef),
    [currentChordDef, nextChordDef]
  );

  const synthSettingsObj = useMemo(
    () => ({
      tone: guitarTone,
      effects: guitarEffects,
      volume: synthVolume,
    }),
    [guitarTone, guitarEffects, synthVolume]
  );

  const activeLyricPos = useMemo(() => {
    const targetLineIndex = activeEvent?.lineIndex ?? 0;
    const idx = lyricLines.findIndex((item) => item.line.lineIndex === targetLineIndex);
    return idx >= 0 ? idx : 0;
  }, [activeEvent?.lineIndex, lyricLines]);

  // Smoothly center the active line inside the multi-line lyric viewport whenever activeLyricPos changes
  useEffect(() => {
    activeSweepSpanRefs.current = [];
    activeLineContainerRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
  }, [activeLyricPos]);

  const handleChordPillClick = (timestampMs: number) => {
    if (loopSelectMode === "pick-a") {
      setLoopStartMs(timestampMs);
      setLoopSelectMode("pick-b");
      return;
    }
    if (loopSelectMode === "pick-b") {
      if (loopStartMs !== null && timestampMs > loopStartMs) {
        setLoopEndMs(timestampMs);
      } else if (loopStartMs !== null) {
        setLoopEndMs(loopStartMs);
        setLoopStartMs(timestampMs);
      }
      setLoopSelectMode("idle");
      return;
    }
    handleSeekMs(timestampMs);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#0b0c0e] text-[#f5f5f4] overflow-x-hidden">
      {cloudMediaStatus && (
        <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 py-1.5 text-center text-xs text-amber-300">
          {cloudMediaStatus}
        </div>
      )}
      {/* Studio Top Bar: Single Compact Row on Mobile, Full Controls on Desktop */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#101216]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] flex-nowrap items-center justify-between gap-1.5 sm:gap-2 px-2 sm:px-3 py-1.5">
          {/* Left: Back + Song Identity */}
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 sm:flex-initial">
            <Link
              href="/manage"
              className="inline-flex h-8 w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#181b21] text-zinc-300 hover:border-white/20 hover:text-white transition-colors"
              title="กลับไปหน้าจัดการเพลง"
              aria-label="กลับไปหน้าจัดการเพลง"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div className="min-w-0">
              <div className="flex items-baseline gap-2">
                <h1 className="truncate text-sm sm:text-base font-semibold tracking-tight text-stone-100">
                  {song.title}
                </h1>
                <span className="hidden md:inline font-mono text-xs text-zinc-400 tabular-nums shrink-0">
                  {song.bpm} BPM
                </span>
              </div>
              {song.artist && (
                <p className="hidden sm:block truncate text-xs text-zinc-400 leading-tight">
                  {song.artist}
                </p>
              )}
            </div>
          </div>

          {/* Center (Desktop): 1-Tap Track Mode Switch (Play button lives in Sticky Bottom Player Bar) */}
          <div className="hidden lg:flex items-center gap-2">
            <div className="flex items-center rounded-lg border border-white/[0.08] bg-[#0b0c0e] p-1 text-xs">
              {(
                [
                  { id: "chord", label: "คอร์ด" },
                  { id: "solo", label: "โซโล่ / TAB" },
                  { id: "auto", label: "อัตโนมัติ" },
                ] as Array<{ id: TrackMode; label: string }>
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setTrackMode(m.id)}
                  className={`cursor-pointer rounded-md px-3 py-1.5 font-medium transition-colors ${
                    trackMode === m.id
                      ? "bg-amber-500 text-zinc-950 font-semibold"
                      : "text-zinc-400 hover:text-stone-200"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* Right: Compact Single-Row Tools on Mobile + Audio Mix on Desktop */}
          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <div
              className="hidden md:flex items-center rounded-lg border border-white/[0.08] bg-[#0b0c0e] p-0.5 text-xs"
              title="เลือกแหล่งเสียง: เพลง MP3 / ไกด์เพียว / Mix ทั้งคู่"
            >
              {(
                [
                  { id: "backing", label: "เพลง" },
                  { id: "guide", label: "ไกด์เพียว" },
                  { id: "mix", label: "Mix" },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setAudioMixMode(m.id)}
                  className={`cursor-pointer rounded-md px-2.5 py-1.5 font-medium transition-colors ${
                    audioMixMode === m.id
                      ? m.id === "backing"
                        ? "bg-[#232730] text-stone-100 font-semibold"
                        : "bg-emerald-500 text-zinc-950 font-semibold"
                      : "text-zinc-400 hover:text-stone-200"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setDrawer((d) => (d === "synth" ? "none" : "synth"))}
              className={`cursor-pointer inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                drawer === "synth"
                  ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                  : "border-white/10 bg-[#181b21] text-zinc-300 hover:border-white/20 hover:text-white"
              }`}
              title="ตั้งค่าเสียงกีตาร์และเอฟเฟกต์แอมป์"
            >
              {synthEnabled ? (
                <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <VolumeX className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">แอมป์</span>
            </button>
            <button
              type="button"
              onClick={() => setDrawer((d) => (d === "tuner" ? "none" : "tuner"))}
              className={`cursor-pointer inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                drawer === "tuner"
                  ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                  : "border-white/10 bg-[#181b21] text-zinc-300 hover:border-white/20 hover:text-white"
              }`}
            >
              <Radio className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">ตั้งสาย</span>
            </button>
            <button
              type="button"
              onClick={() => setDrawer((d) => (d === "chords" ? "none" : "chords"))}
              className={`cursor-pointer inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                drawer === "chords"
                  ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                  : "border-white/10 bg-[#181b21] text-zinc-300 hover:border-white/20 hover:text-white"
              }`}
            >
              <Guitar className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">คอร์ด ({parsed.uniqueChords.length})</span>
            </button>
            <Link
              href="/scales"
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#181b21] px-2.5 py-2 text-xs font-medium text-sky-300 hover:border-sky-500/40 hover:bg-sky-500/10 transition-colors"
              title="เปิดหน้าห้องซ้อมไล่สเกลกีตาร์"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">ไล่สเกล</span>
            </Link>
            <button
              type="button"
              onClick={() => setDrawer((d) => (d === "rec" ? "none" : "rec"))}
              className={`cursor-pointer inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                drawer === "rec"
                  ? "border-rose-500/50 bg-rose-500/15 text-rose-300"
                  : "border-white/10 bg-[#181b21] text-zinc-300 hover:border-white/20 hover:text-white"
              }`}
            >
              <Mic2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">อัดเสียง</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1440px] flex-1 px-2 sm:px-3 py-2 sm:py-2.5 space-y-2 sm:space-y-2.5">
        {(() => {
          const studioStage = (
            <>
              {/* PRIMARY STAGE: Full-Width Horizontal Rosewood Fretboard + Compact Next Chord (Strum hidden on mobile) */}
              <section className="studio-surface rounded-2xl p-2 sm:p-3 space-y-2">
          {xmlTabTracks.length > 1 &&
            (trackMode === "solo" || (trackMode === "auto" && activeTabIdx >= 0)) && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px]">
                <span className="text-zinc-400">แทร็ก TAB (MusicXML):</span>
                <div className="flex flex-wrap items-center gap-1">
                  {xmlTabTracks.map((t) => (
                    <button
                      key={t.partId}
                      type="button"
                      onClick={() => setSelectedTabPartId(t.partId)}
                      className={`cursor-pointer rounded-md border px-2.5 py-1 font-medium transition-colors ${
                        selectedTabPartId === t.partId
                          ? "border-rose-400/70 bg-rose-500/20 text-rose-200 font-semibold"
                          : "border-white/10 bg-[#14171d] text-zinc-400 hover:text-stone-200"
                      }`}
                    >
                      {t.label} ({t.events.length})
                    </button>
                  ))}
                </div>
              </div>
            )}
          <HorizontalGuitarStage
            mode={
              trackMode === "solo" ||
              (trackMode === "auto" && activeTabIdx >= 0)
                ? "solo"
                : "chord"
            }
            prevChord={prevChordDef}
            currentChord={currentChordDef}
            nextChord={nextChordDef}
            anchorFingers={anchorWithNext}
            showNextGhost={showNextGhost}
            showStrumArrow={showStrumGuide}
            strumSweepDirection={showStrumGuide ? sweepState.dir : null}
            strumSweepKey={sweepState.key}
            lastPluckedString={lastPluckedString}
            synthSettings={synthSettingsObj}
            activeTabEvent={
              activeTabIdx >= 0 ? soloTabEvents[activeTabIdx] : null
            }
            upcomingTabEvents={
              activeTabIdx >= 0
                ? soloTabEvents.slice(activeTabIdx, activeTabIdx + 4)
                : soloTabEvents.filter((ev) => ev.timestampMs >= currentMsRef.current).slice(0, 4)
            }
            allTabEvents={soloTabEvents}
            tabTrackRef={tabTrackRef}
            bpm={song.bpm}
            onSeekTabMs={handleSeekMs}
          />

          {/* Compact 8-Beat Strum Strip & Manual Strum Controls (Opt-in via showStrumGuide, default OFF for smooth web playback) */}
          {showStrumGuide &&
            !(
              trackMode === "solo" ||
              (trackMode === "auto" && activeTabIdx >= 0)
            ) && (
            <div className="hidden md:block pt-0.5 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="flex items-center rounded border border-white/10 bg-[#0b0c0e] p-0.5 text-[10px]">
                    <button
                      type="button"
                      onClick={() => setPlayTechnique("strum")}
                      className={`cursor-pointer rounded px-2 py-0.5 font-semibold transition-colors ${
                        playTechnique === "strum"
                          ? "bg-amber-500 text-zinc-950"
                          : "text-zinc-400 hover:text-stone-200"
                      }`}
                    >
                      ดีดคอร์ด
                    </button>
                    <button
                      type="button"
                      onClick={() => setPlayTechnique("pick")}
                      className={`cursor-pointer rounded px-2 py-0.5 font-semibold transition-colors ${
                        playTechnique === "pick"
                          ? "bg-sky-500 text-zinc-950"
                          : "text-zinc-400 hover:text-stone-200"
                      }`}
                    >
                      เกา (Picking)
                    </button>
                  </div>

                  {playTechnique === "strum" ? (
                    <>
                      {activeSectionLabel && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                          {activeSectionLabel}
                        </span>
                      )}
                      <select
                        value={effectiveSectionPatternId}
                        onChange={(e) => {
                          const nextPat = e.target.value as StrumPatternId;
                          setCustomSteps(null);
                          if (activeSectionLabel) {
                            const updated = { ...sectionStrums, [activeSectionLabel]: nextPat };
                            setSectionStrums(updated);
                            void persistSongPatch({ sectionStrums: updated });
                          } else {
                            setStrumPatternId(nextPat);
                            void persistSongPatch({ strumPattern: nextPat });
                          }
                        }}
                        aria-label="เลือกจังหวะดีด"
                        className="cursor-pointer rounded border border-white/10 bg-[#0e1013] px-2 py-0.5 text-[11px] font-medium text-stone-200 focus:border-amber-500 focus:outline-none"
                      >
                        {Object.values(STRUM_PATTERNS).map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                      {customSteps && (
                        <button
                          type="button"
                          onClick={() => setCustomSteps(null)}
                          className="cursor-pointer text-[10px] text-amber-400 hover:underline"
                        >
                          รีเซ็ต
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <select
                        value={fingerpickPatternId}
                        onChange={(e) => {
                          setFingerpickPatternId(e.target.value as FingerpickPatternId);
                          setCustomPickSteps(null);
                        }}
                        aria-label="เลือกรูปแบบการเกา"
                        className="cursor-pointer rounded border border-sky-500/35 bg-[#0e1013] px-2 py-0.5 text-[11px] font-medium text-sky-200 focus:border-sky-400 focus:outline-none"
                      >
                        {Object.values(FINGERPICK_PATTERNS).map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                      {customPickSteps && (
                        <button
                          type="button"
                          onClick={() => setCustomPickSteps(null)}
                          className="cursor-pointer text-[10px] text-sky-400 hover:underline"
                        >
                          รีเซ็ต
                        </button>
                      )}
                    </>
                  )}

                  {/* 1x (8th-note) vs 2x (16th-note groove for songs like Som San) */}
                  <div
                    className="flex items-center rounded border border-white/10 bg-[#0b0c0e] p-0.5 font-mono text-[10px]"
                    title="1x = จังหวะ 8th ปกติ · 2x = จังหวะ 16th กระชับ (เหมาะกับเพลงอย่าง ซมซาน)"
                  >
                    <button
                      type="button"
                      onClick={() => setStrumSubdivision(1)}
                      className={`cursor-pointer rounded px-1.5 py-0.5 font-semibold transition-colors ${
                        strumSubdivision === 1
                          ? "bg-[#232730] text-amber-300"
                          : "text-zinc-500 hover:text-zinc-300"
                      }`}
                    >
                      1x
                    </button>
                    <button
                      type="button"
                      onClick={() => setStrumSubdivision(2)}
                      className={`cursor-pointer rounded px-1.5 py-0.5 font-semibold transition-colors ${
                        strumSubdivision === 2
                          ? "bg-amber-500 text-zinc-950"
                          : "text-zinc-500 hover:text-zinc-300"
                      }`}
                    >
                      2x
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[10px] text-zinc-500 hidden sm:inline">
                    {playTechnique === "pick"
                      ? "คลิกช่องเพื่อเปลี่ยนสายที่เกา (เบส/สาย3/สาย2/สาย1/คู่/พัก)"
                      : isPlaying
                      ? activeSteps[currentStepIdx] === "D"
                        ? "↓ ดีดลง"
                        : activeSteps[currentStepIdx] === "U"
                        ? "↑ ดีดขึ้น"
                        : activeSteps[currentStepIdx] === "M"
                        ? "× ตบหยุด"
                        : "• พัก"
                      : "คลิกช่องเพื่อปรับ ↓ / ↑ / × ตบ / พัก"}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSweepState((prev) => ({ dir: "down", key: prev.key + 1 }));
                      void strumChord(
                        currentChordDef,
                        "down",
                        (s) => setLastPluckedString(s),
                        synthSettingsObj
                      );
                    }}
                    className="cursor-pointer inline-flex items-center gap-1 rounded border border-white/10 bg-[#1b1e24] px-2 py-0.5 text-[11px] font-medium text-stone-200 hover:border-amber-500/40 hover:text-amber-300 transition-colors"
                  >
                    <ArrowDown className="h-3 w-3" />
                    ดีดลง
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSweepState((prev) => ({ dir: "up", key: prev.key + 1 }));
                      void strumChord(
                        currentChordDef,
                        "up",
                        (s) => setLastPluckedString(s),
                        synthSettingsObj
                      );
                    }}
                    className="cursor-pointer inline-flex items-center gap-1 rounded border border-white/10 bg-[#1b1e24] px-2 py-0.5 text-[11px] font-medium text-stone-200 hover:border-white/25 hover:text-white transition-colors"
                  >
                    <ArrowUp className="h-3 w-3" />
                    ดีดขึ้น
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-8 gap-1">
                {playTechnique === "pick"
                  ? activePickSteps.map((step, idx) => {
                      const active = isPlaying && idx === currentStepIdx;
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => handleCyclePickStep(idx)}
                          title="คลิกเพื่อเปลี่ยนสายที่เกา (เบส → สาย3 → สาย2 → สาย1 → คู่ → พัก)"
                          className={`cursor-pointer flex items-center justify-center gap-1 rounded-md py-1 font-mono transition-colors duration-75 ${
                            active
                              ? "bg-sky-400 text-zinc-950 font-bold"
                              : step === "-"
                              ? "bg-[#0e1013] text-zinc-600 border border-white/[0.04] hover:border-white/20"
                              : "bg-[#1b1e24] text-sky-200 border border-sky-500/20 hover:border-sky-400/50"
                          }`}
                        >
                          <span className="text-[11px] leading-none font-bold">
                            {pickStepLabel(step)}
                          </span>
                          <span className="text-[9px] opacity-65 tabular-nums">
                            {idx % 2 === 0 ? idx / 2 + 1 : "&"}
                          </span>
                        </button>
                      );
                    })
                  : activeSteps.map((stroke, idx) => {
                      const active = isPlaying && idx === currentStepIdx;
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => handleCycleBeatStep(idx)}
                          title="คลิกเพื่อเปลี่ยนจังหวะ (↓ → ↑ → × ตบ → พัก)"
                          className={`cursor-pointer flex items-center justify-center gap-1.5 rounded-md py-1 font-mono transition-colors duration-75 ${
                            active
                              ? "bg-emerald-500 text-zinc-950 font-bold"
                              : stroke === "-"
                              ? "bg-[#0e1013] text-zinc-600 border border-white/[0.04] hover:border-white/20"
                              : "bg-[#1b1e24] text-stone-200 border border-white/[0.06] hover:border-amber-500/40"
                          }`}
                        >
                          <span className="text-xs leading-none font-bold">
                            {strokeSymbol(stroke)}
                          </span>
                          <span className="text-[10px] opacity-70 tabular-nums">
                            {idx % 2 === 0 ? idx / 2 + 1 : "&"}
                          </span>
                        </button>
                      );
                    })}
              </div>
            </div>
          )}
        </section>

        {/* SECONDARY STAGE: Multi-Line Smooth Fading Karaoke Lyrics (Transport moved to Sticky Bottom Bar) */}
        <section className="studio-surface relative rounded-2xl overflow-hidden">
          {lyricLines.some((item) => Boolean(item.line.subLyric)) && (
            <button
              type="button"
              onClick={() => setShowSubLyrics((v) => !v)}
              className={`cursor-pointer absolute right-3 top-2.5 z-20 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                showSubLyrics
                  ? "border-sky-400/50 bg-sky-500/20 text-sky-200"
                  : "border-white/10 bg-[#14171d]/90 text-zinc-400 hover:text-stone-200"
              }`}
              title="แสดง/ซ่อนบรรทัดคำอ่านหรือคำแปลภาษาที่ 2"
            >
              คำอ่าน: {showSubLyrics ? "เปิด" : "ปิด"}
            </button>
          )}
          <div
            className="relative h-[46vh] min-h-[290px] sm:h-[44vh] sm:min-h-[340px] lg:h-[410px] overflow-y-auto px-3 sm:px-8 py-4 sm:py-6 scroll-smooth"
            style={{
              maskImage:
                "linear-gradient(to bottom, transparent 0%, black 7%, black 92%, transparent 100%)",
              WebkitMaskImage:
                "linear-gradient(to bottom, transparent 0%, black 7%, black 92%, transparent 100%)",
            }}
          >
            <div className="mx-auto max-w-4xl space-y-3.5 sm:space-y-4">
              {lyricLines.map(({ line }, idx) => {
                const dist = idx - activeLyricPos;
                const isActive = dist === 0;
                const absDist = Math.abs(dist);
                const isChordOnlyLine = line.segments.every(
                  (s) => !s.lyric || s.lyric.trim() === ""
                );

                const opacityClass = isActive
                  ? "opacity-100"
                  : dist === 1
                  ? "opacity-90"
                  : dist === 2
                  ? "opacity-65"
                  : dist === 3
                  ? "opacity-45"
                  : dist === -1
                  ? "opacity-30"
                  : "opacity-15";

                const firstEvId = line.segments.find((s) => s.eventId)?.eventId;
                const firstEv = firstEvId
                  ? events.find((e) => e.id === firstEvId)
                  : undefined;

                return (
                  <div
                    key={line.lineIndex}
                    ref={isActive ? activeLineContainerRef : undefined}
                    onClick={() => firstEv && handleSeekMs(firstEv.timestampMs)}
                    className={`cursor-pointer rounded-2xl px-2 sm:px-4 py-1.5 sm:py-2 text-center transition-all duration-300 ${opacityClass} ${
                      isActive ? "sm:scale-[1.02]" : "hover:opacity-80"
                    }`}
                  >
                    <div
                      className={`flex flex-wrap items-end justify-center leading-snug ${
                        isChordOnlyLine ? "gap-3" : "gap-x-1.5 gap-y-2.5"
                      }`}
                    >
                      {line.segments.map((seg, segPos) => {
                        const ev = seg.eventId
                          ? events.find((e) => e.id === seg.eventId)
                          : undefined;
                        const isCurrentPill = ev?.id === activeEvent?.id;
                        const displayChord = seg.chord
                          ? formatPracticeChord(seg.chord)
                          : null;

                        if (isChordOnlyLine) {
                          if (!displayChord || !ev) return null;
                          return (
                            <button
                              key={`${line.lineIndex}-${seg.segmentIndex}`}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleChordPillClick(ev.timestampMs);
                              }}
                              className={`cursor-pointer rounded-lg font-mono font-bold transition-colors ${
                                isCurrentPill
                                  ? "bg-amber-400 text-zinc-950 text-2xl sm:text-3xl px-4 py-1.5"
                                  : isActive
                                  ? "bg-[#1b1e24] text-amber-300 text-xl sm:text-2xl px-3.5 py-1 border border-white/10"
                                  : "text-zinc-400 text-base sm:text-lg px-2 py-0.5"
                              }`}
                            >
                              {displayChord}
                            </button>
                          );
                        }

                        return (
                          <span
                            key={`${line.lineIndex}-${seg.segmentIndex}`}
                            className="inline-flex flex-col items-start max-w-full"
                          >
                            {displayChord && ev && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleChordPillClick(ev.timestampMs);
                                }}
                                className={`cursor-pointer mb-1 rounded-md font-mono font-bold transition-colors ${
                                  isCurrentPill
                                    ? "bg-amber-400 text-zinc-950 text-sm sm:text-lg px-2 sm:px-2.5 py-0.5"
                                    : isActive
                                    ? "bg-[#232730] text-amber-300 text-xs sm:text-sm px-1.5 sm:px-2 py-0.5"
                                    : "text-zinc-400 text-xs sm:text-sm px-1"
                                }`}
                              >
                                {displayChord}
                              </button>
                            )}
                            <span
                              ref={
                                isActive
                                  ? (el) => {
                                      activeSweepSpanRefs.current[segPos] = el;
                                    }
                                  : undefined
                              }
                              className={`whitespace-pre-wrap break-words max-w-full text-left ${
                                isActive
                                  ? "lyric-sweep text-xl sm:text-3xl lg:text-4xl font-bold tracking-tight"
                                  : absDist === 1
                                  ? "text-base sm:text-xl lg:text-2xl font-medium text-stone-200"
                                  : "text-sm sm:text-lg lg:text-xl text-zinc-400"
                              }`}
                              style={
                                isActive
                                  ? {
                                      backgroundImage:
                                        "linear-gradient(90deg, #fbbf24 0%, #fbbf24 0%, #f5f5f4 0%, #f5f5f4 100%)",
                                    }
                                  : undefined
                              }
                            >
                              {seg.lyric || " "}
                            </span>
                          </span>
                        );
                      })}
                    </div>
                    {showSubLyrics && line.subLyric && (
                      <div
                        className={`mt-1 text-center whitespace-pre-wrap break-words max-w-full ${
                          isActive
                            ? "text-base sm:text-xl lg:text-2xl font-medium text-sky-300"
                            : absDist === 1
                            ? "text-xs sm:text-base text-sky-300/75"
                            : "text-xs sm:text-sm text-sky-400/55"
                        }`}
                      >
                        {line.subLyric}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
            </>
          );

          if (drawer === "rec") {
            return (
              <LiveInputMixerPanel
                songId={song.id}
                backingWaveform={waveform}
                hasVocalStem={Boolean(vocalStemBlob)}
                vocalStemBlob={vocalStemBlob}
                getBackingOutputNode={async () =>
                  hasLocalBacking && engineRef.current
                    ? engineRef.current.getOutputNode()
                    : null
                }
                onStartRecordingPlayback={async () => {
                  if (!isPlaying) await startPlayback();
                }}
                onStopRecordingPlayback={() => {
                  if (isPlaying) pausePlayback();
                }}
                stageContent={studioStage}
              />
            );
          }

          return (
            <>
              {studioStage}

              {/* Tool Drawers moved BELOW Guitar & Lyrics so play area always stays on top */}
              {drawer === "synth" && (
                <section className="studio-surface rounded-xl p-3 space-y-3">
                  {/* Mobile-only Track Mode & Audio Mix selectors (kept out of 1-row mobile header) */}
                  <div className="flex flex-wrap items-center gap-2 md:hidden border-b border-white/[0.07] pb-2.5">
                    <div className="flex items-center rounded-lg border border-white/[0.08] bg-[#0b0c0e] p-0.5 text-xs">
                      {(
                        [
                          { id: "chord", label: "คอร์ด" },
                          { id: "solo", label: "โซโล่" },
                          { id: "auto", label: "อัตโนมัติ" },
                        ] as Array<{ id: TrackMode; label: string }>
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setTrackMode(m.id)}
                          className={`cursor-pointer rounded-md px-2.5 py-1 font-medium ${
                            trackMode === m.id
                              ? "bg-amber-500 text-zinc-950 font-semibold"
                              : "text-zinc-400"
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center rounded-lg border border-white/[0.08] bg-[#0b0c0e] p-0.5 text-xs">
                      {(
                        [
                          { id: "backing", label: "เพลง" },
                          { id: "guide", label: "ไกด์เพียว" },
                          { id: "mix", label: "Mix" },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setAudioMixMode(m.id)}
                          className={`cursor-pointer rounded-md px-2.5 py-1 font-medium ${
                            audioMixMode === m.id
                              ? "bg-[#232730] text-amber-300 font-semibold"
                              : "text-zinc-400"
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Optional Practice Display & Assist Toggles (tucked out of main player bar) */}
                  <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.07] pb-2.5 text-xs">
                    <span className="text-zinc-400">ตัวช่วยซ้อม:</span>
                    <button
                      type="button"
                      onClick={toggleStrumGuide}
                      className={`cursor-pointer rounded-lg border px-2.5 py-1 font-medium transition-colors ${
                        showStrumGuide
                          ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                          : "border-white/10 bg-[#0e1013] text-zinc-400 hover:text-stone-200"
                      }`}
                      title="แสดง/ซ่อนลูกศรดีดขึ้นลงและแถบจังหวะ 8 ช่อง (ปิดไว้เพื่อความลื่น)"
                    >
                      ลูกศรดีดขึ้นลง: {showStrumGuide ? "เปิด" : "ปิด"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSimplifyChords((v) => !v)}
                      className={`cursor-pointer rounded-lg border px-2.5 py-1 font-medium transition-colors ${
                        simplifyChords
                          ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                          : "border-white/10 bg-[#0e1013] text-zinc-400 hover:text-stone-200"
                      }`}
                    >
                      คอร์ดง่าย: {simplifyChords ? "เปิด" : "ปิด"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setCountInEnabled((v) => !v)}
                      className={`cursor-pointer rounded-lg border px-2.5 py-1 font-medium transition-colors ${
                        countInEnabled
                          ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                          : "border-white/10 bg-[#0e1013] text-zinc-400 hover:text-stone-200"
                      }`}
                    >
                      นับ 1-4: {countInEnabled ? "เปิด" : "ปิด"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setMetronomeEnabled((v) => !v)}
                      className={`cursor-pointer rounded-lg border px-2.5 py-1 font-medium transition-colors ${
                        metronomeEnabled
                          ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                          : "border-white/10 bg-[#0e1013] text-zinc-400 hover:text-stone-200"
                      }`}
                    >
                      คลิกจังหวะ: {metronomeEnabled ? "เปิด" : "ปิด"}
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 items-end">
                    <div className="space-y-2">
                      <span className="text-xs font-medium text-zinc-300">รูปแบบกีตาร์</span>
                      <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#0e1013] p-1 text-xs border border-white/[0.06]">
                        {(
                          [
                            { id: "electric", label: "ไฟฟ้า" },
                            { id: "acoustic", label: "โปร่ง" },
                            { id: "nylon", label: "คลาสสิก" },
                          ] as Array<{ id: GuitarTone; label: string }>
                        ).map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setGuitarTone(t.id)}
                            className={`cursor-pointer rounded-md py-1.5 font-medium transition-colors ${
                              guitarTone === t.id
                                ? "bg-[#232730] text-amber-400"
                                : "text-zinc-400 hover:text-stone-200"
                            }`}
                          >
                            {t.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-2 sm:col-span-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-zinc-300">
                          เอฟเฟกต์แอมป์ (กดเปิดผสมกันได้)
                        </span>
                        {guitarEffects.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setGuitarEffects([]);
                              void strumChord(currentChordDef, "down", undefined, {
                                tone: guitarTone,
                                effects: [],
                                volume: synthVolume,
                              });
                            }}
                            className="cursor-pointer text-[11px] text-zinc-400 hover:text-stone-200"
                          >
                            ล้างเป็น Clean
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 text-xs">
                        {(
                          [
                            { id: "overdrive", label: "Overdrive", dot: "bg-amber-400" },
                            { id: "warm", label: "Warm", dot: "bg-orange-400" },
                            { id: "chorus", label: "Chorus", dot: "bg-sky-400" },
                            { id: "delay", label: "Delay", dot: "bg-emerald-400" },
                            { id: "echo", label: "Echo", dot: "bg-violet-400" },
                            { id: "reverb", label: "Reverb", dot: "bg-cyan-400" },
                          ] as Array<{ id: GuitarEffect; label: string; dot: string }>
                        ).map((ef) => {
                          const active = guitarEffects.includes(ef.id);
                          return (
                            <button
                              key={ef.id}
                              type="button"
                              onClick={() => {
                                const next = active
                                  ? guitarEffects.filter((x) => x !== ef.id)
                                  : [...guitarEffects, ef.id];
                                setGuitarEffects(next);
                                void strumChord(currentChordDef, "down", undefined, {
                                  tone: guitarTone,
                                  effects: next,
                                  volume: synthVolume,
                                });
                              }}
                              className={`cursor-pointer flex items-center justify-center gap-1.5 rounded-lg border py-2 px-2 font-medium transition-colors ${
                                active
                                  ? "border-amber-500/60 bg-[#232730] text-stone-100 font-semibold"
                                  : "border-white/[0.07] bg-[#0e1013] text-zinc-400 hover:text-stone-200 hover:border-white/15"
                              }`}
                            >
                              <span
                                className={`h-2 w-2 rounded-full transition-opacity ${
                                  active ? ef.dot : "bg-zinc-600 opacity-50"
                                }`}
                              />
                              {ef.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label className="block space-y-1.5">
                        <div className="flex justify-between text-xs text-zinc-300">
                          <span>เสียงไกด์</span>
                          <span className="font-mono tabular-nums text-amber-400">
                            {Math.round(synthVolume * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={2.0}
                          step={0.05}
                          value={synthVolume}
                          onChange={(e) => setSynthVolume(parseFloat(e.target.value))}
                          className="studio-range w-full"
                        />
                      </label>

                      {hasLocalBacking && (
                        <label className="block space-y-1.5">
                          <div className="flex justify-between text-xs text-zinc-300">
                            <span>เสียงเพลง MP3</span>
                            <span className="font-mono tabular-nums text-stone-300">
                              {Math.round(backingVolume * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1.2}
                            step={0.05}
                            value={backingVolume}
                            onChange={(e) => setBackingVolume(parseFloat(e.target.value))}
                            className="studio-range w-full"
                          />
                        </label>
                      )}
                    </div>
                  </div>

                  {/* Per-Track Instrument Mixer (MIDI / MusicXML) */}
                  {hasBandScore && bandTracks.length > 0 && (
                    <div className="border-t border-white/[0.07] pt-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-stone-200">
                          Mixer แยกแทร็ก ({bandSourceLabel})
                          {bandEngineStatus.detail && (
                            <span
                              className={`ml-2 inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                bandEngineStatus.mode === "sf2"
                                  ? "bg-emerald-500/20 text-emerald-300"
                                  : bandEngineStatus.mode === "smplr"
                                  ? "bg-amber-500/20 text-amber-300"
                                  : "bg-white/10 text-zinc-300"
                              }`}
                            >
                              {bandEngineStatus.detail}
                            </span>
                          )}
                          <span className="ml-1.5 text-[11px] font-normal text-zinc-400">
                            {audioMixMode === "mix" && !soloTrackId
                              ? "· โหมด Mix เปิดเฉพาะกีตาร์คลอ MP3 อัตโนมัติ"
                              : "· กด Solo หรือ ปิดเสียงรายเครื่องดนตรีได้"}
                          </span>
                        </span>
                        {soloTrackId && (
                          <button
                            type="button"
                            onClick={() => setSoloTrackId(null)}
                            className="cursor-pointer text-[11px] text-amber-300 hover:underline"
                          >
                            ยกเลิก Solo
                          </button>
                        )}
                      </div>

                      {/* MIDI/TAB Start Offset Sync vs MP3 */}
                      {hasLocalBacking && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] px-2.5 py-2 text-[11px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-amber-300">
                              จุดเริ่ม MIDI/TAB เทียบ MP3:
                            </span>
                            <span className="rounded bg-[#0b0c0e] px-2 py-0.5 font-mono font-semibold text-stone-100 tabular-nums">
                              {scoreOffsetMs >= 0 ? "+" : ""}
                              {(scoreOffsetMs / 1000).toFixed(2)}s
                            </span>
                            <button
                              type="button"
                              onClick={() => updateScoreOffsetMs(currentMsRef.current)}
                              className="cursor-pointer rounded border border-emerald-500/45 bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-300 hover:bg-emerald-500/25"
                              title="หยุด MP3 ตรงจังหวะแรกที่กีตาร์ขึ้น แล้วกดปุ่มนี้เพื่อตั้งจุดเริ่ม MIDI/TAB ให้ตรงกัน"
                            >
                              ตั้งเริ่มตรงจุดปัจจุบัน
                            </button>
                            {events.length > 0 && (
                              <button
                                type="button"
                                onClick={() => updateScoreOffsetMs(events[0].timestampMs)}
                                className="cursor-pointer rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 font-medium text-sky-300 hover:bg-sky-500/25"
                                title="ตั้งจุดเริ่ม MIDI/TAB ให้ตรงกับคอร์ดแรกของเนื้อเพลง"
                              >
                                ตรงคอร์ดแรก ({(events[0].timestampMs / 1000).toFixed(1)}s)
                              </button>
                            )}
                          </div>
                          <div className="flex items-center gap-1 font-mono">
                            {[
                              { label: "-0.1s", delta: -100 },
                              { label: "-25ms", delta: -25 },
                              { label: "+25ms", delta: 25 },
                              { label: "+0.1s", delta: 100 },
                            ].map((b) => (
                              <button
                                key={b.label}
                                type="button"
                                onClick={() => updateScoreOffsetMs(scoreOffsetMs + b.delta)}
                                className="cursor-pointer rounded border border-white/15 bg-[#14171d] px-1.5 py-0.5 text-[10px] text-stone-200 hover:border-amber-400/60 hover:text-amber-300"
                              >
                                {b.label}
                              </button>
                            ))}
                            {scoreOffsetMs !== 0 && (
                              <button
                                type="button"
                                onClick={() => updateScoreOffsetMs(0)}
                                className="cursor-pointer rounded border border-white/10 px-1.5 py-0.5 text-[10px] text-zinc-400 hover:text-white"
                              >
                                0
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 text-xs">
                        {bandTracks.map((t) => {
                          const isSolo = soloTrackId === t.trackId;
                          const isMuted = Boolean(mutedTracks[t.trackId]);
                          const isActive = soloTrackId ? isSolo : !isMuted;
                          return (
                            <div
                              key={t.trackId}
                              onClick={() => {
                                setSoloTrackId(null);
                                setMutedTracks((prev) => ({
                                  ...prev,
                                  [t.trackId]: !prev[t.trackId],
                                }));
                              }}
                              className={`cursor-pointer flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 transition-colors ${
                                isSolo
                                  ? "border-sky-400/70 bg-sky-500/15 text-sky-100"
                                  : isActive
                                  ? "border-emerald-500/35 bg-emerald-500/[0.08] text-stone-100 hover:border-emerald-400/60"
                                  : "border-white/[0.05] bg-[#0b0c0e] text-zinc-500 hover:border-white/15"
                              }`}
                              title="คลิกเพื่อเปิด/ปิดแทร็กนี้ (เลือกผสมหลายชิ้นได้)"
                            >
                              <span className="truncate font-medium">{t.name}</span>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSoloTrackId((prev) =>
                                      prev === t.trackId ? null : t.trackId
                                    );
                                  }}
                                  className={`cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10px] font-bold transition-colors ${
                                    isSolo
                                      ? "bg-sky-500 text-zinc-950"
                                      : "bg-white/5 text-zinc-400 hover:text-white"
                                  }`}
                                  title="Solo เฉพาะแทร็กนี้"
                                >
                                  S
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSoloTrackId(null);
                                    setMutedTracks((prev) => ({
                                      ...prev,
                                      [t.trackId]: !prev[t.trackId],
                                    }));
                                  }}
                                  className={`cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10px] font-bold transition-colors ${
                                    isMuted
                                      ? "bg-rose-500/30 text-rose-200"
                                      : "bg-white/5 text-zinc-400 hover:text-white"
                                  }`}
                                  title={isMuted ? "เปิดเสียงแทร็กนี้" : "ปิดเสียงแทร็กนี้"}
                                >
                                  M
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </section>
              )}

              {drawer === "tuner" && <GuitarTunerPanel />}
              {drawer === "chords" && (
                <BlueprintChordGuide
                  uniqueChords={parsed.uniqueChords}
                  transpose={transpose}
                />
              )}
            </>
          );
        })()}
      </main>

      {/* UNIFIED STICKY BOTTOM PLAYER BAR */}
      <div className="sticky bottom-0 z-30 border-t border-white/[0.08] bg-[#101216]/95 backdrop-blur-md">
        <div className="mx-auto max-w-[1440px] px-2 sm:px-3 py-1.5 space-y-1.5">
          {/* 60fps DOM-driven Scrubber */}
          <div className="flex items-center gap-2.5">
            <span
              ref={timeDisplayRef}
              className="font-mono text-[11px] text-stone-300 tabular-nums w-10"
            >
              00:00
            </span>
            <input
              ref={scrubberRef}
              type="range"
              min={0}
              max={Math.max(1000, Math.round(durationMs))}
              step={100}
              defaultValue={0}
              onChange={(e) => handleSeekMs(parseInt(e.target.value, 10))}
              aria-label="ตำแหน่งเวลาเพลง"
              className="studio-range flex-1"
            />
            <span className="font-mono text-[11px] text-zinc-500 tabular-nums w-10 text-right">
              {formatTime(durationMs)}
            </span>
          </div>

          {/* Controls Row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={startingAudio}
                onClick={togglePlay}
                className="cursor-pointer inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 text-xs sm:text-sm font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-75 transition-colors"
                title="เล่น / หยุด (Spacebar)"
              >
                {startingAudio ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    เตรียมเสียง...
                  </>
                ) : countInBeat !== null ? (
                  <span className="font-mono text-sm font-extrabold tabular-nums">
                    นับ {countInBeat}
                  </span>
                ) : isPlaying ? (
                  <>
                    <Pause className="h-3.5 w-3.5 fill-current" />
                    หยุด
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5 fill-current" />
                    เล่นเพลง
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => handleSeekMs(loopStartMs ?? 0)}
                className="cursor-pointer inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#181b21] text-zinc-300 hover:border-white/20 hover:text-white transition-colors"
                title="เริ่มใหม่ (Backspace)"
                aria-label="เริ่มใหม่"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (loopStartMs !== null || loopEndMs !== null) {
                    setLoopStartMs(null);
                    setLoopEndMs(null);
                    setLoopSelectMode("idle");
                  } else {
                    setLoopSelectMode("pick-a");
                  }
                }}
                className={`cursor-pointer inline-flex h-9 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                  loopSelectMode !== "idle" || loopEndMs !== null
                    ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                    : "border-white/10 bg-[#181b21] text-zinc-300 hover:border-white/20 hover:text-white"
                }`}
              >
                <Repeat className="h-3.5 w-3.5" />
                {loopSelectMode === "pick-a"
                  ? "เลือก A"
                  : loopSelectMode === "pick-b"
                  ? "เลือก B"
                  : loopEndMs !== null
                  ? "Loop A–B"
                  : "A–B"}
              </button>
              <span
                className={`hidden md:inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 font-mono text-[10px] ${
                  !mediaLoaded
                    ? "border-white/10 bg-[#14171d] text-zinc-400"
                    : audioMixMode === "guide" && bandEngineStatus.mode === "smplr"
                    ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                    : "border-emerald-500/30 bg-emerald-500/[0.08] text-emerald-300"
                }`}
                title="แหล่งเสียงและนาฬิกาหลักที่กำลังใช้งาน"
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    !mediaLoaded
                      ? "bg-zinc-500 animate-pulse"
                      : audioMixMode === "guide" && bandEngineStatus.mode === "smplr"
                      ? "bg-amber-400"
                      : "bg-emerald-400"
                  }`}
                />
                {!mediaLoaded
                  ? "กำลังโหลดสื่อ..."
                  : audioMixMode === "backing"
                  ? "เสียง: MP3"
                  : audioMixMode === "mix"
                  ? `เสียง: MP3 + ${bandSourceLabel || "ไกด์"}`
                  : hasBandScore
                  ? bandEngineStatus.mode === "sf2"
                    ? "เสียง: SF2 AudioWorklet"
                    : bandEngineStatus.mode === "smplr"
                    ? "เสียง: Fallback smplr"
                    : `เสียง: ${bandSourceLabel || "MIDI"} พร้อม`
                  : "เสียง: กีตาร์ไกด์"}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <div className="hidden md:flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-[#0b0c0e] p-0.5 font-mono">
                <button
                  type="button"
                  onClick={() => setTranspose((t) => Math.max(-11, t - 1))}
                  className="cursor-pointer rounded px-1.5 py-1 text-zinc-400 hover:text-white"
                  title="ลดคีย์"
                >
                  −
                </button>
                <span className="px-1 text-amber-400 font-semibold tabular-nums">
                  {transpose === 0 ? "Key 0" : transpose > 0 ? `+${transpose}` : transpose}
                </span>
                <button
                  type="button"
                  onClick={() => setTranspose((t) => Math.min(11, t + 1))}
                  className="cursor-pointer rounded px-1.5 py-1 text-zinc-400 hover:text-white"
                  title="เพิ่มคีย์"
                >
                  +
                </button>
                <button
                  type="button"
                  onClick={() => setTranspose((t) => (t === -2 ? 0 : -2))}
                  className={`cursor-pointer ml-0.5 rounded-md px-2 py-1 font-sans text-[11px] font-medium transition-colors ${
                    transpose === -2
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "text-zinc-400 hover:text-stone-200"
                  }`}
                  title="โหมดคอร์ดง่ายไม่ทาบ (Key G / หนีบ Capo ช่อง 2 เล่นกับ MP3 เดิมได้)"
                >
                  Capo 2
                </button>
              </div>

              <div className="flex rounded-lg border border-white/[0.08] bg-[#0b0c0e] p-0.5 font-mono">
                {[0.5, 0.75, 0.85, 1.0].map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setPlaybackRate(r)}
                    className={`cursor-pointer rounded-md px-2 py-1 transition-colors ${
                      playbackRate === r
                        ? "bg-[#232730] text-amber-400 font-semibold"
                        : "text-zinc-400 hover:text-stone-200"
                    }`}
                  >
                    {r}x
                  </button>
                ))}
              </div>

              {hasLocalBacking && (
                <div className="hidden lg:flex items-center gap-1.5 pl-2 border-l border-white/10">
                  <Sliders className="h-3.5 w-3.5 text-zinc-400" />
                  <span className="text-zinc-400">ตัดเสียงร้อง</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={vocalCut}
                    onChange={(e) => setVocalCut(parseFloat(e.target.value))}
                    aria-label="ระดับการตัดเสียงร้อง"
                    className="studio-range w-16"
                  />
                  <span className="font-mono text-stone-300 tabular-nums w-7">
                    {Math.round(vocalCut * 100)}%
                  </span>
                  {vocalStemBlob && (
                    <>
                      <span className="text-zinc-400 ml-1">ร้อง</span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={vocalStemMix}
                        onChange={(e) => setVocalStemMix(parseFloat(e.target.value))}
                        aria-label="ระดับเสียงร้อง"
                        className="studio-range w-14"
                      />
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <AppFooter onOpenAbout={() => setAboutOpen(true)} />
      <AboutGuideModal open={aboutOpen} onClose={() => setAboutOpen(false)} />
    </div>
  );
}
