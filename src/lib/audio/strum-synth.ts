import { CacheStorage, Soundfont } from "smplr";
import type { ChordDefinition } from "@/lib/chord-db";

// Standard tuning open string frequencies (Hz): E2, A2, D3, G3, B3, E4
export const OPEN_STRING_FREQS = [82.41, 110.0, 146.83, 196.0, 246.94, 329.63];
// Standard tuning open string MIDI numbers: E2=40, A2=45, D3=50, G3=55, B3=59, E4=64
export const OPEN_STRING_MIDI = [40, 45, 50, 55, 59, 64];

export type GuitarTone = "acoustic" | "nylon" | "electric";
export type GuitarEffect =
  | "clean"
  | "warm"
  | "overdrive"
  | "chorus"
  | "delay"
  | "echo"
  | "reverb";

export interface GuitarSynthSettings {
  tone: GuitarTone;
  /** Legacy single effect (supported for backwards compatibility) */
  effect?: GuitarEffect;
  /** Stackable pedalboard effects that can be combined freely (e.g. ["overdrive", "delay", "reverb"]) */
  effects?: GuitarEffect[];
  volume: number; // 0..1.5
  /** Optional dynamic accent multiplier (0.4..1.15) for natural MIDI-like groove */
  accent?: number;
  /** Gently choke ringing notes from previous chord/strum */
  chokePrevious?: boolean;
}

const DEFAULT_SETTINGS: Required<Pick<GuitarSynthSettings, "tone" | "volume">> & {
  effects: GuitarEffect[];
} = {
  tone: "electric",
  effects: ["reverb"],
  volume: 0.85,
};

let sharedCtx: AudioContext | null = null;
const curveCache = new Map<number, Float32Array<ArrayBuffer>>();

function getDistortionCurve(drive: number): Float32Array<ArrayBuffer> {
  const cached = curveCache.get(drive);
  if (cached) return cached;
  const samples = 1024;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const deg = Math.PI / 180;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = ((3 + drive) * x * 20 * deg) / (Math.PI + drive * Math.abs(x));
  }
  curveCache.set(drive, curve);
  return curve;
}

/**
 * Single persistent Shared Pedalboard / Amp Bus (ONE instance for all strings -> zero node leaks).
 */
interface SharedAmpBus {
  ctx: AudioContext;
  input: GainNode;
  cleanGain: GainNode;
  odGain: GainNode;
  warmGain: GainNode;
  chorusWet: GainNode;
  delayWet: GainNode;
  echoWet: GainNode;
  reverbWet: GainNode;
  masterOut: GainNode;
}

let sharedAmpBus: SharedAmpBus | null = null;

// Real SoundFont sample instruments cached per instrument name (Electric Clean, Electric Overdrive, Acoustic Steel, Nylon)
type SfInstrumentName =
  | "electric_guitar_clean"
  | "overdriven_guitar"
  | "acoustic_guitar_steel"
  | "acoustic_guitar_nylon";

interface LoadedSampler {
  sf: Soundfont;
  ready: boolean;
}

const samplerCache = new Map<SfInstrumentName, LoadedSampler>();
const activeVoiceStops: Array<() => void> = [];

function registerVoiceStop(fn: () => void): void {
  activeVoiceStops.push(fn);
  if (activeVoiceStops.length > 36) {
    activeVoiceStops.splice(0, activeVoiceStops.length - 36);
  }
}

/**
 * Immediately damps/chokes all ringing guitar notes (used on chord change or palm-mute "× ตบสาย").
 */
export function chokeRingingGuitarStrings(): void {
  while (activeVoiceStops.length > 0) {
    const stopFn = activeVoiceStops.pop();
    try {
      stopFn?.();
    } catch {
      // ignore already-stopped voices
    }
  }
}
let sfStorage: CacheStorage | null = null;

function getSfStorage(): CacheStorage | undefined {
  if (typeof window === "undefined" || typeof caches === "undefined") {
    return undefined;
  }
  if (!sfStorage) {
    sfStorage = CacheStorage("guitar-studio-soundfonts");
  }
  return sfStorage;
}

function getOrLoadSoundfont(
  ctx: AudioContext,
  bus: SharedAmpBus,
  instrument: SfInstrumentName
): LoadedSampler {
  const existing = samplerCache.get(instrument);
  if (existing) return existing;

  const sf = Soundfont(ctx, {
    kit: "FluidR3_GM",
    instrument,
    destination: bus.input,
    storage: getSfStorage(),
    volume: 115,
  });

  const entry: LoadedSampler = { sf, ready: false };
  samplerCache.set(instrument, entry);

  sf.load
    .then(() => {
      entry.ready = true;
    })
    .catch(() => {
      // Keep fallback oscillator if offline / network unavailable
      samplerCache.delete(instrument);
    });

  return entry;
}

/**
 * Preload real Electric & Acoustic SoundFont samples into browser Cache API + AudioBuffers.
 */
export async function preloadGuitarSamples(): Promise<void> {
  if (typeof window === "undefined") return;
  const ctx = getAudioContext();
  const bus = getSharedAmpBus(ctx);
  getOrLoadSoundfont(ctx, bus, "electric_guitar_clean");
  getOrLoadSoundfont(ctx, bus, "overdriven_guitar");
  getOrLoadSoundfont(ctx, bus, "acoustic_guitar_steel");
}

function createReverbBuffer(ctx: AudioContext): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * 1.9);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 2.3);
    }
  }
  return impulse;
}

function getSharedAmpBus(ctx: AudioContext): SharedAmpBus {
  if (sharedAmpBus && sharedAmpBus.ctx === ctx) {
    return sharedAmpBus;
  }

  const input = ctx.createGain();
  input.gain.value = 1;

  // --- Stage 1: Clean / Overdrive / Warm parallel branches ---
  const stage1Bus = ctx.createGain();
  stage1Bus.gain.value = 1;

  // 1a. Clean branch
  const cleanEq = ctx.createBiquadFilter();
  cleanEq.type = "peaking";
  cleanEq.frequency.value = 2400;
  cleanEq.Q.value = 1.0;
  cleanEq.gain.value = 1.8;
  const cleanGain = ctx.createGain();
  cleanGain.gain.value = 1;
  input.connect(cleanEq);
  cleanEq.connect(cleanGain);
  cleanGain.connect(stage1Bus);

  // 1b. Overdrive branch (tube drive + cab EQ)
  const odPre = ctx.createGain();
  odPre.gain.value = 2.8;
  const odShaper = ctx.createWaveShaper();
  odShaper.curve = getDistortionCurve(45);
  odShaper.oversample = "2x";
  const odHp = ctx.createBiquadFilter();
  odHp.type = "highpass";
  odHp.frequency.value = 105;
  const odMid = ctx.createBiquadFilter();
  odMid.type = "peaking";
  odMid.frequency.value = 1100;
  odMid.Q.value = 1.1;
  odMid.gain.value = 4.5;
  const odLp = ctx.createBiquadFilter();
  odLp.type = "lowpass";
  odLp.frequency.value = 3600;
  const odGain = ctx.createGain();
  odGain.gain.value = 0;
  input.connect(odPre);
  odPre.connect(odShaper);
  odShaper.connect(odHp);
  odHp.connect(odMid);
  odMid.connect(odLp);
  odLp.connect(odGain);
  odGain.connect(stage1Bus);

  // 1c. Warm Tube branch
  const warmPre = ctx.createGain();
  warmPre.gain.value = 1.5;
  const warmShaper = ctx.createWaveShaper();
  warmShaper.curve = getDistortionCurve(10);
  warmShaper.oversample = "none";
  const warmMid = ctx.createBiquadFilter();
  warmMid.type = "peaking";
  warmMid.frequency.value = 260;
  warmMid.Q.value = 0.9;
  warmMid.gain.value = 5.0;
  const warmLp = ctx.createBiquadFilter();
  warmLp.type = "lowpass";
  warmLp.frequency.value = 2500;
  const warmGain = ctx.createGain();
  warmGain.gain.value = 0;
  input.connect(warmPre);
  warmPre.connect(warmShaper);
  warmShaper.connect(warmMid);
  warmMid.connect(warmLp);
  warmLp.connect(warmGain);
  warmGain.connect(stage1Bus);

  // --- Stage 2: Shared Chorus ---
  const stage2Bus = ctx.createGain();
  stage2Bus.gain.value = 1;
  stage1Bus.connect(stage2Bus);

  const chorusDelay = ctx.createDelay(0.08);
  chorusDelay.delayTime.value = 0.018;
  const chorusLfo = ctx.createOscillator();
  chorusLfo.type = "sine";
  chorusLfo.frequency.value = 2.6;
  const chorusDepth = ctx.createGain();
  chorusDepth.gain.value = 0.0042;
  chorusLfo.connect(chorusDepth);
  chorusDepth.connect(chorusDelay.delayTime);
  chorusLfo.start();
  const chorusWet = ctx.createGain();
  chorusWet.gain.value = 0;
  stage1Bus.connect(chorusDelay);
  chorusDelay.connect(chorusWet);
  chorusWet.connect(stage2Bus);

  // --- Stage 3: Shared Delay, Echo, Reverb ---
  const masterOut = ctx.createGain();
  masterOut.gain.value = 0.95;
  stage2Bus.connect(masterOut);

  // 3a. Digital Delay (260ms)
  const delayNode = ctx.createDelay(1.0);
  delayNode.delayTime.value = 0.26;
  const delayFb = ctx.createGain();
  delayFb.gain.value = 0.34;
  const delayWet = ctx.createGain();
  delayWet.gain.value = 0;
  stage2Bus.connect(delayNode);
  delayNode.connect(delayFb);
  delayFb.connect(delayNode);
  delayNode.connect(delayWet);
  delayWet.connect(masterOut);

  // 3b. Analog Tape Echo (460ms + lowpass)
  const echoNode = ctx.createDelay(1.5);
  echoNode.delayTime.value = 0.46;
  const echoLp = ctx.createBiquadFilter();
  echoLp.type = "lowpass";
  echoLp.frequency.value = 1800;
  const echoFb = ctx.createGain();
  echoFb.gain.value = 0.5;
  const echoWet = ctx.createGain();
  echoWet.gain.value = 0;
  stage2Bus.connect(echoNode);
  echoNode.connect(echoLp);
  echoLp.connect(echoFb);
  echoFb.connect(echoNode);
  echoLp.connect(echoWet);
  echoWet.connect(masterOut);

  // 3c. Hall Reverb
  const reverbConv = ctx.createConvolver();
  reverbConv.buffer = createReverbBuffer(ctx);
  const reverbWet = ctx.createGain();
  reverbWet.gain.value = 0;
  stage2Bus.connect(reverbConv);
  reverbConv.connect(reverbWet);
  reverbWet.connect(masterOut);

  // Soft limiter at masterOut so stacked pedals + 6 strings never clip
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -5;
  limiter.knee.value = 12;
  limiter.ratio.value = 6;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.12;
  masterOut.connect(limiter);
  limiter.connect(ctx.destination);

  sharedAmpBus = {
    ctx,
    input,
    cleanGain,
    odGain,
    warmGain,
    chorusWet,
    delayWet,
    echoWet,
    reverbWet,
    masterOut,
  };
  return sharedAmpBus;
}

function applyAmpEffects(
  bus: SharedAmpBus,
  fx: Set<GuitarEffect>,
  volume: number,
  now: number
) {
  const hasOd = fx.has("overdrive");
  const hasWarm = fx.has("warm");
  const hasClean = !hasOd && !hasWarm;

  bus.cleanGain.gain.setTargetAtTime(hasClean ? 1 : 0, now, 0.015);
  bus.odGain.gain.setTargetAtTime(hasOd ? 0.52 : 0, now, 0.015);
  bus.warmGain.gain.setTargetAtTime(hasWarm ? (hasOd ? 0.45 : 0.85) : 0, now, 0.015);
  bus.chorusWet.gain.setTargetAtTime(fx.has("chorus") ? 0.58 : 0, now, 0.015);
  bus.delayWet.gain.setTargetAtTime(fx.has("delay") ? 0.4 : 0, now, 0.015);
  bus.echoWet.gain.setTargetAtTime(fx.has("echo") ? 0.48 : 0, now, 0.015);
  bus.reverbWet.gain.setTargetAtTime(fx.has("reverb") ? 0.52 : 0, now, 0.015);
  bus.masterOut.gain.setTargetAtTime(Math.max(0, Math.min(1.5, volume)), now, 0.015);
}

export function getAudioContext(): AudioContext {
  if (typeof window === "undefined") {
    throw new Error("AudioContext is only available in the browser");
  }
  if (!sharedCtx) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    sharedCtx = new AudioCtx({ latencyHint: "playback" });
  }
  return sharedCtx;
}

/**
 * Required for iOS Safari / mobile browsers: call inside a direct user tap/click handler.
 */
export async function unlockAudioContext(): Promise<AudioContext> {
  const ctx = getAudioContext();
  if (ctx.state === "suspended") {
    await ctx.resume();
  }
  return ctx;
}

function resolveEffects(settings: Partial<GuitarSynthSettings>): Set<GuitarEffect> {
  if (settings.effects) {
    return new Set(settings.effects.filter((e) => e !== "clean"));
  }
  if (settings.effect) {
    return settings.effect === "clean" ? new Set() : new Set([settings.effect]);
  }
  return new Set(DEFAULT_SETTINGS.effects);
}

function pickSoundfontInstrument(
  tone: GuitarTone,
  fx: Set<GuitarEffect>
): SfInstrumentName {
  if (tone === "acoustic") return "acoustic_guitar_steel";
  if (tone === "nylon") return "acoustic_guitar_nylon";
  return fx.has("overdrive") ? "overdriven_guitar" : "electric_guitar_clean";
}

function playFallbackOscillator(
  ctx: AudioContext,
  bus: SharedAmpBus,
  stringIndex: number,
  fret: number,
  now: number,
  velocity: number,
  tone: GuitarTone,
  fx: Set<GuitarEffect>
) {
  const freq = OPEN_STRING_FREQS[stringIndex] * Math.pow(2, fret / 12);
  const oscMain = ctx.createOscillator();
  const oscHarm = ctx.createOscillator();

  if (tone === "nylon") {
    oscMain.type = "sine";
    oscHarm.type = "triangle";
    oscMain.frequency.setValueAtTime(freq, now);
    oscHarm.frequency.setValueAtTime(freq * 2, now);
  } else if (tone === "electric") {
    oscMain.type = "sawtooth";
    oscHarm.type = "square";
    oscMain.frequency.setValueAtTime(freq, now);
    oscHarm.frequency.setValueAtTime(freq * 1.002, now);
  } else {
    oscMain.type = "triangle";
    oscHarm.type = "sawtooth";
    oscMain.frequency.setValueAtTime(freq, now);
    oscHarm.frequency.setValueAtTime(freq * 2, now);
  }

  const harmGain = ctx.createGain();
  harmGain.gain.setValueAtTime(
    tone === "nylon" ? 0.16 : tone === "electric" ? 0.3 : 0.22,
    now
  );

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.Q.setValueAtTime(tone === "electric" ? 2.0 : 1.4, now);
  filter.frequency.setValueAtTime(Math.min(4800, freq * 8.5), now);
  filter.frequency.exponentialRampToValueAtTime(Math.max(300, freq * 2.2), now + 1.25);

  const envGain = ctx.createGain();
  const peak = 0.2 * velocity;
  const decaySec = fx.has("overdrive") ? 2.0 : 1.7;

  envGain.gain.setValueAtTime(0.0001, now);
  envGain.gain.linearRampToValueAtTime(peak, now + 0.005);
  envGain.gain.exponentialRampToValueAtTime(peak * 0.45, now + 0.22);
  envGain.gain.exponentialRampToValueAtTime(0.0001, now + decaySec);

  oscMain.connect(filter);
  oscHarm.connect(harmGain);
  harmGain.connect(filter);
  filter.connect(envGain);
  envGain.connect(bus.input);

  oscMain.onended = () => {
    try {
      oscMain.disconnect();
      oscHarm.disconnect();
      harmGain.disconnect();
      filter.disconnect();
      envGain.disconnect();
    } catch {
      // ignore
    }
  };

  oscMain.start(now);
  oscHarm.start(now);
  oscMain.stop(now + decaySec + 0.04);
  oscHarm.stop(now + decaySec + 0.04);
}

/**
 * Plays a guitar string using real SoundFont samples (Electric Clean / Overdrive / Acoustic Steel)
 * routed through the SharedAmpBus (falls back to oscillator only while SoundFont is still downloading).
 */
export async function playGuitarString(
  stringIndex: number,
  fret: number,
  startTimeOffset = 0,
  velocity = 0.72,
  settings: Partial<GuitarSynthSettings> = {}
): Promise<void> {
  if (fret < 0 || stringIndex < 0 || stringIndex > 5) return;
  const tone = settings.tone ?? DEFAULT_SETTINGS.tone;
  const volume = settings.volume ?? DEFAULT_SETTINGS.volume;
  if (volume <= 0.001) return;

  const ctx = await unlockAudioContext();
  const now = ctx.currentTime + startTimeOffset;
  const fx = resolveEffects(settings);
  const bus = getSharedAmpBus(ctx);
  applyAmpEffects(bus, fx, volume, ctx.currentTime);

  const sfName = pickSoundfontInstrument(tone, fx);
  const loaded = getOrLoadSoundfont(ctx, bus, sfName);

  if (loaded.ready) {
    const midi = OPEN_STRING_MIDI[stringIndex] + fret;
    const accent = settings.accent ?? 1;
    const vel127 = Math.max(20, Math.min(127, Math.round(velocity * accent * 127)));
    const stopHandle = loaded.sf.start({
      note: midi,
      time: now,
      velocity: vel127,
      duration: fx.has("overdrive") ? 2.1 : 1.7,
    });
    if (typeof stopHandle === "function") {
      registerVoiceStop(() => {
        try {
          stopHandle(ctx.currentTime + 0.015);
        } catch {
          // ignore
        }
      });
    }
    return;
  }

  // Seamless fallback while SoundFont downloads on first load
  playFallbackOscillator(ctx, bus, stringIndex, fret, now, velocity * (settings.accent ?? 1), tone, fx);
}

/**
 * Strums a chord realistically:
 * - Downstroke ("down"): sweeps full 5-6 unmuted strings (bass -> treble) with natural rake + micro-humanize.
 * - Upstroke ("up"): brushes only the top 3-4 treble strings (e, B, G, D) briskly and lightly.
 * - Chokes previous chord's ringing strings when `settings.chokePrevious` is true.
 */
export async function strumChord(
  chord: ChordDefinition,
  direction: "down" | "up" = "down",
  onStringPluck?: (stringIndex: number) => void,
  settings: Partial<GuitarSynthSettings> = {}
): Promise<void> {
  await unlockAudioContext();
  if (settings.chokePrevious) {
    chokeRingingGuitarStrings();
  }

  // Real upstrokes brush only the highest 3-4 playable strings (e, B, G, D)
  let order: number[];
  if (direction === "down") {
    order = [0, 1, 2, 3, 4, 5].filter((s) => chord.frets[s] >= 0);
  } else {
    const playableHighToLow = [5, 4, 3, 2, 1, 0].filter((s) => chord.frets[s] >= 0);
    order = playableHighToLow.slice(0, Math.min(4, Math.max(3, playableHighToLow.length)));
  }

  let delaySec = 0;
  const baseStepSec = direction === "down" ? 0.019 : 0.012;

  for (let i = 0; i < order.length; i++) {
    const s = order[i];
    const fret = chord.frets[s];
    const humanJitter = (Math.random() - 0.5) * 0.004; // ±2ms natural pick variance
    const velocity =
      direction === "down"
        ? Math.max(0.55, 0.82 - i * 0.035)
        : Math.max(0.42, 0.58 - i * 0.045);
    void playGuitarString(s, fret, Math.max(0, delaySec + humanJitter), velocity, settings);
    if (onStringPluck) {
      const capturedDelay = delaySec * 1000;
      setTimeout(() => onStringPluck(s), capturedDelay);
    }
    delaySec += baseStepSec;
  }
}

/**
 * Plays a realistic percussive guitar chuck / palm-mute string slap ("ตบสายหยุดเสียง")
 * AND immediately chokes/damps any ringing chord strings so the silence feels crisp & real.
 */
export async function playChuckMute(
  settings: Partial<GuitarSynthSettings> = {}
): Promise<void> {
  // Immediately choke ringing strings like a real palm slap!
  chokeRingingGuitarStrings();

  const volume = settings.volume ?? DEFAULT_SETTINGS.volume;
  if (volume <= 0.001) return;

  const ctx = await unlockAudioContext();
  const now = ctx.currentTime;
  const fx = resolveEffects(settings);
  const bus = getSharedAmpBus(ctx);
  applyAmpEffects(bus, fx, volume, now);

  // 1. Crisp muted string scratch (55ms filtered noise)
  const dur = 0.055;
  const bufLen = Math.floor(ctx.sampleRate * dur);
  const noiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
  const data = noiseBuf.getChannelData(0);
  for (let i = 0; i < bufLen; i++) {
    data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / bufLen, 2.2);
  }

  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuf;
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.setValueAtTime(1650, now);
  bp.Q.setValueAtTime(1.4, now);

  const noiseGain = ctx.createGain();
  noiseGain.gain.setValueAtTime(0.42 * volume, now);
  noiseGain.gain.exponentialRampToValueAtTime(0.001, now + dur);

  noise.connect(bp);
  bp.connect(noiseGain);
  noiseGain.connect(bus.input);
  noise.start(now);
  noise.stop(now + dur);

  // 2. Subtle muted body thump (110Hz -> 65Hz)
  const osc = ctx.createOscillator();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(115, now);
  osc.frequency.exponentialRampToValueAtTime(60, now + 0.045);

  const thumpGain = ctx.createGain();
  thumpGain.gain.setValueAtTime(0.28 * volume, now);
  thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);

  osc.connect(thumpGain);
  thumpGain.connect(bus.input);
  osc.start(now);
  osc.stop(now + 0.055);
}

/**
 * Plucks a single fingerpicking step on the given chord:
 * - "B": lowest unmuted bass string of the chord (6th E, 5th A, or 4th D)
 * - "3" | "2" | "1": treble strings G(3), B(4), e(5)
 * - "P": pinch bass + high treble strings simultaneously
 * Returns the primary plucked stringIndex (0..5) for visual highlight.
 */
export async function pluckFingerpickStep(
  chord: ChordDefinition,
  step: "B" | "3" | "2" | "1" | "P" | "-",
  settings: Partial<GuitarSynthSettings> = {}
): Promise<number | null> {
  if (step === "-") return null;
  await unlockAudioContext();

  // Find bass string (lowest unmuted string: 0=6E, 1=5A, 2=4D)
  const bassIdx = chord.frets.findIndex((f) => f >= 0);
  const safeBass = bassIdx >= 0 ? bassIdx : 0;

  if (step === "B") {
    void playGuitarString(safeBass, Math.max(0, chord.frets[safeBass]), 0, 0.82, settings);
    return safeBass;
  }

  if (step === "P") {
    void playGuitarString(safeBass, Math.max(0, chord.frets[safeBass]), 0, 0.8, settings);
    if (chord.frets[4] >= 0) void playGuitarString(4, chord.frets[4], 0.004, 0.65, settings);
    if (chord.frets[5] >= 0) void playGuitarString(5, chord.frets[5], 0.008, 0.68, settings);
    return 5;
  }

  // "3" -> stringIndex 3 (G), "2" -> 4 (B), "1" -> 5 (high e)
  const targetIdx = step === "3" ? 3 : step === "2" ? 4 : 5;
  const fret = chord.frets[targetIdx];
  if (fret >= 0) {
    void playGuitarString(targetIdx, fret, 0, 0.68, settings);
    return targetIdx;
  }
  return null;
}

/**
 * Crisp woodblock-style metronome click (high pitch on beat 1, warm click on beats 2-4).
 */
export async function playMetronomeClick(accent = false, volume = 0.65): Promise<void> {
  if (volume <= 0.001) return;
  const ctx = await unlockAudioContext();
  const now = ctx.currentTime;

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(accent ? 1320 : 880, now);
  osc.frequency.exponentialRampToValueAtTime(accent ? 660 : 440, now + 0.035);

  gain.gain.setValueAtTime(Math.min(1, volume) * (accent ? 0.45 : 0.3), now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.05);
}
