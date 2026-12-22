"use client";

import { useEffect } from "react";
import { withBasePath } from "@/lib/asset-path";

export function PwaRegistrar() {
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    // Register service worker in production (or HTTPS / localhost) for Android/iPad PWA installability
    navigator.serviceWorker
      .register(withBasePath("/sw.js"))
      .catch(() => {
        // Non-blocking if SW registration fails in restricted contexts
      });
  }, []);

  return null;
}
