import { unlockAudioContext } from "@/lib/audio/strum-synth";

import { withBasePath } from "@/lib/asset-path";

export interface InputMeterState {
  peak: number;
  rms: number;
  gateOpen: boolean;
}

export interface TunerReading {
  frequency: number;
  note: string;
  octave: number;
  cents: number;
}

export interface DualRecordingResult {
  masterMixBlob: Blob;
  dryInputBlob: Blob;
  durationMs: number;
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/**
 * YIN (Cumulative Mean Normalized Difference Function) pitch detector
 * with parabolic interpolation — immune to octave jumping and integer lag jitter.
 * Tuned for electric & acoustic guitar (65Hz .. 1100Hz).
 */
export function detectPitch(
  buf: Float32Array,
  sampleRate: number
): TunerReading | null {
  const n = buf.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += buf[i];
  mean /= n;

  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const v = buf[i] - mean;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / n);
  if (rms < 0.004) return null;

  const half = Math.floor(n / 2);
  const minTau = Math.max(2, Math.floor(sampleRate / 1100));
  const maxTau = Math.min(half - 2, Math.floor(sampleRate / 65));
  if (maxTau <= minTau) return null;

  const diff = new Float32Array(maxTau + 2);
  for (let tau = 1; tau <= maxTau + 1; tau++) {
    let sum = 0;
    for (let i = 0; i < half; i++) {
      const d = buf[i] - buf[i + tau];
      sum += d * d;
    }
    diff[tau] = sum;
  }

  // Cumulative mean normalized difference function (CMNDF)
  const cmndf = new Float32Array(maxTau + 2);
  cmndf[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= maxTau + 1; tau++) {
    runningSum += diff[tau];
    cmndf[tau] = runningSum > 0 ? (diff[tau] * tau) / runningSum : 1;
  }

  // Find first local minimum below YIN threshold (prevents octave/harmonic jumps!)
  const YIN_THRESHOLD = 0.16;
  let bestTau = -1;
  for (let tau = minTau; tau <= maxTau; tau++) {
    if (cmndf[tau] < YIN_THRESHOLD) {
      while (tau + 1 <= maxTau && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
      bestTau = tau;
      break;
    }
  }

  // Fallback to global minimum only if strongly periodic
  if (bestTau === -1) {
    let minVal = 1;
    for (let tau = minTau; tau <= maxTau; tau++) {
      if (cmndf[tau] < minVal) {
        minVal = cmndf[tau];
        bestTau = tau;
      }
    }
    if (minVal > 0.25 || bestTau <= 0) return null;
  }

  // Parabolic interpolation around bestTau for sub-cent precision
  let betterTau = bestTau;
  if (bestTau > 1 && bestTau < maxTau) {
    const s0 = cmndf[bestTau - 1];
    const s1 = cmndf[bestTau];
    const s2 = cmndf[bestTau + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-9) {
      const delta = (s2 - s0) / denom;
      if (Math.abs(delta) < 1) {
        betterTau = bestTau + delta;
      }
    }
  }

  const frequency = sampleRate / betterTau;
  if (!Number.isFinite(frequency) || frequency < 65 || frequency > 1100) return null;

  const midiFloat = 12 * Math.log2(frequency / 440) + 69;
  const midiNearest = Math.round(midiFloat);
  const cents = Math.round((midiFloat - midiNearest) * 100);
  const note = NOTE_NAMES[((midiNearest % 12) + 12) % 12];
  const octave = Math.floor(midiNearest / 12) - 1;

  return { frequency, note, octave, cents };
}

/**
 * Median + EMA frequency stabilizer with 450ms hold so tuner needles glide smoothly
 * and never flicker to "--" between plucked frames.
 */
export class PitchStabilizer {
  private window: number[] = [];
  private smoothedFreq: number | null = null;
  private lastValidAt = 0;

  reset(): void {
    this.window = [];
    this.smoothedFreq = null;
    this.lastValidAt = 0;
  }

  update(raw: TunerReading | null, nowMs = performance.now()): TunerReading | null {
    if (!raw) {
      if (this.smoothedFreq !== null && nowMs - this.lastValidAt < 450) {
        return this.buildReading(this.smoothedFreq);
      }
      this.window = [];
      this.smoothedFreq = null;
      return null;
    }

    // If pitch jumped by more than ~1.5 semitones (user plucked a different string), reset filter
    if (
      this.smoothedFreq !== null &&
      Math.abs(12 * Math.log2(raw.frequency / this.smoothedFreq)) > 1.5
    ) {
      this.window = [raw.frequency];
      this.smoothedFreq = raw.frequency;
      this.lastValidAt = nowMs;
      return this.buildReading(raw.frequency);
    }

    this.window.push(raw.frequency);
    if (this.window.length > 5) this.window.shift();

    const sorted = [...this.window].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    this.smoothedFreq =
      this.smoothedFreq === null ? median : this.smoothedFreq * 0.65 + median * 0.35;
    this.lastValidAt = nowMs;

    return this.buildReading(this.smoothedFreq);
  }

  private buildReading(frequency: number): TunerReading {
    const midiFloat = 12 * Math.log2(frequency / 440) + 69;
    const midiNearest = Math.round(midiFloat);
    const cents = Math.round((midiFloat - midiNearest) * 100);
    const note = NOTE_NAMES[((midiNearest % 12) + 12) % 12];
    const octave = Math.floor(midiNearest / 12) - 1;
    return { frequency, note, octave, cents };
  }
}

function createLightReverbImpulse(ctx: AudioContext, seconds = 1.1): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * seconds);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const decay = Math.pow(1 - i / length, 2.8);
      data[i] = (Math.random() * 2 - 1) * decay;
    }
  }
  return impulse;
}

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return "";
}

/**
 * Manages live Guitar + Mic input (AEC/NS/AGC disabled), AudioWorklet Noise Gate + Gain Meter,
 * Compressor, optional Light Reverb, Chromatic Tuner, and Dual-Track Recording (Master Mix + Dry Input).
 */
export class LiveInputEngine {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private fallbackGainNode: GainNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private dryGainNode: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbWetGain: GainNode | null = null;
  private processedBus: GainNode | null = null;
  private monitorGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private tunerBuffer: Float32Array<ArrayBuffer> | null = null;

  private dryDest: MediaStreamAudioDestinationNode | null = null;
  private masterDest: MediaStreamAudioDestinationNode | null = null;
  private backingTapNode: AudioNode | null = null;
  private dryRecorder: MediaRecorder | null = null;
  private masterRecorder: MediaRecorder | null = null;
  private dryChunks: Blob[] = [];
  private masterChunks: Blob[] = [];
  private recordStartedAt = 0;

  private onMeter?: (meter: InputMeterState) => void;
  private workletLoaded = false;

  public isArmed = false;
  public isRecording = false;

  constructor(onMeter?: (meter: InputMeterState) => void) {
    this.onMeter = onMeter;
  }

  async arm(): Promise<void> {
    if (this.isArmed) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("เบราว์เซอร์นี้ไม่รองรับ getUserMedia (ต้องใช้ HTTPS หรือ localhost)");
    }

    const ctx = await unlockAudioContext();
    this.ctx = ctx;

    // Spec line 105: Disable AEC, NS, AGC for clean instrument + vocal capture
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    this.stream = stream;

    // CRITICAL for iPadOS / iOS Safari: getUserMedia switches audio session to PlayAndRecord
    // and can suspend the existing AudioContext — must resume AFTER getUserMedia!
    if (ctx.state !== "running") {
      await ctx.resume();
    }

    this.sourceNode = ctx.createMediaStreamSource(stream);
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.tunerBuffer = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));

    this.compressorNode = ctx.createDynamicsCompressor();
    this.compressorNode.threshold.value = -18;
    this.compressorNode.knee.value = 12;
    this.compressorNode.ratio.value = 3.5;
    this.compressorNode.attack.value = 0.005;
    this.compressorNode.release.value = 0.12;

    this.dryGainNode = ctx.createGain();
    this.dryGainNode.gain.value = 1;

    this.reverbNode = ctx.createConvolver();
    this.reverbNode.buffer = createLightReverbImpulse(ctx, 1.0);
    this.reverbWetGain = ctx.createGain();
    this.reverbWetGain.gain.value = 0;

    this.processedBus = ctx.createGain();
    this.processedBus.gain.value = 1;

    // Direct monitor is muted by default to avoid speaker feedback unless wired headphones used
    this.monitorGain = ctx.createGain();
    this.monitorGain.gain.value = 0;

    let inputStageOut: AudioNode;
    try {
      if (!this.workletLoaded && ctx.audioWorklet) {
        await ctx.audioWorklet.addModule(withBasePath("/worklets/input-chain-processor.js"));
        this.workletLoaded = true;
      }
      if (this.workletLoaded) {
        this.workletNode = new AudioWorkletNode(ctx, "input-chain-processor", {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        this.workletNode.port.onmessage = (e: MessageEvent<InputMeterState>) => {
          this.onMeter?.(e.data);
        };
        this.sourceNode.connect(this.workletNode);
        inputStageOut = this.workletNode;
      } else {
        this.fallbackGainNode = ctx.createGain();
        this.sourceNode.connect(this.fallbackGainNode);
        inputStageOut = this.fallbackGainNode;
      }
    } catch {
      this.fallbackGainNode = ctx.createGain();
      this.sourceNode.connect(this.fallbackGainNode);
      inputStageOut = this.fallbackGainNode;
    }

    // Tuner reads directly from raw input source so gate doesn't choke quiet notes
    this.sourceNode.connect(this.analyser);
    // Keep a zero-gain connection to destination so WebKit/Safari always pulls mic frames
    const silentPull = ctx.createGain();
    silentPull.gain.value = 0;
    this.analyser.connect(silentPull);
    silentPull.connect(ctx.destination);

    // Input stage -> Compressor -> (Dry + Light Reverb) -> Processed Bus
    inputStageOut.connect(this.compressorNode);
    this.compressorNode.connect(this.dryGainNode);
    this.compressorNode.connect(this.reverbNode);
    this.reverbNode.connect(this.reverbWetGain);
    this.dryGainNode.connect(this.processedBus);
    this.reverbWetGain.connect(this.processedBus);

    // Optional live monitoring
    this.processedBus.connect(this.monitorGain);
    this.monitorGain.connect(ctx.destination);

    // Dual-track destinations
    this.dryDest = ctx.createMediaStreamDestination();
    this.masterDest = ctx.createMediaStreamDestination();
    this.processedBus.connect(this.dryDest);
    this.processedBus.connect(this.masterDest);

    this.isArmed = true;
  }

  setInputGain(gain: number): void {
    const val = Math.max(0, Math.min(4, gain));
    const p = this.workletNode?.parameters.get("inputGain");
    if (p) p.value = val;
    if (this.fallbackGainNode) this.fallbackGainNode.gain.value = val;
  }

  setNoiseGate(enabled: boolean, thresholdDb: number): void {
    const en = this.workletNode?.parameters.get("gateEnabled");
    const th = this.workletNode?.parameters.get("gateThresholdDb");
    if (en) en.value = enabled ? 1 : 0;
    if (th) th.value = Math.max(-80, Math.min(-10, thresholdDb));
  }

  setReverbMix(amount: number): void {
    if (this.reverbWetGain) {
      this.reverbWetGain.gain.value = Math.max(0, Math.min(0.6, amount));
    }
  }

  setMonitorVolume(vol: number): void {
    if (this.monitorGain) {
      this.monitorGain.gain.value = Math.max(0, Math.min(1.5, vol));
    }
  }

  readTuner(): TunerReading | null {
    if (!this.analyser || !this.tunerBuffer || !this.ctx) return null;
    this.analyser.getFloatTimeDomainData(this.tunerBuffer);
    return detectPitch(this.tunerBuffer, this.ctx.sampleRate);
  }

  readAnalyserMeter(): InputMeterState | null {
    if (!this.analyser || !this.tunerBuffer) return null;
    this.analyser.getFloatTimeDomainData(this.tunerBuffer);
    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < this.tunerBuffer.length; i++) {
      const a = Math.abs(this.tunerBuffer[i]);
      if (a > peak) peak = a;
      sumSq += a * a;
    }
    const rms = Math.sqrt(sumSq / this.tunerBuffer.length);
    return { peak, rms, gateOpen: rms > 0.002 };
  }

  getActiveMicLabel(): string {
    return this.stream?.getAudioTracks()[0]?.label || "Default Microphone";
  }

  /**
   * Starts simultaneous recording of:
   * 1) Dry Input (Guitar + Mic only)
   * 2) Master Mix (Backing Track + Guitar + Mic)
   */
  async startDualRecording(backingOutputNode: AudioNode | null): Promise<void> {
    if (!this.isArmed) {
      await this.arm();
    }
    if (!this.dryDest || !this.masterDest) {
      throw new Error("Recorder destinations not initialized");
    }

    // Tap backing track into Master Mix destination (if local audio is active)
    if (this.backingTapNode) {
      try {
        this.backingTapNode.disconnect(this.masterDest);
      } catch {
        // ignore
      }
      this.backingTapNode = null;
    }
    if (backingOutputNode) {
      try {
        backingOutputNode.connect(this.masterDest);
        this.backingTapNode = backingOutputNode;
      } catch {
        // Ignore cross-context connection failure; dry mic still records cleanly
      }
    }

    const mimeType = pickRecorderMimeType();
    const opts = mimeType ? { mimeType } : undefined;

    this.dryChunks = [];
    this.masterChunks = [];
    this.dryRecorder = new MediaRecorder(this.dryDest.stream, opts);
    this.masterRecorder = new MediaRecorder(this.masterDest.stream, opts);

    this.dryRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.dryChunks.push(e.data);
    };
    this.masterRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.masterChunks.push(e.data);
    };

    this.recordStartedAt = performance.now();
    this.dryRecorder.start(250);
    this.masterRecorder.start(250);
    this.isRecording = true;
  }

  async stopDualRecording(): Promise<DualRecordingResult | null> {
    if (!this.isRecording || !this.dryRecorder || !this.masterRecorder) {
      return null;
    }

    const stopOne = (rec: MediaRecorder) =>
      new Promise<void>((resolve) => {
        if (rec.state === "inactive") {
          resolve();
          return;
        }
        rec.addEventListener("stop", () => resolve(), { once: true });
        rec.stop();
      });

    await Promise.all([stopOne(this.dryRecorder), stopOne(this.masterRecorder)]);
    const durationMs = Math.max(0, Math.round(performance.now() - this.recordStartedAt));

    if (this.backingTapNode && this.masterDest) {
      try {
        this.backingTapNode.disconnect(this.masterDest);
      } catch {
        // ignore
      }
      this.backingTapNode = null;
    }

    const mime = this.dryRecorder.mimeType || "audio/webm";
    const dryInputBlob = new Blob(this.dryChunks, { type: mime });
    const masterMixBlob = new Blob(this.masterChunks, { type: mime });

    this.isRecording = false;
    this.dryRecorder = null;
    this.masterRecorder = null;

    return { masterMixBlob, dryInputBlob, durationMs };
  }

  disarm(): void {
    if (this.isRecording) {
      void this.stopDualRecording();
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.sourceNode?.disconnect();
    this.workletNode?.disconnect();
    this.fallbackGainNode?.disconnect();
    this.compressorNode?.disconnect();
    this.processedBus?.disconnect();
    this.monitorGain?.disconnect();
    this.sourceNode = null;
    this.workletNode = null;
    this.isArmed = false;
  }
}
