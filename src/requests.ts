// การสร้างคำขอรับบริการ (ใช้ทั้งการยื่นเองผ่านเว็บ และเจ้าหน้าที่บันทึกแทนเมื่อได้รับคำสั่งด้วยวาจา)
import { screenRequest, type KbDoc } from "./ai.ts";
import { getSettings, HttpError, int, str } from "./http.ts";
import { SPEED_CLASSES, TASK_TYPES, type ScreenInput, type ScreenResult, type SpeedClass } from "./rules.ts";
import { DIVISIONS, OTHER_CODES, SOPS } from "./sop.ts";
import { unitOf } from "./kb-structure.ts";
import { bkkDate, bkkLocalToIso, nowIso } from "./util.ts";

export interface AiEnv { ANTHROPIC_API_KEY?: string; CLAUDE_MODEL?: string; ANTHROPIC_BASE_URL?: string }
export interface Requester { id: number; full_name: string; position: string; department_id: number; department_name: string; phone: string }

export const REQUEST_CHANNELS = ["web", "verbal", "phone", "line", "walk_in"] as const;
export type RequestChannel = (typeof REQUEST_CHANNELS)[number];

export const REQUEST_SELECT = `SELECT rq.*, p.full_name AS requester_name, p.position AS requester_position, p.phone AS requester_phone,
  dr.name AS requester_department, df.name AS for_department, u.display_name AS decision_by_name, a.display_name AS assigned_name,
  rb.display_name AS recorded_by_name
  FROM requests rq JOIN requesters p ON p.id=rq.requester_id
  LEFT JOIN departments dr ON dr.id=rq.requester_department_id
  LEFT JOIN departments df ON df.id=rq.for_department_id
  LEFT JOIN staff_users u ON u.id=rq.decision_by
  LEFT JOIN staff_users a ON a.id=rq.assigned_to
  LEFT JOIN staff_users rb ON rb.id=rq.recorded_by`;

export async function logEvent(db: D1Database, requestId: number, actor: string, action: string, note?: string) {
  await db.prepare("INSERT INTO request_events (request_id, actor, action, note) VALUES (?,?,?,?)").bind(requestId, actor, action, note ?? null).run();
}

export async function activeKb(db: D1Database): Promise<KbDoc[]> {
  const { results } = await db.prepare("SELECT title, category, content FROM kb_docs WHERE active=1 ORDER BY id").all<KbDoc>();
  return results;
}

/** ชั้นความเร็ว "ด่วนที่สุด" ต้องมีหนังสือ/คำสั่งอ้างอิง (กันการอ้างความด่วนโดยไม่มีที่มา) */
export function checkUrgentRef(speed: SpeedClass, refDocNo: string): string | null {
  if (speed !== "most_urgent") return null;
  if (refDocNo.replace(/\s/g, "").length < 3)
    return "คำขอชั้นความเร็ว \"ด่วนที่สุด\" ต้องระบุเลขที่หนังสือหรือคำสั่งที่อ้างอิง (เช่น ที่ ศธ 04xxx/ว1234) เพื่อเป็นหลักฐานความเร่งด่วน";
  return null;
}

/**
 * ผู้รับผิดชอบ 2 ชั้น: (1) ตามคู่มือ SOP → ฝ่าย (2) ตาม "งาน" ในคำสั่งโครงสร้างปี 2569 จากเนื้อหาคำขอ
 * ผู้รับผิดชอบกำหนดที่หน้าตั้งค่า บรรทัดละ "เลขฝ่าย=ชื่อ" หรือ "ชื่องาน=ชื่อ" (เช่น งานไฟฟ้าและแสงสว่าง=ครู ก.)
 */
export function routeOf(sopCode: string | null | undefined, divisionOwners = "", text = "") {
  const owners: Record<string, string> = Object.fromEntries(divisionOwners.split(/\n/)
    .map((l) => { const i = l.indexOf("="); return i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1).trim()] : []; })
    .filter((x) => x.length === 2 && x[0] && x[1]));
  const u = sopCode && !SOPS.some((s) => s.code === sopCode) ? null : unitOf(text);
  const unit = u ? { unit: u.unit, unit_sub: u.sub, unit_person: owners[u.sub] ?? owners[u.unit] ?? "" } : { unit: "", unit_sub: "", unit_person: "" };
  const sop = SOPS.find((s) => s.code === sopCode);
  if (!sop) {
    const other = sopCode ? OTHER_CODES[sopCode] : undefined;
    return { division: null as number | null, division_name: other ?? "", person: unit.unit_person, sop_title: "", form: "", ...unit };
  }
  return { division: sop.division, division_name: `ฝ่ายที่ ${sop.division} ${DIVISIONS[sop.division]}`, person: owners[String(sop.division)] || unit.unit_person, sop_title: sop.title, form: sop.form ?? "", ...unit };
}

/** ตรวจและเตรียมข้อมูลคำขอ (ใช้ร่วมกับการวิเคราะห์ล่วงหน้าโดยไม่บันทึก) */
export async function prepareRequest(db: D1Database, who: Requester, b: Record<string, unknown>) {
  const title = str(b.title, 200);
  const detail = str(b.detail, 3000);
  const task_type = str(b.task_type, 40);
  const for_department_id = int(b.for_department_id) ?? who.department_id;
  const due_at = bkkLocalToIso(str(b.due_at, 20));
  if (!title || !TASK_TYPES.some((t) => t.key === task_type) || !for_department_id || !due_at)
    throw new HttpError(400, "กรุณากรอกข้อมูลที่มีเครื่องหมาย * ให้ครบถ้วน ได้แก่ ประเภทงาน เรื่อง และกำหนดวันเวลาที่ต้องการรับงาน");
  const speed_class = (SPEED_CLASSES.some((s) => s.key === b.speed_class) ? b.speed_class : "normal") as SpeedClass;
  const ref_doc_no = str(b.ref_doc_no, 80);
  const refErr = checkUrgentRef(speed_class, ref_doc_no);
  if (refErr) throw new HttpError(400, refErr);
  const ordered_at = nowIso();
  const lead_hours = (Date.parse(due_at) - Date.parse(ordered_at)) / 3_600_000;
  if (lead_hours < 0) throw new HttpError(400, "กำหนดวันเวลาที่ต้องการรับงานต้องเป็นเวลาภายหลังการยื่นคำขอ");
  const settings = await getSettings(db);
  const minLead = Number(settings.min_lead_hours ?? 24);
  const forDept = await db.prepare("SELECT name FROM departments WHERE id=?").bind(for_department_id).first<{ name: string }>();
  if (!forDept) throw new HttpError(400, "ไม่พบกลุ่มงานที่ระบุ");
  const ordered_by = str(b.ordered_by, 120);
  const quantity_unit = str(b.quantity_unit, 30);
  const quantity = int(b.quantity);
  const input: ScreenInput = {
    title, detail: ref_doc_no ? `${detail}\n(อ้างอิงหนังสือ ${ref_doc_no})` : detail, taskType: task_type, quantity, quantityUnit: quantity_unit,
    speedClass: speed_class, orderedBy: ordered_by, forDepartment: forDept.name,
    requesterDepartment: who.department_name ?? "", requesterPosition: who.position ?? "",
    leadHours: lead_hours, minLeadHours: minLead,
    dueAtText: new Date(Date.parse(due_at) + 7 * 3600_000).toISOString().slice(0, 16).replace("T", " ") + " น.",
  };
  return { title, detail, task_type, for_department_id, due_at, speed_class, ref_doc_no, ordered_at, lead_hours, settings, minLead, ordered_by, quantity_unit, quantity, input, b };
}

export async function screen(db: D1Database, env: AiEnv, input: ScreenInput): Promise<ScreenResult & { error?: string }> {
  return screenRequest(input, await activeKb(db), env.ANTHROPIC_API_KEY, env.CLAUDE_MODEL || "claude-opus-5-5", env.ANTHROPIC_BASE_URL);
}

export async function createRequest(
  db: D1Database, env: AiEnv, who: Requester, b: Record<string, unknown>,
  opts: { channel?: RequestChannel; recordedBy?: number | null; actor?: string; requireCertified?: boolean } = {},
) {
  const r = await prepareRequest(db, who, b);
  if (opts.requireCertified !== false && b.certified !== true && b.certified !== "on" && b.certified !== "1")
    throw new HttpError(400, "กรุณาให้คำรับรองว่าข้อมูลถูกต้องและเป็นงานในหน้าที่ราชการก่อนยื่นคำขอ");
  const ai = await screen(db, env, r.input);
  const is_rush = r.lead_hours < r.minLead ? 1 : 0;
  const needs_head =
    (ai.relevance === "out_of_scope" && r.settings.require_head_for_out_of_scope !== "0") ||
    // งานในขอบข่ายที่ด่วนจริง (เช่น หนังสือด่วนที่สุดจากต้นสังกัด) เจ้าหน้าที่ทำได้ทันที ไม่ต้องรออนุมัติ
    (is_rush === 1 && ai.relevance !== "in_scope" && r.settings.require_head_for_rush !== "0") ? 1 : 0;

  const yearBE = Number(bkkDate().slice(0, 4)) + 543;
  let id: number | undefined;
  const channel = opts.channel ?? "web";
  // ออกเลขที่คำขอ (เลขสูงสุดของปี + 1) ภายในคำสั่ง INSERT เดียว จึงไม่ซ้ำแม้ยื่นพร้อมกันหลายคน
  const prefix = `GA${yearBE}-`;
  for (let attempt = 0; attempt < 3 && id === undefined; attempt++) {
    try {
      const res = await db
        .prepare(`INSERT INTO requests (code, requester_id, requester_department_id, for_department_id, task_type, title, detail, quantity, doc_link,
                  ordered_at, due_at, lead_hours, is_rush, ai_relevance, ai_relevance_score, ai_priority, ai_category, ai_reason, ai_references,
                  ai_suggested_owner, ai_est_minutes, ai_advice, ai_source, needs_head_approval, speed_class, ordered_by, quantity_unit, certified, ai_sop_code, ai_sla_level,
                  channel, ref_doc_no, ref_doc_date, recorded_by)
                  VALUES ((SELECT ?1 || printf('%04d', COALESCE(MAX(CAST(substr(code, ?2) AS INTEGER)), 0) + 1) FROM requests WHERE code LIKE ?1 || '%'),
                  ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
        .bind(prefix, prefix.length + 1, who.id, who.department_id, r.for_department_id, r.task_type, r.title, r.detail, r.quantity, str(b.doc_link, 500),
          r.ordered_at, r.due_at, r.lead_hours, is_rush, ai.relevance, ai.relevance_score, ai.priority, ai.category, ai.reason,
          JSON.stringify(ai.references), ai.suggested_owner, ai.est_minutes, ai.advice, ai.source, needs_head, r.speed_class,
          r.ordered_by || null, r.quantity_unit || null, channel === "web" ? 1 : 0, ai.sop_code, ai.sla_level,
          channel, r.ref_doc_no || null, /^\d{4}-\d{2}-\d{2}$/.test(str(b.ref_doc_date, 10)) ? str(b.ref_doc_date, 10) : null, opts.recordedBy ?? null)
        .first<{ id: number }>();
      id = res?.id;
    } catch (e) {
      if (!String(e).includes("UNIQUE")) throw e;
    }
  }
  if (id === undefined) throw new HttpError(500, "ไม่สามารถออกเลขที่คำขอได้ กรุณาดำเนินการใหม่อีกครั้ง");
  const how = channel === "web" ? "" : `รับคำสั่งทาง${channel === "verbal" ? "วาจา" : channel === "phone" ? "โทรศัพท์" : channel === "line" ? " LINE" : "การมาติดต่อด้วยตนเอง"} บันทึกแทนโดยเจ้าหน้าที่ · `;
  await logEvent(db, id, opts.actor ?? who.full_name, "submitted", how + (ai.error ? `คัดกรองด้วยกฎสำรอง (${ai.error})` : `คัดกรองโดย ${ai.source}`));
  const row = await db.prepare(`${REQUEST_SELECT} WHERE rq.id=?`).bind(id).first<Record<string, any>>();
  return { ...row!, route: routeOf(row!.ai_sop_code, r.settings.division_owners, `${row!.title}\n${row!.detail ?? ""}`) };
}
