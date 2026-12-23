"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Play,
  Pause,
  Square,
  Rewind,
  FastForward,
  Save,
  ZoomIn,
  ZoomOut,
  Hand,
  Undo2,
  Sliders,
  Crosshair,
  Clock,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Guitar,
  Sparkles,
  Loader2,
  Scissors,
  Download,
} from "lucide-react";
import type { ChordEvent, ParsedLine, StrumPatternId } from "@/types/studio";
import { BackingAudioEngine, type WaveformData } from "@/lib/audio/backing-engine";
import {
  autoAlignChordsFromBlob,
  estimateMidiOffsetFromAudio,
} from "@/lib/audio/chord-aligner";
import {
  detectSectionAnchorsWithAI,
  type SectionAnchorDescriptor,
} from "@/lib/ai-chord-helper";
import {
  autoTrimSilenceBlob,
  cutMiddleAudioBlob,
  trimAudioBlob,
} from "@/lib/audio/audio-trimmer";
import {
  MultiTrackSyncTimeline,
  type DragAffectMode,
} from "@/components/MultiTrackSyncTimeline";
import { getChordDefinition } from "@/lib/chord-db";
import { STRUM_PATTERNS } from "@/lib/strum-patterns";
import { getLocalMedia } from "@/lib/local-db";
import {
  alignLyricsToMusicXmlChords,
  parseMusicXmlScore,
  type BandScoreNote,
  type XmlChordChange,
} from "@/lib/musicxml-parser";
import { parseMidiFile } from "@/lib/audio/midi-parser";
import { parseChordSheet } from "@/lib/chord-parser";
import { BandScorePlayer } from "@/lib/audio/band-synth";
import {
  chokeRingingGuitarStrings,
  preloadGuitarSamples,
  strumChord,
  unlockAudioContext,
} from "@/lib/audio/strum-synth";

interface TapToSyncEditorProps {
  songId: string;
  songTitle?: string;
  bpm: number;
  lines: ParsedLine[];
  chordEvents: ChordEvent[];
  waveform: WaveformData | null;
  backingBlob: Blob | null;
  onEventsChange: (events: ChordEvent[]) => void;
  onSaveToDb: (events: ChordEvent[]) => Promise<void>;
  rawChordText?: string;
  onRawChordTextChange?: (nextRawText: string, nextEvents: ChordEvent[], msg: string) => void;
  onBackingBlobReplaced?: (newBlob: Blob, newWaveform: WaveformData) => Promise<void> | void;
  strumPattern?: StrumPatternId;
  sectionStrums?: Record<string, StrumPatternId>;
  onStrumPatternChange?: (pattern: StrumPatternId) => void;
  onSectionStrumChange?: (sectionLabel: string, pattern: StrumPatternId | null) => void;
  onSectionStrumsDetected?: (
    sectionStrums: Record<string, StrumPatternId>,
    globalPattern: StrumPatternId
  ) => void;
}

type ShiftScope = "all" | "from-cursor" | "single";

const STRING_LABELS = ["e", "B", "G", "D", "A", "E"] as const;
const STRING_COLORS = [
  "border-sky-400/70 bg-sky-500/20 text-sky-200",
  "border-violet-400/70 bg-violet-500/20 text-violet-200",
  "border-amber-400/70 bg-amber-500/20 text-amber-200",
  "border-rose-400/70 bg-rose-500/20 text-rose-200",
  "border-emerald-400/70 bg-emerald-500/20 text-emerald-200",
  "border-orange-400/70 bg-orange-500/20 text-orange-200",
] as const;

function formatMs(ms: number): string {
  const safe = Math.max(0, ms);
  const totalSec = Math.floor(safe / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  const tenths = Math.floor((safe % 1000) / 100);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
}

export function TapToSyncEditor({
  songId,
  songTitle,
  bpm,
  lines,
  chordEvents,
  waveform,
  backingBlob,
  onEventsChange,
  onSaveToDb,
  rawChordText = "",
  onRawChordTextChange,
  onBackingBlobReplaced,
  strumPattern = "pop",
  sectionStrums = {},
  onStrumPatternChange,
  onSectionStrumChange,
  onSectionStrumsDetected,
}: TapToSyncEditorProps) {
  const engineRef = useRef<BackingAudioEngine | null>(null);
  const eventsRef = useRef<ChordEvent[]>(chordEvents);
  eventsRef.current = chordEvents;

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [cursorIndex, setCursorIndex] = useState(0);
  const [shiftScope, setShiftScope] = useState<ShiftScope>("all");
  const [dragAffectMode, setDragAffectMode] = useState<DragAffectMode>("ripple");
  const [zoom, setZoom] = useState(1);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [highwayDragging, setHighwayDragging] = useState(false);
  const highwayDragRef = useRef<{
    idx: number;
    startX: number;
    moved: boolean;
    anchorMs: number;
    baseEvents: ChordEvent[];
    targetIndices: number[];
    chord: string;
  } | null>(null);

  // Audio mix: Backing track + Guitar Guide synth + MIDI score
  const [guideEnabled, setGuideEnabled] = useState(true);
  const [guideVolume, setGuideVolume] = useState(0.85);
  const [backingVolume, setBackingVolume] = useState(0.9);
  const [midiVolume, setMidiVolume] = useState(1.4);
  const [vocalCut, setVocalCut] = useState(0);
  const [lowCutHz, setLowCutHz] = useState(200);

  // Shift tracking & full multi-part undo stack (events + MIDI offset + lyric offset + Wave blob)
  const [cumulativeShiftMs, setCumulativeShiftMs] = useState(0);
  const [undoStack, setUndoStack] = useState<
    Array<{
      events: ChordEvent[];
      midiOffsetMs: number;
      lyricOffsetMs: number;
      wave?: { blob: Blob; waveform: WaveformData | null };
    }>
  >([]);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [lastShiftMsg, setLastShiftMsg] = useState<string | null>(null);
  const [autoSyncing, setAutoSyncing] = useState(false);
  const [aiPinning, setAiPinning] = useState(false);
  const [trimmingWave, setTrimmingWave] = useState(false);
  const [cutMarkAMs, setCutMarkAMs] = useState<number | null>(null);
  const [lyricClickMode, setLyricClickMode] = useState<"mark" | "seek">("mark");
  const [showBottomLyricList, setShowBottomLyricList] = useState(false);
  const [midiMiniNotes, setMidiMiniNotes] = useState<BandScoreNote[]>([]);
  const [xmlRhythmChords, setXmlRhythmChords] = useState<XmlChordChange[]>([]);
  const [editingRowIdx, setEditingRowIdx] = useState<number | null>(null);
  const [editingRowDraft, setEditingRowDraft] = useState("");
  const [mp3AudioEnabled, setMp3AudioEnabled] = useState(true);
  const [midiAudioEnabled, setMidiAudioEnabled] = useState(false);
  const [lyricOffsetMs, setLyricOffsetMs] = useState<number>(() => {
    if (typeof window === "undefined") return 0;
    const saved = window.localStorage.getItem(`guitar-studio-lyric-offset-${songId}`);
    const n = saved ? parseInt(saved, 10) : 0;
    return Number.isFinite(n) ? n : 0;
  });
  // Shared MIDI / TAB start offset key (`guitar-studio-score-offset-${songId}`) also read by PracticeStudioClient
  const [midiOffsetMs, setMidiOffsetMs] = useState<number>(() => {
    if (typeof window === "undefined") return 0;
    const saved = window.localStorage.getItem(`guitar-studio-score-offset-${songId}`);
    const n = saved ? parseInt(saved, 10) : 0;
    return Number.isFinite(n) ? n : 0;
  });
  const midiPlayerRef = useRef<BandScorePlayer | null>(null);
  const midiOffsetMsRef = useRef(midiOffsetMs);
  midiOffsetMsRef.current = midiOffsetMs;

  const pushHistory = useCallback(
    (snapshot: ChordEvent[], includeWave = false) => {
      setUndoStack((prev) => [
        ...prev.slice(-29),
        {
          events: snapshot.map((ev) => ({ ...ev })),
          midiOffsetMs,
          lyricOffsetMs,
          ...(includeWave && backingBlob ? { wave: { blob: backingBlob, waveform } } : {}),
        },
      ]);
    },
    [midiOffsetMs, lyricOffsetMs, backingBlob, waveform]
  );

  const handleMidiOffsetChange = useCallback(
    (nextMs: number, recordHistory = true) => {
      const rounded = Math.round(nextMs);
      if (recordHistory) pushHistory(eventsRef.current);
      setMidiOffsetMs(rounded);
      if (typeof window !== "undefined") {
        window.localStorage.setItem(`guitar-studio-score-offset-${songId}`, String(rounded));
      }
      midiPlayerRef.current?.syncClock(currentMs - rounded, true);
      setLastShiftMsg(
        `ตั้งจุดเริ่ม MIDI/TAB เป็น ${rounded >= 0 ? "+" : ""}${(rounded / 1000).toFixed(2)}s (ใช้ค่านี้ในหน้าห้องซ้อมอัตโนมัติ)`
      );
    },
    [songId, currentMs, pushHistory]
  );

  const handleLyricOffsetChange = useCallback(
    (nextMs: number, recordHistory = true) => {
      const rounded = Math.round(nextMs);
      if (recordHistory) pushHistory(eventsRef.current);
      setLyricOffsetMs(rounded);
      if (typeof window !== "undefined") {
        window.localStorage.setItem(`guitar-studio-lyric-offset-${songId}`, String(rounded));
      }
      setLastShiftMsg(
        `ปรับ Offset เฉพาะเนื้อเพลงเป็น ${rounded >= 0 ? "+" : ""}${(rounded / 1000).toFixed(1)}s`
      );
    },
    [songId, pushHistory]
  );

  // Load MIDI or MusicXML from IndexedDB to pre-render the MIDI Mini-Track & allow MP3/MIDI audio switching
  useEffect(() => {
    let cancelled = false;
    getLocalMedia(songId).then(async (asset) => {
      if (cancelled || !asset) return;
      let notes: BandScoreNote[] = [];
      let isMidi = false;
      let rawMidiBuf: ArrayBuffer | null = null;
      const trackChMap: Record<string, number[]> = {};
      if (asset.midiBlob) {
        try {
          rawMidiBuf = await asset.midiBlob.arrayBuffer();
          const parsedMidi = parseMidiFile(rawMidiBuf);
          notes = parsedMidi.notes;
          for (const t of parsedMidi.tracks) trackChMap[t.trackId] = t.channels;
          isMidi = true;
        } catch {
          // fallback to MusicXML
        }
      }
      if (asset.musicXmlBlob) {
        try {
          const parsedXml = parseMusicXmlScore(await asset.musicXmlBlob.text());
          if (!cancelled && parsedXml.rhythmChords.length > 0) {
            setXmlRhythmChords(parsedXml.rhythmChords);
          }
          if (notes.length === 0) {
            notes = parsedXml.bandNotes;
          }
        } catch {
          // ignore
        }
      }
      if (!cancelled && notes.length > 0) {
        setMidiMiniNotes(notes);
        const bp = new BandScorePlayer();
        bp.setNotes(notes, isMidi);
        if (rawMidiBuf && isMidi) {
          bp.setMidiBinary(rawMidiBuf, trackChMap);
        }
        midiPlayerRef.current = bp;
        void bp.preload();
      }
    });
    return () => {
      cancelled = true;
      midiPlayerRef.current?.dispose();
      midiPlayerRef.current = null;
    };
  }, [songId]);

  // Live volume & playbackRate updates without restarting MIDI playback
  useEffect(() => {
    midiPlayerRef.current?.setVolume(midiVolume);
  }, [midiVolume]);

  useEffect(() => {
    midiPlayerRef.current?.setPlaybackRate(playbackRate);
  }, [playbackRate]);

  // Start / pause MIDI playback cleanly when play state or toggle changes
  useEffect(() => {
    const bp = midiPlayerRef.current;
    if (!bp || midiMiniNotes.length === 0) return;
    bp.setVolume(midiVolume);
    bp.setPlaybackRate(playbackRate);
    if (isPlaying && midiAudioEnabled) {
      void bp.play(currentMs - midiOffsetMsRef.current, playbackRate);
    } else {
      bp.pause();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, midiAudioEnabled, midiMiniNotes.length]);
  const prevWaveBackupRef = useRef<{ blob: Blob; waveform: WaveformData | null } | null>(null);

  const lastStrummedEventIdRef = useRef<string | null>(null);
  const lineRowRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  // Fallback virtual timer when no local audio blob is uploaded
  const timerStartRef = useRef<number>(0);
  const timerBaseMsRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);

  // Map eventId -> index in chordEvents
  const eventIndexById = useMemo(() => {
    const map = new Map<string, number>();
    chordEvents.forEach((ev, idx) => map.set(ev.id, idx));
    return map;
  }, [chordEvents]);

  // Map eventId -> lyric context snippet
  const lyricSnippetByEventId = useMemo(() => {
    const map = new Map<string, string>();
    for (const line of lines) {
      if (line.isSectionHeader) continue;
      for (let i = 0; i < line.segments.length; i++) {
        const seg = line.segments[i];
        if (!seg.eventId) continue;
        const own = seg.lyric.trim();
        const next = line.segments[i + 1]?.lyric?.trim() || "";
        const combined = own || next;
        map.set(seg.eventId, combined.slice(0, 28));
      }
    }
    return map;
  }, [lines]);

  // Active playing chord at `currentMs` (handles even out-of-order timestamps)
  const playingEventIndex = useMemo(() => {
    if (chordEvents.length === 0) return -1;
    let bestIdx = -1;
    let bestTs = -1;
    for (let i = 0; i < chordEvents.length; i++) {
      const ts = chordEvents[i].timestampMs;
      if (ts <= currentMs && ts >= bestTs) {
        bestTs = ts;
        bestIdx = i;
      }
    }
    return bestIdx;
  }, [chordEvents, currentMs]);

  const playingEvent = playingEventIndex >= 0 ? chordEvents[playingEventIndex] : null;
  const playingLineIndex = playingEvent ? playingEvent.lineIndex : -1;

  // Trigger Guitar Guide strum right when playback crosses each chord timestamp
  useEffect(() => {
    if (!guideEnabled) {
      chokeRingingGuitarStrings();
      return;
    }
    if (!isPlaying || !playingEvent) return;
    if (lastStrummedEventIdRef.current === playingEvent.id) return;
    lastStrummedEventIdRef.current = playingEvent.id;

    const def = getChordDefinition(playingEvent.chord);
    if (def) {
      void strumChord(def, "down", undefined, {
        tone: "acoustic",
        effects: ["clean"],
        volume: guideVolume,
      });
    }
  }, [isPlaying, guideEnabled, playingEvent, guideVolume]);

  // Current & next lyric lines for teleprompter
  const { currentLyricLine, nextLyricLine, currentSectionLabel } = useMemo(() => {
    let secLabel = "";
    let curLine: ParsedLine | null = null;
    let nextLine: ParsedLine | null = null;

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.isSectionHeader && l.sectionLabel) {
        if (playingLineIndex === -1 || l.lineIndex <= playingLineIndex) {
          secLabel = l.sectionLabel;
        }
      }
      if (l.lineIndex === playingLineIndex) {
        curLine = l;
        for (let j = i + 1; j < lines.length; j++) {
          if (!lines[j].isSectionHeader) {
            nextLine = lines[j];
            break;
          }
        }
        break;
      }
    }

    if (!curLine) {
      const firstPlayable = lines.find((l) => !l.isSectionHeader) ?? null;
      curLine = firstPlayable;
      if (firstPlayable) {
        const idx = lines.indexOf(firstPlayable);
        nextLine = lines.slice(idx + 1).find((l) => !l.isSectionHeader) ?? null;
      }
    }

    return {
      currentLyricLine: curLine,
      nextLyricLine: nextLine,
      currentSectionLabel: secLabel,
    };
  }, [lines, playingLineIndex]);

  // Auto-scroll lyric sheet while playing
  useEffect(() => {
    if (!isPlaying || playingLineIndex < 0) return;
    const el = lineRowRefs.current.get(playingLineIndex);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [isPlaying, playingLineIndex]);

  useEffect(() => {
    let lastUiTickAt = 0;
    const engine = new BackingAudioEngine({
      onTimeUpdate: (ms) => {
        midiPlayerRef.current?.syncClock(ms - midiOffsetMsRef.current);
        const now = performance.now();
        // Throttle Edit Sync React state to ~15fps (every 65ms) so heavy 3-track DOM + lyric list never lag behind MP3
        if (now - lastUiTickAt >= 65) {
          lastUiTickAt = now;
          setCurrentMs(ms);
        }
      },
      onEnded: () => setIsPlaying(false),
    });
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (backingBlob && engineRef.current) {
      engineRef.current.loadBackingBlob(backingBlob).then((dur) => {
        if (!cancelled) {
          setDurationMs(dur || (waveform ? waveform.durationSec * 1000 : 0));
        }
      });
    } else {
      const estimatedMs = Math.max(
        30000,
        chordEvents.length * ((60000 / Math.max(40, bpm)) * 4)
      );
      setDurationMs(estimatedMs);
    }
    return () => {
      cancelled = true;
    };
  }, [backingBlob, waveform, chordEvents.length, bpm]);

  useEffect(() => {
    engineRef.current?.setVocalRemoval(vocalCut, lowCutHz, 6500);
  }, [vocalCut, lowCutHz]);

  useEffect(() => {
    engineRef.current?.setBackingVolume(mp3AudioEnabled ? backingVolume : 0);
  }, [backingVolume, mp3AudioEnabled]);

  useEffect(() => {
    engineRef.current?.setPlaybackRate(playbackRate);
  }, [playbackRate]);

  const stopVirtualClock = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const togglePlay = useCallback(async () => {
    if (guideEnabled) {
      void unlockAudioContext().then(() => preloadGuitarSamples());
    }

    if (backingBlob && engineRef.current) {
      if (isPlaying) {
        engineRef.current.pause();
        setIsPlaying(false);
      } else {
        lastStrummedEventIdRef.current = null;
        await engineRef.current.play();
        setIsPlaying(true);
      }
      return;
    }

    if (isPlaying) {
      stopVirtualClock();
      timerBaseMsRef.current = currentMs;
      setIsPlaying(false);
    } else {
      lastStrummedEventIdRef.current = null;
      timerStartRef.current = performance.now();
      timerBaseMsRef.current = currentMs;
      setIsPlaying(true);
      const tick = () => {
        const nextMs = timerBaseMsRef.current + (performance.now() - timerStartRef.current);
        setCurrentMs(nextMs);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    }
  }, [backingBlob, isPlaying, currentMs, guideEnabled, stopVirtualClock]);

  useEffect(() => () => stopVirtualClock(), [stopVirtualClock]);

  const handleSeek = (ms: number) => {
    const clamped = Math.max(0, Math.min(durationMs || ms, ms));
    lastStrummedEventIdRef.current = null;
    setCurrentMs(clamped);
    timerBaseMsRef.current = clamped;
    timerStartRef.current = performance.now();
    engineRef.current?.seekMs(clamped);
    midiPlayerRef.current?.syncClock(clamped - midiOffsetMsRef.current, true);
  };

  const getLiveMs = useCallback(() => {
    return Math.round(
      backingBlob && engineRef.current
        ? engineRef.current.getCurrentTimeMs()
        : currentMs
    );
  }, [backingBlob, currentMs]);

  const applyEventsUpdate = useCallback(
    (next: ChordEvent[]) => {
      eventsRef.current = next;
      onEventsChange(next);
      setSavedNotice(false);
    },
    [onEventsChange]
  );

  const handleStampChord = useCallback(() => {
    const current = eventsRef.current;
    if (current.length === 0 || cursorIndex >= current.length) return;
    pushHistory(current);
    const stampMs = getLiveMs();
    const updated = current.map((ev, idx) =>
      idx === cursorIndex ? { ...ev, timestampMs: stampMs } : ev
    );
    applyEventsUpdate(updated);
    setCursorIndex((prev) => Math.min(current.length - 1, prev + 1));
    setLastShiftMsg(`ประทับเวลา ${current[cursorIndex].chord} = ${formatMs(stampMs)}`);
  }, [cursorIndex, getLiveMs, pushHistory, applyEventsUpdate]);

  const handleShiftTime = useCallback(
    (deltaMs: number, overrideMode?: DragAffectMode) => {
      const current = eventsRef.current;
      if (current.length === 0) return;

      pushHistory(current);
      const effectiveScope: ShiftScope = overrideMode
        ? overrideMode === "all"
          ? "all"
          : overrideMode === "ripple"
          ? "from-cursor"
          : "single"
        : shiftScope;

      const updated = current.map((ev, idx) => {
        const shouldShift =
          effectiveScope === "all" ||
          (effectiveScope === "from-cursor" && idx >= cursorIndex) ||
          (effectiveScope === "single" && idx === cursorIndex);
        if (!shouldShift) return ev;
        return {
          ...ev,
          timestampMs: Math.max(0, Math.round(ev.timestampMs + deltaMs)),
        };
      });

      applyEventsUpdate(updated);
      setCumulativeShiftMs((prev) => {
        const nextTotal = prev + deltaMs;
        const totalSign = nextTotal >= 0 ? "+" : "";
        const stepSign = deltaMs >= 0 ? "+" : "";
        const scopeLabel =
          effectiveScope === "all"
            ? "ทั้งเพลง"
            : effectiveScope === "from-cursor"
            ? `ตั้งแต่ #${cursorIndex + 1} (${current[cursorIndex]?.chord ?? ""}) ลงไป`
            : `เฉพาะ #${cursorIndex + 1} (${current[cursorIndex]?.chord ?? ""})`;
        setLastShiftMsg(
          `เลื่อน ${stepSign}${(deltaMs / 1000).toFixed(1)}s · สะสม ${totalSign}${(
            nextTotal / 1000
          ).toFixed(1)}s (${scopeLabel})`
        );
        return nextTotal;
      });
    },
    [shiftScope, cursorIndex, pushHistory, applyEventsUpdate]
  );

  const handleSnapEventToNow = (targetIdx: number, mode: DragAffectMode) => {
    const current = eventsRef.current;
    const target = current[targetIdx];
    if (!target) return;

    pushHistory(current);
    const nowMs = getLiveMs();
    const deltaMs = nowMs - target.timestampMs;

    const updated = current.map((ev, idx) => {
      const shouldMove =
        mode === "all" ||
        (mode === "ripple" && idx >= targetIdx) ||
        (mode === "single" && idx === targetIdx);
      if (!shouldMove) return ev;
      return { ...ev, timestampMs: Math.max(0, Math.round(ev.timestampMs + deltaMs)) };
    });

    setCursorIndex(targetIdx);
    applyEventsUpdate(updated);
    setCumulativeShiftMs((prev) => prev + deltaMs);
    const sign = deltaMs >= 0 ? "+" : "";
    const modeLabel =
      mode === "all"
        ? "ทั้งเพลง"
        : mode === "ripple"
        ? "ดันท่อนหลังตาม"
        : "เฉพาะจุดนี้";
    setLastShiftMsg(
      `ปักหมุด #${targetIdx + 1} (${target.chord}) ตรง ${formatMs(nowMs)} (${modeLabel} ${sign}${(
        deltaMs / 1000
      ).toFixed(1)}s)`
    );
  };

  const handleSnapCursorToNow = (shiftFollowing: boolean) => {
    handleSnapEventToNow(cursorIndex, shiftFollowing ? "ripple" : "single");
  };

  const handleUndoEdit = async () => {
    if (undoStack.length === 0) {
      setCursorIndex((prev) => Math.max(0, prev - 1));
      return;
    }
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    applyEventsUpdate(previous.events);
    setMidiOffsetMs(previous.midiOffsetMs);
    setLyricOffsetMs(previous.lyricOffsetMs);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(`guitar-studio-score-offset-${songId}`, String(previous.midiOffsetMs));
      window.localStorage.setItem(`guitar-studio-lyric-offset-${songId}`, String(previous.lyricOffsetMs));
    }
    midiPlayerRef.current?.syncClock(currentMs - previous.midiOffsetMs);

    if (previous.wave && previous.wave.waveform) {
      await onBackingBlobReplaced?.(previous.wave.blob, previous.wave.waveform);
      setDurationMs(Math.round(previous.wave.waveform.durationSec * 1000));
      setLastShiftMsg("ย้อนกลับ 1 ขั้น (คืน Wave MP3 + MIDI + คอร์ด + เนื้อเพลง) แล้ว");
    } else {
      setLastShiftMsg("ย้อนกลับ 1 ขั้นแล้ว");
    }
  };

  const handleStop = () => {
    if (backingBlob && engineRef.current) {
      engineRef.current.pause();
    } else {
      stopVirtualClock();
    }
    setIsPlaying(false);
    handleSeek(0);
  };

  const handleJumpNextChord = () => {
    const nextIdx = chordEvents.findIndex((ev) => ev.timestampMs > currentMs + 80);
    if (nextIdx >= 0) {
      setCursorIndex(nextIdx);
      handleSeek(chordEvents[nextIdx].timestampMs);
      previewChordSound(chordEvents[nextIdx].chord);
    } else if (durationMs > 0) {
      handleSeek(durationMs);
    }
  };

  const handleResetToBpm = () => {
    const current = eventsRef.current;
    pushHistory(current);
    const msPerBar = (60000 / Math.max(40, bpm)) * 4;
    const resetEvents = current.map((ev, idx) => ({
      ...ev,
      timestampMs: Math.round(idx * msPerBar),
    }));
    applyEventsUpdate(resetEvents);
    setCumulativeShiftMs(0);
    setCursorIndex(0);
    handleSeek(0);
    setLastShiftMsg(`รีเซ็ตเวลาตาม BPM (${bpm}) แล้ว`);
  };

  // Spacebar shortcut to tap-sync while focused on editor
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.tagName === "BUTTON")
      ) {
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        handleStampChord();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleStampChord]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveToDb(eventsRef.current);
      setSavedNotice(true);
      setCumulativeShiftMs(0);
      setLastShiftMsg("บันทึกเวลา Sync เรียบร้อย");
    } finally {
      setSaving(false);
    }
  };

  const previewChordSound = (chordName: string) => {
    if (!guideEnabled) return;
    const def = getChordDefinition(chordName);
    if (def) {
      void strumChord(def, "down", undefined, {
        tone: "acoustic",
        effects: ["clean"],
        volume: guideVolume,
      });
    }
  };

  const selectedEvent = chordEvents[cursorIndex] ?? null;
  const nextEvent = chordEvents[cursorIndex + 1] ?? null;
  const selectedSnippet = selectedEvent
    ? lyricSnippetByEventId.get(selectedEvent.id) || ""
    : "";

  // Visible window for the Note-Time Highway (around playhead at 140px)
  const PLAYHEAD_X = 140;
  const pxPerMs = 0.11 * Math.min(zoom, 4); // Smooth Note-Time scroll scale
  const visibleEvents = useMemo(() => {
    const windowBeforeMs = PLAYHEAD_X / pxPerMs + 1200;
    const windowAfterMs = 1100 / pxPerMs + 1500;
    return chordEvents
      .map((ev, idx) => ({ ev, idx }))
      .filter(
        ({ ev }) =>
          ev.timestampMs >= currentMs - windowBeforeMs &&
          ev.timestampMs <= currentMs + windowAfterMs
      );
  }, [chordEvents, currentMs, pxPerMs]);

  // Dragging chords directly on the Note-Time Highway (3) onto the yellow playhead line
  useEffect(() => {
    if (!highwayDragging) return;
    const onMove = (e: PointerEvent) => {
      const drag = highwayDragRef.current;
      if (!drag) return;
      const dx = e.clientX - drag.startX;
      if (!drag.moved && Math.abs(dx) < 4) return;
      if (!drag.moved) {
        drag.moved = true;
        pushHistory(drag.baseEvents);
      }

      let deltaMs = dx / pxPerMs;
      // Magnetic snap to playhead when within 12px
      const projectedMs = drag.anchorMs + deltaMs;
      if (Math.abs((projectedMs - currentMs) * pxPerMs) <= 12) {
        deltaMs = currentMs - drag.anchorMs;
      }

      const targetSet = new Set(drag.targetIndices);
      const updated = drag.baseEvents.map((ev, idx) =>
        targetSet.has(idx)
          ? { ...ev, timestampMs: Math.max(0, Math.round(ev.timestampMs + deltaMs)) }
          : ev
      );
      applyEventsUpdate(updated);
      const sign = deltaMs >= 0 ? "+" : "";
      setLastShiftMsg(
        `ลากคอร์ด ${drag.chord} บน Note-Time ${sign}${(deltaMs / 1000).toFixed(1)}s → ${formatMs(
          Math.max(0, drag.anchorMs + deltaMs)
        )}`
      );
    };

    const onUp = () => {
      const drag = highwayDragRef.current;
      if (drag && !drag.moved) {
        setCursorIndex(drag.idx);
        handleSeek(drag.anchorMs);
        previewChordSound(drag.chord);
      }
      highwayDragRef.current = null;
      setHighwayDragging(false);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [highwayDragging, pxPerMs, currentMs, pushHistory, applyEventsUpdate]);

  const startHighwayChordDrag = (e: React.PointerEvent, ev: ChordEvent, idx: number) => {
    e.stopPropagation();
    const current = eventsRef.current;
    const targetIndices =
      dragAffectMode === "all"
        ? current.map((_, i) => i)
        : dragAffectMode === "ripple"
        ? current.map((_, i) => i).filter((i) => i >= idx)
        : [idx];

    highwayDragRef.current = {
      idx,
      startX: e.clientX,
      moved: false,
      anchorMs: ev.timestampMs,
      baseEvents: current.map((item) => ({ ...item })),
      targetIndices,
      chord: ev.chord,
    };
    setHighwayDragging(true);
  };

  const handleAutoSyncFromAudio = async () => {
    if (!backingBlob || autoSyncing || eventsRef.current.length === 0) return;
    if (isPlaying) handleStop();
    setAutoSyncing(true);
    setLastShiftMsg(
      midiMiniNotes.length > 0
        ? "ขั้น 1/2: กำลังเทียบหัวเสียง MIDI กับ Wave MP3..."
        : "กำลังวิเคราะห์คลื่นเสียง Chroma เพื่อจัดเวลาคอร์ดอัตโนมัติ..."
    );
    await new Promise((r) => setTimeout(r, 20));
    try {
      pushHistory(eventsRef.current);

      // 2-Stage Wave ↔ MIDI Auto-Sync when MIDI/MusicXML score is present
      if (midiMiniNotes.length > 0) {
        const { offsetMs, confidencePct } = await estimateMidiOffsetFromAudio(
          backingBlob,
          midiMiniNotes
        );
        setMidiOffsetMs(offsetMs);
        if (typeof window !== "undefined") {
          window.localStorage.setItem(
            `guitar-studio-score-offset-${songId}`,
            String(offsetMs)
          );
        }
        midiPlayerRef.current?.syncClock(currentMs - offsetMs);

        // Stage 2: If MusicXML rhythm chords exist, lock Track 2 (Chords) + Track 3 (Lyrics) straight to Wave+MIDI!
        if (xmlRhythmChords.length > 0) {
          setLastShiftMsg("ขั้น 2/2: กำลัง snap คอร์ด + เนื้อเพลงเข้ากับแกน Wave + MIDI...");
          const shiftedXmlChords = xmlRhythmChords.map((c) => ({
            ...c,
            timestampMs: Math.max(0, c.timestampMs + offsetMs),
          }));
          const { aligned, matchedCount } = alignLyricsToMusicXmlChords(
            eventsRef.current,
            shiftedXmlChords,
            durationMs || 240000
          );
          applyEventsUpdate(aligned);
          handleLyricOffsetChange(0, false);
          setLastShiftMsg(
            `Auto-Sync (Wave ↔ MIDI) เสร็จแล้ว: ล็อก MIDI/TAB ${offsetMs >= 0 ? "+" : ""}${(
              offsetMs / 1000
            ).toFixed(2)}s (~${confidencePct}%) · ซิงก์คอร์ด+เนื้อ ${matchedCount}/${
              aligned.length
            } จุด`
          );
          return;
        }

        // MIDI only (no MusicXML): run Chroma for chords/strums while keeping exact cross-correlated MIDI offset
        const result = await autoAlignChordsFromBlob(backingBlob, eventsRef.current, bpm, lines);
        applyEventsUpdate(result.events);
        onSectionStrumsDetected?.(result.detectedSectionStrums, result.detectedStrumPatternId);
        setLastShiftMsg(
          `Auto-Sync (Wave ↔ MIDI): ล็อก MIDI ${offsetMs >= 0 ? "+" : ""}${(
            offsetMs / 1000
          ).toFixed(2)}s (~${confidencePct}%) · ซิงก์คอร์ด+เนื้อแล้ว (~${result.confidencePct}%)`
        );
        return;
      }

      // Fallback (MP3 only, no MIDI/MusicXML): Chroma Forced Alignment
      const result = await autoAlignChordsFromBlob(backingBlob, eventsRef.current, bpm, lines);
      applyEventsUpdate(result.events);
      onSectionStrumsDetected?.(result.detectedSectionStrums, result.detectedStrumPatternId);
      const secCount = Object.keys(result.detectedSectionStrums).length;
      setLastShiftMsg(
        `Auto-Sync เสร็จแล้ว (ความเข้ากัน ~${result.confidencePct}%${
          secCount > 0 ? ` · จับจังหวะดีดแยก ${secCount} ท่อน` : ""
        }) — กดบันทึกเพื่อเก็บ หรือปรับจูนเพิ่มได้`
      );
    } catch (err) {
      setLastShiftMsg(
        `Auto-Sync ไม่สำเร็จ: ${err instanceof Error ? err.message : "อ่านไฟล์เสียงไม่ได้"}`
      );
    } finally {
      setAutoSyncing(false);
    }
  };

  const applyTrimmedWave = async (
    newBlob: Blob,
    newWaveform: WaveformData,
    updatedEvents: ChordEvent[],
    msg: string,
    seekToMs = 0,
    midiShiftDeltaMs = 0
  ) => {
    if (isPlaying) handleStop();
    if (backingBlob && !prevWaveBackupRef.current) {
      prevWaveBackupRef.current = { blob: backingBlob, waveform };
    }
    pushHistory(eventsRef.current, true);
    applyEventsUpdate(updatedEvents);
    if (midiShiftDeltaMs !== 0) {
      const nextMidiOffset = Math.round(midiOffsetMs - midiShiftDeltaMs);
      setMidiOffsetMs(nextMidiOffset);
      if (typeof window !== "undefined") {
        window.localStorage.setItem(`guitar-studio-score-offset-${songId}`, String(nextMidiOffset));
      }
      midiPlayerRef.current?.syncClock(seekToMs - nextMidiOffset);
    }
    await onBackingBlobReplaced?.(newBlob, newWaveform);
    setDurationMs(Math.round(newWaveform.durationSec * 1000));
    setCurrentMs(seekToMs);
    setLastShiftMsg(
      midiShiftDeltaMs !== 0
        ? `${msg} (เลื่อน MIDI + คอร์ด + เนื้อตามอัตโนมัติ)`
        : msg
    );
  };

  const handleTrimHeadToPlayhead = async () => {
    if (!backingBlob || trimmingWave || currentMs < 300 || durationMs - currentMs < 1000) return;
    setTrimmingWave(true);
    setLastShiftMsg(`กำลังตัดช่วงหัวก่อน ${formatMs(currentMs)}...`);
    try {
      const res = await trimAudioBlob(backingBlob, currentMs, durationMs);
      const shifted = eventsRef.current.map((ev) => ({
        ...ev,
        timestampMs: Math.max(0, ev.timestampMs - res.trimmedStartMs),
      }));
      await applyTrimmedWave(
        res.blob,
        res.waveform,
        shifted,
        `ตัดช่วงหัวออก ${(res.trimmedStartMs / 1000).toFixed(1)}s แล้ว (เหลือ ${formatMs(res.newDurationMs)})`,
        0,
        res.trimmedStartMs
      );
    } catch {
      setLastShiftMsg("ตัดช่วงหัวไม่สำเร็จ");
    } finally {
      setTrimmingWave(false);
    }
  };

  const handleTrimTailFromPlayhead = async () => {
    if (!backingBlob || trimmingWave || currentMs < 1000 || durationMs - currentMs < 300) return;
    setTrimmingWave(true);
    setLastShiftMsg(`กำลังตัดช่วงท้ายหลัง ${formatMs(currentMs)}...`);
    try {
      const res = await trimAudioBlob(backingBlob, 0, currentMs);
      const clamped = eventsRef.current.map((ev) => ({
        ...ev,
        timestampMs: Math.min(Math.max(0, res.newDurationMs - 200), ev.timestampMs),
      }));
      await applyTrimmedWave(
        res.blob,
        res.waveform,
        clamped,
        `ตัดช่วงท้ายออก ${(res.trimmedEndMs / 1000).toFixed(1)}s แล้ว (เหลือ ${formatMs(res.newDurationMs)})`,
        Math.max(0, res.newDurationMs - 2000)
      );
    } catch {
      setLastShiftMsg("ตัดช่วงท้ายไม่สำเร็จ");
    } finally {
      setTrimmingWave(false);
    }
  };

  const handleAutoTrimSilence = async () => {
    if (!backingBlob || trimmingWave) return;
    setTrimmingWave(true);
    setLastShiftMsg("กำลังตรวจจับและตัดช่วงเงียบหัว-ท้ายอัตโนมัติ...");
    try {
      const res = await autoTrimSilenceBlob(backingBlob);
      if (res.trimmedStartMs < 200 && res.trimmedEndMs < 200) {
        setLastShiftMsg("ไม่พบช่วงเงียบยาวที่หัว-ท้ายไฟล์");
        return;
      }
      const shifted = eventsRef.current.map((ev) => ({
        ...ev,
        timestampMs: Math.min(
          Math.max(0, res.newDurationMs - 200),
          Math.max(0, ev.timestampMs - res.trimmedStartMs)
        ),
      }));
      await applyTrimmedWave(
        res.blob,
        res.waveform,
        shifted,
        `ตัดช่วงเงียบหัว -${(res.trimmedStartMs / 1000).toFixed(1)}s / ท้าย -${(res.trimmedEndMs / 1000).toFixed(1)}s แล้ว`,
        0,
        res.trimmedStartMs
      );
    } catch {
      setLastShiftMsg("ตัดช่วงเงียบไม่สำเร็จ");
    } finally {
      setTrimmingWave(false);
    }
  };

  const handleCutMiddleClick = async () => {
    if (!backingBlob || trimmingWave) return;
    if (cutMarkAMs === null) {
      setCutMarkAMs(currentMs);
      setLastShiftMsg(`ปักจุดเริ่มตัด A ที่ ${formatMs(currentMs)} — เลื่อนเส้นเหลืองไปจุด B แล้วกดซ้ำเพื่อตัดช่วงกลางทิ้ง`);
      return;
    }
    const startA = Math.min(cutMarkAMs, currentMs);
    const endB = Math.max(cutMarkAMs, currentMs);
    if (endB - startA < 300) {
      setCutMarkAMs(null);
      setLastShiftMsg("ช่วง A–B สั้นเกินไป ยกเลิกการปักจุด");
      return;
    }
    setTrimmingWave(true);
    setLastShiftMsg(`กำลังตัดช่วงกลาง ${formatMs(startA)} → ${formatMs(endB)} ออก...`);
    try {
      const res = await cutMiddleAudioBlob(backingBlob, startA, endB);
      const updated = eventsRef.current.map((ev) => {
        if (ev.timestampMs <= res.cutStartMs) return ev;
        if (ev.timestampMs >= res.cutStartMs + res.cutDurationMs) {
          return { ...ev, timestampMs: Math.max(0, ev.timestampMs - res.cutDurationMs) };
        }
        return { ...ev, timestampMs: res.cutStartMs };
      });
      setCutMarkAMs(null);
      const midiDelta =
        res.cutStartMs < midiOffsetMs
          ? Math.min(res.cutDurationMs, midiOffsetMs - res.cutStartMs)
          : 0;
      await applyTrimmedWave(
        res.blob,
        res.waveform,
        updated,
        `ตัดช่วงกลางออก ${(res.cutDurationMs / 1000).toFixed(1)}s แล้ว (เหลือ ${formatMs(res.newDurationMs)})`,
        Math.max(0, res.cutStartMs - 1000),
        midiDelta
      );
    } catch {
      setLastShiftMsg("ตัดช่วงกลางไม่สำเร็จ");
    } finally {
      setTrimmingWave(false);
    }
  };

  const handleDeleteWaveRange = async (startMs: number, endMs: number) => {
    if (!backingBlob || trimmingWave) return;
    const sMs = Math.max(0, Math.min(startMs, endMs));
    const eMs = Math.min(durationMs, Math.max(startMs, endMs));
    if (eMs - sMs < 200 || durationMs - (eMs - sMs) < 500) {
      setLastShiftMsg("ช่วงที่เลือกตัดไม่ได้ (สั้นเกินไปหรือตัดเกือบทั้งไฟล์)");
      return;
    }

    setTrimmingWave(true);
    setLastShiftMsg(`กำลังตัดช่วง ${formatMs(sMs)} – ${formatMs(eMs)} ออกจาก Wave...`);
    try {
      if (sMs <= 150) {
        // Cut head [0 .. eMs]
        const res = await trimAudioBlob(backingBlob, eMs, durationMs);
        const shifted = eventsRef.current.map((ev) => ({
          ...ev,
          timestampMs: Math.max(0, ev.timestampMs - res.trimmedStartMs),
        }));
        await applyTrimmedWave(
          res.blob,
          res.waveform,
          shifted,
          `ตัดช่วงหัวออก ${(res.trimmedStartMs / 1000).toFixed(1)}s แล้ว (เหลือ ${formatMs(res.newDurationMs)})`,
          0,
          res.trimmedStartMs
        );
      } else if (durationMs - eMs <= 150) {
        // Cut tail [sMs .. end]
        const res = await trimAudioBlob(backingBlob, 0, sMs);
        const clamped = eventsRef.current.map((ev) => ({
          ...ev,
          timestampMs: Math.min(Math.max(0, res.newDurationMs - 200), ev.timestampMs),
        }));
        await applyTrimmedWave(
          res.blob,
          res.waveform,
          clamped,
          `ตัดช่วงท้ายออก ${(res.trimmedEndMs / 1000).toFixed(1)}s แล้ว (เหลือ ${formatMs(res.newDurationMs)})`,
          Math.max(0, res.newDurationMs - 2000),
          0
        );
      } else {
        // Cut middle [sMs .. eMs]
        const res = await cutMiddleAudioBlob(backingBlob, sMs, eMs);
        const updated = eventsRef.current.map((ev) => {
          if (ev.timestampMs <= res.cutStartMs) return ev;
          if (ev.timestampMs >= res.cutStartMs + res.cutDurationMs) {
            return { ...ev, timestampMs: Math.max(0, ev.timestampMs - res.cutDurationMs) };
          }
          return { ...ev, timestampMs: res.cutStartMs };
        });
        const midiDelta =
          res.cutStartMs < midiOffsetMs
            ? Math.min(res.cutDurationMs, midiOffsetMs - res.cutStartMs)
            : 0;
        await applyTrimmedWave(
          res.blob,
          res.waveform,
          updated,
          `ตัดช่วง ${formatMs(sMs)}–${formatMs(eMs)} ออก ${(res.cutDurationMs / 1000).toFixed(1)}s แล้ว (เหลือ ${formatMs(res.newDurationMs)})`,
          Math.max(0, res.cutStartMs - 1000),
          midiDelta
        );
      }
    } catch {
      setLastShiftMsg("ตัดช่วง Wave ไม่สำเร็จ");
    } finally {
      setTrimmingWave(false);
    }
  };

  const handleDownloadAudioFile = () => {
    if (!backingBlob) return;
    const ext = backingBlob.type.includes("wav")
      ? "wav"
      : backingBlob.type.includes("mp4")
      ? "m4a"
      : "mp3";
    const safeName = (songTitle || "backing-track")
      .trim()
      .replace(/[\\/:*?"<>|]+/g, "_")
      .slice(0, 60);
    const url = URL.createObjectURL(backingBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeName}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    setLastShiftMsg(`ดาวน์โหลดไฟล์เสียง "${safeName}.${ext}" แล้ว`);
  };

  const handleRestoreOriginalWave = async () => {
    const backup = prevWaveBackupRef.current;
    if (!backup || trimmingWave) return;
    setTrimmingWave(true);
    try {
      if (backup.waveform) {
        await onBackingBlobReplaced?.(backup.blob, backup.waveform);
        setDurationMs(Math.round(backup.waveform.durationSec * 1000));
      }
      prevWaveBackupRef.current = null;
      setCutMarkAMs(null);
      setLastShiftMsg("คืนไฟล์เสียงต้นฉบับเรียบร้อย (กด Undo คอร์ดเพิ่มได้ถ้าต้องการ)");
    } finally {
      setTrimmingWave(false);
    }
  };

  return (
    <div className="studio-surface rounded-2xl p-3.5 sm:p-5 space-y-4">
      {/* Header + Timecode + Zoom */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-stone-100">
            ซิงก์คอร์ดและเนื้อเพลง (Note-Time + กีต้าร์ไกด์)
          </h3>
          <p className="text-xs text-zinc-400">
            เปิดเสียงกีต้าร์ไกด์คลอไปกับเพลงจริง แล้วกด +- ขยับเวลาจนเสียงคอร์ดชนเส้นเหลืองตรงจังหวะเพลงเป๊ะ
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs tabular-nums">
          <button
            type="button"
            disabled={!backingBlob || autoSyncing || chordEvents.length === 0}
            onClick={() => void handleAutoSyncFromAudio()}
            className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 font-sans text-xs font-medium text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            title="วิเคราะห์เสียง MP3 ด้วย Chroma Alignment เพื่อวางเวลาคอร์ดทั้งเพลงอัตโนมัติ"
          >
            {autoSyncing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {autoSyncing ? "กำลังซิงก์..." : "Auto-Sync เสียงเพลง"}
          </button>
          <span className="rounded-lg border border-white/10 bg-[#0e1013] px-2.5 py-1.5 text-amber-400">
            {formatMs(currentMs)} / {formatMs(durationMs)}
          </span>
          <button
            type="button"
            onClick={() =>
              setZoom((z) => {
                if (z > 10) return Math.max(10, z - 2);
                if (z > 4) return Math.max(4, z - 2);
                if (z > 2) return Math.max(2, z - 1);
                return Math.max(1, Number((z - 0.5).toFixed(1)));
              })
            }
            className="cursor-pointer rounded-lg border border-white/10 bg-[#1b1e24] p-1.5 text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
            title="Zoom Out (1x - 20x)"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <select
            value={zoom}
            onChange={(e) => setZoom(parseFloat(e.target.value) || 1)}
            aria-label="เลือกระดับ Zoom"
            className="cursor-pointer rounded-lg border border-white/10 bg-[#0e1013] px-2 py-1 font-mono text-xs text-stone-200 focus:border-amber-500 focus:outline-none"
          >
            {[1, 1.5, 2, 3, 4, 6, 8, 10, 12, 16, 20].map((val) => (
              <option key={val} value={val}>
                {val}x
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() =>
              setZoom((z) => {
                if (z < 2) return Math.min(2, Number((z + 0.5).toFixed(1)));
                if (z < 4) return Math.min(4, z + 1);
                return Math.min(20, z + 2);
              })
            }
            className="cursor-pointer rounded-lg border border-white/10 bg-[#1b1e24] p-1.5 text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
            title="Zoom In (สูงสุด 20x)"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Live Sync Status Banner (immediately visible right below header) */}
      {(autoSyncing || aiPinning || lastShiftMsg) && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
            autoSyncing || aiPinning
              ? "border-violet-500/40 bg-violet-500/10 text-violet-200"
              : "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {autoSyncing || aiPinning ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            )}
            <span className="truncate">
              {autoSyncing
                ? "กำลังวิเคราะห์เสียง MP3 (Auto-Sync)..."
                : aiPinning
                ? "AI กำลังฟังไฟล์ MP3 เพื่อปักหมุดทุกท่อน..."
                : lastShiftMsg}
            </span>
          </div>
          {!autoSyncing && !aiPinning && undoStack.length > 0 && (
            <button
              type="button"
              onClick={handleUndoEdit}
              className="cursor-pointer shrink-0 inline-flex items-center gap-1 rounded-md border border-white/15 bg-[#161a23] px-2 py-0.5 text-[11px] text-zinc-200 hover:text-white"
            >
              <Undo2 className="h-3 w-3" />
              ย้อนกลับ
            </button>
          )}
        </div>
      )}

      {/* Default Song & Per-Section Strum Pattern Selector (saved with song -> default in /play) */}
      {onStrumPatternChange && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#101319] px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-amber-300">
              <Guitar className="h-3.5 w-3.5" />
              จังหวะดีดเริ่มต้นของเพลง:
            </span>
            <select
              value={strumPattern}
              onChange={(e) => {
                const next = e.target.value as StrumPatternId;
                onStrumPatternChange(next);
                setSavedNotice(false);
                setLastShiftMsg(
                  `ตั้งจังหวะดีดหลักเป็น "${STRUM_PATTERNS[next]?.label ?? next}" (กด บันทึก Sync เพื่อบันทึก)`
                );
              }}
              aria-label="จังหวะดีดเริ่มต้นของเพลง"
              className="cursor-pointer rounded-lg border border-white/15 bg-[#0b0d12] px-2.5 py-1 text-xs text-stone-100 focus:border-amber-500 focus:outline-none"
            >
              {Object.values(STRUM_PATTERNS).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label} ({p.description})
                </option>
              ))}
            </select>
          </div>

          {onSectionStrumChange && currentSectionLabel && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-zinc-400">
                เฉพาะท่อน{" "}
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                  {currentSectionLabel}
                </span>
                :
              </span>
              <select
                value={sectionStrums[currentSectionLabel] ?? ""}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) {
                    onSectionStrumChange(currentSectionLabel, null);
                    setSavedNotice(false);
                    setLastShiftMsg(
                      `ท่อน [${currentSectionLabel}] กลับไปใช้จังหวะดีดหลักของเพลง`
                    );
                  } else {
                    const next = val as StrumPatternId;
                    onSectionStrumChange(currentSectionLabel, next);
                    setSavedNotice(false);
                    setLastShiftMsg(
                      `ตั้งจังหวะดีดท่อน [${currentSectionLabel}] เป็น "${STRUM_PATTERNS[next]?.label ?? next}" (กด บันทึก Sync เพื่อบันทึก)`
                    );
                  }
                }}
                aria-label={`จังหวะดีดเฉพาะท่อน ${currentSectionLabel}`}
                className="cursor-pointer rounded-lg border border-white/15 bg-[#0b0d12] px-2 py-1 text-xs text-stone-200 focus:border-amber-500 focus:outline-none"
              >
                <option value="">ใช้ตามจังหวะหลัก</option>
                {Object.values(STRUM_PATTERNS).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {/* WAVE CUT / TRIM TOOLBAR (right above Track 1 Waveform) */}
      {backingBlob && onBackingBlobReplaced && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#101319] px-3 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 font-medium text-zinc-300 mr-1">
              <Scissors className="h-3.5 w-3.5 text-amber-400" />
              ตัด Wave:
            </span>
            <button
              type="button"
              disabled={trimmingWave || currentMs < 300}
              onClick={() => void handleTrimHeadToPlayhead()}
              className="cursor-pointer rounded-md border border-white/10 bg-[#181b22] px-2.5 py-1 text-stone-200 hover:border-amber-500/50 hover:text-amber-300 disabled:opacity-40 transition-colors"
              title="ตัดช่วงเสียงก่อนเส้นเหลืองปัจจุบันทิ้งทั้งหมด แล้วเลื่อนเพลงมาเริ่มที่ 00:00"
            >
              ตัดหัวก่อน {formatMs(currentMs)}
            </button>
            <button
              type="button"
              disabled={trimmingWave || durationMs - currentMs < 300}
              onClick={() => void handleTrimTailFromPlayhead()}
              className="cursor-pointer rounded-md border border-white/10 bg-[#181b22] px-2.5 py-1 text-stone-200 hover:border-amber-500/50 hover:text-amber-300 disabled:opacity-40 transition-colors"
              title="ตัดช่วงเสียงหลังเส้นเหลืองปัจจุบันทิ้งทั้งหมด"
            >
              ตัดท้ายหลัง {formatMs(currentMs)}
            </button>
            <button
              type="button"
              disabled={trimmingWave}
              onClick={() => void handleCutMiddleClick()}
              className={`cursor-pointer rounded-md border px-2.5 py-1 transition-colors disabled:opacity-40 ${
                cutMarkAMs !== null
                  ? "border-rose-500/60 bg-rose-500/20 text-rose-200 font-semibold"
                  : "border-white/10 bg-[#181b22] text-stone-200 hover:border-rose-500/50 hover:text-rose-300"
              }`}
              title="กดครั้งแรกเพื่อปักจุด A เลื่อนเส้นเหลืองไปจุด B แล้วกดซ้ำเพื่อตัดช่วงกลางทิ้ง"
            >
              {cutMarkAMs !== null
                ? `ตัดกลาง ${formatMs(cutMarkAMs)} → ${formatMs(currentMs)}`
                : "ตัดช่วงกลาง A→B"}
            </button>
            {cutMarkAMs !== null && (
              <button
                type="button"
                onClick={() => setCutMarkAMs(null)}
                className="cursor-pointer text-zinc-400 hover:text-white px-1"
              >
                ยกเลิก A
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={trimmingWave}
              onClick={() => void handleAutoTrimSilence()}
              className="cursor-pointer inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40 transition-colors"
              title="ตรวจจับและตัดช่วงเงียบหัว-ท้ายไฟล์เสียงอัตโนมัติ"
            >
              {trimmingWave ? <Loader2 className="h-3 w-3 animate-spin" /> : <Scissors className="h-3 w-3" />}
              ตัดช่วงเงียบหัว-ท้ายอัตโนมัติ
            </button>
            {prevWaveBackupRef.current && (
              <button
                type="button"
                disabled={trimmingWave}
                onClick={() => void handleRestoreOriginalWave()}
                className="cursor-pointer inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#181b22] px-2 py-1 text-zinc-300 hover:text-white disabled:opacity-40 transition-colors"
                title="คืนไฟล์เสียงก่อนตัด"
              >
                <Undo2 className="h-3 w-3" />
                คืนไฟล์เดิม
              </button>
            )}
            <button
              type="button"
              disabled={trimmingWave}
              onClick={handleDownloadAudioFile}
              className="cursor-pointer inline-flex items-center gap-1 rounded-md border border-sky-500/35 bg-sky-500/10 px-2.5 py-1 font-medium text-sky-300 hover:bg-sky-500/20 disabled:opacity-40 transition-colors"
              title="บันทึกไฟล์เสียงที่ตัดแล้วเก็บไว้ในเครื่อง (Save As)"
            >
              <Download className="h-3 w-3" />
              Save As
            </button>
          </div>
        </div>
      )}

      {/* 3-Track Aligned DAW Timeline (1. MP3 Wave, 2. Draggable Chords, 3. Lyrics) */}
      <MultiTrackSyncTimeline
        peaks={waveform?.peaks ?? null}
        durationMs={durationMs}
        currentMs={currentMs}
        isPlaying={isPlaying}
        zoom={zoom}
        lines={lines}
        chordEvents={chordEvents}
        playingEventIndex={playingEventIndex}
        cursorIndex={cursorIndex}
        dragAffectMode={dragAffectMode}
        onDragAffectModeChange={setDragAffectMode}
        onSeekMs={handleSeek}
        onSelectEvent={(idx) => {
          setCursorIndex(idx);
          const ev = chordEvents[idx];
          if (ev) {
            if (guideEnabled) previewChordSound(ev.chord);
            lineRowRefs.current.get(ev.lineIndex)?.scrollIntoView({
              behavior: "smooth",
              block: "nearest",
            });
          }
        }}
        onBeginDragHistory={() => pushHistory(eventsRef.current)}
        onShiftAllLive={(updated, msg) => {
          applyEventsUpdate(updated);
          setLastShiftMsg(msg);
        }}
        onShiftTime={(deltaMs, mode) => handleShiftTime(deltaMs, mode)}
        onSnapCursorToNow={(mode) => handleSnapEventToNow(cursorIndex, mode)}
        lyricOffsetMs={lyricOffsetMs}
        onLyricOffsetChange={handleLyricOffsetChange}
        midiNotes={midiMiniNotes}
        midiOffsetMs={midiOffsetMs}
        onMidiOffsetChange={handleMidiOffsetChange}
        mp3AudioEnabled={mp3AudioEnabled}
        onToggleMp3Audio={() => setMp3AudioEnabled((v) => !v)}
        midiAudioEnabled={midiAudioEnabled}
        onToggleMidiAudio={() => setMidiAudioEnabled((v) => !v)}
        chordAudioEnabled={guideEnabled}
        onToggleChordAudio={() => {
          setGuideEnabled((prev) => {
            const next = !prev;
            if (next) void unlockAudioContext().then(() => preloadGuitarSamples());
            return next;
          });
        }}
        onDeleteWaveRange={
          backingBlob && onBackingBlobReplaced
            ? (startMs, endMs) => void handleDeleteWaveRange(startMs, endMs)
            : undefined
        }
        aiPinning={aiPinning}
        onAiDetectSectionPins={
          backingBlob
            ? async (sectionDescriptors: SectionAnchorDescriptor[]) => {
                if (isPlaying) {
                  engineRef.current?.pause();
                  stopVirtualClock();
                  setIsPlaying(false);
                }
                setAiPinning(true);
                setLastShiftMsg("AI กำลังฟังไฟล์ MP3 เพื่อหาจุดเริ่มทุกท่อน...");
                try {
                  const res = await detectSectionAnchorsWithAI({
                    audioBlob: backingBlob,
                    durationSec: durationMs > 0 ? durationMs / 1000 : 240,
                    songTitle,
                    sections: sectionDescriptors,
                  });
                  const pinCount = Object.keys(res.anchors).length;
                  // Also align MIDI/TAB start offset to the first AI-pinned section (Intro)
                  const firstPinMs = Object.values(res.anchors).sort((a, b) => a - b)[0];
                  let midiPinNote = "";
                  if (midiMiniNotes.length > 0 && firstPinMs !== undefined) {
                    const firstMidiMs = midiMiniNotes[0]?.timeMs ?? 0;
                    const nextMidiOffset = Math.max(0, Math.round(firstPinMs - firstMidiMs));
                    setMidiOffsetMs(nextMidiOffset);
                    if (typeof window !== "undefined") {
                      window.localStorage.setItem(
                        `guitar-studio-score-offset-${songId}`,
                        String(nextMidiOffset)
                      );
                    }
                    midiPlayerRef.current?.syncClock(currentMs - nextMidiOffset);
                    midiPinNote = ` · MIDI/TAB +${(nextMidiOffset / 1000).toFixed(2)}s`;
                  }
                  const metaParts = [
                    res.detectedKey ? `Key ${res.detectedKey}` : "",
                    res.detectedBpm ? `~${res.detectedBpm} BPM` : "",
                  ].filter(Boolean);
                  const summary = `AI ปักหมุดครบ ${pinCount}/${sectionDescriptors.length} ท่อน${
                    metaParts.length ? ` (${metaParts.join(" · ")})` : ""
                  }${midiPinNote} — เฉลี่ยคอร์ด+เนื้อเพลงแล้ว`;
                  return { anchors: res.anchors, summary };
                } catch (err) {
                  const msg =
                    err instanceof Error ? err.message : "AI ปักหมุดไม่สำเร็จ";
                  setLastShiftMsg(msg);
                  return null;
                } finally {
                  setAiPinning(false);
                }
              }
            : undefined
        }
      />

      {/* Tape-Deck Transport Bar + Seek Scrubber + Save (directly attached under Tracks 1–2–3) */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0e1013] p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Tape deck controls: |<  <<  Play/Pause  ■  >>  >| */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setCursorIndex(0);
                handleSeek(0);
              }}
              className="cursor-pointer rounded-lg border border-white/10 bg-[#1b1e24] p-2 text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
              title="ไปต้นเพลง (|<)"
            >
              <SkipBack className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => handleSeek(currentMs - 5000)}
              className="cursor-pointer inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#1b1e24] px-2.5 py-2 font-mono text-xs text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
              title="ถอยหลัง 5 วินาที (<<)"
            >
              <Rewind className="h-3.5 w-3.5" />
              -5s
            </button>
            <button
              type="button"
              onClick={togglePlay}
              className="cursor-pointer inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-amber-400 transition-colors"
            >
              {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 fill-current" />}
              {isPlaying ? "หยุดชั่วคราว" : "เล่นเพลง"}
            </button>
            <button
              type="button"
              onClick={handleStop}
              className="cursor-pointer rounded-lg border border-white/10 bg-[#1b1e24] p-2 text-zinc-300 hover:border-rose-400/50 hover:text-rose-300 transition-colors"
              title="หยุดและกลับต้นเพลง (■)"
            >
              <Square className="h-4 w-4 fill-current" />
            </button>
            <button
              type="button"
              onClick={() => handleSeek(currentMs + 5000)}
              className="cursor-pointer inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#1b1e24] px-2.5 py-2 font-mono text-xs text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
              title="กรอไปหน้า 5 วินาที (>>)"
            >
              +5s
              <FastForward className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleJumpNextChord}
              className="cursor-pointer rounded-lg border border-white/10 bg-[#1b1e24] p-2 text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
              title="ข้ามไปคอร์ดถัดไป (>|)"
            >
              <SkipForward className="h-4 w-4" />
            </button>

            {/* Playback Speed */}
            <div className="flex items-center rounded-lg border border-white/10 bg-[#14171d] p-0.5 font-mono text-[11px]">
              {[0.5, 0.75, 1].map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => setPlaybackRate(rate)}
                  className={`cursor-pointer rounded-md px-2 py-1 transition-colors ${
                    playbackRate === rate
                      ? "bg-amber-500 text-zinc-950 font-semibold"
                      : "text-zinc-400 hover:text-stone-200"
                  }`}
                >
                  {rate}x
                </button>
              ))}
            </div>
          </div>

          {/* Right tools: Guide toggle, Undo, Reset, Save */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const next = !guideEnabled;
                setGuideEnabled(next);
                if (next) {
                  void unlockAudioContext().then(() => preloadGuitarSamples());
                }
              }}
              className={`cursor-pointer inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                guideEnabled
                  ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                  : "border-white/10 bg-[#1b1e24] text-zinc-400 hover:text-stone-200"
              }`}
              title="เปิด/ปิดเสียงกีต้าร์ไกด์คลอไปกับเพลงจริงเพื่อเช็กความตรงจังหวะ"
            >
              <Guitar className="h-3.5 w-3.5" />
              กีต้าร์ไกด์: {guideEnabled ? "เปิด" : "ปิด"}
            </button>

            <button
              type="button"
              onClick={handleUndoEdit}
              className="cursor-pointer inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#1b1e24] px-2.5 py-2 text-xs text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
              title={undoStack.length > 0 ? `ย้อนการแก้ไขล่าสุด (${undoStack.length})` : "ย้อนเคอร์เซอร์กลับ 1 คอร์ด"}
            >
              <Undo2 className="h-3.5 w-3.5" />
              ย้อนกลับ{undoStack.length > 0 ? ` (${undoStack.length})` : ""}
            </button>
            <button
              type="button"
              onClick={handleResetToBpm}
              className="cursor-pointer rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20 transition-colors"
              title="ล้างค่าที่ตั้งไว้ กลับเป็นค่า BPM เริ่มต้น"
            >
              ล้าง Sync
            </button>

            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="cursor-pointer inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400 transition-colors disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {saving ? "กำลังบันทึก..." : savedNotice ? "บันทึกแล้ว" : "บันทึก Sync"}
            </button>
          </div>
        </div>

        {/* Full-width Seek Scrubber Bar (like Practice Studio) */}
        <div className="flex items-center gap-3 pt-0.5">
          <span className="font-mono text-xs text-amber-400 tabular-nums w-12">
            {formatMs(currentMs)}
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(1000, durationMs)}
            step={100}
            value={Math.min(currentMs, Math.max(1000, durationMs))}
            onChange={(e) => handleSeek(parseInt(e.target.value, 10))}
            className="studio-range flex-1"
            aria-label="เลื่อนเวลาเพลง"
          />
          <span className="font-mono text-xs text-zinc-400 tabular-nums w-12 text-right">
            {formatMs(durationMs)}
          </span>
        </div>

        {/* Compact Unified Audio Mix & Phase Cut Row (moved up to replace Tap pad) */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2 border-t border-white/[0.06] text-xs">
          <label className="flex items-center gap-1.5">
            {guideEnabled ? (
              <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <VolumeX className="h-3.5 w-3.5 text-zinc-500" />
            )}
            <span className="text-zinc-400">คอร์ด</span>
            <input
              type="range"
              min={0}
              max={1.3}
              step={0.05}
              value={guideVolume}
              disabled={!guideEnabled}
              onChange={(e) => setGuideVolume(parseFloat(e.target.value))}
              className="studio-range w-20 disabled:opacity-40"
            />
            <span className="font-mono text-emerald-400 w-9 tabular-nums">
              {Math.round(guideVolume * 100)}%
            </span>
          </label>

          {midiMiniNotes.length > 0 && (
            <label className="flex items-center gap-1.5">
              {midiAudioEnabled ? (
                <Volume2 className="h-3.5 w-3.5 text-violet-400" />
              ) : (
                <VolumeX className="h-3.5 w-3.5 text-zinc-500" />
              )}
              <span className="text-zinc-400">MIDI</span>
              <input
                type="range"
                min={0}
                max={2.5}
                step={0.1}
                value={midiVolume}
                disabled={!midiAudioEnabled}
                onChange={(e) => setMidiVolume(parseFloat(e.target.value))}
                className="studio-range w-20 disabled:opacity-40"
              />
              <span className="font-mono text-violet-300 w-10 tabular-nums">
                {Math.round(midiVolume * 100)}%
              </span>
            </label>
          )}

          {backingBlob && (
            <label className="flex items-center gap-1.5">
              {mp3AudioEnabled ? (
                <Volume2 className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <VolumeX className="h-3.5 w-3.5 text-zinc-500" />
              )}
              <span className="text-zinc-400">MP3</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={backingVolume}
                disabled={!mp3AudioEnabled}
                onChange={(e) => setBackingVolume(parseFloat(e.target.value))}
                className="studio-range w-20 disabled:opacity-40"
              />
              <span className="font-mono text-amber-400 w-9 tabular-nums">
                {Math.round(backingVolume * 100)}%
              </span>
            </label>
          )}

          {backingBlob && (
            <label className="flex items-center gap-1.5 pl-3 border-l border-white/10">
              <Sliders className="h-3.5 w-3.5 text-zinc-400" />
              <span className="text-zinc-400">ตัดเสียงร้อง</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={vocalCut}
                onChange={(e) => setVocalCut(parseFloat(e.target.value))}
                className="studio-range w-16"
              />
              <span className="font-mono text-stone-300 w-8 tabular-nums">
                {Math.round(vocalCut * 100)}%
              </span>
            </label>
          )}
        </div>
      </div>

      {/* LIVE KARAOKE PREVIEW (updates live like Practice Studio so you can verify sync visually) */}
      <div className="rounded-2xl border border-white/[0.08] bg-[#0b0d12] px-4 sm:px-6 py-4 space-y-2.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-mono font-semibold text-amber-300">
            Preview เนื้อเพลง + คอร์ดสด {currentSectionLabel ? `· [${currentSectionLabel}]` : ""}
          </span>
          <span className="font-mono text-zinc-500 tabular-nums">
            {playingEvent ? `กำลังเล่น: ${playingEvent.chord} @ ${formatMs(playingEvent.timestampMs)}` : "รอเข้าคอร์ดแรก"}
          </span>
        </div>

        <div className="flex flex-col items-center justify-center min-h-[112px] space-y-3 py-1">
          {currentLyricLine && (
            <div className="flex flex-wrap items-end justify-center gap-x-2 gap-y-2 text-center">
              {currentLyricLine.segments.map((seg) => {
                const evIdx = seg.eventId ? eventIndexById.get(seg.eventId) ?? -1 : -1;
                const isNowSeg = evIdx >= 0 && evIdx === playingEventIndex;
                return (
                  <span key={`prev-cur-${seg.segmentIndex}`} className="inline-flex flex-col items-start">
                    {seg.chord && (
                      <span
                        className={`mb-1 rounded-md font-mono font-bold px-2 py-0.5 transition-colors ${
                          isNowSeg
                            ? "bg-amber-400 text-zinc-950 text-base sm:text-lg shadow-[0_0_12px_rgba(251,191,36,0.6)]"
                            : "bg-[#232730] text-amber-300 text-xs sm:text-sm"
                        }`}
                      >
                        {seg.chord}
                      </span>
                    )}
                    <span
                      className={`text-xl sm:text-3xl font-bold tracking-tight whitespace-pre-wrap ${
                        isNowSeg ? "text-amber-300" : "text-stone-100"
                      }`}
                    >
                      {seg.lyric || " "}
                    </span>
                  </span>
                );
              })}
            </div>
          )}

          {currentLyricLine?.subLyric && (
            <div className="text-sm sm:text-lg font-medium text-sky-300 text-center">
              {currentLyricLine.subLyric}
            </div>
          )}

          {nextLyricLine && (
            <div className="flex flex-wrap items-end justify-center gap-x-2 gap-y-1 opacity-55 text-center">
              {nextLyricLine.segments.map((seg) => (
                <span key={`prev-next-${seg.segmentIndex}`} className="inline-flex flex-col items-start">
                  {seg.chord && (
                    <span className="font-mono text-xs text-zinc-400 px-1">
                      {seg.chord}
                    </span>
                  )}
                  <span className="text-sm sm:text-lg text-zinc-300 whitespace-pre-wrap">
                    {seg.lyric || " "}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Collapsible Full Lyric List (secondary — all primary sync controls live in Tracks 1–2–3 above) */}
      <div className="rounded-xl border border-white/[0.06] bg-[#0c0e13]">
        <button
          type="button"
          onClick={() => setShowBottomLyricList((v) => !v)}
          className="cursor-pointer w-full flex items-center justify-between gap-2 px-3.5 py-2 text-xs text-zinc-400 hover:text-stone-200 transition-colors"
        >
          <span>
            {showBottomLyricList ? "ซ่อน" : "แสดง"}รายการเนื้อเพลง + เวลาทั้งหมด ({chordEvents.length} คอร์ด)
          </span>
          <span className="font-mono text-[10px] text-zinc-500">
            {showBottomLyricList ? "▲ ย่อเก็บ" : "▼ กางดู"}
          </span>
        </button>

        {showBottomLyricList && (
        <div className="space-y-2 border-t border-white/[0.06] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/25 bg-[#0c1110] px-3.5 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-emerald-300">
              <span
                className={`h-2 w-2 rounded-full ${
                  isPlaying ? "bg-emerald-400 animate-pulse" : "bg-amber-400"
                }`}
              />
              เส้นเหลือง: {formatMs(currentMs)}
            </span>
            <span className="text-[11px] text-zinc-400 hidden sm:inline">
              (เขียว = คอร์ดที่กำลังเล่น · เหลือง = คอร์ดที่เลือก)
            </span>
          </div>

          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-[#0b0d11] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setLyricClickMode("mark")}
              className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                lyricClickMode === "mark"
                  ? "bg-emerald-500 text-zinc-950 font-semibold"
                  : "text-zinc-400 hover:text-stone-200"
              }`}
              title="ฟังเพลงแล้วหยุดตรงคำที่ต้องการ จากนั้นคลิกคอร์ด/คำด้านล่างเพื่อปักลงเวลาเส้นเหลืองทันที"
            >
              คลิกคอร์ด = ปักลง {formatMs(currentMs)}
            </button>
            <button
              type="button"
              onClick={() => setLyricClickMode("seek")}
              className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                lyricClickMode === "seek"
                  ? "bg-amber-500 text-zinc-950 font-semibold"
                  : "text-zinc-400 hover:text-stone-200"
              }`}
              title="คลิกคอร์ดเพื่อกระโดดไปฟังจุดนั้น"
            >
              คลิกคอร์ด = ข้ามไปฟัง
            </button>
          </div>
        </div>

        <div className="max-h-[380px] overflow-y-auto rounded-xl border border-white/[0.08] bg-[#0b0d11] p-3.5 sm:p-4 space-y-2.5">
          {(() => {
            const rawLines = rawChordText ? rawChordText.split(/\r?\n/) : [];
            const selectedLineIdx = chordEvents[cursorIndex]?.lineIndex ?? Math.max(0, rawLines.length - 1);

            const rebuildWithTimestamps = (
              nextRawText: string,
              lineIndexMap: (newLineIdx: number) => number | null,
              sourceLineTimingMap?: Map<number, number[]>,
              anchorMs = currentMs
            ): ChordEvent[] => {
              const oldByLine = new Map<number, ChordEvent[]>();
              for (const ev of chordEvents) {
                const arr = oldByLine.get(ev.lineIndex) ?? [];
                arr.push(ev);
                oldByLine.set(ev.lineIndex, arr);
              }
              const reparsed = parseChordSheet(nextRawText, bpm);
              const beatMs = 60000 / Math.max(40, bpm);
              const stepMs = Math.round(beatMs * 2);

              const newByLine = new Map<number, ChordEvent[]>();
              for (const ev of reparsed.chordEvents) {
                const arr = newByLine.get(ev.lineIndex) ?? [];
                arr.push(ev);
                newByLine.set(ev.lineIndex, arr);
              }

              let fallbackCursorMs = Math.max(0, Math.round(anchorMs));
              const finalEvents: ChordEvent[] = [];

              for (const [newLineIdx, evs] of newByLine.entries()) {
                const oldIdx = lineIndexMap(newLineIdx);
                const oldEvs = oldIdx !== null ? oldByLine.get(oldIdx) : undefined;
                if (oldEvs && oldEvs.length > 0) {
                  for (let i = 0; i < evs.length; i++) {
                    const matched = oldEvs[i];
                    const ts = matched
                      ? matched.timestampMs
                      : oldEvs[oldEvs.length - 1].timestampMs + (i - oldEvs.length + 1) * stepMs;
                    finalEvents.push({ ...evs[i], timestampMs: ts });
                  }
                } else {
                  const clonedRelOffsets = sourceLineTimingMap?.get(newLineIdx);
                  for (let i = 0; i < evs.length; i++) {
                    const ts =
                      clonedRelOffsets && clonedRelOffsets[i] !== undefined
                        ? Math.max(0, Math.round(anchorMs + clonedRelOffsets[i]))
                        : fallbackCursorMs;
                    finalEvents.push({ ...evs[i], timestampMs: ts });
                    fallbackCursorMs = ts + stepMs;
                  }
                }
              }
              return finalEvents;
            };

            const handleSaveInlineRow = (lineIdx: number) => {
              if (!onRawChordTextChange || rawLines.length === 0) return;
              const nextLines = [...rawLines];
              nextLines[lineIdx] = editingRowDraft;
              const nextText = nextLines.join("\n");
              const nextEvents = rebuildWithTimestamps(nextText, (idx) => idx);
              pushHistory(eventsRef.current);
              onRawChordTextChange(
                nextText,
                nextEvents,
                `แก้เนื้อ/คอร์ดบรรทัดที่ ${lineIdx + 1} แล้ว (คงเวลาท่อนอื่นครบ)`
              );
              setEditingRowIdx(null);
            };

            const handleDeleteRow = (lineIdx: number) => {
              if (!onRawChordTextChange || rawLines.length <= 1) return;
              const nextLines = rawLines.filter((_, i) => i !== lineIdx);
              const nextText = nextLines.join("\n");
              const nextEvents = rebuildWithTimestamps(nextText, (newIdx) =>
                newIdx < lineIdx ? newIdx : newIdx + 1
              );
              pushHistory(eventsRef.current);
              onRawChordTextChange(
                nextText,
                nextEvents,
                `ลบบรรทัดที่ ${lineIdx + 1} แล้ว (คงเวลาท่อนอื่นครบ)`
              );
              if (editingRowIdx === lineIdx) setEditingRowIdx(null);
            };

            // Duplicate a single line OR an entire section, copying its exact relative chord timing!
            const handleDuplicateRange = (startRawIdx: number, endRawIdx: number, label: string) => {
              if (!onRawChordTextChange || rawLines.length === 0) return;
              const blockLines = rawLines.slice(startRawIdx, endRawIdx + 1);
              if (blockLines.length === 0) return;

              const insertAt = Math.min(rawLines.length, selectedLineIdx + 1);
              const nextLines = [
                ...rawLines.slice(0, insertAt),
                ...blockLines,
                ...rawLines.slice(insertAt),
              ];
              const insertedCount = blockLines.length;

              // Capture original relative chord timing offsets of the cloned block!
              const sourceEvents = chordEvents.filter(
                (ev) => ev.lineIndex >= startRawIdx && ev.lineIndex <= endRawIdx
              );
              const sourceBaseMs = sourceEvents[0]?.timestampMs ?? 0;
              const relMap = new Map<number, number[]>();
              for (const ev of sourceEvents) {
                const newLineIdx = insertAt + (ev.lineIndex - startRawIdx);
                const arr = relMap.get(newLineIdx) ?? [];
                arr.push(Math.max(0, ev.timestampMs - sourceBaseMs));
                relMap.set(newLineIdx, arr);
              }

              const nextText = nextLines.join("\n");
              const nextEvents = rebuildWithTimestamps(
                nextText,
                (newIdx) => {
                  if (newIdx < insertAt) return newIdx;
                  if (newIdx < insertAt + insertedCount) return null;
                  return newIdx - insertedCount;
                },
                relMap,
                currentMs
              );
              pushHistory(eventsRef.current);
              onRawChordTextChange(
                nextText,
                nextEvents,
                `ก๊อปซ้ำ ${label} พร้อมจังหวะเดิมมาวางตรง ${formatMs(currentMs)} แล้ว`
              );
            };

            return lines.map((line, posInLines) => {
            if (line.isSectionHeader) {
              // Find end raw line index of this section
              let secEndRaw = line.lineIndex;
              for (let k = posInLines + 1; k < lines.length; k++) {
                if (lines[k].isSectionHeader) break;
                secEndRaw = lines[k].lineIndex;
              }
              return (
                <div
                  key={line.lineIndex}
                  className="pt-2 first:pt-0 flex items-center justify-between gap-2"
                >
                  <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    [{line.sectionLabel}]
                  </span>
                  {onRawChordTextChange && (
                    <button
                      type="button"
                      onClick={() =>
                        handleDuplicateRange(
                          line.lineIndex,
                          secEndRaw,
                          `[${line.sectionLabel}]`
                        )
                      }
                      className="cursor-pointer rounded border border-violet-400/40 bg-violet-500/10 px-2 py-0.5 text-[10px] font-medium text-violet-200 hover:bg-violet-500/25 transition-colors"
                      title={`ก๊อปซ้ำทั้งท่อน [${line.sectionLabel}] พร้อมจังหวะเวลาเดิมมาแทรกตรงเส้นเหลือง ${formatMs(currentMs)}`}
                    >
                      + ก๊อปซ้ำทั้งท่อนนี้ตรง {formatMs(currentMs)}
                    </button>
                  )}
                </div>
              );
            }

            const isPlayingLine = line.lineIndex === playingLineIndex;
            const hasSelectedEvent = line.segments.some(
              (s) => s.eventId && eventIndexById.get(s.eventId) === cursorIndex
            );

            const firstLineEventIdx = (() => {
              for (const s of line.segments) {
                if (s.eventId) {
                  const found = eventIndexById.get(s.eventId);
                  if (found !== undefined) return found;
                }
              }
              return -1;
            })();

            const isEditingThisRow = editingRowIdx === line.lineIndex;

            const jumpToRow = () => {
              if (firstLineEventIdx >= 0) {
                setCursorIndex(firstLineEventIdx);
                const ev = chordEvents[firstLineEventIdx];
                if (ev) handleSeek(ev.timestampMs);
              }
            };

            return (
              <div
                key={line.lineIndex}
                ref={(el) => {
                  if (el) lineRowRefs.current.set(line.lineIndex, el);
                  else lineRowRefs.current.delete(line.lineIndex);
                }}
                onClick={jumpToRow}
                className={`cursor-pointer group/row flex items-start justify-between gap-2 rounded-lg px-2.5 py-2 transition-colors ${
                  isPlayingLine
                    ? "bg-emerald-500/10 ring-1 ring-emerald-500/35"
                    : hasSelectedEvent
                    ? "bg-amber-500/[0.07] ring-1 ring-amber-500/30"
                    : "hover:bg-white/[0.03]"
                }`}
              >
                {isEditingThisRow ? (
                  <div className="flex flex-wrap items-center gap-1.5 flex-1">
                    <input
                      type="text"
                      autoFocus
                      value={editingRowDraft}
                      onChange={(e) => setEditingRowDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleSaveInlineRow(line.lineIndex);
                        } else if (e.key === "Escape") {
                          setEditingRowIdx(null);
                        }
                      }}
                      className="flex-1 min-w-[220px] rounded-md border border-sky-400/60 bg-[#121620] px-2.5 py-1 font-mono text-xs text-stone-100 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleSaveInlineRow(line.lineIndex)}
                      className="cursor-pointer rounded-md bg-sky-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-sky-400"
                    >
                      บันทึก
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingRowIdx(null)}
                      className="cursor-pointer rounded-md border border-white/15 px-2 py-1 text-[11px] text-zinc-300 hover:text-white"
                    >
                      ยกเลิก
                    </button>
                  </div>
                ) : (
                <div className="flex flex-wrap items-end gap-x-1 gap-y-1.5 leading-snug flex-1 min-w-0">
                  {line.segments.map((seg) => {
                    const evIdx = seg.eventId
                      ? eventIndexById.get(seg.eventId) ?? -1
                      : -1;
                    const ev = evIdx >= 0 ? chordEvents[evIdx] : null;
                    const isCursor = evIdx === cursorIndex;
                    const isPlayingEv = evIdx !== -1 && evIdx === playingEventIndex;

                    return (
                      <span
                        key={`${line.lineIndex}-${seg.segmentIndex}`}
                        className="inline-flex flex-col items-start"
                      >
                        {seg.chord && ev && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setCursorIndex(evIdx);
                              if (lyricClickMode === "mark") {
                                handleSnapEventToNow(evIdx, dragAffectMode);
                              } else {
                                handleSeek(ev.timestampMs);
                                previewChordSound(ev.chord);
                              }
                            }}
                            className={`cursor-pointer mb-0.5 inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] border transition-colors tabular-nums ${
                              isPlayingEv
                                ? "border-emerald-400 bg-emerald-500/25 text-emerald-200 font-bold"
                                : isCursor
                                ? "border-amber-400 bg-amber-500/25 text-amber-200 font-bold"
                                : "border-white/10 bg-[#161920] text-amber-400/90 hover:border-emerald-400/70"
                            }`}
                            title={
                              lyricClickMode === "mark"
                                ? `คลิกเพื่อปัก #${evIdx + 1} (${ev.chord}) ลงเวลาเส้นเหลือง ${formatMs(currentMs)}`
                                : `คลิกเพื่อเลือก #${evIdx + 1} (${ev.chord}) และข้ามไปฟังที่ ${formatMs(ev.timestampMs)}`
                            }
                          >
                            <span>{ev.chord}</span>
                            <span className="text-[10px] opacity-75">
                              {formatMs(ev.timestampMs)}
                            </span>
                          </button>
                        )}
                        <span
                          className={`text-sm whitespace-pre ${
                            isPlayingEv
                              ? "text-white font-semibold"
                              : isPlayingLine
                              ? "text-stone-100"
                              : "text-zinc-300"
                          }`}
                        >
                          {seg.lyric || " "}
                        </span>
                      </span>
                    );
                  })}
                </div>
                )}
                {!isEditingThisRow && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="flex items-center gap-1 shrink-0"
                  >
                    {onRawChordTextChange && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            jumpToRow();
                            setEditingRowDraft(rawLines[line.lineIndex] ?? "");
                            setEditingRowIdx(line.lineIndex);
                          }}
                          className="cursor-pointer rounded-md border border-white/15 bg-white/[0.04] px-2 py-1 text-[10px] font-medium text-zinc-300 hover:border-sky-400/60 hover:text-sky-200 transition-colors"
                          title="พิมพ์แก้เนื้อ/คอร์ดบรรทัดนี้ตรงๆ และกระโดดเส้นเวลาไปที่บรรทัดนี้ทันที"
                        >
                          แก้
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleDuplicateRange(
                              line.lineIndex,
                              line.lineIndex,
                              `บรรทัดที่ ${line.lineIndex + 1}`
                            )
                          }
                          className="cursor-pointer rounded-md border border-violet-400/35 bg-violet-500/10 px-2 py-1 text-[10px] font-medium text-violet-200 hover:bg-violet-500/25 transition-colors"
                          title={`ก๊อปซ้ำบรรทัดนี้พร้อมจังหวะเดิมมาวางตรง ${formatMs(currentMs)}`}
                        >
                          ก๊อปซ้ำ
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteRow(line.lineIndex)}
                          className="cursor-pointer rounded-md border border-rose-500/30 bg-rose-500/10 px-1.5 py-1 text-[10px] font-medium text-rose-300 hover:bg-rose-500/25 transition-colors"
                          title="ลบบรรทัดนี้ (เช่น บรรทัด ซ้ำ * / **)"
                        >
                          ลบ
                        </button>
                      </>
                    )}
                    {firstLineEventIdx >= 0 && (
                      <button
                        type="button"
                        onClick={() => handleSnapEventToNow(firstLineEventIdx, dragAffectMode)}
                        className="cursor-pointer inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 font-mono text-[10px] font-medium text-emerald-300 opacity-85 hover:opacity-100 hover:bg-emerald-500/25 transition-all"
                        title={`ดึงบรรทัดนี้มาตรงเส้นเวลาปัจจุบัน ${formatMs(currentMs)}`}
                      >
                        <Crosshair className="h-3 w-3" />
                        ตรงนี้ {formatMs(currentMs)}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          });
          })()}
        </div>
        </div>
        )}
      </div>
    </div>
  );
}
