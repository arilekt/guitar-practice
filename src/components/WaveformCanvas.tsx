"use client";

import React, { useEffect, useRef } from "react";
import type { ChordEvent } from "@/types/studio";

interface WaveformCanvasProps {
  peaks: Float32Array | null;
  secondaryPeaks?: Float32Array | null;
  durationMs: number;
  currentTimeMs: number;
  zoom?: number;
  chordEvents?: ChordEvent[];
  activeEventIndex?: number;
  loopStartMs?: number | null;
  loopEndMs?: number | null;
  onSeekMs?: (ms: number) => void;
  height?: number;
  primaryColor?: string;
  secondaryColor?: string;
  label?: string;
}

export function WaveformCanvas({
  peaks,
  secondaryPeaks,
  durationMs,
  currentTimeMs,
  zoom = 1,
  chordEvents = [],
  activeEventIndex = -1,
  loopStartMs = null,
  loopEndMs = null,
  onSeekMs,
  height = 112,
  primaryColor = "#f59e0b",
  secondaryColor = "#10b981",
  label,
}: WaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const baseWidth = Math.max(300, container.clientWidth);
    const totalWidth = Math.round(baseWidth * Math.max(1, zoom));

    canvas.width = totalWidth * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${totalWidth}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, totalWidth, height);

    // Studio recessed waveform background
    ctx.fillStyle = "#0e1013";
    ctx.fillRect(0, 0, totalWidth, height);

    ctx.strokeStyle = "rgba(255, 255, 255, 0.04)";
    ctx.lineWidth = 1;
    for (let x = 0; x < totalWidth; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    // Center line
    const midY = height / 2;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(totalWidth, midY);
    ctx.stroke();

    // A-B Loop Highlight
    if (
      durationMs > 0 &&
      loopStartMs !== null &&
      loopEndMs !== null &&
      loopEndMs > loopStartMs
    ) {
      const x1 = (loopStartMs / durationMs) * totalWidth;
      const x2 = (loopEndMs / durationMs) * totalWidth;
      ctx.fillStyle = "rgba(251, 191, 36, 0.14)";
      ctx.fillRect(x1, 0, x2 - x1, height);
      ctx.strokeStyle = "rgba(251, 191, 36, 0.7)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x1, 0);
      ctx.lineTo(x1, height);
      ctx.moveTo(x2, 0);
      ctx.lineTo(x2, height);
      ctx.stroke();
    }

    // Primary waveform bars
    if (peaks && peaks.length > 0) {
      const barW = totalWidth / peaks.length;
      const maxBarH = secondaryPeaks ? height * 0.36 : height * 0.42;
      const centerY = secondaryPeaks ? height * 0.32 : midY;

      ctx.fillStyle = primaryColor;
      for (let i = 0; i < peaks.length; i++) {
        const amp = Math.max(0.03, peaks[i]);
        const h = amp * maxBarH;
        const x = i * barW;
        ctx.fillRect(x, centerY - h, Math.max(1, barW - 0.5), h * 2);
      }
    } else {
      ctx.fillStyle = "rgba(148, 163, 184, 0.5)";
      ctx.font = "12px monospace";
      ctx.fillText(
        label ?? "No local audio loaded — upload MP3/WAV/MP4 to render waveform",
        16,
        midY + 4
      );
    }

    // Secondary waveform (e.g., Dry Recorded Input for dual waveform comparison)
    if (secondaryPeaks && secondaryPeaks.length > 0) {
      const barW = totalWidth / secondaryPeaks.length;
      const maxBarH = height * 0.32;
      const centerY = height * 0.74;
      ctx.fillStyle = secondaryColor;
      for (let i = 0; i < secondaryPeaks.length; i++) {
        const amp = Math.max(0.02, secondaryPeaks[i]);
        const h = amp * maxBarH;
        const x = i * barW;
        ctx.fillRect(x, centerY - h, Math.max(1, barW - 0.5), h * 2);
      }
    }

    // Chord event markers
    if (durationMs > 0 && chordEvents.length > 0) {
      ctx.font = "bold 10px monospace";
      for (let i = 0; i < chordEvents.length; i++) {
        const ev = chordEvents[i];
        const x = (ev.timestampMs / durationMs) * totalWidth;
        if (x < 0 || x > totalWidth) continue;
        const isActive = i === activeEventIndex;
        ctx.strokeStyle = isActive
          ? "rgba(251, 191, 36, 0.95)"
          : "rgba(255, 255, 255, 0.22)";
        ctx.lineWidth = isActive ? 2 : 1;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();

        ctx.fillStyle = isActive ? "#fbbf24" : "#1b1e24";
        ctx.fillRect(x + 2, 4, Math.max(22, ev.chord.length * 7 + 8), 15);
        ctx.strokeStyle = isActive ? "#fbbf24" : "rgba(255, 255, 255, 0.18)";
        ctx.strokeRect(x + 2, 4, Math.max(22, ev.chord.length * 7 + 8), 15);
        ctx.fillStyle = isActive ? "#0b0c0e" : "#e4e4e7";
        ctx.fillText(ev.chord, x + 5, 15);
      }
    }

    // Playhead
    if (durationMs > 0) {
      const px = Math.min(totalWidth, Math.max(0, (currentTimeMs / durationMs) * totalWidth));
      ctx.strokeStyle = "#fbbf24";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, height);
      ctx.stroke();

      ctx.fillStyle = "#fbbf24";
      ctx.beginPath();
      ctx.arc(px, 6, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [
    peaks,
    secondaryPeaks,
    durationMs,
    currentTimeMs,
    zoom,
    chordEvents,
    activeEventIndex,
    loopStartMs,
    loopEndMs,
    height,
    primaryColor,
    secondaryColor,
    label,
  ]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!onSeekMs || durationMs <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    onSeekMs(Math.round(ratio * durationMs));
  };

  return (
    <div
      ref={containerRef}
      className="w-full overflow-x-auto rounded-lg bg-[#0e1013]"
    >
      <canvas
        ref={canvasRef}
        onClick={handleClick}
        className="block cursor-pointer"
      />
    </div>
  );
}
