import type { ChordEvent, ParsedLine, StrumPatternId } from "@/types/studio";
import { STRUM_PATTERNS, type StrumStroke } from "@/lib/strum-patterns";
import { unlockAudioContext } from "@/lib/audio/strum-synth";

export interface AutoSyncResult {
  events: ChordEvent[];
  /** Average cosine similarity (0..1) of aligned chords against audio chroma */
  avgMatch: number;
  /** Human-friendly confidence percentage (0..100) */
  confidencePct: number;
  /** Audio duration in ms */
  audioDurationMs: number;
  /** Detected semitone shift between written chords and audio (e.g. 1 for Capo on fret 1) */
  detectedCapoShift: number;
  /** Detected 8-beat strum pattern (1 & 2 & 3 & 4 &) from high-mid percussive attack */
  detectedStrumSteps: StrumStroke[];
  /** Closest built-in strum preset ID */
  detectedStrumPatternId: StrumPatternId;
  /** Per-section dynamically detected strum patterns (e.g. Intro -> single, Verse -> staccato/chuck, Chorus -> rock/pop) */
  detectedSectionStrums: Record<string, StrumPatternId>;
}

const NOTE_TO_PC: Record<string, number> = {
  C: 0,
  "C#": 1,
  Db: 1,
  D: 2,
  "D#": 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  "E#": 5,
  F: 5,
  "F#": 6,
  Gb: 6,
  G: 7,
  "G#": 8,
  Ab: 8,
  A: 9,
  "A#": 10,
  Bb: 10,
  B: 11,
  Cb: 11,
  "B#": 0,
};

/**
 * Builds a normalized 12-bin Pitch Class Profile (Chroma template) for a chord symbol
 * (e.g. "A", "F#m", "Bm7", "Dsus4", "G/B", "C#m7b5").
 */
export function buildChordChromaTemplate(chordName: string): Float32Array {
  const vec = new Float32Array(12);
  const clean = chordName.trim();
  const match = clean.match(/^([A-G][#b]?)(.*?)(?:\/([A-G][#b]?))?$/);
  if (!match) {
    vec.fill(1 / Math.sqrt(12));
    return vec;
  }

  const root = NOTE_TO_PC[match[1]] ?? 0;
  const quality = (match[2] || "").trim();
  const bass = match[3] ? NOTE_TO_PC[match[3]] : undefined;

  const isMinor =
    /^m(?!aj)/i.test(quality) || /^min/i.test(quality) || quality.startsWith("-");
  const isDim = /dim|°/i.test(quality);
  const isAug = /aug|\+/i.test(quality);
  const isSus2 = /sus2/i.test(quality);
  const isSus4 = /sus4|sus(?!2)/i.test(quality);
  const isMaj7 = /maj7|M7|Δ/i.test(quality);
  const isDom7 = !isMaj7 && /7/.test(quality);
  const isAdd9 = /9/.test(quality);

  const addTone = (semitones: number, weight: number) => {
    const pc = (root + semitones + 120) % 12;
    vec[pc] += weight;
    // Slight 3rd-harmonic (+7 semitones) bleed typical of real guitar/bass recordings
    vec[(pc + 7) % 12] += weight * 0.16;
  };

  // Root
  addTone(0, 1.0);

  // Third / Sus
  if (isSus2) {
    addTone(2, 0.8);
  } else if (isSus4) {
    addTone(5, 0.8);
  } else if (isMinor || isDim) {
    addTone(3, 0.88);
  } else {
    addTone(4, 0.88);
  }

  // Fifth
  if (isDim) {
    addTone(6, 0.78);
  } else if (isAug) {
    addTone(8, 0.78);
  } else {
    addTone(7, 0.82);
  }

  // Extensions
  if (isMaj7) addTone(11, 0.55);
  else if (isDom7) addTone(10, 0.55);
  if (isAdd9) addTone(2, 0.4);

  // Slash bass note
  if (bass !== undefined) {
    vec[bass] += 0.55;
  }

  // L2 normalize
  let norm = 0;
  for (let i = 0; i < 12; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < 12; i++) vec[i] /= norm;
  return vec;
}

/**
 * In-place iterative Radix-2 Cooley-Tukey FFT.
 * `re` and `im` must have length = power of 2.
 */
function fftInPlace(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wStepRe = Math.cos(ang);
    const wStepIm = Math.sin(ang);

    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;

        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }
}

interface ChromaFeatures {
  /** Flattened [numFrames * 12] normalized chroma vectors */
  chroma: Float32Array;
  /** Per-frame RMS energy */
  rms: Float32Array;
  /** Per-frame chroma flux (harmonic change strength, 0..1) */
  flux: Float32Array;
  /** Per-frame high-mid (1.2kHz–4.8kHz) positive attack energy for strum rhythm detection */
  strumAttack: Float32Array;
  numFrames: number;
  hopSec: number;
}

/**
 * Extracts ~10.8 Hz normalized 12-bin chroma frames + harmonic flux from an AudioBuffer.
 */
function extractChromaFeatures(buffer: AudioBuffer): ChromaFeatures {
  const srcRate = buffer.sampleRate;
  const decimate = Math.max(1, Math.round(srcRate / 11025));
  const targetRate = srcRate / decimate;

  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const monoLen = Math.floor(ch0.length / decimate);
  const mono = new Float32Array(monoLen);

  // Simple box-car average decimation (acts as lightweight anti-alias filter)
  for (let i = 0; i < monoLen; i++) {
    let sum = 0;
    const base = i * decimate;
    for (let d = 0; d < decimate; d++) {
      const s = ch1 ? 0.5 * (ch0[base + d] + ch1[base + d]) : ch0[base + d];
      sum += s;
    }
    mono[i] = sum / decimate;
  }

  const fftSize = 2048;
  const hopSize = 512; // ~46.4ms/frame (2x sharper timing resolution)
  const numFrames = Math.max(1, Math.floor((monoLen - fftSize) / hopSize) + 1);
  const hopSec = hopSize / targetRate;

  // Precompute Hann window
  const hann = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
  }

  // Precompute FFT bin -> pitch class mapping (75 Hz .. 2200 Hz harmony band)
  const minBin = Math.max(1, Math.floor((75 * fftSize) / targetRate));
  const maxBin = Math.min(fftSize / 2 - 1, Math.ceil((2200 * fftSize) / targetRate));
  const strumMinBin = Math.max(1, Math.floor((1200 * fftSize) / targetRate));
  const strumMaxBin = Math.min(fftSize / 2 - 1, Math.ceil((4800 * fftSize) / targetRate));
  const binPc = new Int8Array(maxBin + 1);
  const binWeight = new Float32Array(maxBin + 1);

  for (let b = minBin; b <= maxBin; b++) {
    const freq = (b * targetRate) / fftSize;
    const midi = 69 + 12 * Math.log2(freq / 440);
    const nearest = Math.round(midi);
    const centsOff = Math.abs(midi - nearest);
    binPc[b] = ((nearest % 12) + 12) % 12;
    // Emphasize guitar/bass fundamental-to-midrange (100Hz - 1000Hz) and in-tune bins
    const tuneWeight = Math.max(0.2, 1 - centsOff * 1.4);
    const bandWeight = freq < 160 ? 1.15 : freq < 900 ? 1.0 : 0.7;
    binWeight[b] = tuneWeight * bandWeight;
  }

  const rawChroma = new Float32Array(numFrames * 12);
  const rms = new Float32Array(numFrames);
  const highMidEnergy = new Float32Array(numFrames);
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);

  for (let f = 0; f < numFrames; f++) {
    const offset = f * hopSize;
    let sqSum = 0;
    for (let i = 0; i < fftSize; i++) {
      const sample = offset + i < monoLen ? mono[offset + i] : 0;
      sqSum += sample * sample;
      re[i] = sample * hann[i];
      im[i] = 0;
    }
    rms[f] = Math.sqrt(sqSum / fftSize);

    fftInPlace(re, im);

    const baseOut = f * 12;
    for (let b = minBin; b <= maxBin; b++) {
      const magSq = re[b] * re[b] + im[b] * im[b];
      if (magSq > 1e-10) {
        // Magnitude^1.5 sharpens harmonic peaks over broadband drums/vocals
        const mag = Math.pow(magSq, 0.75) * binWeight[b];
        rawChroma[baseOut + binPc[b]] += mag;
      }
    }

    let hmSum = 0;
    for (let b = strumMinBin; b <= strumMaxBin; b++) {
      hmSum += Math.sqrt(re[b] * re[b] + im[b] * im[b]);
    }
    highMidEnergy[f] = hmSum;
  }

  // Positive high-mid onset flux (guitar pick/strum attack)
  const strumAttack = new Float32Array(numFrames);
  for (let f = 1; f < numFrames; f++) {
    strumAttack[f] = Math.max(0, highMidEnergy[f] - highMidEnergy[f - 1]);
  }

  // Smooth over 3 frames, suppress broadband rock distortion floor, sharpen peaks, & L2-normalize
  const chroma = new Float32Array(numFrames * 12);
  for (let f = 0; f < numFrames; f++) {
    const fPrev = Math.max(0, f - 1) * 12;
    const fCurr = f * 12;
    const fNext = Math.min(numFrames - 1, f + 1) * 12;
    let sum = 0;
    for (let p = 0; p < 12; p++) {
      const v =
        0.25 * rawChroma[fPrev + p] +
        0.5 * rawChroma[fCurr + p] +
        0.25 * rawChroma[fNext + p];
      chroma[fCurr + p] = v;
      sum += v;
    }
    // Subtract broadband floor (crucial for distorted rock guitars / cymbals) & square to sharpen true chord tones
    const floor = (sum / 12) * 0.55;
    let norm = 0;
    for (let p = 0; p < 12; p++) {
      const sharpened = Math.max(0, chroma[fCurr + p] - floor);
      const val = sharpened * sharpened;
      chroma[fCurr + p] = val;
      norm += val * val;
    }
    norm = Math.sqrt(norm);
    if (norm > 1e-8) {
      for (let p = 0; p < 12; p++) chroma[fCurr + p] /= norm;
    }
  }

  // Compute combined harmonic change flux + RMS onset attack (0..1)
  const flux = new Float32Array(numFrames);
  let maxFlux = 1e-6;
  for (let f = 2; f < numFrames - 2; f++) {
    let distSq = 0;
    for (let p = 0; p < 12; p++) {
      const before = 0.5 * (chroma[(f - 2) * 12 + p] + chroma[(f - 1) * 12 + p]);
      const after = 0.5 * (chroma[f * 12 + p] + chroma[(f + 1) * 12 + p]);
      const diff = after - before;
      distSq += diff * diff;
    }
    const harmonicChange = Math.sqrt(distSq);
    const rmsRise = Math.max(0, rms[f] - rms[f - 1]);
    const val = harmonicChange + rmsRise * 2.5;
    flux[f] = val;
    if (val > maxFlux) maxFlux = val;
  }
  for (let f = 0; f < numFrames; f++) {
    flux[f] /= maxFlux;
  }

  return { chroma, rms, flux, strumAttack, numFrames, hopSec };
}

/**
 * Estimates an 8-beat strum pattern (1 & 2 & 3 & 4 &) by folding high-mid percussive
 * attack energy across all aligned 1-bar chord spans.
 */
function detectStrumPatternFromAlignedBars(
  strumAttack: Float32Array,
  hopSec: number,
  alignedEvents: ChordEvent[],
  bpm: number
): { steps: StrumStroke[]; patternId: StrumPatternId } {
  const defaultSteps: StrumStroke[] = [...STRUM_PATTERNS.pop.steps];
  if (alignedEvents.length < 2) {
    return { steps: defaultSteps, patternId: "pop" };
  }

  const slotSum = new Float64Array(8);
  let barCount = 0;
  const fallbackBarMs = (60000 / Math.max(45, Math.min(180, bpm))) * 4;

  for (let i = 0; i < alignedEvents.length - 1; i++) {
    const startMs = alignedEvents[i].timestampMs;
    const durMs = alignedEvents[i + 1].timestampMs - startMs;
    // Only fold clean 1-bar spans (skip half-bar quick changes or long multi-bar solos)
    if (durMs < 1500 || durMs > 4200) continue;

    const slotDurMs = durMs / 8;
    for (let s = 0; s < 8; s++) {
      const centerFrame = Math.round(((startMs + s * slotDurMs) / 1000) / hopSec);
      let peak = 0;
      for (let df = -1; df <= 1; df++) {
        const idx = centerFrame + df;
        if (idx >= 0 && idx < strumAttack.length && strumAttack[idx] > peak) {
          peak = strumAttack[idx];
        }
      }
      slotSum[s] += peak;
    }
    barCount++;
  }

  // Fallback: fold using BPM bar grid if chord durations were mostly irregular
  if (barCount < 3) {
    const startMs = alignedEvents[0].timestampMs;
    const totalBars = Math.min(24, Math.floor((strumAttack.length * hopSec * 1000 - startMs) / fallbackBarMs));
    for (let b = 0; b < totalBars; b++) {
      const barStart = startMs + b * fallbackBarMs;
      const slotDurMs = fallbackBarMs / 8;
      for (let s = 0; s < 8; s++) {
        const centerFrame = Math.round(((barStart + s * slotDurMs) / 1000) / hopSec);
        if (centerFrame >= 0 && centerFrame < strumAttack.length) {
          slotSum[s] += strumAttack[centerFrame];
        }
      }
      barCount++;
    }
  }

  if (barCount === 0) {
    return { steps: defaultSteps, patternId: "pop" };
  }

  let maxVal = 1e-6;
  let sumVal = 0;
  for (let s = 0; s < 8; s++) {
    if (slotSum[s] > maxVal) maxVal = slotSum[s];
    sumVal += slotSum[s];
  }
  const meanNorm = sumVal / (8 * maxVal);
  const threshold = Math.max(0.32, Math.min(0.62, meanNorm * 0.92));

  const steps: StrumStroke[] = new Array(8).fill("-");
  // Beat 1 is always anchored as Downstroke
  steps[0] = "D";
  for (let s = 1; s < 8; s++) {
    const norm = slotSum[s] / maxVal;
    if (norm >= threshold) {
      // Natural alternating wrist motion: on-beats (2,3,4) = Down, off-beats (&) = Up
      steps[s] = s % 2 === 0 ? "D" : "U";
    }
  }

  // Ensure musical density (at least 3 hits, at most 6 hits so it doesn't clutter)
  const hitIndices = steps
    .map((st, idx) => ({ st, idx, score: slotSum[idx] / maxVal }))
    .filter((x) => x.idx > 0);
  const activeHits = hitIndices.filter((x) => x.st !== "-");
  if (activeHits.length < 2) {
    hitIndices
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .forEach((x) => {
        steps[x.idx] = x.idx % 2 === 0 ? "D" : "U";
      });
  } else if (activeHits.length > 5) {
    activeHits
      .sort((a, b) => a.score - b.score)
      .slice(0, activeHits.length - 5)
      .forEach((x) => {
        steps[x.idx] = "-";
      });
  }

  // Find closest built-in preset by similarity
  let bestPreset: StrumPatternId = "pop";
  let bestMatches = -1;
  for (const preset of Object.values(STRUM_PATTERNS)) {
    let matches = 0;
    for (let s = 0; s < 8; s++) {
      if (preset.steps[s] === steps[s]) matches += 2;
      else if ((preset.steps[s] !== "-") === (steps[s] !== "-")) matches += 1;
    }
    if (matches > bestMatches) {
      bestMatches = matches;
      bestPreset = preset.id;
    }
  }

  return { steps, patternId: bestPreset };
}

/**
 * Classifies an appropriate strumming pattern per song section (Intro, Verse, Chorus, Bridge, Outro)
 * by comparing each section's RMS loudness & 8th-note attack density against the full song.
 */
function detectSectionStrumsFromAudio(
  rms: Float32Array,
  strumAttack: Float32Array,
  hopSec: number,
  alignedEvents: ChordEvent[],
  lines: ParsedLine[] | undefined,
  globalPreset: StrumPatternId
): Record<string, StrumPatternId> {
  if (!lines || lines.length === 0 || alignedEvents.length === 0) return {};

  // Map lineIndex -> sectionLabel
  const lineToSection = new Map<number, string>();
  let currentSec = "Intro";
  for (const line of lines) {
    if (line.isSectionHeader && line.sectionLabel) {
      currentSec = line.sectionLabel.trim();
    } else {
      lineToSection.set(line.lineIndex, currentSec);
    }
  }

  // Group aligned events by section
  const sectionSpans = new Map<string, Array<{ startMs: number; endMs: number }>>();
  for (let i = 0; i < alignedEvents.length; i++) {
    const ev = alignedEvents[i];
    const sec = lineToSection.get(ev.lineIndex);
    if (!sec) continue;
    const nextMs =
      i + 1 < alignedEvents.length ? alignedEvents[i + 1].timestampMs : ev.timestampMs + 2500;
    const list = sectionSpans.get(sec) ?? [];
    list.push({ startMs: ev.timestampMs, endMs: Math.max(ev.timestampMs + 400, nextMs) });
    sectionSpans.set(sec, list);
  }

  // Song-wide 90th-percentile RMS as reference "full band" loudness
  const sortedRms = Array.from(rms).sort((a, b) => a - b);
  const refRms = sortedRms[Math.floor(sortedRms.length * 0.9)] || 1e-6;

  const result: Record<string, StrumPatternId> = {};

  for (const [sec, spans] of sectionSpans.entries()) {
    let secRmsSum = 0;
    let secFrames = 0;
    const slotSum = new Float64Array(8);
    let slotBars = 0;

    for (const sp of spans) {
      const fStart = Math.max(0, Math.floor((sp.startMs / 1000) / hopSec));
      const fEnd = Math.min(rms.length - 1, Math.ceil((sp.endMs / 1000) / hopSec));
      for (let f = fStart; f <= fEnd; f++) {
        secRmsSum += rms[f];
        secFrames++;
      }

      const durMs = sp.endMs - sp.startMs;
      if (durMs >= 1100 && durMs <= 4500) {
        const slotMs = durMs / 8;
        for (let s = 0; s < 8; s++) {
          const cf = Math.round(((sp.startMs + s * slotMs) / 1000) / hopSec);
          if (cf >= 0 && cf < strumAttack.length) slotSum[s] += strumAttack[cf];
        }
        slotBars++;
      }
    }

    const relRms = secFrames > 0 ? secRmsSum / (secFrames * refRms) : 0.6;
    let maxSlot = 1e-6;
    for (let s = 0; s < 8; s++) if (slotSum[s] > maxSlot) maxSlot = slotSum[s];
    let activeSlots = 0;
    for (let s = 0; s < 8; s++) {
      if (slotSum[s] / maxSlot >= 0.45) activeSlots++;
    }

    const secLower = sec.toLowerCase();
    const isIntroOrOutro = /intro|outro|อินโทร/.test(secLower);
    const isChorus = /chorus|hook|ฮุค/.test(secLower);
    const isVerseOrPre = /verse|pre|bridge|ท่อน/.test(secLower);

    if ((isIntroOrOutro && relRms < 0.72) || relRms < 0.42 || (slotBars > 0 && activeSlots <= 2)) {
      // Quiet / sparse Intro, Outro, or breakdown -> single held downstroke
      result[sec] = "single";
    } else if (isVerseOrPre && relRms < 0.78) {
      // Mid-energy Verse: check if off-beats (&) are strong (chuck/ซมซาน groove) vs on-beat bursts (staccato)
      const offBeatEnergy = slotSum[1] + slotSum[3] + slotSum[5] + slotSum[7];
      const onBeatEnergy = slotSum[0] + slotSum[2] + slotSum[4] + slotSum[6] + 1e-6;
      result[sec] = offBeatEnergy / onBeatEnergy >= 0.75 ? "chuck" : "staccato";
    } else if (isChorus || relRms >= 0.78) {
      // Full-energy Chorus -> full driving pattern
      result[sec] =
        globalPreset === "single" || globalPreset === "staccato"
          ? relRms >= 0.85
            ? "rock"
            : "pop"
          : globalPreset;
    } else {
      result[sec] = globalPreset;
    }
  }

  return result;
}

/**
 * Performs Semi-Markov / Viterbi Forced Alignment between the known chord sequence
 * and the audio's 12-bin Chroma features.
 * Handles variable chord lengths (half-bar, 1-bar, 2-bar, solo gaps) automatically.
 */
export function alignChordsToAudioBuffer(
  buffer: AudioBuffer,
  chordEvents: ChordEvent[],
  bpm = 90,
  lines?: ParsedLine[]
): AutoSyncResult {
  const audioDurationMs = Math.round(buffer.duration * 1000);
  if (chordEvents.length === 0) {
    return {
      events: [],
      avgMatch: 0,
      confidencePct: 0,
      audioDurationMs,
      detectedCapoShift: 0,
      detectedStrumSteps: [...STRUM_PATTERNS.pop.steps],
      detectedStrumPatternId: "pop",
      detectedSectionStrums: {},
    };
  }

  const { chroma, rms, flux, strumAttack, numFrames, hopSec } = extractChromaFeatures(buffer);
  const M = chordEvents.length;
  const T = numFrames;

  // Detect active music start/end (skip leading/trailing silence)
  let maxRms = 1e-6;
  for (let t = 0; t < T; t++) {
    if (rms[t] > maxRms) maxRms = rms[t];
  }
  const silenceThresh = maxRms * 0.08;
  let firstActive = 0;
  while (firstActive < T - 1 && rms[firstActive] < silenceThresh) firstActive++;
  let lastActive = T - 1;
  while (lastActive > firstActive + 1 && rms[lastActive] < silenceThresh) lastActive--;

  const activeSpan = Math.max(M * 2, lastActive - firstActive);

  // Build chord templates & auto-detect Capo / key semitone shift (0..11) against the MP3
  const baseTemplates = chordEvents.map((ev) => buildChordChromaTemplate(ev.chord));

  const avgAudioChroma = new Float32Array(12);
  for (let t = firstActive; t <= lastActive; t++) {
    const cOff = t * 12;
    for (let p = 0; p < 12; p++) avgAudioChroma[p] += chroma[cOff + p];
  }
  let audioNorm = 0;
  for (let p = 0; p < 12; p++) audioNorm += avgAudioChroma[p] * avgAudioChroma[p];
  audioNorm = Math.sqrt(audioNorm) || 1;
  for (let p = 0; p < 12; p++) avgAudioChroma[p] /= audioNorm;

  const avgChordChroma = new Float32Array(12);
  for (const tpl of baseTemplates) {
    for (let p = 0; p < 12; p++) avgChordChroma[p] += tpl[p];
  }
  let chordNorm = 0;
  for (let p = 0; p < 12; p++) chordNorm += avgChordChroma[p] * avgChordChroma[p];
  chordNorm = Math.sqrt(chordNorm) || 1;
  for (let p = 0; p < 12; p++) avgChordChroma[p] /= chordNorm;

  let detectedCapoShift = 0;
  let bestShiftScore = -1;
  for (let shift = 0; shift < 12; shift++) {
    let dot = 0;
    for (let p = 0; p < 12; p++) {
      dot += avgChordChroma[p] * avgAudioChroma[(p + shift) % 12];
    }
    // Slight tie-break bonus for shift=0 so non-capo songs stay at 0
    const score = dot + (shift === 0 ? 0.03 : 0);
    if (score > bestShiftScore) {
      bestShiftScore = score;
      detectedCapoShift = shift;
    }
  }

  // Rotate chord templates by detectedCapoShift (preserves written chord names while matching MP3 key)
  const templates =
    detectedCapoShift === 0
      ? baseTemplates
      : baseTemplates.map((tpl) => {
          const rotated = new Float32Array(12);
          for (let p = 0; p < 12; p++) {
            rotated[(p + detectedCapoShift) % 12] = tpl[p];
          }
          return rotated;
        });

  const stride = T + 1;
  const prefixSim = new Float32Array(M * stride);

  for (let i = 0; i < M; i++) {
    const tpl = templates[i];
    const rowOff = i * stride;
    let acc = 0;
    for (let t = 0; t < T; t++) {
      const cOff = t * 12;
      let dot = 0;
      for (let p = 0; p < 12; p++) {
        dot += tpl[p] * chroma[cOff + p];
      }
      acc += dot;
      prefixSim[rowOff + t + 1] = acc;
    }
  }

  // Duration bounds (adaptive to song length & chord count so fast Chorus & long Verse chords both fit freely)
  const avgFramesPerChord = activeSpan / M;
  const minDur = Math.max(
    4, // ~185ms absolute floor
    Math.min(Math.floor(avgFramesPerChord * 0.22), Math.round(0.42 / hopSec))
  );
  const maxDur = Math.min(
    T,
    Math.max(
      Math.ceil(avgFramesPerChord * 5.0),
      Math.round(16 / hopSec) // up to ~16s for long intro/solo/interlude gaps
    )
  );
  const targetLogDur = Math.log(Math.max(minDur + 1, avgFramesPerChord));

  // Precompute PER-CHORD duration penalty (NOT multiplied by d, so long 4-8s Verse chords
  // are never artificially crushed into fast 1-1.5s Chorus chords!)
  const durPenalty = new Float32Array(maxDur + 1);
  for (let d = minDur; d <= maxDur; d++) {
    const logRatio = Math.log(d) - targetLogDur;
    durPenalty[d] = 0.55 * logRatio * logRatio;
  }

  // DP tables: dp[i * stride + t] = best total score placing chords 0..i ending at frame t
  const NEG_INF = -1e15;
  const dp = new Float32Array(M * stride);
  const parent = new Int32Array(M * stride);
  dp.fill(NEG_INF);
  parent.fill(-1);

  // Chord 0 can start near firstActive (up to +18% of activeSpan for long non-chord intros)
  const maxStart0 = Math.min(
    T - M * minDur,
    firstActive + Math.min(Math.round(25 / hopSec), Math.floor(activeSpan * 0.18))
  );
  const start0Min = Math.max(0, firstActive - 2);

  // Base case: i = 0
  {
    const row0 = 0;
    for (let s0 = start0Min; s0 <= maxStart0; s0++) {
      const endMin = Math.min(T, s0 + minDur);
      const endMax = Math.min(T, s0 + maxDur);
      const onsetBonus = 0.15 * flux[s0];
      for (let t = endMin; t <= endMax; t++) {
        const d = t - s0;
        const segScore = prefixSim[row0 + t] - prefixSim[row0 + s0] - durPenalty[d] + onsetBonus;
        if (segScore > dp[t]) {
          dp[t] = segScore;
          parent[t] = s0;
        }
      }
    }
  }

  // Transitions: i = 1 .. M - 1
  for (let i = 1; i < M; i++) {
    const prevRow = (i - 1) * stride;
    const currRow = i * stride;
    const simRow = i * stride;
    const isSameChord = chordEvents[i].chord === chordEvents[i - 1].chord;
    // Stronger flux bonus when chord actually changes
    const fluxWeight = isSameChord ? 0.08 : 0.28;

    const minEndT = Math.min(T, start0Min + (i + 1) * minDur);
    const maxEndT = Math.min(T, lastActive + Math.round(2 / hopSec));

    for (let t = minEndT; t <= maxEndT; t++) {
      const prevStartMin = Math.max(start0Min + i * minDur, t - maxDur);
      const prevStartMax = t - minDur;
      if (prevStartMin > prevStartMax) continue;

      let bestScore = NEG_INF;
      let bestPrev = -1;
      const simEnd = prefixSim[simRow + t];

      for (let p = prevStartMin; p <= prevStartMax; p++) {
        const prevDp = dp[prevRow + p];
        if (prevDp <= NEG_INF * 0.5) continue;
        const d = t - p;
        const score = prevDp + (simEnd - prefixSim[simRow + p]) - durPenalty[d] + fluxWeight * flux[p];
        if (score > bestScore) {
          bestScore = score;
          bestPrev = p;
        }
      }

      if (bestPrev >= 0) {
        dp[currRow + t] = bestScore;
        parent[currRow + t] = bestPrev;
      }
    }
  }

  // Pick best final end frame near the end of active audio (within last 15% of activeSpan)
  const lastRow = (M - 1) * stride;
  const endSearchMin = Math.max(
    start0Min + M * minDur,
    lastActive - Math.min(Math.round(20 / hopSec), Math.floor(activeSpan * 0.15))
  );
  const endSearchMax = Math.min(T, lastActive + Math.round(2 / hopSec));

  let bestEndT = -1;
  let bestFinalScore = NEG_INF;
  for (let t = endSearchMin; t <= endSearchMax; t++) {
    if (dp[lastRow + t] > bestFinalScore) {
      bestFinalScore = dp[lastRow + t];
      bestEndT = t;
    }
  }

  // Fallback if DP couldn't reach endSearchMin (e.g., extremely dense chords)
  if (bestEndT < 0) {
    for (let t = T; t >= 0; t--) {
      if (dp[lastRow + t] > NEG_INF * 0.5) {
        bestEndT = t;
        bestFinalScore = dp[lastRow + t];
        break;
      }
    }
  }

  if (bestEndT < 0) {
    // Graceful linear fallback across active audio
    const fallbackEvents = chordEvents.map((ev, i) => ({
      ...ev,
      timestampMs: Math.round((firstActive + (i * activeSpan) / M) * hopSec * 1000),
    }));
    const strum = detectStrumPatternFromAlignedBars(strumAttack, hopSec, fallbackEvents, bpm);
    const sectionStrums = detectSectionStrumsFromAudio(
      rms,
      strumAttack,
      hopSec,
      fallbackEvents,
      lines,
      strum.patternId
    );
    return {
      events: fallbackEvents,
      avgMatch: 0.5,
      confidencePct: 50,
      audioDurationMs,
      detectedCapoShift,
      detectedStrumSteps: strum.steps,
      detectedStrumPatternId: strum.patternId,
      detectedSectionStrums: sectionStrums,
    };
  }

  // Backtrack start frames & snap each boundary onto the crisp attack onset (compensating FFT window lag)
  const startFrames = new Int32Array(M);
  let curT = bestEndT;
  let totalSim = 0;
  let totalDur = 0;

  for (let i = M - 1; i >= 0; i--) {
    const p = parent[i * stride + curT];
    const startF = p >= 0 ? p : Math.max(0, curT - minDur);
    startFrames[i] = startF;
    totalSim += prefixSim[i * stride + curT] - prefixSim[i * stride + startF];
    totalDur += Math.max(1, curT - startF);
    curT = startF;
  }

  // Refine each transition frame by snapping to the strongest local onset peak within [-3, +1] frames (~[-140ms, +46ms])
  const refinedFrames = new Int32Array(M);
  for (let i = 0; i < M; i++) {
    const rawF = startFrames[i];
    const minSearch = Math.max(i > 0 ? refinedFrames[i - 1] + 2 : 0, rawF - 3);
    const maxSearch = Math.min(T - 1, rawF + 1);
    let bestF = Math.max(minSearch, rawF - 1); // default -1 frame (~46ms) lead for FFT window center
    let bestOnset = -1;
    for (let f = minSearch; f <= maxSearch; f++) {
      // Slight preference for -1 frame lead when flux is comparable
      const bias = f === rawF - 1 ? 0.06 : 0;
      const score = flux[f] + bias;
      if (score > bestOnset) {
        bestOnset = score;
        bestF = f;
      }
    }
    refinedFrames[i] = bestF;
  }

  const avgMatch = totalDur > 0 ? totalSim / totalDur : 0;
  // Cosine similarity of real pop/rock mixes against ideal triad templates typically sits in 0.45..0.82
  const confidencePct = Math.round(Math.max(15, Math.min(99, ((avgMatch - 0.32) / 0.48) * 100)));

  const alignedEvents: ChordEvent[] = chordEvents.map((ev, i) => ({
    ...ev,
    timestampMs: Math.max(0, Math.round(refinedFrames[i] * hopSec * 1000)),
  }));

  const strum = detectStrumPatternFromAlignedBars(strumAttack, hopSec, alignedEvents, bpm);
  const sectionStrums = detectSectionStrumsFromAudio(
    rms,
    strumAttack,
    hopSec,
    alignedEvents,
    lines,
    strum.patternId
  );

  return {
    events: alignedEvents,
    avgMatch,
    confidencePct,
    audioDurationMs,
    detectedCapoShift,
    detectedStrumSteps: strum.steps,
    detectedStrumPatternId: strum.patternId,
    detectedSectionStrums: sectionStrums,
  };
}

/**
 * Convenience wrapper: decodes an audio Blob and runs Chroma Forced Alignment + Per-Section Strum Detection.
 */
export async function autoAlignChordsFromBlob(
  blob: Blob,
  chordEvents: ChordEvent[],
  bpm = 90,
  lines?: ParsedLine[]
): Promise<AutoSyncResult> {
  const ctx = await unlockAudioContext();
  const arrayBuffer = await blob.arrayBuffer();
  const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
  return alignChordsToAudioBuffer(audioBuffer, chordEvents, bpm, lines);
}

/**
 * 2-Stage Wave ↔ MIDI Onset Cross-Correlation:
 * Aligns MIDI/MusicXML note onsets (Drums + Rhythm Guitar + Bass) against the MP3 audio onset
 * envelope at 20ms resolution across [-5s .. +15s] to find the exact start offset (ms).
 */
export async function estimateMidiOffsetFromAudio(
  blob: Blob,
  midiNotes: Array<{ timeMs: number; durationMs: number; role: string }>
): Promise<{ offsetMs: number; confidencePct: number }> {
  if (!blob || midiNotes.length === 0) {
    return { offsetMs: 0, confidencePct: 0 };
  }

  const ctx = await unlockAudioContext();
  const arrayBuffer = await blob.arrayBuffer();
  const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));

  const sr = audioBuffer.sampleRate;
  const ch0 = audioBuffer.getChannelData(0);
  const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null;

  // Analyze up to the first 90 seconds at 50 Hz (20ms/frame) — plenty of beats & runs in <15ms
  const hopSec = 0.02;
  const hopSamples = Math.max(1, Math.round(sr * hopSec));
  const maxSamples = Math.min(ch0.length, Math.round(sr * 95));
  const numAudioFrames = Math.floor(maxSamples / hopSamples);
  if (numAudioFrames < 100) {
    return { offsetMs: 0, confidencePct: 0 };
  }

  // 1) Compute MP3 onset strength envelope (positive RMS flux)
  const rms = new Float32Array(numAudioFrames);
  for (let f = 0; f < numAudioFrames; f++) {
    const start = f * hopSamples;
    const end = Math.min(maxSamples, start + hopSamples);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
      sumSq += s * s;
    }
    rms[f] = Math.sqrt(sumSq / Math.max(1, end - start));
  }

  const envAudio = new Float32Array(numAudioFrames);
  let audioMean = 0;
  for (let f = 1; f < numAudioFrames; f++) {
    const flux = Math.max(0, rms[f] - rms[f - 1]);
    envAudio[f] = flux;
    audioMean += flux;
  }
  audioMean /= numAudioFrames;
  let audioNormSq = 0;
  for (let f = 0; f < numAudioFrames; f++) {
    envAudio[f] = Math.max(0, envAudio[f] - audioMean * 0.5);
    audioNormSq += envAudio[f] * envAudio[f];
  }
  const audioNorm = Math.sqrt(audioNormSq) || 1;

  // 2) Build MIDI onset impulse train at 20ms/frame over first 80s
  const midiWindowFrames = Math.min(numAudioFrames, Math.round(80 / hopSec));
  const rawMidi = new Float32Array(midiWindowFrames);
  for (let i = 0; i < midiNotes.length; i++) {
    const n = midiNotes[i];
    if (n.role === "vocals" || n.role === "other") continue;
    const f = Math.round(n.timeMs / 1000 / hopSec);
    if (f < 0 || f >= midiWindowFrames) continue;
    const weight =
      n.role === "drums"
        ? 2.2
        : n.role === "rhythm"
        ? 1.6
        : n.role === "bass"
        ? 1.0
        : 0.8;
    rawMidi[f] += weight;
  }

  // Smooth MIDI impulses slightly ([0.45, 1.0, 0.45]) to tolerate ±20ms micro-timing
  const envMidi = new Float32Array(midiWindowFrames);
  let midiNormSq = 0;
  for (let f = 0; f < midiWindowFrames; f++) {
    const val =
      rawMidi[f] +
      (f > 0 ? rawMidi[f - 1] * 0.45 : 0) +
      (f + 1 < midiWindowFrames ? rawMidi[f + 1] * 0.45 : 0);
    envMidi[f] = val;
    midiNormSq += val * val;
  }
  const midiNorm = Math.sqrt(midiNormSq) || 1;

  // 3) Cross-correlate across lag [-5.0s .. +15.0s] (positive lag = MIDI shifted later to match MP3 intro)
  const minLag = -Math.round(5 / hopSec);
  const maxLag = Math.round(15 / hopSec);
  let bestLag = 0;
  let bestScore = -Infinity;
  let secondBestScore = -Infinity;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let dot = 0;
    const fStart = Math.max(0, -lag);
    const fEnd = Math.min(midiWindowFrames, numAudioFrames - lag);
    if (fEnd - fStart < 50) continue;

    for (let f = fStart; f < fEnd; f++) {
      dot += envMidi[f] * envAudio[f + lag];
    }
    const corr = dot / (midiNorm * audioNorm);
    if (corr > bestScore) {
      if (Math.abs(lag - bestLag) > 5) secondBestScore = bestScore;
      bestScore = corr;
      bestLag = lag;
    } else if (corr > secondBestScore && Math.abs(lag - bestLag) > 5) {
      secondBestScore = corr;
    }
  }

  const offsetMs = Math.round(bestLag * hopSec * 1000);
  // Confidence based on peak sharpness over runner-up + absolute correlation
  const peakRatio = secondBestScore > 0 ? bestScore / secondBestScore : 1.5;
  const confidencePct = Math.round(
    Math.max(25, Math.min(99, bestScore * 220 + (peakRatio - 1) * 45))
  );

  return { offsetMs, confidencePct };
}
