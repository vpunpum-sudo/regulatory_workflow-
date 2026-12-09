# Phase 2 · งานที่ 7: Business Calendar และ Escalation เมื่อเกิน SLA

วันที่: 9 ธ.ค. 2569 · สถานะ: เสร็จ (รุ่นแรก) · REQUIREMENTS FR-SLA, FR-NOTIF

## ตั้งค่าที่ขั้นตอนงาน (Task Node)
| Field | ความหมาย | ใน Builder |
|---|---|---|
| `slaMs` | ระยะเวลา SLA | "SLA (ชั่วโมง)" |
| `slaCalendar` | `elapsed` (ค่าเริ่มต้น) นับต่อเนื่อง / `business` นับเฉพาะเวลาทำการ | "นับ SLA แบบ" |
| `escalateTo` | ทีมที่รับงานต่อเมื่อเกิน SLA (ต้องมี `slaMs` และต้องไม่ใช่ทีมเดิม) | "เกิน SLA แล้วส่งต่อให้ทีม" |

## Business Calendar (`src/runtime/calendar.ts`)
- จันทร์–ศุกร์ 08:30–16:30 เวลาไทย (UTC+7, ไม่มี Daylight Saving)
- วันหยุดเก็บใน `rt.holidays` (Dev/Test ใส่ตัวอย่าง 10 ธ.ค., 31 ธ.ค., 1 ม.ค.; **รายการจริงองค์กรต้องเป็นผู้ดูแล**)
- เริ่มนอกเวลาทำการ → เริ่มนับเวลาทำการถัดไป; ข้ามเสาร์-อาทิตย์และวันหยุด
- กำหนด Due ตอนสร้างงาน (วันหยุดที่เพิ่มภายหลังไม่ย้อนไปเปลี่ยน Due ของงานที่สร้างแล้ว)

## Escalation (`src/work/escalation.ts`)
เมื่อ Engine บันทึก `task.sla_breached` และขั้นตอนมี `escalateTo`:
1. ย้ายงานไปคิวทีมใหม่ (`work.routing` source = `escalation`) และยกเลิกการรับงานเดิม
2. บันทึก Event `task.escalated` และ `audit.log` (`task.escalate`)
3. Notifier ส่งอีเมล "[เกิน SLA]" ถึงทีมเดิม และ "[ส่งต่อเนื่องจากเกิน SLA]" ถึงทีมใหม่

แต่ละ Breach ถูกจัดการครั้งเดียว (`work.escalations` บันทึกผล: `escalated`, `no_rule`, `task_closed`, `already_there`, `unknown_team`); ทีมที่ไม่มีอยู่จริง → ไม่ย้ายและบันทึก `deny` ใน Audit; Worker รัน Escalator คู่กับ Engine และ Notifier

## ผลทดสอบ
- `test/runtime/calendar.test.ts` 8/8: วันเดียวกัน, ข้ามวัน, ก่อน/หลังเวลาทำการ, ข้ามเสาร์-อาทิตย์, ข้ามวันหยุดปีใหม่, 3 วันทำการ = 24 ชม.
- `test/work/escalation.test.ts` 5/5: Due แบบเวลาทำการข้ามวันหยุดจริงจาก `rt.holidays`, ย้ายทีม + ยกเลิก Claim + Audit + อีเมลทั้งสองทีม, ไม่มีกฎ/งานปิดแล้ว/จัดการครั้งเดียว, ทีมไม่มีอยู่จริง, Validation ของ Field ใหม่

## ข้อจำกัด / งานต่อ
- เวลาทำการเป็นค่าเดียวทั้งระบบ (ยังไม่แยกตามหน่วยงาน) และยังไม่มีหน้าจอจัดการวันหยุด
- Escalation ขั้นเดียว (ยังไม่มีหลายระดับหรือแจ้งเตือนก่อนครบ SLA)
- Builder ยังให้พิมพ์รหัสทีมเอง (ยังไม่เป็นรายการให้เลือก); AI Changeset ยังไม่รองรับ Field ใหม่
