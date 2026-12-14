# Runbook ผู้ดูแลระบบ (Dev/Test → ใช้ต่อบนระบบจริง)

ผู้อ่าน: ผู้ดูแลแพลตฟอร์ม (platform_admin) และเวรดูแลระบบ
เอกสารนี้เขียนจากสิ่งที่ระบบทำได้จริงตอนนี้ ค่าที่เป็นของระบบจริง (Host, ผู้รับเวร, KMS) ต้องเติมตอน Deploy
ขั้นตอนที่เปลี่ยนข้อมูลใน Production ต้องทำโดยผู้มีสิทธิ์และมีบันทึกเหตุผล ระบบบันทึก Audit ให้ทุกการกระทำที่เป็นสิทธิ์พิเศษ

## ภาพรวมระบบและการตั้งค่า
| ส่วน | หน้าที่ | คำสั่ง | พอร์ตภายใน |
|---|---|---|---|
| API | รับคำขอของผู้ใช้ ตรวจ Token ตรวจสิทธิ์ | `npm run api` | 3001 (ผู้ใช้), 9465 (Metrics) |
| Worker | Job ตั้งเวลา, เรียกระบบภายนอก, SLA, อีเมล, ผนึก Audit | `npm run worker` | 9464 (Metrics) |
| Web | หน้าจอผู้ใช้ (Build เป็นไฟล์ Static) | `npm run build:web` | ให้บริการผ่าน Web Server |
| PostgreSQL | ข้อมูลทั้งหมดของระบบ | `npm run migrate` ก่อนเริ่ม API ทุกครั้งที่อัปเกรด | 5432 |
| Object Storage (S3) | ไฟล์แนบ | | |
| IdP (OIDC) | ยืนยันตัวตน กลุ่ม `/org/<ทีม>` กำหนดทีม | | |

ตัวแปรสำคัญ (ห้ามใส่ค่า Secret ลง Repository):
`DATABASE_URL`, `OIDC_ISSUER`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `INTEGRATION_KEK` (API และ Worker ต้องใช้ค่าเดียวกัน), `SMTP_HOST`, `MAIL_FROM`, `APP_URL`, `RATE_LIMIT_PER_MINUTE`, `AI_PROVIDER` (`off` เป็นค่าเริ่มต้น), `LOG_REQUESTS`

## งานประจำ
### เพิ่มผู้ใช้เข้าทีม
ทำที่ IdP: ใส่ผู้ใช้ในกลุ่ม `/org/<ทีม>` และ Role ที่ต้องการ (`task_worker`, `workflow_designer`, `change_approver`, `process_owner`, `auditor`, `platform_admin`) ระบบสร้างผู้ใช้และซิงก์ทีมให้เมื่อเข้าสู่ระบบครั้งแรก ทีมที่ยังไม่มีในระบบจะถูกรายงาน ไม่ถูกสร้างเอง
### เพิ่มหน่วยงานหรือทีมใหม่
Platform Admin เรียก `POST /api/admin/org-units` และ `POST /api/admin/teams` (ทีมย้ายข้ามหน่วยงานไม่ได้) จากนั้นเพิ่มกลุ่มใน IdP Designer ของหน่วยงานใหม่ใช้ปุ่ม "ใช้เป็นต้นแบบ" ในหน้า "ออกแบบ Workflow" เพื่อคัดลอก Workflow พร้อมจับคู่ทีม รายละเอียด: `docs/phase6/06-org-unit-template.md`
### ปล่อยเวอร์ชันใหม่ของ Workflow และย้อนกลับ
Designer ส่งคำขอเปลี่ยนแปลง ผู้อนุมัติ (คนละคนกับผู้ส่ง) อนุมัติที่หน้า "รออนุมัติ" ระบบจำลองผลและแสดงผลกระทบก่อน งานที่กำลังทำอยู่ยังเดินตามฉบับเดิม ใช้หน้า "ย้ายงาน" เมื่อต้องย้ายทีละรายการ ย้อนกลับ: ปุ่ม "ย้อนกลับเป็นฉบับนี้" ในประวัติ (ได้ฉบับร่างใหม่ที่ต้องผ่านการอนุมัติ)
### ตรวจความถูกต้องของ Audit Log
ผู้ใช้ auditor เปิดหน้า "Audit Log" แล้วกด "ตรวจห่วงโซ่ Hash" ผลต้องเป็นปกติ และ Head Hash ควรตรงกับค่าที่เก็บไว้นอกฐานข้อมูล (ตั้งตารางเก็บตอน Deploy)
### อัปเกรด
1. สำรองข้อมูล (ดู `docs/phase6/08-backup-dr.md`)
2. `npm run migrate -- --list` ดูว่ามี Migration ไหนจะรัน (ไม่เปลี่ยนอะไร) ถ้ามี Migration ที่ลบหรือแปลงข้อมูล (ไฟล์ต้องมีบรรทัด `-- destructive: reviewed`) ให้ตรวจก่อนว่าสำรองล่าสุดกู้ได้จริง
3. `npm run migrate` (Migration เดินหน้าอย่างเดียว ไม่มีการย้อนกลับอัตโนมัติ) บน Render ตั้ง `MIGRATE_ON_START` เป็นค่าเริ่มต้น จึงรันเองตอนเริ่มระบบ ให้สำรองก่อน merge เข้า main เมื่อ PR มี Migration
4. เริ่ม API และ Worker ใหม่ ตรวจ `/ready` และ `/metrics`
### ตั้ง PROXY_SECRET (Rate limit ต่อ IP หลัง Cloudflare Worker)
ตั้งค่าเดียวกันสองที่: Cloudflare Worker → Settings → Variables and Secrets → Secret `PROXY_SECRET` และ Render → Environment → `PROXY_SECRET` (สร้างด้วย `openssl rand -base64 32`) Worker จะส่ง IP ผู้เข้าชมให้ API พร้อม Secret นี้ ถ้าไม่ตั้ง ระบบใช้ IP ของ Worker ทำให้ทุกคนใช้โควตา "Token ผิด 30 ครั้ง/นาที" ร่วมกัน

### ตรวจสุขภาพระบบและแจ้งเตือน (Uptime check)
Cron ของ Cloudflare Worker (ทุก 10 นาที) เรียก `/api/health?db=1` (ถามฐานข้อมูลด้วย) ถ้าล้มจะลองซ้ำหลังรอ 20 วินาที ถ้ายังล้ม จะบันทึก error ใน Logs ของ Worker และถ้าตั้ง `ALERT_WEBHOOK_URL` จะส่งข้อความไปที่ Webhook นั้น (รูปแบบ Slack/Discord/Teams ที่รับ JSON `text` หรือ `content`) ตลอดที่ระบบล่ม จะส่งทุกรอบ 10 นาที
ที่คุณต้องทำ: สร้าง Incoming Webhook ในช่องแชตที่ทีมดู แล้วใส่ URL เป็น Secret `ALERT_WEBHOOK_URL` ที่ Cloudflare → Workers → regulatory-workflow → Settings → Variables and Secrets (อย่าส่ง URL ในแชต) ถ้าอยากได้แจ้งเตือนทางอีเมล/LINE ให้ใช้ตัวแปลง Webhook ที่องค์กรอนุญาต

### Rate limit เมื่อมีหลาย Instance
ตัวนับอยู่ในหน่วยความจำของแต่ละ API ตั้ง `RATE_LIMIT_INSTANCES` เป็นจำนวน Instance (Render: ตัวแปร Environment) แล้วแต่ละตัวจะใช้ 1/N ของโควตา (ค่าเริ่มต้น 1) เป็นค่าประมาณ ถ้าต้องการเพดานรวมจริง ให้เพิ่ม Rate Limiting Rule สำหรับ `/api/*` ที่ Cloudflare Dashboard → Security → WAF → Rate limiting rules (ต้องใช้บัญชี Cloudflare ของคุณ)

### หมุน Secret
เปลี่ยน Secret ของ Connector ที่หน้า "การเชื่อมต่อ" (ค่าเดิมไม่แสดงกลับ) การเปลี่ยน KEK ต้องวางแผนกับ KMS ที่เลือก (ยังไม่ได้ตัดสินใจ) ไม่ทำใน Dev

## ตอบสนองเหตุผิดปกติ
ทุกหัวข้อด้านล่างตรงกับ Alert ใน `ops/observability/alerts.yml`

### API ไม่ตอบ
1. ตรวจ `/health` และ `/ready` ของ API (พอร์ต Metrics) ถ้า `/ready` ล้มแสดงว่าติดต่อฐานข้อมูลไม่ได้ ไปหัวข้อ "ฐานข้อมูลช้าหรือเต็ม"
2. ดู Log ของ Process (`level: error`) ถ้า Process ตาย ให้เริ่มใหม่ ข้อมูลไม่หาย เพราะสถานะทั้งหมดอยู่ในฐานข้อมูล
3. ถ้ามีหลาย Instance ให้ถอดตัวที่เสียออกจาก Load Balancer

### Worker หยุดหรือคิวงานค้าง
อาการ: `workflow_jobs_overdue_seconds` สูง, อีเมลไม่ส่ง, SLA ไม่เปลี่ยนสถานะ, Audit ไม่ถูกผนึก
1. ตรวจ `workflow_worker_up` และ Log ของ Worker เริ่ม Worker ใหม่ได้ทุกเมื่อ งานที่ล็อกไว้จะหมดอายุและถูกหยิบทำต่อ (Job ทำซ้ำได้อย่างปลอดภัย Engine ใช้ Idempotency)
2. ถ้า Worker ทำงานแต่ตามไม่ทัน ให้เพิ่มจำนวน Worker (หลายตัวทำงานคู่กันได้)
3. หลังกลับมา ระบบจะประมวลผล Job และ SLA ที่ค้างทันที ผู้ใช้อาจได้อีเมลแจ้งงานย้อนหลังพร้อมกัน

### ฐานข้อมูลช้าหรือเต็ม
1. ดู `workflow_db_pool_connections{state="waiting"}` ถ้ามีคำขอรอ แปลว่า Connection ไม่พอหรือฐานข้อมูลช้า
2. ตรวจ Query ที่รันนาน, Lock ค้าง, พื้นที่ดิสก์ แล้วขยายทรัพยากรก่อนเพิ่มจำนวน Connection
3. ถ้าข้อมูลเสียหาย ให้กู้คืนตาม `docs/phase6/08-backup-dr.md`

### API ผิดพลาดหรือช้า
1. ดูที่ Dashboard ว่า Route ใดผิดพลาด (`workflow_api_requests_total{status=~"5.."}` แยกตาม Route) และ Request ID จาก Log
2. ผิดพลาดหลัง Deploy ล่าสุด: Rollback โปรแกรม (Migration ไม่ย้อนกลับ จึงต้องออกแบบ Migration ให้เข้ากับโปรแกรมเวอร์ชันก่อนหน้า)
3. ช้าอย่างเดียว: ตรวจฐานข้อมูล, ขนาดคิวงานของทีม, และโหลดจากผู้ใช้ที่ถูกจำกัดอัตรา

### คำขอถูกปฏิเสธมากผิดปกติ
- `workflow_api_unauthenticated_total` สูง: อาจมี Token หมดอายุพร้อมกัน (IdP ล่ม/นาฬิกาเพี้ยน) หรือมีการเดา Token จาก IP เดียว ระบบบล็อก IP ที่ส่ง Token ผิดเกิน 30 ครั้งต่อนาทีอัตโนมัติ
- `workflow_api_rate_limited_total` สูง: ดูว่าผู้ใช้จริงหรือสคริปต์ ปรับ `RATE_LIMIT_PER_MINUTE` เฉพาะเมื่อเป็นโหลดที่ชอบธรรม
- ถ้า API อยู่หลัง Reverse Proxy ต้องตั้งให้ API เห็น IP จริงของผู้ใช้ (ดู `docs/phase6/05-security-asvs.md` ช่องว่างข้อ 7)

### Audit ไม่ถูกผนึก
อาการ: `workflow_audit_unsealed_oldest_seconds` สูง ตัวผนึกอยู่ใน Worker ให้เริ่ม Worker ใหม่ การผนึกทำย้อนหลังได้ครบ ข้อมูลไม่หาย ถ้าหน้า "Audit Log" แสดงแถวที่ changed, missing หรือ broken หลังตรวจห่วงโซ่ ให้ถือเป็นเหตุด้านความปลอดภัย: เก็บฐานข้อมูลไว้ตามสภาพ แจ้งผู้รับผิดชอบความปลอดภัย และกู้คืนจาก Backup เพื่อเทียบ

### ข้อขัดข้องค้างนาน
Process Owner จัดการที่หน้า "ติดตามงาน": ตัวเลือก "ลองใหม่", "ข้ามพร้อมค่าที่กรอก" (กรอกค่าเอง), "ยกเลิก" ทุกการกระทำต้องมีเหตุผลและถูกบันทึก ถ้าไม่มี Process Owner ของ Workflow นั้น Platform Admin ทำแทนได้ ตรวจที่ Connector ว่าระบบภายนอกกลับมาใช้ได้หรือยัง (ดู Call Log ในหน้า "การเชื่อมต่อ")

### งานเกิน SLA มาก
1. ดูที่หน้า "ติดตามงาน" ว่าค้างที่ทีมใด
2. ทีมไม่มีคนทำ: Platform Admin ย้ายงานไปทีมอื่นพร้อมเหตุผล หรือ Process Owner ใช้ "ระงับ" เพื่อหยุดการเดินต่อของ Instance ชั่วคราว (Job ของ Instance ที่ระงับจะรอไว้ ไม่ถูกประมวลผล) แล้ว "ทำต่อ" เมื่อพร้อม
3. ระบบส่งอีเมลเตือนก่อนถึงกำหนดและส่งต่อไปยังทีม Escalate เมื่อเกิน ตามที่ตั้งใน Workflow

### อีเมลแจ้งงานไม่ถูกส่ง
1. ตรวจว่า Worker ทำงาน (`NOTIFY` ต้องไม่เป็น `off`) และตั้งค่า `SMTP_HOST` ถูก
2. ดู `workflow_outbox{status="failed"}` อีเมลที่ล้มเหลวจะถูกลองใหม่ตามรอบ ถ้าล้มต่อเนื่องให้ตรวจ SMTP ของหน่วยงาน
3. ผู้ใช้ยังเห็นงานในหน้า "งานของฉัน" เสมอ อีเมลเป็นแค่การแจ้งเตือน

## ภัยพิบัติและการกู้คืน
ดู `docs/phase6/08-backup-dr.md` (ลำดับการกู้คืน, สิ่งที่ต้องสำรอง, ผลซ้อม) KEK ต้องมีในสภาพแวดล้อมใหม่ มิฉะนั้น Secret ของ Connector ถอดไม่ได้ ต้องกรอกใหม่

## สิ่งที่ยังไม่มี (ต้องเติมตอน Deploy)
- รายชื่อผู้รับเวรและช่องทางแจ้งเตือน
- ตารางสำรองข้อมูลจริงและการเก็บ Head Hash ของ Audit นอกฐานข้อมูล
- ขั้นตอน Deploy บน Cloudflare (ผู้ใช้ยืนยันให้ทำทีเดียวหลังทดสอบในเครื่อง)
