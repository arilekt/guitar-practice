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
  capoFret?: number;
  tuningSemitones?: number;
  tuningLabel?: string;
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

const OCR_RESPONSE_SCHEMA = Schema.object({
  properties: {
    title: Schema.string({
      description:
        "Song title extracted from header text like 'คอร์ดเพลง ก่อนตาย' -> 'ก่อนตาย' (empty string if not visible)",
    }),
    artist: Schema.string({
      description:
        "Artist/band name extracted from text like 'จากศิลปิน Big Ass' or 'ศิลปิน : LOSO' (empty string if not visible)",
    }),
    bpm: Schema.integer({ description: "Estimated BPM 40..220 (use 90 if unknown)" }),
    capoFret: Schema.integer({
      description: "Capo fret number if shown (e.g. 'Capo on fret 1' -> 1), otherwise 0",
    }),
    tuningSemitones: Schema.integer({
      description:
        "Semitone offset from standard tuning if shown (e.g. 'Tune down 1/2 tone to Eb' -> -1, 'Tune down 1 tone to D' -> -2, 'Capo on fret 1' -> 1, Standard -> 0)",
    }),
    tuningLabel: Schema.string({
      description:
        "Short human-readable tuning/capo note if shown (e.g. 'Tune down 1/2 tone (Eb)', 'Capo 1', or empty string if standard)",
    }),
    strumPattern: Schema.enumString({
      enum: ["pop", "ballad", "folk", "rock", "fingerpick"],
      description: "Best fitting guitar strumming pattern based on genre/artist/song style",
    }),
    rawChordText: Schema.string({
      description:
        "Complete transcribed chord sheet in reading order (column by column left-to-right for multi-column sheets) using [Intro], [Verse 1], [Chorus], [Instru], [Outro] headers and inline [Chord] brackets directly before syllables. Return empty string '' if the image ONLY shows song info/chord diagrams without lyrics.",
    }),
  },
  required: [
    "title",
    "artist",
    "bpm",
    "capoFret",
    "tuningSemitones",
    "tuningLabel",
    "strumPattern",
    "rawChordText",
  ],
});

export async function ocrChordSheetFromImages(params: {
  images: Array<{ blob: Blob; mimeType?: string }>;
  fallbackTitle?: string;
  fallbackArtist?: string;
  fallbackBpm?: number;
}): Promise<AiChordGenerationResult> {
  const app = getFirebaseApp();
  if (!app) {
    throw new Error("ยังไม่ได้ตั้งค่า Firebase config");
  }
  if (!params.images || params.images.length === 0) {
    throw new Error("กรุณาเลือกหรือวางรูปภาพคอร์ดอย่างน้อย 1 รูป");
  }

  const ai = getAI(app, { backend: new GoogleAIBackend() });
  const fallbackTitle = params.fallbackTitle || "";
  const fallbackArtist = params.fallbackArtist || "";
  const fallbackBpm = params.fallbackBpm ?? 90;

  const ocrPrompt = [
    "You are an expert OCR transcriber for Thai and international guitar chord sheets (such as chordzaa.com, chordtabs.in.th, dochord).",
    "Carefully read ALL attached screenshot image(s) and extract BOTH song metadata/info AND the complete guitar chord sheet (if lyrics/chords are shown).",
    "",
    "CRITICAL OCR RULES:",
    "1. Song info extraction: Always extract `title` and `artist` from Thai headers such as `คอร์ดเพลง ก่อนตาย จากศิลปิน Big Ass`, `ตารางคอร์ดกีตาร์ของคอร์ดเพลง ก่อนตาย`, or `ศิลปิน : LOSO` (strip prefixes like `คอร์ดเพลง` and `ศิลปิน :`).",
    "2. Tuning & Capo detection: Read tuning notes such as `ตั้งเสียงทุกสายต่ำลงครึ่งเสียง (Tune down 1/2 tone to Eb)` -> `tuningSemitones: -1`, `tuningLabel: 'Tune down 1/2 tone (Eb)'`; or `[ Capo on fret 1 ]` -> `capoFret: 1`, `tuningSemitones: 1`, `tuningLabel: 'Capo 1'`. Keep written chord names exactly as shown (do NOT transpose them).",
    "3. Info-only image: If the image ONLY shows song info, tuning, and chord diagrams without lyrics/progression, extract `title`, `artist`, `tuningSemitones`, `tuningLabel`, `strumPattern`, and set `rawChordText` to empty string `\"\"`.",
    "4. Multi-column layout: When lyrics+chords are present, read strictly TOP-TO-BOTTOM within Column 1 first, then Column 2, then Column 3, then Column 4 (left to right). NEVER read horizontally across separate columns.",
    "5. Inline chord placement: Place each chord in square brackets directly before the exact Thai/English syllable it sits above, e.g. `[G]เกิดมาไม่เคยเจอ [Em]ใครเหมือนเธอ`.",
    "6. Instrumental boxes (e.g. `INTRO : | G | Em | C | D |`, `INSTRU : ...`, `OUTRO : ...`): Output a section header (`[Intro]`, `[Instru]`, `[Outro]`) followed by space-separated bracketed chords per line, e.g. `[G] [Em] [C] [D]`.",
    "7. Section headers: Add clean section headers (`[Intro]`, `[Verse 1]`, `[Chorus]`, `[Instru]`, `[Bridge]`, `[Outro]`) where appropriate. Remove decorative `*` markers before chorus lines.",
    "8. Chord diagrams image: Use chord fingering boxes (D, G, Em, A, D7, F#m, B) to cross-check exact chord spellings.",
    fallbackTitle ? `Hint title: ${fallbackTitle}` : "",
    fallbackArtist ? `Hint artist: ${fallbackArtist}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const parts: Array<string | Part> = [ocrPrompt];
  for (const img of params.images) {
    const base64 = await blobToBase64(img.blob);
    parts.push({
      type: "inlineData",
      inlineData: {
        data: base64,
        mimeType: img.mimeType || img.blob.type || "image/png",
      },
    });
  }

  const candidateModels = [
    "gemini-3-flash-preview",
    "gemini-3.5-flash-lite",
  ];
  let lastError: unknown = null;

  for (const modelName of candidateModels) {
    try {
      const model = getGenerativeModel(ai, {
        model: modelName,
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: OCR_RESPONSE_SCHEMA,
          temperature: 0.1,
        },
      });
      const result = await model.generateContent(parts);
      const parsed = JSON.parse(result.response.text()) as Partial<AiChordGenerationResult>;
      const rawChordText = (parsed.rawChordText ?? "").trim();
      const extractedTitle = (parsed.title ?? "").trim();
      const extractedArtist = (parsed.artist ?? "").trim();
      const tuningLabel = (parsed.tuningLabel ?? "").trim();

      if (!rawChordText && !extractedTitle && !extractedArtist) {
        throw new Error("ไม่พบข้อความเพลงหรือคอร์ดในรูปภาพ");
      }

      const rawBpm = Number(parsed.bpm);
      const bpm = Number.isFinite(rawBpm)
        ? Math.max(40, Math.min(220, Math.round(rawBpm)))
        : fallbackBpm;
      const strumPattern = VALID_PATTERNS.includes(parsed.strumPattern as StrumPatternId)
        ? (parsed.strumPattern as StrumPatternId)
        : "pop";
      const rawCapo = Number(parsed.capoFret);
      const rawTuning = Number(parsed.tuningSemitones);

      return {
        title: extractedTitle || fallbackTitle,
        artist: extractedArtist || fallbackArtist,
        bpm,
        capoFret: Number.isFinite(rawCapo) ? Math.max(0, Math.min(11, Math.round(rawCapo))) : 0,
        tuningSemitones: Number.isFinite(rawTuning)
          ? Math.max(-11, Math.min(11, Math.round(rawTuning)))
          : 0,
        tuningLabel,
        strumPattern,
        rawChordText,
      };
    } catch (err) {
      console.warn(`[AI Chord OCR] ${modelName} failed:`, err);
      lastError = err;
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError ?? "");
  if (msg.includes("401") || msg.toLowerCase().includes("app check")) {
    throw new Error(
      "ติด Firebase App Check บน localhost (เปิด F12 Console ก๊อป App Check debug token ไปเพิ่มใน Firebase Console -> App Check -> Manage debug tokens หรือทดสอบบน arilekt.github.io)"
    );
  }
  const shortReason = msg.length > 180 ? `${msg.slice(0, 180)}...` : msg;
  throw new Error(`OCR อ่านรูปคอร์ดไม่สำเร็จ: ${shortReason || "unknown error"}`);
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
    "gemini-3.5-flash-lite",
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
        console.warn(`[AI Chord Helper] ${modelName} (googleSearch) failed:`, err);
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
      console.warn(`[AI Chord Helper] ${modelName} (fallback) failed:`, err);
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

export interface SectionAnchorDescriptor {
  id: string;
  label: string;
  firstChords: string;
  firstLyric: string;
}

export interface AiSectionAnchorsResult {
  anchors: Record<string, number>; // sectionId -> startMs
  detectedKey?: string;
  detectedBpm?: number;
}

const SECTION_ANCHORS_SCHEMA = Schema.object({
  properties: {
    detectedKey: Schema.string({
      description: "Detected musical key of the audio (e.g. C, G, Am, D)",
    }),
    detectedBpm: Schema.integer({
      description: "Detected tempo in BPM (40..220)",
    }),
    anchors: Schema.array({
      description: "Start timestamp in seconds for each song section in chronological order",
      items: Schema.object({
        properties: {
          sectionId: Schema.string({
            description: "Exact sectionId from the provided list",
          }),
          startSec: Schema.number({
            description: "Exact start time in seconds (e.g. 12.4) when this section begins in the audio",
          }),
        },
        required: ["sectionId", "startSec"],
      }),
    }),
  },
  required: ["anchors"],
});

export async function detectSectionAnchorsWithAI(params: {
  audioBlob: Blob;
  durationSec: number;
  songTitle?: string;
  sections: SectionAnchorDescriptor[];
}): Promise<AiSectionAnchorsResult> {
  const app = getFirebaseApp();
  if (!app) {
    throw new Error("ยังไม่ได้ตั้งค่า Firebase config");
  }
  if (!params.audioBlob || params.audioBlob.size === 0) {
    throw new Error("ไม่พบไฟล์เสียง MP3 สำหรับให้ AI วิเคราะห์");
  }
  if (params.audioBlob.size > MAX_INLINE_AUDIO_BYTES) {
    throw new Error("ไฟล์เสียงใหญ่เกิน 15 MB สำหรับส่งให้ AI วิเคราะห์");
  }
  if (params.sections.length === 0) {
    throw new Error("ไม่พบหัวท่อนเพลงในเนื้อร้อง");
  }

  const ai = getAI(app, { backend: new GoogleAIBackend() });
  const base64 = await blobToBase64(params.audioBlob);

  const sectionListText = params.sections
    .map(
      (s, i) =>
        `${i + 1}. sectionId="${s.id}" | label="[${s.label}]" | openingChords="${s.firstChords}" | firstLyric="${s.firstLyric}"`
    )
    .join("\n");

  const prompt = [
    "You are an expert audio engineer and musician performing precise audio-to-lyrics/chord structural alignment.",
    `Song title: ${params.songTitle || "Unknown"}`,
    `Audio total duration: ${params.durationSec.toFixed(1)} seconds.`,
    "",
    "Listen carefully to the attached audio from 0.0s to the end.",
    "Find the EXACT start timestamp (in seconds, with 0.1s precision) where each of the following sections begins in the audio.",
    "Match both the sung lyrics (Thai/English) and the instrumental chord/drum changes.",
    "- For [Intro], mark the exact moment the first instrument/chord enters.",
    "- For vocal sections ([Verse], [Pre-Chorus], [Chorus], [Bridge]), mark the exact moment the first chord/syllable of that section starts.",
    "- For instrumental/solo sections ([Instru], [Solo], [Outro]), mark the exact moment the instrumental break begins.",
    "- Timestamps MUST be strictly increasing and within 0.0 to total duration.",
    "",
    "Sections to locate:",
    sectionListText,
  ].join("\n");

  const parts: Array<string | Part> = [
    prompt,
    {
      type: "inlineData",
      inlineData: {
        data: base64,
        mimeType: params.audioBlob.type || "audio/mpeg",
      },
    },
  ];

  const candidateModels = ["gemini-3-flash-preview", "gemini-3.5-flash-lite"];
  let lastError: unknown = null;

  for (const modelName of candidateModels) {
    try {
      const model = getGenerativeModel(ai, {
        model: modelName,
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: SECTION_ANCHORS_SCHEMA,
          temperature: 0.1,
        },
      });
      const result = await model.generateContent(parts);
      const parsed = JSON.parse(result.response.text()) as {
        detectedKey?: string;
        detectedBpm?: number;
        anchors?: Array<{ sectionId: string; startSec: number }>;
      };

      const rawMap = new Map<string, number>();
      for (const item of parsed.anchors ?? []) {
        if (typeof item.sectionId === "string" && Number.isFinite(item.startSec)) {
          const clampedSec = Math.max(0, Math.min(params.durationSec, item.startSec));
          rawMap.set(item.sectionId, Math.round(clampedSec * 1000));
        }
      }

      // Enforce strictly ascending order matching section sequence
      const anchors: Record<string, number> = {};
      let lastMs = -1;
      for (const s of params.sections) {
        const ms = rawMap.get(s.id);
        if (ms !== undefined && ms > lastMs) {
          anchors[s.id] = ms;
          lastMs = ms;
        }
      }

      if (Object.keys(anchors).length === 0) {
        throw new Error("AI ไม่สามารถระบุเวลาหัวท่อนจากไฟล์เสียงได้");
      }

      return {
        anchors,
        detectedKey: parsed.detectedKey?.trim() || undefined,
        detectedBpm:
          typeof parsed.detectedBpm === "number" &&
          parsed.detectedBpm >= 40 &&
          parsed.detectedBpm <= 220
            ? Math.round(parsed.detectedBpm)
            : undefined,
      };
    } catch (err) {
      console.warn(`[AI Section Anchors] ${modelName} failed:`, err);
      lastError = err;
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError ?? "");
  if (msg.includes("401") || msg.toLowerCase().includes("app check")) {
    throw new Error(
      "ติด Firebase App Check บน localhost (ตรวจ debug token ใน Firebase Console หรือทดสอบบน PROD)"
    );
  }
  const shortReason = msg.length > 160 ? `${msg.slice(0, 160)}...` : msg;
  throw new Error(`AI ปักหมุดหัวท่อนไม่สำเร็จ: ${shortReason || "unknown error"}`);
}
