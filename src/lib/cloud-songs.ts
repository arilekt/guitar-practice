import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
} from "firebase/firestore";
import {
  deleteObject,
  getBlob,
  ref,
  uploadBytes,
} from "firebase/storage";
import { parseChordSheet } from "@/lib/chord-parser";
import { getFirebaseDb, getFirebaseStorage } from "@/lib/firebase";
import {
  deleteLocalMedia,
  getLocalMedia,
  saveBackingTrack,
  saveMidiTrack,
  saveMusicXmlTrack,
  saveVocalStem,
} from "@/lib/local-db";
import type { LocalMediaAsset, MediaType, Song, SongInput } from "@/types/studio";

const SONGS_COLLECTION = "guitar_songs";
const LOCAL_STRUMS_KEY = "guitar-studio-section-strums-v1";
const LEGACY_STRUM_PATTERNS = new Set(["pop", "ballad", "folk", "rock", "fingerpick"]);

function saveLocalStrumMeta(songId: string, strumPattern?: string, sectionStrums?: Song["sectionStrums"]) {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(LOCAL_STRUMS_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, { strumPattern?: string; sectionStrums?: Song["sectionStrums"] }>) : {};
    map[songId] = { strumPattern, sectionStrums };
    window.localStorage.setItem(LOCAL_STRUMS_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function readLocalStrumMeta(songId: string): { strumPattern?: string; sectionStrums?: Song["sectionStrums"] } | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LOCAL_STRUMS_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, { strumPattern?: string; sectionStrums?: Song["sectionStrums"] }>;
    return map[songId] ?? null;
  } catch {
    return null;
  }
}

async function writeSongDocWithFallback(
  db: NonNullable<ReturnType<typeof getFirebaseDb>>,
  songId: string,
  song: Song
): Promise<void> {
  saveLocalStrumMeta(songId, song.strumPattern, song.sectionStrums);
  try {
    await setDoc(doc(db, SONGS_COLLECTION, songId), song);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code ?? "";
    const msg = err instanceof Error ? err.message : String(err ?? "");
    const isPerm = code.includes("permission-denied") || msg.toLowerCase().includes("permission");
    if (!isPerm) throw err;

    // Retry with legacy Firestore schema (omitting sectionStrums & mapping new strumPattern IDs)
    const { sectionStrums: _omit, ...legacyDoc } = song;
    void _omit;
    if (!LEGACY_STRUM_PATTERNS.has(legacyDoc.strumPattern)) {
      legacyDoc.strumPattern = "pop";
    }
    await setDoc(doc(db, SONGS_COLLECTION, songId), legacyDoc);
  }
}

function generateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `song-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function docToSong(data: Record<string, unknown>, id: string): Song {
  const localMeta = readLocalStrumMeta(id);
  const remoteSectionStrums =
    data.sectionStrums && typeof data.sectionStrums === "object"
      ? (data.sectionStrums as Song["sectionStrums"])
      : undefined;
  const remoteStrum =
    typeof data.strumPattern === "string" ? data.strumPattern : "pop";

  return {
    id: typeof data.id === "string" ? data.id : id,
    ownerId: typeof data.ownerId === "string" ? data.ownerId : undefined,
    title: typeof data.title === "string" ? data.title : "Untitled Song",
    artist: typeof data.artist === "string" ? data.artist : null,
    bpm: typeof data.bpm === "number" ? data.bpm : 84,
    transpose: typeof data.transpose === "number" ? data.transpose : 0,
    strumPattern:
      remoteStrum === "pop" && localMeta?.strumPattern
        ? localMeta.strumPattern
        : remoteStrum,
    sectionStrums:
      remoteSectionStrums && Object.keys(remoteSectionStrums).length > 0
        ? remoteSectionStrums
        : localMeta?.sectionStrums ?? {},
    rawChordText: typeof data.rawChordText === "string" ? data.rawChordText : "",
    uniqueChords: Array.isArray(data.uniqueChords) ? (data.uniqueChords as string[]) : [],
    chordEvents: Array.isArray(data.chordEvents)
      ? (data.chordEvents as Song["chordEvents"])
      : [],
    mediaType: (typeof data.mediaType === "string" ? data.mediaType : "none") as MediaType,
    youtubeUrl: typeof data.youtubeUrl === "string" ? data.youtubeUrl : null,
    backingStoragePath:
      typeof data.backingStoragePath === "string" ? data.backingStoragePath : null,
    backingFileName:
      typeof data.backingFileName === "string" ? data.backingFileName : null,
    backingMime: typeof data.backingMime === "string" ? data.backingMime : null,
    vocalStoragePath:
      typeof data.vocalStoragePath === "string" ? data.vocalStoragePath : null,
    vocalFileName: typeof data.vocalFileName === "string" ? data.vocalFileName : null,
    createdAt:
      typeof data.createdAt === "string" ? data.createdAt : new Date().toISOString(),
    updatedAt:
      typeof data.updatedAt === "string" ? data.updatedAt : new Date().toISOString(),
  };
}

export async function listCloudSongs(uid: string): Promise<Song[]> {
  const db = getFirebaseDb();
  if (!db) throw new Error("Firebase Firestore is not configured");

  const q = query(collection(db, SONGS_COLLECTION), where("ownerId", "==", uid));
  const snap = await getDocs(q);
  const songs = snap.docs.map((d) => docToSong(d.data() as Record<string, unknown>, d.id));
  return songs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getCloudSongById(uid: string, songId: string): Promise<Song | null> {
  const db = getFirebaseDb();
  if (!db) return null;

  const snap = await getDoc(doc(db, SONGS_COLLECTION, songId));
  if (!snap.exists()) return null;
  const song = docToSong(snap.data() as Record<string, unknown>, snap.id);
  if (song.ownerId && song.ownerId !== uid) return null;
  return song;
}

export async function createCloudSong(uid: string, input: SongInput): Promise<Song> {
  const db = getFirebaseDb();
  if (!db) throw new Error("Firebase Firestore is not configured");

  const bpm = Number.isFinite(input.bpm) ? Math.max(40, Math.min(240, Number(input.bpm))) : 84;
  const parsed = parseChordSheet(input.rawChordText, bpm, input.chordEvents ?? []);
  const uniqueChords = input.uniqueChords?.length ? input.uniqueChords : parsed.uniqueChords;
  const chordEvents = input.chordEvents?.length ? input.chordEvents : parsed.chordEvents;
  const now = new Date().toISOString();
  const id = generateId();

  const created: Song = {
    id,
    ownerId: uid,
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
    backingStoragePath: input.backingStoragePath ?? null,
    backingFileName: input.backingFileName ?? null,
    backingMime: input.backingMime ?? null,
    vocalStoragePath: input.vocalStoragePath ?? null,
    vocalFileName: input.vocalFileName ?? null,
    createdAt: now,
    updatedAt: now,
  };

  await writeSongDocWithFallback(db, id, created);
  return created;
}

export async function updateCloudSong(
  uid: string,
  songId: string,
  patch: Partial<SongInput>
): Promise<Song | null> {
  const db = getFirebaseDb();
  if (!db) throw new Error("Firebase Firestore is not configured");

  const existing = await getCloudSongById(uid, songId);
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
    ownerId: uid,
    title: patch.title !== undefined ? patch.title.trim() || "Untitled Song" : existing.title,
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
    backingStoragePath:
      patch.backingStoragePath !== undefined
        ? patch.backingStoragePath
        : existing.backingStoragePath ?? null,
    backingFileName:
      patch.backingFileName !== undefined
        ? patch.backingFileName
        : existing.backingFileName ?? null,
    backingMime:
      patch.backingMime !== undefined ? patch.backingMime : existing.backingMime ?? null,
    vocalStoragePath:
      patch.vocalStoragePath !== undefined
        ? patch.vocalStoragePath
        : existing.vocalStoragePath ?? null,
    vocalFileName:
      patch.vocalFileName !== undefined
        ? patch.vocalFileName
        : existing.vocalFileName ?? null,
    updatedAt: new Date().toISOString(),
  };

  await writeSongDocWithFallback(db, songId, updated);
  return updated;
}

export async function deleteCloudSong(uid: string, songId: string): Promise<boolean> {
  const db = getFirebaseDb();
  if (!db) return false;

  const existing = await getCloudSongById(uid, songId);
  if (!existing) return false;

  const storage = getFirebaseStorage();
  if (storage) {
    const uid = existing.ownerId;
    const paths = [
      existing.backingStoragePath,
      existing.vocalStoragePath,
      uid ? `guitar-practice/${uid}/${songId}/midi` : null,
      uid ? `guitar-practice/${uid}/${songId}/musicxml` : null,
      uid ? `guitar-practice/${uid}/${songId}/meta.json` : null,
    ].filter((p): p is string => Boolean(p));
    await Promise.allSettled(paths.map((p) => deleteObject(ref(storage, p))));
  }

  await deleteDoc(doc(db, SONGS_COLLECTION, songId));
  await deleteLocalMedia(songId);
  return true;
}

export async function duplicateCloudSong(uid: string, songId: string): Promise<Song | null> {
  const existing = await getCloudSongById(uid, songId);
  if (!existing) return null;
  return createCloudSong(uid, {
    title: `${existing.title} (Copy)`,
    artist: existing.artist,
    bpm: existing.bpm,
    transpose: existing.transpose,
    strumPattern: existing.strumPattern,
    rawChordText: existing.rawChordText,
    uniqueChords: existing.uniqueChords,
    chordEvents: existing.chordEvents,
    mediaType: "none",
    youtubeUrl: existing.youtubeUrl,
  });
}

export async function uploadBackingTrackToCloud(
  uid: string,
  songId: string,
  file: File
): Promise<{ storagePath: string; mediaType: MediaType }> {
  const storage = getFirebaseStorage();
  if (!storage) throw new Error("Firebase Storage is not configured");

  const mime = file.type || "audio/mpeg";
  const mediaType: MediaType = mime.startsWith("video/") ? "local-video" : "local-audio";
  const storagePath = `guitar-practice/${uid}/${songId}/backing`;

  // Save locally first so playback on this device is instant & zero egress
  await saveBackingTrack(songId, file, file.name, mime);

  await uploadBytes(ref(storage, storagePath), file, {
    contentType: mime,
    customMetadata: {
      originalName: file.name,
    },
  });

  await updateCloudSong(uid, songId, {
    mediaType,
    backingStoragePath: storagePath,
    backingFileName: file.name,
    backingMime: mime,
  });

  return { storagePath, mediaType };
}

export async function uploadVocalStemToCloud(
  uid: string,
  songId: string,
  file: File
): Promise<{ storagePath: string }> {
  const storage = getFirebaseStorage();
  if (!storage) throw new Error("Firebase Storage is not configured");

  const mime = file.type || "audio/mpeg";
  const storagePath = `guitar-practice/${uid}/${songId}/vocal`;

  await saveVocalStem(songId, file, file.name);

  await uploadBytes(ref(storage, storagePath), file, {
    contentType: mime,
    customMetadata: {
      originalName: file.name,
    },
  });

  await updateCloudSong(uid, songId, {
    vocalStoragePath: storagePath,
    vocalFileName: file.name,
  });

  return { storagePath };
}

export interface CloudSyncMeta {
  scoreOffsetMs?: number;
  lyricOffsetMs?: number;
  strumPattern?: string;
  sectionStrums?: Song["sectionStrums"];
  midiFileName?: string;
  musicXmlFileName?: string;
  backingUpdatedAt?: number;
  updatedAt: number;
}

export async function uploadMidiToCloud(
  uid: string,
  songId: string,
  file: Blob,
  fileName: string
): Promise<string> {
  await saveMidiTrack(songId, file, fileName);
  const storage = getFirebaseStorage();
  if (!storage) throw new Error("Firebase Storage is not configured");
  const storagePath = `guitar-practice/${uid}/${songId}/midi`;
  await uploadBytes(ref(storage, storagePath), file, {
    contentType: "audio/midi",
    customMetadata: { originalName: fileName },
  });
  return storagePath;
}

export async function uploadMusicXmlToCloud(
  uid: string,
  songId: string,
  file: Blob,
  fileName: string
): Promise<string> {
  await saveMusicXmlTrack(songId, file, fileName);
  const storage = getFirebaseStorage();
  if (!storage) throw new Error("Firebase Storage is not configured");
  const storagePath = `guitar-practice/${uid}/${songId}/musicxml`;
  await uploadBytes(ref(storage, storagePath), file, {
    contentType: "application/xml",
    customMetadata: { originalName: fileName },
  });
  return storagePath;
}

/**
 * Uploads the complete per-song sync bundle (MIDI, MusicXML, sync offsets, section strums,
 * and trimmed backing audio if modified) to Firebase Storage so iPad / Mobile gets the exact final version.
 */
export async function syncFullSongBundleToCloud(
  uid: string,
  songId: string,
  opts?: {
    strumPattern?: string;
    sectionStrums?: Song["sectionStrums"];
    forceUploadBacking?: boolean;
  }
): Promise<void> {
  const storage = getFirebaseStorage();
  if (!storage) return;

  const local = await getLocalMedia(songId);
  const scoreOffsetRaw =
    typeof window !== "undefined"
      ? window.localStorage.getItem(`guitar-studio-score-offset-${songId}`)
      : null;
  const lyricOffsetRaw =
    typeof window !== "undefined"
      ? window.localStorage.getItem(`guitar-studio-lyric-offset-${songId}`)
      : null;

  const scoreOffsetMs = scoreOffsetRaw ? parseInt(scoreOffsetRaw, 10) : 0;
  const lyricOffsetMs = lyricOffsetRaw ? parseInt(lyricOffsetRaw, 10) : 0;

  const tasks: Promise<unknown>[] = [];

  if (local?.midiBlob) {
    tasks.push(
      uploadBytes(ref(storage, `guitar-practice/${uid}/${songId}/midi`), local.midiBlob, {
        contentType: "audio/midi",
        customMetadata: { originalName: local.midiName ?? "track.mid" },
      })
    );
  }

  if (local?.musicXmlBlob) {
    tasks.push(
      uploadBytes(
        ref(storage, `guitar-practice/${uid}/${songId}/musicxml`),
        local.musicXmlBlob,
        {
          contentType: "application/xml",
          customMetadata: { originalName: local.musicXmlName ?? "score.musicxml" },
        }
      )
    );
  }

  let backingUpdatedAt: number | undefined;
  if (opts?.forceUploadBacking && local?.backingTrackBlob) {
    backingUpdatedAt = Date.now();
    const mime = local.backingTrackMime || local.backingTrackBlob.type || "audio/wav";
    tasks.push(
      uploadBytes(
        ref(storage, `guitar-practice/${uid}/${songId}/backing`),
        local.backingTrackBlob,
        {
          contentType: mime,
          customMetadata: { originalName: local.backingTrackName ?? "backing-trimmed.wav" },
        }
      )
    );
  }

  const meta: CloudSyncMeta = {
    scoreOffsetMs: Number.isFinite(scoreOffsetMs) ? scoreOffsetMs : 0,
    lyricOffsetMs: Number.isFinite(lyricOffsetMs) ? lyricOffsetMs : 0,
    strumPattern: opts?.strumPattern,
    sectionStrums: opts?.sectionStrums,
    midiFileName: local?.midiName,
    musicXmlFileName: local?.musicXmlName,
    backingUpdatedAt,
    updatedAt: Date.now(),
  };

  const metaBlob = new Blob([JSON.stringify(meta)], { type: "application/json" });
  tasks.push(
    uploadBytes(ref(storage, `guitar-practice/${uid}/${songId}/meta.json`), metaBlob, {
      contentType: "application/json",
    })
  );

  await Promise.allSettled(tasks);
}

/**
 * Local-first media resolver (with full PC -> iPad/Mobile Cloud Sync):
 * 1. Syncs lightweight meta.json (scoreOffsetMs, lyricOffsetMs, sectionStrums, backingUpdatedAt).
 * 2. Downloads missing MP3, Vocal Stem, MIDI (.mid), and MusicXML (.musicxml) from Firebase Storage
 *    and caches them in IndexedDB (0 repeat Firebase egress).
 */
export async function resolveSongMedia(
  song: Song,
  onStatus?: (msg: string | null) => void
): Promise<(LocalMediaAsset & { syncMeta?: CloudSyncMeta }) | undefined> {
  const local = await getLocalMedia(song.id);
  const storage = getFirebaseStorage();
  const uid = song.ownerId;

  let backingBlob = local?.backingTrackBlob;
  let backingName = local?.backingTrackName ?? song.backingFileName ?? undefined;
  let backingMime = local?.backingTrackMime ?? song.backingMime ?? undefined;
  let vocalBlob = local?.vocalStemBlob;
  let vocalName = local?.vocalStemName ?? song.vocalFileName ?? undefined;
  let midiBlob = local?.midiBlob;
  let midiName = local?.midiName;
  let musicXmlBlob = local?.musicXmlBlob;
  let musicXmlName = local?.musicXmlName;
  let syncMeta: CloudSyncMeta | undefined;

  // 1. Fetch Cloud sync metadata (offsets, section strums, trimmed backing timestamp)
  if (uid && storage) {
    try {
      const metaBlob = await getBlob(ref(storage, `guitar-practice/${uid}/${song.id}/meta.json`));
      const text = await metaBlob.text();
      syncMeta = JSON.parse(text) as CloudSyncMeta;

      if (typeof window !== "undefined") {
        if (typeof syncMeta.scoreOffsetMs === "number" && Number.isFinite(syncMeta.scoreOffsetMs)) {
          window.localStorage.setItem(
            `guitar-studio-score-offset-${song.id}`,
            String(Math.round(syncMeta.scoreOffsetMs))
          );
        }
        if (typeof syncMeta.lyricOffsetMs === "number" && Number.isFinite(syncMeta.lyricOffsetMs)) {
          window.localStorage.setItem(
            `guitar-studio-lyric-offset-${song.id}`,
            String(Math.round(syncMeta.lyricOffsetMs))
          );
        }
        if (syncMeta.strumPattern || syncMeta.sectionStrums) {
          saveLocalStrumMeta(song.id, syncMeta.strumPattern, syncMeta.sectionStrums);
        }
      }
      if (syncMeta.midiFileName) midiName = syncMeta.midiFileName;
      if (syncMeta.musicXmlFileName) musicXmlName = syncMeta.musicXmlFileName;
    } catch {
      // meta.json may not exist yet for older songs
    }
  }

  const cloudBackingIsNewer =
    Boolean(syncMeta?.backingUpdatedAt) &&
    (!local?.updatedAt || (syncMeta?.backingUpdatedAt ?? 0) > local.updatedAt);

  if ((!backingBlob || cloudBackingIsNewer) && song.backingStoragePath && storage) {
    try {
      onStatus?.("กำลังโหลด Backing Track จาก Cloud มาเก็บในเครื่อง...");
      const downloaded = await getBlob(ref(storage, song.backingStoragePath));
      const mime = downloaded.type || backingMime || "audio/mpeg";
      const name = backingName || "Backing Track";
      await saveBackingTrack(song.id, downloaded, name, mime);
      backingBlob = downloaded;
      backingName = name;
      backingMime = mime;
    } catch (err) {
      console.error("Failed to download backing track from Firebase Storage:", err);
    } finally {
      onStatus?.(null);
    }
  }

  if (!vocalBlob && song.vocalStoragePath && storage) {
    try {
      const downloaded = await getBlob(ref(storage, song.vocalStoragePath));
      const name = vocalName || "Vocal Stem";
      await saveVocalStem(song.id, downloaded, name);
      vocalBlob = downloaded;
      vocalName = name;
    } catch (err) {
      console.error("Failed to download vocal stem from Firebase Storage:", err);
    }
  }

  if (!midiBlob && uid && storage && (syncMeta?.midiFileName || !local)) {
    try {
      onStatus?.("กำลังโหลดไฟล์ MIDI จาก Cloud...");
      const downloaded = await getBlob(ref(storage, `guitar-practice/${uid}/${song.id}/midi`));
      const name = midiName || "track.mid";
      await saveMidiTrack(song.id, downloaded, name);
      midiBlob = downloaded;
      midiName = name;
    } catch {
      // No MIDI uploaded for this song
    } finally {
      onStatus?.(null);
    }
  }

  if (!musicXmlBlob && uid && storage && (syncMeta?.musicXmlFileName || !local)) {
    try {
      onStatus?.("กำลังโหลดไฟล์ TAB/MusicXML จาก Cloud...");
      const downloaded = await getBlob(ref(storage, `guitar-practice/${uid}/${song.id}/musicxml`));
      const name = musicXmlName || "score.musicxml";
      await saveMusicXmlTrack(song.id, downloaded, name);
      musicXmlBlob = downloaded;
      musicXmlName = name;
    } catch {
      // No MusicXML uploaded for this song
    } finally {
      onStatus?.(null);
    }
  }

  if (!backingBlob && !vocalBlob && !midiBlob && !musicXmlBlob && !syncMeta) {
    return local;
  }

  return {
    ...local,
    songId: song.id,
    backingTrackBlob: backingBlob,
    backingTrackName: backingName,
    backingTrackMime: backingMime,
    vocalStemBlob: vocalBlob,
    vocalStemName: vocalName,
    midiBlob,
    midiName,
    musicXmlBlob,
    musicXmlName,
    syncMeta,
    updatedAt: Date.now(),
  };
}
