# UI_UX_SPEC

**AI Dynamic Workflow Platform** · V1.0 (ร่างเพื่ออนุมัติ) · 9 ธันวาคม 2569
สถานะ: **[ข้อเสนอ]** (Responsive Grid 12 คอลัมน์ และ Breakpoint 768/1200 px พิสูจน์แล้วใน POC-2) · ความต้องการต้นทางอ้างอิง REQUIREMENTS.md

## 1. หลักการ UX
1. **แยก Studio (ออกแบบ) กับ Workspace (ใช้งาน)** ชัดเจน คนละเมนู คนละสิทธิ์
2. **ทุกการเปลี่ยนแปลงเห็น Diff ก่อน** (ทั้งจากคนและ AI) และไม่มีปุ่ม "Publish" โดยตรงจาก Editor ต้องผ่าน Release Flow
3. **ผู้ใช้งานรู้เสมอว่า:** งานอยู่ขั้นไหน อยู่กับใคร ต้องทำอะไร ภายในเมื่อไร
4. **ไม่ซ่อนแทนการตรวจสิทธิ์:** UI ซ่อนปุ่มที่ไม่มีสิทธิ์ แต่ Server ตรวจซ้ำทุกครั้ง [อนุมัติ]
5. **ภาษาไทยเป็นหลัก** สลับอังกฤษได้; วันที่แสดง พ.ศ. ตามค่าผู้ใช้ เก็บเป็น ISO 8601 (UTC) ในระบบ
6. **Responsive:** Workspace ใช้ได้บน Desktop/Tablet/Mobile; Studio ออกแบบสำหรับ Desktop (≥ 1280px) เป็นหลัก, Tablet อ่าน/Review ได้
7. ทุกหน้ามีสถานะ Loading / Empty / Error / Retry และเตือน Unsaved Changes

## 2. แผนผังหน้าจอ (Information Architecture)

**Workspace (ผู้ใช้งาน)**
- W1 หน้าแรก: My Tasks สรุป, งานใกล้ครบ SLA, การแจ้งเตือน
- W2 My Tasks / Team Queue: ตาราง + Filter (สถานะ, Workflow, Priority, Due), Claim/Unclaim
- W3 Task Screen: หน้าจอที่ Render จาก Metadata + แถบข้าง (Timeline, Comment, Attachment, ข้อมูลจากขั้นก่อนหน้าแบบ Read-only)
- W4 Instance Timeline: แผนภาพ Workflow ไฮไลต์ตำแหน่งปัจจุบัน + ประวัติ + ผู้รับผิดชอบปัจจุบัน
- W5 เริ่มงานใหม่: เลือก Workflow ที่มีสิทธิ์เริ่ม
- W6 Delegation / ตั้งผู้รับแทน
- W7 ค้นหางาน

**Studio (ผู้ออกแบบ/ผู้ตรวจ/ผู้อนุมัติ)**
- S1 Workflow Catalog: รายการ Workflow, เวอร์ชัน, สถานะ, เจ้าของ
- S2 Workflow Canvas (React Flow)
- S3 Node Inspector (แผงขวา)
- S4 Screen Designer (UI Builder)
- S5 Data Dictionary & Schema Editor
- S6 Mapping Editor
- S7 Integration Center (Connector, Secret, Mock, Call Log)
- S8 Component Library
- S9 AI Assistant (แผงข้าง Studio ทุกหน้า)
- S10 Change Request / Release: Validation → Impact → Simulation → Review → Approval → Publish
- S11 Simulation Runner
- S12 Version Compare & History

**Operations**
- O1 Monitoring Dashboard · O2 Exception/Incident Queue · O3 Integration Monitor · O4 Audit Log Viewer · O5 Admin (Org Unit, ทีม, Role, ปฏิทิน)

## 3. Workflow Canvas (S2) + Node Inspector (S3)
- Palette ซ้าย: Node Type ตาม FR-WF-12 (ไอคอน + ชื่อไทย)
- Canvas: ลากวาง, เชื่อมเส้น, Zoom/Pan, Minimap, Auto-layout, Swimlane ตามทีม (เลือกเปิด/ปิด), Undo/Redo, Copy/Paste, จัดกลุ่ม
- เส้นแสดง Label เงื่อนไข; Default Branch มีเครื่องหมายชัดเจน
- Validation แบบ Real-time: Node มีปัญหาแสดงวงสีแดง + รายการปัญหาด้านล่าง คลิกแล้วโฟกัส Node
- Node Inspector แท็บ: **ทั่วไป** (ชื่อ, ประเภท) · **ผู้รับผิดชอบ** (ทีม/บทบาท/บุคคล/Expression, กลยุทธ์ Queue/Round-robin) · **ข้อมูล** (Input/Output Contract) · **หน้าจอ** (เลือก/สร้าง Screen) · **เงื่อนไข & Action** · **SLA** (ระยะเวลา, ปฏิทิน, Escalation) · **Error** (Retry, Timeout, Boundary) · **สิทธิ์**
- Join Node แสดงจำนวน Branch ที่ต้องรอ และ Merge Rule
- Draft Lock: แสดงผู้ที่กำลังแก้; โหมดอ่านอย่างเดียวสำหรับคนอื่น

## 4. Screen Designer (S4)
- ซ้าย: Component Palette (จาก Registry, กรองตามหมวด และแสดงว่ารองรับ Mobile หรือไม่)
- กลาง: Responsive Grid 12 คอลัมน์, สลับ Breakpoint (Desktop ≥1200 / Tablet 768–1199 / Mobile <768), Override ขนาด/ลำดับ/ซ่อนต่อ Breakpoint
- ขวา: Property Panel สร้างจาก `config_schema` ของ Component + แท็บ Binding (Field), Validation, Visibility Rule, Permission (ต่อ Role: Edit / Read-only / Hidden)
- Field ที่มาจาก Node ก่อนหน้าแสดงเป็น Read-only โดยค่าเริ่มต้น
- Preview: เลือก Role + ขนาดจอ + ชุดข้อมูลตัวอย่าง → Render ด้วย Renderer ตัวจริง
- Template: บันทึก Screen/Section เป็น Template; ใช้ซ้ำได้

## 5. Data & Mapping (S5, S6)
- Data Dictionary: ตาราง Field กลาง (ชนิด, Classification, เจ้าของ) + ค้นหา; แสดงว่า Field ถูกใช้ที่ใด (Where-used)
- Mapping Editor: สองคอลัมน์ Source (Output ของ Node/Connector ก่อนหน้า) → Target (Input ของ Node), ลากเส้นจับคู่; Transform ด้วย Expression Editor (Autocomplete, ทดลองกับข้อมูลตัวอย่าง); แจ้ง Type Mismatch ทันที
- Lineage View: เลือก Field เห็นเส้นทางที่มา

## 6. Integration Center (S7)
- รายการ Connector ต่อ Environment; ฟอร์ม Auth (Secret กรอกได้แต่แสดงกลับเป็น `••••`)
- Operation Editor: Request Template, Response Mapping, Retry/Timeout
- ปุ่ม "ทดสอบด้วย Mock" และ "ทดสอบกับ Test Environment" (ไม่มีปุ่มทดสอบกับ Prod จาก Studio)
- Call Log พร้อม Filter และ Payload ที่ปกปิดแล้ว

## 7. AI Assistant (S9)
- แชตข้างหน้าจอ + ปุ่ม "แนบเอกสาร Workflow เดิม"
- ผลลัพธ์แสดงเป็น **Proposal Card**: สรุป, Diff (Graph/Screen/Mapping), ผล Validation, ความเสี่ยง; ปุ่ม Accept ทั้งหมด / เลือกบางรายการ / ปฏิเสธ
- แสดงชัดว่าเป็นข้อเสนอของ AI และยังไม่ถูกใช้งาน
- เมื่อ AI ใช้ไม่ได้: แผงแสดงสถานะ "AI ไม่พร้อม" ส่วนอื่นของ Studio ใช้ได้ตามปกติ

## 8. Change Request / Release (S10) และ Simulation (S11)
- Stepper: Validation → Impact Analysis → Simulation → Review → Approval → Publish
- Impact: รายการผลกระทบจัดกลุ่ม (Screen, Mapping, Integration, Permission, Running Instances) แต่ละรายการมี Before/After และปุ่ม "นำข้อเสนอไปใช้"
- Simulation: เลือก Scenario (ข้อมูล, ผู้ใช้จำลอง, Mock Response, Error/Timeout ที่ฉีด), Virtual Clock, ผลแสดงเป็น Path บน Canvas + ตารางข้อมูลแต่ละขั้น + Assertion ผ่าน/ไม่ผ่าน
- Review/Approval: Comment ต่อรายการ Diff; ผู้อนุมัติต้องไม่ใช่ผู้สร้าง
- Version Compare (S12): เลือกสองเวอร์ชัน แสดง Diff แบบ Visual บน Canvas (เพิ่ม=เขียว ลบ=แดง เปลี่ยน=เหลือง)

## 9. Monitoring (O1)
การ์ด KPI (งานทั้งหมด, กำลังทำ, ค้าง, เกิน SLA, Error Rate) · กราฟเวลาเฉลี่ยต่อขั้น · Heatmap เวลารอระหว่างทีม · Workload ต่อทีม · Bottleneck (ขั้นที่ใช้เวลา p90 สูงสุด) · สถานะ Integration · Drill-down ไปยัง Instance · กรองตาม Workflow/เวอร์ชัน/หน่วยงาน/ช่วงเวลา

## 10. ตัวอย่างการใช้งาน (Scenario C)
1. ทีม A เปิด W5 เริ่ม "ขอติดตั้งโครงข่าย" กรอกข้อมูลลูกค้า ปักหมุดพิกัดบน Map Component แนบเอกสาร → Submit
2. ทีม B เห็นงานใน Team Queue → Claim → Task Screen แสดงข้อมูลของ A แบบ Read-only, ปุ่ม "ดึงข้อมูลโครงข่าย" (เรียก Connector ผ่าน Server) → วาดแนวสายเป็น Line บนแผนที่ ระบบคำนวณระยะ → Annotation บน PDF แบบ → Submit
3. ทีม C ตรวจ เห็น Before/After ของแบบ → Approve หรือ Return ไป B พร้อมเหตุผล
4. Approve แล้ว Service Node ส่งข้อมูลไปยังระบบภายนอก; หากล้มเหลวครบ Retry เกิด Incident ใน O2

## 11. Accessibility & คุณภาพ
Keyboard Navigation ใน Workspace ครบ, Contrast ≥ 4.5:1, Label ทุก Input, Focus Visible; เป้าหมาย WCAG 2.2 AA สำหรับ Workspace (FULL สำหรับ Studio)
