"use client";

import { DrumMachine, Soundfont } from "smplr";
import type { BandScoreNote } from "@/lib/musicxml-parser";
import { unlockAudioContext } from "@/lib/audio/strum-synth";

/**
 * Exact General MIDI (0-based program 0..127) -> FluidR3_GM SoundFont instrument name.
 * Verified against smplr.getSoundfontNames() (which is alphabetical, NOT GM-indexed).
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
      return 0.85;
    case "rhythm":
      return 0.82;
    case "bass":
      return 0.78;
    case "drums":
      return 0.58; // Clean headroom so kick/snare never overpower guitars
    case "vocals":
      return 0.65;
    default:
      return 0.68;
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

function mapDrumMidiToPad(midi: number): string {
  if (midi <= 36) return "kick";
  if (midi === 38 || midi === 40) return "snare";
  if (midi === 37 || midi === 39) return "rim";
  if (midi === 42 || midi === 44) return "hh";
  if (midi === 46) return "hh_open";
  if (midi >= 49) return "crash";
  return "tom";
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
 * Clean, zero-pumping, zero-stutter Web Audio GM Band Player:
 * - Pure linear mixing bus (NO DynamicsCompressorNode / NO WaveShaperNode -> zero drum ducking/pumping!)
 * - Dedicated per-track GainNode + StereoPannerNode -> instant glitch-free Solo/Mute ramps (15ms)
 * - `loadLoopData: true` + `notesToLoad` exact-note subset -> fast loading & natural guitar sustain
 * - `extraGain: 2.0` + `volume: 127` -> full, punchy loudness matching MP3
 * - 500ms Web Audio hardware lookahead (0ms jitter on Chrome's C++ audio thread, works at 0.5x..1.0x)
 */
export class BandScorePlayer {
  private notes: BandScoreNote[] = [];
  private isPlaying = false;
  private playbackRate = 1.0;
  private masterVolume = 1.0;
  private enabledTrackIds: Set<string> | null = null;
  private isPreBakedMidi = false;

  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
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

  setEnabledTrackIds(ids: string[] | null) {
    this.enabledTrackIds = ids ? new Set(ids) : null;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const ch of this.channels.values()) {
      const enabled = !this.enabledTrackIds || this.enabledTrackIds.has(ch.trackId);
      ch.gain.gain.setTargetAtTime(enabled ? getRoleMixGain(ch.role) : 0, now, 0.015);
    }
  }

  setVolume(vol: number) {
    this.masterVolume = Math.max(0, Math.min(2.5, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume * 1.35, this.ctx.currentTime, 0.02);
    }
  }

  setPlaybackRate(rate: number) {
    const nextRate = Math.max(0.25, Math.min(2, rate));
    if (Math.abs(nextRate - this.playbackRate) < 0.005) return;
    if (this.isPlaying && this.ctx) {
      const nowSongMs = this.getCurrentSongMs();
      this.startSongMs = nowSongMs;
      this.startAudioTime = this.ctx.currentTime;
    }
    this.playbackRate = nextRate;
  }

  async preload(): Promise<void> {
    if (this.notes.length === 0) return;
    try {
      await this.ensureChannelsLoaded();
    } catch {
      // AudioContext may need user gesture first; will load immediately on Play
    }
  }

  private ensureMasterBus(ctx: AudioContext): GainNode {
    if (!this.masterGain) {
      // Pure linear gain node: zero compressor pumping, zero waveshaper intermodulation!
      const gain = ctx.createGain();
      gain.gain.value = this.masterVolume * 1.35;
      gain.connect(ctx.destination);
      this.masterGain = gain;
    }
    return this.masterGain;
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

    // Group unique instruments & exact MIDI notes per trackId for fast targeted decoding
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
                  volume: 112,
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
                    extraGain: 2.0,
                    loadLoopData: true,
                    destination: gain,
                  }).load;
                  channel.instruments.set(instName, sf);
                } catch {
                  // Fallback without loadLoopData if instrument fails
                  try {
                    const sf = await new Soundfont(ctx, {
                      instrument: instName,
                      kit: "FluidR3_GM",
                      volume: 127,
                      extraGain: 2.0,
                      destination: gain,
                    }).load;
                    channel.instruments.set(instName, sf);
                  } catch {
                    // ignore
                  }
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
    if (!this.isPlaying || !this.ctx) return;
    const ctx = this.ctx;
    // 500ms hardware lookahead keeps Web Audio C++ thread fed smoothly with 0ms JS jitter
    const lookaheadMs = 500;
    const currentSongMs = this.getCurrentSongMs();
    const horizonSongMs = currentSongMs + lookaheadMs * this.playbackRate;

    while (this.nextNoteIdx < this.notes.length) {
      const n = this.notes[this.nextNoteIdx];
      if (n.timeMs > horizonSongMs) break;

      const tid = n.trackId ?? n.role;
      const ch = this.channels.get(tid);

      // Batch simultaneous Rhythm Guitar chord notes for MusicXML (MIDI already has baked micro-timing)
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
          const taper = Math.max(0.8, 1 - s * 0.03);
          // Compensate for smplr's quadratic midiVelToGain (v^2 / 16129) using sqrt curve
          const vel = Math.round(Math.max(60, Math.min(127, Math.sqrt(Math.max(0.15, cn.velocity)) * 124 * taper)));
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
          const vel = Math.round(Math.max(55, Math.min(125, Math.sqrt(Math.max(0.15, n.velocity)) * 120)));
          try {
            ch.drumKit.start({
              note: mapDrumMidiToPad(n.midi),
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

      // Sqrt curve compensates for smplr's quadratic midiVelToGain so medium notes stay full & present
      const vel = Math.round(Math.max(60, Math.min(127, Math.sqrt(Math.max(0.15, n.velocity)) * 124)));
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
    if (this.notes.length === 0) return;
    this.pause();
    const myToken = ++this.playToken;

    await this.ensureChannelsLoaded();
    if (myToken !== this.playToken || !this.ctx) return;

    this.playbackRate = Math.max(0.25, Math.min(2, playbackRate));
    this.startSongMs = startMs;
    this.startAudioTime = this.ctx.currentTime;
    this.nextNoteIdx = this.findIndexForMs(Math.max(0, startMs));
    this.isPlaying = true;

    this.tickScheduler();
    this.timerId = window.setInterval(this.tickScheduler, 80);
  }

  syncClock(songMs: number, forceSeek = false) {
    if (!this.isPlaying || !this.ctx) return;
    const drift = Math.abs(songMs - this.getCurrentSongMs());
    // High 600ms tolerance prevents Chrome <audio>.currentTime jitter from cutting voices mid-song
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
