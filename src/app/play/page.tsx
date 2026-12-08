"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { useAuth } from "@/lib/auth-context";
import { getCloudSongById } from "@/lib/cloud-songs";
import { getSongById } from "@/lib/local-db";
import type { Song } from "@/types/studio";
import { PracticeStudioClient } from "@/components/PracticeStudioClient";

function PlayPageContent() {
  const searchParams = useSearchParams();
  const songId = searchParams.get("id");
  const { user, loading: authLoading } = useAuth();
  const [song, setSong] = useState<Song | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    setLoading(true);

    if (!songId) {
      setSong(null);
      setLoading(false);
      return;
    }

    const loadSong = async () => {
      try {
        let found: Song | null = null;
        if (user) {
          found = await getCloudSongById(user.uid, songId);
        }
        if (!found) {
          found = await getSongById(songId);
        }
        if (!cancelled) {
          setSong(found);
          setLoading(false);
        }
      } catch {
        const fallback = await getSongById(songId).catch(() => null);
        if (!cancelled) {
          setSong(fallback);
          setLoading(false);
        }
      }
    };

    void loadSong();

    return () => {
      cancelled = true;
    };
  }, [songId, user, authLoading]);

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0b0c0e] text-zinc-400 text-sm">
        กำลังโหลดห้องซ้อม...
      </div>
    );
  }

  if (!song) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-[#0b0c0e] text-zinc-300 px-4 text-center">
        <p className="text-sm text-zinc-400">
          ไม่พบเพลงที่เลือก (หากเป็นเพลงบน Cloud กรุณาเข้าสู่ระบบ Google ก่อน)
        </p>
        <Link
          href="/manage"
          className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#181b21] px-4 py-2.5 text-sm text-amber-400 hover:border-amber-500/40 transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          กลับไปคลังเพลง
        </Link>
      </div>
    );
  }

  return <PracticeStudioClient song={song} />;
}

export default function PlayPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-[#0b0c0e] text-zinc-400 text-sm">
          กำลังโหลดห้องซ้อม...
        </div>
      }
    >
      <PlayPageContent />
    </Suspense>
  );
}
