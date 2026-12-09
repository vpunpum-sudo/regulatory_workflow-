# Phase 2 · งานที่ 8: Loop ผ่าน Join, Return ในงานคู่ขนาน และ Loop Guard

วันที่: 9 ธ.ค. 2569 · สถานะ: เสร็จ (รุ่นแรก) · ARCHITECTURE §5.3 · REQUIREMENTS FR-WF-07, FR-ENG-06

## สิ่งที่เปลี่ยนใน Engine
| เรื่อง | ก่อน | หลัง |
|---|---|---|
| Join | Fire ได้ครั้งเดียวต่อ Instance (วนกลับมาจะค้าง) | Fire ครั้งเดียว **ต่อรอบของ Parallel Split** (`rt.forks`); วนกลับไปก่อน Split = รอบใหม่ |
| Return-for-revision | ไม่มี | Edge ที่ติด `return: true`; ถ้าส่งกลับจากในสาขาคู่ขนาน เลือกนโยบาย `onReturn` ได้ |
| Loop Guard | ไม่มี | เข้า Node เดิมเกิน `maxVisits` (ค่าเริ่มต้น 20) → Instance ถูก Suspend + เปิด Incident |

## นโยบายเมื่อส่งกลับจากในสาขาคู่ขนาน (ตั้งที่เส้นทางส่งกลับ)
- `cancel_siblings` (ค่าเริ่มต้นตาม Spec): ยกเลิกสาขาอื่นของ Parallel ชั้นในสุด (รวม Task ที่เปิดอยู่, Job และ Token ที่รอที่ Join) แล้วออกจาก Parallel นั้น เมื่อกลับมาถึง Split จะเริ่มทุกสาขาใหม่
- `keep_siblings`: สาขาอื่นทำต่อ/เก็บผลไว้ เมื่อสาขาที่ส่งกลับวนมาถึง Split เดิม จะทำใหม่เฉพาะสาขานั้น แล้ว Join ใช้ผลที่เก็บไว้ของสาขาอื่น

**หมายเหตุการตีความ Spec:** Spec ระบุให้ตั้งนโยบาย "ต่อ Approval Node" แต่การตัดสินใจส่งกลับเกิดที่ทางเลือก (Exclusive) หลัง Task จึงตั้งไว้ที่ **เส้นทางส่งกลับ** แทน ซึ่งละเอียดกว่า (Task เดียวส่งกลับได้หลายจุดด้วยนโยบายต่างกัน) และ Return ออกจาก Parallel ได้ทีละชั้น (ชั้นในสุด)

## Builder
- เส้นทาง: ช่อง "เป็นทางส่งกลับแก้ไข (Return)" และ "ถ้าส่งกลับจากในงานคู่ขนาน งานสาขาอื่น" (ยกเลิก / เก็บผลไว้); ป้ายบนเส้นแสดง "ส่งกลับ"
- ขั้นตอน: "ทำซ้ำได้สูงสุด (ครั้ง)"

## ผลทดสอบ (`test/runtime/loops-returns.test.ts` 7/7)
- วนรอบผ่าน Parallel + Join 3 รอบ (Join Fire 3 ครั้ง) แล้วจบ
- Return จากในสาขา (cancel_siblings) → สาขาอื่นถูกยกเลิก, รอบใหม่ทำงานปกติ
- cancel_siblings ยกเลิก Token ที่รออยู่ที่ Join ด้วย
- keep_siblings → ทำใหม่เฉพาะสาขาที่ส่งกลับ, ไม่สร้าง Task ของสาขาอื่นซ้ำ, Join ใช้ผลเดิม
- Loop Guard (`maxVisits` 3 และค่าเริ่มต้น 20) → Suspend + Incident
- Validation ของ `onReturn` และ `maxVisits`

Conformance และ Property-based Test เดิมยังผ่านทั้งหมด (ดูผลชุดเต็มใน PR)

## ข้อจำกัด / งานต่อ
- Return ออกจาก Parallel ซ้อนหลายชั้นในครั้งเดียวยังไม่รองรับ (ออกทีละชั้น)
- Property-based Test ยังไม่สุ่ม Return/Loop (เพิ่มได้ในรอบถัดไป)
- AI Changeset ยังไม่รู้จัก Field ใหม่ (`return`, `onReturn`, `maxVisits`, `slaCalendar`, `escalateTo`)
