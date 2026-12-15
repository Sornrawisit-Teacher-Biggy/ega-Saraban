// ระบบคัดกรองคำขอใช้งานเจ้าหน้าที่กลุ่มบริหารทั่วไป — Cloudflare Worker + D1
import { screenRequest, type KbDoc } from "./ai.ts";
import { DEFAULT_KB } from "./kb-default.ts";
import { ensureSchema } from "./migrate.ts";
import { buildReport } from "./reports.ts";
import { buildDashboard } from "./dashboard.ts";
import { SPEED_CLASSES, TASK_TYPES, type ScreenInput, type SpeedClass } from "./rules.ts";
import { bkkDate, bkkLocalToIso, bkkMidnight, hashPin, nowIso, randomToken, timingSafeEqual, type Period } from "./util.ts";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ANTHROPIC_API_KEY?: string;
  CLAUDE_MODEL?: string;
  ANTHROPIC_BASE_URL?: string; // ไม่บังคับ เช่น Cloudflare AI Gateway
  ADMIN_PASSWORD?: string; // secret: รหัสผ่านบัญชี "admin" (เจ้าหน้าที่สำนักงาน) สร้างอัตโนมัติครั้งแรก
  SCHOOL_NAME?: string;
}

type Role = "staff" | "head" | "admin";
interface StaffUser { id: number; username: string; display_name: string; role: Role; daily_capacity_min: number }

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });

async function body<T = Record<string, unknown>>(req: Request): Promise<T> {
  try { return (await req.json()) as T; } catch { throw new HttpError(400, "รูปแบบข้อมูลไม่ถูกต้อง"); }
}

const str = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const int = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && v !== "" && v != null ? Math.round(n) : null; };

async function getSettings(db: D1Database): Promise<Record<string, string>> {
  const { results } = await db.prepare("SELECT key, value FROM settings").all<{ key: string; value: string }>();
  return Object.fromEntries(results.map((r) => [r.key, r.value]));
}

async function currentStaff(req: Request, db: D1Database): Promise<StaffUser | null> {
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.get("cookie") ?? "");
  if (!m) return null;
  return db
    .prepare(`SELECT u.id, u.username, u.display_name, u.role, u.daily_capacity_min FROM sessions s
              JOIN staff_users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at > ? AND u.active=1`)
    .bind(m[1], nowIso())
    .first<StaffUser>();
}

async function requireStaff(req: Request, db: D1Database, roles: Role[] = ["staff", "head", "admin"]): Promise<StaffUser> {
  const u = await currentStaff(req, db);
  if (!u) throw new HttpError(401, "กรุณาเข้าสู่ระบบ");
  if (!roles.includes(u.role)) throw new HttpError(403, "ท่านไม่มีสิทธิ์ดำเนินการในส่วนนี้");
  return u;
}

async function requireRequester(req: Request, db: D1Database) {
  const token = req.headers.get("x-requester-token") ?? "";
  if (!token) throw new HttpError(401, "กรุณาลงทะเบียนผู้ยื่นคำขอก่อนยื่นคำขอ");
  const r = await db
    .prepare(`SELECT p.*, d.name AS department_name FROM requesters p LEFT JOIN departments d ON d.id=p.department_id WHERE p.token=?`)
    .bind(token)
    .first<{ id: number; full_name: string; position: string; department_id: number; department_name: string; phone: string }>();
  if (!r) throw new HttpError(401, "ไม่พบข้อมูลผู้ยื่นคำขอ กรุณาลงทะเบียนใหม่อีกครั้ง");
  return r;
}

async function logEvent(db: D1Database, requestId: number, actor: string, action: string, note?: string) {
  await db.prepare("INSERT INTO request_events (request_id, actor, action, note) VALUES (?,?,?,?)").bind(requestId, actor, action, note ?? null).run();
}

async function activeKb(db: D1Database): Promise<KbDoc[]> {
  const { results } = await db.prepare("SELECT title, category, content FROM kb_docs WHERE active=1 ORDER BY id").all<KbDoc>();
  return results;
}

async function todayLoad(db: D1Database, userCapacity: number) {
  const start = bkkMidnight(bkkDate()).toISOString();
  const row = await db
    .prepare(`SELECT COALESCE(SUM(ai_est_minutes),0) AS minutes, COUNT(*) AS n FROM requests
              WHERE status IN ('accepted','in_progress') OR (status='done' AND completed_at >= ?)`)
    .bind(start)
    .first<{ minutes: number; n: number }>();
  return { minutes: row?.minutes ?? 0, count: row?.n ?? 0, capacity: userCapacity };
}

const REQUEST_SELECT = `SELECT rq.*, p.full_name AS requester_name, p.position AS requester_position, p.phone AS requester_phone,
  dr.name AS requester_department, df.name AS for_department, u.display_name AS decision_by_name, a.display_name AS assigned_name
  FROM requests rq JOIN requesters p ON p.id=rq.requester_id
  LEFT JOIN departments dr ON dr.id=rq.requester_department_id
  LEFT JOIN departments df ON df.id=rq.for_department_id
  LEFT JOIN staff_users u ON u.id=rq.decision_by
  LEFT JOIN staff_users a ON a.id=rq.assigned_to`;

const DEFAULT_ARCHIVE_URL = "https://drive.google.com/drive/folders/1yzHqxR3NK_3XuRhqibGGm5-kubrVAx8L";

/** ถ้ายังไม่มีผู้ใช้และตั้ง ADMIN_PASSWORD ไว้ สร้างบัญชี admin + ฐานความรู้ตั้งต้นให้อัตโนมัติ */
async function ensureBootstrap(db: D1Database, env: Env): Promise<boolean> {
  const n = await db.prepare("SELECT COUNT(*) AS n FROM staff_users").first<{ n: number }>();
  if ((n?.n ?? 0) > 0) return true;
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 6) return false;
  const salt = randomToken(12);
  try {
    await db.batch([
      db.prepare("INSERT INTO staff_users (username, display_name, role, pin_hash, salt) VALUES ('admin', 'เจ้าหน้าที่สำนักงาน', 'admin', ?, ?)")
        .bind(await hashPin(env.ADMIN_PASSWORD, salt), salt),
      ...DEFAULT_KB.map((d) => db.prepare("INSERT INTO kb_docs (title, category, content) VALUES (?,?,?)").bind(d.title, d.category, d.content)),
    ]);
  } catch (e) {
    if (!String(e).includes("UNIQUE")) throw e; // คำขอพร้อมกันสร้างไปแล้ว
  }
  return true;
}

async function handleApi(req: Request, env: Env, url: URL): Promise<Response> {
  const db = env.DB;
  const p = url.pathname.replace(/\/+$/, "");
  const method = req.method;

  // ---------- สาธารณะ ----------
  if (p === "/api/meta" && method === "GET") {
    const [{ results: departments }, settings, staffCount] = await Promise.all([
      db.prepare("SELECT id, name, is_home FROM departments WHERE active=1 ORDER BY sort_order, id").all(),
      getSettings(db),
      db.prepare("SELECT COUNT(*) AS n FROM staff_users").first<{ n: number }>(),
    ]);
    return json({
      school_name: env.SCHOOL_NAME ?? "",
      departments,
      task_types: TASK_TYPES.map(({ key, label }) => ({ key, label })),
      speed_classes: SPEED_CLASSES,
      min_lead_hours: Number(settings.min_lead_hours ?? 24),
      setup_needed: (staffCount?.n ?? 0) === 0 && !(await ensureBootstrap(db, env)),
      ai_enabled: Boolean(env.ANTHROPIC_API_KEY),
    });
  }

  if (p === "/api/register" && method === "POST") {
    const b = await body(req);
    const full_name = str(b.full_name, 120);
    const department_id = int(b.department_id);
    if (full_name.length < 3 || !department_id) throw new HttpError(400, "กรุณากรอกชื่อ-นามสกุล และเลือกกลุ่มงานที่สังกัดให้ครบถ้วน");
    const token = randomToken();
    await db
      .prepare("INSERT INTO requesters (token, full_name, position, department_id, phone) VALUES (?,?,?,?,?)")
      .bind(token, full_name, str(b.position, 120), department_id, str(b.phone, 20))
      .run();
    return json({ token });
  }

  if (p === "/api/me" && method === "GET") {
    const r = await requireRequester(req, db);
    return json({ full_name: r.full_name, position: r.position, department_id: r.department_id, department_name: r.department_name, phone: r.phone });
  }

  if (p === "/api/requests" && method === "POST") {
    const who = await requireRequester(req, db);
    const b = await body(req);
    const title = str(b.title, 200);
    const detail = str(b.detail, 3000);
    const task_type = str(b.task_type, 40);
    const for_department_id = int(b.for_department_id);
    const due_at = bkkLocalToIso(str(b.due_at, 20));
    if (!title || !TASK_TYPES.some((t) => t.key === task_type) || !for_department_id || !due_at)
      throw new HttpError(400, "กรุณากรอกข้อมูลที่มีเครื่องหมาย * ให้ครบถ้วน ได้แก่ ประเภทงาน เรื่อง กลุ่มงานเจ้าของเรื่อง และกำหนดวันเวลาที่ต้องการรับงาน");
    if (b.certified !== true && b.certified !== "on" && b.certified !== "1")
      throw new HttpError(400, "กรุณาให้คำรับรองว่าข้อมูลถูกต้องและเป็นงานในหน้าที่ราชการก่อนยื่นคำขอ");
    const speed_class = (SPEED_CLASSES.some((s) => s.key === b.speed_class) ? b.speed_class : "normal") as SpeedClass;
    const ordered_by = str(b.ordered_by, 120);
    const quantity_unit = str(b.quantity_unit, 30);
    const ordered_at = nowIso();
    const lead_hours = (Date.parse(due_at) - Date.parse(ordered_at)) / 3_600_000;
    if (lead_hours < 0) throw new HttpError(400, "กำหนดวันเวลาที่ต้องการรับงานต้องเป็นเวลาภายหลังการยื่นคำขอ");

    const settings = await getSettings(db);
    const minLead = Number(settings.min_lead_hours ?? 24);
    const forDept = await db.prepare("SELECT name FROM departments WHERE id=?").bind(for_department_id).first<{ name: string }>();
    if (!forDept) throw new HttpError(400, "ไม่พบกลุ่มงานที่ระบุ");
    const quantity = int(b.quantity);

    const input: ScreenInput = {
      title, detail, taskType: task_type, quantity, quantityUnit: quantity_unit, speedClass: speed_class, orderedBy: ordered_by,
      forDepartment: forDept.name,
      requesterDepartment: who.department_name ?? "",
      requesterPosition: who.position ?? "",
      leadHours: lead_hours, minLeadHours: minLead,
      dueAtText: new Date(Date.parse(due_at) + 7 * 3600_000).toISOString().slice(0, 16).replace("T", " ") + " น.",
    };
    const ai = await screenRequest(input, await activeKb(db), env.ANTHROPIC_API_KEY, env.CLAUDE_MODEL || "claude-opus-5-5", env.ANTHROPIC_BASE_URL);

    const is_rush = lead_hours < minLead ? 1 : 0;
    const needs_head =
      (ai.relevance === "out_of_scope" && settings.require_head_for_out_of_scope !== "0") ||
      // งานในขอบข่ายที่ด่วนจริง (เช่น หนังสือด่วนที่สุดจากต้นสังกัด) เจ้าหน้าที่ทำได้ทันที ไม่ต้องรออนุมัติ
      (is_rush === 1 && ai.relevance !== "in_scope" && settings.require_head_for_rush !== "0") ? 1 : 0;

    const yearBE = Number(bkkDate().slice(0, 4)) + 543;
    const countRow = await db.prepare("SELECT COUNT(*) AS n FROM requests WHERE code LIKE ?").bind(`GA${yearBE}-%`).first<{ n: number }>();
    let seq = (countRow?.n ?? 0) + 1;
    let id: number | undefined;
    for (let attempt = 0; attempt < 5 && id === undefined; attempt++, seq++) {
      const code = `GA${yearBE}-${String(seq).padStart(4, "0")}`;
      try {
        const res = await db
          .prepare(`INSERT INTO requests (code, requester_id, requester_department_id, for_department_id, task_type, title, detail, quantity, doc_link,
                    ordered_at, due_at, lead_hours, is_rush, ai_relevance, ai_relevance_score, ai_priority, ai_category, ai_reason, ai_references,
                    ai_suggested_owner, ai_est_minutes, ai_advice, ai_source, needs_head_approval, speed_class, ordered_by, quantity_unit, certified)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1) RETURNING id`)
          .bind(code, who.id, who.department_id, for_department_id, task_type, title, detail, quantity, str(b.doc_link, 500),
            ordered_at, due_at, lead_hours, is_rush, ai.relevance, ai.relevance_score, ai.priority, ai.category, ai.reason,
            JSON.stringify(ai.references), ai.suggested_owner, ai.est_minutes, ai.advice, ai.source, needs_head, speed_class, ordered_by || null, quantity_unit || null)
          .first<{ id: number }>();
        id = res?.id;
      } catch (e) {
        if (!String(e).includes("UNIQUE")) throw e;
      }
    }
    if (id === undefined) throw new HttpError(500, "ไม่สามารถออกเลขที่คำขอได้ กรุณาดำเนินการใหม่อีกครั้ง");
    await logEvent(db, id, who.full_name, "submitted", ai.error ? `คัดกรองด้วยกฎสำรอง (${ai.error})` : `คัดกรองโดย ${ai.source}`);
    const row = await db.prepare(`${REQUEST_SELECT} WHERE rq.id=?`).bind(id).first();
    return json(row, 201);
  }

  if (p === "/api/my-requests" && method === "GET") {
    const who = await requireRequester(req, db);
    const { results } = await db.prepare(`${REQUEST_SELECT} WHERE rq.requester_id=? ORDER BY rq.id DESC LIMIT 100`).bind(who.id).all();
    return json(results);
  }

  let m = /^\/api\/my-requests\/(\d+)\/cancel$/.exec(p);
  if (m && method === "POST") {
    const who = await requireRequester(req, db);
    const res = await db
      .prepare("UPDATE requests SET status='cancelled', updated_at=? WHERE id=? AND requester_id=? AND status='pending'")
      .bind(nowIso(), Number(m[1]), who.id).run();
    if (!res.meta.changes) throw new HttpError(409, "ยกเลิกได้เฉพาะคำขอที่อยู่ระหว่างรอพิจารณาเท่านั้น");
    await logEvent(db, Number(m[1]), who.full_name, "cancelled");
    return json({ ok: true });
  }

  // ---------- ตั้งค่าครั้งแรก / เข้าสู่ระบบ ----------
  if (p === "/api/setup" && method === "POST") {
    const n = await db.prepare("SELECT COUNT(*) AS n FROM staff_users").first<{ n: number }>();
    if ((n?.n ?? 0) > 0) throw new HttpError(409, "ระบบได้รับการตั้งค่าเรียบร้อยแล้ว");
    const b = await body(req);
    const username = str(b.username, 40).toLowerCase();
    const pin = str(b.pin, 64);
    if (!/^[a-z0-9_.-]{3,40}$/.test(username) || pin.length < 6) throw new HttpError(400, "ชื่อผู้ใช้ต้องเป็นภาษาอังกฤษไม่น้อยกว่า 3 ตัวอักษร และรหัสผ่านไม่น้อยกว่า 6 ตัวอักษร");
    const salt = randomToken(12);
    const stmts = [
      db.prepare("INSERT INTO staff_users (username, display_name, role, pin_hash, salt) VALUES (?,?,?,?,?)")
        .bind(username, str(b.display_name, 120) || username, "admin", await hashPin(pin, salt), salt),
      ...DEFAULT_KB.map((d) => db.prepare("INSERT INTO kb_docs (title, category, content) VALUES (?,?,?)").bind(d.title, d.category, d.content)),
    ];
    await db.batch(stmts);
    return json({ ok: true });
  }

  if (p === "/api/login" && method === "POST") {
    await ensureBootstrap(db, env);
    const b = await body(req);
    const u = await db
      .prepare("SELECT id, pin_hash, salt FROM staff_users WHERE username=? AND active=1")
      .bind((str(b.username, 40) || "admin").toLowerCase())
      .first<{ id: number; pin_hash: string; salt: string }>();
    if (!u || !timingSafeEqual(await hashPin(str(b.pin, 64), u.salt), u.pin_hash)) throw new HttpError(401, "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง");
    const token = randomToken();
    const exp = new Date(Date.now() + 12 * 3600_000).toISOString();
    await db.batch([
      db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(nowIso()),
      db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)").bind(token, u.id, exp),
    ]);
    const secure = url.protocol === "https:" ? "; Secure" : "";
    return json({ ok: true }, 200, { "set-cookie": `sid=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${secure}` });
  }

  if (p === "/api/logout" && method === "POST") {
    const m2 = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.get("cookie") ?? "");
    if (m2) await db.prepare("DELETE FROM sessions WHERE token=?").bind(m2[1]).run();
    return json({ ok: true }, 200, { "set-cookie": "sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0" });
  }

  if (p === "/api/session" && method === "GET") {
    const u = await currentStaff(req, db);
    if (!u) return json({ user: null });
    const archive = await db.prepare("SELECT value FROM settings WHERE key='archive_folder_url'").first<{ value: string }>();
    return json({ user: u, archive_url: archive?.value || DEFAULT_ARCHIVE_URL });
  }

  // ---------- เจ้าหน้าที่ / หัวหน้ากลุ่ม ----------
  if (p === "/api/queue" && method === "GET") {
    const u = await requireStaff(req, db);
    const status = url.searchParams.get("status") ?? "open";
    const filters: Record<string, string> = {
      open: "rq.status IN ('pending','accepted','in_progress')",
      pending: "rq.status='pending'",
      head: "rq.status='pending' AND rq.needs_head_approval=1",
      active: "rq.status IN ('accepted','in_progress')",
      closed: "rq.status IN ('done','rejected','redirected','cancelled')",
      all: "1=1",
    };
    const where = filters[status] ?? filters.open;
    const order = `CASE rq.ai_priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, rq.due_at`;
    const { results } = await db.prepare(`${REQUEST_SELECT} WHERE ${where} ORDER BY ${status === "closed" || status === "all" ? "rq.id DESC" : order} LIMIT 300`).all();
    const settings = await getSettings(db);
    return json({ items: results, load: await todayLoad(db, Number(settings.daily_capacity_min ?? u.daily_capacity_min)) });
  }

  m = /^\/api\/requests\/(\d+)$/.exec(p);
  if (m && method === "GET") {
    await requireStaff(req, db);
    const row = await db.prepare(`${REQUEST_SELECT} WHERE rq.id=?`).bind(Number(m[1])).first();
    if (!row) throw new HttpError(404, "ไม่พบคำขอที่ระบุ");
    const { results: events } = await db.prepare("SELECT * FROM request_events WHERE request_id=? ORDER BY id").bind(Number(m[1])).all();
    return json({ ...row, events });
  }

  m = /^\/api\/requests\/(\d+)\/action$/.exec(p);
  if (m && method === "POST") {
    const u = await requireStaff(req, db);
    const id = Number(m[1]);
    const b = await body(req);
    const action = str(b.action, 20);
    const note = str(b.note, 1000);
    const cur = await db.prepare("SELECT * FROM requests WHERE id=?").bind(id).first<Record<string, unknown>>();
    if (!cur) throw new HttpError(404, "ไม่พบคำขอที่ระบุ");
    const isHead = u.role === "head" || u.role === "admin";
    const now = nowIso();
    const status = cur.status as string;

    const need = (allowed: string[]) => { if (!allowed.includes(status)) throw new HttpError(409, `ไม่สามารถดำเนินการได้ เนื่องจากคำขออยู่ในสถานะ ${status}`); };
    let sql = "";
    let args: unknown[] = [];
    switch (action) {
      case "accept":
        need(["pending"]);
        if (cur.needs_head_approval && !isHead) throw new HttpError(403, "คำขอนี้อยู่นอกขอบข่ายงานหรือยื่นกระชั้นชิด ต้องได้รับอนุมัติจากหัวหน้ากลุ่มบริหารทั่วไปก่อน");
        // เกราะ: งานนอกขอบข่าย/กระชั้นชิด รับได้เมื่อบันทึกว่าใครเป็นผู้อนุมัติ (เก็บเป็นหลักฐาน)
        if (cur.needs_head_approval && !note) throw new HttpError(400, "คำขอนี้อยู่นอกขอบข่ายงานหรือยื่นกระชั้นชิด กรุณาระบุชื่อผู้อนุมัติ (หัวหน้ากลุ่มบริหารทั่วไปหรือผู้บริหาร) ในช่องบันทึกการพิจารณา");
        sql = "UPDATE requests SET status='accepted', decision_by=?, decision_note=?, decided_at=?, assigned_to=COALESCE(?, assigned_to, ?), updated_at=? WHERE id=?";
        args = [u.id, note || null, now, int(b.assigned_to), u.role === "staff" ? u.id : null, now, id];
        break;
      case "reject":
      case "redirect":
        need(["pending", "accepted"]);
        if (!note) throw new HttpError(400, "กรุณาระบุเหตุผล หรือกลุ่มงานที่ควรรับผิดชอบ (ระบบจะแจ้งให้ผู้ยื่นคำขอทราบ)");
        sql = `UPDATE requests SET status=?, decision_by=?, decision_note=?, decided_at=?, updated_at=? WHERE id=?`;
        args = [action === "reject" ? "rejected" : "redirected", u.id, note, now, now, id];
        break;
      case "start":
        need(["accepted"]);
        sql = "UPDATE requests SET status='in_progress', started_at=?, assigned_to=COALESCE(assigned_to, ?), updated_at=? WHERE id=?";
        args = [now, u.id, now, id];
        break;
      case "done":
        need(["accepted", "in_progress"]);
        sql = "UPDATE requests SET status='done', completed_at=?, actual_minutes=?, started_at=COALESCE(started_at, ?), updated_at=? WHERE id=?";
        args = [now, int(b.actual_minutes), now, now, id];
        break;
      case "override":
        // หัวหน้ากลุ่มแก้ผลคัดกรองของ AI ได้ (เก็บประวัติไว้)
        if (!isHead) throw new HttpError(403, "ดำเนินการได้เฉพาะหัวหน้ากลุ่มหรือผู้ดูแลระบบ");
        sql = "UPDATE requests SET ai_relevance=COALESCE(?, ai_relevance), ai_priority=COALESCE(?, ai_priority), ai_est_minutes=COALESCE(?, ai_est_minutes), updated_at=? WHERE id=?";
        args = [str(b.relevance, 20) || null, str(b.priority, 20) || null, int(b.est_minutes), now, id];
        break;
      default:
        throw new HttpError(400, "ไม่พบการดำเนินการที่ระบุ");
    }
    await db.prepare(sql).bind(...args).run();
    await logEvent(db, id, u.display_name, action, note || (action === "override" ? JSON.stringify({ relevance: b.relevance, priority: b.priority, est_minutes: b.est_minutes }) : undefined));
    return json(await db.prepare(`${REQUEST_SELECT} WHERE rq.id=?`).bind(id).first());
  }

  m = /^\/api\/requests\/(\d+)\/rescreen$/.exec(p);
  if (m && method === "POST") {
    await requireStaff(req, db, ["head", "admin"]);
    const id = Number(m[1]);
    const cur = await db.prepare(`${REQUEST_SELECT} WHERE rq.id=?`).bind(id).first<Record<string, any>>();
    if (!cur) throw new HttpError(404, "ไม่พบคำขอที่ระบุ");
    const settings = await getSettings(db);
    const ai = await screenRequest({
      title: cur.title, detail: cur.detail ?? "", taskType: cur.task_type, quantity: cur.quantity,
      quantityUnit: cur.quantity_unit ?? "", speedClass: cur.speed_class, orderedBy: cur.ordered_by ?? "",
      forDepartment: cur.for_department ?? "", requesterDepartment: cur.requester_department ?? "", requesterPosition: cur.requester_position ?? "",
      leadHours: cur.lead_hours, minLeadHours: Number(settings.min_lead_hours ?? 24),
      dueAtText: new Date(Date.parse(cur.due_at) + 7 * 3600_000).toISOString().slice(0, 16).replace("T", " ") + " น.",
    }, await activeKb(db), env.ANTHROPIC_API_KEY, env.CLAUDE_MODEL || "claude-opus-5-5", env.ANTHROPIC_BASE_URL);
    await db.prepare(`UPDATE requests SET ai_relevance=?, ai_relevance_score=?, ai_priority=?, ai_category=?, ai_reason=?, ai_references=?,
        ai_suggested_owner=?, ai_est_minutes=?, ai_advice=?, ai_source=?, updated_at=? WHERE id=?`)
      .bind(ai.relevance, ai.relevance_score, ai.priority, ai.category, ai.reason, JSON.stringify(ai.references), ai.suggested_owner,
        ai.est_minutes, ai.advice, ai.source, nowIso(), id).run();
    await logEvent(db, id, "system", "rescreened", ai.error ?? ai.source);
    return json(await db.prepare(`${REQUEST_SELECT} WHERE rq.id=?`).bind(id).first());
  }

  if (p === "/api/dashboard" && method === "GET") {
    await requireStaff(req, db);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("date") ?? "") ? url.searchParams.get("date")! : bkkDate();
    const days = Math.min(31, Math.max(7, Number(url.searchParams.get("days")) || 14));
    return json(await buildDashboard(db, date, days));
  }

  if (p === "/api/reports" && method === "GET") {
    await requireStaff(req, db);
    const period = (url.searchParams.get("period") ?? "month") as Period;
    if (!["day", "week", "month", "year", "fiscal"].includes(period)) throw new HttpError(400, "รอบรายงานไม่ถูกต้อง");
    const date = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("date") ?? "") ? url.searchParams.get("date")! : bkkDate();
    const settings = await getSettings(db);
    return json(await buildReport(db, period, date, Number(settings.daily_capacity_min ?? 360)));
  }

  if (p === "/api/export.csv" && method === "GET") {
    await requireStaff(req, db);
    const from = url.searchParams.get("from") ?? "2000-01-01";
    const to = url.searchParams.get("to") ?? "2999-01-01";
    const { results } = await db
      .prepare(`${REQUEST_SELECT} WHERE rq.ordered_at >= ? AND rq.ordered_at < ? ORDER BY rq.id`)
      .bind(bkkMidnight(from).toISOString(), bkkMidnight(to).toISOString()).all<Record<string, unknown>>();
    const cols = ["code", "ordered_at", "due_at", "lead_hours", "requester_name", "requester_position", "requester_department", "for_department",
      "task_type", "speed_class", "ordered_by", "title", "detail", "quantity", "quantity_unit", "ai_relevance", "ai_relevance_score", "ai_priority", "ai_category", "ai_reason", "ai_suggested_owner",
      "ai_est_minutes", "ai_source", "is_rush", "needs_head_approval", "status", "decision_by_name", "decision_note", "completed_at", "actual_minutes"];
    const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const csv = "﻿" + [cols.join(","), ...results.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
    return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="requests-${from}-${to}.csv"` } });
  }

  // ---------- ผู้ดูแล: ฐานความรู้ / ผู้ใช้ / ตั้งค่า ----------
  if (p === "/api/kb" && method === "GET") {
    await requireStaff(req, db, ["head", "admin"]);
    const { results } = await db.prepare("SELECT * FROM kb_docs ORDER BY id").all();
    return json(results);
  }
  if (p === "/api/kb" && method === "POST") {
    await requireStaff(req, db, ["head", "admin"]);
    const b = await body(req);
    const title = str(b.title, 200), content = str(b.content, 200_000);
    if (!title || !content) throw new HttpError(400, "กรุณากรอกชื่อเอกสารและเนื้อหา");
    const id = int(b.id);
    if (id) {
      await db.prepare("UPDATE kb_docs SET title=?, category=?, content=?, active=?, updated_at=? WHERE id=?")
        .bind(title, str(b.category, 60) || "คู่มือ", content, b.active === false ? 0 : 1, nowIso(), id).run();
    } else {
      await db.prepare("INSERT INTO kb_docs (title, category, content) VALUES (?,?,?)").bind(title, str(b.category, 60) || "คู่มือ", content).run();
    }
    return json({ ok: true });
  }
  m = /^\/api\/kb\/(\d+)$/.exec(p);
  if (m && method === "DELETE") {
    await requireStaff(req, db, ["head", "admin"]);
    await db.prepare("DELETE FROM kb_docs WHERE id=?").bind(Number(m[1])).run();
    return json({ ok: true });
  }

  if (p === "/api/staff" && method === "GET") {
    await requireStaff(req, db, ["head", "admin"]);
    const { results } = await db.prepare("SELECT id, username, display_name, role, daily_capacity_min, active FROM staff_users ORDER BY id").all();
    return json(results);
  }
  if (p === "/api/staff" && method === "POST") {
    const me = await requireStaff(req, db, ["head", "admin"]);
    const b = await body(req);
    const role = str(b.role, 10) as Role;
    if (!["staff", "head", "admin"].includes(role)) throw new HttpError(400, "บทบาทไม่ถูกต้อง");
    if (role === "admin" && me.role !== "admin") throw new HttpError(403, "การเพิ่มผู้ดูแลระบบ ดำเนินการได้เฉพาะผู้ดูแลระบบเท่านั้น");
    const id = int(b.id);
    const pin = str(b.pin, 64);
    if (id) {
      await db.prepare("UPDATE staff_users SET display_name=?, role=?, daily_capacity_min=?, active=? WHERE id=?")
        .bind(str(b.display_name, 120), role, int(b.daily_capacity_min) ?? 360, b.active === false ? 0 : 1, id).run();
      if (pin) {
        if (pin.length < 6) throw new HttpError(400, "รหัสผ่านต้องมีความยาวไม่น้อยกว่า 6 ตัวอักษร");
        const salt = randomToken(12);
        await db.batch([
          db.prepare("UPDATE staff_users SET pin_hash=?, salt=? WHERE id=?").bind(await hashPin(pin, salt), salt, id),
          db.prepare("DELETE FROM sessions WHERE user_id=?").bind(id),
        ]);
      }
    } else {
      const username = str(b.username, 40).toLowerCase();
      if (!/^[a-z0-9_.-]{3,40}$/.test(username) || pin.length < 6) throw new HttpError(400, "ชื่อผู้ใช้ต้องเป็นภาษาอังกฤษไม่น้อยกว่า 3 ตัวอักษร และรหัสผ่านไม่น้อยกว่า 6 ตัวอักษร");
      const salt = randomToken(12);
      await db.prepare("INSERT INTO staff_users (username, display_name, role, pin_hash, salt, daily_capacity_min) VALUES (?,?,?,?,?,?)")
        .bind(username, str(b.display_name, 120) || username, role, await hashPin(pin, salt), salt, int(b.daily_capacity_min) ?? 360).run();
    }
    return json({ ok: true });
  }

  if (p === "/api/settings" && method === "GET") {
    await requireStaff(req, db, ["head", "admin"]);
    return json(await getSettings(db));
  }
  if (p === "/api/settings" && method === "POST") {
    await requireStaff(req, db, ["head", "admin"]);
    const b = await body(req);
    const allowed = ["min_lead_hours", "daily_capacity_min", "require_head_for_out_of_scope", "require_head_for_rush"];
    const archiveUrl = str(b.archive_folder_url, 500);
    if (archiveUrl && !/^https:\/\/(drive|docs)\.google\.com\//.test(archiveUrl)) throw new HttpError(400, "ลิงก์คลังเอกสารต้องเป็นลิงก์ Google Drive");
    const extra = archiveUrl
      ? [db.prepare("INSERT INTO settings (key, value) VALUES ('archive_folder_url', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(archiveUrl)]
      : [];
    const stmts = allowed.filter((k) => b[k] !== undefined).map((k) =>
      db.prepare("INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(k, String(int(b[k]) ?? 0)));
    stmts.push(...extra);
    if (stmts.length) await db.batch(stmts);
    return json(await getSettings(db));
  }
  if (p === "/api/departments" && method === "POST") {
    await requireStaff(req, db, ["head", "admin"]);
    const b = await body(req);
    const name = str(b.name, 120);
    if (!name) throw new HttpError(400, "กรุณากรอกชื่อกลุ่มงาน");
    await db.prepare("INSERT INTO departments (name, sort_order) VALUES (?, 50) ON CONFLICT(name) DO UPDATE SET active=1").bind(name).run();
    return json({ ok: true });
  }

  throw new HttpError(404, "ไม่พบรายการที่ร้องขอ");
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    // ป้องกัน CSRF: คำขอที่เปลี่ยนข้อมูลต้องมาจาก origin เดียวกัน
    if (req.method !== "GET") {
      const origin = req.headers.get("origin");
      if (origin && origin !== url.origin) return json({ error: "origin ไม่ถูกต้อง" }, 403);
    }
    try {
      await ensureSchema(env.DB);
      return await handleApi(req, env, url);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "ระบบขัดข้อง กรุณาดำเนินการใหม่อีกครั้ง" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
