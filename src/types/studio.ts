export type MediaType = "local-audio" | "local-video" | "youtube" | "none";

export type StrumPatternId =
  | "pop"
  | "pop_chuck"
  | "island"
  | "ballad"
  | "folk"
  | "rock"
  | "chuck"
  | "staccato"
  | "reggae"
  | "down4"
  | "single"
  | "fingerpick"
  | "groove";

export interface ChordEvent {
  id: string;
  chord: string;
  timestampMs: number;
  lineIndex: number;
  segmentIndex: number;
}

export interface TabNote {
  /** 0 = 6th string (low E) .. 5 = 1st string (high e) */
  stringIndex: number;
  fret: number;
  technique?: "h" | "p" | "/" | "\\" | "b" | "x";
  /** Sounding MIDI pitch (e.g. 64 = E4) for Standard Sheet Music staff rendering */
  midi?: number;
  /** Optional MusicXML note type for sheet notehead/stem rendering */
  noteType?: "whole" | "half" | "quarter" | "eighth" | "16th";
}

export interface TabEvent {
  id: string;
  timestampMs: number;
  section: string;
  notes: TabNote[];
}

export type TrackMode = "chord" | "solo" | "auto";

export interface Song {
  id: string;
  ownerId?: string;
  title: string;
  artist: string | null;
  bpm: number;
  transpose: number;
  strumPattern: StrumPatternId | string;
  /** Optional per-section strum pattern overrides (e.g. { "Intro": "single", "Chorus": "rock" }) */
  sectionStrums?: Record<string, StrumPatternId>;
  rawChordText: string;
  uniqueChords: string[];
  chordEvents: ChordEvent[];
  mediaType: MediaType;
  youtubeUrl: string | null;
  backingStoragePath?: string | null;
  backingFileName?: string | null;
  backingMime?: string | null;
  vocalStoragePath?: string | null;
  vocalFileName?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SongInput {
  title: string;
  artist?: string | null;
  bpm?: number;
  transpose?: number;
  strumPattern?: StrumPatternId | string;
  sectionStrums?: Record<string, StrumPatternId>;
  rawChordText: string;
  uniqueChords?: string[];
  chordEvents?: ChordEvent[];
  mediaType?: MediaType;
  youtubeUrl?: string | null;
  backingStoragePath?: string | null;
  backingFileName?: string | null;
  backingMime?: string | null;
  vocalStoragePath?: string | null;
  vocalFileName?: string | null;
}

export interface ParsedSegment {
  chord: string | null;
  lyric: string;
  segmentIndex: number;
  eventId?: string;
}

export interface ParsedLine {
  lineIndex: number;
  segments: ParsedSegment[];
  isSectionHeader?: boolean;
  sectionLabel?: string;
  /** Optional secondary language / Thai pronunciation line rendered directly under the main lyric */
  subLyric?: string;
}

export interface LocalMediaAsset {
  songId: string;
  backingTrackBlob?: Blob;
  backingTrackName?: string;
  backingTrackMime?: string;
  vocalStemBlob?: Blob;
  vocalStemName?: string;
  musicXmlBlob?: Blob;
  musicXmlName?: string;
  midiBlob?: Blob;
  midiName?: string;
  updatedAt: number;
}

export interface RecordingTake {
  id: string;
  songId: string;
  createdAt: number;
  durationMs: number;
  latencyOffsetMs: number;
  masterMixBlob: Blob;
  dryInputBlob: Blob;
  label?: string;
}
