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

## ข้อจำกัด
- Keycloak รันแบบ `start-dev` (HTTP, ไม่มี Cache Cluster) — ไม่ใช่รูปแบบ Production
- Realm ถูก Import เฉพาะครั้งแรก; ถ้าแก้ไฟล์ Realm ให้ `docker compose down -v` แล้วขึ้นใหม่
