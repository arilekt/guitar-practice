import type { BandScoreNote, ScorePartRole } from "@/lib/musicxml-parser";

export interface MidiTrackInfo {
  trackId: string;
  name: string;
  role: ScorePartRole;
  program: number;
  isDrum: boolean;
  channels: number[];
  noteCount: number;
}

export interface ParsedMidiScore {
  bpm: number;
  durationMs: number;
  tracks: MidiTrackInfo[];
  notes: BandScoreNote[];
}

function readVarLen(view: DataView, state: { pos: number }, end: number): number {
  let val = 0;
  while (state.pos < end) {
    const b = view.getUint8(state.pos++);
    val = (val << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) break;
  }
  return val;
}

function classifyMidiRole(name: string, program: number, isDrum: boolean): ScorePartRole {
  if (isDrum) return "drums";
  const hay = name.toLowerCase();
  if (hay.includes("drum") || hay.includes("percussion")) return "drums";
  if (hay.includes("bass") || (program >= 32 && program <= 39)) return "bass";
  if (hay.includes("vocal") || hay.includes("voice") || hay.includes("sax") || (program >= 64 && program <= 71)) {
    return "vocals";
  }
  if (hay.includes("rhythm") || hay.includes("acoustic") || (program >= 24 && program <= 27)) {
    return "rhythm";
  }
  if (hay.includes("lead") || hay.includes("solo") || (program >= 28 && program <= 31) || hay.includes("guitar")) {
    return "lead";
  }
  return "other";
}

/**
 * Lightweight zero-dependency Standard MIDI File (.mid) parser.
 * Extracts exact multi-track noteOn/noteOff timings, velocities, tempo map, and per-track metadata
 * directly from Songsterr / Guitar Pro MIDI exports.
 */
export function parseMidiFile(buffer: ArrayBuffer): ParsedMidiScore {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  if (buffer.byteLength < 14) {
    throw new Error("ไฟล์ MIDI ไม่สมบูรณ์");
  }

  const headerTag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (headerTag !== "MThd") {
    throw new Error("ไม่ใช่ไฟล์ Standard MIDI (MThd)");
  }

  const headerLen = view.getUint32(4);
  const numTracks = view.getUint16(10);
  const division = view.getUint16(12);
  if ((division & 0x8000) !== 0 || division <= 0) {
    throw new Error("ไม่รองรับ SMPTE MIDI time division");
  }

  type RawNote = {
    trackId: string;
    startTick: number;
    endTick: number;
    midi: number;
    velocity: number;
    channel: number;
  };

  const tempoEvents: Array<{ tick: number; usPerQuarter: number }> = [
    { tick: 0, usPerQuarter: 500000 }, // 120 BPM default
  ];
  const rawTracks: Array<{
    trackId: string;
    name: string;
    program: number;
    isDrum: boolean;
    notes: RawNote[];
  }> = [];

  const decoder = new TextDecoder("utf-8");
  let pos = 8 + headerLen;

  for (let t = 0; t < numTracks && pos + 8 <= buffer.byteLength; t++) {
    const chunkTag = String.fromCharCode(
      bytes[pos],
      bytes[pos + 1],
      bytes[pos + 2],
      bytes[pos + 3]
    );
    const chunkLen = view.getUint32(pos + 4);
    const chunkStart = pos + 8;
    const chunkEnd = Math.min(buffer.byteLength, chunkStart + chunkLen);
    pos = chunkEnd;

    if (chunkTag !== "MTrk") continue;

    const state = { pos: chunkStart };
    let tick = 0;
    let runningStatus = 0;
    let trackName = `Track ${t + 1}`;
    let program = 25;
    let sawDrumChannel = false;

    const activeNotes = new Map<string, { startTick: number; velocity: number; channel: number }>();
    const trackNotes: RawNote[] = [];
    const trackId = `midi-t${t}`;

    while (state.pos < chunkEnd) {
      const delta = readVarLen(view, state, chunkEnd);
      tick += delta;
      if (state.pos >= chunkEnd) break;

      let status = view.getUint8(state.pos);
      if (status < 0x80) {
        status = runningStatus;
      } else {
        state.pos++;
        if (status < 0xf0) runningStatus = status;
      }

      if (status === 0xff) {
        if (state.pos >= chunkEnd) break;
        const metaType = view.getUint8(state.pos++);
        const metaLen = readVarLen(view, state, chunkEnd);
        const metaEnd = Math.min(chunkEnd, state.pos + metaLen);
        if (metaType === 0x03 && metaLen > 0) {
          const decoded = decoder.decode(bytes.subarray(state.pos, metaEnd)).trim();
          if (decoded) trackName = decoded;
        } else if (metaType === 0x51 && metaLen === 3 && state.pos + 3 <= chunkEnd) {
          const us =
            (view.getUint8(state.pos) << 16) |
            (view.getUint8(state.pos + 1) << 8) |
            view.getUint8(state.pos + 2);
          if (us > 0) tempoEvents.push({ tick, usPerQuarter: us });
        }
        state.pos = metaEnd;
      } else if (status === 0xf0 || status === 0xf7) {
        const syxLen = readVarLen(view, state, chunkEnd);
        state.pos = Math.min(chunkEnd, state.pos + syxLen);
      } else {
        const hi = status & 0xf0;
        const ch = status & 0x0f;
        if (ch === 9) sawDrumChannel = true;

        if (hi === 0xc0) {
          if (state.pos < chunkEnd) program = view.getUint8(state.pos++);
        } else if (hi === 0xd0) {
          if (state.pos < chunkEnd) state.pos++;
        } else if (state.pos + 2 <= chunkEnd) {
          const d1 = view.getUint8(state.pos++);
          const d2 = view.getUint8(state.pos++);
          const noteKey = `${ch}:${d1}`;
          if (hi === 0x90 && d2 > 0) {
            const prev = activeNotes.get(noteKey);
            if (prev) {
              trackNotes.push({
                trackId,
                startTick: prev.startTick,
                endTick: Math.max(prev.startTick + 1, tick),
                midi: d1,
                velocity: prev.velocity,
                channel: ch,
              });
            }
            activeNotes.set(noteKey, { startTick: tick, velocity: d2 / 127, channel: ch });
          } else if (hi === 0x80 || (hi === 0x90 && d2 === 0)) {
            const prev = activeNotes.get(noteKey);
            if (prev) {
              activeNotes.delete(noteKey);
              trackNotes.push({
                trackId,
                startTick: prev.startTick,
                endTick: Math.max(prev.startTick + 1, tick),
                midi: d1,
                velocity: prev.velocity,
                channel: ch,
              });
            }
          }
        } else {
          break;
        }
      }
    }

    // Flush any dangling notes at track end
    for (const [key, prev] of activeNotes.entries()) {
      const midi = parseInt(key.split(":")[1], 10);
      trackNotes.push({
        trackId,
        startTick: prev.startTick,
        endTick: Math.max(prev.startTick + division / 2, tick),
        midi,
        velocity: prev.velocity,
        channel: prev.channel,
      });
    }

    if (trackNotes.length > 0) {
      rawTracks.push({
        trackId,
        name: trackName.replace(/\s*\(retranscribed\)\s*/gi, "").trim() || trackName,
        program,
        isDrum: sawDrumChannel,
        notes: trackNotes,
      });
    }
  }

  // Sort & deduplicate tempo map by tick
  tempoEvents.sort((a, b) => a.tick - b.tick);
  const tempoMap: Array<{ tick: number; usPerQuarter: number; startMs: number }> = [];
  for (const te of tempoEvents) {
    if (tempoMap.length > 0 && tempoMap[tempoMap.length - 1].tick === te.tick) {
      tempoMap[tempoMap.length - 1].usPerQuarter = te.usPerQuarter;
    } else {
      const prev = tempoMap[tempoMap.length - 1];
      const startMs = prev
        ? prev.startMs + ((te.tick - prev.tick) / division) * (prev.usPerQuarter / 1000)
        : 0;
      tempoMap.push({ tick: te.tick, usPerQuarter: te.usPerQuarter, startMs });
    }
  }

  const tickToMs = (tk: number): number => {
    let seg = tempoMap[0];
    for (let i = 1; i < tempoMap.length; i++) {
      if (tempoMap[i].tick <= tk) seg = tempoMap[i];
      else break;
    }
    return seg.startMs + ((tk - seg.tick) / division) * (seg.usPerQuarter / 1000);
  };

  const initialBpm = Math.round(60000000 / (tempoMap[0]?.usPerQuarter ?? 500000));
  const tracks: MidiTrackInfo[] = [];
  const notes: BandScoreNote[] = [];
  let maxMs = 0;

  for (const rt of rawTracks) {
    const role = classifyMidiRole(rt.name, rt.program, rt.isDrum);
    const chSet = new Set<number>();
    for (const rn of rt.notes) chSet.add(rn.channel);
    tracks.push({
      trackId: rt.trackId,
      name: rt.name,
      role,
      program: rt.program,
      isDrum: rt.isDrum,
      channels: Array.from(chSet),
      noteCount: rt.notes.length,
    });

    for (const rn of rt.notes) {
      const timeMs = Math.round(tickToMs(rn.startTick));
      const endMs = Math.round(tickToMs(rn.endTick));
      const durationMs = Math.max(40, endMs - timeMs);
      if (endMs > maxMs) maxMs = endMs;
      notes.push({
        timeMs,
        durationMs,
        midi: rn.midi,
        velocity: rn.velocity,
        role,
        program: rt.program,
        trackId: rt.trackId,
        isMuted: false,
      });
    }
  }

  notes.sort((a, b) => a.timeMs - b.timeMs);

  return {
    bpm: Math.max(40, Math.min(240, initialBpm)),
    durationMs: Math.round(maxMs),
    tracks,
    notes,
  };
}
