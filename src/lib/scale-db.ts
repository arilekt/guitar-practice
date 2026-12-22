export type ScaleId =
  | "chromatic-spider"
  | "major-ionian"
  | "minor-pentatonic"
  | "major-pentatonic"
  | "natural-minor"
  | "blues"
  | "dorian"
  | "harmonic-minor";

export interface ScaleDefinition {
  id: ScaleId;
  name: string;
  thaiName: string;
  level: "วอร์มนิ้ว" | "ง่าย" | "พื้นฐาน" | "กลาง";
  defaultKey: string;
  intervals: number[]; // semitones from root
  blueInterval?: number;
  tip: string;
}

export interface ScaleFretNote {
  order: number;
  stringIndex: number; // 0 = 6th (low E) .. 5 = 1st (high e)
  fret: number;
  finger: number; // 0 = open, 1..4
  noteName: string;
  isRoot: boolean;
  isBlueNote: boolean;
}

const CHROMATIC_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const NOTE_ALIAS: Record<string, string> = {
  Db: "C#",
  Eb: "D#",
  Gb: "F#",
  Ab: "G#",
  Bb: "A#",
};
// Standard tuning pitch classes for strings 6(E), 5(A), 4(D), 3(G), 2(B), 1(e)
const OPEN_STRING_PC = [4, 9, 2, 7, 11, 4];

export const SCALE_KEYS = [
  "C",
  "D",
  "E",
  "F",
  "G",
  "A",
  "B",
  "Eb",
  "Bb",
  "F#",
] as const;

export const SCALES: ScaleDefinition[] = [
  {
    id: "chromatic-spider",
    name: "Spider Walk (1-2-3-4)",
    thaiName: "วอร์มนิ้วเรียง 4 เฟรต",
    level: "วอร์มนิ้ว",
    defaultKey: "A",
    intervals: [0, 1, 2, 3],
    tip: "แบบฝึกวอร์มนิ้วอันดับ 1: กดเรียงนิ้ว 1–2–3–4 ทุกสายโดยค้างนิ้วไว้ไม่ยกสูง ฝึกความแข็งแรงและแยกประสาทนิ้วนาง-ก้อย",
  },
  {
    id: "major-ionian",
    name: "Major Scale (Do Re Mi)",
    thaiName: "เมเจอร์สเกล (โด เร มี)",
    level: "ง่าย",
    defaultKey: "C",
    intervals: [0, 2, 4, 5, 7, 9, 11],
    tip: "สเกลหลัก 7 โน้ต (C Major = C D E F G A B) ฝึกคุม 4 เฟรตด้วยระบบ 1 นิ้วต่อ 1 เฟรต เป็นรากฐานของทุกคอร์ดและสเกล",
  },
  {
    id: "minor-pentatonic",
    name: "Minor Pentatonic (Box 1)",
    thaiName: "ไมเนอร์ เพนทาโทนิก",
    level: "ง่าย",
    defaultKey: "A",
    intervals: [0, 3, 5, 7, 10],
    tip: "สเกลโซโล่ยอดฮิตที่สุด มีแค่ 2 โน้ตต่อสาย ใช้ดีดขึ้น-ลงสลับ (Alternate Picking) ช้า ๆ ให้เสียงชัดทุกตัว",
  },
  {
    id: "major-pentatonic",
    name: "Major Pentatonic (Box 1)",
    thaiName: "เมเจอร์ เพนทาโทนิก",
    level: "ง่าย",
    defaultKey: "C",
    intervals: [0, 2, 4, 7, 9],
    tip: "ใช้โซโล่เพลงป๊อป/สตริงไทยโทนสว่าง มี 2 โน้ตต่อสาย รูปนิ้วจำง่ายใกล้เคียง Minor Pentatonic",
  },
  {
    id: "natural-minor",
    name: "Natural Minor (Aeolian)",
    thaiName: "เนเชอรัล ไมเนอร์",
    level: "พื้นฐาน",
    defaultKey: "A",
    intervals: [0, 2, 3, 5, 7, 8, 10],
    tip: "สเกล 7 โน้ตโทนเศร้า/ร็อกไทย เพิ่มโน้ต 2 และ b6 เข้าไปจาก Minor Pentatonic",
  },
  {
    id: "blues",
    name: "Blues Scale",
    thaiName: "บลูส์สเกล",
    level: "พื้นฐาน",
    defaultKey: "A",
    intervals: [0, 3, 5, 6, 7, 10],
    blueInterval: 6,
    tip: "เหมือน Minor Pentatonic แต่เพิ่มโน้ตบลูส์ (สีฟ้า) เพื่อสร้างสีสันตอนโซโล่ร็อกและบลูส์",
  },
  {
    id: "dorian",
    name: "Dorian Mode",
    thaiName: "โดเรียน โหมด",
    level: "กลาง",
    defaultKey: "D",
    intervals: [0, 2, 3, 5, 7, 9, 10],
    tip: "ไมเนอร์ที่สว่างขึ้นเล็กน้อย (โน้ต 6 เป็นเมเจอร์) นิยมใช้ในร็อก/ฟิวชั่น/บลูส์ร็อก",
  },
  {
    id: "harmonic-minor",
    name: "Harmonic Minor",
    thaiName: "ฮาร์โมนิก ไมเนอร์",
    level: "กลาง",
    defaultKey: "A",
    intervals: [0, 2, 3, 5, 7, 8, 11],
    tip: "สเกลไมเนอร์ที่มีโน้ต 7 สูงขึ้นครึ่งเสียง ให้กลิ่นอายคลาสสิกและร็อกเมทัล ฝึกถ่างนิ้วได้ดีมาก",
  },
];

export function getScaleById(id: ScaleId): ScaleDefinition {
  return SCALES.find((s) => s.id === id) ?? SCALES[0];
}

/**
 * Generates an ergonomic 1-position (4-fret span) scale box on frets 0..14
 * ordered from lowest pitch (6th string) to highest pitch (1st string).
 */
export function buildScaleBoxNotes(
  scaleId: ScaleId,
  rootKey: string
): { notes: ScaleFretNote[]; boxStartFret: number; boxEndFret: number } {
  const scale = getScaleById(scaleId);
  const canonicalKey = NOTE_ALIAS[rootKey] ?? rootKey;
  const rootPc = Math.max(0, CHROMATIC_SHARP.indexOf(canonicalKey));
  const rootFretOn6th = (rootPc - OPEN_STRING_PC[0] + 12) % 12; // E=0, F=1, G=3, A=5, B=7, C=8, D=10

  // Special case: Chromatic Spider Walk (1-2-3-4 on every string)
  if (scaleId === "chromatic-spider") {
    const startFret = rootFretOn6th === 0 ? 1 : Math.min(11, rootFretOn6th);
    const notes: ScaleFretNote[] = [];
    let order = 0;
    for (let s = 0; s < 6; s++) {
      for (let offset = 0; offset < 4; offset++) {
        const fret = startFret + offset;
        const pc = (OPEN_STRING_PC[s] + fret) % 12;
        notes.push({
          order: order++,
          stringIndex: s,
          fret,
          finger: offset + 1,
          noteName: CHROMATIC_SHARP[pc],
          isRoot: offset === 0,
          isBlueNote: false,
        });
      }
    }
    return { notes, boxStartFret: startFret, boxEndFret: startFret + 3 };
  }

  const intervalSet = new Set(scale.intervals);
  let boxStartFret: number;

  if (scaleId === "major-pentatonic") {
    boxStartFret = canonicalKey === "G" ? 0 : canonicalKey === "C" ? 5 : Math.max(1, rootFretOn6th - 3);
  } else if (scaleId === "major-ionian") {
    boxStartFret =
      canonicalKey === "C"
        ? 0
        : canonicalKey === "G"
        ? 2
        : Math.max(1, rootFretOn6th - 1);
  } else {
    boxStartFret = rootFretOn6th === 0 ? 0 : rootFretOn6th;
  }

  const boxSpan = scale.intervals.length >= 7 ? 4 : 3;
  const boxEndFret = Math.min(15, boxStartFret + boxSpan);
  const maxNotesPerString =
    scale.intervals.length >= 7 ? 3 : scale.blueInterval !== undefined ? 3 : 2;

  const notes: ScaleFretNote[] = [];
  let order = 0;

  for (let s = 0; s < 6; s++) {
    let addedOnString = 0;
    const minF = boxStartFret === 0 ? 0 : boxStartFret;
    const maxF = Math.min(15, boxEndFret);

    for (let f = minF; f <= maxF; f++) {
      const pc = (OPEN_STRING_PC[s] + f) % 12;
      const interval = (pc - rootPc + 12) % 12;
      if (!intervalSet.has(interval)) continue;
      if (addedOnString >= maxNotesPerString) break;

      const rel = f === 0 ? 0 : f - Math.max(1, boxStartFret) + 1;
      const finger = f === 0 ? 0 : Math.max(1, Math.min(4, rel));

      notes.push({
        order: order++,
        stringIndex: s,
        fret: f,
        finger,
        noteName: CHROMATIC_SHARP[pc],
        isRoot: interval === 0,
        isBlueNote: scale.blueInterval !== undefined && interval === scale.blueInterval,
      });
      addedOnString++;
    }
  }

  return { notes, boxStartFret, boxEndFret };
}
