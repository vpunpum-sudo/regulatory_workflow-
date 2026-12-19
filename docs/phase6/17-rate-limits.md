# Rate limit และ proxy ที่เชื่อถือได้ (ไม่มีค่าใช้จ่าย)

## ทำงานอย่างไร
| ตัวนับ | เก็บที่ไหน | หมายเหตุ |
|---|---|---|
| Token ผิดต่อ IP (30/นาที) | ฐานข้อมูล `iam.rate_counters` | ไม่หายเมื่อ restart/deploy และใช้ร่วมกันทุก instance |
| Route เปิด (webhook) ต่อ IP (300/นาที) | ฐานข้อมูล `iam.rate_counters` | เหมือนกัน |
| คำขอต่อผู้ใช้ (600/นาที) | หน่วยความจำของ instance | แบ่งโควตาด้วย `RATE_LIMIT_INSTANCES` (ใช้ฐานข้อมูลทุกคำขอจะหนักเกินสำหรับแผนฟรี) |

ถ้าฐานข้อมูลใช้ไม่ได้ ตัวนับจะถอยไปใช้หน่วยความจำ (ไม่ปล่อยไม่จำกัด และไม่บล็อกทุกคน) ใช้ upsert 1 ครั้งต่อคำขอที่นับเท่านั้น ตารางเป็น `UNLOGGED` และลบแถวเก่าอัตโนมัติ จึงเบามาก

## IP ผู้เข้าชม: เชื่อเฉพาะ Cloudflare Worker ของเรา
- API **ไม่อ่าน** `X-Forwarded-For`, `CF-Connecting-IP` เลย ใช้เพียง IP ของการเชื่อมต่อ หรือ `x-client-ip` ที่มาพร้อม `x-proxy-secret` ที่ถูกต้อง (เทียบแบบ constant-time) เท่านั้น
- Worker (`src/worker/static.ts`) ลบ header ที่ผู้เข้าชมส่งมาเอง (`x-client-ip`, `x-proxy-secret`, `x-forwarded-for`, `x-real-ip`, `cf-connecting-ip`, `true-client-ip`) แล้วค่อยใส่ค่าจริงจาก `cf-connecting-ip` ซึ่ง Cloudflare เป็นผู้กำหนด
- ยิงตรงเข้า Render โดยไม่ผ่าน Worker จะไม่มี secret จึงปลอม IP ไม่ได้
- ถ้าไม่ตั้ง `PROXY_SECRET` ระบบยังปลอดภัยแต่ทุกคนใช้โควตา IP ร่วมกัน และ API จะเขียน warning ใน log ตอนเริ่ม

## ขั้นตอนที่ต้องทำเองใน dashboard (ฟรีทั้งหมด)
1. สร้างค่า: `openssl rand -base64 32`
2. Cloudflare → Workers → regulatory-workflow → Settings → Variables and Secrets → เพิ่ม Secret `PROXY_SECRET`
3. Render → regulatory-workflow-api → Environment → `PROXY_SECRET` ค่าเดียวกัน แล้ว deploy
4. migration 031 รันเองตอน API เริ่ม (`MIGRATE_ON_START`) ไม่ต้องทำอะไร
5. ตรวจ: Render log ต้องไม่มี warning `PROXY_SECRET is not set`

## ตัวเลือกเสริมของ Cloudflare (ไม่ได้เปิดในโค้ด)
- WAF Rate limiting rule: แผน Free มี 1 กฎ ช่วง 10 วินาที แต่ใช้ได้กับโดเมนที่เป็น zone ของเราเอง ไม่ใช่ `*.workers.dev`
- Workers Rate Limiting binding: ไม่พบเอกสารยืนยันว่าอยู่ในแผน Free จึงไม่ได้เพิ่ม ตัวนับในฐานข้อมูลครอบคลุมความเสี่ยงหลักอยู่แล้ว
