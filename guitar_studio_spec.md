# Guitar Blueprint Studio — Project Context & Technical Specification (Next.js + Neon Hybrid)

## 1. Project Context & Problem Statement
- **Target User:** Guitarist & programmer practicing simple-to-intermediate songs at home.
- **Pain Point:** YouTube guitar tutorials are too slow/talkative, hard to loop specific chord transitions, and don't let the player mix/record their own guitar + mic against a vocal-removed backing track for self-evaluation.
- **Hardware Setup:** Guitar amplifier + microphone connected directly to mobile phone, iPad, or desktop PC (via wired TRRS / USB-C / Lightning audio interface).
- **Target Platforms:** Mobile (Portrait), iPad (Portrait/Landscape), and Desktop PC — deployed as a **Web App / PWA** accessible from a single URL across all devices (same workflow as HealthTracker).

---

## 2. Tech Stack (Hybrid Cloud + Local DSP)
- **Framework:** Next.js (App Router) + TypeScript + Tailwind CSS + PWA support
- **Cloud Database (Cross-Device Metadata Sync):** **Neon (Serverless Postgres)** via `@neondatabase/serverless` + Drizzle ORM (or Prisma)
- **Local Binary Storage (Audio/Video/Recordings):** `IndexedDB` via `Dexie.js` (keeps large MP3/MP4 files, stems, and recorded takes fast, offline-ready, and free of cloud storage costs)
- **Animations & UI:** Framer Motion (`layoutId` for finger transitions, spring physics) + SVG + HTML5 `<canvas>`
- **Audio & DSP Engine:** Web Audio API + `AudioWorklet` (low-latency real-time DSP, vocal phase cancellation, mixing, and recording)
- **Optional Local AI Companion (for clean vocal removal):** Python FastAPI + `demucs` (pre-separates `no_vocals` backing track + `vocals` stem from local MP3/MP4 files)

---

## 3. Database & Storage Architecture (Hybrid)

### A. Neon Postgres Schema (Synced Across PC, iPad, Mobile)
Stores lightweight song metadata, lyrics, chords, and sync timestamps so songs prepared on PC appear immediately on iPad/phone.

```sql
CREATE TABLE songs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  artist TEXT,
  bpm INTEGER NOT NULL DEFAULT 84,
  transpose INTEGER NOT NULL DEFAULT 0,
  strum_pattern TEXT NOT NULL DEFAULT 'pop',
  raw_chord_text TEXT NOT NULL,
  unique_chords JSONB NOT NULL DEFAULT '[]',
  chord_events JSONB NOT NULL DEFAULT '[]', -- [{ id, chord, timestampMs, lineIndex, segmentIndex }]
  media_type TEXT NOT NULL DEFAULT 'none', -- 'local-audio' | 'local-video' | 'youtube' | 'none'
  youtube_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### B. IndexedDB (`Dexie.js` — Per-Device Heavy Media)
```ts
export interface LocalMediaAsset {
  songId: string;              // links to Neon songs.id
  backingTrackBlob?: Blob;     // original MP3/MP4 or no_vocals stem
  vocalStemBlob?: Blob;        // optional vocals stem for A/B compare
  updatedAt: number;
}

export interface RecordingTake {
  id: string;
  songId: string;
  createdAt: number;
  latencyOffsetMs: number;
  masterMixBlob: Blob;         // Backing + Guitar + Mic
  dryInputBlob: Blob;          // Isolated Guitar + Mic for solo critique
}
```

---

## 4. Application Architecture (2 Main Pages)

### Page 1: Song Manager & Stem Prep (`/manage`)
Dedicated workspace to prepare songs on PC (or any device), strip vocals, and lock chord timings.
1. **Song Library (Neon CRUD):** Create, edit, duplicate, delete, and search saved songs via Next.js Server Actions / Route Handlers backed by Neon Postgres.
2. **Smart Chord & Tab Parser:**
   - Parses both inline bracket format (`[C]เช้าวันใหม่ [G]ลมพัดเย็น`) and two-line Chord-over-Lyric format.
   - Automatically extracts `unique_chords` for Part 1 and structured line segments for Part 2.
3. **Media & Vocal Removal Pipeline:**
   - **Local Audio/Video (MP3, WAV, MP4):** Stored in device `IndexedDB` and decoded via `AudioContext.decodeAudioData` for `<canvas>` waveform rendering. Supports two vocal-removal modes:
     - *Real-time Phase Cancellation (`AudioWorklet`):* Mid-Side `(L - R)` center-channel attenuation with adjustable frequency band-pass/crossover to preserve bass & kick drum.
     - *AI Stem Upload / Local Demucs API:* Upload pre-separated `no_vocals` + `vocals` stems (or send file to local FastAPI `demucs` endpoint).
   - **YouTube Mode (IFrame Player API):** Fallback playback sync using `player.getCurrentTime()` for visual chord practice only (note: browser Cross-Origin rules prevent routing YouTube IFrame audio into Web Audio API for mixing/recording).
4. **DAW-Style Waveform & Tap-to-Sync Editor:**
   - Renders audio waveform on `<canvas>` with zoom & scrub.
   - **Tap-to-Sync:** Play audio and tap `Spacebar` (desktop) or touch pad (mobile/iPad) to stamp `timestampMs` onto each chord in sequence; saves synced `chord_events` directly to Neon.

---

### Page 2: Practice & Recording Studio (`/play/[songId]`)
Clean, distraction-free performance view divided into 2 parts:

#### Part 1: Blueprint Chord Guide (Warm-up & Fingering)
- Displays all `unique_chords` detected in the song as Technical Blueprint cards (dark blueprint grid `#081e4a`, crisp cyan/amber vector lines).
- **Interactive SVG Fretboard:**
  - Shows fret numbers, nut, strings `6–1`, finger dots (`1` Index, `2` Middle, `3` Ring, `4` Pinky), open (`O`), mute (`X`), and barre bars.
  - **Step-by-Step Finger Animation:** Highlights finger placement `1 → 2 → 3 → 4` sequentially with concise fingering tips.
  - **Web Audio Acoustic Synth:** Click "Strum Chord" or tap individual strings on the SVG to hear realistic plucked-string synthesis and verify clean notes.

#### Part 2: Karaoke & Live Recording Mixer
- **Sticky Blueprint HUD:**
  - **Current Chord + Next Chord Preview:** Mini SVG fretboards side-by-side with a **Countdown Progress Ring** (`stroke-dashoffset`) on the Next Chord 1 measure ahead.
  - **Animated Strumming Guide:** Real-time beat indicators (`↓` `↑` `•`) synced to BPM / timestamps.
- **Polished Karaoke Lyrics View:**
  - **Focus Hierarchy:** Active line scales up slightly (`scale-105`) with high-contrast white/amber text and auto-scrolls smoothly to vertical center; past/upcoming lines dim (`opacity-40`).
  - **Lyric Sweep:** CSS `background-clip: text` linear-gradient wipe across syllables synced to beat progress.
  - **Loop & Tempo Controls:** Click any chord pill/line to jump or set an A–B loop; adjust playback speed (`0.5x–1.0x`) without changing pitch.
- **Live Guitar + Mic Input & Dual-Track Recorder:**
  - Capture input via `navigator.mediaDevices.getUserMedia` with:
    ```ts
    { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }
    ```
  - **Input Chain (`AudioWorklet`):** Input Gain Meter, Built-in Chromatic Tuner, Noise Gate, Compressor, and optional light Reverb.
  - **Dual-Track Recording:**
    - Record **Master Mix** (`Backing Track + Guitar + Mic` via `MediaStreamAudioDestinationNode`) AND **Dry Input** (`Guitar + Mic` only) simultaneously into `IndexedDB`.
    - Include a **Latency Compensation Slider (ms)** to align recorded input with the backing track.
  - **Post-Take Self-Evaluation:** Toggle **Solo Dry Input** to hear mistakes clearly, **A/B Compare** against the original vocal stem, and view dual waveforms (Backing vs. Recorded Input) to check timing accuracy.

---

## 5. Visual & Animation Details (Blueprint Studio Aesthetic)
- **Theme:** Technical Blueprint / DAW (`#081e4a` grid background, `#0d2a63` translucent panels, `#fbbf24` amber active accents, `#5eead4` cyan highlights).
- **Typography:** `Noto Sans Thai` / `IBM Plex Sans Thai` for readable Thai lyrics + `JetBrains Mono` for chord names, BPM, and timestamps.
- **Chord Transition Animations:**
  - Use Framer Motion `layoutId` on finger dots so fingers visibly slide across strings/frets between chords.
  - Highlight **Anchor Fingers** (fingers that stay on the same fret/string across chord changes).
  - Animate plucked SVG strings with damped oscillation + directional pick sweep glow (`6→1` on downstroke, `1→6` on upstroke).

---

## 6. Mobile & iPad (iOS/Android) Implementation Notes
- **AudioContext Unlock:** Always call `await audioCtx.resume()` inside the first user tap/click handler (required by iOS Safari).
- **Hardware Latency:** Recommend wired TRRS or USB-C/Lightning audio interfaces with wired headphones for monitoring; warn users against Bluetooth headphones during live recording (~150–250ms latency).
- **Responsive Breakpoints:**
  - *Mobile Portrait:* Sticky compact HUD (Current/Next Chord + Record button) at top; scrollable karaoke lyrics below.
  - *iPad / Desktop Landscape:* 2-column split view (Left: Animated Fretboard + Mixer/Waveform; Right: Full-height Karaoke Lyrics).

---

## 7. Suggested Implementation Phases for Antigravity
1. **Phase 1 (Next.js + Neon + Part 1/2 Core):** Scaffold Next.js App Router + Tailwind + Framer Motion + Neon Postgres (`songs` table & API/Server Actions); build Chord DB, Smart Parser, Part 1 Blueprint Fretboard, and Part 2 Karaoke UI with Web Audio strum synth.
2. **Phase 2 (Local Media, Waveform & Sync):** Add `IndexedDB` (`Dexie.js`), `<canvas>` Waveform renderer, Tap-to-Sync timestamp editor (persisting `chord_events` to Neon), and `AudioWorklet` Phase Cancellation vocal reducer.
3. **Phase 3 (Live Input & Dual-Track Recorder):** Integrate `getUserMedia` (disabled AEC/NS/AGC), Chromatic Tuner, Master/Dry dual-track recording, Latency Compensation, and Post-Take A/B review.
4. **Phase 4 (Optional AI Stem Companion):** Add local Python FastAPI + `demucs` endpoint for 1-click clean vocal separation.
