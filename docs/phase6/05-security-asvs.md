# Phase 6 งาน 2: Security ตาม OWASP ASVS L2 (ส่วนที่ตรวจอัตโนมัติ)

ที่มา: REQUIREMENTS NFR-SEC, TEST_PLAN §5 (Security), ADR-005 (OIDC), ADR-008 (Data Scope)

ขอบเขต: Dev/Test เท่านั้น ใช้ข้อมูลสังเคราะห์ ไม่มี Production และไม่มี Secret จริง
รายงานนี้ตรวจจาก Code และ Test ใน Repo เอง ยังไม่ใช่ Pen-test โดยผู้ตรวจภายนอก (ดู "ช่องว่าง")

## สิ่งที่เพิ่มในงานนี้
- **Deny-by-default ทุก Route** (`test/api/security.test.ts`)
  - เดินทุก Route ในตาราง Route ของ Server (มากกว่า 80 Route) โดยไม่มี Token และด้วย Token ปลอม
  - ทุก Route ที่ไม่ได้ประกาศว่าเปิด ต้องตอบ 401
  - Route ใหม่ที่ลืมใส่การตรวจสิทธิ์จะทำให้ Test ล้มทันที
- **Security Headers** บนทุก Response ของ API (JSON และไฟล์)
  - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`
  - `Cross-Origin-Resource-Policy: same-origin`, `Strict-Transport-Security`, `Permissions-Policy`
  - JSON: `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`
  - ไม่ส่ง CORS Header ให้ Origin อื่น
- **Rate limit** ในตัว API (หน้าต่าง 1 นาที)
  - ต่อผู้ใช้ 600 ครั้ง (`RATE_LIMIT_PER_MINUTE`)
  - Token ผิดต่อ IP 30 ครั้ง (นับเฉพาะคำขอที่แนบ Token มาแล้วไม่ผ่าน)
  - Route เปิดต่อ IP 300 ครั้ง
  - เกินแล้วตอบ 429 พร้อม `Retry-After: 60`
- **SQL ใช้ Parameter เสมอ** (`test/security/sql-static.test.ts`)
  - อ่าน Template ทุกตัวใน `src/` ที่เป็น SQL แล้วยอมให้แทรกได้เฉพาะชิ้นคงที่ที่ตรวจแล้ว (เช่น `lock ? 'FOR UPDATE OF d' : ''`)
  - การแทรกค่าใหม่ที่ยังไม่ผ่านการตรวจจะทำให้ Test ล้ม
- **ตรวจ Dependency และ Secret ใน CI** (`scripts/security-check.ts`, ขั้น "Security check" ใน job `test`)
  - `npm audit` ของ Dependency ที่ใช้จริง: High หรือ Critical ทำให้ CI ล้ม
  - License ของ Package ที่ใช้จริงต้องอยู่ใน Allow-list
  - สแกน Secret ด้วย Regex ทุกไฟล์ที่อยู่ใน Git
  - ผลล่าสุด: 0 ช่องโหว่, 89 Package ผ่าน License, สแกน 258 ไฟล์ไม่พบ Secret
- ระหว่างงาน 1e พบ GHSA-hq66-cqwq-w95j (High) ใน pdfjs-dist จึงอัปเกรดเป็น 6.5 และปิด XFA

## ตาราง ASVS 5.0 ระดับ L2 กับหลักฐาน

| หมวด | สถานะ | หลักฐาน | หมายเหตุ |
|---|---|---|---|
| V1 Encoding และ Injection | ผ่าน | SQL ใช้ Parameter (`test/security/sql-static.test.ts`); React Escape ข้อความเอง ไม่มี `dangerouslySetInnerHTML`; Expression ของ Workflow ใช้ Evaluator ของเราเอง ไม่ใช้ `eval` | |
| V2 Validation และ Business Logic | ผ่าน | Server ตรวจ Field ตาม Screen Definition (`test/runtime/*`, AT-04); Optimistic Lock ด้วย `rowVersion`; ห้ามข้ามขั้นตอนของ Workflow (`test/runtime/conformance.ts`) | |
| V3 Web Frontend | ผ่าน | Security Headers และ CSP บน API; Token เก็บใน `sessionStorage` ไม่ใช่ Cookie จึงไม่มี CSRF | CSP ของหน้าเว็บ (Static) ต้องตั้งที่ Reverse Proxy ตอน Deploy |
| V4 API และ Web Service | ผ่าน | Deny-by-default ทุก Route; Rate limit; ไม่มี CORS ข้าม Origin; Webhook มี HMAC และกัน Replay (AT-33) | |
| V5 File Handling | ผ่าน | ตรวจชนิดไฟล์จากเนื้อไฟล์ (`sniff`) ไม่เชื่อชื่อหรือ Content-Type; จำกัดขนาด; ไฟล์ออกผ่าน API ที่ตรวจสิทธิ์เท่านั้น (AT-29); Annotation ไม่แตะต้นฉบับ (AT-35) | ยังไม่สแกน Virus (ดูช่องว่าง) |
| V6 Authentication | ผ่านบางส่วน | OIDC กับ Keycloak, ตรวจ Issuer, Audience, ลายเซ็นจาก JWKS (`src/iam/oidc.ts`); Rate limit Token ผิด | MFA และนโยบายรหัสผ่านอยู่ที่ IdP ขององค์กร (D05) |
| V7 Session Management | ผ่านบางส่วน | Access Token อายุสั้น, Refresh ผ่าน Keycloak, ออกจากระบบแล้วลบ Token | อายุ Session และ Idle Timeout ต้องตั้งที่ IdP จริง |
| V8 Authorization | ผ่าน | Policy Engine กลาง (`src/iam/policy.ts`), Matrix Test ทุก Role (`test/iam/iam.test.ts`); Field-level Permission (AT-04); Separation of Duties (AT-28); AI ห้าม Publish (AT-26); ทุกการปฏิเสธลง Audit | Data Scope ตาม Org Unit ทำใน AT-31 |
| V9 Self-contained Tokens | ผ่าน | ใช้ `jose` ตรวจลายเซ็น, ไม่ยอมรับ `alg: none`, ตรวจ `exp` และ `nbf` | |
| V10 OAuth และ OIDC | ผ่าน | Web ใช้ Authorization Code + PKCE (`oidc-client-ts`); API เป็น Resource Server ตรวจ Audience | |
| V11 Cryptography | ผ่าน (Dev) | Secret ของ Integration ใช้ Envelope Encryption AES-256-GCM (DEK ห่อด้วย KEK); Hash Chain ของ Audit ใช้ SHA-256 | KEK มาจาก Env ใน Dev ต้องย้ายไป KMS หรือ Vault ตอน Deploy |
| V12 Secure Communication | ยังไม่ตรวจ | ส่ง HSTS แล้ว | TLS ทำที่ Reverse Proxy ตอน Deploy |
| V13 Configuration | ผ่าน | ไม่มี Secret ใน Repo (สแกนใน CI); Dependency ไม่มีช่องโหว่ High; ค่าเริ่มต้นปลอดภัย (Mock Provider ปิดการเรียกภายนอก) | |
| V14 Data Protection | ผ่าน | AT-32 กวาดทุกตารางและทุก Response ว่าไม่มีค่า Secret; AI Redaction ก่อนส่ง Prompt; ผู้ใช้เห็นเฉพาะ Field ที่ Screen อนุญาต | |
| V15 Secure Coding และ Architecture | ผ่าน | Dependency ผ่าน License และ Audit ใน CI; Lockfile ถูก Commit | |
| V16 Logging และ Error Handling | ผ่าน | Audit Log ตรวจการแก้ไขได้ (AT-30); Error ไม่ส่ง Stack Trace ออกไป; การปฏิเสธสิทธิ์ทุกครั้งถูกบันทึก | Log กลางและการแจ้งเตือนอยู่ในงาน 5 |
| V17 WebRTC | ไม่เกี่ยวข้อง | | |

## ช่องว่างที่ต้องปิดก่อน Production
1. Pen-test โดยผู้ตรวจภายนอก บนระบบที่ Deploy แล้ว
2. MFA และนโยบายรหัสผ่านที่ IdP ขององค์กร (D05)
3. TLS, CSP ของหน้าเว็บ และ Header อื่นที่ Reverse Proxy
4. ย้าย KEK ไป KMS หรือ Vault (รอการตัดสินใจ)
5. สแกน Virus ไฟล์ที่อัปโหลด (รอการตัดสินใจ)
6. อายุ Session และ Idle Timeout ที่ IdP จริง
7. ถ้ามี Reverse Proxy ต้องตั้งให้ API เชื่อ `X-Forwarded-For` เฉพาะจาก Proxy นั้น ไม่เช่นนั้น Rate limit ต่อ IP จะถูกหลบได้
8. เก็บ Head Hash ของ Audit ไว้นอกฐานข้อมูล (WORM Storage) ตามงาน 1c
9. Rate limit อยู่ในหน่วยความจำของ API แต่ละตัว: ถ้ารันหลาย Instance ให้ตั้ง `RATE_LIMIT_INSTANCES=N` เพื่อให้แต่ละตัวได้ 1/N ของโควตา (ประมาณการ ไม่ใช่ตัวนับกลาง) ตัวนับกลางจริงควรเป็น Rate Limiting Rule ที่ Cloudflare ซึ่งอยู่หน้า Worker (ต้องตั้งในบัญชี Cloudflare ดู runbook) ไม่ใช้ฐานข้อมูลเป็นตัวนับ เพราะ Supabase pooler มีที่ให้แค่ 15 การเชื่อมต่อ

## วิธีรัน
```
npm test                                  # รวม test/api/security.test.ts และ test/security/sql-static.test.ts
npx tsx scripts/security-check.ts         # npm audit, License, Secret scan
```
