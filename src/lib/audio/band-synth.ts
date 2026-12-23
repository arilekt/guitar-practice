"use client";

import { Soundfont } from "smplr";
import { unlockAudioContext } from "@/lib/audio/strum-synth";
import type { BandScoreNote } from "@/lib/musicxml-parser";

/**
 * Full-band Web Audio lookahead player for MusicXML scores:
 * Plays Rhythm Guitar, Lead Guitar, Electric Bass (via FluidR3_GM SoundFont)
 * and synthesized low-latency Drums scheduled onto exact AudioContext.currentTime (0ms jitter).
 */
export class BandScorePlayer {
  private notes: BandScoreNote[] = [];
  private isPlaying = false;
  private playbackRate = 1.0;
  private masterVolume = 0.85;
  /** Optional allowlist of trackIds to play (null = all tracks except vocals/other) */
  private enabledTrackIds: Set<string> | null = null;
  private isPreBakedMidi = false;

  private ctx: AudioContext | null = null;
  private bandGain: GainNode | null = null;
  private rhythmInst: Soundfont | null = null;
  private leadInst: Soundfont | null = null;
  private bassInst: Soundfont | null = null;
  private pianoInst: Soundfont | null = null;
  private vocalInst: Soundfont | null = null;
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
      this.bandGain.gain.setTargetAtTime(this.masterVolume * 3.2, this.ctx.currentTime, 0.02);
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

  private async ensureInstruments(): Promise<void> {
    const ctx = await unlockAudioContext();
    this.ctx = ctx;
    if (!this.bandGain) {
      this.bandGain = ctx.createGain();
      this.bandGain.gain.value = this.masterVolume * 3.2;
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -3;
      limiter.knee.value = 6;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.08;
      this.bandGain.connect(limiter);
      limiter.connect(ctx.destination);
    }
    if (this.rhythmInst && this.leadInst && this.bassInst) return;
    if (this.loadingPromise) {
      await this.loadingPromise;
      return;
    }

    const dest = this.bandGain;
    this.loadingPromise = (async () => {
      const [rhythm, lead, bass, piano, vocal] = await Promise.all([
        new Soundfont(ctx, { instrument: "acoustic_guitar_steel", kit: "FluidR3_GM", volume: 127, destination: dest }).load,
        new Soundfont(ctx, { instrument: "overdriven_guitar", kit: "FluidR3_GM", volume: 127, destination: dest }).load,
        new Soundfont(ctx, { instrument: "electric_bass_finger", kit: "FluidR3_GM", volume: 127, destination: dest }).load,
        new Soundfont(ctx, { instrument: "acoustic_grand_piano", kit: "FluidR3_GM", volume: 110, destination: dest }).load,
        new Soundfont(ctx, { instrument: "tenor_sax", kit: "FluidR3_GM", volume: 105, destination: dest }).load,
      ]);
      this.rhythmInst = rhythm;
      this.leadInst = lead;
      this.bassInst = bass;
      this.pianoInst = piano;
      this.vocalInst = vocal;
    })();

    try {
      await this.loadingPromise;
    } finally {
      this.loadingPromise = null;
    }
  }

  private getCurrentSongMs(): number {
    if (!this.ctx || !this.isPlaying) return this.startSongMs;
    return this.startSongMs + (this.ctx.currentTime - this.startAudioTime) * 1000 * this.playbackRate;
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

  private scheduleDrumHit(ctx: AudioContext, when: number, midi: number, gainLevel: number) {
    const vol = Math.max(0.01, Math.min(0.8, gainLevel * this.masterVolume));
    // Kick (35, 36, 37)
    if (midi <= 37) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(145, when);
      osc.frequency.exponentialRampToValueAtTime(42, when + 0.11);
      gain.gain.setValueAtTime(vol * 0.9, when);
      gain.gain.exponentialRampToValueAtTime(0.001, when + 0.16);
      osc.connect(gain);
      gain.connect(this.bandGain ?? ctx.destination);
      osc.start(when);
      osc.stop(when + 0.17);
      return;
    }

    // Snare (38, 39, 40)
    if (midi >= 38 && midi <= 40) {
      const len = Math.floor(ctx.sampleRate * 0.12);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.035));
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 1800;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(vol * 0.65, when);
      gain.gain.exponentialRampToValueAtTime(0.001, when + 0.12);
      src.connect(bp);
      bp.connect(gain);
      gain.connect(this.bandGain ?? ctx.destination);
      src.start(when);
      return;
    }

    // Hi-hat / Cymbal (42+)
    const isCrash = midi >= 49;
    const dur = isCrash ? 0.28 : 0.055;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * (isCrash ? 0.09 : 0.018)));
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = isCrash ? 5500 : 7500;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(vol * (isCrash ? 0.35 : 0.25), when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + dur);
    src.connect(hp);
    hp.connect(gain);
    gain.connect(this.bandGain ?? ctx.destination);
    src.start(when);
  }

  private scheduleMutedChuck(ctx: AudioContext, when: number, gainLevel: number) {
    const vol = Math.max(0.02, Math.min(0.65, gainLevel * this.masterVolume * 0.55));
    const dur = 0.055;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.014));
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
    gain.connect(this.bandGain ?? ctx.destination);
    src.start(when);
  }

  private tickScheduler = () => {
    if (!this.isPlaying || !this.ctx) return;
    const ctx = this.ctx;
    // Generous 320ms lookahead so Web Audio hardware clock plays smoothly even if React renders
    const lookaheadMs = 320;
    const currentSongMs = this.getCurrentSongMs();
    const horizonSongMs = currentSongMs + lookaheadMs * this.playbackRate;

    while (this.nextNoteIdx < this.notes.length) {
      const n = this.notes[this.nextNoteIdx];
      if (n.timeMs > horizonSongMs) break;

      // Respect per-track Mixer mute/solo selection (when null, play full MIDI including melody & piano like Media Player)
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
        if (offsetSec < -0.05 || !this.rhythmInst) continue;
        const baseWhen = Math.max(ctx.currentTime + 0.005, ctx.currentTime + offsetSec);
        // Alternate downstroke (low->high) / upstroke (high->low) based on chord index parity
        const isUpstroke = chordBatch.length <= 4 && Math.round(n.timeMs / 250) % 2 === 1;
        chordBatch.sort((a, b) => (isUpstroke ? b.midi - a.midi : a.midi - b.midi));

        const durSec = Math.max(0.08, Math.min(2.4, n.durationMs / (1000 * this.playbackRate)));
        const rollSec = chordBatch.length >= 4 ? 0.011 : 0.008;

        for (let s = 0; s < chordBatch.length; s++) {
          const cn = chordBatch[s];
          const taper = Math.max(0.75, 1 - s * 0.04);
          const vel = Math.round(
            Math.max(18, Math.min(118, cn.velocity * this.masterVolume * 108 * taper))
          );
          try {
            this.rhythmInst.start({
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
      // Add natural +0.18s sustain/release tail so notes ring smoothly like GM Media Player (no staccato chopping)
      const rawDurSec = n.durationMs / (1000 * this.playbackRate);
      const durSec = Math.max(0.24, Math.min(3.5, rawDurSec + 0.18));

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

      const inst =
        n.role === "bass"
          ? this.bassInst
          : n.role === "lead"
          ? this.leadInst
          : n.role === "vocals"
          ? this.vocalInst
          : n.role === "other"
          ? this.pianoInst
          : this.rhythmInst;
      if (!inst) continue;

      const roleGain = n.role === "vocals" ? 0.72 : n.role === "other" ? 0.8 : 1.0;
      const gain = Math.round(
        Math.max(24, Math.min(127, n.velocity * roleGain * 115))
      );
      try {
        inst.start({
          note: n.midi,
          time: when,
          duration: durSec,
          velocity: gain,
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
    // Allow negative startMs so MIDI waits cleanly for MP3 intro offset before Note #1 enters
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
    // Never reset on normal HTMLAudioElement 40-120ms jitter; only on real seek or >350ms drift
    if (!forceSeek && drift <= 350) return;

    try {
      this.rhythmInst?.stop();
      this.leadInst?.stop();
      this.bassInst?.stop();
      this.pianoInst?.stop();
      this.vocalInst?.stop();
    } catch {
      // ignore
    }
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
    try {
      this.rhythmInst?.stop();
      this.leadInst?.stop();
      this.bassInst?.stop();
      this.pianoInst?.stop();
      this.vocalInst?.stop();
    } catch {
      // ignore
    }
  }

  dispose() {
    this.pause();
    this.notes = [];
  }
}
