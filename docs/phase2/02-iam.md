# Phase 2 · งานที่ 2: IAM (OIDC, ทีม, Role, Policy, Audit)

วันที่: 9 ธ.ค. 2569 · สถานะ: เสร็จ (ส่วน Backend) · ADR-005, ADR-008, REQUIREMENTS FR-SEC

## หลักการ
- แอปรู้จักแค่ **OIDC**: ตรวจ Token ด้วย Issuer + Audience (`workflow-api`) + Signing Key ของ IdP (JWKS) — Dev/Test ใช้ Keycloak, Production รอ D05
- **IdP เป็นแหล่งความจริงของกลุ่มและ Role**: ทุกครั้งที่ Login ระบบสร้างผู้ใช้อัตโนมัติ (JIT) และ Sync ทีม/Role ใหม่ทั้งหมด ออกจากทีมใน IdP = ออกจากทีมในระบบทันทีที่ Login ครั้งถัดไป
- **IdP สร้างโครงสร้างองค์กรเองไม่ได้**: กลุ่ม `/org/<team>` ที่ไม่มีทีมในระบบจะถูกรายงานใน Audit ไม่ถูกสร้าง
- **Policy ศูนย์กลาง, Deny by default**: ทุก Endpoint ถาม `Policy` ที่เดียว; บันทึก Audit ทุกครั้งที่ปฏิเสธ และทุกครั้งที่อนุญาต Action สิทธิ์สูง
- **Separation of Duties**: ผู้สร้าง Change อนุมัติ/Publish ของตัวเองไม่ได้ — ตามค่าตั้ง self-approval แม้เป็น `platform_admin`
- **Audit Log Append-only**: ห้าม UPDATE/DELETE/TRUNCATE ที่ระดับฐานข้อมูล

## สิ่งที่สร้าง
| ไฟล์ | หน้าที่ |
|---|---|
| `db/migrations/003_iam.sql` | Schema `iam` (org_units, teams, users, team_members, user_roles) และ `audit.log` (Append-only) |
| `src/iam/oidc.ts` | `OidcVerifier`: ตรวจลายเซ็น (RS256/ES256/PS256 เท่านั้น), iss, aud, exp; อ่าน `groups`, `roles` |
| `src/iam/directory.ts` | `Directory.signIn`: JIT + Sync ทีม/Role + Audit; ผู้ใช้ที่ถูกระงับ Login ไม่ได้ (บันทึก Audit ก่อนปฏิเสธ) |
| `src/iam/policy.ts` | `decide()` (Pure) และ `Policy.check/enforce` (Audit) |

## Role (Realm Role ใน IdP)
| Role | ทำอะไรได้ |
|---|---|
| `task_worker` | อ่าน/รับ/ส่ง Task ของทีมตัวเอง; Task ที่คนอื่นรับไปแล้ว อ่านได้แต่ส่งไม่ได้ |
| `workflow_designer` | อ่านและแก้ Workflow (Draft) |
| `change_approver` | อนุมัติ/Publish Change ที่ **ไม่ใช่** ของตัวเอง |
| `platform_admin` | จัดการผู้ใช้, มอบหมาย Task ใหม่, อ่าน Audit — รวม Publish โดยไม่ต้องมี change_approver (บันทึก adminOverride); กฎผู้ขอ≠ผู้อนุมัติยังใช้ |

## ผลทดสอบ
- Token ที่ Audience ผิด, Issuer ผิด, หมดอายุ, Key อื่น, ถูกแก้ Payload, และ `alg: none` ถูกปฏิเสธทั้งหมด
- Permission Matrix 16 กรณี (รวม SoD และ Task ที่ถูกรับแล้ว)
- Sync ทีม/Role, ทีมที่ไม่รู้จัก, ผู้ใช้ถูกระงับ, Audit Append-only
- Integration กับ Keycloak จริง (Docker Compose): Token ของ bob → ทีม `team_b`, Role `task_worker` — รันใน CI ด้วย

## ยังไม่ทำ (ต่อใน Phase 2)
HTTP API Layer ที่ใช้ `bearerToken` + `OidcVerifier` + `Policy` กับ Task/Workflow (มาพร้อม Task Inbox และ Builder), หน้าจัดการทีม/Org Unit, Data Scope ต่อ `org_unit_id` บน Artifact และ Instance
