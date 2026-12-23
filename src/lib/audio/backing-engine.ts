import { unlockAudioContext } from "@/lib/audio/strum-synth";

import { withBasePath } from "@/lib/asset-path";

export interface WaveformData {
  peaks: Float32Array;
  durationSec: number;
  sampleRate: number;
}

/**
 * Decodes an audio/video Blob via AudioContext.decodeAudioData and computes normalized min/max peaks
 * for fast <canvas> waveform rendering.
 */
export async function extractWaveformPeaks(
  blob: Blob,
  numBuckets = 800
): Promise<WaveformData> {
  const ctx = await unlockAudioContext();
  const arrayBuffer = await blob.arrayBuffer();
  const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
  const channel = audioBuffer.getChannelData(0);
  const blockSize = Math.max(1, Math.floor(channel.length / numBuckets));
  const peaks = new Float32Array(numBuckets);

  for (let i = 0; i < numBuckets; i++) {
    const start = i * blockSize;
    const end = Math.min(channel.length, start + blockSize);
    let max = 0;
    for (let j = start; j < end; j++) {
      const abs = Math.abs(channel[j]);
      if (abs > max) max = abs;
    }
    peaks[i] = max;
  }

  return {
    peaks,
    durationSec: audioBuffer.duration,
    sampleRate: audioBuffer.sampleRate,
  };
}

export interface BackingEngineOptions {
  onTimeUpdate?: (currentMs: number) => void;
  onEnded?: () => void;
}

/**
 * Manages backing track + optional vocal stem playback with pitch-preserved speed control (0.5x-1.0x),
 * real-time AudioWorklet Mid-Side vocal phase cancellation, and clean Web Audio routing for dual-track recording.
 */
export class BackingAudioEngine {
  private audioEl: HTMLAudioElement | null = null;
  private vocalEl: HTMLAudioElement | null = null;
  private backingUrl: string | null = null;
  private vocalUrl: string | null = null;

  private ctx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private vocalSourceNode: MediaElementAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private backingGain: GainNode | null = null;
  private vocalGain: GainNode | null = null;
  private masterBus: GainNode | null = null;
  private workletLoaded = false;

  private pendingBackingVolume = 0.9;
  private pendingVocalStemVolume = 0;
  private pendingVocalCut = { amount: 0, lowCutHz: 280, highCutHz: 4500 };

  private rafId: number | null = null;
  private options: BackingEngineOptions;

  public loopStartMs: number | null = null;
  public loopEndMs: number | null = null;

  constructor(options: BackingEngineOptions = {}) {
    this.options = options;
  }

  async loadBackingBlob(blob: Blob): Promise<number> {
    this.cleanupAudioElement();
    this.backingUrl = URL.createObjectURL(blob);
    const audio = new Audio(this.backingUrl);
    audio.crossOrigin = "anonymous";
    audio.preload = "auto";
    // Preserve pitch when changing playbackRate (0.5x - 1.0x)
    (audio as HTMLAudioElement & { preservesPitch?: boolean; webkitPreservesPitch?: boolean }).preservesPitch = true;
    (audio as HTMLAudioElement & { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;

    audio.addEventListener("ended", () => {
      this.stopTicker();
      this.options.onEnded?.();
    });

    this.audioEl = audio;

    const durationSec = await new Promise<number>((resolve) => {
      if (audio.readyState >= 1 && Number.isFinite(audio.duration)) {
        resolve(audio.duration);
        return;
      }
      audio.addEventListener("loadedmetadata", () => resolve(audio.duration || 0), { once: true });
      audio.addEventListener("error", () => resolve(0), { once: true });
    });

    return durationSec * 1000;
  }

  async loadVocalStemBlob(blob: Blob | null): Promise<void> {
    if (this.vocalEl) {
      this.vocalEl.pause();
      this.vocalEl.src = "";
      this.vocalEl = null;
    }
    if (this.vocalUrl) {
      URL.revokeObjectURL(this.vocalUrl);
      this.vocalUrl = null;
    }
    if (this.vocalSourceNode) {
      try {
        this.vocalSourceNode.disconnect();
      } catch {
        // ignore
      }
      this.vocalSourceNode = null;
    }

    if (!blob) return;
    this.vocalUrl = URL.createObjectURL(blob);
    const vocal = new Audio(this.vocalUrl);
    vocal.crossOrigin = "anonymous";
    vocal.preload = "auto";
    (vocal as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
    this.vocalEl = vocal;

    if (this.ctx && this.masterBus) {
      this.vocalSourceNode = this.ctx.createMediaElementSource(vocal);
      if (!this.vocalGain) {
        this.vocalGain = this.ctx.createGain();
        this.vocalGain.gain.value = 0; // Muted by default until A/B compare toggled
      }
      this.vocalSourceNode.connect(this.vocalGain);
      this.vocalGain.connect(this.masterBus);
    }
  }

  private async ensureGraph(): Promise<GainNode | null> {
    const audioEl = this.audioEl;
    if (!audioEl) return null;
    const ctx = await unlockAudioContext();
    // Bail if disposed or replaced while awaiting unlockAudioContext
    if (this.audioEl !== audioEl) return null;
    this.ctx = ctx;

    if (!this.masterBus) {
      this.masterBus = ctx.createGain();
      this.masterBus.gain.value = 1;
      this.masterBus.connect(ctx.destination);
    }

    if (!this.sourceNode) {
      // Load AudioWorklet module BEFORE creating/connecting nodes so async yield cannot race with dispose/load
      if (!this.workletLoaded && ctx.audioWorklet) {
        try {
          await ctx.audioWorklet.addModule(withBasePath("/worklets/vocal-remover-processor.js"));
          this.workletLoaded = true;
        } catch {
          // Fallback to direct connection without vocal remover worklet
        }
      }
      if (this.audioEl !== audioEl || !this.masterBus) return null;
      if (!this.sourceNode) {
        const source = ctx.createMediaElementSource(audioEl);
        const backingGain = ctx.createGain();
        backingGain.gain.value = this.pendingBackingVolume;
        this.sourceNode = source;
        this.backingGain = backingGain;

        try {
          if (this.workletLoaded) {
            const worklet = new AudioWorkletNode(ctx, "vocal-remover-processor", {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              outputChannelCount: [2],
            });
            this.workletNode = worklet;
            this.setVocalRemoval(
              this.pendingVocalCut.amount,
              this.pendingVocalCut.lowCutHz,
              this.pendingVocalCut.highCutHz
            );
            source.connect(worklet);
            worklet.connect(backingGain);
          } else {
            source.connect(backingGain);
          }
        } catch {
          source.connect(backingGain);
        }

        backingGain.connect(this.masterBus);
      }
    }

    if (this.vocalEl && !this.vocalSourceNode && this.masterBus) {
      const vocalSource = ctx.createMediaElementSource(this.vocalEl);
      const vocalGain = ctx.createGain();
      vocalGain.gain.value = this.pendingVocalStemVolume;
      this.vocalSourceNode = vocalSource;
      this.vocalGain = vocalGain;
      vocalSource.connect(vocalGain);
      vocalGain.connect(this.masterBus);
    }

    return this.masterBus;
  }

  /**
   * Returns the master backing GainNode so the Dual-Track Recorder can tap it into MediaStreamAudioDestinationNode.
   */
  async getOutputNode(): Promise<GainNode | null> {
    return this.ensureGraph();
  }

  async play(): Promise<void> {
    if (!this.audioEl) return;
    await this.ensureGraph();
    await this.audioEl.play();
    if (this.vocalEl) {
      this.vocalEl.currentTime = this.audioEl.currentTime;
      this.vocalEl.playbackRate = this.audioEl.playbackRate;
      void this.vocalEl.play().catch(() => {});
    }
    this.startTicker();
  }

  pause(): void {
    this.audioEl?.pause();
    this.vocalEl?.pause();
    this.stopTicker();
  }

  seekMs(ms: number): void {
    if (!this.audioEl) return;
    const sec = Math.max(0, ms / 1000);
    this.audioEl.currentTime = sec;
    if (this.vocalEl) {
      this.vocalEl.currentTime = sec;
    }
    this.options.onTimeUpdate?.(sec * 1000);
  }

  getCurrentTimeMs(): number {
    return (this.audioEl?.currentTime ?? 0) * 1000;
  }

  getDurationMs(): number {
    const d = this.audioEl?.duration ?? 0;
    return Number.isFinite(d) ? d * 1000 : 0;
  }

  setPlaybackRate(rate: number): void {
    const clamped = Math.max(0.5, Math.min(1.25, rate));
    if (this.audioEl) this.audioEl.playbackRate = clamped;
    if (this.vocalEl) this.vocalEl.playbackRate = clamped;
  }

  setBackingVolume(vol: number): void {
    const clamped = Math.max(0, Math.min(1.5, vol));
    this.pendingBackingVolume = clamped;
    if (this.backingGain) {
      this.backingGain.gain.value = clamped;
    }
  }

  setVocalStemVolume(vol: number): void {
    const clamped = Math.max(0, Math.min(1.5, vol));
    this.pendingVocalStemVolume = clamped;
    if (this.vocalGain) {
      this.vocalGain.gain.value = clamped;
    }
  }

  setVocalRemoval(amount: number, lowCutHz = 280, highCutHz = 4500): void {
    const clamped = Math.max(0, Math.min(1, amount));
    this.pendingVocalCut = { amount: clamped, lowCutHz, highCutHz };
    if (!this.workletNode) return;
    const amountParam = this.workletNode.parameters.get("amount");
    const lowParam = this.workletNode.parameters.get("lowCutHz");
    const highParam = this.workletNode.parameters.get("highCutHz");
    if (amountParam) amountParam.value = clamped;
    if (lowParam) lowParam.value = lowCutHz;
    if (highParam) highParam.value = highCutHz;
  }

  private startTicker(): void {
    this.stopTicker();
    const tick = () => {
      if (!this.audioEl || this.audioEl.paused) return;
      const ms = this.audioEl.currentTime * 1000;
      if (
        this.loopStartMs !== null &&
        this.loopEndMs !== null &&
        this.loopEndMs > this.loopStartMs + 200 &&
        ms >= this.loopEndMs
      ) {
        this.seekMs(this.loopStartMs);
      } else {
        this.options.onTimeUpdate?.(ms);
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopTicker(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private cleanupAudioElement(): void {
    this.stopTicker();
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.src = "";
      this.audioEl = null;
    }
    if (this.backingUrl) {
      URL.revokeObjectURL(this.backingUrl);
      this.backingUrl = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }
  }

  dispose(): void {
    this.cleanupAudioElement();
    if (this.vocalEl) {
      this.vocalEl.pause();
      this.vocalEl.src = "";
      this.vocalEl = null;
    }
    if (this.vocalUrl) {
      URL.revokeObjectURL(this.vocalUrl);
      this.vocalUrl = null;
    }
  }
}
