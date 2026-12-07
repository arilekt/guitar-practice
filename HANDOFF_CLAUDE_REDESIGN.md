# Handoff Context for Claude — Guitar Studio UX/UI Redesign

## 1. Project & Hardware Context
- **Workspace:** `d:\DEV_WORKSPACE\guitar-practice`
- **Original Spec:** `guitar_studio_spec.md`
- **User Setup:** Plays **electric guitar** (amp + mic connected to PC / iPad / Mobile via wired interface).
- **Goal:** Practice Thai & English songs at home with synced chord/solo guitar guidance, real MP3 backing track (with vocal cut), multi-line karaoke lyrics, built-in guitar tuner, and dual-track recording.
- **Dev Sample Song & Audio Already Wired:**
  - Song in local fallback DB (`.data/songs.json`): **แพ้ทาง — Labanoon** (`id: c936dbe8-2d9f-4d31-bf96-a5a489281923`, 97 BPM, Key A, unique chords `A, E, F#m, D`, 83 chord events, 65 Intro/Interlude TAB notes).
  - Real MP3 at `แพ้ทาง - LABANOON.mp3` (copied to `public/dev-audio/pae-tang.mp3`, gitignored) auto-loads into IndexedDB when opening `/play/c936dbe8-2d9f-4d31-bf96-a5a489281923` or `/manage`.

---

## 2. Tech Stack & Working Backend/Audio Layer (Keep Intact)
- **Framework:** Next.js 15.5 (App Router) + React 19 + TypeScript + Tailwind CSS v4 + Framer Motion + Lucide icons (`pnpm dev`, `pnpm typecheck`, `pnpm build` all pass).
- **Database:** Drizzle ORM + `@neondatabase/serverless` (`src/db/schema.ts`, `drizzle/0000_init_songs.sql`), currently running in local JSON fallback mode (`.data/songs.json` via `src/lib/songs-repo.ts`) until `DATABASE_URL` is added to `.env.local`.
- **Client Media Storage:** Dexie (`IndexedDB`) in `src/lib/local-db.ts` (backing track blobs, optional vocal stems, dual-track recordings).
- **Audio & DSP Modules (Functional):**
  - `src/lib/audio/backing-engine.ts` + `public/worklets/vocal-remover-processor.js`: MP3 playback, pitch-preserved speed (`0.5x–1.0x`), A–B loop, Mid-Side vocal cut, waveform peak extraction.
  - `src/lib/audio/strum-synth.ts`: Web Audio guitar synth (`electric` / `acoustic` / `nylon` + `clean` / `reverb` / `chorus` / `warm`).
  - `src/lib/audio/live-input-engine.ts` + `public/worklets/input-chain-processor.js`: Raw `getUserMedia` (AEC/NS/AGC off), noise gate, compressor, light reverb, autocorrelation pitch detector (`detectPitch`), dual-track recorder (Master Mix + Dry Input).
- **Music Logic:**
  - `src/lib/chord-db.ts`: Chord voicings, transposition, anchor finger detection.
  - `src/lib/chord-parser.ts`: Parses `[C]lyric` inline & 2-line chord-over-lyric formats.
  - `src/lib/strum-patterns.ts`: 8-step strumming patterns (`pop`, `ballad`, `folk`, `rock`, `fingerpick`).
  - `src/lib/tab-presets.ts`: Lead/Solo TAB track for `แพ้ทาง` (Intro Bars 1–8 + Interlude).

---

## 3. Current Routes & UI Files (Target for UX/UI Redesign)
- **Page 1 — Song Manager & Prep (`/manage`):**
  - `src/components/SongManagerClient.tsx` — Song CRUD, Smart Parser preview, Local MP3/Stem upload, Tap-to-Sync, and Tuner.
  - `src/components/TapToSyncEditor.tsx` — `<canvas>` waveform + Spacebar/Tap timestamp stamping.
  - `src/components/WaveformCanvas.tsx` — Waveform renderer.
  - `src/components/GuitarTunerPanel.tsx` — 6-string electric guitar mic tuner (`E2 A2 D3 G3 B3 E4`) with reference tone playback.
- **Page 2 — Practice & Recording Studio (`/play/[songId]`):**
  - `src/components/PracticeStudioClient.tsx` — Main studio layout, 60fps DOM-ref scrubber & lyric sweep, Track Mode (`คอร์ด` / `โซโล่` / `อัตโนมัติ`), transport, right control rail, and multi-line fading karaoke lyrics.
  - `src/components/HorizontalGuitarStage.tsx` — Horizontal static rosewood electric guitar neck (facing-player view: Nut & 6-in-line headstock on right, Frets 1–7 right-to-left or dynamic high frets for Solo/TAB, String 6 Low E at top -> String 1 High e at bottom), left `↓ / ↑` strum indicator, color-coded fingers (`1` orange, `2` blue, `3` red, `4` violet), and 6-string TAB strip in Solo mode.
  - `src/components/BlueprintChordGuide.tsx` & `src/components/BlueprintFretboard.tsx` — All-chords modal/drawer.
  - `src/components/LiveInputMixerPanel.tsx` — Live mic/guitar input, tuner, dual-track recorder & post-take review.
- **Global Styles:** `src/app/globals.css`, `src/app/layout.tsx` (`IBM Plex Sans Thai` + `JetBrains Mono`).

---

## 4. User Feedback & Strict UX/UI Requirements for Redesign
1. **Why the current UI failed:** User explicitly called the current UI ugly and "looks very AI-generated" (initially too much neon blueprint grid/glow; even after switching to Studio Dark charcoal, the overall layout, ergonomics, visual polish, and hierarchy still feel amateur/generic).
2. **Guitar Display Preferences:**
   - **Horizontal electric guitar neck** (static, clean, realistic frets always visible — NEVER use SVG `url(#gradient)` on zero-width vertical `<line>`, use `<rect>`).
   - **No weird drawn hands or acoustic guitar body.** Keep strum direction as clean up/down symbols (`↓ / ↑`), and let finger dots glide smoothly on the neck.
   - **Color-coded fingers** (`1` Index, `2` Middle, `3` Ring, `4` Pinky) with clear open (`O`) / mute (`×`) and anchor-finger cues.
   - **Separate Track Mode option** (`คอร์ด` vs `โซโล่ / TAB` vs `อัตโนมัติ`) because chord rhythm and lead solo TAB should not be mixed together.
3. **Lyrics Display Preferences:**
   - **Multi-line fading karaoke view**: multiple lines visible, past & upcoming lines gradually faded, active current line focused in center with smooth highlight running in sync with the vocal/song, chords positioned cleanly above the Thai lyrics.
4. **Performance Constraint:**
   - Must NOT stutter during MP3 playback. Keep 60fps progress/highlight updates off React state (use DOM refs / CSS transforms / canvas) and keep `HorizontalGuitarStage` memoized so React only re-renders on discrete chord/beat/line transitions.
5. **Song Manager (`/manage`) & Tuner:**
   - Still needs cohesive UX redesign to match `/play` (currently `/manage` still carries old `#081e4a` blue classes while `/play` was moved to `#111317` dark charcoal).
   - Keep the 6-string mic **Guitar Tuner** (`GuitarTunerPanel.tsx`) accessible from both `/manage` and `/play`.
6. **Note on Sync:** `แพ้ทาง` currently has auto-spaced BPM timestamps (not yet Tap-to-Synced to the exact MP3 intro/vocal timings).

---

## 5. Quick Start After Reboot
```bash
cd d:\DEV_WORKSPACE\guitar-practice
pnpm dev
# Open:
# http://localhost:3000/play/c936dbe8-2d9f-4d31-bf96-a5a489281923
# http://localhost:3000/manage
```
