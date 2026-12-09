# Phase 2 · งานที่ 3: Artifact, Version, Change Request และ Release

วันที่: 9 ธ.ค. 2569 · สถานะ: เสร็จ (ส่วน Backend) · DATABASE_SCHEMA §3, REQUIREMENTS FR-VER, FR-WF-16

## Lifecycle
```
create / newDraft ──► draft ──submit──► in_review ──approve (คนอื่น)──► published ──(ฉบับใหม่ publish)──► archived
   (ล็อกแก้ไข)          ▲                       └──reject──► rejected
                      saveDraft (ต้องถือล็อก + row_version ตรง)
```
- **Workflow** และ **Screen** ใช้ Model เดียวกัน (`design.artifacts` + `design.artifact_versions`); มีฉบับที่กำลังแก้ได้ครั้งละ 1 ฉบับต่อ Artifact
- **Draft Lock** 15 นาที (ต่ออายุทุกครั้งที่บันทึก) + **Optimistic Concurrency** (`row_version`) กันการเขียนทับกัน
- **Submit** ต้องผ่าน Validation ชุดเดียวกับ Runtime/AI (`validateGraph`, `validateScreen`) และ Screen ที่ผูกกับ Node ต้อง Publish แล้วและตรง Node
- **Review** ต้องเป็น `change_approver` ที่ไม่ใช่ผู้ส่ง (บังคับทั้ง Policy และ Trigger ในฐานข้อมูล)
- **Publish Workflow** = ลงทะเบียน Graph กับ `ExecutionBackend` + สร้าง **Release** ที่ตรึง Version ของ Screen ทุกตัว; Instance ที่รันอยู่ใช้ Release เดิมแม้ Screen จะมีฉบับใหม่ (Scenario D)
- Published Version, Release, Release Item **แก้/ลบไม่ได้ที่ระดับฐานข้อมูล**
- **Import/Export:** ไฟล์ `workflow-platform/artifact@1` พร้อม Checksum (SHA-256 ของ JSON แบบ Canonical); ไฟล์ที่ถูกแก้ถูกปฏิเสธ; Import เข้าเป็น Draft เสมอ (ต้อง Review ก่อนใช้)
- ทุกการเปลี่ยนแปลงลง `audit.log`

## เชื่อมกับ POC-2
`TaskScreenService` รับตัว Resolve จาก `ArtifactService.screensForDefinition` → หน้าจอของ Task มาจาก Release ที่ Instance นั้นรันอยู่

## ผลทดสอบ
`test/design/artifacts.test.ts` 9 กรณี: สิทธิ์สร้าง, ล็อก/Concurrency, SoD (Policy + DB), Immutability, Validation ก่อน Submit, Release ตรึง Screen + End-to-end กับ Engine, Reject แล้วทำ Draft ใหม่, Import/Export + Checksum, Audit
รวมทั้ง Repo: `npm test` → 110/110 ผ่าน

## ยังไม่ทำ
Impact Analysis (Phase 5), Simulation ก่อน Publish (Phase 5), ให้เส้นทาง AI (`approveAndPublish` ของ POC-3) สร้าง Change Request ด้วย `source = 'ai'` แทนการ Publish ตรง — ทำพร้อม Builder
