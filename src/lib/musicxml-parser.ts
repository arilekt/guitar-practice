import type { ChordEvent, TabEvent, TabNote } from "@/types/studio";

export type ScorePartRole = "lead" | "rhythm" | "bass" | "drums" | "vocals" | "other";

export interface ScorePartInfo {
  id: string;
  name: string;
  instrumentName: string;
  role: ScorePartRole;
  midiProgram: number;
  noteCount: number;
}

export interface BandScoreNote {
  timeMs: number;
  durationMs: number;
  midi: number;
  velocity: number;
  role: ScorePartRole;
  /** 0-based General MIDI program number (0..127) */
  program?: number;
  trackId?: string;
  isMuted?: boolean;
}

export interface XmlChordChange {
  chord: string;
  timestampMs: number;
  measureNumber: number;
}

export interface XmlLyricToken {
  timeMs: number;
  text: string;
  syllabic: "single" | "begin" | "middle" | "end";
}

export interface XmlTabTrack {
  partId: string;
  label: string;
  role: ScorePartRole;
  events: TabEvent[];
}

export interface ParsedMusicXmlScore {
  bpm: number;
  durationMs: number;
  measureCount: number;
  parts: ScorePartInfo[];
  rhythmChords: XmlChordChange[];
  soloTabEvents: TabEvent[];
  tabTracks: XmlTabTrack[];
  bandNotes: BandScoreNote[];
  lyrics: XmlLyricToken[];
}

const STEP_TO_PC: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

const PC_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"] as const;

const CHORD_TEMPLATES: Array<{ suffix: string; intervals: number[] }> = [
  { suffix: "", intervals: [0, 4, 7] },
  { suffix: "m", intervals: [0, 3, 7] },
  { suffix: "7", intervals: [0, 4, 7, 10] },
  { suffix: "m7", intervals: [0, 3, 7, 10] },
  { suffix: "maj7", intervals: [0, 4, 7, 11] },
  { suffix: "sus4", intervals: [0, 5, 7] },
  { suffix: "sus2", intervals: [0, 2, 7] },
  { suffix: "5", intervals: [0, 7] },
];

function classifyPartRole(name: string, instName: string, isDrum: boolean): ScorePartRole {
  if (isDrum) return "drums";
  const hay = `${name} ${instName}`.toLowerCase();
  if (hay.includes("drum") || hay.includes("percussion")) return "drums";
  if (hay.includes("bass")) return "bass";
  if (hay.includes("vocal") || hay.includes("voice") || hay.includes("sax") || hay.includes("melody")) {
    return "vocals";
  }
  if (hay.includes("rhythm") || hay.includes("acoustic") || hay.includes("clean")) {
    return "rhythm";
  }
  if (hay.includes("lead") || hay.includes("solo") || hay.includes("overdrive") || hay.includes("distort") || hay.includes("guitar")) {
    return "lead";
  }
  return "other";
}

function detectChordFromPitchClasses(
  pcs: number[],
  bassPc: number | null
): string | null {
  if (pcs.length < 2) return null;
  const unique = Array.from(new Set(pcs.map((p) => ((p % 12) + 12) % 12)));
  if (unique.length < 2) return null;

  let bestName: string | null = null;
  let bestScore = -999;

  for (let root = 0; root < 12; root++) {
    for (const tpl of CHORD_TEMPLATES) {
      const tplSet = new Set(tpl.intervals.map((iv) => (root + iv) % 12));
      let hits = 0;
      let extras = 0;
      for (const pc of unique) {
        if (tplSet.has(pc)) hits++;
        else extras++;
      }
      if (hits < 2) continue;

      const missing = tpl.intervals.length - hits;
      let score = hits * 3 - extras * 2.5 - missing * 1.4;
      if (bassPc !== null && root === bassPc) score += 2.2;
      // Prefer triads over power chords / 7ths when tied
      if (tpl.suffix === "" || tpl.suffix === "m") score += 0.6;
      if (tpl.suffix === "5" && unique.length >= 3) score -= 2.0;

      if (score > bestScore) {
        bestScore = score;
        bestName = `${PC_NAMES[root]}${tpl.suffix === "5" ? "" : tpl.suffix}`;
      }
    }
  }

  return bestScore >= 3.5 ? bestName : null;
}

function parsePitchToMidi(noteEl: Element): number | null {
  const pitchEl = noteEl.querySelector("pitch");
  if (!pitchEl) return null;
  const step = pitchEl.querySelector("step")?.textContent?.trim().toUpperCase() ?? "";
  const pc = STEP_TO_PC[step];
  if (pc === undefined) return null;
  const alter = parseInt(pitchEl.querySelector("alter")?.textContent ?? "0", 10) || 0;
  const octave = parseInt(pitchEl.querySelector("octave")?.textContent ?? "4", 10);
  if (!Number.isFinite(octave)) return null;
  return (octave + 1) * 12 + pc + alter;
}

function parsePhysicalPosition(noteEl: Element): { stringIndex: number; fret: number } | null {
  // 1) Standard MusicXML <technical><string>1..6</string><fret>N</fret></technical>
  const strText = noteEl.querySelector("notations > technical > string")?.textContent;
  const fretText = noteEl.querySelector("notations > technical > fret")?.textContent;
  if (strText && fretText) {
    const s = parseInt(strText, 10);
    const f = parseInt(fretText, 10);
    if (s >= 1 && s <= 6 && f >= 0 && f <= 24) {
      // MusicXML string 6 = low E (index 0), string 1 = high e (index 5)
      return { stringIndex: 6 - s, fret: f };
    }
  }
  // 2) Songsterr <play><other-play type="songsterr-notation">physical position:0:3</other-play></play>
  // Songsterr physical position: 0 = high e (index 5) .. 5 = low E (index 0)
  const otherPlay = noteEl.querySelector('play > other-play[type="songsterr-notation"]')?.textContent;
  if (otherPlay) {
    const m = otherPlay.match(/physical position:(\d+):(\d+)/);
    if (m) {
      const s = parseInt(m[1], 10);
      const f = parseInt(m[2], 10);
      if (s >= 0 && s <= 5 && f >= 0 && f <= 24) {
        return { stringIndex: 5 - s, fret: f };
      }
    }
  }
  return null;
}

/**
 * Parse a MusicXML string (e.g., exported from Songsterr or Guitar Pro) into:
 * - exact BPM & duration
 * - Rhythm Guitar chord timeline (XmlChordChange[])
 * - Lead Guitar Solo TAB events (TabEvent[])
 * - Full-band AudioContext playback notes (Lead + Rhythm + Bass + Drums)
 */
export function parseMusicXmlScore(xmlText: string): ParsedMusicXmlScore {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, "application/xml");
  const parserErr = doc.querySelector("parsererror");
  if (parserErr) {
    throw new Error("ไฟล์ MusicXML รูปแบบไม่ถูกต้อง");
  }

  // 1) Read <part-list> metadata
  const partInfoMap = new Map<string, ScorePartInfo>();
  const drumInstMidi = new Map<string, number>();

  doc.querySelectorAll("part-list > score-part").forEach((sp) => {
    const id = sp.getAttribute("id") || "";
    const name = sp.querySelector("part-name")?.textContent?.trim() || id;
    const instName =
      sp.querySelector("score-instrument > instrument-name")?.textContent?.trim() || "";
    const midiChan = parseInt(
      sp.querySelector("midi-instrument > midi-channel")?.textContent ?? "1",
      10
    );
    const midiProg = parseInt(
      sp.querySelector("midi-instrument > midi-program")?.textContent ?? "26",
      10
    );
    const isDrum = midiChan === 10;

    sp.querySelectorAll("midi-instrument").forEach((mi) => {
      const miId = mi.getAttribute("id") || "";
      const unpitched = parseInt(mi.querySelector("midi-unpitched")?.textContent ?? "0", 10);
      if (miId && unpitched > 0) {
        drumInstMidi.set(miId, unpitched);
      }
    });

    partInfoMap.set(id, {
      id,
      name,
      instrumentName: instName,
      role: classifyPartRole(name, instName, isDrum),
      midiProgram: midiProg,
      noteCount: 0,
    });
  });

  // If no part is classified as "rhythm" but there are multiple "lead" guitars, assign 2nd as rhythm
  const allInfos = Array.from(partInfoMap.values());
  if (!allInfos.some((p) => p.role === "rhythm")) {
    const leads = allInfos.filter((p) => p.role === "lead");
    if (leads.length >= 2) {
      leads[1].role = "rhythm";
    }
  }

  // 2) Extract global tempo map from the first part (measureNumber -> bpm)
  const tempoByMeasure = new Map<number, number>();
  let initialBpm = 120;
  let foundFirstTempo = false;

  const partEls = Array.from(doc.querySelectorAll("score-partwise > part"));
  if (partEls.length === 0) {
    throw new Error("ไม่พบแทร็กดนตรี (<part>) ในไฟล์ MusicXML");
  }

  partEls[0].querySelectorAll(":scope > measure").forEach((mEl, idx) => {
    const mNum = parseInt(mEl.getAttribute("number") ?? String(idx + 1), 10) || idx + 1;
    const soundEl = mEl.querySelector("sound[tempo]");
    if (soundEl) {
      const t = parseFloat(soundEl.getAttribute("tempo") ?? "");
      if (Number.isFinite(t) && t >= 30 && t <= 260) {
        tempoByMeasure.set(mNum, t);
        if (!foundFirstTempo) {
          initialBpm = Math.round(t);
          foundFirstTempo = true;
        }
      }
    }
  });

  const bandNotes: BandScoreNote[] = [];
  const tabMapsByPart = new Map<string, Map<number, TabNote[]>>();
  const rhythmMeasureBuckets = new Map<number, { startMs: number; pcs: number[]; bassMidi: number }>();
  const lyrics: XmlLyricToken[] = [];

  let maxDurationMs = 0;
  let maxMeasureCount = 0;

  // Choose primary rhythm part for chord extraction and primary lead part for Solo TAB
  const rhythmPartId =
    allInfos.find((p) => p.role === "rhythm")?.id ??
    allInfos.find((p) => p.role === "lead")?.id ??
    null;
  const leadPartId =
    allInfos.find((p) => p.role === "lead")?.id ??
    allInfos.find((p) => p.role === "rhythm")?.id ??
    null;

  for (const partEl of partEls) {
    const partId = partEl.getAttribute("id") || "";
    const info = partInfoMap.get(partId);
    if (!info) continue;
    // Skip vocals/other for band playback to keep sound clean like backing guitar/bass/drums
    const includeInBand =
      info.role === "lead" ||
      info.role === "rhythm" ||
      info.role === "bass" ||
      info.role === "drums";
    const isRhythmSource = partId === rhythmPartId;
    const isLeadSource = partId === leadPartId;
    const isGuitarPart = info.role === "lead" || info.role === "rhythm";
    const isVocalSource = info.role === "vocals";

    if (!includeInBand && !isRhythmSource && !isLeadSource && !isVocalSource) continue;

    let divisions = 960;
    let currentBpm = initialBpm;
    let measureStartMs = 0;
    let measureIdx = 0;

    const measures = Array.from(partEl.querySelectorAll(":scope > measure"));
    if (measures.length > maxMeasureCount) maxMeasureCount = measures.length;

    for (const mEl of measures) {
      measureIdx++;
      const mNum = parseInt(mEl.getAttribute("number") ?? String(measureIdx), 10) || measureIdx;
      const mTempo = tempoByMeasure.get(mNum);
      if (mTempo) currentBpm = mTempo;

      // Read divisions from first attributes child
      const divText = mEl.querySelector("attributes > divisions")?.textContent;
      if (divText) {
        const d = parseInt(divText, 10);
        if (d > 0) divisions = d;
      }

      const msPerTick = 60000 / (currentBpm * divisions);
      let cursorTicks = 0;
      let lastNoteStartTicks = 0;
      let measureMaxTicks = 0;

      // Only read primary staff (staff="1" or no staff tag) to avoid double-counting TAB staff="2"
      for (const child of Array.from(mEl.children)) {
        const tag = child.tagName;
        if (tag === "backup") {
          const dur = parseInt(child.querySelector("duration")?.textContent ?? "0", 10) || 0;
          cursorTicks = Math.max(0, cursorTicks - dur);
          continue;
        }
        if (tag === "forward") {
          const dur = parseInt(child.querySelector("duration")?.textContent ?? "0", 10) || 0;
          cursorTicks += dur;
          if (cursorTicks > measureMaxTicks) measureMaxTicks = cursorTicks;
          continue;
        }
        if (tag !== "note") continue;

        const staffNum = child.querySelector("staff")?.textContent?.trim();
        if (staffNum && staffNum !== "1") continue;
        if (child.querySelector("cue")) continue;

        const isChord = Boolean(child.querySelector("chord"));
        const isRest = Boolean(child.querySelector("rest"));
        const durTicks = parseInt(child.querySelector("duration")?.textContent ?? "0", 10) || 0;

        const noteStartTicks = isChord ? lastNoteStartTicks : cursorTicks;
        if (!isChord) {
          lastNoteStartTicks = cursorTicks;
          cursorTicks += durTicks;
          if (cursorTicks > measureMaxTicks) measureMaxTicks = cursorTicks;
        }

        if (isRest) continue;
        // Skip tied continuations (only trigger on note attack)
        const tieStop = child.querySelector('tie[type="stop"]');
        const tieStart = child.querySelector('tie[type="start"]');
        if (tieStop && !tieStart) continue;

        const timeMs = Math.round(measureStartMs + noteStartTicks * msPerTick);
        const durationMs = Math.max(60, Math.round(durTicks * msPerTick));
        const isMuted = child.querySelector("notehead")?.textContent?.trim() === "x";

        // Capture embedded MusicXML lyrics (e.g. Songsterr vocal track)
        const lyricEl = child.querySelector("lyric");
        if (lyricEl) {
          const txt = lyricEl.querySelector("text")?.textContent?.trim() ?? "";
          const syl = (lyricEl.querySelector("syllabic")?.textContent?.trim() ?? "single") as XmlLyricToken["syllabic"];
          if (txt) {
            lyrics.push({ timeMs, text: txt, syllabic: syl });
          }
        }

        if (!includeInBand && !isRhythmSource && !isLeadSource) continue;

        info.noteCount++;

        if (info.role === "drums") {
          const instId = child.querySelector("instrument")?.getAttribute("id") || "";
          const drumMidi = drumInstMidi.get(instId) ?? 38;
          bandNotes.push({
            timeMs,
            durationMs: 120,
            midi: drumMidi,
            velocity: 0.78,
            role: "drums",
            trackId: partId,
          });
          continue;
        }

        const midi = parsePitchToMidi(child);
        if (midi === null) continue;

        if (includeInBand) {
          bandNotes.push({
            timeMs,
            durationMs,
            midi,
            velocity: info.role === "rhythm" ? 0.68 : info.role === "bass" ? 0.82 : 0.75,
            role: info.role,
            // MusicXML <midi-program> is 1-based (1..128) -> convert to 0-based GM (0..127)
            program: Math.max(0, Math.min(127, (info.midiProgram || 26) - 1)),
            trackId: partId,
            isMuted,
          });
        }

        // Collect pitch classes per half-measure for Rhythm chord detection
        if (isRhythmSource && !isMuted) {
          const halfSlot = mNum * 2 + (noteStartTicks >= divisions * 2 ? 1 : 0);
          const bucket = rhythmMeasureBuckets.get(halfSlot);
          if (!bucket) {
            rhythmMeasureBuckets.set(halfSlot, {
              startMs: timeMs,
              pcs: [midi % 12],
              bassMidi: midi,
            });
          } else {
            bucket.pcs.push(midi % 12);
            if (midi < bucket.bassMidi) bucket.bassMidi = midi;
          }
        }

        // Collect Guitar TAB events for EVERY guitar track (Lead, Rhythm, etc.)
        if (isGuitarPart) {
          const pos = parsePhysicalPosition(child);
          if (pos) {
            const tech: TabNote["technique"] = isMuted
              ? "x"
              : child.querySelector("notations > technical > hammer-on")
              ? "h"
              : child.querySelector("notations > technical > pull-off")
              ? "p"
              : child.querySelector("notations > technical > bend")
              ? "b"
              : child.querySelector("notations > slide")
              ? "/"
              : undefined;

            const rawType = child.querySelector("type")?.textContent?.trim();
            const noteType: TabNote["noteType"] =
              rawType === "whole" ||
              rawType === "half" ||
              rawType === "quarter" ||
              rawType === "eighth" ||
              rawType === "16th"
                ? rawType
                : undefined;

            const bucketKey = Math.round(timeMs / 20) * 20;
            let partTabMap = tabMapsByPart.get(partId);
            if (!partTabMap) {
              partTabMap = new Map<number, TabNote[]>();
              tabMapsByPart.set(partId, partTabMap);
            }
            const list = partTabMap.get(bucketKey) ?? [];
            if (!list.some((n) => n.stringIndex === pos.stringIndex && n.fret === pos.fret)) {
              list.push({
                stringIndex: pos.stringIndex,
                fret: pos.fret,
                midi,
                ...(noteType ? { noteType } : {}),
                ...(tech ? { technique: tech } : {}),
              });
            }
            partTabMap.set(bucketKey, list);
          }
        }
      }

      const fallbackMeasureTicks = divisions * 4;
      measureStartMs += (measureMaxTicks > 0 ? measureMaxTicks : fallbackMeasureTicks) * msPerTick;
    }

    if (measureStartMs > maxDurationMs) maxDurationMs = measureStartMs;
  }

  // 3) Collapse consecutive identical half-measure chords into clean XmlChordChange[]
  const sortedSlots = Array.from(rhythmMeasureBuckets.entries()).sort((a, b) => a[0] - b[0]);
  const rhythmChords: XmlChordChange[] = [];
  for (const [slotKey, bucket] of sortedSlots) {
    const detected = detectChordFromPitchClasses(bucket.pcs, bucket.bassMidi % 12);
    if (!detected) continue;
    const prev = rhythmChords[rhythmChords.length - 1];
    if (!prev || prev.chord !== detected) {
      rhythmChords.push({
        chord: detected,
        timestampMs: bucket.startMs,
        measureNumber: Math.floor(slotKey / 2),
      });
    }
  }

  // 4) Build sorted TabEvent[] for every guitar track
  const tabTracks: XmlTabTrack[] = [];
  for (const info of allInfos) {
    const partMap = tabMapsByPart.get(info.id);
    if (!partMap || partMap.size === 0) continue;
    const cleanLabel = info.name.replace(/\s*\(retranscribed\)\s*/gi, "").trim() || info.id;
    const evs: TabEvent[] = Array.from(partMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([ts, notes], idx) => ({
        id: `xml-${info.id}-tab-${idx}`,
        timestampMs: ts,
        section: cleanLabel,
        notes,
      }));
    tabTracks.push({
      partId: info.id,
      label: cleanLabel,
      role: info.role,
      events: evs,
    });
  }

  const soloTabEvents: TabEvent[] =
    tabTracks.find((t) => t.partId === leadPartId)?.events ??
    tabTracks[0]?.events ??
    [];

  bandNotes.sort((a, b) => a.timeMs - b.timeMs);
  lyrics.sort((a, b) => a.timeMs - b.timeMs);

  return {
    bpm: initialBpm,
    durationMs: Math.round(maxDurationMs),
    measureCount: maxMeasureCount,
    parts: Array.from(partInfoMap.values()),
    rhythmChords,
    soloTabEvents,
    tabTracks,
    bandNotes,
    lyrics,
  };
}

function normalizeRoot(chord: string): string {
  const m = chord.trim().match(/^([A-G][#b]?)/i);
  if (!m) return chord.toUpperCase();
  const r = m[1][0].toUpperCase() + (m[1][1] ?? "");
  const enharmonic: Record<string, string> = {
    "Db": "C#",
    "D#": "Eb",
    "Gb": "F#",
    "G#": "Ab",
    "A#": "Bb",
  };
  return enharmonic[r] ?? r;
}

function chordSimilarity(a: string, b: string): number {
  const ca = a.trim().split("/")[0];
  const cb = b.trim().split("/")[0];
  if (ca.toLowerCase() === cb.toLowerCase()) return 3.0;
  const ra = normalizeRoot(ca);
  const rb = normalizeRoot(cb);
  const aMinor = /m(?!aj)/i.test(ca);
  const bMinor = /m(?!aj)/i.test(cb);
  if (ra === rb && aMinor === bMinor) return 2.5;
  if (ra === rb) return 1.0;
  return -1.5;
}

/**
 * Align existing Thai lyric chordEvents onto the exact MusicXML Rhythm chord timestamps
 * using Needleman-Wunsch / DP sequence alignment so lyrics + chords lock to the score.
 */
export function alignLyricsToMusicXmlChords(
  existingEvents: ChordEvent[],
  xmlChords: XmlChordChange[],
  totalDurationMs: number
): { aligned: ChordEvent[]; matchedCount: number } {
  const n = existingEvents.length;
  const m = xmlChords.length;
  if (n === 0 || m === 0) {
    return { aligned: existingEvents, matchedCount: 0 };
  }

  // DP table: align n lyric chords into m XML chord changes (allowing skips in XML or lyric)
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  const bt: Uint8Array[] = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));

  const GAP_LYRIC = -1.2;
  const GAP_XML = -0.35; // XML may have extra instrumental bars not in lyric sheet

  for (let i = 1; i <= n; i++) {
    dp[i][0] = i * GAP_LYRIC;
    bt[i][0] = 1; // up
  }
  for (let j = 1; j <= m; j++) {
    dp[0][j] = j * GAP_XML;
    bt[0][j] = 2; // left
  }

  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const diag = dp[i - 1][j - 1] + chordSimilarity(existingEvents[i - 1].chord, xmlChords[j - 1].chord);
      const up = dp[i - 1][j] + GAP_LYRIC;
      const left = dp[i][j - 1] + GAP_XML;
      if (diag >= up && diag >= left) {
        dp[i][j] = diag;
        bt[i][j] = 0;
      } else if (up >= left) {
        dp[i][j] = up;
        bt[i][j] = 1;
      } else {
        dp[i][j] = left;
        bt[i][j] = 2;
      }
    }
  }

  // Backtrack matched lyric index -> XML timestampMs
  const matchedMs = new Array<number | null>(n).fill(null);
  let i = n;
  let j = m;
  let matchedCount = 0;
  while (i > 0 && j > 0) {
    const dir = bt[i][j];
    if (dir === 0) {
      if (chordSimilarity(existingEvents[i - 1].chord, xmlChords[j - 1].chord) > 0) {
        matchedMs[i - 1] = xmlChords[j - 1].timestampMs;
        matchedCount++;
      }
      i--;
      j--;
    } else if (dir === 1) {
      i--;
    } else {
      j--;
    }
  }

  // Interpolate any unmatched lyric chord indices smoothly between matched anchors
  const aligned = existingEvents.map((ev) => ({ ...ev }));
  let lastAnchorIdx = -1;
  for (let k = 0; k < n; k++) {
    if (matchedMs[k] !== null) {
      aligned[k].timestampMs = matchedMs[k]!;
      if (lastAnchorIdx >= 0 && k - lastAnchorIdx > 1) {
        const startMs = aligned[lastAnchorIdx].timestampMs;
        const endMs = aligned[k].timestampMs;
        const steps = k - lastAnchorIdx;
        for (let t = 1; t < steps; t++) {
          aligned[lastAnchorIdx + t].timestampMs = Math.round(
            startMs + ((endMs - startMs) * t) / steps
          );
        }
      } else if (lastAnchorIdx === -1 && k > 0) {
        const endMs = aligned[k].timestampMs;
        for (let t = 0; t < k; t++) {
          aligned[t].timestampMs = Math.round((endMs * t) / k);
        }
      }
      lastAnchorIdx = k;
    }
  }

  if (lastAnchorIdx >= 0 && lastAnchorIdx < n - 1) {
    const startMs = aligned[lastAnchorIdx].timestampMs;
    const endMs = Math.max(startMs + 2000, totalDurationMs - 1000);
    const steps = n - 1 - lastAnchorIdx;
    for (let t = 1; t <= steps; t++) {
      aligned[lastAnchorIdx + t].timestampMs = Math.round(
        startMs + ((endMs - startMs) * t) / steps
      );
    }
  }

  return { aligned, matchedCount };
}

export function buildChordTextFromXmlChords(
  xmlChords: XmlChordChange[],
  lyrics: XmlLyricToken[] = []
): string {
  if (xmlChords.length === 0) return "[Intro]\n[C]  [G]  [Am]  [F]";
  if (lyrics.length < 8) {
    const lines: string[] = ["[MusicXML Score]"];
    for (let i = 0; i < xmlChords.length; i += 4) {
      const chunk = xmlChords
        .slice(i, i + 4)
        .map((c) => `[${c.chord}]`)
        .join("  ");
      lines.push(chunk);
    }
    return lines.join("\n");
  }

  // Group embedded syllables into words & attach to nearest chord slot
  const wordsByChord = new Map<number, string[]>();
  let curWord = "";
  let curWordMs = 0;
  const flushWord = () => {
    const w = curWord.trim();
    if (!w) return;
    let bestIdx = 0;
    for (let i = 0; i < xmlChords.length; i++) {
      if (xmlChords[i].timestampMs <= curWordMs + 250) bestIdx = i;
      else break;
    }
    const arr = wordsByChord.get(bestIdx) ?? [];
    arr.push(w);
    wordsByChord.set(bestIdx, arr);
    curWord = "";
  };

  for (const tok of lyrics) {
    if (tok.syllabic === "single") {
      flushWord();
      curWord = tok.text;
      curWordMs = tok.timeMs;
      flushWord();
    } else if (tok.syllabic === "begin") {
      flushWord();
      curWord = tok.text;
      curWordMs = tok.timeMs;
    } else {
      curWord += tok.text;
      if (tok.syllabic === "end") flushWord();
    }
  }
  flushWord();

  const lines: string[] = ["[Songsterr Score]"];
  for (let i = 0; i < xmlChords.length; i += 4) {
    const segs: string[] = [];
    for (let j = i; j < Math.min(xmlChords.length, i + 4); j++) {
      const w = (wordsByChord.get(j) ?? []).join(" ");
      segs.push(w ? `[${xmlChords[j].chord}]${w}` : `[${xmlChords[j].chord}]`);
    }
    lines.push(segs.join(" "));
  }
  return lines.join("\n");
}

const KNOWN_ARTISTS = [
  "big ass",
  "bigass",
  "loso",
  "sek loso",
  "labanoon",
  "bodyslam",
  "potato",
  "silly fools",
  "cocktail",
  "eagles",
  "luna sea",
  "the cranberries",
  "cranberries",
  "led zeppelin",
];

export function parseSongMetaFromFilename(filename: string): {
  title: string;
  artist: string;
  pairKey: string;
  isDuplicateCopy: boolean;
} {
  const isDuplicateCopy = /\(\d+\)\.[^.]+$/.test(filename);
  const cleaned = filename
    .replace(/\.[^/.]+$/, "")
    .replace(/\s*\(\d+\)\s*$/, "")
    .replace(/-\d{2}-\d{2}-\d{4}$/, "")
    .replace(/【[^】]*】/g, "")
    .replace(/「[^」]*」/g, "")
    .replace(/\(Tab Bass\)/gi, "")
    .replace(/\bby\s+nack\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  let title = cleaned;
  let artist = "";

  const parts = cleaned.split("-").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const firstLower = parts[0].toLowerCase();
    const secondLower = parts[1].toLowerCase();
    const firstIsArtist = KNOWN_ARTISTS.some((a) => firstLower === a || firstLower.includes(a));
    const secondIsArtist = KNOWN_ARTISTS.some((a) => secondLower === a || secondLower.includes(a));

    if (secondIsArtist && !firstIsArtist) {
      title = parts[0];
      artist = parts.slice(1).join(" - ");
    } else {
      artist = parts[0];
      title = parts.slice(1).join(" - ");
    }
  }

  // Normalize BigASS -> Big Ass
  if (/^big\s*ass$/i.test(artist)) artist = "Big Ass";
  if (/^loso$/i.test(artist)) artist = "LOSO";

  const pairKey = title
    .toLowerCase()
    .replace(/[^a-z0-9\u0E00-\u0E7F]+/g, "");

  return { title, artist, pairKey, isDuplicateCopy };
}
