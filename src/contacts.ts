// ทะเบียนการติดต่อประสานงานรายวัน + บันทึกคำสั่งด้วยวาจา + สถิติการใช้งานระบบ (หลังบ้าน)
// หลักการ: เจ้าหน้าที่ "ไม่ปฏิเสธ" คำสั่งด้วยวาจา แต่บันทึกแทนทันที ผู้สั่งได้เลขที่คำขอไว้ติดตาม
import { body, HttpError, int, json, requireStaff, str } from "./http.ts";
import { createRequest, type AiEnv, type RequestChannel } from "./requests.ts";
import { bkkDate, bkkLocalToIso, bkkMidnight, nowIso, randomToken } from "./util.ts";

export const CONTACT_CHANNELS = [
  { key: "walk_in", label: "มาติดต่อด้วยตนเอง", icon: "🚶" },
  { key: "verbal", label: "สั่งงานด้วยวาจา", icon: "🗣️" },
  { key: "phone", label: "โทรศัพท์", icon: "📞" },
  { key: "line", label: "LINE / ข้อความ", icon: "💬" },
  { key: "meeting", label: "สั่งการในที่ประชุม", icon: "👥" },
  { key: "other", label: "อื่น ๆ", icon: "•" },
] as const;
const CONTACT_KEYS = CONTACT_CHANNELS.map((c) => c.key) as string[];

/** เหตุการณ์ใช้งานที่ยอมรับ (ไม่รับข้อความอิสระ เพื่อไม่ให้มีข้อมูลส่วนบุคคลปน) */
export const USAGE_EVENTS = new Set([
  "page_view", "form_open", "form_step", "form_submit", "form_error", "form_abandon", "register_done", "why_open",
  "precheck_click", "ai_prompt_open", "ai_prompt_copy", "ai_open_chatgpt", "ai_open_gemini", "ai_open_claude",
  "track_open", "share_copy", "paste_parse", "import_done", "export_csv", "contact_log", "print", "file_upload",
]);

export async function recordUsage(db: D1Database, b: Record<string, unknown>) {
  const event = str(b.event, 30);
  const page = str(b.page, 20);
  if (!USAGE_EVENTS.has(event) || !/^[a-z-]{1,20}$/.test(page)) return;
  const device = ["mobile", "tablet", "desktop"].includes(String(b.device)) ? String(b.device) : null;
  const ms = int(b.ms);
  const meta = str(b.meta, 60).replace(/[^\w\-.:ก-๙ ]/g, "");
  await db.prepare("INSERT INTO usage_events (sid, page, event, device, ms, meta) VALUES (?,?,?,?,?,?)")
    .bind(str(b.sid, 24).replace(/[^\w]/g, "") || null, page, event, device, ms !== null && ms >= 0 && ms < 86_400_000 ? ms : null, meta || null).run();
  // เก็บสถิติไม่เกิน 400 วัน
  if (Math.random() < 0.01) await db.prepare("DELETE FROM usage_events WHERE at < ?").bind(new Date(Date.now() - 400 * 86400_000).toISOString()).run();
}

function dayRange(date: string) {
  const from = bkkMidnight(date);
  return [from.toISOString(), new Date(from.getTime() + 86400_000).toISOString()];
}

interface DayItem { kind: string; at: string; who: string; unit: string; unit_key: string; title: string; channel: string; ref: string; status?: string; id: number }

export async function buildDaily(db: D1Database, date: string) {
  const [from, to] = dayRange(date);
  const [rq, ct, li, lo] = await Promise.all([
    db.prepare(`SELECT rq.id, rq.code, rq.ordered_at AS at, rq.title, rq.status, rq.channel, p.full_name AS who, d.name AS unit, rq.requester_department_id AS dept
      FROM requests rq JOIN requesters p ON p.id=rq.requester_id LEFT JOIN departments d ON d.id=rq.requester_department_id
      WHERE rq.ordered_at >= ? AND rq.ordered_at < ?`).bind(from, to).all<Record<string, any>>(),
    db.prepare(`SELECT c.*, d.name AS unit, r.code AS request_code, u.display_name AS recorded_by_name FROM contacts c
      LEFT JOIN departments d ON d.id=c.department_id LEFT JOIN requests r ON r.id=c.request_id LEFT JOIN staff_users u ON u.id=c.recorded_by
      WHERE c.at >= ? AND c.at < ?`).bind(from, to).all<Record<string, any>>(),
    db.prepare(`SELECT id, reg_no, year_be, received_at AS at, from_org, subject, secrecy, status FROM letters
      WHERE direction='in' AND status<>'cancelled' AND received_at >= ? AND received_at < ?`).bind(from, to).all<Record<string, any>>(),
    db.prepare(`SELECT id, reg_no, year_be, registered_at AS at, to_org, subject, secrecy, status FROM letters
      WHERE direction='out' AND status<>'cancelled' AND registered_at >= ? AND registered_at < ?`).bind(from, to).all<Record<string, any>>(),
  ]);
  const linked = new Set(ct.results.map((c) => c.request_id).filter(Boolean));
  const subj = (l: Record<string, any>) => (l.secrecy === "normal" || l.secrecy === "top_secret" ? l.subject : "🔒 หนังสือลับ");
  const items: DayItem[] = [
    ...rq.results.filter((r) => !linked.has(r.id)).map((r) => ({
      kind: "request", at: r.at, who: r.who, unit: r.unit ?? "-", unit_key: `d${r.dept ?? 0}`, title: r.title,
      channel: r.channel ?? "web", ref: r.code, status: r.status, id: r.id,
    })),
    ...ct.results.map((c) => ({
      kind: "contact", at: c.at, who: c.person, unit: c.unit ?? c.org_text ?? "บุคคลภายนอก", unit_key: c.department_id ? `d${c.department_id}` : `x${c.org_text ?? ""}`,
      title: c.purpose, channel: c.channel, ref: c.request_code ?? "", status: c.outcome ?? "", id: c.id,
    })),
    ...li.results.map((l) => ({
      kind: "letter_in", at: l.at, who: l.from_org ?? "-", unit: l.from_org ?? "-", unit_key: `x${l.from_org ?? ""}`, title: subj(l),
      channel: "letter_in", ref: `รับ ${l.reg_no}/${l.year_be}`, status: l.status, id: l.id,
    })),
    ...lo.results.map((l) => ({
      kind: "letter_out", at: l.at, who: l.to_org ?? "-", unit: l.to_org ?? "-", unit_key: `x${l.to_org ?? ""}`, title: subj(l),
      channel: "letter_out", ref: `ส่ง ${l.reg_no}/${l.year_be}`, status: l.status, id: l.id,
    })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const groups = new Map<string, { unit: string; internal: boolean; total: number; by: Record<string, number>; people: Set<string> }>();
  const totals: Record<string, number> = {};
  for (const it of items) {
    const g = groups.get(it.unit_key) ?? { unit: it.unit, internal: it.unit_key.startsWith("d"), total: 0, by: {}, people: new Set<string>() };
    g.total++; g.by[it.channel] = (g.by[it.channel] ?? 0) + 1; g.people.add(it.who);
    groups.set(it.unit_key, g);
    totals[it.channel] = (totals[it.channel] ?? 0) + 1;
  }
  const hours = Array.from({ length: 24 }, () => 0);
  for (const it of items) hours[new Date(Date.parse(it.at) + 7 * 3600_000).getUTCHours()]++;
  return {
    date,
    total: items.length,
    people: new Set(items.map((i) => i.who)).size,
    totals,
    hours,
    groups: [...groups.values()].map((g) => ({ ...g, people: g.people.size })).sort((a, b) => b.total - a.total),
    items,
  };
}

async function findOrCreateRequester(db: D1Database, name: string, deptId: number, position: string) {
  const ex = await db.prepare(`SELECT p.*, d.name AS department_name FROM requesters p LEFT JOIN departments d ON d.id=p.department_id
    WHERE p.full_name=? AND p.department_id=? ORDER BY p.id DESC LIMIT 1`).bind(name, deptId).first<any>();
  if (ex) return ex;
  await db.prepare("INSERT INTO requesters (token, full_name, position, department_id) VALUES (?,?,?,?)").bind(randomToken(), name, position || null, deptId).run();
  return db.prepare(`SELECT p.*, d.name AS department_name FROM requesters p LEFT JOIN departments d ON d.id=p.department_id
    WHERE p.full_name=? AND p.department_id=? ORDER BY p.id DESC LIMIT 1`).bind(name, deptId).first<any>();
}

export async function handleContacts(req: Request, env: AiEnv & { DB: D1Database }, url: URL, p: string): Promise<Response | null> {
  const db = env.DB;
  const method = req.method;

  if (p === "/api/contacts/daily" && method === "GET") {
    await requireStaff(req, db);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("date") ?? "") ? url.searchParams.get("date")! : bkkDate();
    return json(await buildDaily(db, date));
  }

  // บันทึกการติดต่อ / คำสั่งด้วยวาจา (เลือกสร้างเป็นคำขอให้ทันที)
  if (p === "/api/contacts" && method === "POST") {
    const u = await requireStaff(req, db);
    const b = await body(req);
    const channel = CONTACT_KEYS.includes(String(b.channel)) ? String(b.channel) : "walk_in";
    const person = str(b.person, 120);
    const purpose = str(b.purpose, 500);
    const deptId = int(b.department_id);
    if (person.length < 2 || purpose.length < 3) throw new HttpError(400, "กรุณาระบุชื่อผู้ติดต่อและเรื่องที่ติดต่อ");
    let at = nowIso();
    if (b.at) {
      const iso = bkkLocalToIso(str(b.at, 20));
      if (!iso || Date.parse(iso) > Date.now() + 5 * 60_000) throw new HttpError(400, "วันเวลาที่ติดต่อไม่ถูกต้อง");
      at = iso;
    }
    let request: Record<string, any> | null = null;
    if (b.create_request === true) {
      if (!deptId) throw new HttpError(400, "การบันทึกเป็นคำขอ ต้องระบุกลุ่มงานของผู้สั่งงาน");
      const who = await findOrCreateRequester(db, person, deptId, str(b.position, 120));
      const rqb = (b.request ?? {}) as Record<string, unknown>;
      const rch: RequestChannel = channel === "phone" || channel === "line" || channel === "walk_in" ? channel : "verbal";
      request = await createRequest(db, env, who, { ...rqb, title: str(rqb.title, 200) || purpose.slice(0, 200) },
        { channel: rch, recordedBy: u.id, actor: u.display_name, requireCertified: false });
    }
    const r = await db.prepare(`INSERT INTO contacts (at, channel, person, department_id, org_text, purpose, outcome, minutes, request_id, recorded_by)
      VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING id`).bind(at, channel, person, deptId, str(b.org_text, 200) || null, purpose,
      str(b.outcome, 500) || null, int(b.minutes), request?.id ?? null, u.id).first<{ id: number }>();
    return json({ id: r?.id, request }, 201);
  }

  const m = /^\/api\/contacts\/(\d+)$/.exec(p);
  if (m && method === "DELETE") {
    const u = await requireStaff(req, db);
    // ลบได้เฉพาะรายการที่ยังไม่ผูกกับคำขอ และเป็นผู้บันทึกเองหรือหัวหน้า/ผู้ดูแล
    const res = await db.prepare(`DELETE FROM contacts WHERE id=? AND request_id IS NULL AND (recorded_by=? OR ?)`)
      .bind(Number(m[1]), u.id, u.role !== "staff" ? 1 : 0).run();
    if (!res.meta.changes) throw new HttpError(409, "ลบไม่ได้: รายการนี้ผูกกับคำขอแล้ว หรือท่านไม่ใช่ผู้บันทึก");
    return json({ ok: true });
  }

  // ---------- สถิติการใช้งาน (หลังบ้าน) ----------
  if (p === "/api/usage" && method === "GET") {
    await requireStaff(req, db, ["head", "admin"]);
    const days = Math.min(365, Math.max(7, int(url.searchParams.get("days")) ?? 30));
    const since = new Date(Date.now() - days * 86400_000).toISOString();
    const q = (sql: string) => db.prepare(sql).bind(since).all<Record<string, any>>().then((r) => r.results);
    const [byEvent, byPage, byDevice, perDay, formTime, channels, sources] = await Promise.all([
      q("SELECT event, COUNT(*) AS n, COUNT(DISTINCT sid) AS sessions FROM usage_events WHERE at >= ? GROUP BY event ORDER BY n DESC"),
      q("SELECT page, COUNT(*) AS n, COUNT(DISTINCT sid) AS sessions FROM usage_events WHERE at >= ? AND event='page_view' GROUP BY page ORDER BY n DESC"),
      q("SELECT COALESCE(device,'unknown') AS device, COUNT(DISTINCT sid) AS sessions FROM usage_events WHERE at >= ? GROUP BY device ORDER BY sessions DESC"),
      q("SELECT substr(datetime(at,'+7 hours'),1,10) AS day, COUNT(DISTINCT sid) AS sessions, SUM(event='form_submit') AS submits FROM usage_events WHERE at >= ? GROUP BY day ORDER BY day"),
      q("SELECT ms FROM usage_events WHERE at >= ? AND event='form_submit' AND ms IS NOT NULL ORDER BY ms"),
      q("SELECT channel, COUNT(*) AS n FROM requests WHERE ordered_at >= ? GROUP BY channel ORDER BY n DESC"),
      q("SELECT ai_source AS source, COUNT(*) AS n FROM requests WHERE ordered_at >= ? GROUP BY ai_source"),
    ]);
    const ev = (k: string) => Number(byEvent.find((e) => e.event === k)?.sessions ?? 0);
    const median = formTime.length ? formTime[Math.floor(formTime.length / 2)].ms : null;
    return json({
      days, by_event: byEvent, by_page: byPage, by_device: byDevice, per_day: perDay, request_channels: channels, ai_sources: sources,
      funnel: { open: ev("form_open"), submit: ev("form_submit"), abandon: ev("form_abandon"), error: ev("form_error") },
      median_fill_ms: median,
    });
  }
  if (p === "/api/usage.csv" && method === "GET") {
    await requireStaff(req, db, ["head", "admin"]);
    const { results } = await db.prepare("SELECT at, sid, page, event, device, ms, meta FROM usage_events ORDER BY id DESC LIMIT 50000").all<Record<string, any>>();
    const cols = ["at", "sid", "page", "event", "device", "ms", "meta"];
    const csv = "﻿" + [cols.join(","), ...results.map((r) => cols.map((c) => String(r[c] ?? "").replace(/[",\n]/g, " ")).join(","))].join("\n");
    return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="usage-${bkkDate()}.csv"` } });
  }
  return null;
}
