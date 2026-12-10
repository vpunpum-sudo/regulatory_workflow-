# Phase 4 — Data Mapping และ Integration (แผนงาน)

เริ่ม: 9 ธ.ค. 2569 หลังผู้ใช้อนุมัติปิด Phase 3
- ใช้ข้อมูลสังเคราะห์ใน Dev/Test เท่านั้น
- ระบบภายนอกใช้ Mock API และ Test API ในเครื่องเท่านั้น
- ไม่เชื่อม API จริง และไม่ใช้ Secret จริง

ภาษา Expression: **JSON Logic** ทั้ง Mapping, Condition และ Computed Field (ผู้ใช้เลือก 9 ธ.ค. 2569, D14)

| # | งาน | ผลที่ตรวจได้ |
|---|---|---|
| 1 | Data Dictionary, Reference Data (มีช่วงวันที่มีผล), ผูกช่องหน้าจอกับพจนานุกรม | API Test + E2E `data-e2e.ts` |
| 2 | Mapping Editor, Expression (JSON Logic + ฟังก์ชันแปลงชนิด), ตรวจชนิดตอนออกแบบ, Lineage, ประวัติค่า, Projection | Unit + API Test + E2E |
| 3 | Integration Gateway: REST Connector, Auth (API Key/Basic/OAuth2 CC), Retry/Timeout, Egress Allow-list, Secret (Envelope Encryption, คีย์ Dev), Mock Fixture, Call Log ปกปิดข้อมูลลับ | Test กับ Mock Server ในเครื่อง |
| 4 | Webhook ขาเข้า (HMAC), Event Wait, Inbound API เริ่ม Instance | API Test + E2E | **เสร็จ**
| 5 | Scheduled Integration | Test ด้วย Virtual Clock |
| 6 | Gate: Scenario C (ลดรูป) รันกับ Mock API และ Test API | E2E ใน CI |

สิ่งที่ต้องขออนุมัติก่อนทำ:
- Deploy
- เชื่อม Production หรือ API ภายนอกจริง
- Secret จริง
- เปลี่ยนสถาปัตยกรรมหรือขอบเขต
