// เชื่อม Google Sheets / Google Drive ผ่าน Google Apps Script Web App (apps-script/Code.gs)
//
// 1) ซิงก์ข้อมูล: Worker ส่งแถวที่เปลี่ยนแปลง (คำขอ ทะเบียนหนังสือ การติดต่อ สถิติการใช้งาน สรุปรายวัน)
//    ไปบันทึกใน Google Sheets ทุก 10 นาที (Cron) หรือเมื่อผู้ดูแลกด "ซิงก์ตอนนี้"
// 2) ไฟล์แนบ: เบราว์เซอร์อัปโหลดตรงไปยัง Apps Script ด้วย "ใบอนุญาต" ที่ Worker ลงนาม (HMAC) อายุ 15 นาที
//    Apps Script ตรวจลายเซ็น เก็บไฟล์ใน Google Drive แล้วออก "ใบรับ" ที่ลงนามกลับมา
//    Worker ตรวจใบรับก่อนบันทึก จึงไม่ต้องส่งตัวไฟล์ผ่าน Worker (ไม่ติดขีดจำกัด CPU)
// รหัสลับ GSYNC_SECRET ใช้ร่วมกันระหว่าง Worker (Cloudflare secret) และ Apps Script (Script properties)
import { HttpError, json, body, str, int, requireStaff, currentStaff, getSettings } from "./http.ts";
import { BKK_OFFSET_MS, bkkDate, bkkMidnight, nowIso } from "./util.ts";
import { TASK_TYPES, SPEED_CLASSES } from "./rules.ts";
import { SECRECY, CHANNELS } from "./saraban.ts";
import { CONTACT_CHANNELS } from "./contacts.ts";
import { routeOf, logEvent, REQUEST_SELECT } from "./requests.ts";
import { LETTER_SELECT } from "./letters.ts";

export interface GoogleEnv { GSYNC_URL?: string; GSYNC_SECRET?: string }

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILES_PER_REQUEST = 5;
const ALLOWED_MIME = /^(image\/(jpeg|png|webp|heic|heif|gif)|application\/pdf|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation)|application\/msword|application\/vnd\.ms-excel)$/;
const TICKET_TTL_MS = 15 * 60 * 1000;
const BATCH = 300;

export function googleEnabled(env: GoogleEnv): boolean {
  // อนุญาต localhost เพื่อทดสอบด้วยตัวจำลอง Apps Script บนเครื่องผู้พัฒนาเท่านั้น
  return Boolean(env.GSYNC_SECRET && env.GSYNC_SECRET.length >= 24 && env.GSYNC_URL &&
    (/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(env.GSYNC_URL) || /^http:\/\/(localhost|127\.0\.0\.1):\d+\/exec$/.test(env.GSYNC_URL)));
}

// ---------- ลายเซ็น HMAC (ต้องตรงกับ Apps Script) ----------
export async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export interface Ticket { kind: "request" | "in" | "out"; ref: number; year: number; prefix: string; exp: number; max: number; sig: string }
export const ticketMessage = (t: Omit<Ticket, "sig">) => `upload|${t.kind}|${t.ref}|${t.year}|${t.prefix}|${t.exp}|${t.max}`;
export const receiptMessage = (sig: string, id: string, url: string, size: number) => `receipt|${sig}|${id}|${url}|${size}`;

// ---------- เรียก Apps Script ----------
export async function callScript(env: GoogleEnv, payload: Record<string, unknown>, timeoutMs = 60000): Promise<Record<string, any>> {
  if (!googleEnabled(env)) throw new HttpError(503, "ยังไม่ได้เชื่อมต่อ Google กรุณาทำตามขั้นตอนในหน้าตั้งค่าระบบ");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(env.GSYNC_URL!, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...payload, secret: env.GSYNC_SECRET }),
      redirect: "follow",
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data: Record<string, any>;
    try { data = JSON.parse(text); } catch {
      throw new HttpError(502, `Google Apps Script ตอบกลับไม่ใช่ JSON (HTTP ${res.status}) ตรวจสอบว่า Deploy เป็น Web app และให้สิทธิ์ "Anyone"`);
    }
    if (!data.ok && payload.action !== "bigdata") throw new HttpError(502, `Google: ${data.error ?? "ไม่ทราบสาเหตุ"}`);
    return data;
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, `เชื่อมต่อ Google ไม่สำเร็จ: ${(e as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

// ---------- แปลงข้อมูลเป็นแถว ----------
/** กันสูตรในเซลล์ (formula injection) จากข้อความที่ผู้ใช้กรอก */
export function cell(v: unknown): string | number {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return v;
  const s = String(v);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

/** ISO → เวลาไทย "YYYY-MM-DD HH:mm" (ค.ศ. เพื่อให้ Google Sheets จัดเป็นวันที่ได้) */
export function bkk(iso: unknown): string {
  if (typeof iso !== "string" || !iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  return new Date(t + BKK_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ");
}

const label = (list: readonly { key: string; label: string }[], k: unknown) => list.find((x) => x.key === k)?.label ?? (k == null ? "" : String(k));
const REQ_STATUS: Record<string, string> = {
  pending: "รอพิจารณา", accepted: "รับดำเนินการ", rejected: "ไม่รับดำเนินการ", redirected: "ส่งต่อกลุ่มงานอื่น",
  in_progress: "กำลังดำเนินการ", done: "แล้วเสร็จ", cancelled: "ยกเลิก",
};
const LETTER_STATUS: Record<string, string> = {
  registered: "ลงทะเบียนแล้ว", proposed: "เสนอผู้บริหาร", forwarded: "ส่งต่อผู้รับผิดชอบ", sent: "ส่งแล้ว", closed: "ปิดเรื่อง", cancelled: "ยกเลิก",
};
const RELEVANCE: Record<string, string> = { in_scope: "อยู่ในขอบข่าย", partial: "เกี่ยวข้องบางส่วน", out_of_scope: "นอกขอบข่าย" };
const PRIORITY: Record<string, string> = { urgent: "เร่งด่วน", high: "สูง", normal: "ปกติ", low: "ต่ำ" };
const REQ_CHANNEL: Record<string, string> = { web: "ยื่นผ่านระบบ", verbal: "สั่งด้วยวาจา", phone: "โทรศัพท์", line: "LINE", walk_in: "มาด้วยตนเอง" };

export const REQUEST_COLUMNS = [
  "เลขที่คำขอ", "วันเวลาที่ยื่น", "ผู้ยื่น", "ตำแหน่ง", "กลุ่มงานผู้ยื่น", "ให้กลุ่มงาน", "ประเภทงาน", "เรื่อง", "รายละเอียด",
  "จำนวน", "ชั้นความเร็ว", "เลขที่หนังสืออ้างอิง", "ผู้สั่งการ", "ต้องการรับงาน", "ยื่นล่วงหน้า (ชม.)", "ช่องทาง", "บันทึกแทนโดย",
  "ความเกี่ยวข้อง (AI)", "ลำดับความสำคัญ (AI)", "SOP", "ระดับ SLA", "ฝ่ายที่รับผิดชอบ", "ผู้รับผิดชอบที่แนะนำ", "เหตุผลประกอบ",
  "สถานะ", "ผู้พิจารณา", "หมายเหตุการพิจารณา", "ผู้ปฏิบัติ", "เริ่มดำเนินการ", "แล้วเสร็จ", "เวลาที่ใช้ (นาที)", "ทันกำหนด",
  "ลิงก์เอกสาร", "ไฟล์แนบ", "ปรับปรุงล่าสุด",
];

export function requestRow(r: Record<string, any>, files: string, divisionOwners: string) {
  const route = routeOf(r.ai_sop_code, divisionOwners, `${r.title ?? ""}\n${r.detail ?? ""}`);
  const onTime = r.completed_at ? (r.completed_at <= r.due_at ? "ทัน" : "ล่าช้า") : "";
  return [
    r.code, bkk(r.ordered_at), r.requester_name, r.requester_position, r.requester_department, r.for_department,
    label(TASK_TYPES, r.task_type), r.title, r.detail, r.quantity != null ? `${r.quantity} ${r.quantity_unit ?? ""}`.trim() : "",
    label(SPEED_CLASSES, r.speed_class), r.ref_doc_no, r.ordered_by, bkk(r.due_at), r.lead_hours != null ? Math.round(r.lead_hours) : "",
    REQ_CHANNEL[r.channel] ?? r.channel, r.recorded_by_name,
    RELEVANCE[r.ai_relevance] ?? r.ai_relevance, PRIORITY[r.ai_priority] ?? r.ai_priority, r.ai_sop_code, r.ai_sla_level,
    route?.division_name ?? "", route?.person ?? r.ai_suggested_owner ?? "", r.ai_reason,
    REQ_STATUS[r.status] ?? r.status, r.decision_by_name, r.decision_note, r.assigned_name,
    bkk(r.started_at), bkk(r.completed_at), r.actual_minutes, onTime, r.doc_link, files, bkk(r.updated_at),
  ].map(cell);
}

export const LETTER_COLUMNS = [
  "ทะเบียน", "ประเภท", "ปี พ.ศ.", "เลขทะเบียน", "วันเวลาลงทะเบียน", "ที่ (เลขที่หนังสือ)", "ลงวันที่", "จาก", "ถึง", "เรื่อง",
  "ชั้นความเร็ว", "ชั้นความลับ", "ช่องทาง", "กำหนดส่งภายนอก", "ฝ่ายเจ้าของเรื่อง", "ผู้รับผิดชอบ", "คำสั่งการ",
  "สถานะ", "ส่งต่อเมื่อ", "ส่งออกเมื่อ", "ปิดเรื่องเมื่อ", "ไฟล์", "หมายเหตุ", "ปรับปรุงล่าสุด",
];

export function letterRow(l: Record<string, any>) {
  const secret = l.secrecy !== "normal";
  const dir = l.direction === "in" ? "รับ" : "ส่ง";
  return [
    `${dir} ${l.reg_no}/${l.year_be}`, `หนังสือ${dir}`, l.year_be, l.reg_no, bkk(l.registered_at), l.doc_no, l.doc_date, l.from_org, l.to_org,
    secret ? `[หนังสือชั้น${label(SECRECY, l.secrecy)} — ไม่เผยแพร่สาระ]` : l.subject,
    label(SPEED_CLASSES, l.speed_class), label(SECRECY, l.secrecy), label(CHANNELS, l.channel), bkk(l.external_deadline),
    l.owner_department, secret ? "" : l.owner_person, secret ? "" : l.director_order,
    LETTER_STATUS[l.status] ?? l.status, bkk(l.forwarded_at), bkk(l.sent_at), bkk(l.closed_at),
    secret ? "" : l.file_url, secret ? "" : l.note, bkk(l.updated_at),
  ].map(cell);
}

export const CONTACT_COLUMNS = ["รหัส", "วันเวลา", "ช่องทาง", "ผู้ติดต่อ", "ฝ่าย/หน่วยงาน", "เรื่อง", "ผลการประสานงาน", "ใช้เวลา (นาที)", "เลขที่คำขอ", "บันทึกโดย"];
export const USAGE_COLUMNS = ["รหัส", "วันเวลา", "หน้า", "เหตุการณ์", "อุปกรณ์", "ระยะเวลา (ms)", "ข้อมูลประกอบ", "รหัสการใช้งาน (สุ่ม)"];
export const DAILY_COLUMNS = [
  "วันที่", "คำขอใหม่", "ยื่นผ่านระบบ", "บันทึกแทน", "ร้อยละยื่นเอง", "แล้วเสร็จ", "ทันกำหนด", "หนังสือรับ", "หนังสือส่ง",
  "การติดต่อประสานงาน", "ผู้ใช้งาน (ครั้ง)", "เปิดแบบคำขอ", "ยื่นสำเร็จ", "ปรับปรุงล่าสุด",
];
export const FILE_COLUMNS = ["รหัสไฟล์ Drive", "วันเวลา", "ประเภท", "อ้างอิง", "ชื่อไฟล์", "ชนิด", "ขนาด (KB)", "ผู้อัปโหลด", "ลิงก์"];

// ---------- สถานะการซิงก์ ----------
async function getState(db: D1Database): Promise<Record<string, string>> {
  const { results } = await db.prepare("SELECT key, value FROM gsync_state").all<{ key: string; value: string }>();
  return Object.fromEntries(results.map((r) => [r.key, r.value]));
}
const putState = (db: D1Database, key: string, value: string) =>
  db.prepare("INSERT INTO gsync_state (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(key, value);

async function dailyRow(db: D1Database, date: string) {
  const start = bkkMidnight(date).toISOString();
  const end = new Date(bkkMidnight(date).getTime() + 86400_000).toISOString();
  const [rq, lt, ct, us] = await Promise.all([
    db.prepare(`SELECT SUM(CASE WHEN ordered_at>=?1 AND ordered_at<?2 THEN 1 ELSE 0 END) AS n,
        SUM(CASE WHEN ordered_at>=?1 AND ordered_at<?2 AND channel='web' THEN 1 ELSE 0 END) AS web,
        SUM(CASE WHEN completed_at>=?1 AND completed_at<?2 THEN 1 ELSE 0 END) AS done,
        SUM(CASE WHEN completed_at>=?1 AND completed_at<?2 AND completed_at<=due_at THEN 1 ELSE 0 END) AS ontime
      FROM requests WHERE (ordered_at>=?1 AND ordered_at<?2) OR (completed_at>=?1 AND completed_at<?2)`).bind(start, end).first<Record<string, number>>(),
    db.prepare(`SELECT SUM(CASE WHEN direction='in' THEN 1 ELSE 0 END) AS i, SUM(CASE WHEN direction='out' THEN 1 ELSE 0 END) AS o
      FROM letters WHERE registered_at>=? AND registered_at<? AND status<>'cancelled'`).bind(start, end).first<Record<string, number>>(),
    db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE at>=? AND at<?").bind(start, end).first<{ n: number }>(),
    db.prepare(`SELECT COUNT(DISTINCT sid) AS s, SUM(CASE WHEN event='form_open' THEN 1 ELSE 0 END) AS o,
        SUM(CASE WHEN event='form_submit' THEN 1 ELSE 0 END) AS f FROM usage_events WHERE at>=? AND at<?`).bind(start, end).first<Record<string, number>>(),
  ]);
  const n = Number(rq?.n ?? 0), web = Number(rq?.web ?? 0);
  return [
    date, n, web, n - web, n ? Math.round((100 * web) / n) : "", Number(rq?.done ?? 0), Number(rq?.ontime ?? 0),
    Number(lt?.i ?? 0), Number(lt?.o ?? 0), Number(ct?.n ?? 0), Number(us?.s ?? 0), Number(us?.o ?? 0), Number(us?.f ?? 0), bkk(nowIso()),
  ].map(cell);
}

/** ส่งข้อมูลที่เปลี่ยนแปลงตั้งแต่ครั้งก่อนไปยัง Google Sheets (ปลอดภัยต่อการเรียกซ้ำ: คำขอ/หนังสือ/สรุปรายวันเป็น upsert) */
export async function syncToSheets(db: D1Database, env: GoogleEnv, trigger: "cron" | "manual") {
  if (!googleEnabled(env)) return { skipped: true, reason: "ยังไม่ได้ตั้งค่าการเชื่อม Google" };
  const state = await getState(db);
  const settings = await getSettings(db);
  const reqMark = state.requests ?? "";
  const letMark = state.letters ?? "";
  const conMark = Number(state.contacts ?? 0);
  const useMark = Number(state.usage ?? 0);
  const fileMark = Number(state.files ?? 0);

  const [reqs, lets, cons, uses, files] = await Promise.all([
    db.prepare(`${REQUEST_SELECT} WHERE rq.updated_at >= ? ORDER BY rq.updated_at, rq.id LIMIT ${BATCH}`).bind(reqMark).all<Record<string, any>>(),
    db.prepare(`${LETTER_SELECT} WHERE l.updated_at >= ? ORDER BY l.updated_at, l.id LIMIT ${BATCH}`).bind(letMark).all<Record<string, any>>(),
    db.prepare(`SELECT c.*, d.name AS department_name, r.code AS request_code, u.display_name AS recorded_by_name FROM contacts c
      LEFT JOIN departments d ON d.id=c.department_id LEFT JOIN requests r ON r.id=c.request_id LEFT JOIN staff_users u ON u.id=c.recorded_by
      WHERE c.id > ? ORDER BY c.id LIMIT ${BATCH}`).bind(conMark).all<Record<string, any>>(),
    db.prepare(`SELECT * FROM usage_events WHERE id > ? ORDER BY id LIMIT ${BATCH * 3}`).bind(useMark).all<Record<string, any>>(),
    db.prepare(`SELECT a.*, r.code AS request_code, l.direction, l.reg_no, l.year_be FROM attachments a
      LEFT JOIN requests r ON r.id=a.request_id LEFT JOIN letters l ON l.id=a.letter_id WHERE a.id > ? ORDER BY a.id LIMIT ${BATCH}`).bind(fileMark).all<Record<string, any>>(),
  ]);

  // ไฟล์แนบของคำขอในชุดนี้
  const ids = reqs.results.map((r) => r.id);
  const fileMap = new Map<number, string[]>();
  if (ids.length) {
    const { results } = await db.prepare(`SELECT request_id, url FROM attachments WHERE request_id IN (${ids.map(() => "?").join(",")}) ORDER BY id`).bind(...ids).all<{ request_id: number; url: string }>();
    for (const f of results) fileMap.set(f.request_id, [...(fileMap.get(f.request_id) ?? []), f.url]);
  }

  const today = bkkDate();
  const yesterday = bkkDate(new Date(Date.now() - 86400_000));
  const tables: Record<string, { columns: string[]; rows: unknown[][]; mode: "upsert" | "append" }> = {
    "คำขอรับบริการ": { columns: REQUEST_COLUMNS, mode: "upsert", rows: reqs.results.map((r) => requestRow(r, (fileMap.get(r.id) ?? []).join("\n"), settings.division_owners ?? "")) },
    "ทะเบียนหนังสือ": { columns: LETTER_COLUMNS, mode: "upsert", rows: lets.results.map(letterRow) },
    "ติดต่อประสานงาน": {
      columns: CONTACT_COLUMNS, mode: "upsert",
      rows: cons.results.map((c) => [`C-${c.id}`, bkk(c.at), label(CONTACT_CHANNELS, c.channel),
        c.person, c.department_name ?? c.org_text, c.purpose, c.outcome, c.minutes, c.request_code, c.recorded_by_name].map(cell)),
    },
    "สถิติการใช้งาน": {
      columns: USAGE_COLUMNS, mode: "upsert",
      rows: uses.results.map((u) => [`U-${u.id}`, bkk(u.at), u.page, u.event, u.device, u.ms, u.meta, u.sid].map(cell)),
    },
    "ไฟล์แนบ": {
      columns: FILE_COLUMNS, mode: "upsert",
      rows: files.results.map((f) => [f.drive_id, bkk(f.at), f.request_id ? "คำขอ" : "ทะเบียนหนังสือ",
        f.request_code ?? (f.reg_no ? `${f.direction === "in" ? "รับ" : "ส่ง"} ${f.reg_no}/${f.year_be}` : ""), f.name, f.mime,
        f.size ? Math.round(f.size / 1024) : "", f.uploaded_by, f.url].map(cell)),
    },
    "สรุปรายวัน": { columns: DAILY_COLUMNS, mode: "upsert", rows: [await dailyRow(db, yesterday), await dailyRow(db, today)] },
  };

  const startedAt = nowIso();
  try {
    const res = await callScript(env, { action: "sync", tables });
    const last = <T>(arr: T[]) => arr[arr.length - 1] as any;
    const stmts = [];
    if (reqs.results.length) stmts.push(putState(db, "requests", last(reqs.results).updated_at));
    if (lets.results.length) stmts.push(putState(db, "letters", last(lets.results).updated_at));
    if (cons.results.length) stmts.push(putState(db, "contacts", String(last(cons.results).id)));
    if (uses.results.length) stmts.push(putState(db, "usage", String(last(uses.results).id)));
    if (files.results.length) stmts.push(putState(db, "files", String(last(files.results).id)));
    const counts = { requests: reqs.results.length, letters: lets.results.length, contacts: cons.results.length, usage: uses.results.length, files: files.results.length };
    stmts.push(putState(db, "last", JSON.stringify({ at: startedAt, ok: true, trigger, counts })));
    await db.batch(stmts);
    return { ok: true, counts, result: res.result };
  } catch (e) {
    await putState(db, "last", JSON.stringify({ at: startedAt, ok: false, trigger, error: (e as Error).message })).run();
    throw e;
  }
}

// ---------- ไฟล์แนบ ----------
async function requesterOf(req: Request, db: D1Database) {
  const token = req.headers.get("x-requester-token") ?? "";
  if (!token) return null;
  return db.prepare("SELECT id, full_name FROM requesters WHERE token=?").bind(token).first<{ id: number; full_name: string }>();
}

/** ผู้มีสิทธิ์แนบไฟล์: เจ้าของคำขอ (ผู้ยื่น) หรือเจ้าหน้าที่ / ทะเบียนหนังสือ: เจ้าหน้าที่เท่านั้น */
async function authorize(req: Request, db: D1Database, kind: string, ref: number) {
  if (kind === "request") {
    const row = await db.prepare("SELECT id, code, requester_id, ordered_at FROM requests WHERE id=?").bind(ref).first<{ id: number; code: string; requester_id: number; ordered_at: string }>();
    if (!row) throw new HttpError(404, "ไม่พบคำขอที่ระบุ");
    const staff = await currentStaff(req, db);
    const who = staff ? null : await requesterOf(req, db);
    if (!staff && (!who || who.id !== row.requester_id)) throw new HttpError(403, "แนบไฟล์ได้เฉพาะคำขอของท่านเอง");
    const year = Number(bkk(row.ordered_at).slice(0, 4)) + 543;
    return { year, prefix: row.code, actor: staff?.display_name ?? who!.full_name, requestId: row.id, letterId: null as number | null };
  }
  const staff = await requireStaff(req, db);
  const row = await db.prepare("SELECT id, direction, reg_no, year_be, secrecy FROM letters WHERE id=?").bind(ref).first<Record<string, any>>();
  if (!row) throw new HttpError(404, "ไม่พบหนังสือที่ระบุ");
  if (row.direction !== kind) throw new HttpError(400, "ประเภทหนังสือไม่ตรงกัน");
  if (row.secrecy !== "normal") throw new HttpError(400, "หนังสือชั้นความลับให้จัดเก็บแบบเอกสารกระดาษตามระเบียบว่าด้วยการรักษาความลับของทางราชการ ไม่อัปโหลดเข้าระบบ");
  return { year: row.year_be, prefix: `${kind === "in" ? "R" : "S"}${row.year_be}-${String(row.reg_no).padStart(4, "0")}`, actor: staff.display_name, requestId: null as number | null, letterId: row.id as number };
}

export async function handleGoogle(req: Request, env: GoogleEnv & { DB: D1Database }, p: string): Promise<Response | null> {
  const db = env.DB;
  const method = req.method;

  if (p === "/api/google/status" && method === "GET") {
    await requireStaff(req, db, ["head", "admin"]);
    const state = await getState(db);
    const settings = await getSettings(db);
    const pending = await db.prepare(`SELECT
        (SELECT COUNT(*) FROM requests WHERE updated_at > ?) AS requests,
        (SELECT COUNT(*) FROM usage_events WHERE id > ?) AS usage`).bind(state.requests ?? "", Number(state.usage ?? 0)).first();
    return json({
      enabled: googleEnabled(env), url_set: Boolean(env.GSYNC_URL), secret_set: Boolean(env.GSYNC_SECRET),
      last: state.last ? JSON.parse(state.last) : null, pending,
      sheet_url: settings.google_sheet_url, folder_url: settings.google_folder_url, bigdata_url: settings.bigdata_url,
    });
  }
  if (p === "/api/google/sync" && method === "POST") {
    await requireStaff(req, db, ["head", "admin"]);
    return json(await syncToSheets(db, env, "manual"));
  }
  if (p === "/api/google/ping" && method === "POST") {
    await requireStaff(req, db, ["admin"]);
    return json(await callScript(env, { action: "ping" }));
  }

  // ขอใบอนุญาตอัปโหลด: ตรวจสิทธิ์และขนาดก่อน แล้วให้เบราว์เซอร์ส่งไฟล์ตรงไปยัง Google
  if (p === "/api/files/ticket" && method === "POST") {
    if (!googleEnabled(env)) throw new HttpError(503, "ระบบจัดเก็บไฟล์ยังไม่เปิดใช้งาน กรุณาแนบเป็นลิงก์แทน");
    const b = await body(req);
    const kind = str(b.kind, 10) as Ticket["kind"];
    const ref = int(b.ref) ?? 0;
    if (!["request", "in", "out"].includes(kind) || ref <= 0) throw new HttpError(400, "ข้อมูลไฟล์แนบไม่ถูกต้อง");
    const size = int(b.size) ?? 0;
    const mime = str(b.mime, 120);
    if (size <= 0 || size > MAX_FILE_BYTES) throw new HttpError(400, "ไฟล์ต้องมีขนาดไม่เกิน 10 MB");
    if (!ALLOWED_MIME.test(mime)) throw new HttpError(400, "รองรับเฉพาะรูปภาพ PDF และไฟล์ Word / Excel / PowerPoint");
    const a = await authorize(req, db, kind, ref);
    if (a.requestId) {
      const n = await db.prepare("SELECT COUNT(*) AS n FROM attachments WHERE request_id=?").bind(a.requestId).first<{ n: number }>();
      if ((n?.n ?? 0) >= MAX_FILES_PER_REQUEST) throw new HttpError(409, `แนบไฟล์ได้ไม่เกิน ${MAX_FILES_PER_REQUEST} ไฟล์ต่อคำขอ`);
    }
    const t = { kind, ref, year: a.year, prefix: a.prefix, exp: Date.now() + TICKET_TTL_MS, max: MAX_FILE_BYTES };
    return json({ url: env.GSYNC_URL, ticket: { ...t, sig: await hmacHex(env.GSYNC_SECRET!, ticketMessage(t)) } });
  }

  // ยืนยันผลอัปโหลด: ตรวจใบอนุญาตและใบรับที่ Google ลงนาม แล้วบันทึกไฟล์แนบ
  if (p === "/api/files/confirm" && method === "POST") {
    if (!googleEnabled(env)) throw new HttpError(503, "ระบบจัดเก็บไฟล์ยังไม่เปิดใช้งาน");
    const b = await body<Record<string, any>>(req);
    const t = b.ticket ?? {};
    const tk = { kind: t.kind, ref: Number(t.ref), year: Number(t.year), prefix: String(t.prefix ?? ""), exp: Number(t.exp), max: Number(t.max) };
    const okTicket = typeof t.sig === "string" && safeEqual(t.sig, await hmacHex(env.GSYNC_SECRET!, ticketMessage(tk)));
    if (!okTicket || tk.exp < Date.now() - 5 * 60_000) throw new HttpError(400, "ใบอนุญาตอัปโหลดไม่ถูกต้องหรือหมดอายุ กรุณาแนบไฟล์ใหม่");
    const id = str(b.id, 100), fileUrl = str(b.url, 300), size = int(b.size) ?? 0;
    if (!/^[\w-]{10,}$/.test(id) || !/^https:\/\/drive\.google\.com\//.test(fileUrl)) throw new HttpError(400, "ข้อมูลไฟล์จาก Google ไม่ถูกต้อง");
    const okReceipt = typeof b.receipt === "string" && safeEqual(b.receipt, await hmacHex(env.GSYNC_SECRET!, receiptMessage(t.sig, id, fileUrl, size)));
    if (!okReceipt) throw new HttpError(400, "ไม่สามารถยืนยันไฟล์กับ Google ได้");
    const a = await authorize(req, db, tk.kind, tk.ref);
    const name = str(b.name, 200) || "ไฟล์แนบ";
    const now = nowIso();
    const stmts = [db.prepare("INSERT OR IGNORE INTO attachments (request_id, letter_id, name, mime, size, drive_id, url, uploaded_by, at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(a.requestId, a.letterId, name, str(b.mime, 120), size, id, fileUrl, a.actor, now)];
    if (a.requestId) stmts.push(db.prepare("UPDATE requests SET updated_at=? WHERE id=?").bind(now, a.requestId));
    if (a.letterId) stmts.push(db.prepare("UPDATE letters SET file_url=?, updated_at=? WHERE id=?").bind(fileUrl, now, a.letterId));
    await db.batch(stmts);
    if (a.requestId) await logEvent(db, a.requestId, a.actor, "file_attached", name);
    return json({ ok: true, id, url: fileUrl, name });
  }

  const m = /^\/api\/files\/(request|letter)\/(\d+)$/.exec(p);
  if (m && method === "GET") {
    const ref = Number(m[2]);
    if (m[1] === "request") {
      const staff = await currentStaff(req, db);
      if (!staff) {
        const who = await requesterOf(req, db);
        const own = who && (await db.prepare("SELECT 1 FROM requests WHERE id=? AND requester_id=?").bind(ref, who.id).first());
        if (!own) throw new HttpError(403, "ไม่มีสิทธิ์ดูไฟล์แนบของคำขอนี้");
      }
    } else await requireStaff(req, db);
    const { results } = await db.prepare(`SELECT id, name, mime, size, url, uploaded_by, at FROM attachments WHERE ${m[1] === "request" ? "request_id" : "letter_id"}=? ORDER BY id`).bind(ref).all();
    return json(results);
  }
  return null;
}
