import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
  Schema,
  type Part,
} from "firebase/ai";
import { getFirebaseApp } from "@/lib/firebase";
import type { StrumPatternId } from "@/types/studio";

export interface AiChordGenerationResult {
  title: string;
  artist: string;
  bpm: number;
  strumPattern: StrumPatternId;
  rawChordText: string;
}

const VALID_PATTERNS: StrumPatternId[] = [
  "pop",
  "ballad",
  "folk",
  "rock",
  "fingerpick",
];

const MAX_INLINE_AUDIO_BYTES = 15 * 1024 * 1024; // 15 MB (under 20 MB inline limit)

const CHORD_RESPONSE_SCHEMA = Schema.object({
  properties: {
    title: Schema.string({ description: "Clean song title" }),
    artist: Schema.string({ description: "Artist or band name (empty if unknown)" }),
    bpm: Schema.integer({ description: "Tempo in BPM between 40 and 220" }),
    strumPattern: Schema.enumString({
      enum: ["pop", "ballad", "folk", "rock", "fingerpick"],
      description: "Best fitting guitar strumming pattern",
    }),
    rawChordText: Schema.string({
      description:
        "Full song sheet using [Intro], [Verse 1], [Chorus] section headers and inline [Chord] brackets directly before syllables, e.g. [C]เนื้อเพลง [G]ต่อไป",
    }),
  },
  required: ["title", "artist", "bpm", "strumPattern", "rawChordText"],
});

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read audio file"));
    reader.onloadend = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.readAsDataURL(blob);
  });
}

export async function generateChordsWithAI(params: {
  file?: Blob | null;
  mimeType?: string;
  title: string;
  artist?: string;
  bpm?: number;
}): Promise<AiChordGenerationResult> {
  const app = getFirebaseApp();
  if (!app) {
    throw new Error("ยังไม่ได้ตั้งค่า Firebase config");
  }

  const ai = getAI(app, { backend: new GoogleAIBackend() });

  const hasAudio =
    Boolean(params.file) &&
    (params.file?.size ?? 0) > 0 &&
    (params.file?.size ?? 0) <= MAX_INLINE_AUDIO_BYTES;

  const prompt = [
    "You are an expert guitar transcriber and Thai/International chord sheet author.",
    hasAudio
      ? "Listen carefully to the attached audio track and transcribe its guitar chords, song structure, lyrics (in the original language of the song), tempo (BPM), and strumming style."
      : "Generate an accurate guitar chord sheet with lyrics (in the original language of the song), tempo (BPM), and strumming style for this song.",
    `Hint title: ${params.title || "Unknown"}`,
    params.artist ? `Hint artist: ${params.artist}` : "",
    params.bpm ? `Estimated BPM from audio: ${params.bpm}` : "",
    "",
    "Formatting rules for rawChordText:",
    "- Use section headers on their own line: [Intro], [Verse 1], [Pre-Chorus], [Chorus], [Bridge], [Outro].",
    "- Put standard guitar chord names inside square brackets directly inline before the word/syllable where the chord changes, e.g.: [A]ทำไมเธอต้องยิ้ม ทุกทีที่[E]เดินสวนกัน",
    "- For instrumental sections, separate chords with spaces, e.g.: [A]  [E]  [F#m]  [D]",
    "- Use clean standard chord notation only (e.g., C, G, Am, F#m, Bm7, Dsus4, C/E).",
    "- Keep the song playable on acoustic/electric guitar in the original key.",
  ]
    .filter(Boolean)
    .join("\n");

  const parts: Array<string | Part> = [prompt];

  if (hasAudio && params.file) {
    const base64 = await blobToBase64(params.file);
    const mime =
      params.mimeType ||
      params.file.type ||
      "audio/mpeg";
    parts.push({
      type: "inlineData",
      inlineData: {
        data: base64,
        mimeType: mime,
      },
    });
  }

  const candidateModels = ["gemini-3.8-flash", "gemini-3.5-flash-lite"];
  let lastError: unknown = null;

  for (const modelName of candidateModels) {
    try {
      const model = getGenerativeModel(ai, {
        model: modelName,
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: CHORD_RESPONSE_SCHEMA,
          temperature: 0.3,
        },
      });

      const result = await model.generateContent(parts);
      const text = result.response.text();
      const parsed = JSON.parse(text) as Partial<AiChordGenerationResult>;

      const rawChordText = (parsed.rawChordText ?? "").trim();
      if (!rawChordText) {
        throw new Error("AI returned empty chord sheet");
      }

      const rawBpm = Number(parsed.bpm);
      const bpm = Number.isFinite(rawBpm)
        ? Math.max(40, Math.min(220, Math.round(rawBpm)))
        : params.bpm ?? 90;

      const strumPattern = VALID_PATTERNS.includes(
        parsed.strumPattern as StrumPatternId
      )
        ? (parsed.strumPattern as StrumPatternId)
        : "pop";

      return {
        title: (parsed.title || params.title || "Untitled Song").trim(),
        artist: (parsed.artist ?? params.artist ?? "").trim(),
        bpm,
        strumPattern,
        rawChordText,
      };
    } catch (err) {
      lastError = err;
    }
  }

  const msg =
    lastError instanceof Error ? lastError.message : String(lastError ?? "");
  if (
    msg.includes("PERMISSION_DENIED") ||
    msg.includes("403") ||
    msg.includes("API has not been used") ||
    msg.includes("not enabled")
  ) {
    throw new Error(
      "ยังไม่ได้เปิด Firebase AI Logic ใน Firebase Console (ไปที่เมนู AI Logic > Get Started > Gemini Developer API)"
    );
  }
  throw new Error("AI แกะคอร์ดไม่สำเร็จ กรุณาลองใหม่");
}
