"use client";

import React from "react";
import Link from "next/link";
import { ArrowLeft, Library, Music2 } from "lucide-react";
import { ScalePracticePanel } from "@/components/ScalePracticePanel";
import { AppFooter } from "@/components/AppFooter";

export default function ScalesPage() {
  return (
    <div className="min-h-screen flex flex-col bg-[#0b0c0e] text-[#f5f5f4]">
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#101216]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-3 sm:px-5 py-2.5">
          <div className="flex items-center gap-3">
            <Link
              href="/manage"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#181b21] text-zinc-300 hover:border-white/25 hover:text-white transition-colors"
              title="กลับไปหน้าจัดการเพลง"
              aria-label="กลับไปหน้าจัดการเพลง"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div>
              <h1 className="text-base font-semibold tracking-tight text-stone-100 flex items-center gap-2">
                <Music2 className="h-4 w-4 text-sky-400" />
                ห้องซ้อมไล่สเกล (Scale Practice)
              </h1>
              <p className="text-xs text-zinc-400 leading-tight">
                วอร์มนิ้ว 1–2–3–4 · C Major · Pentatonic · Blues · Modes พร้อมเสียงกีตาร์จริง
              </p>
            </div>
          </div>

          <Link
            href="/manage"
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/20 transition-colors"
          >
            <Library className="h-3.5 w-3.5" />
            กลับไปคลังเพลง
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1440px] flex-1 p-3 sm:p-5">
        <ScalePracticePanel />
      </main>

      <AppFooter />
    </div>
  );
}
