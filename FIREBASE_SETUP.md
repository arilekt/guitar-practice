# Firebase Setup Guide (สำหรับใช้ร่วมกับโปรเจกต์ HealthTracker)

> อย่าทับ Rules เดิมของ HealthTracker — ให้คัดลอกเฉพาะบล็อกด้านล่างไป **วางต่อท้าย** ใน Rules เดิมของโปรเจกต์

## 1. เพิ่ม Authorized Domain สำหรับ Google Sign-In
1. เข้า Firebase Console -> **Authentication** -> **Settings** -> **Authorized domains**
2. กด **Add domain** แล้วใส่:
   `arilekt.github.io`
3. กด Add

## 2. เพิ่ม Firestore Security Rules
1. เข้า Firebase Console -> **Firestore Database** -> **Rules**
2. คัดลอกเนื้อหาจากไฟล์ `firebase/guitar-practice.firestore.rules.snippet` ไปวาง **ข้างใน** `match /databases/{database}/documents { ... }` (ต่อจาก rules เดิมของ HealthTracker)
3. กด **Publish**

## 3. เพิ่ม Firebase Storage Rules + ตั้ง CORS
### 3.1 Storage Rules
1. เข้า Firebase Console -> **Storage** -> **Rules**
2. คัดลอกเนื้อหาจากไฟล์ `firebase/guitar-practice.storage.rules.snippet` ไปวาง **ข้างใน** `match /b/{bucket}/o { ... }` (ต่อจาก rules เดิม)
3. กด **Publish**

### 3.2 Storage CORS (เพื่อให้โหลด MP3 มา cache ลง IndexedDB และเข้า Web Audio API ได้)
รันคำสั่งนี้ 1 ครั้ง (แทน `<BUCKET_NAME>` ด้วยค่า `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` ใน `.env.local` เช่น `xxx.firebasestorage.app`):

```bash
gsutil cors set firebase/cors.json gs://<BUCKET_NAME>
```

หรือใช้ Google Cloud CLI:
```bash
gcloud storage buckets update gs://<BUCKET_NAME> --cors-file=firebase/cors.json
```

(ถ้าไม่มี `gsutil`/`gcloud` ในเครื่อง สามารถเปิด **Google Cloud Shell** จากไอคอน Terminal มุมขวาบนใน Google Cloud Console แล้วรันคำสั่งเดียวกันได้)

## 4. GitHub Actions Secrets
ตั้งค่าครบทั้ง 6 ตัวแล้วใน repo `arilekt/guitar-practice` (`NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`, `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID`, `NEXT_PUBLIC_FIREBASE_APP_ID`)
- ตรวจสอบได้ที่: GitHub Repo -> **Settings** -> **Secrets and variables** -> **Actions**

## 5. เปิด Firebase AI Logic (สำหรับให้ AI แกะคอร์ดและเนื้อเพลงอัตโนมัติตอนอัปโหลด MP3)
1. เข้า Firebase Console -> เมนู **AI Logic** (ด้านซ้าย) -> กด **Get Started**
2. เลือก **Gemini Developer API** -> กดเปิดใช้งาน (ไม่ต้องใส่ API key เพิ่มในโค้ด ใช้ผ่าน Firebase SDK ตรงๆ)
