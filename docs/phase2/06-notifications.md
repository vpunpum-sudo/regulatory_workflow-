# Phase 2 · งานที่ 6: Notification ทางอีเมล (Mailpit ใน Dev/Test)

วันที่: 9 ธ.ค. 2569 · สถานะ: เสร็จ (รุ่นแรก) · REQUIREMENTS FR-NOTIF · ADR-001 (Side Effect ไม่ทำใน Transaction)

## ส่งเมื่อไร ถึงใคร
| เหตุการณ์ | ผู้รับ | หัวเรื่อง |
|---|---|---|
| `task.created` | สมาชิกทีมที่รับผิดชอบงาน (ถ้า Admin เปลี่ยนทีมแล้ว ส่งถึงทีมใหม่) | `[งานใหม่] <ชื่อขั้นตอน> (ทีม …)` |
| `task.sla_breached` | สมาชิกทีมเดียวกัน | `[เกิน SLA] …` |
| `task.escalated` | ทีมที่รับงานต่อ (เตรียมไว้ให้งานที่ 7: Escalation) | `[ส่งต่อเนื่องจากเกิน SLA] …` |

- ส่งเฉพาะผู้ใช้ที่ Active และมีอีเมล; งานที่ปิดไปแล้วก่อนถึงคิวส่ง จะไม่ส่ง
- เนื้อหามีเฉพาะชื่อขั้นตอน, ทีม, ลิงก์ไปคิวงาน และรหัสอ้างอิง **ไม่มีข้อมูลในคำขอ** (มีเทสต์ยืนยัน)

## การทำงาน (`src/notify/`)
1. **Plan**: อ่าน Event ที่ยังไม่ได้วางแผน (`notify.planned` แบบ Anti-join ไม่ใช่ Cursor เพราะ bigserial อาจ Commit ไม่เรียงลำดับ) → เขียน `notify.outbox` หนึ่งแถวต่อผู้รับ (Unique `event_id, recipient` กันซ้ำ)
2. **Deliver**: จองแถวด้วย Lease → ส่ง SMTP นอก Transaction → บันทึกผล; ล้มเหลว Retry แบบ Exponential Backoff แล้วเป็น `failed` เมื่อครบจำนวนครั้ง; `Message-ID` คงที่ต่อแถว
- Worker (`npm run worker`) รัน Notifier คู่กับ Engine; Metrics ของ Notifier มี Label `part="notifier"`
- ตั้งค่า: `SMTP_HOST`, `SMTP_PORT`, `MAIL_FROM`, `APP_URL`, `NOTIFY=off` (ดู `.env.example`)

ภาพ: [อีเมลงานใหม่ใน Mailpit](img/mailpit-new-task.png) (ข้อมูลสังเคราะห์)

## ผลทดสอบ (`test/notify/notifier.test.ts`)
- งานใหม่ → ส่งครบสมาชิกที่ Active และมีอีเมล ครั้งเดียว (รันซ้ำไม่ส่งซ้ำ)
- ไม่มีข้อมูลในคำขอหลุดในอีเมล
- งานที่ถูกย้ายทีม → ส่งถึงทีมใหม่; งานที่ปิดแล้ว → ไม่ส่ง
- เกิน SLA → ส่งอีเมลเตือน
- SMTP ล้ม → Retry ตาม Backoff แล้ว `failed` ที่ครั้งที่ 3
- ส่งจริงผ่าน SMTP ไป Mailpit และค้นเจอผ่าน Mailpit API (CI เปิด Mailpit ด้วย)

## ข้อจำกัด / งานต่อ
- ยังไม่มีการตั้งค่าการรับแจ้งเตือนรายบุคคล (Opt-out, Digest) และช่องทางอื่น (LINE/Teams)
- ชื่อขั้นตอนใช้ `label` ของ Node ถ้าไม่มีใช้รหัส Node
- Production ต้องใช้ SMTP ที่มี TLS และการยืนยันตัวตน (ต้องขออนุมัติก่อนต่อระบบจริง)
