# 13 · Deploy บน Cloudflare (Worker + Container + Supabase + R2 + Access)

> **สถานะ deploy ปัจจุบัน (แผน Workers Free):** `wrangler.jsonc` deploy เฉพาะหน้าเว็บ (static assets) โดยไม่มีค่าใช้จ่ายและไม่ใช้ secret ส่วน `/api` ตอบ 503 ระบบเต็ม (API ใน Container + cron + R2) อยู่ใน `wrangler.container.jsonc` และต้องใช้แผน Workers Paid: `npx wrangler deploy -c wrangler.container.jsonc`
>
> **ทำไมรัน API บน Workers Free ตรงๆ ไม่ได้:** (1) Ajv สร้างโค้ดด้วย `new Function` ซึ่ง Workers ห้าม (2) Free จำกัด CPU 10 ms ต่อคำขอ ไม่พอสำหรับ engine/validation (3) จำกัด 50 subrequest ต่อคำขอ (4) cron ถูกจำกัด CPU เท่ากัน ทางเลือกที่ไม่เสียเงินคือรัน API ที่อื่น (เช่น เครื่องของตัวเอง) แล้วให้เว็บชี้มา

สถานะ: โค้ดและไฟล์ตั้งค่าพร้อมแล้ว **ยังต้องมีค่าจริง 5 อย่างจากเจ้าของระบบ** ก่อนใช้งานได้ ถ้ายังไม่ตั้ง ทุก `/api` ตอบ 503 (ปิดไว้ก่อน ไม่เปิดให้ใครเข้า)

## สถาปัตยกรรม

```
ผู้ใช้ ──► Cloudflare Access (ล็อกอินด้วย IdP ขององค์กร)
            └─► Worker "regulatory-workflow"
                 ├─ หน้าเว็บ (static assets, dist/web)
                 ├─ /api/*  ──► Container "Api" (Node: API + งานเบื้องหลัง)
                 │                ├─ Supabase Postgres (ข้อมูลทั้งหมด)
                 │                └─ R2 (ไฟล์แนบ ผ่าน S3 API)
                 └─ cron ทุก 1 นาที: ปลุก Container ให้ timer, schedule, escalation, audit chain ทำงาน
```

เหตุที่ใช้ Container: ตัวตรวจฟอร์ม (Ajv) สร้างโค้ดตอนรัน ซึ่ง Workers ห้าม จึงรัน API เดิมใน Container แทน ไม่ต้องแก้โค้ดที่ผ่านการทดสอบแล้ว Container ตรวจ token ของ Access ซ้ำอีกชั้น (ไม่เชื่อ request เพียงเพราะมาจาก Worker)

## ที่ทำไว้แล้ว
- Supabase โปรเจกต์ `regulatory_workflow`: schema ครบ 60 ตาราง, RLS เปิดทุกตาราง, ถอนสิทธิ์ `anon`/`authenticated`
- ฐานข้อมูลว่าง ไม่มีข้อมูลจริง

## ที่ต้องทำเอง (ไม่ส่งค่าในแชต ตั้งใน Cloudflare dashboard → Workers → regulatory-workflow → Settings → Variables and Secrets)
1. **R2:** สร้าง bucket (เช่น `regulatory-workflow-files`) และ API token แบบ Object Read & Write ของ bucket นั้น
   - Variables: `S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`, `S3_BUCKET`, `S3_REGION=auto`
   - Secrets: `S3_ACCESS_KEY`, `S3_SECRET_KEY`
2. **ฐานข้อมูล:** Secret `DATABASE_URL` = connection string ของ Supabase (แนะนำแบบ pooler, Supabase → Connect)
3. **Cloudflare Access:** สร้าง Application (Self-hosted) ครอบโดเมนของ Worker และตั้ง policy ว่าใครเข้าได้ แล้วตั้ง
   - Variables: `ACCESS_TEAM_DOMAIN=https://<team>.cloudflareaccess.com`, `ACCESS_AUD=<Application Audience (AUD) Tag>`
4. **ผู้ดูแลคนแรก:** Variable `BOOTSTRAP_ADMINS=<อีเมลที่ใช้ล็อกอิน>` (คั่นด้วย , ได้หลายคน) คนเหล่านี้ได้ `platform_admin` ตอนล็อกอินครั้งแรก
5. **(ถ้าใช้ Connector ที่มี secret)** Secret `INTEGRATION_KEK` = 32 ไบต์ base64 (สร้างด้วย `openssl rand -base64 32`)

## ข้อจำกัดที่ต้องรู้
- **ต้องใช้แผน Workers Paid** (Containers) และ Container จะรันต่อเนื่องเพราะ cron ปลุกทุกนาที (มีค่าใช้จ่ายตามเวลารัน)
- ทีมและ role ของผู้ใช้จัดการในระบบ (`iam.*`) ไม่ได้มาจาก IdP: ผู้ดูแลต้องสร้าง org unit/ทีม และกำหนดสิทธิ์ผู้ใช้ผ่านระบบ (ทำได้จากหน้า "สิทธิ์ผู้ใช้" ทั้งการสร้าง/เปลี่ยนชื่อ/ปิดใช้งานทีม และการกำหนด role/ทีมของผู้ใช้)
- แจ้งเตือนทางอีเมลยังไม่เปิดใน Container (ยังไม่ได้เลือกบริการอีเมล)
- Golden Set / AI จริง: `AI_PROVIDER` ค่าเริ่มต้น off ไม่เปิดจนกว่าจะอนุมัติ
- ยังไม่ได้ทดสอบ build image ใน Cloudflare จริง (sandbox นี้ pull image จาก Docker Hub ไม่ได้ชั่วคราว) การ deploy ครั้งแรกคือการทดสอบนั้น

## ตั้งค่า Workers Builds (ครั้งเดียว)
Settings → Builds: Git repository = `vpunpum-sudo/regulatory_workflow-`, **Production branch = `main`**, Root directory = `/`, Build command ว่าง (ไฟล์ `wrangler.jsonc` รัน `npm run build:cloudflare` เอง), Deploy command = `npx wrangler deploy` ถ้า build ติดตั้งแค่ ~22 แพ็กเกจและฟ้องว่าหาไฟล์ static ไม่เจอ แปลว่ากำลัง build branch ผิด (ไม่ใช่ main)

หมายเหตุ: ถ้า Production branch ไม่ได้บันทึกเป็น `main` Cloudflare จะถือว่า build ของ main เป็น preview และรัน `wrangler preview` ซึ่งล้ม (ต้องมี block `previews`) ให้ตั้งและกดบันทึก Production branch = `main` ใน Settings → Builds ก่อน
