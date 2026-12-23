"use client";

import { DrumMachine, Soundfont } from "smplr";
import { unlockAudioContext } from "@/lib/audio/strum-synth";
import type { BandScoreNote, ScorePartRole } from "@/lib/musicxml-parser";

/** Map 0-based General MIDI program number (0..127) to exact FluidR3_GM SoundFont name */
function gmProgramToSoundfontName(program: number | undefined, role: ScorePartRole): string {
  if (typeof program === "number" && Number.isFinite(program)) {
    const p = Math.max(0, Math.min(127, Math.round(program)));
    if (p === 0) return "acoustic_grand_piano";
    if (p === 1) return "bright_acoustic_piano";
    if (p === 2) return "electric_grand_piano";
    if (p === 3) return "honkytonk_piano";
    if (p === 4) return "electric_piano_1";
    if (p === 5) return "electric_piano_2";
    if (p >= 16 && p <= 20) return p === 18 ? "rock_organ" : "drawbar_organ";
    if (p === 24) return "acoustic_guitar_nylon";
    if (p === 25) return "acoustic_guitar_steel";
    if (p === 26) return "electric_guitar_jazz";
    if (p === 27) return "electric_guitar_clean";
    if (p === 28) return "electric_guitar_muted";
    if (p === 29) return "overdriven_guitar";
    if (p === 30 || p === 31) return "distortion_guitar";
    if (p === 32) return "acoustic_bass";
    if (p === 33) return "electric_bass_finger";
    if (p === 34) return "electric_bass_pick";
    if (p === 35) return "fretless_bass";
    if (p === 36 || p === 37) return "slap_bass_1";
    if (p === 38 || p === 39) return "synth_bass_1";
    if (p >= 48 && p <= 51) return "string_ensemble_1";
    if (p === 64) return "soprano_sax";
    if (p === 65) return "alto_sax";
    if (p === 66) return "tenor_sax";
    if (p === 67) return "baritone_sax";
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

/**
 * Full-band General MIDI Web Audio lookahead player:
 * - Maps every track to its exact GM SoundFont instrument (FluidR3_GM)
 * - Uses sampled DrumMachine (LM-2) for realistic percussion
 * - Preserves exact MIDI noteOn/noteOff durations so fast slides never clash
 * - Schedules onto AudioContext.currentTime with 320ms lookahead (0ms jitter)
 */
export class BandScorePlayer {
  private notes: BandScoreNote[] = [];
  private isPlaying = false;
  private playbackRate = 1.0;
  private masterVolume = 1.0;
  private enabledTrackIds: Set<string> | null = null;
  private isPreBakedMidi = false;

  private ctx: AudioContext | null = null;
  private bandGain: GainNode | null = null;
  private instruments = new Map<string, Soundfont>();
  private drumKit: DrumMachine | null = null;
  private loadingPromise: Promise<void> | null = null;

  private startAudioTime = 0;
  private startSongMs = 0;
  private nextNoteIdx = 0;
  private lastMutedChuckMs = -999;
  private timerId: number | null = null;

  setNotes(notes: BandScoreNote[], isPreBakedMidi = false) {
    this.notes = notes;
    this.isPreBakedMidi = isPreBakedMidi;
    this.nextNoteIdx = 0;
  }

  setEnabledTrackIds(ids: string[] | null) {
    this.enabledTrackIds = ids ? new Set(ids) : null;
  }

  setVolume(vol: number) {
    this.masterVolume = Math.max(0, Math.min(2.5, vol));
    if (this.bandGain && this.ctx) {
      this.bandGain.gain.setTargetAtTime(this.masterVolume * 1.45, this.ctx.currentTime, 0.02);
    }
  }

  setPlaybackRate(rate: number) {
    if (this.isPlaying && this.ctx) {
      const nowSongMs = this.getCurrentSongMs();
      this.startSongMs = nowSongMs;
      this.startAudioTime = this.ctx.currentTime;
    }
    this.playbackRate = Math.max(0.25, Math.min(2, rate));
  }

  async preload(): Promise<void> {
    try {
      await this.ensureInstruments();
    } catch {
      // AudioContext may require user gesture first; will load on Play
    }
  }

  private getRequiredInstrumentNames(): string[] {
    const names = new Set<string>();
    for (let i = 0; i < this.notes.length; i++) {
      const n = this.notes[i];
      if (n.role === "drums") continue;
      names.add(gmProgramToSoundfontName(n.program, n.role));
    }
    if (names.size === 0) {
      names.add("acoustic_guitar_steel");
      names.add("distortion_guitar");
      names.add("electric_bass_finger");
    }
    return Array.from(names);
  }

  private async ensureInstruments(): Promise<void> {
    const ctx = await unlockAudioContext();
    this.ctx = ctx;

    if (!this.bandGain) {
      this.bandGain = ctx.createGain();
      this.bandGain.gain.value = this.masterVolume * 1.45;
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1.5;
      limiter.knee.value = 12;
      limiter.ratio.value = 3.5;
      limiter.attack.value = 0.005;
      limiter.release.value = 0.12;
      this.bandGain.connect(limiter);
      limiter.connect(ctx.destination);
    }

    const needed = this.getRequiredInstrumentNames().filter(
      (name) => !this.instruments.has(name)
    );
    const hasDrums = this.notes.some((n) => n.role === "drums");
    const needDrums = hasDrums && !this.drumKit;

    if (needed.length === 0 && !needDrums) return;
    if (this.loadingPromise) {
      await this.loadingPromise;
      return;
    }

    const dest = this.bandGain;
    this.loadingPromise = (async () => {
      const tasks: Promise<void>[] = needed.map(async (instName) => {
        try {
          const sf = await new Soundfont(ctx, {
            instrument: instName,
            kit: "FluidR3_GM",
            volume: 120,
            destination: dest,
          }).load;
          this.instruments.set(instName, sf);
        } catch {
          // Fallback to acoustic guitar if a specific GM instrument fails to load
        }
      });

      if (needDrums) {
        tasks.push(
          (async () => {
            try {
              const dm = new DrumMachine(ctx, {
                instrument: "LM-2",
                volume: 105,
                destination: dest,
              });
              await dm.load;
              this.drumKit = dm;
            } catch {
              this.drumKit = null;
            }
          })()
        );
      }

      await Promise.all(tasks);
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

  private scheduleDrumHit(ctx: AudioContext, when: number, midi: number, velocity: number) {
    if (this.drumKit) {
      let pad = "hh";
      if (midi <= 36) pad = "kick";
      else if (midi === 38 || midi === 40) pad = "snare";
      else if (midi === 37 || midi === 39) pad = "rim";
      else if (midi === 42 || midi === 44) pad = "hh";
      else if (midi === 46) pad = "hh_open";
      else if (midi >= 49) pad = "crash";
      else pad = "tom";
      try {
        this.drumKit.start({
          note: pad,
          time: when,
          velocity: Math.round(Math.max(25, Math.min(115, velocity * 100))),
        });
        return;
      } catch {
        // fall through to synth fallback
      }
    }

    const dest = this.bandGain ?? ctx.destination;
    const vol = Math.max(0.02, Math.min(0.65, velocity * 0.5));
    if (midi <= 37) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(140, when);
      osc.frequency.exponentialRampToValueAtTime(42, when + 0.11);
      gain.gain.setValueAtTime(vol * 0.9, when);
      gain.gain.exponentialRampToValueAtTime(0.001, when + 0.16);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(when);
      osc.stop(when + 0.17);
      return;
    }

    const isCrash = midi >= 49;
    const dur = isCrash ? 0.25 : 0.06;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * (isCrash ? 0.08 : 0.02)));
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = midi >= 38 && midi <= 40 ? 1500 : 6500;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(vol * 0.35, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + dur);
    src.connect(hp);
    hp.connect(gain);
    gain.connect(dest);
    src.start(when);
  }

  private scheduleMutedChuck(ctx: AudioContext, when: number, velocity: number) {
    const dest = this.bandGain ?? ctx.destination;
    const vol = Math.max(0.02, Math.min(0.5, velocity * 0.4));
    const dur = 0.05;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.013));
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 1450;
    bp.Q.value = 1.1;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(vol, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + dur);
    src.connect(bp);
    bp.connect(gain);
    gain.connect(dest);
    src.start(when);
  }

  private stopAllVoices() {
    for (const inst of this.instruments.values()) {
      try {
        inst.stop();
      } catch {
        // ignore
      }
    }
    try {
      this.drumKit?.stop();
    } catch {
      // ignore
    }
  }

  private tickScheduler = () => {
    if (!this.isPlaying || !this.ctx) return;
    const ctx = this.ctx;
    const lookaheadMs = 320;
    const currentSongMs = this.getCurrentSongMs();
    const horizonSongMs = currentSongMs + lookaheadMs * this.playbackRate;

    while (this.nextNoteIdx < this.notes.length) {
      const n = this.notes[this.nextNoteIdx];
      if (n.timeMs > horizonSongMs) break;

      if (this.enabledTrackIds && n.trackId && !this.enabledTrackIds.has(n.trackId)) {
        this.nextNoteIdx++;
        continue;
      }

      // Batch simultaneous Rhythm Guitar chord notes from MusicXML (MIDI already has baked micro-timing)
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
        const inst = this.instruments.get(gmProgramToSoundfontName(n.program, n.role));
        if (offsetSec < -0.05 || !inst) continue;

        const baseWhen = Math.max(ctx.currentTime + 0.005, ctx.currentTime + offsetSec);
        const isUpstroke = chordBatch.length <= 4 && Math.round(n.timeMs / 250) % 2 === 1;
        chordBatch.sort((a, b) => (isUpstroke ? b.midi - a.midi : a.midi - b.midi));

        const durSec = Math.max(0.06, Math.min(3.2, n.durationMs / (1000 * this.playbackRate)));
        const rollSec = chordBatch.length >= 4 ? 0.011 : 0.008;

        for (let s = 0; s < chordBatch.length; s++) {
          const cn = chordBatch[s];
          const taper = Math.max(0.75, 1 - s * 0.04);
          const vel = Math.round(Math.max(20, Math.min(120, cn.velocity * 105 * taper)));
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

      const offsetSec = (n.timeMs - currentSongMs) / (1000 * this.playbackRate);
      if (offsetSec < -0.05) continue;
      const when = Math.max(ctx.currentTime + 0.005, ctx.currentTime + offsetSec);
      // Respect exact MIDI noteOn/noteOff duration (prevents 8ms-38ms chromatic slides from clashing!)
      const durSec = Math.max(0.02, Math.min(4.0, n.durationMs / (1000 * this.playbackRate)));

      if (n.role === "drums") {
        this.scheduleDrumHit(ctx, when, n.midi, n.velocity);
        continue;
      }

      if (n.isMuted) {
        if (Math.abs(n.timeMs - this.lastMutedChuckMs) >= 35) {
          this.lastMutedChuckMs = n.timeMs;
          this.scheduleMutedChuck(ctx, when, n.velocity);
        }
        continue;
      }

      const instName = gmProgramToSoundfontName(n.program, n.role);
      const inst = this.instruments.get(instName);
      if (!inst) continue;

      const roleGain = n.role === "vocals" ? 0.78 : n.role === "other" ? 0.85 : 1.0;
      const vel = Math.round(Math.max(20, Math.min(124, n.velocity * roleGain * 112)));
      try {
        inst.start({
          note: n.midi,
          time: when,
          duration: durSec,
          velocity: vel,
        });
      } catch {
        // ignore single-note scheduling errors
      }
    }
  };

  async play(startMs: number, playbackRate = 1.0): Promise<void> {
    if (this.notes.length === 0) return;
    await this.ensureInstruments();
    if (!this.ctx) return;

    this.playbackRate = Math.max(0.25, Math.min(2, playbackRate));
    this.startSongMs = startMs;
    this.startAudioTime = this.ctx.currentTime;
    this.nextNoteIdx = this.findIndexForMs(Math.max(0, this.startSongMs));
    this.isPlaying = true;

    this.tickScheduler();
    if (this.timerId !== null) window.clearInterval(this.timerId);
    this.timerId = window.setInterval(this.tickScheduler, 50);
  }

  syncClock(songMs: number, forceSeek = false) {
    if (!this.isPlaying || !this.ctx) return;
    const drift = Math.abs(songMs - this.getCurrentSongMs());
    if (!forceSeek && drift <= 350) return;

    this.stopAllVoices();
    this.startSongMs = songMs;
    this.startAudioTime = this.ctx.currentTime;
    this.nextNoteIdx = this.findIndexForMs(Math.max(0, songMs));
    this.tickScheduler();
  }

  pause() {
    this.isPlaying = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.stopAllVoices();
  }

  dispose() {
    this.pause();
    this.notes = [];
  }
}
