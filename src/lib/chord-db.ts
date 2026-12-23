export interface BarreDef {
  fret: number;
  fromString: number; // 0 = 6th (low E), 5 = 1st (high E)
  toString: number;
  finger: number;
}

export interface ChordDefinition {
  name: string;
  /** 6 strings: index 0 = 6th string (low E), index 5 = 1st string (high E). -1 = mute (X), 0 = open (O), >0 = fret */
  frets: [number, number, number, number, number, number];
  /** 6 strings: 0 = none/open/mute, 1=Index, 2=Middle, 3=Ring, 4=Pinky */
  fingers: [number, number, number, number, number, number];
  baseFret: number;
  barres?: BarreDef[];
  tips: string[];
}

export interface FingerPosition {
  finger: number;
  stringIndex: number; // 0..5
  fret: number;
  isBarre?: boolean;
}

export const CHORD_DB: Record<string, ChordDefinition> = {
  C: {
    name: "C",
    frets: [-1, 3, 2, 0, 1, 0],
    fingers: [0, 3, 2, 0, 1, 0],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) กดสาย 2 เฟรต 1 ตั้งนิ้วให้โค้งไม่โดนสาย 1",
      "นิ้วกลาง (2) กดสาย 4 เฟรต 2",
      "นิ้วนาง (3) กดสาย 5 เฟรต 3 และงดดีดสาย 6",
    ],
  },
  Cmaj7: {
    name: "Cmaj7",
    frets: [-1, 3, 2, 0, 0, 0],
    fingers: [0, 3, 2, 0, 0, 0],
    baseFret: 1,
    tips: [
      "นิ้วกลาง (2) กดสาย 4 เฟรต 2",
      "นิ้วนาง (3) กดสาย 5 เฟรต 3 ปล่อยสาย 1-3 เปิด",
    ],
  },
  Cadd9: {
    name: "Cadd9",
    frets: [-1, 3, 2, 0, 3, 3],
    fingers: [0, 2, 1, 0, 3, 4],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) กดสาย 4 เฟรต 2, นิ้วกลาง (2) กดสาย 5 เฟรต 3",
      "นิ้วนาง (3) และนิ้วก้อย (4) ค้างไว้สาย 2-1 เฟรต 3 (เปลี่ยนจาก G ได้ทันที)",
    ],
  },
  C7: {
    name: "C7",
    frets: [-1, 3, 2, 3, 1, 0],
    fingers: [0, 3, 2, 4, 1, 0],
    baseFret: 1,
    tips: [
      "จับรูป C ปกติ แล้วเพิ่มนิ้วก้อย (4) ที่สาย 3 เฟรต 3",
    ],
  },
  Cm: {
    name: "Cm",
    frets: [-1, 3, 5, 5, 4, 3],
    fingers: [0, 1, 3, 4, 2, 1],
    baseFret: 3,
    barres: [{ fret: 3, fromString: 1, toString: 5, finger: 1 }],
    tips: [
      "ทาบนิ้วชี้ (1) เฟรต 3 ตั้งแต่สาย 5 ถึงสาย 1",
      "วางรูป Am ด้วยนิ้วกลาง (2) สาย 2 เฟรต 4, นิ้วนาง (3) สาย 4 เฟรต 5, นิ้วก้อย (4) สาย 3 เฟรต 5",
    ],
  },
  "C#m": {
    name: "C#m",
    frets: [-1, 4, 6, 6, 5, 4],
    fingers: [0, 1, 3, 4, 2, 1],
    baseFret: 4,
    barres: [{ fret: 4, fromString: 1, toString: 5, finger: 1 }],
    tips: [
      "ทาบนิ้วชี้ (1) เฟรต 4 ตั้งแต่สาย 5 ถึงสาย 1",
      "นิ้วกลาง (2) สาย 2 เฟรต 5, นิ้วนาง (3) สาย 4 เฟรต 6, นิ้วก้อย (4) สาย 3 เฟรต 6",
    ],
  },
  D: {
    name: "D",
    frets: [-1, -1, 0, 2, 3, 2],
    fingers: [0, 0, 0, 1, 3, 2],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) สาย 3 เฟรต 2, นิ้วกลาง (2) สาย 1 เฟรต 2",
      "นิ้วนาง (3) สาย 2 เฟรต 3 ดีดตั้งแต่สาย 4 ลงมา",
    ],
  },
  Dm: {
    name: "Dm",
    frets: [-1, -1, 0, 2, 3, 1],
    fingers: [0, 0, 0, 2, 3, 1],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) สาย 1 เฟรต 1, นิ้วกลาง (2) สาย 3 เฟรต 2",
      "นิ้วนาง (3) สาย 2 เฟรต 3 ดีดตั้งแต่สาย 4 ลงมา",
    ],
  },
  Dm7: {
    name: "Dm7",
    frets: [-1, -1, 0, 2, 1, 1],
    fingers: [0, 0, 0, 2, 1, 1],
    baseFret: 1,
    barres: [{ fret: 1, fromString: 4, toString: 5, finger: 1 }],
    tips: [
      "ทาบนิ้วชี้ (1) กดสาย 2 และ 1 พร้อมกันที่เฟรต 1",
      "นิ้วกลาง (2) กดสาย 3 เฟรต 2",
    ],
  },
  D7: {
    name: "D7",
    frets: [-1, -1, 0, 2, 1, 2],
    fingers: [0, 0, 0, 2, 1, 3],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) สาย 2 เฟรต 1, นิ้วกลาง (2) สาย 3 เฟรต 2, นิ้วนาง (3) สาย 1 เฟรต 2",
    ],
  },
  Dmaj7: {
    name: "Dmaj7",
    frets: [-1, -1, 0, 2, 2, 2],
    fingers: [0, 0, 0, 1, 1, 1],
    baseFret: 1,
    barres: [{ fret: 2, fromString: 3, toString: 5, finger: 1 }],
    tips: [
      "ทาบนิ้วชี้ (1) กดสาย 3-2-1 ที่เฟรต 2 ดีดตั้งแต่สาย 4 ลงมา",
    ],
  },
  Dsus4: {
    name: "Dsus4",
    frets: [-1, -1, 0, 2, 3, 3],
    fingers: [0, 0, 0, 1, 3, 4],
    baseFret: 1,
    tips: [
      "จับรูป D แล้ววางนิ้วก้อย (4) เพิ่มที่สาย 1 เฟรต 3",
    ],
  },
  Dsus2: {
    name: "Dsus2",
    frets: [-1, -1, 0, 2, 3, 0],
    fingers: [0, 0, 0, 1, 3, 0],
    baseFret: 1,
    tips: [
      "จับรูป D แล้วยกนิ้วกลางออกจากสาย 1 ปล่อยเป็นสายเปิด",
    ],
  },
  E: {
    name: "E",
    frets: [0, 2, 2, 1, 0, 0],
    fingers: [0, 2, 3, 1, 0, 0],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) สาย 3 เฟรต 1",
      "นิ้วกลาง (2) สาย 5 เฟรต 2, นิ้วนาง (3) สาย 4 เฟรต 2 ดีดครบทั้ง 6 สาย",
    ],
  },
  Em: {
    name: "Em",
    frets: [0, 2, 2, 0, 0, 0],
    fingers: [0, 2, 3, 0, 0, 0],
    baseFret: 1,
    tips: [
      "นิ้วกลาง (2) สาย 5 เฟรต 2, นิ้วนาง (3) สาย 4 เฟรต 2",
      "ปล่อยสายอื่นเปิดทั้งหมด ดีดครบ 6 สาย",
    ],
  },
  Em7: {
    name: "Em7",
    frets: [0, 2, 2, 0, 3, 3],
    fingers: [0, 1, 2, 0, 3, 4],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) สาย 5 เฟรต 2, นิ้วกลาง (2) สาย 4 เฟรต 2",
      "ค้างนิ้วนาง (3) และนิ้วก้อย (4) ที่สาย 2-1 เฟรต 3",
    ],
  },
  E7: {
    name: "E7",
    frets: [0, 2, 0, 1, 0, 0],
    fingers: [0, 2, 0, 1, 0, 0],
    baseFret: 1,
    tips: [
      "จับรูป E แล้วยกนิ้วนางออกจากสาย 4",
    ],
  },
  F: {
    name: "F",
    frets: [1, 3, 3, 2, 1, 1],
    fingers: [1, 3, 4, 2, 1, 1],
    baseFret: 1,
    barres: [{ fret: 1, fromString: 0, toString: 5, finger: 1 }],
    tips: [
      "ทาบนิ้วชี้ (1) เฟรต 1 เอียงสันนิ้วเล็กน้อยเพื่อลดแรงกด",
      "นิ้วกลาง (2) สาย 3 เฟรต 2, นิ้วนาง (3) สาย 5 เฟรต 3, นิ้วก้อย (4) สาย 4 เฟรต 3",
    ],
  },
  Fmaj7: {
    name: "Fmaj7",
    frets: [-1, -1, 3, 2, 1, 0],
    fingers: [0, 0, 3, 2, 1, 0],
    baseFret: 1,
    tips: [
      "คอร์ด F แบบไม่ต้องทาบ: นิ้วชี้ (1) สาย 2 เฟรต 1, นิ้วกลาง (2) สาย 3 เฟรต 2, นิ้วนาง (3) สาย 4 เฟรต 3",
    ],
  },
  Fm: {
    name: "Fm",
    frets: [1, 3, 3, 1, 1, 1],
    fingers: [1, 3, 4, 1, 1, 1],
    baseFret: 1,
    barres: [{ fret: 1, fromString: 0, toString: 5, finger: 1 }],
    tips: [
      "ทาบนิ้วชี้ (1) เฟรต 1 (ใช้นิ้วกลางช่วยกดเสริมได้), นิ้วนาง (3) สาย 5 เฟรต 3, นิ้วก้อย (4) สาย 4 เฟรต 3",
    ],
  },
  "F#m": {
    name: "F#m",
    frets: [2, 4, 4, 2, 2, 2],
    fingers: [1, 3, 4, 1, 1, 1],
    baseFret: 2,
    barres: [{ fret: 2, fromString: 0, toString: 5, finger: 1 }],
    tips: [
      "ทาบนิ้วชี้ (1) เฟรต 2 ทั้ง 6 สาย",
      "นิ้วนาง (3) สาย 5 เฟรต 4, นิ้วก้อย (4) สาย 4 เฟรต 4",
    ],
  },
  G: {
    name: "G",
    frets: [3, 2, 0, 0, 0, 3],
    fingers: [2, 1, 0, 0, 0, 3],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) สาย 5 เฟรต 2",
      "นิ้วกลาง (2) สาย 6 เฟรต 3, นิ้วนาง (3) สาย 1 เฟรต 3",
    ],
  },
  G7: {
    name: "G7",
    frets: [3, 2, 0, 0, 0, 1],
    fingers: [3, 2, 0, 0, 0, 1],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) สาย 1 เฟรต 1, นิ้วกลาง (2) สาย 5 เฟรต 2, นิ้วนาง (3) สาย 6 เฟรต 3",
    ],
  },
  Gm: {
    name: "Gm",
    frets: [3, 5, 5, 3, 3, 3],
    fingers: [1, 3, 4, 1, 1, 1],
    baseFret: 3,
    barres: [{ fret: 3, fromString: 0, toString: 5, finger: 1 }],
    tips: [
      "ทาบนิ้วชี้ (1) เฟรต 3 ทั้ง 6 สาย, นิ้วนาง (3) สาย 5 เฟรต 5, นิ้วก้อย (4) สาย 4 เฟรต 5",
    ],
  },
  "G#m": {
    name: "G#m",
    frets: [4, 6, 6, 4, 4, 4],
    fingers: [1, 3, 4, 1, 1, 1],
    baseFret: 4,
    barres: [{ fret: 4, fromString: 0, toString: 5, finger: 1 }],
    tips: [
      "ทาบนิ้วชี้ (1) เฟรต 4 ทั้ง 6 สาย, นิ้วนาง (3) สาย 5 เฟรต 6, นิ้วก้อย (4) สาย 4 เฟรต 6",
    ],
  },
  A: {
    name: "A",
    frets: [-1, 0, 2, 2, 2, 0],
    fingers: [0, 0, 1, 2, 3, 0],
    baseFret: 1,
    tips: [
      "เรียงนิ้วชี้ (1) สาย 4, นิ้วกลาง (2) สาย 3, นิ้วนาง (3) สาย 2 ที่เฟรต 2",
      "ดีดตั้งแต่สาย 5 ลงมา",
    ],
  },
  Am: {
    name: "Am",
    frets: [-1, 0, 2, 2, 1, 0],
    fingers: [0, 0, 2, 3, 1, 0],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) สาย 2 เฟรต 1 (Anchor finger เดียวกับคอร์ด C)",
      "นิ้วกลาง (2) สาย 4 เฟรต 2, นิ้วนาง (3) สาย 3 เฟรต 2",
    ],
  },
  Am7: {
    name: "Am7",
    frets: [-1, 0, 2, 0, 1, 0],
    fingers: [0, 0, 2, 0, 1, 0],
    baseFret: 1,
    tips: [
      "จับรูป Am แล้วยกนิ้วนางออกจากสาย 3 ปล่อยเปิด",
    ],
  },
  A7: {
    name: "A7",
    frets: [-1, 0, 2, 0, 2, 0],
    fingers: [0, 0, 2, 0, 3, 0],
    baseFret: 1,
    tips: [
      "นิ้วกลาง (2) สาย 4 เฟรต 2, นิ้วนาง (3) สาย 2 เฟรต 2 ปล่อยสาย 3 เปิด",
    ],
  },
  Asus2: {
    name: "Asus2",
    frets: [-1, 0, 2, 2, 0, 0],
    fingers: [0, 0, 1, 2, 0, 0],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) สาย 4 เฟรต 2, นิ้วกลาง (2) สาย 3 เฟรต 2 ปล่อยสาย 1-2 เปิด",
    ],
  },
  Asus4: {
    name: "Asus4",
    frets: [-1, 0, 2, 2, 3, 0],
    fingers: [0, 0, 1, 2, 3, 0],
    baseFret: 1,
    tips: [
      "จับรูป A แล้วเลื่อนนิ้วนาง (3) ไปสาย 2 เฟรต 3",
    ],
  },
  B: {
    name: "B",
    frets: [-1, 2, 4, 4, 4, 2],
    fingers: [0, 1, 2, 3, 4, 1],
    baseFret: 2,
    barres: [{ fret: 2, fromString: 1, toString: 5, finger: 1 }],
    tips: [
      "ทาบนิ้วชี้ (1) เฟรต 2 ตั้งแต่สาย 5 ถึงสาย 1",
      "นิ้วกลาง-นาง-ก้อย (2,3,4) เรียงสาย 4-3-2 เฟรต 4",
    ],
  },
  Bm: {
    name: "Bm",
    frets: [-1, 2, 4, 4, 3, 2],
    fingers: [0, 1, 3, 4, 2, 1],
    baseFret: 2,
    barres: [{ fret: 2, fromString: 1, toString: 5, finger: 1 }],
    tips: [
      "ทาบนิ้วชี้ (1) เฟรต 2 ตั้งแต่สาย 5 ถึงสาย 1",
      "นิ้วกลาง (2) สาย 2 เฟรต 3, นิ้วนาง (3) สาย 4 เฟรต 4, นิ้วก้อย (4) สาย 3 เฟรต 4",
    ],
  },
  Bm7: {
    name: "Bm7",
    frets: [-1, 2, 0, 2, 0, 2],
    fingers: [0, 1, 0, 2, 0, 3],
    baseFret: 1,
    tips: [
      "Bm7 แบบไม่ต้องทาบ: นิ้วชี้ (1) สาย 5, นิ้วกลาง (2) สาย 3, นิ้วนาง (3) สาย 1 ที่เฟรต 2",
    ],
  },
  B7: {
    name: "B7",
    frets: [-1, 2, 1, 2, 0, 2],
    fingers: [0, 2, 1, 3, 0, 4],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) สาย 4 เฟรต 1, นิ้วกลาง (2) สาย 5 เฟรต 2, นิ้วนาง (3) สาย 3 เฟรต 2, นิ้วก้อย (4) สาย 1 เฟรต 2",
    ],
  },
  Bb: {
    name: "Bb",
    frets: [-1, 1, 3, 3, 3, 1],
    fingers: [0, 1, 2, 3, 4, 1],
    baseFret: 1,
    barres: [{ fret: 1, fromString: 1, toString: 5, finger: 1 }],
    tips: [
      "ทาบนิ้วชี้ (1) เฟรต 1 ตั้งแต่สาย 5 ถึงสาย 1",
      "นิ้วกลาง-นาง-ก้อย (2,3,4) กดสาย 4-3-2 เฟรต 3",
    ],
  },
  Eb: {
    name: "Eb",
    frets: [-1, -1, 1, 3, 4, 3],
    fingers: [0, 0, 1, 2, 4, 3],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) สาย 4 เฟรต 1, นิ้วกลาง (2) สาย 3 เฟรต 3, นิ้วนาง (3) สาย 1 เฟรต 3, นิ้วก้อย (4) สาย 2 เฟรต 4",
    ],
  },
  Ab: {
    name: "Ab",
    frets: [4, 6, 6, 5, 4, 4],
    fingers: [1, 3, 4, 2, 1, 1],
    baseFret: 4,
    barres: [{ fret: 4, fromString: 0, toString: 5, finger: 1 }],
    tips: [
      "ทาบนิ้วชี้ (1) เฟรต 4 ทั้ง 6 สาย แล้ววางรูป E ด้วยนิ้ว 2-3-4",
    ],
  },
  "G/B": {
    name: "G/B",
    frets: [-1, 2, 0, 0, 3, 3],
    fingers: [0, 1, 0, 0, 3, 4],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) กดเบส B ที่สาย 5 เฟรต 2, นิ้วนาง (3) และก้อย (4) สาย 2-1 เฟรต 3",
    ],
  },
  "D/F#": {
    name: "D/F#",
    frets: [2, 0, 0, 2, 3, 2],
    fingers: [1, 0, 0, 2, 4, 3],
    baseFret: 1,
    tips: [
      "นิ้วชี้ (1) กดเบส F# ที่สาย 6 เฟรต 2 (หรือใช้นิ้วโป้งโอบ) แล้วจับรูป D",
    ],
  },
  "C/G": {
    name: "C/G",
    frets: [3, 3, 2, 0, 1, 0],
    fingers: [3, 4, 2, 0, 1, 0],
    baseFret: 1,
    tips: [
      "จับ C แล้วเพิ่มเบส G ด้วยนิ้วนาง (3) สาย 6 เฟรต 3, นิ้วก้อย (4) สาย 5 เฟรต 3",
    ],
  },
};

const SHARP_NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_TO_SHARP: Record<string, string> = {
  Db: "C#",
  Eb: "D#",
  Gb: "F#",
  Ab: "G#",
  Bb: "A#",
};
const SHARP_TO_COMMON: Record<string, string> = {
  "D#": "Eb",
  "G#": "Ab",
  "A#": "Bb",
};

export function transposeNote(note: string, semitones: number): string {
  if (semitones === 0) return note;
  const normalized = FLAT_TO_SHARP[note] ?? note;
  const idx = SHARP_NOTES.indexOf(normalized);
  if (idx === -1) return note;
  const targetIdx = ((idx + semitones) % 12 + 12) % 12;
  const raw = SHARP_NOTES[targetIdx];
  return SHARP_TO_COMMON[raw] ?? raw;
}

export function transposeChord(chordName: string, semitones: number): string {
  if (!semitones) return chordName;
  const match = chordName.match(/^([A-G][#b]?)(.*?)(?:\/([A-G][#b]?))?$/);
  if (!match) return chordName;
  const [, root, quality, bass] = match;
  const nextRoot = transposeNote(root, semitones);
  const nextBass = bass ? `/${transposeNote(bass, semitones)}` : "";
  return `${nextRoot}${quality}${nextBass}`;
}

/**
 * Simplifies extended/slash guitar chords for beginner practice (Songsterr Chords-mode style):
 * e.g. "D7" -> "D", "Asus2" -> "A", "F#m7" -> "F#m", "Cmaj7" -> "C", "Am/E" -> "Am".
 */
export function simplifyChordName(chordName: string): string {
  const clean = chordName.trim();
  const base = clean.split("/")[0];
  const m = base.match(/^([A-G][#b]?)(.*)$/);
  if (!m) return clean;
  const root = m[1];
  const rest = m[2];
  const isMinor = /^m(?!aj)/i.test(rest) || /^min/i.test(rest);
  return isMinor ? `${root}m` : root;
}

export function getChordDefinition(chordName: string): ChordDefinition {
  const trimmed = chordName.trim();
  if (CHORD_DB[trimmed]) {
    return CHORD_DB[trimmed];
  }

  // Try stripping bass note if slash chord not explicitly mapped
  if (trimmed.includes("/")) {
    const base = trimmed.split("/")[0];
    if (CHORD_DB[base]) {
      return { ...CHORD_DB[base], name: trimmed };
    }
  }

  // Try enharmonic equivalent (e.g., Db -> C#, A# -> Bb)
  const match = trimmed.match(/^([A-G][#b]?)(.*)$/);
  if (match) {
    const [, root, quality] = match;
    const altRoot = FLAT_TO_SHARP[root] ?? SHARP_TO_COMMON[root];
    if (altRoot && CHORD_DB[`${altRoot}${quality}`]) {
      return { ...CHORD_DB[`${altRoot}${quality}`], name: trimmed };
    }
    // Fallback to simple major/minor root
    if (quality.startsWith("m") && !quality.startsWith("maj") && CHORD_DB[`${root}m`]) {
      return { ...CHORD_DB[`${root}m`], name: trimmed };
    }
    if (CHORD_DB[root]) {
      return { ...CHORD_DB[root], name: trimmed };
    }
  }

  return {
    name: trimmed,
    frets: [-1, 0, 0, 0, 0, 0],
    fingers: [0, 0, 0, 0, 0, 0],
    baseFret: 1,
    tips: ["ยังไม่มีผังคอร์ดนี้ในฐานข้อมูล — แสดงสายเปิดชั่วคราว"],
  };
}

/**
 * Returns a list of finger dots (1..4) for a chord, useful for Framer Motion layoutId transitions.
 */
export function getChordFingerPositions(chord: ChordDefinition): FingerPosition[] {
  const positions: FingerPosition[] = [];
  const barreFingers = new Set(chord.barres?.map((b) => b.finger) ?? []);

  for (let s = 0; s < 6; s++) {
    const fret = chord.frets[s];
    const finger = chord.fingers[s];
    if (fret > 0 && finger > 0) {
      positions.push({
        finger,
        stringIndex: s,
        fret,
        isBarre: barreFingers.has(finger),
      });
    }
  }
  return positions;
}

/**
 * Finds anchor fingers: fingers that stay on the exact same string and fret between two chords.
 */
export function findAnchorFingers(
  fromChord: ChordDefinition | null,
  toChord: ChordDefinition | null
): Set<string> {
  const anchors = new Set<string>();
  if (!fromChord || !toChord) return anchors;

  for (let s = 0; s < 6; s++) {
    if (
      fromChord.frets[s] > 0 &&
      fromChord.frets[s] === toChord.frets[s] &&
      fromChord.fingers[s] > 0 &&
      fromChord.fingers[s] === toChord.fingers[s]
    ) {
      anchors.add(`${s}-${fromChord.frets[s]}-${fromChord.fingers[s]}`);
    }
  }
  return anchors;
}
