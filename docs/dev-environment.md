# Environment Dev/Test (Docker Compose)

สถานะ: **[อนุมัติ]** ใช้สำหรับ Dev/Test เท่านั้น (ADR-003) · ข้อมูลสังเคราะห์ · ห้ามชี้ไป Production · ห้ามใส่ Secret จริง
ทดสอบแล้ว 9 ธ.ค. 2569 (Docker 29.9): ทุก Service ขึ้น Healthy, `npm test` ผ่าน 69/69 บน PostgreSQL ของ Compose, ขอ Token จาก Keycloak ได้, อ่าน/เขียน Object Storage ได้

## เริ่มใช้งาน
```sh
cp .env.example .env          # ถ้าต้องการเปลี่ยน Port (เช่นมี PostgreSQL ในเครื่องอยู่แล้ว)
docker compose up -d --wait
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/workflow_test
npm run migrate && npm test
docker compose down           # เพิ่ม -v เพื่อลบข้อมูลทั้งหมด
```

## Services
| Service | Image (License) | Port | หน้าที่ |
|---|---|---|---|
| postgres | `postgres:16.16` (PostgreSQL) | 5432 | ฐานข้อมูลแอป `workflow_test` และฐาน `keycloak` |
| keycloak | `keycloak/keycloak:26.7.1` (Apache-2.0) | 8080 | OIDC Provider (ADR-005); Admin Console: `admin` / `admin` |
| objects | `chrislusf/seaweedfs:4.57` (Apache-2.0) | 8333 | S3-compatible สำหรับไฟล์แนบ; Key: `dev-access-key` / `dev-secret-key-not-for-production` |
| mail | `axllent/mailpit:v1.34.1` (MIT) | 1025 (SMTP), 8025 (UI) | รับอีเมลแจ้งเตือนไว้ดูในเครื่อง ไม่ส่งออกจริง |

เลือก SeaweedFS แทน MinIO เพราะ MinIO เลิกดูแลรุ่น Community และเป็น AGPL; SeaweedFS เป็น Apache-2.0 ([ที่มา](https://rmoff.net/2026/01/14/alternatives-to-minio-for-single-node-local-s3/), ตรวจ 9 ธ.ค. 2569)

## Realm `workflow-dev` (ไฟล์ `dev/keycloak/workflow-dev-realm.json`)
- Client `workflow-web`: Public + PKCE (S256), Redirect `http://localhost:5173/*`, `http://localhost:3000/*`; เปิด Direct Grant ไว้สำหรับ Test อัตโนมัติเท่านั้น
- Client `workflow-api`: Resource Server (Bearer-only); Access Token มี `aud: workflow-api`
- Claims ที่แอปใช้: `sub`, `preferred_username`, `email`, `groups` (เช่น `/org/team_b`), `roles` (Realm Role)
- Realm Roles: `platform_admin`, `workflow_designer`, `change_approver`, `task_worker`
- ผู้ใช้สังเคราะห์ (รหัสผ่าน `dev-only-password`):

| ผู้ใช้ | กลุ่ม | Role |
|---|---|---|
| alice | team_a | task_worker |
| bob | team_b | task_worker |
| dave | team_d | task_worker |
| carol | team_c | task_worker |
| dana | platform | workflow_designer |
| erin | platform | change_approver |
| admin.dev | platform | platform_admin |

ทดลองขอ Token:
```sh
curl -s -d grant_type=password -d client_id=workflow-web -d username=bob \
  -d password=dev-only-password -d scope=openid \
  http://localhost:8080/realms/workflow-dev/protocol/openid-connect/token
```

## รันระบบเต็มในเครื่องและลองใช้งาน
ต้องมี Docker และ Node 22 ขึ้นไป · ข้อมูลสังเคราะห์เท่านั้น
```sh
git clone https://github.com/vpunpum-sudo/regulatory_workflow-.git && cd regulatory_workflow-
npm install
docker compose up -d --wait
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/workflow_test
npm run migrate && npm run seed      # ทีม, วันหยุดตัวอย่าง, Workflow Scenario C (engineering)
```
เปิด 3 Terminal (ทุกอันต้อง `export DATABASE_URL=...` แบบเดียวกัน):
```sh
npm run api       # API ที่ 127.0.0.1:3001
npm run worker    # Engine worker, SLA, อีเมลแจ้งเตือน
npm run web       # หน้าเว็บที่ http://localhost:5173
```
เปิด http://localhost:5173 → "เข้าสู่ระบบ" → ผู้ใช้จากตารางด้านบน รหัสผ่าน `dev-only-password`
(ใช้หน้าต่าง Private/Incognito แยกกันถ้าต้องการเข้าหลายคนพร้อมกัน)

| ลองอะไร | เข้าเป็น | ที่ไหน |
|---|---|---|
| Inbox: เริ่มงาน, รับงาน, ส่งงาน, ความเห็น | alice / bob / carol / dave | "งานของฉัน" |
| Workflow Builder (Canvas) | dana | "ออกแบบ Workflow" → กดชื่อ Workflow หรือ "สร้างฉบับร่างใหม่" |
| Screen Designer | dana | "ออกแบบ Workflow" → "สร้างหน้าจอใหม่" หรือกดหน้าจอในรายการ |
| อนุมัติการเปลี่ยนแปลง + ดูส่วนต่าง | erin | "รออนุมัติ" |
| อีเมลแจ้งเตือน | — | http://localhost:8025 (Mailpit) |

**Scenario A และ B:** โหลดให้อัตโนมัติครั้งเดียวด้วย (ระหว่างที่ api/worker/web รันอยู่)
```sh
npx tsx scripts/scenarios-e2e.ts /tmp/shots   # dana วาด A, นำเข้า B, erin อนุมัติ, ทีมรันจนจบ (เบราว์เซอร์แบบ Headless)
```
จากนั้นเริ่มรอบใหม่เองได้: เข้าเป็น alice → "เริ่มงานใหม่" Scenario A → bob ตรวจ → carol อนุมัติ
· Scenario B: alice หรือ dave เริ่ม → ทีม A และทีม D ทำคู่ขนาน → carol ตัดสินใจ
หรือนำเข้าเองที่ Builder → "นำเข้าไฟล์" ด้วยไฟล์ใน `scenarios/files/` (หน้าจอก่อน แล้วจึง `scenario_b.json`) แล้วให้ erin อนุมัติ

หยุด: Ctrl+C ทั้ง 3 Terminal แล้ว `docker compose down` (เพิ่ม `-v` เพื่อล้างข้อมูลทั้งหมด)

## ข้อจำกัด
- Keycloak รันแบบ `start-dev` (HTTP, ไม่มี Cache Cluster) — ไม่ใช่รูปแบบ Production
- Realm ถูก Import เฉพาะครั้งแรก; ถ้าแก้ไฟล์ Realm ให้ `docker compose down -v` แล้วขึ้นใหม่
