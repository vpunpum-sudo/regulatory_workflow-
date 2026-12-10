# รัน API เองโดยไม่เสียค่าใช้จ่าย (หน้าเว็บบน Cloudflare Free + API บนเครื่อง/เซิร์ฟเวอร์ของคุณ + Supabase)

ฐานข้อมูล Supabase (`regulatory_workflow`) สร้างตารางครบแล้ว หน้าเว็บอยู่บน Cloudflare Free แล้ว เหลือรัน API เอง

## 1. ตั้งค่า (ทำเอง ห้ามส่งรหัสผ่านในแชต)
1. `cp .env.api.example .env.api` แล้วกรอก `DATABASE_URL` (รหัสผ่านฐานข้อมูลจาก Supabase), `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `BOOTSTRAP_ADMINS`
2. ไฟล์ `.env.api` ถูก gitignore ไว้แล้ว ห้าม commit
3. ไฟล์แนบ: `POSTGRES_PORT=5433 docker compose up -d objects` (SeaweedFS ในเครื่อง) หรือกำหนด `S3_*` ไปยัง S3 อื่น

## 2. รัน
```
npm ci
npm run api:hosted
```
ตรวจ: `curl localhost:9465/health` ต้องได้ 200 และ `curl -i localhost:8080/api/me` ต้องได้ 401 (ไม่มี Access token)

## 3. ให้หน้าเว็บบน Cloudflare เรียก API
API ต้องมี URL https ที่ Cloudflare เข้าถึงได้ ทางที่ไม่เสียเงิน: **Cloudflare Tunnel** (`cloudflared tunnel --url http://localhost:8080` ใช้ทดลองได้ทันที หรือสร้าง Named Tunnel ผูกโดเมนของคุณ)
1. สร้าง Access application (Zero Trust, Free ได้ถึง 50 ผู้ใช้) ครอบโดเมนของ Worker `regulatory-workflow` แล้วกำหนดผู้ใช้ที่อนุญาต
2. ตั้ง Variable `API_ORIGIN` = URL https ของ Tunnel ใน Worker → Settings → Variables หน้าเว็บจะส่ง `/api/*` ต่อไปยัง API ที่ origin เดียวกัน จึงไม่ต้องตั้ง CORS
3. API ตรวจ Access JWT เองทุกคำขอ (issuer, audience, RS256) ถ้าไม่มี token หรือไม่ถูกต้อง จะได้ 401 แม้มีคนรู้ URL ของ Tunnel

## ข้อควรระวัง
- การเปิด Tunnel คือการเปิด API สู่อินเทอร์เน็ต ให้ทำเมื่อพร้อม และใช้เฉพาะข้อมูลสังเคราะห์ (Dev/Test)
- เครื่องที่รัน API ต้องเปิดอยู่ตลอดเวลาที่ต้องการใช้งาน
- ยังไม่มีหน้าจอกำหนดบทบาท/ทีมในโหมด Access (ช่องว่างที่ทราบ); `BOOTSTRAP_ADMINS` ให้ admin คนแรก

## หน้าช่วยตั้งค่า .env.api
เปิด `/setup/env.html` บนเว็บที่ deploy (หรือเปิดไฟล์ `web/public/setup/env.html` ในเบราว์เซอร์โดยตรง) กรอกค่าแล้วคัดลอกทั้งก้อนไปวางใน `.env.api` หน้านี้ทำงานในเบราว์เซอร์เท่านั้น ไม่ส่งค่าไปที่ใด
