"use client";

import { DrumMachine, Soundfont } from "smplr";
import { Sequencer, WorkletSynthesizer } from "spessasynth_lib";
import type { BandScoreNote } from "@/lib/musicxml-parser";
import { unlockAudioContext } from "@/lib/audio/strum-synth";
import { withBasePath } from "@/lib/asset-path";

const SF2_CDN_URL =
  "https://cdn.jsdelivr.net/gh/craffel/pretty-midi@main/pretty_midi/TimGM6mb.sf2";
const SF2_CACHE_NAME = "guitar-studio-sf2-v1";

// Module-level SoundFont2 cache (downloaded once, reused across songs & sessions via Cache API)
let cachedSf2Buffer: ArrayBuffer | null = null;
let sf2FetchPromise: Promise<ArrayBuffer> | null = null;
const registeredWorkletContexts = new WeakSet<AudioContext>();

async function loadTimGmSoundFont(): Promise<ArrayBuffer> {
  if (cachedSf2Buffer) return cachedSf2Buffer;
  if (sf2FetchPromise) return sf2FetchPromise;

  sf2FetchPromise = (async () => {
    // 1. Try browser Cache API first (instant, works offline on iPad & PC)
    if (typeof caches !== "undefined") {
      try {
        const cache = await caches.open(SF2_CACHE_NAME);
        const hit = await cache.match(SF2_CDN_URL);
        if (hit && hit.ok) {
          const buf = await hit.arrayBuffer();
          if (buf.byteLength > 100_000) {
            cachedSf2Buffer = buf;
            return buf;
          }
        }
      } catch {
        // ignore Cache API errors (e.g. private mode)
      }
    }

    // 2. Fetch from jsDelivr CDN (5.5 MB, CORS-enabled)
    const res = await fetch(SF2_CDN_URL);
    if (!res.ok) {
      throw new Error(`Failed to fetch GM SoundFont (${res.status})`);
    }
    const buf = await res.arrayBuffer();
    cachedSf2Buffer = buf;

    if (typeof caches !== "undefined") {
      try {
        const cache = await caches.open(SF2_CACHE_NAME);
        await cache.put(
          SF2_CDN_URL,
          new Response(buf.slice(0), {
            headers: { "Content-Type": "application/octet-stream" },
          })
        );
      } catch {
        // ignore cache write failure
      }
    }
    return buf;
  })();

  try {
    return await sf2FetchPromise;
  } catch (err) {
    sf2FetchPromise = null;
    throw err;
  }
}

/**
 * Exact General MIDI (0-based program 0..127) -> FluidR3_GM SoundFont instrument name
 * (used ONLY as fallback when a song has MusicXML without a .mid file).
 */
const GM_PROGRAM_TO_SOUNDFONT: Readonly<Record<number, string>> = {
  0: "acoustic_grand_piano",
  1: "bright_acoustic_piano",
  2: "electric_grand_piano",
  4: "electric_piano_1",
  5: "electric_piano_2",
  16: "drawbar_organ",
  18: "rock_organ",
  19: "church_organ",
  24: "acoustic_guitar_nylon",
  25: "acoustic_guitar_steel",
  26: "electric_guitar_jazz",
  27: "electric_guitar_clean",
  28: "electric_guitar_muted",
  29: "overdriven_guitar",
  30: "distortion_guitar",
  31: "guitar_harmonics",
  32: "acoustic_bass",
  33: "electric_bass_finger",
  34: "electric_bass_pick",
  35: "fretless_bass",
  36: "slap_bass_1",
  37: "slap_bass_2",
  38: "synth_bass_1",
  39: "synth_bass_2",
  40: "violin",
  48: "string_ensemble_1",
  49: "string_ensemble_2",
  52: "choir_aahs",
  65: "alto_sax",
  66: "tenor_sax",
  73: "flute",
  80: "lead_1_square",
  81: "lead_2_sawtooth",
};

function gmProgramToSoundfontName(program: number | undefined, role: BandScoreNote["role"]): string {
  if (typeof program === "number" && GM_PROGRAM_TO_SOUNDFONT[program]) {
    return GM_PROGRAM_TO_SOUNDFONT[program];
  }
  switch (role) {
    case "lead":
      return "distortion_guitar";
    case "rhythm":
      return "acoustic_guitar_steel";
    case "bass":
      return "electric_bass_finger";
    case "vocals":
      return "tenor_sax";
    default:
      return "acoustic_grand_piano";
  }
}

function getRoleMixGain(role: BandScoreNote["role"]): number {
  switch (role) {
    case "lead":
      return 0.75;
    case "rhythm":
      return 0.55;
    case "bass":
      return 0.68;
    case "drums":
      return 0.62;
    case "vocals":
      return 0.55;
    default:
      return 0.58;
  }
}

function getRolePan(role: BandScoreNote["role"]): number {
  switch (role) {
    case "rhythm":
      return -0.22;
    case "lead":
      return 0.22;
    case "other":
      return 0.14;
    default:
      return 0;
  }
}

/** Verified against https://smpldsnds.github.io/drum-machines/LM-2/dm.json */
function mapDrumMidiToLm2Sample(midi: number): string {
  if (midi <= 36) return "kick";
  if (midi === 38 || midi === 40) return "snare-m";
  if (midi === 37 || midi === 39) return "stick-m";
  if (midi === 42 || midi === 44) return "hhclosed";
  if (midi === 46) return "hhopen";
  if (midi === 51 || midi === 53 || midi === 59) return "ride";
  if (midi >= 49) return "crash";
  return "tom-m";
}

interface TrackChannel {
  trackId: string;
  role: BandScoreNote["role"];
  gain: GainNode;
  panner: StereoPannerNode;
  instruments: Map<string, Soundfont>;
  drumKit: DrumMachine | null;
}

/**
 * Full-Band General MIDI Audio Engine:
 * - PRIMARY ENGINE (for .mid files): Real SoundFont2 (.sf2) AudioWorklet synthesizer (`spessasynth_lib`)
 *   running on a dedicated AudioWorklet thread with TimGM6mb.sf2 (full 128 GM instruments + GM Drums,
 *   pitch bends, slides, exact velocities, zero JS stutter, zero pumping, instant per-channel Solo/Mute).
 * - FALLBACK ENGINE (for MusicXML-only songs without .mid): Clean per-track smplr FluidR3_GM + LM-2.
 */
export class BandScorePlayer {
  private notes: BandScoreNote[] = [];
  private isPlaying = false;
  private playbackRate = 1.0;
  private masterVolume = 1.0;
  private enabledTrackIds: Set<string> | null = null;
  private isPreBakedMidi = false;

  // Primary: SpessaSynth SF2 AudioWorklet state
  private rawMidiBinary: ArrayBuffer | null = null;
  private trackChannels: Record<string, number[]> = {};
  private sf2Synth: WorkletSynthesizer | null = null;
  private sf2Seq: Sequencer | null = null;
  private sf2InitPromise: Promise<boolean> | null = null;
  private sf2Ready = false;
  private sf2StartDelayTimer: number | null = null;
  private lastSf2SeekAt = 0;
  private engineStatus: { mode: "idle" | "sf2" | "smplr"; detail: string } = {
    mode: "idle",
    detail: "รอเล่น",
  };
  private onStatusChange?: (status: { mode: "idle" | "sf2" | "smplr"; detail: string }) => void;

  setStatusListener(
    cb?: (status: { mode: "idle" | "sf2" | "smplr"; detail: string }) => void
  ) {
    this.onStatusChange = cb;
    cb?.(this.engineStatus);
  }

  getEngineStatus() {
    return this.engineStatus;
  }

  /**
   * Returns the authoritative high-resolution playback time (ms) from the active audio engine
   * when BandScorePlayer is acting as the Single Master Clock (e.g. Guide-only mode).
   * Returns null while in pre-offset silence or paused.
   */
  getMasterTimeMs(): number | null {
    if (!this.isPlaying) return null;
    if (this.sf2Ready && this.sf2Seq) {
      if (this.sf2StartDelayTimer !== null) return null;
      const hiRes = this.sf2Seq.currentHighResolutionTime;
      return Number.isFinite(hiRes) ? hiRes * 1000 : this.sf2Seq.currentTime * 1000;
    }
    if (!this.ctx) return null;
    return this.getCurrentSongMs();
  }

  private setEngineStatus(mode: "idle" | "sf2" | "smplr", detail: string) {
    this.engineStatus = { mode, detail };
    this.onStatusChange?.(this.engineStatus);
    console.info(`[BandScorePlayer] engine=${mode} (${detail})`);
  }

  // Shared Web Audio master bus
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  // Fallback: smplr channels (used only when no .mid binary is present)
  private channels = new Map<string, TrackChannel>();
  private loadingPromise: Promise<void> | null = null;

  private startAudioTime = 0;
  private startSongMs = 0;
  private nextNoteIdx = 0;
  private timerId: number | null = null;
  private playToken = 0;

  setNotes(notes: BandScoreNote[], isPreBakedMidi = false) {
    this.pause();
    this.disposeChannels();
    this.notes = notes;
    this.isPreBakedMidi = isPreBakedMidi;
    this.nextNoteIdx = 0;
  }

  /**
   * Provides the raw Standard MIDI (.mid) binary + trackId->MIDI channel mapping so playback
   * runs natively on the SpessaSynth SoundFont2 AudioWorklet engine (studio-smooth, zero stutter!).
   */
  setMidiBinary(midiBuffer: ArrayBuffer, trackChannels: Record<string, number[]>) {
    this.rawMidiBinary = midiBuffer.slice(0);
    this.trackChannels = { ...trackChannels };
    if (this.sf2Seq && this.sf2Ready) {
      this.sf2Seq.loadNewSongList([{ binary: this.rawMidiBinary.slice(0) }]);
      this.applySf2ChannelMutes();
    }
  }

  setEnabledTrackIds(ids: string[] | null) {
    this.enabledTrackIds = ids ? new Set(ids) : null;
    if (this.sf2Ready && this.sf2Synth) {
      this.applySf2ChannelMutes();
      return;
    }
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const ch of this.channels.values()) {
      const enabled = !this.enabledTrackIds || this.enabledTrackIds.has(ch.trackId);
      ch.gain.gain.setTargetAtTime(enabled ? getRoleMixGain(ch.role) : 0, now, 0.015);
    }
  }

  private applySf2ChannelMutes() {
    if (!this.sf2Synth) return;
    const allChannels = this.sf2Synth.midiChannels;
    if (!this.enabledTrackIds) {
      for (let c = 0; c < allChannels.length; c++) {
        allChannels[c]?.setSystemParameter("isMuted", false);
      }
      return;
    }

    const enabledChSet = new Set<number>();
    const knownChSet = new Set<number>();
    for (const [tid, chList] of Object.entries(this.trackChannels)) {
      const isEnabled = this.enabledTrackIds.has(tid);
      for (const c of chList) {
        knownChSet.add(c);
        if (isEnabled) enabledChSet.add(c);
      }
    }

    for (let c = 0; c < allChannels.length; c++) {
      if (knownChSet.size > 0 && !knownChSet.has(c)) continue;
      allChannels[c]?.setSystemParameter("isMuted", !enabledChSet.has(c));
    }
  }

  setVolume(vol: number) {
    this.masterVolume = Math.max(0, Math.min(2.0, vol));
    if (this.masterGain && this.ctx) {
      const scale = this.sf2Ready ? 3.0 : 1.15;
      this.masterGain.gain.setTargetAtTime(this.masterVolume * scale, this.ctx.currentTime, 0.02);
    }
  }

  setPlaybackRate(rate: number) {
    const nextRate = Math.max(0.25, Math.min(2, rate));
    if (Math.abs(nextRate - this.playbackRate) < 0.005) return;
    this.playbackRate = nextRate;
    if (this.sf2Seq && this.sf2Ready) {
      this.sf2Seq.playbackRate = nextRate;
      return;
    }
    if (this.isPlaying && this.ctx) {
      const nowSongMs = this.getCurrentSongMs();
      this.startSongMs = nowSongMs;
      this.startAudioTime = this.ctx.currentTime;
    }
  }

  async preload(): Promise<void> {
    if (this.rawMidiBinary) {
      // Pre-fetch TimGM6mb.sf2 (5.5MB) into RAM/Cache API without touching suspended AudioContext!
      try {
        await loadTimGmSoundFont();
        if (this.engineStatus.mode === "idle") {
          this.setEngineStatus("idle", "SF2 พร้อมเล่น (5.5MB)");
        }
      } catch {
        // will retry on play
      }
      return;
    }
    if (this.notes.length === 0) return;
    try {
      await this.ensureChannelsLoaded();
    } catch {
      // AudioContext may need user gesture first; will load immediately on Play
    }
  }

  private ensureMasterBus(ctx: AudioContext): GainNode {
    if (!this.masterGain) {
      const gain = ctx.createGain();
      gain.gain.value = this.masterVolume * (this.rawMidiBinary ? 3.0 : 1.15);
      gain.connect(ctx.destination);
      this.masterGain = gain;
    }
    return this.masterGain;
  }

  private async ensureSf2Ready(): Promise<boolean> {
    if (!this.rawMidiBinary) return false;
    if (this.sf2Ready && this.sf2Synth && this.sf2Seq) return true;
    if (this.sf2InitPromise) return this.sf2InitPromise;

    this.sf2InitPromise = (async () => {
      try {
        const [ctx, sf2Buf] = await Promise.all([
          unlockAudioContext(),
          loadTimGmSoundFont(),
        ]);
        this.ctx = ctx;
        const master = this.ensureMasterBus(ctx);

        if (!registeredWorkletContexts.has(ctx)) {
          const workletUrl = withBasePath("/worklets/spessasynth_processor.min.js");
          await ctx.audioWorklet.addModule(workletUrl);
          registeredWorkletContexts.add(ctx);
        }

        const synth = new WorkletSynthesizer(ctx);
        synth.connect(master);
        await synth.isReady;
        await synth.soundBankManager.addSoundBank(sf2Buf.slice(0), "main");

        const seq = new Sequencer(synth);
        seq.loopCount = 0;
        seq.playbackRate = this.playbackRate;

        // Wait for sequencer to finish parsing the MIDI binary inside the worklet before seeking/playing
        await new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            resolve();
          };
          const timer = window.setTimeout(done, 1200);
          seq.eventHandler.addEvent("songChange", "init-load", () => {
            window.clearTimeout(timer);
            done();
          });
          seq.loadNewSongList([{ binary: this.rawMidiBinary!.slice(0) }]);
        });

        this.sf2Synth = synth;
        this.sf2Seq = seq;
        this.sf2Ready = true;
        this.applySf2ChannelMutes();
        if (this.masterGain) {
          this.masterGain.gain.setTargetAtTime(this.masterVolume * 3.0, ctx.currentTime, 0.02);
        }
        this.setEngineStatus("sf2", "SF2 AudioWorklet (TimGM6mb)");
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err ?? "unknown");
        console.warn("SpessaSynth SF2 AudioWorklet init failed, falling back to smplr:", err);
        this.sf2Ready = false;
        this.setEngineStatus("smplr", `Fallback smplr (${msg})`);
        return false;
      } finally {
        this.sf2InitPromise = null;
      }
    })();

    return this.sf2InitPromise;
  }

  private async ensureChannelsLoaded(): Promise<void> {
    if (this.channels.size > 0) return;
    if (this.loadingPromise) {
      await this.loadingPromise;
      return;
    }

    const ctx = await unlockAudioContext();
    this.ctx = ctx;
    const master = this.ensureMasterBus(ctx);

    const trackSpecs = new Map<
      string,
      { role: BandScoreNote["role"]; instNotes: Map<string, Set<number>> }
    >();

    for (let i = 0; i < this.notes.length; i++) {
      const n = this.notes[i];
      const tid = n.trackId ?? n.role;
      let spec = trackSpecs.get(tid);
      if (!spec) {
        spec = { role: n.role, instNotes: new Map() };
        trackSpecs.set(tid, spec);
      }
      if (n.role !== "drums") {
        const instName = gmProgramToSoundfontName(n.program, n.role);
        let noteSet = spec.instNotes.get(instName);
        if (!noteSet) {
          noteSet = new Set<number>();
          spec.instNotes.set(instName, noteSet);
        }
        noteSet.add(n.midi);
      }
    }

    this.loadingPromise = (async () => {
      const loadTasks: Promise<void>[] = [];

      for (const [trackId, spec] of trackSpecs.entries()) {
        const gain = ctx.createGain();
        const enabled = !this.enabledTrackIds || this.enabledTrackIds.has(trackId);
        gain.gain.value = enabled ? getRoleMixGain(spec.role) : 0;

        const panner = ctx.createStereoPanner();
        panner.pan.value = getRolePan(spec.role);

        gain.connect(panner);
        panner.connect(master);

        const channel: TrackChannel = {
          trackId,
          role: spec.role,
          gain,
          panner,
          instruments: new Map(),
          drumKit: null,
        };
        this.channels.set(trackId, channel);

        if (spec.role === "drums") {
          loadTasks.push(
            (async () => {
              try {
                const dm = new DrumMachine(ctx, {
                  instrument: "LM-2",
                  volume: 110,
                  destination: gain,
                });
                await dm.load;
                channel.drumKit = dm;
              } catch {
                channel.drumKit = null;
              }
            })()
          );
        } else {
          for (const [instName] of spec.instNotes.entries()) {
            loadTasks.push(
              (async () => {
                try {
                  const sf = await new Soundfont(ctx, {
                    instrument: instName,
                    kit: "FluidR3_GM",
                    volume: 127,
                    extraGain: 1.0,
                    destination: gain,
                  }).load;
                  channel.instruments.set(instName, sf);
                } catch {
                  // ignore
                }
              })()
            );
          }
        }
      }

      await Promise.all(loadTasks);
    })();

    try {
      await this.loadingPromise;
    } finally {
      this.loadingPromise = null;
    }
  }

  private getCurrentSongMs(): number {
    if (this.sf2Ready && this.sf2Seq) {
      return this.sf2Seq.currentTime * 1000;
    }
    if (!this.ctx || !this.isPlaying) return this.startSongMs;
    return (
      this.startSongMs +
      (this.ctx.currentTime - this.startAudioTime) * 1000 * this.playbackRate
    );
  }

  private findIndexForMs(ms: number): number {
    let lo = 0;
    let hi = this.notes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.notes[mid].timeMs < ms) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private stopAllVoices() {
    if (this.sf2StartDelayTimer !== null) {
      window.clearTimeout(this.sf2StartDelayTimer);
      this.sf2StartDelayTimer = null;
    }
    if (this.sf2Seq) {
      try {
        this.sf2Seq.pause();
      } catch {
        // ignore
      }
    }
    if (this.sf2Synth) {
      try {
        this.sf2Synth.stopAll(false);
      } catch {
        // ignore
      }
    }
    for (const ch of this.channels.values()) {
      for (const inst of ch.instruments.values()) {
        try {
          inst.stop();
        } catch {
          // ignore
        }
      }
      try {
        ch.drumKit?.stop();
      } catch {
        // ignore
      }
    }
  }

  private disposeChannels() {
    this.stopAllVoices();
    for (const ch of this.channels.values()) {
      try {
        ch.gain.disconnect();
        ch.panner.disconnect();
      } catch {
        // ignore
      }
    }
    this.channels.clear();
  }

  private tickScheduler = () => {
    if (!this.isPlaying || !this.ctx || this.sf2Ready) return;
    const ctx = this.ctx;
    const lookaheadMs = 500;
    const currentSongMs = this.getCurrentSongMs();
    const horizonSongMs = currentSongMs + lookaheadMs * this.playbackRate;

    while (this.nextNoteIdx < this.notes.length) {
      const n = this.notes[this.nextNoteIdx];
      if (n.timeMs > horizonSongMs) break;

      const tid = n.trackId ?? n.role;
      const ch = this.channels.get(tid);

      if (!this.isPreBakedMidi && n.role === "rhythm" && !n.isMuted) {
        const chordBatch: BandScoreNote[] = [n];
        let j = this.nextNoteIdx + 1;
        while (
          j < this.notes.length &&
          this.notes[j].role === "rhythm" &&
          !this.notes[j].isMuted &&
          Math.abs(this.notes[j].timeMs - n.timeMs) <= 12
        ) {
          chordBatch.push(this.notes[j]);
          j++;
        }
        this.nextNoteIdx = j;

        const offsetSec = (n.timeMs - currentSongMs) / (1000 * this.playbackRate);
        const inst = ch?.instruments.get(gmProgramToSoundfontName(n.program, n.role));
        if (offsetSec < -0.05 || !inst) continue;

        const baseWhen = Math.max(ctx.currentTime + 0.008, ctx.currentTime + offsetSec);
        const isUpstroke = chordBatch.length <= 4 && Math.round(n.timeMs / 250) % 2 === 1;
        chordBatch.sort((a, b) => (isUpstroke ? b.midi - a.midi : a.midi - b.midi));
        const durSec = Math.max(0.08, Math.min(3.5, n.durationMs / (1000 * this.playbackRate)));
        const rollSec = chordBatch.length >= 4 ? 0.011 : 0.008;

        for (let s = 0; s < chordBatch.length; s++) {
          const cn = chordBatch[s];
          const taper = Math.max(0.82, 1 - s * 0.03);
          const vel = Math.round(
            Math.max(85, Math.min(125, Math.sqrt(Math.max(0.2, cn.velocity)) * 120 * taper))
          );
          try {
            inst.start({
              note: cn.midi,
              time: baseWhen + s * rollSec,
              duration: durSec,
              velocity: vel,
            });
          } catch {
            // ignore
          }
        }
        continue;
      }

      this.nextNoteIdx++;
      if (!ch || n.isMuted) continue;

      const offsetSec = (n.timeMs - currentSongMs) / (1000 * this.playbackRate);
      if (offsetSec < -0.05) continue;
      const when = Math.max(ctx.currentTime + 0.008, ctx.currentTime + offsetSec);
      const durSec = Math.max(0.025, Math.min(4.5, n.durationMs / (1000 * this.playbackRate)));

      if (n.role === "drums") {
        if (ch.drumKit) {
          const vel = Math.round(
            Math.max(75, Math.min(122, Math.sqrt(Math.max(0.2, n.velocity)) * 116))
          );
          try {
            ch.drumKit.start({
              note: mapDrumMidiToLm2Sample(n.midi),
              time: when,
              velocity: vel,
            });
          } catch {
            // ignore
          }
        }
        continue;
      }

      const inst = ch.instruments.get(gmProgramToSoundfontName(n.program, n.role));
      if (!inst) continue;

      const vel = Math.round(
        Math.max(85, Math.min(125, Math.sqrt(Math.max(0.2, n.velocity)) * 122))
      );
      try {
        inst.start({
          note: n.midi,
          time: when,
          duration: durSec,
          velocity: vel,
        });
      } catch {
        // ignore
      }
    }
  };

  async play(startMs: number, playbackRate = 1.0): Promise<void> {
    if (this.notes.length === 0 && !this.rawMidiBinary) return;
    this.pause();
    const myToken = ++this.playToken;
    this.playbackRate = Math.max(0.25, Math.min(2, playbackRate));

    // PRIMARY: Real SF2 AudioWorklet MIDI synthesizer (runs on audio thread, zero stutter!)
    if (this.rawMidiBinary) {
      const ok = await this.ensureSf2Ready();
      if (myToken !== this.playToken) return;
      if (ok && this.sf2Seq) {
        this.applySf2ChannelMutes();
        this.sf2Seq.playbackRate = this.playbackRate;
        this.isPlaying = true;
        if (startMs < 0) {
          this.sf2Seq.currentTime = 0;
          const waitMs = Math.round(Math.abs(startMs) / this.playbackRate);
          this.sf2StartDelayTimer = window.setTimeout(() => {
            this.sf2StartDelayTimer = null;
            if (myToken !== this.playToken || !this.isPlaying || !this.sf2Seq) return;
            this.sf2Seq.currentTime = 0;
            this.sf2Seq.play();
          }, waitMs);
        } else {
          this.sf2Seq.currentTime = startMs / 1000;
          this.sf2Seq.play();
        }
        return;
      }
    }

    // FALLBACK: smplr (for MusicXML-only songs without .mid or if SF2 init failed)
    if (this.engineStatus.mode !== "smplr") {
      this.setEngineStatus("smplr", "MusicXML fallback (smplr)");
    }
    await this.ensureChannelsLoaded();
    if (myToken !== this.playToken || !this.ctx) return;

    this.startSongMs = startMs;
    this.startAudioTime = this.ctx.currentTime;
    this.nextNoteIdx = this.findIndexForMs(Math.max(0, startMs));
    this.isPlaying = true;

    this.tickScheduler();
    this.timerId = window.setInterval(this.tickScheduler, 80);
  }

  syncClock(songMs: number, forceSeek = false) {
    if (!this.isPlaying) return;

    if (this.sf2Ready && this.sf2Seq) {
      if (songMs < 0) {
        if (forceSeek) {
          void this.play(songMs, this.playbackRate);
        }
        return;
      }
      if (this.sf2StartDelayTimer !== null) {
        if (forceSeek) {
          void this.play(songMs, this.playbackRate);
        }
        return;
      }
      const nowMs = performance.now();
      const drift = Math.abs(songMs - this.sf2Seq.currentTime * 1000);
      // AudioWorklet runs on the exact hardware sample clock — NEVER micro-seek on every frame!
      // Only re-sync on explicit forceSeek or extreme drift (> 1500ms) with a 2s cooldown.
      if (!forceSeek && (drift <= 1500 || nowMs - this.lastSf2SeekAt < 2000)) return;
      this.lastSf2SeekAt = nowMs;
      this.sf2Seq.currentTime = Math.max(0, songMs / 1000);
      if (this.sf2Seq.paused) {
        this.sf2Seq.play();
      }
      return;
    }

    if (!this.ctx) return;
    const drift = Math.abs(songMs - this.getCurrentSongMs());
    if (!forceSeek && drift <= 600) return;

    this.stopAllVoices();
    this.startSongMs = songMs;
    this.startAudioTime = this.ctx.currentTime;
    this.nextNoteIdx = this.findIndexForMs(Math.max(0, songMs));
    this.tickScheduler();
  }

  pause() {
    this.playToken++;
    this.isPlaying = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.stopAllVoices();
  }

  dispose() {
    this.pause();
    this.disposeChannels();
    if (this.sf2Synth) {
      try {
        this.sf2Synth.destroy();
      } catch {
        // ignore
      }
      this.sf2Synth = null;
    }
    this.sf2Seq = null;
    this.sf2Ready = false;
    this.rawMidiBinary = null;
    this.notes = [];
    if (this.masterGain) {
      try {
        this.masterGain.disconnect();
      } catch {
        // ignore
      }
      this.masterGain = null;
    }
  }
}
