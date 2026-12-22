import { unlockAudioContext } from "@/lib/audio/strum-synth";
import type { WaveformData } from "@/lib/audio/backing-engine";

export interface TrimAudioResult {
  blob: Blob;
  waveform: WaveformData;
  trimmedStartMs: number;
  trimmedEndMs: number;
  newDurationMs: number;
}

function extractPeaksFromChannels(
  channels: Float32Array[],
  sampleRate: number,
  numBuckets = 800
): WaveformData {
  const ch0 = channels[0];
  const blockSize = Math.max(1, Math.floor(ch0.length / numBuckets));
  const peaks = new Float32Array(numBuckets);

  for (let i = 0; i < numBuckets; i++) {
    const start = i * blockSize;
    const end = Math.min(ch0.length, start + blockSize);
    let max = 0;
    for (let j = start; j < end; j++) {
      const abs = Math.abs(ch0[j]);
      if (abs > max) max = abs;
    }
    peaks[i] = max;
  }

  return {
    peaks,
    durationSec: ch0.length / sampleRate,
    sampleRate,
  };
}

/**
 * Encodes stereo or mono Float32Array channels into a standard 16-bit PCM WAV Blob.
 * Preserves stereo channels so Mid-Side vocal cancellation continues to work.
 */
function encodeChannelsToWavBlob(channels: Float32Array[], sampleRate: number): Blob {
  const numChannels = Math.min(2, channels.length);
  const numFrames = channels[0].length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // 16-bit
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: "audio/wav" });
}

function applyEdgeDeclick(channels: Float32Array[], sampleRate: number): void {
  const fadeSamples = Math.min(
    Math.floor(sampleRate * 0.015), // 15ms micro fade
    Math.floor(channels[0].length / 4)
  );
  for (const ch of channels) {
    for (let i = 0; i < fadeSamples; i++) {
      const g = i / Math.max(1, fadeSamples);
      ch[i] *= g;
      ch[ch.length - 1 - i] *= g;
    }
  }
}

/**
 * Keeps only [startMs .. endMs] of the audio Blob and returns a clean stereo WAV Blob.
 */
export async function trimAudioBlob(
  blob: Blob,
  startMs: number,
  endMs: number
): Promise<TrimAudioResult> {
  const ctx = await unlockAudioContext();
  const ab = await blob.arrayBuffer();
  const decoded = await ctx.decodeAudioData(ab.slice(0));
  const sr = decoded.sampleRate;
  const totalFrames = decoded.length;
  const totalMs = (totalFrames / sr) * 1000;

  const safeStartMs = Math.max(0, Math.min(totalMs - 500, startMs));
  const safeEndMs = Math.max(safeStartMs + 500, Math.min(totalMs, endMs));
  const startSample = Math.floor((safeStartMs / 1000) * sr);
  const endSample = Math.min(totalFrames, Math.ceil((safeEndMs / 1000) * sr));
  const outLen = Math.max(1, endSample - startSample);

  const numCh = Math.min(2, decoded.numberOfChannels);
  const outChannels: Float32Array[] = [];
  for (let c = 0; c < numCh; c++) {
    outChannels.push(decoded.getChannelData(c).slice(startSample, startSample + outLen));
  }
  applyEdgeDeclick(outChannels, sr);

  const wavBlob = encodeChannelsToWavBlob(outChannels, sr);
  const waveform = extractPeaksFromChannels(outChannels, sr);

  return {
    blob: wavBlob,
    waveform,
    trimmedStartMs: Math.round(safeStartMs),
    trimmedEndMs: Math.round(totalMs - safeEndMs),
    newDurationMs: Math.round((outLen / sr) * 1000),
  };
}

/**
 * Automatically trims leading & trailing silence (< 3.5% of peak RMS), keeping 150ms breathing room.
 */
export async function autoTrimSilenceBlob(blob: Blob): Promise<TrimAudioResult> {
  const ctx = await unlockAudioContext();
  const ab = await blob.arrayBuffer();
  const decoded = await ctx.decodeAudioData(ab.slice(0));
  const sr = decoded.sampleRate;
  const ch0 = decoded.getChannelData(0);
  const ch1 = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : null;
  const totalFrames = decoded.length;
  const totalMs = (totalFrames / sr) * 1000;

  const win = Math.max(1, Math.floor(sr * 0.02)); // 20ms windows
  const numWins = Math.floor(totalFrames / win);
  const rms = new Float32Array(numWins);
  let maxRms = 1e-6;

  for (let w = 0; w < numWins; w++) {
    const base = w * win;
    let sq = 0;
    for (let i = 0; i < win; i++) {
      const s = ch1 ? 0.5 * (ch0[base + i] + ch1[base + i]) : ch0[base + i];
      sq += s * s;
    }
    const val = Math.sqrt(sq / win);
    rms[w] = val;
    if (val > maxRms) maxRms = val;
  }

  const thresh = maxRms * 0.035;
  let firstWin = 0;
  while (firstWin < numWins - 1 && rms[firstWin] < thresh) firstWin++;
  let lastWin = numWins - 1;
  while (lastWin > firstWin + 1 && rms[lastWin] < thresh) lastWin--;

  const padMs = 150;
  const startMs = Math.max(0, firstWin * 20 - padMs);
  const endMs = Math.min(totalMs, (lastWin + 1) * 20 + padMs);

  const startSample = Math.floor((startMs / 1000) * sr);
  const endSample = Math.min(totalFrames, Math.ceil((endMs / 1000) * sr));
  const outLen = Math.max(1, endSample - startSample);

  const numCh = Math.min(2, decoded.numberOfChannels);
  const outChannels: Float32Array[] = [];
  for (let c = 0; c < numCh; c++) {
    outChannels.push(decoded.getChannelData(c).slice(startSample, startSample + outLen));
  }
  applyEdgeDeclick(outChannels, sr);

  const wavBlob = encodeChannelsToWavBlob(outChannels, sr);
  const waveform = extractPeaksFromChannels(outChannels, sr);

  return {
    blob: wavBlob,
    waveform,
    trimmedStartMs: Math.round(startMs),
    trimmedEndMs: Math.round(totalMs - endMs),
    newDurationMs: Math.round((outLen / sr) * 1000),
  };
}

/**
 * Cuts out a middle section [cutStartMs .. cutEndMs] and crossfades the splice cleanly (20ms).
 */
export async function cutMiddleAudioBlob(
  blob: Blob,
  cutStartMs: number,
  cutEndMs: number
): Promise<{
  blob: Blob;
  waveform: WaveformData;
  cutStartMs: number;
  cutDurationMs: number;
  newDurationMs: number;
}> {
  const ctx = await unlockAudioContext();
  const ab = await blob.arrayBuffer();
  const decoded = await ctx.decodeAudioData(ab.slice(0));
  const sr = decoded.sampleRate;
  const totalFrames = decoded.length;
  const totalMs = (totalFrames / sr) * 1000;

  const sMs = Math.max(0, Math.min(totalMs - 300, Math.min(cutStartMs, cutEndMs)));
  const eMs = Math.max(sMs + 200, Math.min(totalMs, Math.max(cutStartMs, cutEndMs)));

  const sSample = Math.floor((sMs / 1000) * sr);
  const eSample = Math.min(totalFrames, Math.ceil((eMs / 1000) * sr));
  const tailLen = totalFrames - eSample;
  const outLen = Math.max(1, sSample + tailLen);
  const xfade = Math.min(Math.floor(sr * 0.02), sSample, tailLen);

  const numCh = Math.min(2, decoded.numberOfChannels);
  const outChannels: Float32Array[] = [];

  for (let c = 0; c < numCh; c++) {
    const src = decoded.getChannelData(c);
    const out = new Float32Array(outLen);
    out.set(src.subarray(0, sSample), 0);
    out.set(src.subarray(eSample), sSample);
    // Smooth 20ms crossfade across the splice point
    for (let i = 0; i < xfade; i++) {
      const t = i / Math.max(1, xfade);
      const pos = sSample - xfade + i;
      if (pos >= 0 && pos < outLen) {
        const a = src[pos] * (1 - t);
        const b = src[eSample - xfade + i] * t;
        out[pos] = a + b;
      }
    }
    outChannels.push(out);
  }

  const wavBlob = encodeChannelsToWavBlob(outChannels, sr);
  const waveform = extractPeaksFromChannels(outChannels, sr);

  return {
    blob: wavBlob,
    waveform,
    cutStartMs: Math.round(sMs),
    cutDurationMs: Math.round(eMs - sMs),
    newDurationMs: Math.round((outLen / sr) * 1000),
  };
}
