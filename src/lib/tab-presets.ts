import type { TabEvent } from "@/types/studio";

/**
 * Transcribed Lead / Solo TAB track for "แพ้ทาง — Labanoon" (Intro Bars 1-8 & Interlude Bars 29-32)
 * Based on the uploaded 96-97 BPM TAB sheet.
 * stringIndex: 0 = 6th (E), 1 = 5th (A), 2 = 4th (D), 3 = 3rd (G), 4 = 2nd (B), 5 = 1st (e)
 */
export function buildPaeTangSoloTrack(bpm = 97): TabEvent[] {
  const eighthMs = (60000 / Math.max(40, bpm)) / 2; // ~309ms per 8th note at 97 BPM
  const events: TabEvent[] = [];
  let seq = 0;

  const pushNotes = (
    startMs: number,
    section: string,
    steps: Array<{ stepOffset: number; notes: Array<[number, number, ("/" | "\\" | "h" | "p")?]> }>
  ) => {
    for (const s of steps) {
      events.push({
        id: `tab-${seq++}`,
        timestampMs: Math.round(startMs + s.stepOffset * eighthMs),
        section,
        notes: s.notes.map(([stringIndex, fret, technique]) => ({
          stringIndex,
          fret,
          technique,
        })),
      });
    }
  };

  // Intro Bars 1-4 (0..16 eighths -> ~0s..9.9s)
  pushNotes(0, "Intro Solo", [
    // Bar 1 (A high voicing: 5:0, 4:7, 3:9, 2:10 -> melody 2:12)
    { stepOffset: 0, notes: [[1, 0], [2, 7], [3, 9], [4, 10]] },
    { stepOffset: 6, notes: [[4, 12, "/"]] },
    // Bar 2 (E high voicing: 6:0, 4:9, 3:9, 2:9 -> melody 2:12)
    { stepOffset: 8, notes: [[0, 0], [2, 9], [3, 9], [4, 9]] },
    { stepOffset: 14, notes: [[4, 12, "/"]] },
    // Bar 3 (F#m/D voicing: 4:4, 3:6, 2:7 -> 1:10)
    { stepOffset: 16, notes: [[2, 4], [3, 6], [4, 7]] },
    { stepOffset: 22, notes: [[5, 10]] },
    // Bar 4 (Iconic descending turnaround: 1:10 -> 1:9 -> 1:9 -> 2:12 -> 2:12 -> 2:10 -> 2:9)
    { stepOffset: 24, notes: [[1, 0], [4, 10], [5, 10]] },
    { stepOffset: 25, notes: [[5, 9]] },
    { stepOffset: 26, notes: [[5, 9]] },
    { stepOffset: 27, notes: [[4, 12]] },
    { stepOffset: 28, notes: [[4, 12]] },
    { stepOffset: 29, notes: [[4, 10]] },
    { stepOffset: 30, notes: [[4, 9]] },
  ]);

  // Intro Bars 5-8 (Main Lead Riff — repeats at Interlude too)
  const mainLeadRiff: Array<{
    stepOffset: number;
    notes: Array<[number, number, ("/" | "\\" | "h" | "p")?]>;
  }> = [
    // Bar 5 (A): 2:10, 3:11, 2:12, 3:11, 3:9, 2:14
    { stepOffset: 0, notes: [[1, 0], [4, 10]] },
    { stepOffset: 1, notes: [[3, 11]] },
    { stepOffset: 3, notes: [[1, 0], [4, 12]] },
    { stepOffset: 4, notes: [[3, 11]] },
    { stepOffset: 5, notes: [[3, 9]] },
    { stepOffset: 6, notes: [[4, 14, "/"]] },
    // Bar 6 (E): 2:9, 3:9, 2:10, 3:9, 3:9, 2:12
    { stepOffset: 8, notes: [[0, 0], [4, 9]] },
    { stepOffset: 9, notes: [[3, 9]] },
    { stepOffset: 11, notes: [[0, 0], [4, 10]] },
    { stepOffset: 12, notes: [[3, 9]] },
    { stepOffset: 13, notes: [[3, 9]] },
    { stepOffset: 14, notes: [[4, 12]] },
    // Bar 7 (F#m): 3:11, 4:11, 2:9, 4:11, 3:11, 2:10, 1:10
    { stepOffset: 16, notes: [[1, 9], [3, 11]] },
    { stepOffset: 17, notes: [[2, 11]] },
    { stepOffset: 19, notes: [[1, 9], [4, 9]] },
    { stepOffset: 20, notes: [[2, 11]] },
    { stepOffset: 21, notes: [[3, 11]] },
    { stepOffset: 22, notes: [[4, 10]] },
    { stepOffset: 23, notes: [[5, 10]] },
    // Bar 8 (D turnaround): 1:10 -> 1:9 -> 1:9 -> 2:12 -> 2:12 -> 2:10 -> 2:9
    { stepOffset: 24, notes: [[1, 0], [5, 10]] },
    { stepOffset: 25, notes: [[5, 9]] },
    { stepOffset: 26, notes: [[5, 9]] },
    { stepOffset: 27, notes: [[4, 12]] },
    { stepOffset: 28, notes: [[4, 12]] },
    { stepOffset: 29, notes: [[4, 10]] },
    { stepOffset: 30, notes: [[4, 9]] },
  ];

  // Bar 5-8 (Intro Lead Riff — starts at 0:10.9 in pae-tang.mp3)
  pushNotes(10900, "Intro Riff", mainLeadRiff);

  // Interlude Solo after Chorus 1 (starts at 1:08.9 = 68900ms in pae-tang.mp3)
  pushNotes(68900, "Interlude Solo", mainLeadRiff);

  return events;
}

export function getSoloTrackForSong(title: string, bpm: number): TabEvent[] {
  if (title.includes("แพ้ทาง")) {
    return buildPaeTangSoloTrack(bpm);
  }
  return [];
}
