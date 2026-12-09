# DATABASE_SCHEMA

**AI Dynamic Workflow Platform** · V1.0 (ร่างเพื่ออนุมัติ) · 9 ธันวาคม 2569
สถานะ: Logical Model **[ข้อเสนอ]** อิงแนวทาง A (PostgreSQL 16+) · ส่วน Runtime สร้างจริงแล้วใน POC-1 (ดู §0)

## 0. สิ่งที่สร้างจริงแล้ว (V1.0)
- Migration จริงอยู่ที่ `db/migrations/` และรันด้วย `npm run migrate`; Schema `public` = Prototype เดิม, Schema `rt` = Runtime ของ POC-1 (definitions, instances, tokens, join_fired, tasks, jobs, incidents, events)
- `rt` คือร่างแรกของ Schema `runtime` ใน §5: ใช้ Immutability Trigger และ Append-only Event ตามหลักการข้อ 2–3 แล้ว; ยังไม่มี `org_unit_id` และ `row_version` (ทำใน Phase 2 พร้อม IAM)
- Phase 2 จะเพิ่ม Schema `iam`, `design` (Artifact/Version/Release, Screen Definition) และ `audit` เป็น Migration ใหม่ ไม่แก้ Migration เดิม

## 1. หลักการ
1. **Definition กับ Runtime แยก Schema** (`design`, `runtime`, `iam`, `integration`, `audit`, `sim`)
2. **Immutable เมื่อ Published:** บังคับด้วย Trigger (ต่อยอดจาก Prototype: `forbid_published_version_change`, ERRCODE `WF001`)
3. **Append-only Event/Audit:** Trigger ห้าม UPDATE/DELETE (ต่อยอด `WF003`)
4. **Dynamic Data = JSONB + Schema Version** ไม่สร้างตารางต่อ Workflow; Field ที่ต้องค้นหา/รายงานสกัดเป็น Projection (C5)
5. **ทุกตารางมี** `id uuid`, `org_unit_id` (Data Scope ตาม D09), `created_at`, `created_by`; ตารางที่แก้ได้มี `row_version` สำหรับ Optimistic Concurrency
6. **Simulation** ใช้ Schema `sim` ที่มีโครงสร้างเหมือน `runtime` (หรือฐานข้อมูลแยก) — ห้ามอ้างข้อมูล Production

## 2. IAM / Organization (`iam`)
| ตาราง | คอลัมน์หลัก | หมายเหตุ |
|---|---|---|
| org_units | id, parent_id, code, name, calendar_id | ลำดับชั้นหน่วยงาน |
| users | id, external_id (จาก IdP), display_name, email, status | Sync จาก IdP |
| teams | id, org_unit_id, code, name | |
| team_members | team_id, user_id, role_in_team (member/lead) | |
| roles | id, code, scope (platform/org_unit/workflow) | Platform Admin, Designer, Reviewer, Approver … |
| role_grants | id, role_id, principal_type (user/team), principal_id, scope_ref | |
| delegations | id, from_user, to_user, scope_ref, starts_at, ends_at, reason | FR-TASK Delegation |
| business_calendars / calendar_holidays | id, timezone, working_hours jsonb / date, name | SLA (G3) |

## 3. Design Time (`design`)
ทุก Artifact ใช้รูปแบบ **Artifact + Artifact Version** เดียวกัน

| ตาราง | คอลัมน์หลัก |
|---|---|
| artifacts | id, kind (`workflow`/`screen`/`data_schema`/`mapping`/`connector`/`rule`/`template`), key, name, org_unit_id, owner_team_id |
| artifact_versions | id, artifact_id, version int, status (`draft`,`validating`,`simulated`,`in_review`,`approved`,`published`,`archived`,`rejected`), body jsonb, body_schema_version, checksum, based_on_version_id, row_version, published_at, published_by |
| artifact_dependencies | from_version_id, to_artifact_id, to_version_id, dep_type (`uses_screen`,`reads_field`,`writes_field`,`calls_connector`,`uses_component`,`subworkflow`) — **ใช้กับ Impact Analysis** |
| releases | id, workflow_artifact_id, release_no, status, notes, approved_by, published_at |
| release_items | release_id, artifact_version_id — ตรึงทุก Artifact ใน Release Bundle |
| change_requests | id, release_id, title, requested_by, source (`human`/`ai`), status |
| change_reviews | id, change_request_id, reviewer_id, decision, comment, decided_at — Trigger: reviewer ≠ ผู้สร้าง (SoD) |
| validation_runs | id, artifact_version_id/release_id, result jsonb, passed bool |
| impact_reports | id, change_request_id, before_ref, after_ref, items jsonb |
| data_dictionary_fields | id, key, label_th, label_en, data_type, format, classification (`public`,`internal`,`confidential`,`personal`), owner_team_id, description |
| reference_datasets / reference_records | id, key, schema_version_id / dataset_id, data jsonb, valid_from, valid_to (FR-DM-10) |
| draft_locks | artifact_id, locked_by, expires_at (FR-WF-16) |

**โครง `body` ของ Workflow Version (สรุป):**
```json
{
  "nodes": [{ "id": "n_review", "type": "human_task", "label": "ตรวจสอบ",
              "assignment": { "team": "team_b", "strategy": "queue" },
              "screen": { "artifact": "scr_review", "version": 3 },
              "input": { "schema": "ds_request", "fields": ["customer", "location"] },
              "output": { "fields": ["review_result"] },
              "sla": { "duration": "P2D", "calendar": "default", "escalate_to": "team_lead" },
              "on_return": { "siblings": "cancel" } }],
  "edges": [{ "id": "e1", "from": "n_start", "to": "n_review", "condition": null }],
  "gateways": [{ "id": "g_join", "type": "join", "policy": "all" }]
}
```

## 4. Component Registry (`design`)
| ตาราง | คอลัมน์หลัก |
|---|---|
| components | id, key (`core.text_input`), category, owner |
| component_versions | id, component_id, semver, manifest jsonb (ดู COMPONENT_SPEC §2), bundle_uri, bundle_sha256, status (`registered`,`validated`,`sandbox_tested`,`in_review`,`approved`,`published`,`deprecated`,`retired`), published_at |

## 5. Runtime (`runtime`)
| ตาราง | คอลัมน์หลัก | หมายเหตุ |
|---|---|---|
| instances | id, release_id, workflow_artifact_id, business_key, title, status, started_by, parent_instance_id, parent_token_id, priority, due_at, completed_at, row_version | Trigger: release ต้อง Published (ต่อยอด `WF002`) |
| tokens | id, instance_id, node_id, status (`active`,`waiting`,`consumed`,`cancelled`), branch_key, loop_count, created_at | Parallel/Join |
| instance_data | instance_id, namespace (node/branch), schema_version_id, data jsonb, row_version | ข้อมูลธุรกิจ |
| instance_data_history | id, instance_id, namespace, before jsonb, after jsonb, changed_by, task_id, changed_at | Data Versioning (FR-DM-08) |
| data_lineage | instance_id, field_path, source_type (node/connector/manual/ai), source_ref, release_id, at | FR-DM-07 |
| tasks | id, instance_id, token_id, node_id, status, assignee_user_id, candidate_team_id, priority, due_at, sla_state (`ok`,`warning`,`breached`), claimed_at, submitted_at, row_version | Partial Unique: 1 active task ต่อ (instance, token) |
| task_comments / task_attachments | task_id, author, body / file_id | |
| timers | id, instance_id, token_id, kind (`sla_warn`,`sla_breach`,`wait`,`boundary_timeout`), due_at, status | Durable Timer |
| jobs (หรือ ใช้ตารางของ pg-boss/Graphile Worker) | id, kind, payload, idempotency_key, status, attempts, next_run_at, last_error | Outbox |
| execution_events | id bigserial, instance_id, token_id, task_id, type, actor_type, actor_id, data jsonb, at | Append-only |
| idempotency_keys | key, scope, request_hash, response jsonb, created_at | จาก Prototype |
| incidents | id, instance_id, job_id, node_id, error_class, message, status (`open`,`resolved`), resolution, resolved_by | FR-EXC |
| migrations | id, instance_id, from_release_id, to_release_id, plan jsonb, approved_by, executed_at | FR-VER-07 |
| files | id, storage_key, filename, mime, size, sha256, scan_status, classification, version_of, uploaded_by | Document Versioning |
| annotations | id, file_id, page, layer jsonb, author, version | ไม่แก้ไฟล์ต้นฉบับ |
| report_projections | instance_id, workflow_key, field_1..n หรือ jsonb + GIN index ต่อ Workflow | C5/FR-DM-11 |

## 6. Integration (`integration`)
| ตาราง | คอลัมน์หลัก |
|---|---|
| connectors | id, artifact_version_id, base_url, auth_type, environment (`dev`,`test`,`prod`), secret_ref |
| secrets | id, name, environment, ciphertext, dek_wrapped, kek_ref, rotated_at, expires_at — ไม่มี API อ่านค่า Plaintext ไปยัง Client |
| egress_allowlist | host, port, environment, approved_by |
| integration_calls | id, instance_id, connector_id, operation, status, http_status, duration_ms, attempt, request_redacted jsonb, response_redacted jsonb, at |
| webhook_endpoints / webhook_deliveries | id, connector_id, path, hmac_secret_ref / id, endpoint_id, nonce, received_at, status |
| mock_fixtures | id, connector_id, matcher jsonb, response jsonb, delay_ms, error |

## 7. AI (`design`)
| ตาราง | คอลัมน์หลัก |
|---|---|
| ai_sessions | id, user_id, purpose, target_artifact_id, provider, model, status |
| ai_messages | id, session_id, role, content_redacted, tokens_in, tokens_out, cost |
| ai_proposals | id, session_id, change_set jsonb, validation jsonb, accepted_ops jsonb, accepted_by |
| ai_budgets | org_unit_id, period, limit, used |

## 8. Audit (`audit`)
| ตาราง | คอลัมน์หลัก |
|---|---|
| audit_log | id bigserial, at, actor_type, actor_id, action, resource_type, resource_id, org_unit_id, ip, details jsonb, prev_hash, hash | Append-only + Hash Chain |

## 9. Index และ Performance (เบื้องต้น)
- `tasks (assignee_user_id, status)`, `tasks (candidate_team_id, status)`, `tasks (due_at) WHERE status in active`
- `timers (due_at) WHERE status='pending'`, `jobs (status, next_run_at)` + `FOR UPDATE SKIP LOCKED`
- `execution_events (instance_id, id)`; Partition `execution_events`, `audit_log`, `integration_calls` รายเดือน
- GIN บน `instance_data.data` เฉพาะ Workflow ที่ต้องค้น; ใช้ Projection เป็นหลัก

## 10. Migration Strategy
- ใช้ไฟล์ SQL เรียงเลข (เหมือน `db/migrations/001_core.sql` ใน Prototype) + ตรวจใน CI
- Prototype Schema (`workflows`, `workflow_versions`, `workflow_instances`, `tasks`, `events`, `idempotency_keys`) จะถูกแทนที่ด้วย Schema ข้างต้น ยังไม่มีข้อมูลจริงจึงไม่ต้อง Migrate ข้อมูล
- Expand → Migrate → Contract สำหรับการเปลี่ยน Schema หลังขึ้น Production

## 11. ประเด็นรอตัดสินใจ
D09 (Tenant Model: คอลัมน์ `org_unit_id` vs Schema ต่อหน่วยงาน) · D10 (Retention → Partition/Archive Policy) · Field Encryption ใช้กับ Classification ใด · ใช้ตาราง Queue ของ Library หรือสร้างเอง
