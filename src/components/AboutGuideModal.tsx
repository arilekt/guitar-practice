"use client";

import React, { useEffect, useState } from "react";
import {
  BookOpen,
  Cloud,
  Guitar,
  HardDrive,
  Info,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import {
  APP_VERSION,
  BUILD_SHA,
  BUILD_TIME,
  formatBuildTimeTh,
} from "@/lib/build-info";

interface AboutGuideModalProps {
  open: boolean;
  onClose: () => void;
  userEmail?: string | null;
}

export function AboutGuideModal({
  open,
  onClose,
  userEmail,
}: AboutGuideModalProps) {
  const [section, setSection] = useState<"guide" | "about">("guide");

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const formattedBuildTime = formatBuildTimeTh(BUILD_TIME);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-3 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="คู่มือการใช้งานและข้อมูลระบบ"
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border border-white/10 bg-[#121419] text-stone-100 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-4 sm:px-5 py-3.5">
          <div className="flex items-center gap-2">
            <div className="flex items-center rounded-lg border border-white/[0.08] bg-[#0b0c0e] p-1 text-xs">
              <button
                type="button"
                onClick={() => setSection("guide")}
                className={`cursor-pointer inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors ${
                  section === "guide"
                    ? "bg-[#232730] text-amber-400 font-semibold"
                    : "text-zinc-400 hover:text-stone-200"
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" />
                คู่มือการใช้งาน
              </button>
              <button
                type="button"
                onClick={() => setSection("about")}
                className={`cursor-pointer inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors ${
                  section === "about"
                    ? "bg-[#232730] text-amber-400 font-semibold"
                    : "text-zinc-400 hover:text-stone-200"
                }`}
              >
                <Info className="h-3.5 w-3.5" />
                About
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-[#181b21] text-zinc-400 hover:text-white transition-colors"
            aria-label="ปิดหน้าต่าง"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4 text-xs sm:text-sm leading-relaxed text-zinc-300">
          {section === "guide" ? (
            <>
              <div className="rounded-xl border border-white/[0.08] bg-[#0e1013] p-3.5 space-y-2">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-400">
                  <Upload className="h-4 w-4" />
                  1. เพิ่มเพลงและอัปโหลด MP3
                </h3>
                <ul className="list-disc pl-5 space-y-1 text-zinc-300">
                  <li>
                    กด <strong>Sign in</strong> มุมขวาบนด้วยบัญชี Google เพื่อซิงก์คลังเพลงและไฟล์เสียงข้ามคอม/มือถือ
                  </li>
                  <li>
                    กดปุ่ม <strong>อัปโหลด MP3</strong> ที่แถบซ้ายเพื่อเลือกไฟล์เพลงจากเครื่อง ระบบจะดึงชื่อเพลง/ศิลปินจากชื่อไฟล์ วิเคราะห์ BPM และเรียก AI ช่วยหาคอร์ด + เนื้อเพลงให้อัตโนมัติ
                  </li>
                  <li>
                    หรือกดปุ่ม <strong>+</strong> เพื่อสร้างเพลงเปล่า แล้ววางคอร์ดแบบ <code className="rounded bg-white/10 px-1 font-mono text-amber-300">[C]เนื้อเพลง [G]ต่อไป</code> หรือวางบรรทัดคอร์ดด้านบนเนื้อร้องก็ได้
                  </li>
                </ul>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#0e1013] p-3.5 space-y-2">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-400">
                  <Sparkles className="h-4 w-4" />
                  2. แก้คอร์ด &amp; Tap-to-Sync
                </h3>
                <ul className="list-disc pl-5 space-y-1 text-zinc-300">
                  <li>
                    ในแท็บ <strong>เนื้อเพลงและคอร์ด</strong> กดปุ่ม <strong>AI แกะคอร์ด/เนื้อเพลง</strong> เพื่อค้นหาหรือแกะคอร์ดใหม่ได้ตลอดเวลา แล้วกด <strong>บันทึกเพลง</strong>
                  </li>
                  <li>
                    ในแท็บ <strong>ไฟล์เสียง &amp; Tap-to-Sync</strong> เปิดเล่นเพลงแล้วกด <kbd className="rounded border border-white/20 bg-white/10 px-1.5 py-0.5 font-mono text-[11px]">Spacebar</kbd> หรือปุ่ม Tap ตามจังหวะเปลี่ยนคอร์ด เพื่อเก็บ timestamp ให้คอร์ดวิ่งตรงเพลง
                  </li>
                </ul>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#0e1013] p-3.5 space-y-2">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-400">
                  <Guitar className="h-4 w-4" />
                  3. ห้องซ้อม (Practice Studio)
                </h3>
                <ul className="list-disc pl-5 space-y-1 text-zinc-300">
                  <li>
                    กดปุ่ม <strong>เข้าห้องซ้อม</strong> เพื่อเปิดหน้าจอคอร์ดวิ่งพร้อม Fretboard และจังหวะดีด
                  </li>
                  <li>
                    สลับโหมด <strong>คอร์ด / โซโล่ TAB / อัตโนมัติ</strong> และปรับแหล่งเสียง <strong>เพลง (MP3) / ไกด์เพียว / Mix</strong>
                  </li>
                  <li>
                    รองรับปรับความเร็ว (Speed), Transpose คีย์, ลูปท่อน A–B, ตัดเสียงร้อง (Vocal Removal), ตั้งสายกีตาร์ และอัดเสียง 2 แทร็ก
                  </li>
                </ul>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#0e1013] p-3.5 space-y-1.5">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-emerald-400">
                  <HardDrive className="h-4 w-4" />
                  การเก็บข้อมูลและไฟล์เสียง
                </h3>
                <p className="text-zinc-400">
                  ข้อมูลเพลง/คอร์ด/Timestamps เก็บใน Cloud Firestore ส่วนไฟล์ MP3 เก็บใน Firebase Storage และโหลดมา cache ลง IndexedDB ในเครื่องแค่ครั้งแรกที่เปิด (ครั้งต่อไปเล่นจากเครื่องทันที ไม่เปลืองเน็ต)
                </p>
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-white/[0.08] bg-[#0e1013] p-4 space-y-2">
                <h3 className="text-base font-semibold text-stone-100">
                  Guitar Blueprint Studio
                </h3>
                <p className="text-zinc-400">
                  เว็บแอปซ้อมกีตาร์พร้อมคอร์ดซิงก์ตามเพลง, โหมด Solo/TAB, ตัดเสียงร้อง, ตั้งสายกีตาร์, อัดเสียง 2 แทร็ก และซิงก์คลังเพลงข้ามอุปกรณ์ด้วย Firebase
                </p>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#0e1013] p-4 space-y-2.5 font-mono text-xs">
                <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] pb-2">
                  <span className="text-zinc-500">Version</span>
                  <span className="text-amber-400 font-semibold">v{APP_VERSION}</span>
                </div>
                <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] pb-2">
                  <span className="text-zinc-500">Build Commit</span>
                  <span className="text-stone-200">{BUILD_SHA}</span>
                </div>
                <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] pb-2">
                  <span className="text-zinc-500">Build Time (TH)</span>
                  <span className="text-stone-200">{formattedBuildTime || "-"}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500">Storage Mode</span>
                  <span className="inline-flex items-center gap-1.5 text-emerald-400">
                    {userEmail ? (
                      <>
                        <Cloud className="h-3.5 w-3.5" />
                        Cloud Sync ({userEmail})
                      </>
                    ) : (
                      <>
                        <HardDrive className="h-3.5 w-3.5 text-zinc-400" />
                        <span className="text-zinc-300">Local IndexedDB</span>
                      </>
                    )}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
