# Phase 6 งาน 1d: หน่วยงานที่สองใช้ Template เดิม (AT-31)

ที่มา: TEST_PLAN AT-31, ADR-008 (Data Scope), การตัดสินใจของผู้ใช้ 10 ธ.ค. 2569: "คัดลอก Template พร้อมจับคู่ทีม"

## ทำงานอย่างไร (ไม่ต้องแก้โค้ด)
1. Platform Admin เพิ่ม Org Unit และทีมผ่าน API (ข้อมูล ไม่ใช่โค้ด)
   - `POST /api/admin/org-units {key, name, parent?}`
   - `POST /api/admin/teams {key, name, orgUnit}`
   - ทีมย้ายข้าม Org Unit ไม่ได้ (409)
   - คนเข้าทีมผ่าน Group ของ IdP `/org/<team>` เหมือนเดิม
2. Designer ของหน่วยงานใหม่เปิดหน้า "ออกแบบ Workflow" แล้วกด "ใช้เป็นต้นแบบ" ที่ Workflow ที่ Publish แล้ว
   - ระบบแสดงทุกทีมที่ต้นแบบอ้างถึง ได้แก่ ทีมที่รับงาน, ทีมรับ Escalation, สิทธิ์ราย Field ของหน้าจอ และผู้กด Action
   - ต้องเลือกทีมของหน่วยงานตัวเองแทนทุกทีม ระบบเสนอเฉพาะทีมของหน่วยงานนั้น
   - API: `GET /api/artifacts/workflow/:key/template`, `POST /api/artifacts/copy {from, key, name, ownerTeam, teamMap, screenPrefix?}`
3. ระบบสร้าง Workflow และหน้าจอทุกหน้าเป็นฉบับร่างของหน่วยงานใหม่ (Key ใหม่) ต้นฉบับไม่ถูกแก้
   - ส่งหน้าจอเข้ารีวิวก่อน แล้วจึงส่ง Workflow
   - Approver ของหน่วยงานนั้นเป็นผู้อนุมัติ
   - บันทึก Audit `artifact.copy` พร้อมต้นฉบับ ฉบับที่ และการจับคู่ทีม

## ข้อมูลไม่ข้ามหน่วยงาน
- Policy: การกระทำต่อไปนี้ต้องอยู่ใน Org Unit เดียวกับทรัพยากร ไม่เช่นนั้นถูกปฏิเสธ พร้อม Audit เหตุผล "outside org unit …"
  - `workflow.edit` (สร้าง, แก้, ส่งรีวิว)
  - `workflow.publish` (อนุมัติ)
  - `instance.start`
  - `data.read` ของงานที่กำลังรัน
  - `ops.*`
- รายการ Workflow ที่เริ่มงานได้ (`GET /api/workflows`) แสดงเฉพาะของหน่วยงานผู้ใช้
- งานส่งตามทีม และทีมอยู่ใน Org Unit เดียว จึงไม่ข้ามหน่วยงานอยู่แล้ว
- Platform Admin ยังเห็นทุกหน่วยงาน
- **ยังเปิดอ่านข้ามหน่วยงาน (ตั้งใจ):** Designer และ Approver อ่าน Workflow และหน้าจอของหน่วยงานอื่นได้
  - เหตุผล: ต้องอ่านได้จึงจะใช้เป็นต้นแบบได้
  - ข้อมูลของงานที่รันไม่เปิดให้อ่านข้ามหน่วยงาน
- ข้อมูลกลาง (Data Dictionary, Reference Data) และ Connector ยังใช้ร่วมกันทั้งองค์กร โดยแก้ได้เฉพาะทีมเจ้าของ

## ผู้ใช้ Dev (สังเคราะห์)
หน่วยงาน `north` สร้างโดย e2e ผ่าน API ส่วน Group อยู่ใน Realm:

| ผู้ใช้ | ทีม | บทบาท |
|---|---|---|
| nina | north_a | task_worker |
| noah | north_b | task_worker |
| nora | north_c | task_worker |
| ned | north_platform | workflow_designer |
| nell | north_platform | change_approver |

## Test
- `test/api/org-units-api.test.ts`: ทั้งเส้นทาง (Admin สร้างหน่วยงาน, คัดลอก, ตรวจการจับคู่, อนุมัติ, เริ่มงาน, คิวงาน, ข้อมูลของงานที่รัน)
- `scripts/org-unit-e2e.ts`: ทำผ่านหน้าจอจริงกับ Keycloak (อยู่ใน CI job `e2e`)
