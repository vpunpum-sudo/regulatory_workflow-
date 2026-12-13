# Phase 4: Integration Gateway

ใช้เฉพาะ Dev/Test เท่านั้น:
- เรียกได้แค่ Mock (Fixture) หรือ Test API ในเครื่อง
- ไม่เชื่อม API ภายนอกจริงและไม่มี Secret จริง
- คีย์เข้ารหัสเป็นคีย์ Dev ที่สุ่มขึ้นใหม่ทุกครั้งที่รัน

## สรุป
- **Connector (FR-INT-01/04):** ตั้งค่าเป็น JSON (`src/integration/config.ts`) มี:
  - `baseUrl`, `mode` (`live` หรือ `mock`), `auth`, `operations`, `fixtures`
  - Operation มี method, path (ช่อง `{site}` เติมจากข้อมูลและ encode ให้), `query`, `body` และ `response`
  - `query`, `body` และ `response` เขียนเป็นกฎ Mapping (JSON Logic) แบบเดียวกับ Phase 4 งานที่ 2
- **Auth (FR-INT-03):**
  - แบบที่รองรับ: API Key (ตั้งชื่อ Header ได้), Basic และ OAuth2 Client Credentials
  - **Webhook ขาออก (FR-INT-02):** `auth.type = hmac` ลงลายเซ็นทุกคำขอด้วย HMAC-SHA256 ของ `<x-timestamp>.<body>` ส่งใน `x-timestamp`, `x-signature: sha256=…` และ `x-delivery-id` (ใช้ idempotency key ของ Step เป็น delivery id เพื่อให้ผู้รับกันซ้ำได้) วิธีเดียวกับ Webhook ขาเข้า ผู้รับตรวจได้ด้วยสูตรเดียวกัน ทดสอบกับผู้รับในเครื่องและ Mock เท่านั้น ยังไม่ส่งไประบบจริง
  - OAuth2 เก็บ Token ไว้ใช้จนใกล้หมดอายุ และล้างทิ้งเมื่อได้ 401
  - Header ที่เป็นข้อมูลลับ (Authorization, Cookie, X-API-Key, X-Signature, X-Timestamp, X-Delivery-Id) เขียนลงใน Config ตรง ๆ ไม่ได้
- **Secret (FR-INT-10):** เก็บแบบ Envelope Encryption (`src/integration/secrets.ts`):
  - แต่ละค่ามีคีย์ข้อมูล (DEK) ของตัวเองแบบ AES-256-GCM
  - DEK ถูกเข้ารหัสอีกชั้นด้วย KEK จาก `INTEGRATION_KEK`
  - ชื่อ Secret ถูกผูกไว้ในการเข้ารหัส ย้ายค่าไปใช้กับ Secret อื่นไม่ได้
  - API และหน้าจอแสดงเพียง `••••` กับวันหมดอายุ ถ้าหมดอายุแล้วจะเรียกไม่ได้
  - Audit บันทึกโดยไม่มีค่า Secret
  - Production ต้องเปลี่ยนไปใช้ KMS หรือ Vault ซึ่งยังไม่ได้ทำ
- **Egress Allow-list (FR-INT-13):**
  - โหมด Live เรียกได้เฉพาะ Host (หรือ host:port) ที่ผู้ดูแลแพลตฟอร์มอนุญาต ใช้กับ token URL ของ OAuth2 ด้วย
  - ไม่ตาม Redirect เพื่อไม่ให้ Host ที่อนุญาตส่งต่อไปที่อื่นได้
  - ไม่รับ URL ที่มี user:pass
- **Retry, Timeout, Rate Limit (FR-INT-07):**
  - Timeout ตั้งได้ทั้งระดับ Connector และระดับ Operation
  - ทุกคำขอส่ง `Idempotency-Key` ไปด้วย
  - กรณีที่ลองใหม่ได้: Timeout, Network error, 429, 5xx
  - กรณีที่ลองใหม่ไม่ได้: 4xx, ไม่มี Secret, ไม่อยู่ใน Allow-list, Fixture ไม่ตรง ระบบสร้าง Incident ทันที
  - Rate limit นับต่อ Connector ต่อนาที ภายใน Process เดียว
- **Call Log (FR-INT-08):**
  - ทุกการเรียกถูกบันทึกลง `integ.call_log` พร้อมงาน ขั้นตอน และครั้งที่ลอง
  - ปกปิดเป็น `••••`:
    - Field ที่ชื่อเหมือนข้อมูลลับ (password, token, secret, api_key ฯลฯ)
    - Field ที่ระบุใน `sensitiveFields`
    - ค่าที่ตรงกับ Secret หรือ Token
  - ตัดเนื้อหาที่ยาวเกิน 8 KB
- **Mock (FR-INT-09):** โหมด `mock` ตอบจาก Fixture ตัวแรกที่ `when` (JSON Logic) ตรง ตั้งได้ทั้ง status, body, delay หรือ error และไม่มีอะไรออกไปที่ Network
- **ใช้ใน Workflow:**
  - งานอัตโนมัติตั้ง `handler: "integration:<connector>.<operation>"` แล้วใช้ `input` และ `mapping` ของงานที่ 2 ส่งข้อมูลเข้าและเก็บผล
  - ตอนตรวจ Workflow ระบบเช็กว่า Operation นั้นมีอยู่จริง
- **สิทธิ์:**

| การกระทำ | ใครทำได้ |
|---|---|
| อ่าน Connector และ Call Log | ผู้ออกแบบ, ผู้อนุมัติ |
| แก้ Connector และ Secret | ผู้ออกแบบในทีมเจ้าของ (Connector ใช้ได้เฉพาะ Secret ของทีมตัวเอง) |
| แก้ Allow-list | ผู้ดูแลแพลตฟอร์มเท่านั้น |

- **หน้า "การเชื่อมต่อ":** มี Connector, ทดสอบเรียก, Secret, Allow-list และ Call Log

![การเชื่อมต่อและ Call Log](img/integration-call-log.png)

## API
| Method | Path | หมายเหตุ |
|---|---|---|
| GET/PUT | `/api/integration/connectors[/:key]` | PUT ส่ง `rowVersion` เมื่อแก้ไข (กันเขียนทับ) |
| POST | `/api/integration/connectors/:key/test` | `{ operation, input }` เรียกจริงตามโหมดและบันทึก Log |
| GET/PUT | `/api/integration/secrets[/:key]` | PUT `{ value, ownerTeam, expiresAt? }` ค่าไม่ถูกส่งกลับ |
| GET/POST/DELETE | `/api/integration/egress[/:host]` | POST/DELETE ทำได้เฉพาะ platform_admin |
| GET | `/api/integration/calls?connector=&instanceId=` | Call Log ที่ปกปิดข้อมูลแล้ว |

## ตั้งค่าในเครื่อง
- ตั้ง `INTEGRATION_KEK` (base64 ขนาด 32 ไบต์) ให้ทั้ง API และ Worker ดูวิธีสร้างได้ใน `.env.example`
- `scripts/e2e.sh` สุ่มคีย์ใหม่ทุกครั้งที่รัน
- ถ้าไม่ได้ตั้งค่านี้ จะตั้ง Secret ไม่ได้ และ Connector ที่ต้องใช้ Secret จะเรียกไม่ได้

## ทดสอบ
- `test/integration/gateway.test.ts` ใช้ Test API ในเครื่องที่รันใน Process ของ Test และคีย์สุ่มต่อรอบ ครอบคลุม:
  - การเข้ารหัส Secret
  - การตรวจ Config
  - Allow-list
  - API Key, Basic และ OAuth2 (เก็บ Token ไว้ใช้ซ้ำ)
  - การปกปิดข้อมูลใน Log
  - Redirect, Timeout, 400/503 และ Mock
  - Rate limit
  - งานอัตโนมัติใน Workflow (ลองใหม่เมื่อได้ 503, เกิด Incident ทันทีเมื่อได้ 400)
  - การตรวจ Operation ตอนออกแบบ
- `scripts/integration-e2e.ts` (อยู่ใน `scripts/e2e.sh`): ใช้ Browser จริงตั้งแต่ตั้ง Secret, ถูกปฏิเสธเพราะไม่อยู่ใน Allow-list, ผู้ดูแลเพิ่ม Host, เรียกสำเร็จ, Log ปกปิดข้อมูล จนถึงโหมด Mock

## ข้อจำกัดที่รู้อยู่
- Allow-list ตรวจจากชื่อ Host ยังไม่ป้องกัน DNS rebinding ต้องเพิ่มก่อนใช้ Production
- Rate limit นับแยกในแต่ละ Process ยังไม่รวมกันทั้งระบบ
- ยังไม่มี Circuit Breaker และ mTLS (อยู่ในระดับ FULL)
