"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Plus,
  Search,
  Copy,
  Trash2,
  Play,
  Upload,
  Music2,
  HardDrive,
  Cloud,
  LogIn,
  LogOut,
  Save,
  Sparkles,
  FileAudio,
  CheckCircle2,
  BookOpen,
  Library,
  X,
  ImagePlus,
  Loader2,
  ArrowRight,
  ArrowLeft,
} from "lucide-react";
import type { ChordEvent, MediaType, Song, StrumPatternId } from "@/types/studio";
import { mergeSubLyricsIntoChordText, parseChordSheet } from "@/lib/chord-parser";
import { STRUM_PATTERNS } from "@/lib/strum-patterns";
import { useAuth } from "@/lib/auth-context";
import {
  createCloudSong,
  deleteCloudSong,
  duplicateCloudSong,
  listCloudSongs,
  resolveSongMedia,
  syncFullSongBundleToCloud,
  updateCloudSong,
  uploadBackingTrackToCloud,
  uploadMidiToCloud,
  uploadMusicXmlToCloud,
  uploadVocalStemToCloud,
} from "@/lib/cloud-songs";
import {
  createSong,
  deleteLocalMedia,
  deleteSong,
  duplicateSong,
  listSongs,
  saveBackingTrack,
  saveMidiTrack,
  saveMusicXmlTrack,
  saveVocalStem,
  updateSong,
} from "@/lib/local-db";
import {
  alignLyricsToMusicXmlChords,
  buildChordTextFromXmlChords,
  parseMusicXmlScore,
  parseSongMetaFromFilename,
} from "@/lib/musicxml-parser";
import { withBasePath } from "@/lib/asset-path";
import { extractWaveformPeaks, type WaveformData } from "@/lib/audio/backing-engine";
import { analyzeAudioFile } from "@/lib/audio/audio-analyzer";
import {
  generateChordsWithAI,
  ocrChordSheetFromImages,
} from "@/lib/ai-chord-helper";
import { TapToSyncEditor } from "@/components/TapToSyncEditor";
import { GuitarTunerPanel } from "@/components/GuitarTunerPanel";
import { AboutGuideModal } from "@/components/AboutGuideModal";
import { GoogleSignInModal } from "@/components/GoogleSignInModal";
import { AppFooter } from "@/components/AppFooter";
import { APP_VERSION, BUILD_SHA } from "@/lib/build-info";

const DEFAULT_TEMPLATE = `[Verse 1]
[C]พิมพ์เนื้อเพลงพร้อมคอร์ด [G]ในวงเล็บเหลี่ยม
[Am]หรือวางบรรทัดคอร์ดด้านบน [F]แล้ววางเนื้อร้องบรรทัดล่างก็ได้

[Chorus]
C          G
ระบบจะแยกคอร์ดอัตโนมัติ
Am         F          G        C
พร้อมส่งเข้าโหมด Tap-to-Sync และ Blueprint Studio`;

export function SongManagerClient() {
  const router = useRouter();
  const {
    user,
    loading: authLoading,
    firebaseConfigured,
    authError,
    signInWithGoogle,
    signInWithGoogleIdToken,
    signOutUser,
  } = useAuth();
  const [songs, setSongs] = useState<Song[]>([]);
  const [loadingSongs, setLoadingSongs] = useState(true);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Load songs from Firestore when signed in, or IndexedDB when signed out
  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    setLoadingSongs(true);

    const load = async () => {
      try {
        if (user) {
          let cloudSongs = await listCloudSongs(user.uid);
          if (cloudSongs.length === 0) {
            const seeded = await createCloudSong(user.uid, {
              title: "เช้าวันใหม่ (Demo Blueprint)",
              artist: "Guitar Blueprint Studio",
              bpm: 84,
              transpose: 0,
              strumPattern: "pop",
              rawChordText: DEFAULT_TEMPLATE,
              mediaType: "none",
            });
            cloudSongs = [seeded];
          }
          if (cancelled) return;
          setSongs(cloudSongs);
          setSelectedId((prev) =>
            prev && cloudSongs.some((s) => s.id === prev) ? prev : cloudSongs[0]?.id ?? null
          );
        } else {
          const localSongs = await listSongs();
          if (cancelled) return;
          setSongs(localSongs);
          setSelectedId((prev) =>
            prev && localSongs.some((s) => s.id === prev) ? prev : localSongs[0]?.id ?? null
          );
        }
      } catch (err) {
        console.error("Failed to load songs:", err);
        const fallback = await listSongs().catch(() => []);
        if (!cancelled) {
          setSongs(fallback);
          setSelectedId((prev) =>
            prev && fallback.some((s) => s.id === prev) ? prev : fallback[0]?.id ?? null
          );
          setStatusMsg("เชื่อมต่อ Firestore ไม่ได้ (แสดงเพลงในเครื่องแทน — ตรวจ Firestore Rules)");
        }
      } finally {
        if (!cancelled) setLoadingSongs(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [user, authLoading]);

  // Editor form state
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [bpm, setBpm] = useState(84);
  const [transpose, setTranspose] = useState(0);
  const [strumPattern, setStrumPattern] = useState<StrumPatternId>("pop");
  const [sectionStrums, setSectionStrums] = useState<Record<string, StrumPatternId>>({});
  const [rawChordText, setRawChordText] = useState("");
  const [mediaType, setMediaType] = useState<MediaType>("none");
  const [chordEvents, setChordEvents] = useState<ChordEvent[]>([]);

  // Local IndexedDB media state
  const [backingBlob, setBackingBlob] = useState<Blob | null>(null);
  const [backingName, setBackingName] = useState<string>("");
  const [vocalName, setVocalName] = useState<string>("");
  const [musicXmlName, setMusicXmlName] = useState<string>("");
  const [musicXmlSummary, setMusicXmlSummary] = useState<string>("");
  const [midiName, setMidiName] = useState<string>("");
  const [importingXml, setImportingXml] = useState(false);
  const [waveform, setWaveform] = useState<WaveformData | null>(null);
  const [decodingAudio, setDecodingAudio] = useState(false);

  const [saving, setSaving] = useState(false);
  const [aiGenerating, setAiGenerating] = useState(false);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [subLyricOpen, setSubLyricOpen] = useState(false);
  const [subLyricDraft, setSubLyricDraft] = useState("");
  const ocrInputRef = React.useRef<HTMLInputElement | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"step1" | "step2" | "step3" | "tuner">("step1");
  const [aboutOpen, setAboutOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [signInModalOpen, setSignInModalOpen] = useState(false);

  const selectedSong = useMemo(
    () => songs.find((s) => s.id === selectedId) ?? null,
    [songs, selectedId]
  );

  // Sync form when selectedSong changes
  useEffect(() => {
    if (!selectedSong) return;
    setTitle(selectedSong.title);
    setArtist(selectedSong.artist ?? "");
    setBpm(selectedSong.bpm);
    setTranspose(selectedSong.transpose);
    setStrumPattern((selectedSong.strumPattern as StrumPatternId) || "pop");
    setSectionStrums(selectedSong.sectionStrums ?? {});
    setRawChordText(selectedSong.rawChordText);
    setMediaType(selectedSong.mediaType === "youtube" ? "none" : selectedSong.mediaType);
    setChordEvents(selectedSong.chordEvents ?? []);

    let cancelled = false;
    resolveSongMedia(selectedSong, (msg) => {
      if (!cancelled && msg) setStatusMsg(msg);
    }).then(async (asset) => {
      if (cancelled) return;
      let blob = asset?.backingTrackBlob ?? null;
      let name = asset?.backingTrackName ?? "";

      if (!blob && selectedSong.title.includes("แพ้ทาง")) {
        try {
          const res = await fetch(withBasePath("/dev-audio/pae-tang.mp3"));
          if (res.ok) {
            const fetched = await res.blob();
            await saveBackingTrack(
              selectedSong.id,
              fetched,
              "แพ้ทาง - LABANOON.mp3",
              "audio/mpeg"
            );
            blob = fetched;
            name = "แพ้ทาง - LABANOON.mp3";
            if (!cancelled) setMediaType("local-audio");
          }
        } catch {
          // ignore
        }
      }

      if (cancelled) return;
      setMusicXmlName(asset?.musicXmlName ?? "");
      setMusicXmlSummary("");
      setMidiName(asset?.midiName ?? "");
      if (blob) {
        setBackingBlob(blob);
        setBackingName(name || "Local Backing Track");
        setVocalName(asset?.vocalStemName ?? "");
        setDecodingAudio(true);
        try {
          const wf = await extractWaveformPeaks(blob, 700);
          if (!cancelled) setWaveform(wf);
        } catch {
          if (!cancelled) setWaveform(null);
        } finally {
          if (!cancelled) setDecodingAudio(false);
        }
      } else {
        setBackingBlob(null);
        setBackingName("");
        setVocalName(asset?.vocalStemName ?? "");
        setWaveform(null);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [selectedSong]);

  // Live smart parser preview
  const parsed = useMemo(
    () => parseChordSheet(rawChordText, bpm, chordEvents),
    [rawChordText, bpm, chordEvents]
  );

  const filteredSongs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return songs;
    return songs.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.artist ?? "").toLowerCase().includes(q) ||
        s.uniqueChords.some((c) => c.toLowerCase().includes(q))
    );
  }, [songs, search]);

  const handleCreateSong = async () => {
    setSaving(true);
    try {
      const payload = {
        title: "เพลงใหม่ (Untitled)",
        artist: "",
        bpm: 84,
        transpose: 0,
        strumPattern: "pop",
        rawChordText: DEFAULT_TEMPLATE,
        mediaType: "none" as MediaType,
      };
      const created = user
        ? await createCloudSong(user.uid, payload)
        : await createSong(payload);
      setSongs((prev) => [created, ...prev]);
      setSelectedId(created.id);
      setStatusMsg(user ? "สร้างเพลงใหม่บน Cloud แล้ว" : "สร้างเพลงใหม่แล้ว");
    } catch {
      setStatusMsg("สร้างเพลงไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSong = async (overrideEvents?: ChordEvent[]) => {
    if (!selectedId) return;
    setSaving(true);
    try {
      const eventsToSave = overrideEvents ?? parsed.chordEvents;
      const patch = {
        title,
        artist: artist || null,
        bpm,
        transpose,
        strumPattern,
        sectionStrums,
        rawChordText,
        uniqueChords: parsed.uniqueChords,
        chordEvents: eventsToSave,
        mediaType,
        youtubeUrl: null,
      };
      const updated = user
        ? await updateCloudSong(user.uid, selectedId, patch)
        : await updateSong(selectedId, patch);
      if (!updated) throw new Error("Update failed");
      if (user) {
        await syncFullSongBundleToCloud(user.uid, selectedId, {
          strumPattern,
          sectionStrums,
          forceUploadBacking: Boolean(backingName?.includes("-trimmed")),
        }).catch(() => undefined);
      }
      setSongs((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setChordEvents(updated.chordEvents);
      setStatusMsg(
        user
          ? "บันทึกขึ้น Cloud ครบทุกไฟล์ (Firestore + MIDI/TAB + Offset) พร้อมเปิดบน iPad/มือถือแล้ว"
          : "บันทึกข้อมูลและ Timestamps เรียบร้อย"
      );
    } catch {
      setStatusMsg("บันทึกไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  };

  const handleOpenPracticeStudio = async (songId: string) => {
    if (selectedId === songId) {
      await handleSaveSong();
    }
    router.push(`/play?id=${encodeURIComponent(songId)}`);
  };

  const handleDuplicate = async (id: string) => {
    const copy = user
      ? await duplicateCloudSong(user.uid, id)
      : await duplicateSong(id);
    if (!copy) return;
    setSongs((prev) => [copy, ...prev]);
    setSelectedId(copy.id);
  };

  const handleDelete = async (id: string) => {
    const ok = user
      ? await deleteCloudSong(user.uid, id)
      : await deleteSong(id);
    if (!ok) return;
    if (!user) await deleteLocalMedia(id);
    setSongs((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (selectedId === id) {
        setSelectedId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const handleAiGenerateForCurrentSong = async () => {
    if (!selectedId) return;
    setAiGenerating(true);
    setStatusMsg(
      backingBlob
        ? "AI กำลังฟังไฟล์เสียงและแกะคอร์ด + เนื้อเพลง..."
        : "AI กำลังหาคอร์ดและเนื้อเพลงจากชื่อเพลง..."
    );
    try {
      const aiRes = await generateChordsWithAI({
        file: backingBlob,
        mimeType: backingBlob?.type || "audio/mpeg",
        title: title || selectedSong?.title || "",
        artist: artist || selectedSong?.artist || "",
        bpm,
      });

      setTitle(aiRes.title);
      setArtist(aiRes.artist);
      setBpm(aiRes.bpm);
      setStrumPattern(aiRes.strumPattern);
      setRawChordText(aiRes.rawChordText);

      const reparsed = parseChordSheet(aiRes.rawChordText, aiRes.bpm, []);
      setChordEvents(reparsed.chordEvents);

      const patch = {
        title: aiRes.title,
        artist: aiRes.artist || null,
        bpm: aiRes.bpm,
        transpose,
        strumPattern: aiRes.strumPattern,
        rawChordText: aiRes.rawChordText,
        uniqueChords: reparsed.uniqueChords,
        chordEvents: reparsed.chordEvents,
        mediaType,
        youtubeUrl: null,
      };
      const updated = user
        ? await updateCloudSong(user.uid, selectedId, patch)
        : await updateSong(selectedId, patch);
      if (updated) {
        setSongs((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      }
      setStatusMsg(
        `AI แกะคอร์ดสำเร็จ (${reparsed.uniqueChords.length} คอร์ด · BPM ${aiRes.bpm}) และบันทึกแล้ว`
      );
    } catch (err) {
      setStatusMsg(
        err instanceof Error ? err.message : "AI แกะคอร์ดไม่สำเร็จ"
      );
    } finally {
      setAiGenerating(false);
    }
  };

  const handleOcrChordImages = async (files: FileList | File[]) => {
    const imageFiles = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (imageFiles.length === 0 || !selectedId) return;

    setOcrLoading(true);
    setStatusMsg(`กำลัง OCR อ่านคอร์ดและเนื้อเพลงจากรูปภาพ (${imageFiles.length} รูป)...`);
    try {
      const res = await ocrChordSheetFromImages({
        images: imageFiles.map((f) => ({ blob: f, mimeType: f.type || "image/png" })),
        fallbackTitle: title && title !== "เพลงใหม่ (Untitled)" ? title : "",
        fallbackArtist: artist || "",
        fallbackBpm: bpm,
      });

      const nextTitle =
        res.title && res.title !== "Untitled Song"
          ? res.title
          : title || selectedSong?.title || "เพลงใหม่";
      const nextArtist = res.artist || artist;
      const nextBpm = bpm > 40 ? bpm : res.bpm;
      const nextRawChordText = res.rawChordText.trim()
        ? res.rawChordText
        : rawChordText;

      setTitle(nextTitle);
      setArtist(nextArtist);
      setStrumPattern(res.strumPattern);
      if (res.rawChordText.trim()) {
        setRawChordText(nextRawChordText);
      }

      const reparsed = parseChordSheet(
        nextRawChordText,
        nextBpm,
        res.rawChordText.trim() ? [] : chordEvents
      );
      setChordEvents(reparsed.chordEvents);

      const patch = {
        title: nextTitle,
        artist: nextArtist || null,
        bpm: nextBpm,
        transpose,
        strumPattern: res.strumPattern,
        rawChordText: nextRawChordText,
        uniqueChords: reparsed.uniqueChords,
        chordEvents: reparsed.chordEvents,
        mediaType,
        youtubeUrl: null,
      };
      const updated = user
        ? await updateCloudSong(user.uid, selectedId, patch)
        : await updateSong(selectedId, patch);
      if (updated) {
        setSongs((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      }
      const tuningText = res.tuningLabel
        ? ` · ${res.tuningLabel} (Auto-Sync รองรับอัตโนมัติ)`
        : res.capoFret && res.capoFret > 0
        ? ` · Capo เฟรต ${res.capoFret} (Auto-Sync รองรับอัตโนมัติ)`
        : "";
      setStatusMsg(
        res.rawChordText.trim()
          ? `OCR สำเร็จ: ${nextTitle}${nextArtist ? ` — ${nextArtist}` : ""} (${reparsed.uniqueChords.length} คอร์ด)${tuningText}`
          : `OCR ข้อมูลเพลงสำเร็จ: ${nextTitle}${nextArtist ? ` — ${nextArtist}` : ""}${tuningText} (วางรูปเนื้อเพลงต่อได้เลย)`
      );
    } catch (err) {
      setStatusMsg(
        err instanceof Error ? err.message : "OCR อ่านรูปคอร์ดไม่สำเร็จ"
      );
    } finally {
      setOcrLoading(false);
      if (ocrInputRef.current) ocrInputRef.current.value = "";
    }
  };

  const handleChordTextareaPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedImages: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) pastedImages.push(f);
      }
    }
    if (pastedImages.length > 0) {
      e.preventDefault();
      void handleOcrChordImages(pastedImages);
    }
  };

  const handleQuickCreateFromAudio = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const nextType: MediaType = file.type.startsWith("video/")
      ? "local-video"
      : "local-audio";

    setSaving(true);
    setDecodingAudio(true);
    setStatusMsg(`กำลังวิเคราะห์ชื่อเพลงและ BPM จาก ${file.name}...`);

    try {
      const analyzed = await analyzeAudioFile(file);

      let finalTitle = analyzed.title;
      let finalArtist = analyzed.artist;
      let finalBpm = analyzed.bpm;
      let finalStrum: StrumPatternId = "pop";
      let finalRawText = DEFAULT_TEMPLATE;
      let aiNote = "";

      if (firebaseConfigured) {
        setAiGenerating(true);
        setStatusMsg(
          `พบ BPM ~${analyzed.bpm} · AI กำลังฟังเพลงและแกะคอร์ด + เนื้อเพลง...`
        );
        try {
          const aiRes = await generateChordsWithAI({
            file,
            mimeType: file.type || "audio/mpeg",
            title: analyzed.title,
            artist: analyzed.artist,
            bpm: analyzed.bpm,
          });
          finalTitle = aiRes.title;
          finalArtist = aiRes.artist;
          finalBpm = aiRes.bpm;
          finalStrum = aiRes.strumPattern;
          finalRawText = aiRes.rawChordText;
          aiNote = " + AI แกะคอร์ดแล้ว";
        } catch (err) {
          aiNote =
            err instanceof Error
              ? ` (ข้าม AI: ${err.message})`
              : " (ข้าม AI)";
        } finally {
          setAiGenerating(false);
        }
      }

      const payload = {
        title: finalTitle,
        artist: finalArtist || null,
        bpm: finalBpm,
        transpose: 0,
        strumPattern: finalStrum,
        rawChordText: finalRawText,
        mediaType: nextType,
      };

      let created = user
        ? await createCloudSong(user.uid, payload)
        : await createSong(payload);

      await saveBackingTrack(created.id, file, file.name, file.type || "audio/mpeg");

      if (user) {
        setStatusMsg(
          `กำลังอัปโหลด ${file.name} ขึ้น Cloud...`
        );
        try {
          const { storagePath } = await uploadBackingTrackToCloud(
            user.uid,
            created.id,
            file
          );
          created = {
            ...created,
            backingStoragePath: storagePath,
            backingFileName: file.name,
            backingMime: file.type || "audio/mpeg",
          };
          setStatusMsg(
            `สร้าง "${created.title}" (BPM ~${finalBpm})${aiNote} + อัปโหลดขึ้น Cloud แล้ว`
          );
        } catch {
          setStatusMsg(
            `สร้าง "${created.title}" (BPM ~${finalBpm})${aiNote} ในเครื่องแล้ว แต่อัปโหลด Storage ไม่สำเร็จ`
          );
        }
      } else {
        setStatusMsg(
          `สร้าง "${created.title}" (BPM ~${finalBpm})${aiNote} และโหลดไฟล์เสียงแล้ว`
        );
      }

      setSongs((prev) => [created, ...prev]);
      setSelectedId(created.id);
      setBackingBlob(file);
      setBackingName(file.name);
      setWaveform(analyzed.waveform);
      setActiveTab("step1");
    } catch {
      setStatusMsg("สร้างเพลงจากไฟล์เสียงไม่สำเร็จ");
    } finally {
      setDecodingAudio(false);
      setSaving(false);
    }
  };

  const handleBackingFileUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !selectedId) return;

    const nextType: MediaType = file.type.startsWith("video/")
      ? "local-video"
      : "local-audio";

    await saveBackingTrack(selectedId, file, file.name, file.type);
    setBackingBlob(file);
    setBackingName(file.name);
    setMediaType(nextType);
    setDecodingAudio(true);

    let wfDuration = "";
    let detectedBpm: number | null = null;
    try {
      const analyzed = await analyzeAudioFile(file);
      setWaveform(analyzed.waveform);
      if (analyzed.durationSec > 0) {
        wfDuration = ` (${analyzed.durationSec.toFixed(1)}s · BPM ~${analyzed.bpm})`;
      }
      detectedBpm = analyzed.bpm;

      // Auto-fill title/artist/BPM if still using default template values
      const shouldAutoFillMeta =
        title.trim() === "" || title.trim() === "เพลงใหม่ (Untitled)";
      if (shouldAutoFillMeta) {
        setTitle(analyzed.title);
        if (!artist.trim() && analyzed.artist) setArtist(analyzed.artist);
        setBpm(analyzed.bpm);
        const metaPatch = {
          title: analyzed.title,
          artist: artist.trim() || analyzed.artist || null,
          bpm: analyzed.bpm,
          mediaType: nextType,
        };
        const updated = user
          ? await updateCloudSong(user.uid, selectedId, metaPatch)
          : await updateSong(selectedId, metaPatch);
        if (updated) {
          setSongs((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        }
      }
    } catch {
      setWaveform(null);
    } finally {
      setDecodingAudio(false);
    }

    if (user) {
      setSaving(true);
      setStatusMsg(`กำลังอัปโหลด ${file.name} ขึ้น Firebase Storage...`);
      try {
        const { storagePath } = await uploadBackingTrackToCloud(user.uid, selectedId, file);
        setSongs((prev) =>
          prev.map((s) =>
            s.id === selectedId
              ? {
                  ...s,
                  mediaType: nextType,
                  backingStoragePath: storagePath,
                  backingFileName: file.name,
                  backingMime: file.type || "audio/mpeg",
                }
              : s
          )
        );
        setStatusMsg(`อัปโหลดขึ้น Cloud + เก็บในเครื่องแล้ว${wfDuration}`);
      } catch {
        setStatusMsg(`เก็บในเครื่องแล้ว${wfDuration} แต่อัปโหลดขึ้น Cloud ไม่สำเร็จ (ตรวจ Storage Rules/CORS)`);
      } finally {
        setSaving(false);
      }
    } else {
      setStatusMsg(
        `โหลดไฟล์ ${file.name} ลงเครื่องแล้ว${wfDuration}${detectedBpm ? "" : ""}`
      );
    }
  };

  const handleVocalStemUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !selectedId) return;
    await saveVocalStem(selectedId, file, file.name);
    setVocalName(file.name);
    if (user) {
      setSaving(true);
      setStatusMsg(`กำลังอัปโหลด Vocal Stem ขึ้น Cloud...`);
      try {
        const { storagePath } = await uploadVocalStemToCloud(user.uid, selectedId, file);
        setSongs((prev) =>
          prev.map((s) =>
            s.id === selectedId
              ? { ...s, vocalStoragePath: storagePath, vocalFileName: file.name }
              : s
          )
        );
        setStatusMsg(`อัปโหลด Vocal Stem (${file.name}) ขึ้น Cloud + เครื่องแล้ว`);
      } catch {
        setStatusMsg(`บันทึก Vocal Stem ในเครื่องแล้ว แต่อัปโหลดขึ้น Cloud ไม่สำเร็จ`);
      } finally {
        setSaving(false);
      }
    } else {
      setStatusMsg(`บันทึก Vocal Stem (${file.name}) สำหรับ A/B Compare แล้ว`);
    }
  };

  const handleMusicXmlUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !selectedId) return;

    setImportingXml(true);
    setStatusMsg(`กำลังอ่านสกอร์ MusicXML "${file.name}"...`);
    try {
      const xmlText = await file.text();
      const score = parseMusicXmlScore(xmlText);

      if (user) {
        await uploadMusicXmlToCloud(user.uid, selectedId, file, file.name).catch(() =>
          saveMusicXmlTrack(selectedId, file, file.name)
        );
      } else {
        await saveMusicXmlTrack(selectedId, file, file.name);
      }
      setMusicXmlName(file.name);
      setBpm(score.bpm);

      let nextRawText = rawChordText;
      let nextEvents = parsed.chordEvents;
      let alignNote = "";

      const hasExistingLyrics =
        parsed.chordEvents.length > 0 &&
        rawChordText.trim() !== DEFAULT_TEMPLATE.trim();

      if (hasExistingLyrics && score.rhythmChords.length > 0) {
        const { aligned, matchedCount } = alignLyricsToMusicXmlChords(
          parsed.chordEvents,
          score.rhythmChords,
          score.durationMs
        );
        nextEvents = aligned;
        setChordEvents(aligned);
        alignNote = ` · ซิงก์คอร์ด+เนื้อเพลงแล้ว ${matchedCount}/${aligned.length} จุด`;
      } else if (score.rhythmChords.length > 0) {
        nextRawText = buildChordTextFromXmlChords(score.rhythmChords, score.lyrics);
        setRawChordText(nextRawText);
        const reparsed = parseChordSheet(nextRawText, score.bpm);
        nextEvents = reparsed.chordEvents.map((ev, idx) => ({
          ...ev,
          timestampMs: score.rhythmChords[idx]?.timestampMs ?? ev.timestampMs,
        }));
        setChordEvents(nextEvents);
        alignNote = ` · สร้างคอร์ดจากสกอร์ ${nextEvents.length} จุด`;
      }

      const summary = `${score.bpm} BPM · ${score.parts.length} แทร็ก · โซโล่ ${score.soloTabEvents.length} โน้ต${alignNote}`;
      setMusicXmlSummary(summary);

      const reparsedForSave = parseChordSheet(nextRawText, score.bpm, nextEvents);
      const patch = {
        title,
        artist: artist || null,
        bpm: score.bpm,
        transpose,
        strumPattern,
        sectionStrums,
        rawChordText: nextRawText,
        uniqueChords: reparsedForSave.uniqueChords,
        chordEvents: nextEvents,
        mediaType,
        youtubeUrl: null,
      };
      const updated = user
        ? await updateCloudSong(user.uid, selectedId, patch)
        : await updateSong(selectedId, patch);
      if (updated) {
        setSongs((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      }
      setStatusMsg(`นำเข้า MusicXML สำเร็จ (${summary})`);
    } catch (err) {
      setStatusMsg(
        err instanceof Error ? err.message : "อ่านไฟล์ MusicXML ไม่สำเร็จ"
      );
    } finally {
      setImportingXml(false);
    }
  };

  const handleMidiUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !selectedId) return;
    if (user) {
      setStatusMsg(`กำลังอัปโหลด MIDI "${file.name}" ขึ้น Cloud...`);
      await uploadMidiToCloud(user.uid, selectedId, file, file.name).catch(() =>
        saveMidiTrack(selectedId, file, file.name)
      );
      setMidiName(file.name);
      setStatusMsg(`อัปโหลดไฟล์ MIDI "${file.name}" ขึ้น Cloud + เครื่องแล้ว`);
    } else {
      await saveMidiTrack(selectedId, file, file.name);
      setMidiName(file.name);
      setStatusMsg(`บันทึกไฟล์ MIDI "${file.name}" ลงเครื่องแล้ว`);
    }
  };

  // Batch import multiple MP3 + MusicXML + MIDI files (e.g. entire RAW_SONG folder at once)
  const handleBatchImportFiles = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const fileList = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (fileList.length === 0) return;

    type SongBundle = {
      title: string;
      artist: string;
      pairKey: string;
      mp3?: File;
      xml?: File;
      mid?: File;
    };

    const bundles = new Map<string, SongBundle>();
    for (const file of fileList) {
      const lower = file.name.toLowerCase();
      const meta = parseSongMetaFromFilename(file.name);
      if (meta.isDuplicateCopy || !meta.pairKey) continue;

      const existing = bundles.get(meta.pairKey) ?? {
        title: meta.title,
        artist: meta.artist,
        pairKey: meta.pairKey,
      };
      if (!existing.artist && meta.artist) existing.artist = meta.artist;

      if (lower.endsWith(".musicxml") || lower.endsWith(".xml")) {
        // Prefer larger/richer XML if two versions exist (e.g. newer multi-track export)
        if (!existing.xml || file.size > existing.xml.size) {
          existing.xml = file;
        }
      } else if (lower.endsWith(".mp3") || lower.endsWith(".wav") || lower.endsWith(".mp4")) {
        if (!existing.mp3 || file.size > existing.mp3.size) {
          existing.mp3 = file;
        }
      } else if (lower.endsWith(".mid") || lower.endsWith(".midi")) {
        existing.mid = file;
      }
      bundles.set(meta.pairKey, existing);
    }

    const list = Array.from(bundles.values()).filter((b) => b.xml || b.mp3);
    if (list.length === 0) {
      setStatusMsg("ไม่พบไฟล์ .mp3 หรือ .musicxml ที่นำเข้าได้");
      return;
    }

    setSaving(true);
    setLibraryOpen(false);
    let currentSongs = [...songs];
    let createdCount = 0;
    let updatedCount = 0;
    let failedCount = 0;
    let lastSongId = selectedId;

    try {
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        setStatusMsg(
          `กำลังนำเข้า ${i + 1}/${list.length}: ${b.title}${b.artist ? ` (${b.artist})` : ""}...`
        );
        try {

        const matchSong = currentSongs.find(
          (s) => parseSongMetaFromFilename(s.title).pairKey === b.pairKey
        );

        let scoreBpm = matchSong?.bpm ?? 90;
        let parsedScore: ReturnType<typeof parseMusicXmlScore> | null = null;
        if (b.xml) {
          try {
            parsedScore = parseMusicXmlScore(await b.xml.text());
            scoreBpm = parsedScore.bpm;
          } catch {
            parsedScore = null;
          }
        }

        let nextRawText = matchSong?.rawChordText ?? "";
        let nextStrum: StrumPatternId =
          ((matchSong?.strumPattern as StrumPatternId) || "pop");

        // Fetch lyrics + chords from web via Gemini Search if missing and XML has no embedded lyrics
        const hasRealLyrics =
          nextRawText.trim().length > 20 &&
          nextRawText.trim() !== DEFAULT_TEMPLATE.trim();

        if (!hasRealLyrics) {
          if (parsedScore && parsedScore.lyrics.length >= 12) {
            nextRawText = buildChordTextFromXmlChords(
              parsedScore.rhythmChords,
              parsedScore.lyrics
            );
          } else if (firebaseConfigured) {
            setStatusMsg(
              `กำลังนำเข้า ${i + 1}/${list.length}: ${b.title} (ค้นหาเนื้อเพลง + คอร์ด)...`
            );
            try {
              const aiRes = await generateChordsWithAI({
                title: b.title,
                artist: b.artist || undefined,
                bpm: scoreBpm,
              });
              nextRawText = aiRes.rawChordText;
              nextStrum = aiRes.strumPattern;
            } catch {
              // fallback below
            }
          }
          if (!nextRawText.trim()) {
            nextRawText = parsedScore
              ? buildChordTextFromXmlChords(parsedScore.rhythmChords, parsedScore.lyrics)
              : DEFAULT_TEMPLATE;
          }
        }

        const reparsed = parseChordSheet(
          nextRawText,
          scoreBpm,
          matchSong?.chordEvents ?? []
        );
        let finalEvents = reparsed.chordEvents;
        if (parsedScore && parsedScore.rhythmChords.length > 0 && finalEvents.length > 0) {
          const { aligned } = alignLyricsToMusicXmlChords(
            finalEvents,
            parsedScore.rhythmChords,
            parsedScore.durationMs
          );
          finalEvents = aligned;
        }

        let savedSong: Song | null = null;
        if (matchSong) {
          const patch = {
            title: matchSong.title,
            artist: matchSong.artist || b.artist || null,
            bpm: scoreBpm,
            strumPattern: nextStrum,
            rawChordText: nextRawText,
            uniqueChords: reparsed.uniqueChords,
            chordEvents: finalEvents,
            mediaType: b.mp3 ? ("local-audio" as MediaType) : matchSong.mediaType,
          };
          savedSong = user
            ? await updateCloudSong(user.uid, matchSong.id, patch)
            : await updateSong(matchSong.id, patch);
          if (savedSong) {
            updatedCount++;
            currentSongs = currentSongs.map((s) => (s.id === savedSong!.id ? savedSong! : s));
          }
        } else {
          const payload = {
            title: b.title,
            artist: b.artist || null,
            bpm: scoreBpm,
            transpose: 0,
            strumPattern: nextStrum,
            rawChordText: nextRawText,
            uniqueChords: reparsed.uniqueChords,
            chordEvents: finalEvents,
            mediaType: b.mp3 ? ("local-audio" as MediaType) : ("none" as MediaType),
            youtubeUrl: null,
          };
          savedSong = user
            ? await createCloudSong(user.uid, payload)
            : await createSong(payload);
          createdCount++;
          currentSongs = [savedSong, ...currentSongs];
        }

        if (savedSong) {
          lastSongId = savedSong.id;
          if (b.mp3) {
            await saveBackingTrack(
              savedSong.id,
              b.mp3,
              b.mp3.name,
              b.mp3.type || "audio/mpeg"
            );
            if (user) {
              try {
                await uploadBackingTrackToCloud(user.uid, savedSong.id, b.mp3);
              } catch {
                // Local IndexedDB still has the MP3
              }
            }
          }
          if (b.xml) {
            if (user) {
              await uploadMusicXmlToCloud(user.uid, savedSong.id, b.xml, b.xml.name).catch(() =>
                saveMusicXmlTrack(savedSong!.id, b.xml!, b.xml!.name)
              );
            } else {
              await saveMusicXmlTrack(savedSong.id, b.xml, b.xml.name);
            }
          }
          if (b.mid) {
            if (user) {
              await uploadMidiToCloud(user.uid, savedSong.id, b.mid, b.mid.name).catch(() =>
                saveMidiTrack(savedSong!.id, b.mid!, b.mid!.name)
              );
            } else {
              await saveMidiTrack(savedSong.id, b.mid, b.mid.name);
            }
          }
        }
        } catch (songErr) {
          failedCount++;
          console.error(`[Batch Import] Failed on "${b.title}":`, songErr);
        }
      }

      setSongs(currentSongs);
      if (lastSongId) setSelectedId(lastSongId);
      setStatusMsg(
        `นำเข้าเสร็จแล้ว: สร้างใหม่ ${createdCount} · อัปเดต ${updatedCount}${
          failedCount > 0 ? ` · ไม่สำเร็จ ${failedCount}` : ""
        }`
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#0b0c0e] text-[#f5f5f4]">
      {/* Studio Top Header */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#101216]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-2.5 px-3 sm:px-5 py-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#181b21]">
              <Music2 className="h-5 w-5 text-amber-400" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-base font-semibold tracking-tight text-stone-100 whitespace-nowrap">
                  Guitar Studio
                </h1>
                <span
                  className="rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-amber-300 tabular-nums whitespace-nowrap"
                  title={`v${APP_VERSION} · build ${BUILD_SHA}`}
                >
                  v{APP_VERSION} · {BUILD_SHA}
                </span>
              </div>
              {selectedSong ? (
                <p className="truncate text-xs text-zinc-400 leading-tight">
                  กำลังแก้: <span className="text-stone-200 font-medium">{selectedSong.title}</span>
                  {selectedSong.artist ? ` · ${selectedSong.artist}` : ""} · {bpm} BPM
                </p>
              ) : (
                <p className="text-xs text-zinc-400 leading-tight">
                  คลังเพลง · แยกคอร์ด · Tap-to-Sync
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={() => setLibraryOpen(true)}
              className="cursor-pointer ml-1 inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/20 transition-colors whitespace-nowrap"
              title="เปิดเมนูคลังเพลง / เพิ่มเพลงใหม่"
            >
              <Library className="h-3.5 w-3.5" />
              <span>คลังเพลง ({loadingSongs ? "..." : songs.length})</span>
            </button>
            <Link
              href="/scales"
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/20 transition-colors whitespace-nowrap"
              title="เปิดหน้าห้องซ้อมไล่สเกลกีตาร์"
            >
              <Music2 className="h-3.5 w-3.5" />
              <span>ไล่สเกล</span>
            </Link>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAboutOpen(true)}
              className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#181b21] px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:border-amber-500/40 hover:text-amber-300 transition-colors"
              title="คู่มือการใช้งานและข้อมูลระบบ"
            >
              <BookOpen className="h-3.5 w-3.5 text-amber-400" />
              <span className="hidden sm:inline">คู่มือ / About</span>
            </button>

            {firebaseConfigured && (
              user ? (
                <div className="flex items-center gap-1.5">
                  <span className="hidden md:inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-mono border border-emerald-500/30 bg-emerald-500/10 text-emerald-300">
                    <Cloud className="h-3 w-3" />
                    {user.email || "Cloud Sync"}
                  </span>
                  <button
                    type="button"
                    onClick={() => void signOutUser()}
                    className="cursor-pointer inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#181b21] px-2.5 py-1.5 text-xs text-zinc-300 hover:border-white/20 hover:text-white transition-colors"
                    title="ออกจากระบบ"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">ออก</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setSignInModalOpen(true)}
                  disabled={authLoading}
                  className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#181b21] px-3 py-1.5 text-xs font-medium text-stone-100 hover:border-amber-500/50 hover:text-amber-300 transition-colors"
                >
                  <LogIn className="h-3.5 w-3.5 text-amber-400" />
                  <span>Sign in</span>
                </button>
              )
            )}

            {!user && (
              <span className="hidden md:inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-mono border border-white/10 bg-[#181b21] text-zinc-400">
                <HardDrive className="h-3 w-3" />
                Local Only
              </span>
            )}

            {selectedId && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleOpenPracticeStudio(selectedId)}
                className="cursor-pointer hidden sm:inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-amber-400 transition-colors disabled:opacity-60"
              >
                <Play className="h-4 w-4 fill-current" />
                เข้าห้องซ้อม
              </button>
            )}
          </div>
        </div>
        {authError && (
          <div className="border-t border-red-500/30 bg-red-500/10 px-4 py-1.5 text-center text-xs text-red-300">
            {authError}
          </div>
        )}
      </header>

      {/* Song Library Slide-Over Drawer */}
      {libraryOpen && (
        <div
          className="fixed inset-0 z-50 flex bg-black/70 backdrop-blur-sm"
          onClick={() => setLibraryOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="คลังเพลง"
        >
          <aside
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm h-full bg-[#111318] border-r border-white/10 p-4 flex flex-col gap-3 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2 pb-1 border-b border-white/[0.08]">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-stone-100">
                <Library className="h-4 w-4 text-amber-400" />
                คลังเพลง ({loadingSongs ? "..." : songs.length})
              </span>
              <button
                type="button"
                onClick={() => setLibraryOpen(false)}
                className="cursor-pointer inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-[#181b21] text-zinc-400 hover:text-white"
                aria-label="ปิดคลังเพลง"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-2">
              <label
                className={`cursor-pointer flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-500/15 border border-amber-500/40 px-3 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 transition-colors ${
                  saving ? "opacity-50 pointer-events-none" : ""
                }`}
                title="เลือกไฟล์ MP3/WAV เพื่อสร้างเพลง + ดึงชื่อและ BPM อัตโนมัติ"
              >
                <Upload className="h-3.5 w-3.5" />
                อัปโหลด MP3
                <input
                  type="file"
                  accept="audio/*,video/mp4"
                  onChange={(e) => {
                    setLibraryOpen(false);
                    void handleQuickCreateFromAudio(e);
                  }}
                  disabled={saving}
                  className="hidden"
                />
              </label>
              <button
                type="button"
                onClick={() => {
                  setLibraryOpen(false);
                  void handleCreateSong();
                }}
                disabled={saving}
                className="cursor-pointer inline-flex items-center gap-1 rounded-lg bg-[#1b1e24] border border-white/10 px-3 py-2 text-xs font-medium text-zinc-200 hover:border-white/25 hover:text-white transition-colors"
                title="สร้างเพลงเปล่า"
              >
                <Plus className="h-3.5 w-3.5" />
                สร้างใหม่
              </button>
            </div>

            <label
              className={`cursor-pointer w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-violet-500/15 border border-violet-400/45 px-3 py-2 text-xs font-semibold text-violet-200 hover:bg-violet-500/25 transition-colors ${
                saving ? "opacity-50 pointer-events-none" : ""
              }`}
              title="เลือกไฟล์ MP3 + MusicXML หลายเพลงพร้อมกัน (เช่น Ctrl+A ในโฟลเดอร์ RAW_SONG) เพื่อสร้าง/อัปเดตเพลงทั้งหมดและดึงเนื้อเพลงอัตโนมัติ"
            >
              <Sparkles className="h-3.5 w-3.5" />
              นำเข้าหลายเพลง (MP3 + MusicXML)
              <input
                type="file"
                multiple
                accept=".mp3,.wav,.mp4,.musicxml,.xml,.mid,.midi"
                onChange={(e) => void handleBatchImportFiles(e)}
                disabled={saving}
                className="hidden"
              />
            </label>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="ค้นหาชื่อเพลง, ศิลปิน, คอร์ด..."
                className="w-full rounded-lg border border-white/10 bg-[#0e1013] py-2 pl-9 pr-3 text-xs text-stone-100 placeholder:text-zinc-500 focus:border-amber-500 focus:outline-none"
              />
            </div>

            <div className="flex-1 space-y-2 overflow-y-auto pr-0.5">
              {filteredSongs.map((song) => {
                const active = song.id === selectedId;
                return (
                  <div
                    key={song.id}
                    onClick={() => {
                      setSelectedId(song.id);
                      setLibraryOpen(false);
                    }}
                    className={`group cursor-pointer rounded-xl border p-3 transition-colors ${
                      active
                        ? "border-amber-500/60 bg-amber-500/10"
                        : "border-white/[0.06] bg-[#0e1013] hover:border-white/15"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-stone-100">
                          {song.title}
                        </div>
                        <div className="truncate text-xs text-zinc-400">
                          {song.artist || "ไม่ระบุศิลปิน"} ·{" "}
                          <span className="font-mono text-zinc-300 tabular-nums">
                            {song.bpm} BPM
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-0.5 opacity-70 group-hover:opacity-100 transition-opacity">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDuplicate(song.id);
                          }}
                          className="cursor-pointer rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-stone-100"
                          title="ทำสำเนา"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDelete(song.id);
                          }}
                          className="cursor-pointer rounded p-1 text-zinc-400 hover:bg-rose-500/15 hover:text-rose-400"
                          title="ลบเพลง"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {song.uniqueChords.slice(0, 6).map((ch) => (
                        <span
                          key={ch}
                          className="rounded bg-[#181b21] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 border border-white/[0.06]"
                        >
                          {ch}
                        </span>
                      ))}
                      {song.uniqueChords.length > 6 && (
                        <span className="text-[10px] font-mono text-zinc-500">
                          +{song.uniqueChords.length - 6}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
              {filteredSongs.length === 0 && (
                <div className="rounded-xl border border-dashed border-white/10 p-6 text-center text-xs text-zinc-500">
                  ไม่พบเพลงที่ค้นหา
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Full-Width Single-Song Workspace */}
      <main className="mx-auto w-full max-w-[1680px] flex-1 p-3 sm:p-5 pb-24 sm:pb-6">
        <section className="space-y-4">
          {!selectedSong ? (
            <div className="studio-surface rounded-2xl p-12 text-center space-y-3">
              <p className="text-sm text-zinc-400">
                เลือกเพลงจากเมนู คลังเพลง หรือสร้างเพลงใหม่เพื่อเริ่มซ้อม
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setLibraryOpen(true)}
                  className="cursor-pointer inline-flex items-center gap-2 rounded-lg border border-white/15 bg-[#181b21] px-4 py-2.5 text-sm font-semibold text-stone-100 hover:border-amber-500/50 transition-colors"
                >
                  <Library className="h-4 w-4 text-amber-400" />
                  เปิดคลังเพลง
                </button>
                <button
                  type="button"
                  onClick={handleCreateSong}
                  className="cursor-pointer inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 transition-colors"
                >
                  <Plus className="h-4 w-4" />
                  สร้างเพลงแรก
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* 3-Step Song Builder Stepper + Global Save */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex max-w-full overflow-x-auto items-center gap-1 rounded-xl border border-white/[0.08] bg-[#131519] p-1 text-xs">
                  {(
                    [
                      { id: "step1", num: "1", label: "ข้อมูล & เนื้อเพลง (OCR)" },
                      { id: "step2", num: "2", label: "อัปโหลด MP3" },
                      { id: "step3", num: "3", label: "ซิงก์คอร์ด (Edit Sync)" },
                    ] as const
                  ).map((step, idx) => (
                    <React.Fragment key={step.id}>
                      <button
                        type="button"
                        onClick={() => setActiveTab(step.id)}
                        className={`cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 font-medium transition-colors ${
                          activeTab === step.id
                            ? "bg-[#232730] text-amber-400 font-semibold"
                            : "text-zinc-400 hover:text-stone-200"
                        }`}
                      >
                        <span
                          className={`inline-flex h-4 w-4 items-center justify-center rounded-full font-mono text-[10px] font-bold ${
                            activeTab === step.id
                              ? "bg-amber-500 text-zinc-950"
                              : "bg-white/10 text-zinc-300"
                          }`}
                        >
                          {step.num}
                        </span>
                        {step.label}
                      </button>
                      {idx < 2 && <span className="text-zinc-600 px-0.5">→</span>}
                    </React.Fragment>
                  ))}
                  <div className="mx-1 h-4 w-px bg-white/10" />
                  <button
                    type="button"
                    onClick={() => setActiveTab("tuner")}
                    className={`cursor-pointer whitespace-nowrap rounded-lg px-3 py-2 font-medium transition-colors ${
                      activeTab === "tuner"
                        ? "bg-[#232730] text-amber-400 font-semibold"
                        : "text-zinc-400 hover:text-stone-200"
                    }`}
                  >
                    ตั้งสาย
                  </button>
                </div>

                <div className="flex items-center gap-2.5">
                  {statusMsg && (
                    <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {statusMsg}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleSaveSong()}
                    disabled={saving}
                    className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 transition-colors disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {saving ? "กำลังบันทึก..." : "บันทึกเพลง"}
                  </button>
                </div>
              </div>

              {/* STEP 1: Song Info & Lyrics/Chords (with OCR) */}
              {activeTab === "step1" && (
                <div className="studio-surface rounded-2xl p-4 sm:p-5 space-y-5">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <label className="space-y-1.5">
                      <span className="text-xs font-medium text-zinc-400">ชื่อเพลง</span>
                      <input
                        type="text"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        className="w-full rounded-lg border border-white/10 bg-[#0e1013] px-3 py-2 text-sm text-stone-100 focus:border-amber-500 focus:outline-none"
                      />
                    </label>
                    <label className="space-y-1.5">
                      <span className="text-xs font-medium text-zinc-400">ศิลปิน</span>
                      <input
                        type="text"
                        value={artist}
                        onChange={(e) => setArtist(e.target.value)}
                        className="w-full rounded-lg border border-white/10 bg-[#0e1013] px-3 py-2 text-sm text-stone-100 focus:border-amber-500 focus:outline-none"
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1.5">
                        <span className="text-xs font-medium text-zinc-400">BPM</span>
                        <input
                          type="number"
                          min={40}
                          max={220}
                          value={bpm}
                          onChange={(e) => setBpm(parseInt(e.target.value, 10) || 84)}
                          className="w-full rounded-lg border border-white/10 bg-[#0e1013] px-3 py-2 font-mono text-sm text-amber-400 tabular-nums focus:border-amber-500 focus:outline-none"
                        />
                      </label>
                      <label className="space-y-1.5">
                        <span className="text-xs font-medium text-zinc-400">Transpose</span>
                        <input
                          type="number"
                          min={-11}
                          max={11}
                          value={transpose}
                          onChange={(e) =>
                            setTranspose(parseInt(e.target.value, 10) || 0)
                          }
                          className="w-full rounded-lg border border-white/10 bg-[#0e1013] px-3 py-2 font-mono text-sm text-stone-200 tabular-nums focus:border-amber-500 focus:outline-none"
                        />
                      </label>
                    </div>
                    <label className="space-y-1.5">
                      <span className="text-xs font-medium text-zinc-400">จังหวะดีดเริ่มต้น</span>
                      <select
                        value={strumPattern}
                        onChange={(e) =>
                          setStrumPattern(e.target.value as StrumPatternId)
                        }
                        className="w-full rounded-lg border border-white/10 bg-[#0e1013] px-3 py-2 text-sm text-stone-100 focus:border-amber-500 focus:outline-none"
                      >
                        {Object.values(STRUM_PATTERNS).map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label} ({p.description})
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {/* Raw Chord Input + Live Parsed Preview */}
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-zinc-300 flex items-center gap-1.5">
                          <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                          เนื้อเพลงและคอร์ด ([C] หรือคอร์ดบนบรรทัด)
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {firebaseConfigured && (
                            <>
                              <input
                                ref={ocrInputRef}
                                type="file"
                                accept="image/*"
                                multiple
                                className="hidden"
                                onChange={(e) => {
                                  if (e.target.files && e.target.files.length > 0) {
                                    void handleOcrChordImages(e.target.files);
                                  }
                                }}
                              />
                              <button
                                type="button"
                                onClick={() => ocrInputRef.current?.click()}
                                disabled={ocrLoading || aiGenerating || saving}
                                className="cursor-pointer inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/25 transition-colors disabled:opacity-50"
                                title="อัปโหลดรูปชีตคอร์ด (เลือกหลายรูปพร้อมกันได้) หรือกด Ctrl+V วางรูปในช่องเนื้อเพลง"
                              >
                                {ocrLoading ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <ImagePlus className="h-3 w-3" />
                                )}
                                {ocrLoading ? "กำลัง OCR..." : "OCR รูปคอร์ด"}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleAiGenerateForCurrentSong()}
                                disabled={aiGenerating || ocrLoading || saving}
                                className="cursor-pointer inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-500/25 transition-colors disabled:opacity-50"
                              >
                                <Sparkles className="h-3 w-3" />
                                {aiGenerating ? "AI กำลังแกะ..." : "AI แกะคอร์ด/เนื้อเพลง"}
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => setSubLyricOpen((v) => !v)}
                            className={`cursor-pointer inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                              subLyricOpen
                                ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-200"
                                : "border-white/15 bg-[#181b21] text-zinc-300 hover:border-sky-400/50 hover:text-sky-200"
                            }`}
                            title="วางเนื้อคำอ่านภาษาไทย/แปลภาษาที่ 2 เพื่อซ้อนใต้บรรทัดเนื้อเพลงเดิม (หรือพิมพ์ || นำหน้าบรรทัดเองได้เลย)"
                          >
                            ซ้อนคำอ่าน/แปล
                          </button>
                          <span className="font-mono text-xs text-amber-400 tabular-nums">
                            {parsed.chordEvents.length} events
                          </span>
                        </div>
                      </div>
                      {subLyricOpen && (
                        <div className="rounded-xl border border-sky-500/35 bg-sky-500/[0.06] p-3 space-y-2">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-sky-200">
                              วางเนื้อคำอ่าน/แปล (รองรับหัวท่อน เช่น Verse 1, Chorus 1 — ระบบจะแทรกเป็นบรรทัด || ใต้เนื้อเดิมโดยไม่กระทบเวลาซิงก์)
                            </span>
                            <button
                              type="button"
                              onClick={() => setSubLyricOpen(false)}
                              className="cursor-pointer text-zinc-400 hover:text-white"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <textarea
                            rows={6}
                            value={subLyricDraft}
                            onChange={(e) => setSubLyricDraft(e.target.value)}
                            placeholder={"Verse 1\nเน ฮอนโต วะ ดาเระโมะ\nเน ไอเซไน โตะ อิวาเระเตะ\nChorus 1\nโคโคโระ คาระ คิมิ นิ ทสึทาเอไต"}
                            className="w-full rounded-lg border border-white/10 bg-[#0b0d12] p-2.5 font-mono text-xs text-stone-100 focus:border-sky-400 focus:outline-none"
                          />
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                const cleaned = rawChordText
                                  .replace(/\r\n/g, "\n")
                                  .split("\n")
                                  .filter((l) => !l.trim().startsWith("||"))
                                  .join("\n");
                                setRawChordText(cleaned);
                                setStatusMsg("ล้างบรรทัดคำอ่าน (||) ออกแล้ว");
                              }}
                              className="cursor-pointer rounded-md border border-white/10 bg-[#181b21] px-2.5 py-1 text-[11px] text-zinc-300 hover:text-white"
                            >
                              ล้างคำอ่านเดิม
                            </button>
                            <button
                              type="button"
                              disabled={!subLyricDraft.trim()}
                              onClick={() => {
                                const { merged, matchedLines } = mergeSubLyricsIntoChordText(
                                  rawChordText,
                                  subLyricDraft
                                );
                                setRawChordText(merged);
                                setSubLyricOpen(false);
                                setSubLyricDraft("");
                                setStatusMsg(
                                  `ซ้อนคำอ่านเข้าเนื้อเพลงแล้ว ${matchedLines} บรรทัด (กด บันทึกเพลง เพื่อเซฟ)`
                                );
                              }}
                              className="cursor-pointer rounded-md bg-sky-500 px-3 py-1 text-xs font-semibold text-zinc-950 hover:bg-sky-400 disabled:opacity-40"
                            >
                              ซ้อนเข้าเนื้อเพลง
                            </button>
                          </div>
                        </div>
                      )}
                      <textarea
                        rows={14}
                        value={rawChordText}
                        onChange={(e) => setRawChordText(e.target.value)}
                        onPaste={handleChordTextareaPaste}
                        placeholder="วางเนื้อเพลง+คอร์ด หรือกด Ctrl+V วางรูปแคปหน้าจอคอร์ด (เช่น chordzaa) เพื่อ OCR อัตโนมัติได้เลย..."
                        className="w-full rounded-xl border border-white/10 bg-[#0e1013] p-3.5 font-mono text-xs leading-relaxed text-stone-100 focus:border-amber-500 focus:outline-none"
                      />
                    </div>

                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-zinc-300">
                          คอร์ดที่ตรวจพบ ({parsed.uniqueChords.length})
                        </span>
                        <div className="flex flex-wrap gap-1">
                          {parsed.uniqueChords.map((c) => (
                            <span
                              key={c}
                              className="rounded-md bg-amber-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-amber-400"
                            >
                              {c}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div className="h-[314px] overflow-y-auto rounded-xl border border-white/[0.08] bg-[#0e1013] p-4 space-y-3 text-sm">
                        {parsed.lines.map((line) =>
                          line.isSectionHeader ? (
                            <div
                              key={line.lineIndex}
                              className="font-mono text-[11px] uppercase tracking-wider text-zinc-500 pt-1"
                            >
                              [{line.sectionLabel}]
                            </div>
                          ) : (
                            <div key={line.lineIndex} className="space-y-0.5">
                              <div className="flex flex-wrap items-end gap-x-1 gap-y-1 leading-snug">
                                {line.segments.map((seg) => (
                                  <span
                                    key={`${line.lineIndex}-${seg.segmentIndex}`}
                                    className="inline-flex flex-col"
                                  >
                                    {seg.chord && (
                                      <span className="font-mono text-xs font-bold text-amber-400">
                                        {seg.chord}
                                      </span>
                                    )}
                                    <span className="text-stone-100 whitespace-pre">
                                      {seg.lyric || " "}
                                    </span>
                                  </span>
                                ))}
                              </div>
                              {line.subLyric && (
                                <div className="text-xs text-sky-300/90">
                                  {line.subLyric}
                                </div>
                              )}
                            </div>
                          )
                        )}
                      </div>
                    </div>
                  </div>
                  {/* Step 1 Footer Navigation -> Next: Step 2 Upload MP3 */}
                  <div className="flex items-center justify-between border-t border-white/[0.07] pt-3">
                    <span className="text-xs text-zinc-500">
                      ขั้นที่ 1/3 · ใส่ข้อมูลเพลงและเนื้อร้อง/คอร์ด (หรือวางรูป OCR)
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        await handleSaveSong();
                        setActiveTab("step2");
                      }}
                      disabled={saving}
                      className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400 transition-colors disabled:opacity-50"
                    >
                      ถัดไป: อัปโหลด MP3
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* STEP 2: Upload MP3 Backing Track */}
              {activeTab === "step2" && (
                <div className="studio-surface rounded-2xl p-4 sm:p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-stone-100">
                        ขั้นที่ 2 · อัปโหลดไฟล์เสียง MP3 (Backing Track)
                      </h3>
                      <p className="text-xs text-zinc-400">
                        รองรับ MP3 / WAV / MP4 สำหรับ Auto-Sync คอร์ด ตัดเสียงร้อง และอัดเสียง (เก็บในเครื่องผ่าน IndexedDB)
                      </p>
                    </div>
                    <span
                      className={`rounded-full border px-2.5 py-1 font-mono text-[11px] ${
                        backingBlob
                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                          : "border-white/10 bg-[#0e1013] text-zinc-400"
                      }`}
                    >
                      {backingBlob ? "พร้อมใช้งาน" : "ยังไม่ได้เลือกไฟล์"}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div
                      className={`rounded-xl border p-4 transition-colors ${
                        backingBlob
                          ? "border-emerald-500/45 bg-emerald-500/[0.07]"
                          : "border-dashed border-amber-500/35 bg-[#0e1013]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <div
                            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                              backingBlob
                                ? "bg-emerald-500/20 text-emerald-300"
                                : "bg-amber-500/15 text-amber-400"
                            }`}
                          >
                            <FileAudio className="h-5 w-5" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-semibold text-stone-100">
                                Backing Track (MP3 / WAV / MP4)
                              </span>
                              {backingBlob && (
                                <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                                  มีไฟล์แล้ว
                                </span>
                              )}
                            </div>
                            <div className="truncate text-xs font-mono text-stone-200 mt-1">
                              {decodingAudio
                                ? "กำลังถอดรหัส Waveform..."
                                : backingBlob
                                ? backingName || "backing-track.mp3"
                                : "ยังไม่มีไฟล์เสียง"}
                            </div>
                            {backingBlob && !decodingAudio && (
                              <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-400 tabular-nums">
                                <span>
                                  {(backingBlob.size / (1024 * 1024)).toFixed(2)} MB
                                </span>
                                {waveform && waveform.durationSec > 0 && (
                                  <span>
                                    · ความยาว {Math.floor(waveform.durationSec / 60)}:
                                    {String(Math.floor(waveform.durationSec % 60)).padStart(2, "0")}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        <label className="cursor-pointer shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-amber-500/50 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 transition-colors">
                          <Upload className="h-3.5 w-3.5" />
                          {backingBlob ? "อัปโหลดใหม่ทับ" : "เลือกไฟล์ MP3"}
                          <input
                            type="file"
                            accept="audio/*,video/mp4"
                            onChange={handleBackingFileUpload}
                            className="hidden"
                          />
                        </label>
                      </div>
                    </div>

                    <div
                      className={`rounded-xl border p-4 transition-colors ${
                        musicXmlName
                          ? "border-violet-500/45 bg-violet-500/[0.08]"
                          : "border-dashed border-violet-500/35 bg-[#0e1013]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <div
                            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                              musicXmlName
                                ? "bg-violet-500/20 text-violet-300"
                                : "bg-violet-500/15 text-violet-400"
                            }`}
                          >
                            <Music2 className="h-5 w-5" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-semibold text-stone-100">
                                MusicXML (Songsterr / Guitar Pro)
                              </span>
                              {musicXmlName && (
                                <span className="rounded bg-violet-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-violet-200">
                                  พร้อมเล่นเต็มวง
                                </span>
                              )}
                            </div>
                            <div className="truncate text-xs font-mono text-stone-200 mt-1">
                              {importingXml
                                ? "กำลังอ่านสกอร์และซิงก์คอร์ด+เนื้อเพลง..."
                                : musicXmlName || "อัปโหลด .musicxml เพื่อดึง BPM จริง + คอร์ด + โซโล่ + กลอง/เบส"}
                            </div>
                            {musicXmlSummary && (
                              <div className="mt-1 text-[11px] text-violet-300">
                                {musicXmlSummary}
                              </div>
                            )}
                          </div>
                        </div>

                        <label className="cursor-pointer shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-violet-400/50 bg-violet-500/15 px-3 py-2 text-xs font-semibold text-violet-200 hover:bg-violet-500/25 transition-colors">
                          {importingXml ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Upload className="h-3.5 w-3.5" />
                          )}
                          {musicXmlName ? "อัปโหลดใหม่ทับ" : "เลือก .musicxml"}
                          <input
                            type="file"
                            accept=".musicxml,.xml,application/xml,text/xml"
                            onChange={handleMusicXmlUpload}
                            className="hidden"
                          />
                        </label>
                      </div>
                    </div>

                    <div
                      className={`rounded-xl border p-4 transition-colors ${
                        midiName
                          ? "border-sky-500/45 bg-sky-500/[0.07]"
                          : "border-dashed border-white/15 bg-[#0e1013]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-500/15 text-sky-400">
                            <FileAudio className="h-5 w-5" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-semibold text-stone-100">
                                MIDI Track (.mid)
                              </span>
                              {midiName && (
                                <span className="rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-300">
                                  เก็บไว้แล้ว
                                </span>
                              )}
                            </div>
                            <div className="truncate text-xs font-mono text-zinc-400 mt-1">
                              {midiName || "แนบไฟล์ .mid จาก Songsterr ไว้คู่กับเพลง"}
                            </div>
                          </div>
                        </div>

                        <label className="cursor-pointer shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-sky-500/45 bg-sky-500/15 px-3 py-2 text-xs font-semibold text-sky-300 hover:bg-sky-500/25 transition-colors">
                          <Upload className="h-3.5 w-3.5" />
                          {midiName ? "อัปโหลดใหม่ทับ" : "เลือก .mid"}
                          <input
                            type="file"
                            accept=".mid,.midi,audio/midi"
                            onChange={handleMidiUpload}
                            className="hidden"
                          />
                        </label>
                      </div>
                    </div>

                    <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-white/15 bg-[#0e1013] p-4 hover:border-emerald-500/50 transition-colors">
                      <FileAudio className="h-6 w-6 text-emerald-400 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-stone-100">
                          Vocal Stem เสริม (ไม่บังคับ)
                        </div>
                        <div className="truncate text-xs font-mono text-zinc-400 mt-0.5">
                          {vocalName || "อัปโหลด vocals.wav / vocals.mp3 สำหรับ A/B Compare"}
                        </div>
                      </div>
                      <input
                        type="file"
                        accept="audio/*"
                        onChange={handleVocalStemUpload}
                        className="hidden"
                      />
                    </label>
                  </div>

                  <div className="flex items-center justify-between border-t border-white/[0.07] pt-3">
                    <button
                      type="button"
                      onClick={() => setActiveTab("step1")}
                      className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#181b21] px-3.5 py-2 text-xs font-medium text-stone-200 hover:border-white/25 transition-colors"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      ย้อนกลับ: เนื้อเพลง
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await handleSaveSong();
                        setActiveTab("step3");
                      }}
                      disabled={saving || decodingAudio}
                      className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400 transition-colors disabled:opacity-50"
                    >
                      ถัดไป: ซิงก์คอร์ด
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* STEP 3: Edit Sync & Save */}
              {activeTab === "step3" && (
                <div className="space-y-4">
                  <TapToSyncEditor
                    songId={selectedSong.id}
                    songTitle={title || selectedSong.title}
                    bpm={bpm}
                    lines={parsed.lines}
                    chordEvents={parsed.chordEvents}
                    waveform={waveform}
                    backingBlob={backingBlob}
                    strumPattern={strumPattern}
                    sectionStrums={sectionStrums}
                    onStrumPatternChange={setStrumPattern}
                    onSectionStrumChange={(secLabel, pat) => {
                      setSectionStrums((prev) => {
                        const next = { ...prev };
                        if (!pat) {
                          delete next[secLabel];
                        } else {
                          next[secLabel] = pat;
                        }
                        return next;
                      });
                    }}
                    onEventsChange={setChordEvents}
                    onSaveToDb={(events) => handleSaveSong(events)}
                    rawChordText={rawChordText}
                    onRawChordTextChange={(nextText, nextEvents, msg) => {
                      setRawChordText(nextText);
                      setChordEvents(nextEvents);
                      setStatusMsg(msg);
                    }}
                    onBackingBlobReplaced={async (newBlob, newWaveform) => {
                      const trimmedName = (backingName || `${title || "track"}.wav`).replace(
                        /\.[^/.]+$/,
                        "-trimmed.wav"
                      );
                      setBackingBlob(newBlob);
                      setWaveform(newWaveform);
                      setBackingName(trimmedName);
                      await saveBackingTrack(selectedSong.id, newBlob, trimmedName, newBlob.type);
                      if (user) {
                        setStatusMsg("กำลังอัปโหลดไฟล์เสียงที่ตัดแล้วขึ้น Cloud...");
                        await syncFullSongBundleToCloud(user.uid, selectedSong.id, {
                          strumPattern,
                          sectionStrums,
                          forceUploadBacking: true,
                        }).catch(() => undefined);
                        setStatusMsg("อัปโหลดไฟล์เสียงที่ตัดแล้ว + Sync ขึ้น Cloud เรียบร้อย");
                      }
                    }}
                    onSectionStrumsDetected={(detectedMap, globalPat) => {
                      setSectionStrums(detectedMap);
                      setStrumPattern(globalPat);
                    }}
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#131519] px-4 py-3">
                    <button
                      type="button"
                      onClick={() => setActiveTab("step2")}
                      className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#181b21] px-3.5 py-2 text-xs font-medium text-stone-200 hover:border-white/25 transition-colors"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      ย้อนกลับ: อัปโหลด MP3
                    </button>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleSaveSong()}
                        disabled={saving}
                        className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 transition-colors disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" />
                        {saving ? "กำลังบันทึก..." : "บันทึกเพลง"}
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleOpenPracticeStudio(selectedSong.id)}
                        className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400 transition-colors disabled:opacity-60"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" />
                        เข้าห้องซ้อม
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 3: Electric Guitar Tuner */}
              {activeTab === "tuner" && <GuitarTunerPanel />}
            </>
          )}
        </section>
      </main>

      <AppFooter
        onOpenAbout={() => setAboutOpen(true)}
        className="mb-14 sm:mb-0"
      />

      <AboutGuideModal
        open={aboutOpen}
        onClose={() => setAboutOpen(false)}
        userEmail={user?.email}
      />

      <GoogleSignInModal
        open={signInModalOpen}
        onClose={() => setSignInModalOpen(false)}
        onIdToken={signInWithGoogleIdToken}
        onFallbackPopup={signInWithGoogle}
      />

      {/* Mobile Sticky Practice CTA */}
      {selectedId && (
        <div className="sm:hidden fixed bottom-0 inset-x-0 z-30 border-t border-white/10 bg-[#101216]/95 backdrop-blur-md px-3 py-2.5 flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSaveSong()}
            disabled={saving}
            className="cursor-pointer flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 py-2.5 text-xs font-semibold text-emerald-300 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {saving ? "กำลังบันทึก..." : "บันทึก"}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleOpenPracticeStudio(selectedId)}
            className="cursor-pointer flex-[1.4] inline-flex items-center justify-center gap-2 rounded-lg bg-amber-500 py-2.5 text-sm font-semibold text-zinc-950 disabled:opacity-60"
          >
            <Play className="h-4 w-4 fill-current" />
            เข้าห้องซ้อม
          </button>
        </div>
      )}
    </div>
  );
}
