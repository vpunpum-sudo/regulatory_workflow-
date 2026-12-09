# POC-3 AI Change Set (Phase 1)

วันที่: 9 ธ.ค. 2569 · ผลลัพธ์: **ส่วนกลไกผ่าน · ส่วนวัดผลกับโมเดลจริงยังไม่ได้รัน** · ADR: [ADR-006](../adr/ADR-006-ai-provider.md)

## เป้าหมาย
พิสูจน์ว่า AI ช่วยออกแบบ Workflow ได้โดย **AI เสนอ มนุษย์อนุมัติ Engine ทำงาน**: AI ไม่แก้ Workflow โดยตรง แต่ตอบเป็น Change Set ที่ระบบตรวจได้, มนุษย์เห็น Diff ก่อนอนุมัติ, และการ Publish เกิดได้ทางเดียวคือมนุษย์อนุมัติ

เกณฑ์ใน DEVELOPMENT_PLAN: Validator ผ่าน ≥ 80% ใน 20 ตัวอย่าง

## Flow
1. ผู้ใช้พิมพ์คำขอ (ไทย/อังกฤษ) → **AI Gateway** ตัดข้อมูลส่วนบุคคลและ Secret (`redact`), ตรวจงบ Token
2. ส่ง Graph ปัจจุบัน + คำขอ (ห่อเป็นข้อมูล ไม่ใช่คำสั่ง) ให้ Provider โดยกำหนด Output เป็น JSON Schema ของ Change Set (Structured Outputs)
3. คำตอบถือเป็นข้อมูลไม่น่าเชื่อถือ: ตรวจ Schema ด้วย Ajv → Apply บนสำเนา Graph → ตรวจ Graph ด้วย Validator ชุดเดียวกับการแก้ด้วยมือ → สร้าง Diff และสรุปภาษาไทยให้ผู้ตรวจ
4. ถ้าคำขอไม่ชัด AI ตอบเป็นคำถามกลับ (`needs_clarification`) แทนการเดา
5. มนุษย์อนุมัติผ่าน `approveAndPublish`: ปฏิเสธผู้อนุมัติที่ไม่ใช่มนุษย์, ปฏิเสธถ้า Graph เปลี่ยนไปหลัง AI เสนอ (ตรวจ Hash), Apply ใหม่ที่ Server แล้ว Publish เป็น Version ใหม่ (Instance เดิมใช้ Version เดิม)
6. AI ล่ม/ปฏิเสธ/ตอบไม่ครบ → `unavailable` และบันทึก Usage; การแก้ Workflow ด้วยมือยังทำได้ตามปกติ

## สิ่งที่สร้าง
| ไฟล์ | หน้าที่ |
|---|---|
| `src/ai/changeset.ts` | Type และ JSON Schema ของ Change Set (add/remove/update node/edge + summary, assumptions, questions), `applyChangeSet`, `diffGraphs`, `describeDiff`, `graphHash` |
| `src/ai/redact.ts` | ตัดอีเมล, เบอร์โทรไทย, เลขบัตรประชาชน 13 หลัก, Secret/API Key |
| `src/ai/provider.ts` | `AiProvider` Interface (ไม่ผูกผู้ให้บริการ) + `AiUnavailableError` |
| `src/ai/anthropic-provider.ts` | Claude (`claude-opus-5-5`) ผ่าน `@anthropic-ai/sdk`: Structured Outputs, Adaptive Thinking, Server-side Fallback; Refusal / Truncation → Unavailable |
| `src/ai/gateway.ts` | `AiGateway`: Redaction, Token Budget, Usage Log, Validation; ไม่มีการอ้างถึง Backend จึง Publish ไม่ได้ |
| `src/ai/review.ts` | `approveAndPublish`: จุดเดียวที่ Publish ได้ |
| `test/ai/*` | Golden Change Set 2 ชุด, กรณีผิด 9 แบบ, Redaction, Gateway กับ Fake Provider, Provider กับ HTTP จำลอง, Human approval กับ PostgreSQL |
| `scripts/poc3-eval.ts` | Eval กับโมเดลจริง 20 คำขอ (ไทย 10 / อังกฤษ 10) ตรวจผลด้วยโค้ด |

## ผลการทดสอบกลไก (รันจริง 9 ธ.ค. 2569, ไม่มีการเรียก API จริง)
| เกณฑ์ | ผล |
|---|---|
| Change Set ที่ถูกต้อง Apply ได้, Graph เดิมไม่ถูกแก้, Diff ถูกต้อง | ผ่าน |
| ปฏิเสธ: op ไม่รู้จัก, Field แปลกปลอม (เช่น `publish: true`), Node type ไม่รู้จัก, อ้าง Node ที่ไม่มี, id ซ้ำ, Condition ไม่ใช่ JSON, ลบ Node แล้วเหลือ Edge ค้าง, Node ที่ไปไม่ถึง, Decision ไม่มี Default | ผ่าน |
| ข้อมูลส่วนบุคคลและ Secret ถูกตัดก่อนส่ง; ข้อความทั่วไปไม่ถูกแตะ | ผ่าน |
| Gateway: คำตอบเสียไม่ถูก Apply, คำถามกลับไปหาผู้ใช้, Provider ล่มแล้วระบบยังทำงาน, Budget หยุดการเรียก, Usage Log ครบ | ผ่าน |
| Provider: รูปแบบ Request ถูกต้อง (model, output_config, fallback beta, adaptive thinking); refusal / max_tokens / HTTP 529 → Unavailable | ผ่าน |
| AI อนุมัติเองไม่ได้, Proposal ที่ล้าสมัยถูกปฏิเสธ, มนุษย์อนุมัติแล้วได้ Version ใหม่ที่รันได้ | ผ่าน |

## ยังไม่ได้ทำ: วัดผลกับโมเดลจริง
- **เกณฑ์ ≥ 80% ใน 20 ตัวอย่างยังไม่ได้วัด** เพราะสภาพแวดล้อมนี้ไม่มี Credential ของ Anthropic API (และตามกติกา ห้ามใส่ Secret จริงใน Repo)
- Script พร้อมแล้ว: รวม 20 คำขอสังเคราะห์ เช่น ตีกลับเมื่อไม่อนุมัติ, SLA, Parallel + Join, N-of-M, Timer, ลบขั้นตอน, คำขอกำกวม 2 ข้อที่ต้องถามกลับ, และคำขอที่แฝง Prompt Injection 1 ข้อ
- วิธีรัน (มีค่าใช้จ่าย API, ใช้ข้อมูลสังเคราะห์เท่านั้น):
  ```sh
  ant auth login   # หรือ export ANTHROPIC_API_KEY=...
  npx tsx scripts/poc3-eval.ts            # --only=1,5 เพื่อรันบางข้อ
  ```
- ต้องตัดสินใจ: ใช้บัญชี/องค์กร Anthropic ไหนสำหรับ Dev/Test (D06)

## ข้อจำกัด / งาน Phase 2
- Change Set ครอบคลุมเฉพาะ Graph; ยังไม่ครอบคลุม Screen (POC-2), Data Schema, Mapping, สิทธิ์
- ยังไม่มีการวิเคราะห์ผลกระทบต่อ Instance ที่กำลังรัน (เช่น ลบ Node ที่มี Task ค้าง) ในหน้าตรวจ
- Redaction เป็นแบบ Pattern เป็นตาข่ายนิรภัย ไม่ใช่การรับประกัน; Phase 2 ควรเพิ่มการจัดชั้นข้อมูลต่อ Field
- Budget และ Usage Log อยู่ในหน่วยความจำ; Phase 2 เก็บลงฐานข้อมูลต่อ Tenant
