import type { StrumPatternId } from "@/types/studio";

export type StrumStroke = "D" | "U" | "M" | "-"; // Down, Up, Mute/Chuck, Rest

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
  ballad: {
    id: "ballad",
    label: "Slow Ballad",
    description: "↓  •  ↓  •  ↓  ↑  ↓  ↑",
    steps: ["D", "-", "D", "-", "D", "U", "D", "U"],
  },
  folk: {
    id: "folk",
    label: "Acoustic Folk",
    description: "↓  •  ↓  ↑  ↓  ↑  ↓  ↑",
    steps: ["D", "-", "D", "U", "D", "U", "D", "U"],
  },
  rock: {
    id: "rock",
    label: "Driving Rock",
    description: "↓  ↓  x  ↑  ↓  ↓  x  ↑",
    steps: ["D", "D", "M", "U", "D", "D", "M", "U"],
  },
  fingerpick: {
    id: "fingerpick",
    label: "Arpeggio / Pick",
    description: "↓  ↑  ↓  ↑  ↓  ↑  ↓  ↑",
    steps: ["D", "U", "D", "U", "D", "U", "D", "U"],
  },
  single: {
    id: "single",
    label: "ดีดลงทีเดียว (Intro / ปล่อยค้าง)",
    description: "↓  •  •  •  •  •  •  •",
    steps: ["D", "-", "-", "-", "-", "-", "-", "-"],
  },
  chuck: {
    id: "chuck",
    label: "ตบหยุด / ซมซาน (ลง ขึ้น ตบ)",
    description: "↓  ↑  ×  •  ↓  ↑  ×  •",
    steps: ["D", "U", "M", "-", "D", "U", "M", "-"],
  },
  staccato: {
    id: "staccato",
    label: "ร็อกตบสั้น + เว้น (Verse)",
    description: "↓  ↓  ×  •  ↓  ↓  ×  •",
    steps: ["D", "D", "M", "-", "D", "D", "M", "-"],
  },
  groove: {
    id: "groove",
    label: "ลง ลง ขึ้น (วนธรรมชาติ)",
    description: "↓  •  ↓  ↑  •  ↓  ↓  ↑",
    steps: ["D", "-", "D", "U", "-", "D", "D", "U"],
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
