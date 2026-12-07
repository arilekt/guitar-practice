# Guitar Studio — Electric Guitar Practice, Sync & Recording

เว็บแอปซ้อมกีตาร์ไฟฟ้า/โปร่งแบบรันบนเครื่อง (Local-First) รองรับเพลงไทยและสากล พร้อมคอร์ดซิงก์เนื้อร้อง, โหมด Solo/TAB ไหลต่อเนื่อง, เสียงกีตาร์ SoundFont จริง + เอฟเฟกต์แอมป์ผสมกันได้, ตัวตั้งสายไมค์ และอัดเสียง 2 แทร็ก

## 1. Tech Stack & Architecture

- **Framework:** Next.js 15.5 (App Router) + React 19 + TypeScript + Tailwind CSS v4 + Framer Motion + Lucide Icons
- **Backend & Storage:**
  - REST API: `src/app/api/songs/route.ts` และ `src/app/api/songs/[id]/route.ts` (validate/clamp `bpm` 40–220, `transpose` -11..11, `title`)
  - Database: Drizzle ORM + Neon Postgres (`src/db/schema.ts`), โหมดเริ่มต้นใช้ Local JSON Fallback ที่ `.data/songs.json` ผ่าน `src/lib/songs-repo.ts` จนกว่าจะตั้ง `DATABASE_URL` ใน `.env.local`
  - Client Media Storage: Dexie (`IndexedDB`) ใน `src/lib/local-db.ts` เก็บไฟล์ MP3/WAV/MP4, Vocal Stem และเทคที่อัดไว้บนเครื่องแบบออฟไลน์
- **Audio Engine & DSP:**
  - `src/lib/audio/strum-synth.ts`: ใช้ `smplr` โหลด SoundFont กีตาร์จริง (`FluidR3_GM`: `electric_guitar_clean`, `overdriven_guitar`, `acoustic_guitar_steel`, `acoustic_guitar_nylon`) แคชลง Browser Cache API และวิ่งผ่าน **Shared Amp Bus** ชุดเดียว (`Overdrive`, `Warm`, `Chorus`, `Delay`, `Echo`, `Reverb` + Soft Limiter) พร้อม `AudioContext({ latencyHint: "playback" })`
  - `src/lib/audio/backing-engine.ts` + `public/worklets/vocal-remover-processor.js`: เล่น MP3 ปรับความเร็ว `0.5x–1.0x` (Pitch-Preserved), Loop A–B, ตัดเสียงร้อง Mid-Side (`280–4500 Hz`)
  - `src/lib/audio/live-input-engine.ts` + `public/worklets/input-chain-processor.js`: รับไมค์/อินพุตสด (ปิด AEC/NS/AGC), Noise Gate, Compressor, Reverb, Chromatic Pitch Detector และอัด Dual-Track (Master Mix + Dry Input)
- **Config (`next.config.ts`):** ตั้ง `outputFileTracingRoot` ชี้มาที่โฟลเดอร์โปรเจกต์ และปิด `devIndicators`

---

## 2. Quick Start

```bash
cd d:\DEV_WORKSPACE\guitar-practice
pnpm install
pnpm dev
```

เปิดใช้งาน:
- **จัดการเพลง & Tap-to-Sync:** `http://localhost:3000/manage`
- **ห้องซ้อม (เพลงตัวอย่าง "แพ้ทาง — Labanoon"):** `http://localhost:3000/play/c936dbe8-2d9f-4d31-bf96-a5a489281923`

ตรวจสอบโค้ดก่อน build:
```bash
pnpm typecheck
pnpm build
```

---

## 3. UX/UI Flow & Features

### หน้า 1: Song Manager (`/manage` — `src/components/SongManagerClient.tsx`)
แบ่งฝั่งขวาเป็น 3 แท็บเพื่อลดการเลื่อนยาว:
1. **เนื้อเพลงและคอร์ด:** แก้ไขชื่อเพลง, ศิลปิน, BPM, Transpose, จังหวะดีดเริ่มต้น และวางเนื้อร้องพร้อมคอร์ดได้ทั้งแบบ `[A]เนื้อเพลง` หรือ 2 บรรทัด (คอร์ดด้านบน/เนื้อร้องด้านล่าง) พร้อมพรีวิวสด
2. **ไฟล์เสียง & Tap-to-Sync (`TapToSyncEditor.tsx`):**
   - อัปโหลดไฟล์ MP3/WAV/MP4 (เก็บใน IndexedDB เครื่องนี้ ไม่ใช้ YouTube เพื่อเลี่ยงปัญหาลิขสิทธิ์และ Cross-Origin)
   - กดเล่นแล้วเคาะ `Spacebar` เพื่อประทับเวลาคอร์ดทีละตัว มีปุ่ม `Undo`, `-0.1s`, `+0.1s` และ **`ล้าง Sync`** (รีเซ็ตกลับเป็นค่า BPM)
3. **ตั้งสายกีตาร์ (`GuitarTunerPanel.tsx`):** ตั้งสายมาตรฐาน 6 สาย (`E2 A2 D3 G3 B3 E4`) พร้อมเสียงอ้างอิงและเข็มวัดเซ็นต์

### หน้า 2: Practice Studio (`/play/[songId]` — `src/components/PracticeStudioClient.tsx`)
- **Top Bar:**
  - ปุ่ม **เล่น / หยุด** (รองรับคีย์ลัด `Spacebar`)
  - สวิตช์โหมดแทร็ก: **`คอร์ด`** / **`โซโล่ / TAB`** / **`อัตโนมัติ`**
  - สวิตช์แหล่งเสียง 3 โหมด: **`เพลง`** (MP3 ล้วน) / **`ไกด์เพียว`** (เสียงกีตาร์จากโปรแกรมล้วน ปิด MP3) / **`Mix`** (เล่นพร้อมกัน)
  - ปุ่มเครื่องมือ: **`แอมป์`** (ผสมเอฟเฟกต์ `Overdrive + Warm + Chorus + Delay + Echo + Reverb` ได้อิสระ), **`ตั้งสาย`**, **`คอร์ด`**, **`อัดเสียง`**
- **Guitar Stage (`HorizontalGuitarStage.tsx`):**
  - **โหมดคอร์ด:** คอกีตาร์ไฟฟ้าไม้โรสวูด 7 เฟรต (นิ้วแยกสี `1` ส้ม, `2` ฟ้า, `3` แดง, `4` ม่วง + วงแหวนค้างนิ้ว) และแถบจังหวะดีด 8 ช่อง (ค่าเริ่มต้น `Pop ไทย: ลง ลง ขึ้น ขึ้น ลง` และคลิกแต่ละช่องเพื่อสลับ `↓ / ↑ / พัก` เองได้)
  - **โหมดโซโล่ / TAB:** แถบ TAB ไหลต่อเนื่อง 60fps ผ่าน DOM `translate3d` ชนเส้น Playhead ด้านซ้าย + คอกีตาร์นิ่ง 15 เฟรต (`Fret 1–15`) พร้อมเส้นประเชื่อมโน้ตปัจจุบันไปยังโน้ตถัดไป
- **Transport & Karaoke Lyrics:**
  - Scrubber 60fps (อัปเดตผ่าน DOM ref ไม่ทำให้ React กระตุก), Loop A–B, Speed `0.5x–1.0x`, Transpose และปุ่ม **`คอร์ดง่าย (Capo 2)`** (ลด 2 ครึ่งเสียงให้เล่นคอร์ดเปิดไม่ทาบ เช่น `A E F#m D` → `G D Em C`)
  - เนื้อร้องคาราโอเกะหลายบรรทัดค่อยๆ จาง กวาดไฮไลต์สีเหลืองต่อเนื่องซ้ายไปขวาทีละคำ

---

## 4. Workflow เพิ่มเพลงใหม่และ Sync เวลา

1. สร้างเพลงใหม่ที่ `/manage` → วางเนื้อเพลงพร้อมคอร์ด → กด **บันทึกเพลง**
2. ไปที่แท็บ **ไฟล์เสียง & Tap-to-Sync** → อัปโหลดไฟล์ MP3 ของเพลงนั้น
3. กด **เล่น** แล้วเคาะ `Spacebar` ตามจังหวะเปลี่ยนคอร์ด (หรือใช้ปุ่ม `-0.1s` / `+0.1s` ปรับละเอียด) → กด **บันทึก Sync**
4. *(ทางเลือก)* หากต้องการแกะโครงสร้างเวลาหรือคอร์ดจากคลิปสอน/ไฟล์ MP3 ด้วย `gemini-api` CLI:
   ```powershell
   gemini-api analyze -m gemini-3.5-flash-lite "สรุปคีย์ คอร์ด จังหวะดีด และเวลาเริ่มแต่ละท่อน" -i "path/to/song.mp3"
   ```
   *(ควรตั้ง Monthly Spend Cap ใน Google AI Studio เสมอเมื่อใช้คีย์ Tier 1)*

---

## 5. ข้อจำกัดทางเทคนิค (Browser / Hardware Notes)

- **Monitor กีตาร์สดผ่านเว็บ:** บน Windows (WASAPI) มีดีเลย์ราว 15–40ms แนะนำให้ฟังเสียงเอฟเฟกต์จากแอมป์จริง (0ms) แล้วใช้เว็บเล่น Backing Track / บันทึกเสียง
- **ตัดเสียงร้อง Mid-Side (`L - R`):** ตัดได้เฉพาะเสียงที่อยู่กลางเวที หากเพลงมิกซ์กีตาร์/กลองไว้ตรงกลางเสียงจะเบาลงไปด้วย หากต้องการ Backing Track ไร้เสียงร้องคมชัด ให้แยกไฟล์ offline ด้วย AI (เช่น Demucs) แล้วอัปโหลดไฟล์ `no_vocals` เข้า `/manage`
- **Solo/TAB Track:** ปัจจุบันเพลงตัวอย่าง `แพ้ทาง` ผูก TAB ไว้ใน `src/lib/tab-presets.ts` (Intro `0:00`, Intro Riff `0:10.9`, Interlude `1:08.9`)
