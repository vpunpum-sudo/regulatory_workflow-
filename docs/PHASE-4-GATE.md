# สรุป Gate ปิด Phase 4 (Data Mapping & Integration)

วันที่: 10 ธ.ค. 2569 · ผู้จัดทำ: Claude (AI) · สถานะ: **อนุมัติแล้ว** (ผู้ใช้เลือก "ปิด Phase 4 แล้วเริ่ม Phase 5" เมื่อ 10 ธ.ค. 2569)
อ้างอิงเกณฑ์: `docs/phase4/00-plan.md` งานที่ 6: "Scenario C (ลดรูป) รันกับ Mock API และ Test API, E2E ใน CI"
ขอบเขต Phase 4 ตาม `docs/spec/DEVELOPMENT_PLAN.md`: Data Dictionary, Reference Data, Mapping, Expression, Lineage, Projection, Integration Gateway, Webhook, Scheduled Integration, Inbound API

ทั้งหมดอยู่ใน Dev/Test:
- ใช้ข้อมูลสังเคราะห์
- ใช้ Mock API และ Test API ในเครื่องเท่านั้น
- ไม่มี API จริง ไม่มี Secret จริง และไม่มีการ Deploy

## 1. ข้อเสนอ
**ปิด Phase 4 แล้วเริ่ม Phase 5 (AI Assistant & Simulation)**
- เกณฑ์ Gate ผ่าน
- งานที่ต้องใช้ระบบจริง (API ภายนอกจริง, KMS/Vault) ยกไปทำตอนเตรียม Production ตามที่ผู้ใช้กำหนดไว้ (ทดสอบในเครื่องก่อน แล้วค่อยทำระบบจริงใน Cloudflare ทีเดียว)

## 2. ผลเทียบเกณฑ์ Gate
| เกณฑ์ | สถานะ | หลักฐาน |
|---|---|---|
| Scenario C (ลดรูป) รันกับ Mock API และ Test API | **ผ่าน** | `scripts/phase4-gate-e2e.ts` (ดู §2.1) |
| E2E ใน CI | **ผ่าน** | อยู่ใน `scripts/e2e.sh` ซึ่ง Job `e2e` รัน |

ผลทดสอบในเครื่อง:
- `npm run typecheck` และ `npm run build:web` ผ่าน
- `npm test` 209/209 ผ่าน
- `scripts/phase4-gate-e2e.ts` ผ่านครบ 10 ขั้น

### 2.1 วิธีที่ Gate ทดสอบ
สคริปต์เปิด Test API ของตัวเองที่ `127.0.0.1` (Port สุ่ม) เพื่อจำลองระบบสำรวจหน้างาน
- Test API ต้องการ API Key
- Test API ตอบเลขอ้างอิงงานสำรวจ แล้วเรียก Webhook กลับมาพร้อมลายเซ็น HMAC เมื่อสำรวจเสร็จ
- API Key และ Webhook Secret สุ่มใหม่ทุกครั้ง ใช้ได้เฉพาะรอบนั้น

**การตั้งค่า (ผ่าน API):**
- dana (ผู้ออกแบบ) สร้าง Secret 2 ตัว, Connector 2 ตัว, หน้าจอ 3 หน้า และ Workflow
  - Connector `survey` แบบ Live ไปที่ Test API
  - Connector `permit` แบบ Mock (Fixture ขึ้นกับเขต)
- admin.dev อนุญาต Host ของ Test API ใน Egress Allow-list
- erin อนุมัติและเผยแพร่

**ขั้นตอนของงาน:**

| ขั้นตอน | ใคร | ข้อมูลกลางที่ได้ (Mapping) |
|---|---|---|
| `a_request` รับคำขอ (Inbox) | alice, ทีม A | `customer.name`, `customer.phone` (ตัดช่องว่าง), `site.district` (จาก Reference Data `districts`) |
| `permit_check` (Service) | Mock: ตรวจใบอนุญาต | `permit.required` (boolean) |
| `survey_request` (Service) | Test API: สั่งสำรวจ (API Key) | `survey.ref` |
| `wait_survey` (รอเหตุการณ์) | Webhook `survey_done` จาก Test API | `design.route_length_m` ← `to_number("1,250")` |
| `b_design` ออกแบบ (Inbox) | bob, ทีม B: เห็นความยาว 1,250 ม. แล้วเลือกชนิดสาย | |
| `c_approve` อนุมัติ (Inbox) | carol, ทีม C | |

**สิ่งที่ตรวจ:**
1. Test API ได้รับคำสั่งพร้อมเบอร์โทรที่ตัดช่องว่างแล้ว และ Webhook ที่ลงนามถูกต้องพางานไปต่อ
2. Webhook ซ้ำ (Delivery ID เดิม) ไม่ทำอะไรเพิ่ม และ Webhook ปลอมได้ 401
3. Lineage ของค่าทั้ง 6 ค่าชี้ไปที่ขั้นตอนและช่องต้นทางถูกต้อง (หน้าจอ, Mock, Test API, Webhook)
4. dana ค้นหางานจากความยาวแนวสาย (Projection) ในหน้าข้อมูลกลาง และเปิดดูที่มาของข้อมูลได้
5. Call Log: การเรียก Test API ปกปิดเบอร์โทร (`••••`), การเรียก Mock ติดป้าย mock และไม่มีค่า Secret อยู่บนหน้าเลย
6. ทีมเจ้าของ `customer.phone` ค้นหาด้วยเบอร์โทรได้ ทีมอื่น (dave, ทีม D) ได้ 403

![ทีม A ส่งคำขอ](phase4/img/gate4-request.png)
![ทีม B เห็นความยาวจากการสำรวจ](phase4/img/gate4-design.png)
![ค้นหางานและที่มาของข้อมูล](phase4/img/gate4-lineage.png)
![Call Log ที่ปกปิดข้อมูล](phase4/img/gate4-call-log.png)

## 3. งานที่ส่งมอบใน Phase 4
| # | งาน | PR | เอกสาร |
|---|---|---|---|
| 1 | Data Dictionary, Reference Data, ผูกช่องหน้าจอกับพจนานุกรม | #23 | `docs/phase4/01-shared-data.md` |
| 2 | Mapping Editor, Expression (JSON Logic), Lineage, ประวัติค่า, Projection | #24 | `02-mapping.md` |
| 3 | Integration Gateway: REST, Auth, Retry/Timeout, Egress Allow-list, Secret (Envelope Encryption), Mock Fixture, Call Log | #25 | `03-integration-gateway.md` |
| 4 | Webhook ขาเข้า (HMAC + กันซ้ำ), Node รอเหตุการณ์, Inbound API เริ่มงาน | #26 | `04-webhook-schedule.md` |
| 5 | Scheduled Integration (ทุก N นาที / ทุกวันตามเวลาไทย) | #26 | `04-webhook-schedule.md` |
| 6 | Gate: Scenario C กับ Mock และ Test API | #26 | เอกสารนี้ |

## 4. ยังไม่ได้ทำ / ข้อจำกัด
| เรื่อง | ผลกระทบ | เสนอทำเมื่อ |
|---|---|---|
| เชื่อม API ภายนอกจริง | ต้องได้ API Spec + Sandbox จากเจ้าของระบบ และต้องขออนุมัติผู้ใช้ก่อน | ตอนเตรียม Production |
| KMS / Vault สำหรับ Secret | ตอนนี้ใช้คีย์ Dev จาก `INTEGRATION_KEK` (สุ่มต่อรอบใน E2E) | ตอนเตรียม Production |
| Schema Version ของ Data Dictionary แบบย้ายข้อมูลเก่า | เปลี่ยนชนิดข้อมูลแล้วยังไม่ย้ายค่าเก่าให้อัตโนมัติ | Phase 5 (คู่กับ Impact Analysis) |
| Connector แบบ SOAP / ไฟล์ / ฐานข้อมูล | ตอนนี้มีเฉพาะ REST (JSON) | เมื่อมีระบบที่ต้องใช้จริง |
| Component ที่ค้างจาก Phase 3 (Annotation, Chart, Date & Time) | ยังไม่มีใน Palette | คู่ขนาน Phase 5 |

## 5. เรื่องที่รอการตัดสินใจ
1. **Secret ของ Production:** เลือก KMS/Vault (เช่น Cloudflare Secrets Store หรือ Vault)
2. **Tile service แผนที่ของ Production:** ตอนนี้ใช้ OSM เฉพาะ Dev/Test
3. **การสแกนไวรัสไฟล์แนบ:** เลือกเครื่องมือ เช่น ClamAV
4. **เรื่องค้างจาก Phase ก่อน:** อนุมัติ Spec V1.0 และรายการวันหยุดจริงขององค์กร
