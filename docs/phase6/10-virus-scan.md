# Phase 6.10 — สแกนไวรัสไฟล์แนบ

ไฟล์ที่อัปโหลดเข้า `doc.file` ถูกสแกนด้วย **ClamAV (clamd)** ก่อนบันทึกลง Object Storage

## ทำไมเป็น clamd แยกบริการ
API รันบน Render (Docker, แผน free, RAM 512 MB) และบน Cloudflare Container ClamAV ต้องใช้ RAM มากกว่า 1 GB ในการโหลดฐานลายเซ็น จึง **ไม่ฝังในอิมเมจของ API** แต่ API ต่อไปยัง clamd ผ่าน TCP (คำสั่ง `INSTREAM`, ไม่เพิ่ม Dependency) ท่านรัน clamd ได้ที่ใดก็ได้ที่ API เข้าถึงได้ เช่น Render Private Service / VM เล็ก ด้วยอิมเมจ `clamav/clamav` (พอร์ต 3310) **อย่าเปิดพอร์ต 3310 สู่สาธารณะ** (clamd ไม่มีการยืนยันตัวตน)

## ตัวแปร (ไม่ตั้ง = ปิดการสแกน พฤติกรรมเดิม)
| ตัวแปร | ค่า |
|---|---|
| `VIRUS_SCAN` | `off` (ค่าเริ่มต้น) หรือ `clamd` |
| `CLAMD_HOST` / `CLAMD_PORT` | โฮสต์และพอร์ตของ clamd (พอร์ต 3310) ต้องมี HOST เมื่อเปิด |
| `CLAMD_TIMEOUT_MS` | รอคำตอบสูงสุด (15000) |
| `VIRUS_SCAN_ON_ERROR` | `reject` (ค่าเริ่มต้น, fail-safe) ปฏิเสธไฟล์เมื่อสแกนไม่ได้ / `allow` รับไฟล์โดยบันทึกว่า `unscanned` |

ตั้งค่าผิด (เช่น เปิดแต่ไม่มี `CLAMD_HOST`) ทำให้ API ไม่สตาร์ท แทนที่จะรับไฟล์โดยไม่สแกนอย่างเงียบ ๆ ขนาดไฟล์สูงสุด 25 MB เท่ากับค่าเริ่มต้น `StreamMaxLength` ของ clamd

## ลำดับการทำงานตอนอัปโหลด
ตรวจสิทธิ์ → ตรวจชนิดจากเนื้อไฟล์ → **สแกน** → เก็บไฟล์ → บันทึก metadata
- **พบมัลแวร์**: ปฏิเสธ (HTTP 422) ไม่เก็บไฟล์เลย (จึงไม่มีไฟล์ติดเชื้อให้ดาวน์โหลดได้) บันทึก `audit.log` action `file.scan_blocked` พร้อมชื่อลายเซ็น ชื่อไฟล์ SHA-256 และผู้อัปโหลด
- **สแกนไม่ได้** (clamd ล่ม/หมดเวลา/ตอบผิดปกติ): ค่าเริ่มต้นปฏิเสธ (HTTP 503 `scan_unavailable`) บันทึก `file.scan_error`; ถ้าตั้ง `allow` จะรับไฟล์และบันทึกเป็น `unscanned`
- **สะอาด**: เก็บตามปกติ `files.objects.scan_status = 'clean'`, `scanned_at`, และ `file.upload` มี `scan`/`scanEngine`
- Migration `033_file_scan.sql` เพิ่มคอลัมน์ `scan_status`, `scanned_at` (ไฟล์เดิมเป็น `unscanned`)

## ทดสอบ
`test/files/scanner.test.ts` (clamd จำลองผ่าน TCP, ไฟล์ใหญ่แบ่งเป็นชิ้น, ล่ม/เงียบ/ตอบผิด, ตัวแปรสภาพแวดล้อม) และ `test/files/files-api.test.ts` (ไฟล์ติดเชื้อถูกบล็อกและไม่ถูกเก็บ, นโยบายเมื่อสแกนไม่ได้, Audit)

## ข้อจำกัด
- ยังไม่สแกนไฟล์ที่อัปโหลดก่อนหน้านี้ (สถานะ `unscanned`) และยังไม่สแกนซ้ำเมื่อฐานลายเซ็นอัปเดต
- ยังไม่ได้เพิ่มบริการ clamd ใน `render.yaml` (มีค่าใช้จ่าย/ต้องเลือกที่รัน) ต้องตั้ง `VIRUS_SCAN=clamd` และ `CLAMD_HOST` ใน Render Dashboard หลังมี clamd
