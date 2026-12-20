// ระบบคัดกรองคำขอใช้งานเจ้าหน้าที่กลุ่มบริหารทั่วไป — Cloudflare Worker + D1
import { screenRequest } from "./ai.ts";
import { DEFAULT_KB } from "./kb-default.ts";
import { ensureSchema } from "./migrate.ts";
import { buildReport } from "./reports.ts";
import { buildDashboard } from "./dashboard.ts";
import { SPEED_CLASSES, TASK_TYPES } from "./rules.ts";
import { bkkDate, bkkLocalToIso, bkkMidnight, hashPin, nowIso, randomToken, timingSafeEqual, type Period } from "./util.ts";
import { body, getSettings, HttpError, int, json, requireStaff, str, currentStaff, type Role, type StaffUser } from "./http.ts";
import { handleLetters } from "./letters.ts";
import { ensureManualKb } from "./kb-manual.ts";
import { ensureStructureKb, FACILITY_EQUIPMENT, ORG_2569, ROOMS } from "./kb-structure.ts";
import { CHANNELS, SECRECY } from "./saraban.ts";
import { DIVISIONS, OTHER_CODES, SLA_LEVELS, SOPS } from "./sop.ts";
import { activeKb, createRequest, logEvent, prepareRequest, REQUEST_SELECT, routeOf, screen } from "./requests.ts";
import { handleExchange } from "./interop.ts";
import { CONTACT_CHANNELS, handleContacts, recordUsage } from "./contacts.ts";
import { handleConnect, withConfig } from "./config.ts";
import { RELEASES, RELEASED, VERSION } from "./version.ts";
import { handleLibrary } from "./library.ts";
import { googleEnabled, handleGoogle, syncToSheets, MAX_FILE_BYTES, MAX_FILES_PER_REQUEST } from "./google.ts";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ANTHROPIC_API_KEY?: string;
  CLAUDE_MODEL?: string;
  ANTHROPIC_BASE_URL?: string; // ไม่บังคับ เช่น Cloudflare AI Gateway
  ADMIN_PASSWORD?: string; // secret: รหัสผ่านบัญชี "admin" (เจ้าหน้าที่สำนักงาน) สร้างอัตโนมัติครั้งแรก
  SCHOOL_NAME?: string;
  GSYNC_URL?: string; // secret: URL ของ Google Apps Script Web App (apps-script/Code.gs)
  GSYNC_SECRET?: string; // secret: รหัสลับร่วมกับ Apps Script (Script properties: SHARED_SECRET)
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

async function todayLoad(db: D1Database, userCapacity: number) {
  const start = bkkMidnight(bkkDate()).toISOString();
  const row = await db
    .prepare(`SELECT COALESCE(SUM(ai_est_minutes),0) AS minutes, COUNT(*) AS n FROM requests
              WHERE status IN ('accepted','in_progress') OR (status='done' AND completed_at >= ?)`)
    .bind(start)
    .first<{ minutes: number; n: number }>();
  return { minutes: row?.minutes ?? 0, count: row?.n ?? 0, capacity: userCapacity };
}

const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_PER_USER = 8;
const LOGIN_MAX_PER_IP = 30;
const RELEVANCE = ["in_scope", "partial", "out_of_scope"];
const PRIORITY = ["urgent", "high", "normal", "low"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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

async function handleApi(req: Request, raw: Env, url: URL): Promise<Response> {
  const db = raw.DB;
  const p = url.pathname.replace(/\/+$/, "");
  const method = req.method;

  // ---------- ตั้งค่าการเชื่อมต่อจากหน้าเว็บ (ผู้ดูแลระบบ) ----------
  if (p.startsWith("/api/admin/connect")) {
    const r = await handleConnect(req, raw, p);
    if (r) return r;
  }
  const env = await withConfig(raw);

  // เวอร์ชันและประวัติการปรับปรุง: เฉพาะผู้ดูแลระบบ
  if (p === "/api/admin/version" && method === "GET") {
    await requireStaff(req, db, ["admin"]);
    return json({ version: VERSION, released: RELEASED, releases: RELEASES }, 200, { "cache-control": "no-store" });
  }

  // ---------- ทะเบียนหนังสือรับ–ส่ง (FM-GA-01) ----------
  if (p.startsWith("/api/letters")) {
    const r = await handleLetters(req, db, url, p);
    if (r) return r;
  }

  if (p.startsWith("/api/exchange/")) {
    const r = await handleExchange(req, db, url, p, env.SCHOOL_NAME ?? "");
    if (r) return r;
  }
  if (p.startsWith("/api/contacts") || p.startsWith("/api/usage")) {
    const r = await handleContacts(req, env, url, p);
    if (r) return r;
  }

  // ---------- คลังแบบฟอร์มอ้างอิง ----------
  if (p.startsWith("/api/library/")) {
    const r = await handleLibrary(req, env, url, p);
    if (r) return r;
  }

  // ---------- สาธารณะ ----------
  // ---------- Google Sheets / Drive ----------
  if (p.startsWith("/api/google/") || p.startsWith("/api/files/")) {
    const r = await handleGoogle(req, env, p);
    if (r) return r;
  }

  // ตรวจสุขภาพระบบ (สำหรับเฝ้าระวัง/ตรวจหลัง deploy): ไม่มีข้อมูลบุคคล
  if (p === "/api/health" && method === "GET") {
    const t0 = Date.now();
    const row = await db.prepare("SELECT (SELECT COUNT(*) FROM d1_migrations) AS migrations, (SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1) AS latest").first<{ migrations: number; latest: string }>();
    return json({
      ok: true, db_ms: Date.now() - t0, schema: row?.latest ?? null, migrations: row?.migrations ?? 0,
      ai: Boolean(env.ANTHROPIC_API_KEY), google: googleEnabled(env), time: nowIso(),
    }, 200, { "cache-control": "no-store" });
  }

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
      secrecy: SECRECY,
      channels: CHANNELS,
      sops: SOPS.map(({ code, division, title, form }) => ({ code, division, title, form })),
      divisions: DIVISIONS,
      other_codes: OTHER_CODES,
      sla_levels: SLA_LEVELS,
      contact_channels: CONTACT_CHANNELS,
      min_lead_hours: Number(settings.min_lead_hours ?? 24),
      setup_needed: (staffCount?.n ?? 0) === 0 && !(await ensureBootstrap(db, env)),
      ai_enabled: Boolean(env.ANTHROPIC_API_KEY),
      files_enabled: googleEnabled(env),
      max_file_mb: MAX_FILE_BYTES / 1024 / 1024,
      max_files: MAX_FILES_PER_REQUEST,
      rooms: ROOMS,
      facility_equipment: FACILITY_EQUIPMENT,
      org_2569: ORG_2569.map((u) => ({ unit: u.unit, subs: u.subs.map((x) => x.name) })),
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
    return json(await createRequest(db, env, who, await body(req)), 201);
  }

  // วิเคราะห์คำขอล่วงหน้า (ยังไม่บันทึก): ให้ผู้ยื่นเห็นว่างานนี้ควรเป็นของใคร/ฝ่ายใด ก่อนตัดสินใจยื่น
  if (p === "/api/precheck" && method === "POST") {
    const who = await requireRequester(req, db);
    const recent = await db.prepare("SELECT COUNT(*) AS n FROM usage_events WHERE event='precheck' AND sid=? AND at > ?")
      .bind(`r${who.id}`, new Date(Date.now() - 3600_000).toISOString()).first<{ n: number }>();
    if ((recent?.n ?? 0) >= 20) throw new HttpError(429, "ใช้การวิเคราะห์ล่วงหน้าครบ 20 ครั้งต่อชั่วโมงแล้ว กรุณายื่นคำขอได้เลย");
    const r = await prepareRequest(db, who, await body(req));
    const ai = await screen(db, env, r.input);
    await db.prepare("INSERT INTO usage_events (sid, page, event, meta) VALUES (?, 'request', 'precheck', ?)").bind(`r${who.id}`, ai.source).run();
    return json({
      relevance: ai.relevance, priority: ai.priority, reason: ai.reason, advice: ai.advice, suggested_owner: ai.suggested_owner,
      est_minutes: ai.est_minutes, sop_code: ai.sop_code, sla_level: ai.sla_level, source: ai.source,
      is_rush: r.lead_hours < r.minLead, route: routeOf(ai.sop_code, r.settings.division_owners, `${r.input.title}\n${r.input.detail}`),
    });
  }

  // สถิติสาธารณะ (ไม่มีข้อมูลบุคคล): แสดงความโปร่งใสของคิวงานบนหน้าแรก
  if (p === "/api/public/stats" && method === "GET") {
    const monthStart = bkkMidnight(bkkDate().slice(0, 8) + "01").toISOString();
    const row = await db.prepare(`SELECT
        SUM(CASE WHEN status IN ('pending','accepted','in_progress') THEN 1 ELSE 0 END) AS open_n,
        SUM(CASE WHEN ordered_at >= ?1 THEN 1 ELSE 0 END) AS month_n,
        SUM(CASE WHEN ordered_at >= ?1 AND channel='web' THEN 1 ELSE 0 END) AS month_web,
        SUM(CASE WHEN completed_at >= ?1 THEN 1 ELSE 0 END) AS done_n,
        SUM(CASE WHEN completed_at >= ?1 AND completed_at <= due_at THEN 1 ELSE 0 END) AS done_on_time
      FROM requests`).bind(monthStart).first<Record<string, number>>();
    const n = (k: string) => Number(row?.[k] ?? 0);
    return json({
      open: n("open_n"), month: n("month_n"), month_web: n("month_web"), done: n("done_n"),
      on_time_pct: n("done_n") ? Math.round((100 * n("done_on_time")) / n("done_n")) : null,
    }, 200, { "cache-control": "public, max-age=60" });
  }

  // สถิติการใช้งาน (หลังบ้าน): บันทึกเหตุการณ์ใช้งานแบบไม่ระบุตัวตน
  if (p === "/api/t" && method === "POST") {
    await recordUsage(db, await body(req));
    return new Response(null, { status: 204 });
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
    // สร้างได้เฉพาะเมื่อยังไม่มีผู้ใช้เลย (ตรวจและเพิ่มในคำสั่งเดียว ป้องกันการกดพร้อมกันจากสองเครื่อง)
    const ins = await db.prepare(`INSERT INTO staff_users (username, display_name, role, pin_hash, salt)
        SELECT ?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM staff_users)`)
      .bind(username, str(b.display_name, 120) || username, "admin", await hashPin(pin, salt), salt).run();
    if (!ins.meta.changes) throw new HttpError(409, "ระบบได้รับการตั้งค่าเรียบร้อยแล้ว");
    await db.batch(DEFAULT_KB.map((d) => db.prepare("INSERT INTO kb_docs (title, category, content) VALUES (?,?,?)").bind(d.title, d.category, d.content)));
    return json({ ok: true });
  }

  if (p === "/api/login" && method === "POST") {
    await ensureBootstrap(db, env);
    const b = await body(req);
    const username = (str(b.username, 40) || "admin").toLowerCase();
    // ป้องกันการเดารหัสผ่าน: ผิดเกินกำหนดภายใน 15 นาที ระงับชั่วคราว
    // นับต่อ "บัญชี+เครื่อง" (ผู้อื่นจึงล็อกบัญชีผู้ดูแลจากเครื่องตนเองไม่ได้) และต่อเครื่องรวมทุกบัญชี
    const ip = req.headers.get("cf-connecting-ip") ?? "local";
    const userKey = `u:${username}|${ip}`;
    const since = new Date(Date.now() - LOGIN_WINDOW_MS).toISOString();
    const fails = await db.prepare(`SELECT
        (SELECT COUNT(*) FROM login_failures WHERE key=? AND at > ?) AS by_user,
        (SELECT COUNT(*) FROM login_failures WHERE key=? AND at > ?) AS by_ip`)
      .bind(userKey, since, `ip:${ip}`, since).first<{ by_user: number; by_ip: number }>();
    if ((fails?.by_user ?? 0) >= LOGIN_MAX_PER_USER || (fails?.by_ip ?? 0) >= LOGIN_MAX_PER_IP)
      throw new HttpError(429, "กรอกรหัสผ่านผิดหลายครั้ง ระบบระงับการเข้าสู่ระบบชั่วคราว 15 นาที เพื่อความปลอดภัย");
    const u = await db
      .prepare("SELECT id, pin_hash, salt FROM staff_users WHERE username=? AND active=1")
      .bind(username)
      .first<{ id: number; pin_hash: string; salt: string }>();
    if (!u || !timingSafeEqual(await hashPin(str(b.pin, 64), u.salt), u.pin_hash)) {
      const now = nowIso();
      await db.batch([
        db.prepare("INSERT INTO login_failures (key, at) VALUES (?, ?)").bind(userKey, now),
        db.prepare("INSERT INTO login_failures (key, at) VALUES (?, ?)").bind(`ip:${ip}`, now),
        db.prepare("DELETE FROM login_failures WHERE at < ?").bind(new Date(Date.now() - 86400_000).toISOString()),
      ]);
      const left = LOGIN_MAX_PER_USER - (fails?.by_user ?? 0) - 1;
      throw new HttpError(401, `ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง${left > 0 && left <= 3 ? ` (เหลืออีก ${left} ครั้งก่อนถูกระงับชั่วคราว)` : ""}`);
    }
    const token = randomToken();
    const exp = new Date(Date.now() + 12 * 3600_000).toISOString();
    await db.batch([
      db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(nowIso()),
      db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)").bind(token, u.id, exp),
      db.prepare("DELETE FROM login_failures WHERE key=?").bind(userKey),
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
    const row = await db.prepare(`${REQUEST_SELECT} WHERE rq.id=?`).bind(Number(m[1])).first<Record<string, unknown>>();
    if (!row) throw new HttpError(404, "ไม่พบคำขอที่ระบุ");
    const { results: events } = await db.prepare("SELECT * FROM request_events WHERE request_id=? ORDER BY id").bind(Number(m[1])).all();
    const settings = await getSettings(db);
    return json({ ...row, events, route: routeOf(row.ai_sop_code as string, settings.division_owners, `${row.title}\n${row.detail ?? ""}`) });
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
        if (b.actual_minutes != null && b.actual_minutes !== "" && !((int(b.actual_minutes) ?? -1) >= 0 && (int(b.actual_minutes) ?? 0) <= 10_000)) throw new HttpError(400, "เวลาที่ใช้จริงไม่ถูกต้อง");
        sql = "UPDATE requests SET status='done', completed_at=?, actual_minutes=?, started_at=COALESCE(started_at, ?), updated_at=? WHERE id=?";
        args = [now, int(b.actual_minutes), now, now, id];
        break;
      case "override":
        // หัวหน้ากลุ่มแก้ผลคัดกรองของ AI ได้ (เก็บประวัติไว้)
        if (!isHead) throw new HttpError(403, "ดำเนินการได้เฉพาะหัวหน้ากลุ่มหรือผู้ดูแลระบบ");
        if (b.relevance && !RELEVANCE.includes(String(b.relevance))) throw new HttpError(400, "ระดับความเกี่ยวข้องไม่ถูกต้อง");
        if (b.priority && !PRIORITY.includes(String(b.priority))) throw new HttpError(400, "ระดับความสำคัญไม่ถูกต้อง");
        if (b.est_minutes != null && b.est_minutes !== "" && !((int(b.est_minutes) ?? 0) >= 1 && (int(b.est_minutes) ?? 0) <= 2400)) throw new HttpError(400, "เวลาที่ใช้ต้องอยู่ระหว่าง 1–2400 นาที");
        sql = "UPDATE requests SET ai_relevance=COALESCE(?, ai_relevance), ai_priority=COALESCE(?, ai_priority), ai_est_minutes=COALESCE(?, ai_est_minutes), updated_at=? WHERE id=?";
        args = [str(b.relevance, 20) || null, str(b.priority, 20) || null, int(b.est_minutes), now, id];
        break;
      default:
        throw new HttpError(400, "ไม่พบการดำเนินการที่ระบุ");
    }
    // บันทึกเฉพาะเมื่อสถานะยังเหมือนตอนตรวจสอบ ป้องกันเจ้าหน้าที่สองคนกดพร้อมกัน
    const res = await db.prepare(`${sql} AND status=?`).bind(...args, status).run();
    if (!res.meta.changes) throw new HttpError(409, "คำขอนี้เพิ่งมีผู้ดำเนินการไปแล้ว กรุณาโหลดหน้าใหม่เพื่อดูสถานะล่าสุด");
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
        ai_suggested_owner=?, ai_est_minutes=?, ai_advice=?, ai_source=?, ai_sop_code=?, ai_sla_level=?, updated_at=? WHERE id=?`)
      .bind(ai.relevance, ai.relevance_score, ai.priority, ai.category, ai.reason, JSON.stringify(ai.references), ai.suggested_owner,
        ai.est_minutes, ai.advice, ai.source, ai.sop_code, ai.sla_level, nowIso(), id).run();
    await logEvent(db, id, "system", "rescreened", ai.error ?? ai.source);
    return json(await db.prepare(`${REQUEST_SELECT} WHERE rq.id=?`).bind(id).first());
  }

  if (p === "/api/dashboard" && method === "GET") {
    await requireStaff(req, db);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("date") ?? "") ? url.searchParams.get("date")! : bkkDate();
    const days = Math.min(31, Math.max(7, Number(url.searchParams.get("days")) || 14));
    return json(await buildDashboard(db, date, days, url.searchParams.get("source") === "letters" ? "letters" : "requests"));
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
    if (!DATE_RE.test(from) || !DATE_RE.test(to)) throw new HttpError(400, "รูปแบบวันที่ไม่ถูกต้อง (ปปปป-ดด-วว)");
    const { results } = await db
      .prepare(`${REQUEST_SELECT} WHERE rq.ordered_at >= ? AND rq.ordered_at < ? ORDER BY rq.id`)
      .bind(bkkMidnight(from).toISOString(), bkkMidnight(to).toISOString()).all<Record<string, unknown>>();
    const cols = ["code", "ordered_at", "due_at", "lead_hours", "requester_name", "requester_position", "requester_department", "for_department",
      "task_type", "speed_class", "ordered_by", "title", "detail", "quantity", "quantity_unit", "ai_relevance", "ai_relevance_score", "ai_priority", "ai_category", "ai_reason", "ai_suggested_owner",
      "ai_est_minutes", "ai_sop_code", "ai_sla_level", "ai_source", "channel", "ref_doc_no", "recorded_by_name", "is_rush", "needs_head_approval", "status", "decision_by_name", "decision_note", "completed_at", "actual_minutes"];
    // ข้อความที่ขึ้นต้นด้วย = + - @ จะถูก Excel ตีความเป็นสูตร จึงเติม ' นำหน้า
    const esc = (v: unknown) => { let s = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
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
      const target = await db.prepare("SELECT role, active FROM staff_users WHERE id=?").bind(id).first<{ role: Role; active: number }>();
      if (!target) throw new HttpError(404, "ไม่พบผู้ใช้ที่ระบุ");
      if (target.role === "admin" && me.role !== "admin") throw new HttpError(403, "การแก้ไขบัญชีผู้ดูแลระบบ ดำเนินการได้เฉพาะผู้ดูแลระบบเท่านั้น");
      if (target.role === "admin" && target.active && (role !== "admin" || b.active === false)) {
        const admins = await db.prepare("SELECT COUNT(*) AS n FROM staff_users WHERE role='admin' AND active=1").first<{ n: number }>();
        if ((admins?.n ?? 0) <= 1) throw new HttpError(400, "ต้องมีผู้ดูแลระบบที่ใช้งานได้อย่างน้อย 1 บัญชี");
      }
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
    const { exchange_key_hash, ...rest } = await getSettings(db);
    return json({ ...rest, exchange_key_set: Boolean(exchange_key_hash) });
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
    const upsert = (k: string, v: string) => db.prepare("INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(k, v);
    // เลขที่หนังสือส่งของสถานศึกษา เช่น "ศธ 04xxx.xxx/" (ระบบต่อท้ายด้วยเลขทะเบียนส่ง)
    if (typeof b.doc_prefix === "string") stmts.push(upsert("doc_prefix", str(b.doc_prefix, 40)));
    // วันหยุดราชการ (ใช้คำนวณ SLA วันทำการ) รูปแบบ YYYY-MM-DD คั่นด้วยจุลภาค/ขึ้นบรรทัดใหม่
    if (typeof b.holidays === "string") {
      const days = str(b.holidays, 4000).split(/[\s,]+/).filter(Boolean);
      if (days.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d))) throw new HttpError(400, "วันหยุดต้องอยู่ในรูปแบบ ปปปป-ดด-วว (ค.ศ.) คั่นด้วยจุลภาค");
      stmts.push(upsert("holidays", days.join(",")));
    }
    // ผู้รับผิดชอบ (ให้ระบบแนะนำ "ควรเป็นใคร") บรรทัดละ เลขฝ่าย=ชื่อ หรือ ชื่องานตามโครงสร้าง 2569=ชื่อ (บรรทัดที่ยังไม่กรอกชื่อจะถูกข้าม)
    if (typeof b.division_owners === "string") {
      const names = new Set(ORG_2569.flatMap((u) => [u.unit, ...u.subs.map((x) => x.name)]));
      const lines = str(b.division_owners, 6000).split(/\n/).map((l) => l.trim()).filter((l) => l && !/=\s*$/.test(l));
      const bad = lines.find((l) => { const k = l.split("=")[0].trim(); return !l.includes("=") || !(/^[1-5]$/.test(k) || names.has(k)); });
      if (bad) throw new HttpError(400, `รูปแบบไม่ถูกต้อง: "${bad.slice(0, 60)}" — ใช้ เลขฝ่าย=ชื่อ (1–5) หรือ ชื่องานตามโครงสร้าง 2569=ชื่อ`);
      stmts.push(upsert("division_owners", lines.join("\n")));
    }
    // ลิงก์ Google Sheets / Drive / Bigdata (ใช้แสดงผลและอ้างอิง ปลายทางจริงกำหนดใน Apps Script)
    for (const k of ["google_sheet_url", "google_folder_url", "bigdata_url"]) {
      if (typeof b[k] !== "string") continue;
      const v = str(b[k], 500);
      if (v && !/^https:\/\/(drive|docs)\.google\.com\//.test(v)) throw new HttpError(400, "ลิงก์ต้องเป็นลิงก์ Google Drive หรือ Google Sheets");
      stmts.push(upsert(k, v));
    }
    if (stmts.length) await db.batch(stmts);
    const { exchange_key_hash, ...rest } = await getSettings(db);
    return json({ ...rest, exchange_key_set: Boolean(exchange_key_hash) });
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

let manualKb: Promise<void> | null = null;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    // ป้องกัน CSRF: คำขอที่เปลี่ยนข้อมูลต้องมาจาก origin เดียวกัน
    if (req.method !== "GET") {
      const origin = req.headers.get("origin");
      // ยกเว้นระบบภายนอกที่เชื่อมต่อด้วยกุญแจ API (ตรวจกุญแจใน handleExchange)
      const apiClient = url.pathname.startsWith("/api/exchange/") && req.headers.has("x-api-key");
      if (origin && origin !== url.origin && !apiClient) return json({ error: "origin ไม่ถูกต้อง" }, 403);
    }
    try {
      await ensureSchema(env.DB);
      manualKb ??= Promise.all([ensureManualKb(env.DB), ensureStructureKb(env.DB)]).then(() => {}).catch((e) => { manualKb = null; throw e; });
      await manualKb;
      return await handleApi(req, env, url);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "ระบบขัดข้อง กรุณาดำเนินการใหม่อีกครั้ง" }, 500);
    }
  },
  // ซิงก์ข้อมูลไป Google Sheets ทุก 10 นาที (wrangler.jsonc › triggers.crons)
  async scheduled(_ev: ScheduledController, raw: Env, ctx: ExecutionContext) {
    ctx.waitUntil((async () => {
      await ensureSchema(raw.DB);
      const env = await withConfig(raw);
      if (!googleEnabled(env)) return;
      await syncToSheets(env.DB, env, "cron");
    })().catch((e) => console.error("gsync", e)));
  },
} satisfies ExportedHandler<Env>;
