"use client";

import React, { useEffect, useRef, useState } from "react";
import { LogIn, X } from "lucide-react";

interface GoogleSignInModalProps {
  open: boolean;
  onClose: () => void;
  onIdToken: (idToken: string) => Promise<boolean>;
  onFallbackPopup: () => Promise<boolean>;
}

interface GisGlobal {
  accounts?: {
    id?: {
      initialize: (opts: {
        client_id: string;
        callback: (res: { credential?: string }) => void;
        use_fedcm_for_prompt?: boolean;
      }) => void;
      renderButton: (
        parent: HTMLElement,
        opts: {
          theme?: "outline" | "filled_blue" | "filled_black";
          size?: "large" | "medium" | "small";
          shape?: "rectangular" | "pill";
          text?: "signin_with" | "continue_with";
          width?: number;
        }
      ) => void;
    };
  };
}

const GOOGLE_CLIENT_ID = (process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || "").trim();

function loadGisScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined") return reject(new Error("No window"));
    const w = window as unknown as { google?: GisGlobal };
    if (w.google?.accounts?.id) {
      resolve();
      return;
    }
    const existing = document.getElementById("google-gsi-client") as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("GIS load failed")), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.id = "google-gsi-client";
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("โหลด Google Sign-In SDK ไม่สำเร็จ"));
    document.head.appendChild(script);
  });
}

export function GoogleSignInModal({
  open,
  onClose,
  onIdToken,
  onFallbackPopup,
}: GoogleSignInModalProps) {
  const btnContainerRef = useRef<HTMLDivElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [gisReady, setGisReady] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !GOOGLE_CLIENT_ID) return;
    let cancelled = false;
    setLocalError(null);
    setGisReady(false);

    loadGisScript()
      .then(() => {
        if (cancelled || !btnContainerRef.current) return;
        const g = (window as unknown as { google?: GisGlobal }).google;
        if (!g?.accounts?.id) {
          setLocalError("Google Sign-In SDK ไม่พร้อมใช้งาน");
          return;
        }
        g.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          use_fedcm_for_prompt: true,
          callback: async (response) => {
            if (!response.credential) {
              setLocalError("ไม่ได้รับ token จาก Google");
              return;
            }
            setBusy(true);
            const ok = await onIdToken(response.credential);
            setBusy(false);
            if (ok) onClose();
          },
        });
        btnContainerRef.current.innerHTML = "";
        g.accounts.id.renderButton(btnContainerRef.current, {
          theme: "filled_black",
          size: "large",
          shape: "pill",
          text: "continue_with",
          width: 280,
        });
        setGisReady(true);
      })
      .catch((err) => {
        if (!cancelled) {
          setLocalError(
            err instanceof Error ? err.message : "โหลด Google Sign-In ไม่สำเร็จ"
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, onIdToken, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="เข้าสู่ระบบด้วย Google"
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#12151c] p-5 text-stone-100 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-stone-100">
            เข้าสู่ระบบ Guitar Studio
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg border border-white/10 bg-[#181b21] p-1.5 text-zinc-400 hover:text-white"
            aria-label="ปิด"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-xs text-zinc-400">
          ล็อกอินด้วยบัญชี Google เพื่อซิงก์คลังเพลง คอร์ด และไฟล์ MP3 ข้ามคอม iPad และมือถือ
        </p>

        {/* Primary: Native Google Identity Services button (works 100% on mobile cross-origin GitHub Pages) */}
        {GOOGLE_CLIENT_ID && (
          <div className="flex flex-col items-center gap-2 py-1">
            <div ref={btnContainerRef} className="min-h-[44px] flex items-center justify-center" />
            {!gisReady && !localError && (
              <span className="text-xs text-zinc-500">กำลังโหลดปุ่ม Google...</span>
            )}
          </div>
        )}

        {busy && (
          <div className="text-center text-xs text-amber-300">
            กำลังยืนยันตัวตนกับ Firebase...
          </div>
        )}

        {localError && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {localError}
          </div>
        )}

        {/* Secondary fallback: Firebase Popup (great for desktop/iPad) */}
        <div className="pt-2 border-t border-white/[0.08]">
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const ok = await onFallbackPopup();
              setBusy(false);
              if (ok) onClose();
            }}
            className="cursor-pointer w-full inline-flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-[#181b21] px-3 py-2 text-xs font-medium text-zinc-300 hover:border-amber-500/40 hover:text-amber-300 transition-colors disabled:opacity-50"
          >
            <LogIn className="h-3.5 w-3.5" />
            เข้าสู่ระบบแบบ Popup (คอม / iPad)
          </button>
        </div>
      </div>
    </div>
  );
}
