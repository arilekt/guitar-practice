import type { ChordEvent, ParsedLine, ParsedSegment } from "@/types/studio";

const CHORD_TOKEN_REGEX =
  /^[A-G][#b]?(?:maj|min|m|M|dim|aug|sus|add)?[0-9]?(?:(?:add|sus|maj|dim|aug)?[0-9])?(?:\/[A-G][#b]?)?$/;

const SECTION_LABEL_REGEX =
  /^\[?(Intro|Instru|Verse|Chorus|Pre-Chorus|Bridge|Solo|Outro|Hook|Interlude|ท่อนฮุค|ท่อนแยก)[^\]]*\]?:?$/i;

export function isLikelyChordToken(token: string): boolean {
  const clean = token.trim();
  if (!clean || clean.length > 12) return false;
  return CHORD_TOKEN_REGEX.test(clean);
}

function isChordOverLyricLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.includes("[")) return false;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  const chordCount = tokens.filter(isLikelyChordToken).length;
  return chordCount > 0 && chordCount / tokens.length >= 0.75;
}

function parseChordPositions(chordLine: string): Array<{ chord: string; col: number }> {
  const results: Array<{ chord: string; col: number }> = [];
  const regex = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(chordLine)) !== null) {
    const token = match[0];
    if (isLikelyChordToken(token)) {
      results.push({ chord: token, col: match.index });
    }
  }
  return results;
}

export interface ParsedSongResult {
  lines: ParsedLine[];
  uniqueChords: string[];
  chordEvents: ChordEvent[];
}

/**
 * Parses both:
 * 1) Inline bracket format: `[C]เช้าวันใหม่ [G]ลมพัดเย็น`
 * 2) Two-line Chord-over-Lyric format:
 *      C           G
 *      เช้าวันใหม่  ลมพัดเย็น
 */
export function parseChordSheet(
  rawText: string,
  bpm = 84,
  existingEvents: ChordEvent[] = []
): ParsedSongResult {
  const rawLines = rawText.replace(/\r\n/g, "\n").split("\n");
  const lines: ParsedLine[] = [];
  const uniqueSet = new Set<string>();
  const eventIndex = new Map<string, ChordEvent>();

  for (const ev of existingEvents) {
    eventIndex.set(`${ev.lineIndex}:${ev.segmentIndex}`, ev);
  }

  let outputLineIdx = 0;
  let i = 0;

  while (i < rawLines.length) {
    const current = rawLines[i];
    const trimmed = current.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Section headers like [Verse 1] or [Chorus]
    if (SECTION_LABEL_REGEX.test(trimmed)) {
      const label = trimmed.replace(/^\[|\]$/g, "").replace(/:$/, "").trim();
      lines.push({
        lineIndex: outputLineIdx++,
        segments: [],
        isSectionHeader: true,
        sectionLabel: label,
      });
      i++;
      continue;
    }

    // Format 1: Inline bracket `[C]lyric [G]lyric`
    if (/\[[A-G][#b]?[^\]]*\]/.test(current)) {
      const segments: ParsedSegment[] = [];
      const regex = /\[([^\]]+)\]/g;
      let lastIdx = 0;
      let segIdx = 0;
      let match: RegExpExecArray | null;
      let pendingChord: string | null = null;

      while ((match = regex.exec(current)) !== null) {
        const textBefore = current.slice(lastIdx, match.index);
        if (pendingChord !== null || textBefore.length > 0) {
          segments.push({
            chord: pendingChord,
            lyric: textBefore,
            segmentIndex: segIdx++,
          });
        }
        const candidate = match[1].trim();
        if (isLikelyChordToken(candidate)) {
          pendingChord = candidate;
          uniqueSet.add(candidate);
        } else {
          pendingChord = null;
        }
        lastIdx = regex.lastIndex;
      }

      const trailing = current.slice(lastIdx);
      if (pendingChord !== null || trailing.length > 0) {
        segments.push({
          chord: pendingChord,
          lyric: trailing,
          segmentIndex: segIdx++,
        });
      }

      lines.push({
        lineIndex: outputLineIdx++,
        segments,
      });
      i++;
      continue;
    }

    // Format 2: Two-line Chord-over-Lyric
    if (isChordOverLyricLine(current)) {
      const chords = parseChordPositions(current);
      const nextLine = rawLines[i + 1];
      const hasLyricBelow =
        nextLine !== undefined &&
        nextLine.trim().length > 0 &&
        !isChordOverLyricLine(nextLine) &&
        !SECTION_LABEL_REGEX.test(nextLine.trim());

      const segments: ParsedSegment[] = [];
      let segIdx = 0;

      if (hasLyricBelow) {
        const lyric = nextLine;
        if (chords.length > 0 && chords[0].col > 0) {
          const prefix = lyric.slice(0, chords[0].col);
          if (prefix) {
            segments.push({ chord: null, lyric: prefix, segmentIndex: segIdx++ });
          }
        }
        for (let c = 0; c < chords.length; c++) {
          const start = chords[c].col;
          const end = c + 1 < chords.length ? chords[c + 1].col : lyric.length;
          const slice = lyric.slice(start, end);
          uniqueSet.add(chords[c].chord);
          segments.push({
            chord: chords[c].chord,
            lyric: slice || " ",
            segmentIndex: segIdx++,
          });
        }
        i += 2;
      } else {
        // Pure instrumental chord line (e.g. Intro: C G Am F)
        for (const c of chords) {
          uniqueSet.add(c.chord);
          segments.push({
            chord: c.chord,
            lyric: "   ",
            segmentIndex: segIdx++,
          });
        }
        i += 1;
      }

      lines.push({
        lineIndex: outputLineIdx++,
        segments,
      });
      continue;
    }

    // Plain lyric line without chords
    lines.push({
      lineIndex: outputLineIdx++,
      segments: [{ chord: null, lyric: current, segmentIndex: 0 }],
    });
    i++;
  }

  // Build ordered ChordEvents, preserving synced timestamps where available
  const msPerMeasure = (60000 / Math.max(40, bpm)) * 4;
  const chordEvents: ChordEvent[] = [];
  let autoCursorMs = 0;

  for (const line of lines) {
    if (line.isSectionHeader) continue;
    for (const seg of line.segments) {
      if (!seg.chord) continue;
      const key = `${line.lineIndex}:${seg.segmentIndex}`;
      const existing = eventIndex.get(key);
      const id = existing?.id ?? `ev-${line.lineIndex}-${seg.segmentIndex}`;
      const timestampMs = existing ? existing.timestampMs : Math.round(autoCursorMs);
      seg.eventId = id;
      chordEvents.push({
        id,
        chord: seg.chord,
        timestampMs,
        lineIndex: line.lineIndex,
        segmentIndex: seg.segmentIndex,
      });
      autoCursorMs = timestampMs + msPerMeasure;
    }
  }

  return {
    lines,
    uniqueChords: Array.from(uniqueSet),
    chordEvents,
  };
}
