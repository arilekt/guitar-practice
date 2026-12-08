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

function extractJsonObject(raw: string): Partial<AiChordGenerationResult> {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("AI response did not contain JSON");
  }
  return JSON.parse(candidate.slice(start, end + 1)) as Partial<AiChordGenerationResult>;
}

function normalizeResult(
  parsed: Partial<AiChordGenerationResult>,
  fallbackTitle: string,
  fallbackArtist: string,
  fallbackBpm: number
): AiChordGenerationResult {
  const rawChordText = (parsed.rawChordText ?? "").trim();
  if (!rawChordText) {
    throw new Error("AI returned empty chord sheet");
  }

  const rawBpm = Number(parsed.bpm);
  const bpm = Number.isFinite(rawBpm)
    ? Math.max(40, Math.min(220, Math.round(rawBpm)))
    : fallbackBpm;

  const strumPattern = VALID_PATTERNS.includes(
    parsed.strumPattern as StrumPatternId
  )
    ? (parsed.strumPattern as StrumPatternId)
    : "pop";

  return {
    title: (parsed.title || fallbackTitle || "Untitled Song").trim(),
    artist: (parsed.artist ?? fallbackArtist ?? "").trim(),
    bpm,
    strumPattern,
    rawChordText,
  };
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
  const fallbackTitle = params.title || "Untitled Song";
  const fallbackArtist = params.artist || "";
  const fallbackBpm = params.bpm ?? 90;

  const formatRules = [
    "Formatting rules for rawChordText:",
    "- Use section headers on their own line: [Intro], [Verse 1], [Pre-Chorus], [Chorus], [Bridge], [Outro].",
    "- Put standard guitar chord names inside square brackets directly inline before the word/syllable where the chord changes, e.g.: [A]ทำไมเธอต้องยิ้ม ทุกทีที่[E]เดินสวนกัน",
    "- For instrumental sections, separate chords with spaces, e.g.: [A]  [E]  [F#m]  [D]",
    "- Use clean standard chord notation only (e.g., C, G, Am, F#m, Bm7, Dsus4, C/E).",
    "- Keep the song playable on acoustic/electric guitar in the original key.",
  ].join("\n");

  const candidateModels = [
    "gemini-3-flash-preview",
    "gemini-2.5-flash",
    "gemini-3.8-flash",
  ];
  let lastError: unknown = null;

  // 1) Primary strategy: Google Search Grounding (fast & accurate for known Thai/international songs)
  if (params.title && params.title !== "เพลงใหม่ (Untitled)") {
    const searchPrompt = [
      `Search the web for the accurate guitar chords, full lyrics, original key, and BPM of the song "${params.title}"${params.artist ? ` by "${params.artist}"` : ""}.`,
      params.bpm ? `Audio estimated BPM hint: ${params.bpm}` : "",
      formatRules,
      "",
      'Return ONLY a valid JSON object with keys: "title" (string), "artist" (string), "bpm" (integer 40..220), "strumPattern" ("pop"|"ballad"|"folk"|"rock"|"fingerpick"), "rawChordText" (string). Do not include any extra explanation outside the JSON.',
    ]
      .filter(Boolean)
      .join("\n");

    for (const modelName of candidateModels) {
      try {
        const searchModel = getGenerativeModel(ai, {
          model: modelName,
          tools: [{ googleSearch: {} }],
          generationConfig: {
            temperature: 0.2,
          },
        });
        const result = await searchModel.generateContent(searchPrompt);
        const parsed = extractJsonObject(result.response.text());
        return normalizeResult(parsed, fallbackTitle, fallbackArtist, fallbackBpm);
      } catch (err) {
        console.error(`[AI Chord Helper] ${modelName} (googleSearch) failed:`, err);
        lastError = err;
      }
    }
  }

  // 2) Fallback strategy: Listen to uploaded audio (or structured text generation)
  const hasAudio =
    Boolean(params.file) &&
    (params.file?.size ?? 0) > 0 &&
    (params.file?.size ?? 0) <= MAX_INLINE_AUDIO_BYTES;

  const fallbackPrompt = [
    "You are an expert guitar transcriber and Thai/International chord sheet author.",
    hasAudio
      ? "Listen carefully to the attached audio track and transcribe its guitar chords, song structure, lyrics (in the original language), tempo (BPM), and strumming style."
      : "Generate an accurate guitar chord sheet with lyrics (in the original language), tempo (BPM), and strumming style for this song.",
    `Hint title: ${fallbackTitle}`,
    fallbackArtist ? `Hint artist: ${fallbackArtist}` : "",
    params.bpm ? `Estimated BPM from audio: ${params.bpm}` : "",
    formatRules,
  ]
    .filter(Boolean)
    .join("\n");

  const parts: Array<string | Part> = [fallbackPrompt];
  if (hasAudio && params.file) {
    const base64 = await blobToBase64(params.file);
    parts.push({
      type: "inlineData",
      inlineData: {
        data: base64,
        mimeType: params.mimeType || params.file.type || "audio/mpeg",
      },
    });
  }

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
      const parsed = JSON.parse(result.response.text()) as Partial<AiChordGenerationResult>;
      return normalizeResult(parsed, fallbackTitle, fallbackArtist, fallbackBpm);
    } catch (err) {
      console.error(`[AI Chord Helper] ${modelName} (fallback) failed:`, err);
      lastError = err;
    }
  }

  const msg =
    lastError instanceof Error ? lastError.message : String(lastError ?? "");
  const shortReason = msg.length > 140 ? `${msg.slice(0, 140)}...` : msg;
  if (msg.toLowerCase().includes("appcheck") || msg.includes("app-check")) {
    throw new Error(
      `ติด App Check/reCAPTCHA (ตรวจว่าเพิ่ม arilekt.github.io ใน reCAPTCHA Enterprise key แล้ว): ${shortReason}`
    );
  }
  if (
    msg.includes("PERMISSION_DENIED") ||
    msg.includes("403") ||
    msg.includes("API has not been used") ||
    msg.includes("not enabled")
  ) {
    throw new Error(`Firebase AI Logic ถูกปฏิเสธสิทธิ์ (403): ${shortReason}`);
  }
  throw new Error(`AI แกะคอร์ดไม่สำเร็จ: ${shortReason || "unknown error"}`);
}
