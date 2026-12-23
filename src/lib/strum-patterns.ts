import type { StrumPatternId } from "@/types/studio";

export type StrumStroke = "D" | "U" | "M" | "-"; // Down (5-6 str), Up (3-4 treble str), Mute/Chuck (×), Rest (•)

export interface StrumPattern {
  id: StrumPatternId;
  label: string;
  description: string;
  /** 8 eighth-note steps per 4/4 measure: 1, &, 2, &, 3, &, 4, & */
  steps: [
    StrumStroke,
    StrumStroke,
    StrumStroke,
    StrumStroke,
    StrumStroke,
    StrumStroke,
    StrumStroke,
    StrumStroke
  ];
}

export const STRUM_PATTERNS: Record<StrumPatternId, StrumPattern> = {
  pop: {
    id: "pop",
    label: "Pop ไทย (ลง ลง ขึ้น ขึ้น ลง)",
    description: "↓  •  ↓  ↑  •  ↑  ↓  •",
    steps: ["D", "-", "D", "U", "-", "U", "D", "-"],
  },
  island: {
    id: "island",
    label: "Island / ครอบจักรวาล (ลง ลง ขึ้น ขึ้น ลง ขึ้น)",
    description: "↓  •  ↓  ↑  •  ↑  ↓  ↑",
    steps: ["D", "-", "D", "U", "-", "U", "D", "U"],
  },
  rock: {
    id: "rock",
    label: "Driving Rock (ร็อกฮุค)",
    description: "↓  ↓  ×  ↑  ↓  ↓  ×  ↑",
    steps: ["D", "D", "M", "U", "D", "D", "M", "U"],
  },
  chuck: {
    id: "chuck",
    label: "ตบหยุด / ซมซาน (ลง ขึ้น ตบ ขึ้น)",
    description: "↓  ↑  ×  ↑  ↓  ↑  ×  ↑",
    steps: ["D", "U", "M", "U", "D", "U", "M", "U"],
  },
  staccato: {
    id: "staccato",
    label: "ร็อกตบสั้น + เว้น (Verse)",
    description: "↓  ↓  ×  •  ↓  ↓  ×  •",
    steps: ["D", "D", "M", "-", "D", "D", "M", "-"],
  },
  ballad: {
    id: "ballad",
    label: "Slow Ballad (เพลงช้า)",
    description: "↓  •  ↓  •  ↓  ↑  ↓  ↑",
    steps: ["D", "-", "D", "-", "D", "U", "D", "U"],
  },
  folk: {
    id: "folk",
    label: "เพื่อชีวิต / Folk (ลง ลง ขึ้น วน)",
    description: "↓  •  ↓  ↑  ↓  •  ↓  ↑",
    steps: ["D", "-", "D", "U", "D", "-", "D", "U"],
  },
  reggae: {
    id: "reggae",
    label: "Reggae / Ska (ปัดขึ้นจังหวะยก)",
    description: "•  ↑  •  ↑  •  ↑  •  ↑",
    steps: ["-", "U", "-", "U", "-", "U", "-", "U"],
  },
  down4: {
    id: "down4",
    label: "4 จังหวะลงล้วน (มือใหม่)",
    description: "↓  •  ↓  •  ↓  •  ↓  •",
    steps: ["D", "-", "D", "-", "D", "-", "D", "-"],
  },
  single: {
    id: "single",
    label: "ดีดลงทีเดียว (Intro / ปล่อยค้าง)",
    description: "↓  •  •  •  •  •  •  •",
    steps: ["D", "-", "-", "-", "-", "-", "-", "-"],
  },
  fingerpick: {
    id: "fingerpick",
    label: "ตีต่อเนื่อง 8 จังหวะ (Driving 8th)",
    description: "↓  ↑  ↓  ↑  ↓  ↑  ↓  ↑",
    steps: ["D", "U", "D", "U", "D", "U", "D", "U"],
  },
  groove: {
    id: "groove",
    label: "ลง ลง ขึ้น (วน 5-6 / ปัด 3-4 สาย)",
    description: "↓  •  ↓  ↑  •  ↓  ↓  ↑",
    steps: ["D", "-", "D", "U", "-", "D", "D", "U"],
  },
  pop_chuck: {
    id: "pop_chuck",
    label: "Thai Pop-Rock ตบสาย (แพ้ทาง)",
    description: "↓  •  ×  ↑  ↓  ↑  ↓  ↑",
    steps: ["D", "-", "M", "U", "D", "U", "D", "U"],
  },
};

export function getStrumPattern(id: string): StrumPattern {
  return STRUM_PATTERNS[(id as StrumPatternId) in STRUM_PATTERNS ? (id as StrumPatternId) : "pop"];
}

export function strokeSymbol(stroke: StrumStroke): string {
  switch (stroke) {
    case "D":
      return "↓";
    case "U":
      return "↑";
    case "M":
      return "×";
    default:
      return "•";
  }
}

/** Fingerpicking (Arpeggio / การเกาสาย) step targets */
export type PickStep = "B" | "3" | "2" | "1" | "P" | "-";

export type FingerpickPatternId =
  | "pick-basic"
  | "pick-roll"
  | "pick-ballad6"
  | "pick-pinch"
  | "pick-travis"
  | "pick-arpeggio";

export interface FingerpickPattern {
  id: FingerpickPatternId;
  label: string;
  description: string;
  steps: [PickStep, PickStep, PickStep, PickStep, PickStep, PickStep, PickStep, PickStep];
}

export const FINGERPICK_PATTERNS: Record<FingerpickPatternId, FingerpickPattern> = {
  "pick-basic": {
    id: "pick-basic",
    label: "เกามาตรฐาน (เบส-3-2-3-1-3-2-3)",
    description: "B  3  2  3  1  3  2  3",
    steps: ["B", "3", "2", "3", "1", "3", "2", "3"],
  },
  "pick-roll": {
    id: "pick-roll",
    label: "เกาไล่ขึ้น-ลง (เบส-3-2-1-2-3-2-3)",
    description: "B  3  2  1  2  3  2  3",
    steps: ["B", "3", "2", "1", "2", "3", "2", "3"],
  },
  "pick-ballad6": {
    id: "pick-ballad6",
    label: "เกาบัลลาดช้า (เบส-3-2-1-2-3-พัก)",
    description: "B  3  2  1  2  3  •  •",
    steps: ["B", "3", "2", "1", "2", "3", "-", "-"],
  },
  "pick-pinch": {
    id: "pick-pinch",
    label: "เกาดึงคู่ (คู่-3-2-3-1-3-2-3)",
    description: "คู่  3  2  3  1  3  2  3",
    steps: ["P", "3", "2", "3", "1", "3", "2", "3"],
  },
  "pick-travis": {
    id: "pick-travis",
    label: "Travis Picking (เบส-3-2-1-เบส-3-2-3)",
    description: "B  3  2  1  B  3  2  3",
    steps: ["B", "3", "2", "1", "B", "3", "2", "3"],
  },
  "pick-arpeggio": {
    id: "pick-arpeggio",
    label: "เกา 4 สายช้า (มือใหม่ / อินโทร)",
    description: "B  •  3  •  2  •  1  •",
    steps: ["B", "-", "3", "-", "2", "-", "1", "-"],
  },
};

export function pickStepLabel(step: PickStep): string {
  switch (step) {
    case "B":
      return "เบส";
    case "P":
      return "คู่";
    case "-":
      return "•";
    default:
      return `สาย${step}`;
  }
}
