# 15 · รันระบบแบบฟรี ไม่ต้องเปิด Mac (Render Free + Supabase + Cloudflare Free)

```
ผู้ใช้ ──► Cloudflare Worker "regulatory-workflow" (Free)
            ├─ หน้าเว็บ (static assets)
            ├─ /api/* ──► Render Free "regulatory-workflow-api" (Docker: API + งานเบื้องหลัง)
            │                ├─ Supabase Postgres  (ข้อมูลทั้งหมด: มีอยู่แล้ว ไม่ต้องย้าย)
            │                └─ Supabase Storage   (ไฟล์แนบ ผ่าน S3 API)
            └─ cron ทุก 10 นาที: เรียก API_ORIGIN/api/health ให้ Render ไม่หลับ
ล็อกอิน: Central (Supabase Auth, AUTH_MODE=oidc) เหมือนเดิม
```

ค่าใช้จ่าย: 0 บาท (ทุกตัวใช้แผนฟรี ไม่ต้องใส่บัตรเครดิต)

## ข้อจำกัดของแผนฟรีที่ต้องรู้
- **เครื่อง Render ฟรีเล็กและช้า** (RAM 512 MB, CPU ส่วนแบ่งน้อย) API ใช้ RAM ราว 150 MB จึงพอ แต่คำขอหนักๆ จะช้ากว่าบน Mac
- **Render หลับเมื่อไม่มีคำขอ 15 นาที** cron ของ Cloudflare ปลุกทุก 10 นาทีจึงไม่หลับ ถ้าหลับ (เช่น ping พลาด) คำขอแรกรอประมาณ 1 นาที และ timer/การส่งต่องานจะหยุดระหว่างหลับ แล้วทำต่อเมื่อตื่น
- **750 ชั่วโมงฟรีต่อเดือน** พอสำหรับบริการเดียวรันทั้งเดือน (สูงสุด 744 ชม.) ห้ามสร้างบริการฟรีตัวที่สองใน workspace เดียวกัน ไม่งั้นชั่วโมงหมดกลางเดือนและบริการถูกพักจนสิ้นเดือน
- **Render รีสตาร์ตบริการฟรีได้ทุกเมื่อ** ไม่เสียข้อมูล เพราะข้อมูลอยู่ใน Supabase ทั้งหมด
- **Supabase Free:** ฐานข้อมูล 500 MB, Storage 1 GB (bucket ตั้งไว้ไม่เกิน 50 MB ต่อไฟล์ ระบบรับไฟล์ไม่เกิน 25 MB อยู่แล้ว) โปรเจกต์ไม่ถูกพักเพราะ API เรียกฐานข้อมูลตลอด
- แผนฟรีเหมาะกับ Dev/Test และผู้ใช้จำนวนน้อย ถ้าจะใช้จริงในองค์กร ควรอัปเกรด Render Starter (~$7/เดือน) ซึ่งไม่หลับและเร็วกว่า โดยไม่ต้องแก้โค้ด

## ที่ทำไว้แล้ว
- ฐานข้อมูล Supabase `regulatory_workflow` มีทีมและหน่วยงานที่สร้างไว้แล้ว (API บน Mac ใช้ฐานนี้อยู่แล้ว จึงไม่ต้องย้ายข้อมูล)
- สร้าง bucket `workflow-files` (private) ใน Supabase Storage แล้ว
- `render.yaml` (Blueprint), `GET /api/health` (ไม่ต้องล็อกอิน ตอบแค่ `{"ok":true}`), cron กันหลับใน `wrangler.jsonc`

## ที่ต้องทำเอง (ประมาณ 15 นาที ห้ามส่งรหัสผ่านหรือ key ในแชต)

### 1. Supabase Storage key (โปรเจกต์ `regulatory_workflow`)
Storage → **S3 Configuration** (หรือ Settings → Storage) → **New access key** เก็บ Access key ID และ Secret access key ไว้ใช้ข้อ 2
- Endpoint: `https://kafbjrontleecwsehoez.storage.supabase.co/storage/v1/s3`
- Region: `ap-northeast-1`

### 2. Render (สมัครฟรีด้วย GitHub ที่ https://render.com)
1. New → **Blueprint** → เลือก repo `vpunpum-sudo/regulatory_workflow-` (อนุญาตให้ Render เห็น repo นี้) → Render อ่าน `render.yaml` เอง
2. กรอกค่าที่ถาม (คัดลอกจาก `.env.api` บน Mac ได้เลย):
   - `DATABASE_URL` = ค่าเดียวกับใน `.env.api`
   - `OIDC_ISSUER` = ค่าเดียวกับใน `.env.api`
   - `BOOTSTRAP_ADMINS` = ค่าเดียวกับใน `.env.api`
   - `S3_ENDPOINT`, `S3_REGION` = จากข้อ 1
   - `S3_ACCESS_KEY`, `S3_SECRET_KEY` = key จากข้อ 1
3. กด Apply แล้วรอ build (ครั้งแรก 5-10 นาที) เปิด `https://<ชื่อบริการ>.onrender.com/api/health` ต้องได้ `{"ok":true}`

### 3. Cloudflare (Workers → `regulatory-workflow` → Settings → Variables and Secrets)
เปลี่ยน `API_ORIGIN` เป็น URL ของ Render (เช่น `https://regulatory-workflow-api.onrender.com`) แล้วบันทึก มีผลทันที ไม่ต้อง build ใหม่
cron กันหลับมาพร้อม `wrangler.jsonc` หลัง merge PR เข้า main (Workers Builds deploy ให้เอง) ดูได้ที่ Settings → Triggers

### 4. ปิดของบน Mac
เปิดเว็บ ล็อกอิน ตรวจว่าเห็นทีมเดิม แล้วหยุด `npm run api:hosted` และ `cloudflared` บน Mac ได้เลย

## ถ้ามีปัญหา
- หน้าเว็บขึ้น 502 "The API is not reachable": Render ยัง build ไม่เสร็จ หรือกำลังตื่น (รอ 1 นาที) ดู Logs ใน Render
- Render log ขึ้น `... is required`: ยังไม่ได้กรอกค่านั้นในข้อ 2 (Render → Environment)
- อัปโหลดไฟล์แนบไม่ได้: ตรวจ `S3_ENDPOINT` ต้องลงท้าย `/storage/v1/s3` และ `S3_REGION` ต้องตรงกับ region ของโปรเจกต์
- ถอยกลับไปใช้ Mac: ตั้ง `API_ORIGIN` กลับเป็น URL ของ tunnel (ข้อมูลเป็นชุดเดียวกัน)
