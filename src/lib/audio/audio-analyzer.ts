import type { WaveformData } from "@/lib/audio/backing-engine";

export interface AnalyzedAudioResult {
  title: string;
  artist: string;
  bpm: number;
  durationSec: number;
  waveform: WaveformData | null;
}

export function parseTrackMetadataFromFilename(fileName: string): {
  title: string;
  artist: string;
} {
  const withoutExt = fileName.replace(/\.[^/.]+$/, "").trim();
  const cleaned = withoutExt
    .replace(
      /\s*[\[(](?:official\s*(?:mv|music\s*video|audio|lyric(?:s)?\s*video|video)|lyrics?|hd|hq|4k|audio|remaster(?:ed)?|320\s*kbps|mp3)[\])]\s*/gi,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();

  const sepMatch = cleaned.split(/\s+[-–—|]\s+/);
  if (sepMatch.length >= 2) {
    return {
      title: sepMatch[0].trim() || cleaned || "Untitled Song",
      artist: sepMatch.slice(1).join(" - ").trim(),
    };
  }

  return {
    title: cleaned || "Untitled Song",
    artist: "",
  };
}

/**
 * Estimates song BPM using energy-flux onset envelope + autocorrelation (60-180 BPM).
 * Runs fully client-side with zero external dependencies.
 */
export function estimateBpmFromAudioBuffer(buffer: AudioBuffer): number {
  const sampleRate = buffer.sampleRate;
  const totalSamples = buffer.length;
  if (totalSamples < sampleRate * 4) return 90;

  // Analyze up to 60 seconds starting after any short intro (at ~15% or 10s in)
  const analyzeDurationSec = Math.min(60, buffer.duration);
  const maxStart = Math.max(0, buffer.duration - analyzeDurationSec);
  const startSec = Math.min(maxStart, Math.min(10, buffer.duration * 0.15));
  const startSample = Math.floor(startSec * sampleRate);
  const lengthSamples = Math.min(
    totalSamples - startSample,
    Math.floor(analyzeDurationSec * sampleRate)
  );

  // Downmix selected slice to mono
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;

  // Compute short-time RMS energy envelope at ~100 Hz (10ms frames)
  const hopSize = Math.max(128, Math.floor(sampleRate / 100));
  const frameRate = sampleRate / hopSize;
  const numFrames = Math.floor(lengthSamples / hopSize);
  if (numFrames < 200) return 90;

  const energy = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    const offset = startSample + f * hopSize;
    let sumSq = 0;
    for (let i = 0; i < hopSize; i++) {
      const idx = offset + i;
      const sample = ch1 ? 0.5 * (ch0[idx] + ch1[idx]) : ch0[idx];
      sumSq += sample * sample;
    }
    energy[f] = Math.sqrt(sumSq / hopSize);
  }

  // Half-wave rectified energy flux (onset strength)
  const flux = new Float32Array(numFrames);
  let meanFlux = 0;
  for (let f = 1; f < numFrames; f++) {
    const diff = energy[f] - energy[f - 1];
    flux[f] = diff > 0 ? diff : 0;
    meanFlux += flux[f];
  }
  meanFlux /= numFrames;

  if (meanFlux <= 1e-6) return 90;

  // Subtract local mean to emphasize rhythmic peaks
  for (let f = 0; f < numFrames; f++) {
    flux[f] = Math.max(0, flux[f] - meanFlux * 0.8);
  }

  // Autocorrelation across lags corresponding to 60..180 BPM
  const minBpm = 60;
  const maxBpm = 180;
  const minLag = Math.max(1, Math.floor((60 * frameRate) / maxBpm));
  const maxLag = Math.min(numFrames - 1, Math.ceil((60 * frameRate) / minBpm));

  let bestBpm = 90;
  let bestScore = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    const limit = numFrames - lag;
    for (let i = 0; i < limit; i++) {
      corr += flux[i] * flux[i + lag];
    }
    corr /= limit;

    const bpm = (60 * frameRate) / lag;
    // Mild Gaussian prior centered around 105 BPM to avoid half/double-time errors
    const prior = Math.exp(-0.5 * Math.pow((bpm - 105) / 42, 2));
    const score = corr * (0.75 + 0.25 * prior);

    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
    }
  }

  const rounded = Math.round(bestBpm);
  return Math.max(40, Math.min(220, rounded));
}

function buildWaveformFromBuffer(buffer: AudioBuffer, bars = 700): WaveformData {
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const blockSize = Math.max(1, Math.floor(ch0.length / bars));
  const peaks = new Float32Array(bars);

  let maxPeak = 0.001;
  for (let i = 0; i < bars; i++) {
    const start = i * blockSize;
    const end = Math.min(ch0.length, start + blockSize);
    let peak = 0;
    const step = Math.max(1, Math.floor((end - start) / 64));
    for (let j = start; j < end; j += step) {
      const val = ch1
        ? 0.5 * (Math.abs(ch0[j]) + Math.abs(ch1[j]))
        : Math.abs(ch0[j]);
      if (val > peak) peak = val;
    }
    peaks[i] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  for (let i = 0; i < bars; i++) {
    peaks[i] = Number((peaks[i] / maxPeak).toFixed(3));
  }

  return {
    peaks,
    durationSec: buffer.duration,
    sampleRate: buffer.sampleRate,
  };
}

export async function analyzeAudioFile(file: File): Promise<AnalyzedAudioResult> {
  const { title, artist } = parseTrackMetadataFromFilename(file.name);

  try {
    const arrayBuffer = await file.arrayBuffer();
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    const ctx = new AudioCtx();
    try {
      const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
      const bpm = estimateBpmFromAudioBuffer(decoded);
      const waveform = buildWaveformFromBuffer(decoded, 700);
      return {
        title,
        artist,
        bpm,
        durationSec: decoded.duration,
        waveform,
      };
    } finally {
      await ctx.close().catch(() => {});
    }
  } catch {
    return {
      title,
      artist,
      bpm: 90,
      durationSec: 0,
      waveform: null,
    };
  }
}
