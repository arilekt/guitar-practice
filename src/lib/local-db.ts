import Dexie, { type EntityTable } from "dexie";
import { parseChordSheet } from "@/lib/chord-parser";
import type { LocalMediaAsset, RecordingTake, Song, SongInput } from "@/types/studio";

const DEMO_RAW_TEXT = `[Intro]
[C]  [G]  [Am]  [F]

[Verse 1]
[C]เช้าวันใหม่ [G]ลมพัดเย็นสบาย
[Am]หยิบกีตาร์ตัวเดิม [F]มาวางข้างกาย
[C]ไล่จับคอร์ดทีละนิ้ว [G]ไม่ต้องรีบร้อนไป
[F]เสียงสายโปร่งกังวาน [G]ตรงจังหวะหัวใจ

[Chorus]
[C]ซ้อมวนไปทีละท่อน [G]จังหวะไม่หลุดเลย
[Am]เปลี่ยนจาก C ไป Am [Em]นิ้วชี้ค้างไว้เหมือนเคย
[F]เปิดแทร็กคลอเบาๆ [C]อัดเสียงฟังทบทวน
[Dm]พรุ่งนี้เล่นได้คล่อง [G]ครบทั้งเพลงสมบูรณ์ [C]`;

function createDefaultDemoSong(): Song {
  const now = new Date().toISOString();
  const parsed = parseChordSheet(DEMO_RAW_TEXT, 84);
  return {
    id: "00000000-0000-4000-8000-000000000001",
    title: "เช้าวันใหม่ (Demo Blueprint)",
    artist: "Guitar Blueprint Studio",
    bpm: 84,
    transpose: 0,
    strumPattern: "pop",
    rawChordText: DEMO_RAW_TEXT,
    uniqueChords: parsed.uniqueChords,
    chordEvents: parsed.chordEvents,
    mediaType: "none",
    youtubeUrl: null,
    createdAt: now,
    updatedAt: now,
  };
}

function generateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `song-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

class GuitarStudioDexie extends Dexie {
  mediaAssets!: EntityTable<LocalMediaAsset, "songId">;
  recordingTakes!: EntityTable<RecordingTake, "id">;
  songs!: EntityTable<Song, "id">;

  constructor() {
    super("GuitarBlueprintStudioDB");
    this.version(1).stores({
      mediaAssets: "songId, updatedAt",
      recordingTakes: "id, songId, createdAt",
    });
    this.version(2).stores({
      mediaAssets: "songId, updatedAt",
      recordingTakes: "id, songId, createdAt",
      songs: "id, updatedAt",
    });
  }
}

export const localDb = new GuitarStudioDexie();

export async function listSongs(): Promise<Song[]> {
  let all = await localDb.songs.toArray();
  if (all.length === 0) {
    const demo = createDefaultDemoSong();
    await localDb.songs.put(demo);
    all = [demo];
  }
  return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getSongById(id: string): Promise<Song | null> {
  const found = await localDb.songs.get(id);
  if (found) return found;
  const count = await localDb.songs.count();
  if (count === 0) {
    const demo = createDefaultDemoSong();
    await localDb.songs.put(demo);
    return demo.id === id ? demo : null;
  }
  return null;
}

export async function createSong(input: SongInput): Promise<Song> {
  const bpm = Number.isFinite(input.bpm) ? Math.max(40, Math.min(240, Number(input.bpm))) : 84;
  const parsed = parseChordSheet(input.rawChordText, bpm, input.chordEvents ?? []);
  const uniqueChords = input.uniqueChords?.length ? input.uniqueChords : parsed.uniqueChords;
  const chordEvents = input.chordEvents?.length ? input.chordEvents : parsed.chordEvents;
  const now = new Date().toISOString();

  const created: Song = {
    id: generateId(),
    title: input.title.trim() || "Untitled Song",
    artist: input.artist?.trim() || null,
    bpm,
    transpose: input.transpose ?? 0,
    strumPattern: input.strumPattern ?? "pop",
    sectionStrums: input.sectionStrums ?? {},
    rawChordText: input.rawChordText,
    uniqueChords,
    chordEvents,
    mediaType: input.mediaType ?? "none",
    youtubeUrl: input.youtubeUrl?.trim() || null,
    createdAt: now,
    updatedAt: now,
  };

  await localDb.songs.put(created);
  return created;
}

export async function updateSong(id: string, patch: Partial<SongInput>): Promise<Song | null> {
  const existing = await localDb.songs.get(id);
  if (!existing) return null;

  const nextBpm =
    patch.bpm !== undefined
      ? Math.max(40, Math.min(240, Number(patch.bpm)))
      : existing.bpm;
  const nextRawText = patch.rawChordText ?? existing.rawChordText;

  let nextUnique = patch.uniqueChords ?? existing.uniqueChords;
  let nextEvents = patch.chordEvents ?? existing.chordEvents;

  if (patch.rawChordText !== undefined && patch.chordEvents === undefined) {
    const parsed = parseChordSheet(nextRawText, nextBpm, existing.chordEvents);
    nextUnique = parsed.uniqueChords;
    nextEvents = parsed.chordEvents;
  } else if (patch.rawChordText !== undefined && patch.uniqueChords === undefined) {
    const parsed = parseChordSheet(nextRawText, nextBpm, nextEvents);
    nextUnique = parsed.uniqueChords;
  }

  const updated: Song = {
    ...existing,
    title: patch.title !== undefined ? patch.title.trim() : existing.title,
    artist: patch.artist !== undefined ? patch.artist?.trim() || null : existing.artist,
    bpm: nextBpm,
    transpose: patch.transpose ?? existing.transpose,
    strumPattern: patch.strumPattern ?? existing.strumPattern,
    sectionStrums: patch.sectionStrums ?? existing.sectionStrums ?? {},
    rawChordText: nextRawText,
    uniqueChords: nextUnique,
    chordEvents: nextEvents,
    mediaType: patch.mediaType ?? existing.mediaType,
    youtubeUrl:
      patch.youtubeUrl !== undefined
        ? patch.youtubeUrl?.trim() || null
        : existing.youtubeUrl,
    updatedAt: new Date().toISOString(),
  };

  await localDb.songs.put(updated);
  return updated;
}

export async function deleteSong(id: string): Promise<boolean> {
  const existing = await localDb.songs.get(id);
  if (!existing) return false;
  await localDb.songs.delete(id);
  return true;
}

export async function duplicateSong(id: string): Promise<Song | null> {
  const existing = await localDb.songs.get(id);
  if (!existing) return null;
  return createSong({
    title: `${existing.title} (Copy)`,
    artist: existing.artist,
    bpm: existing.bpm,
    transpose: existing.transpose,
    strumPattern: existing.strumPattern,
    rawChordText: existing.rawChordText,
    uniqueChords: existing.uniqueChords,
    chordEvents: existing.chordEvents,
    mediaType: existing.mediaType,
    youtubeUrl: existing.youtubeUrl,
  });
}

export async function saveBackingTrack(
  songId: string,
  blob: Blob,
  name: string,
  mime: string
): Promise<void> {
  const existing = await localDb.mediaAssets.get(songId);
  await localDb.mediaAssets.put({
    ...existing,
    songId,
    backingTrackBlob: blob,
    backingTrackName: name,
    backingTrackMime: mime,
    updatedAt: Date.now(),
  });
}

export async function saveVocalStem(
  songId: string,
  blob: Blob,
  name: string
): Promise<void> {
  const existing = await localDb.mediaAssets.get(songId);
  await localDb.mediaAssets.put({
    ...existing,
    songId,
    vocalStemBlob: blob,
    vocalStemName: name,
    updatedAt: Date.now(),
  });
}

export async function saveMusicXmlTrack(
  songId: string,
  blob: Blob,
  name: string
): Promise<void> {
  const existing = await localDb.mediaAssets.get(songId);
  await localDb.mediaAssets.put({
    ...existing,
    songId,
    musicXmlBlob: blob,
    musicXmlName: name,
    updatedAt: Date.now(),
  });
}

export async function saveMidiTrack(
  songId: string,
  blob: Blob,
  name: string
): Promise<void> {
  const existing = await localDb.mediaAssets.get(songId);
  await localDb.mediaAssets.put({
    ...existing,
    songId,
    midiBlob: blob,
    midiName: name,
    updatedAt: Date.now(),
  });
}

export async function getLocalMedia(songId: string): Promise<LocalMediaAsset | undefined> {
  return localDb.mediaAssets.get(songId);
}

export async function deleteLocalMedia(songId: string): Promise<void> {
  await localDb.mediaAssets.delete(songId);
}

export async function saveRecordingTake(take: RecordingTake): Promise<void> {
  await localDb.recordingTakes.put(take);
}

export async function listRecordingTakes(songId: string): Promise<RecordingTake[]> {
  return localDb.recordingTakes
    .where("songId")
    .equals(songId)
    .reverse()
    .sortBy("createdAt");
}

export async function deleteRecordingTake(id: string): Promise<void> {
  await localDb.recordingTakes.delete(id);
}
