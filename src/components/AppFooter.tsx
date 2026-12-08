"use client";

import React from "react";
import { Info } from "lucide-react";
import {
  APP_VERSION,
  BUILD_SHA,
  BUILD_TIME,
  formatBuildTimeTh,
} from "@/lib/build-info";

interface AppFooterProps {
  onOpenAbout?: () => void;
  className?: string;
}

export function AppFooter({ onOpenAbout, className = "" }: AppFooterProps) {
  const formattedTime = formatBuildTimeTh(BUILD_TIME);

  return (
    <footer
      className={`border-t border-white/[0.06] bg-[#0e1014] px-4 py-2.5 text-[11px] text-zinc-500 ${className}`}
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
        <span className="font-mono tabular-nums">
          Guitar Studio v{APP_VERSION} · build {BUILD_SHA}
          {formattedTime ? ` · ${formattedTime}` : ""}
        </span>
        {onOpenAbout && (
          <button
            type="button"
            onClick={onOpenAbout}
            className="cursor-pointer inline-flex items-center gap-1 text-zinc-400 hover:text-amber-400 transition-colors"
          >
            <Info className="h-3 w-3" />
            คู่มือ / About
          </button>
        )}
      </div>
    </footer>
  );
}
