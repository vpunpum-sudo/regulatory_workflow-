# Phase 3 ต่อ — ช่องวันที่และเวลา (`core.datetime`)

วันที่: 13 ธ.ค. 2569 · ปิดรายการ "Date & Time (เวลา)" ใน `docs/PHASE-3-GATE.md` §4

- Component ใหม่ `core.datetime` 1.0.0 (หมวด basic) อยู่ใน Palette ของ Screen Designer อัตโนมัติ
- เก็บค่าเป็น ISO 8601 พร้อม Offset ของไทย เช่น `2026-12-31T09:30:00+07:00` · Schema: `{ type: 'string', format: 'date-time' }` (Server ตรวจด้วย Ajv)
- แสดงเป็นเวลาไทยเสมอ (Asia/Bangkok) เช่น "31 ธันวาคม 2569 เวลา 09:30 น." · Config `calendar`: `buddhist` (ค่าเริ่มต้น) หรือ `gregorian`
- ช่องกรอกใช้ `datetime-local` ของ Browser และแสดงข้อความภาษาไทยข้างช่อง
- Test: `test/ui/components.test.ts` (แปลงค่า, แสดงผล, Server ปฏิเสธค่าที่ไม่มีเวลา) และ Contract test ของ Component ทุกตัว
