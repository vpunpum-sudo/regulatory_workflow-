# รัน API เองโดยไม่เสียค่าใช้จ่าย (หน้าเว็บบน Cloudflare Free + API บนเครื่อง/เซิร์ฟเวอร์ของคุณ + Supabase)

> ไม่อยากเปิด Mac ไว้ตลอด: ใช้ [15-free-hosting.md](15-free-hosting.md) (API บน Render Free, ฟรีเหมือนกัน)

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

## ล็อกอินกลาง (Supabase Auth, อีเมล+รหัสผ่าน) และหน้า "สิทธิ์ผู้ใช้"
ใช้แทน Cloudflare Access ได้: ตั้ง `AUTH_MODE=oidc` ที่ API และ `VITE_AUTH_MODE=supabase` ที่หน้าเว็บ ไม่มีโหมดที่ปิดการยืนยันตัวตน

**ฝั่ง API (`.env.api`):** `AUTH_MODE=oidc`, `OIDC_ISSUER=https://<ref>.supabase.co/auth/v1`, `OIDC_AUDIENCE=authenticated`, `BOOTSTRAP_ADMINS=<อีเมลผู้ดูแลคนแรก>` (จำเป็น ไม่งั้นไม่มีใครเข้าได้) API ตรวจลายเซ็น token กับ JWKS ของโปรเจกต์กลาง, ตรวจอีเมลที่ยืนยันแล้ว และให้เข้าได้เฉพาะอีเมลที่อยู่ในรายชื่ออนุญาตหรือ `BOOTSTRAP_ADMINS`
**ฝั่งหน้าเว็บ (Cloudflare → Worker → Settings → Build → Variables):** `VITE_AUTH_MODE=supabase`, `VITE_SUPABASE_URL=https://<ref>.supabase.co`, `VITE_SUPABASE_ANON_KEY=<publishable key>` แล้ว build ใหม่ (publishable key เปิดเผยได้ ห้ามใส่ service_role หรือ secret key)
**ฐานข้อมูล:** มี migration 021 (ตาราง `iam.allowed_users`) ต้องมีในฐานข้อมูลก่อนรัน API

**สิ่งที่ต้องตรวจในโปรเจกต์กลาง (Central-auth-portal) ด้วยตัวเอง ผมไม่ได้แก้อะไรในนั้น:**
1. Project settings → JWT Keys: ต้องเป็นกุญแจแบบ asymmetric (ECC P-256 หรือ RSA) ถ้ายังเป็น legacy HS256 shared secret ต้องย้ายก่อน ระบบนี้ไม่รับ HS256
2. Authentication → Providers → Email: เปิด "Confirm email" เพื่อให้อีเมลในบัญชีผ่านการยืนยันแล้ว (ระบบเราปฏิเสธ token ที่อีเมลยังไม่ยืนยัน) ถ้าไม่ต้องการให้คนทั่วไปสมัครเอง ปิด sign-ups
3. คัดลอก Publishable key (API Keys) มาใส่ `VITE_SUPABASE_ANON_KEY` ล็อกอินด้วยอีเมล+รหัสผ่านไม่ต้องเพิ่ม Redirect URL
4. ผู้ใช้ต้องมีบัญชีในโปรเจกต์กลางอยู่แล้ว ระบบเราไม่สร้างหรือเปลี่ยนรหัสผ่านให้

**ขั้นตอนใช้งาน:** ผู้ดูแลคนแรกล็อกอิน (ตาม `BOOTSTRAP_ADMINS`) → เมนู "สิทธิ์ผู้ใช้" → เพิ่มอีเมลคนที่อนุญาต → เมื่อคนนั้นเข้าระบบครั้งแรกแล้ว จึงกำหนดบทบาทและทีมได้ ทุกการเปลี่ยนแปลงมีผลทันทีและบันทึกใน Audit Log ผู้ดูแลเพิกถอนตัวเองหรือผู้ดูแลเริ่มต้นไม่ได้

**ทีม (หน้า "สิทธิ์ผู้ใช้" ส่วน "ทีม"):** ฐานข้อมูลใหม่ยังไม่มีทีม (สร้าง Workflow จะขึ้น `unknown team`) ผู้ดูแลระบบสร้างเองได้จากหน้าเว็บ: เพิ่มหน่วยงาน (org unit) ก่อน แล้วสร้างทีมด้วยรหัส (a-z, 0-9, _ เปลี่ยนไม่ได้ภายหลัง) และชื่อที่อ่านได้ (ไม่ซ้ำในหน่วยงานเดียวกัน) เปลี่ยนชื่อได้ตลอด ทีมที่มีสมาชิกหรือ Workflow ใช้อยู่ลบไม่ได้ ให้ "ปิดใช้งาน" แทน: สมาชิกเดิมและงานที่ค้างยังทำต่อได้ แต่เลือกทีมนั้นให้ Workflow ใหม่ การส่งต่องาน หรือสมาชิกใหม่ไม่ได้ เปิดใช้งานอีกครั้งได้ ทุกการเปลี่ยนแปลงบันทึกใน Audit Log (`iam.team.create`, `rename`, `deactivate`, `reactivate`, `delete`) API: `GET/POST /api/admin/teams`, `PATCH /api/admin/teams/<key>` (`name`, `active`), `DELETE /api/admin/teams/<key>`
