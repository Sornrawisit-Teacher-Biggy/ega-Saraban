// การแลกเปลี่ยนข้อมูลหนังสือราชการกับระบบอื่น โดยไม่ต้องแปลงข้อมูลซ้ำซ้อน
//  1) E-Saraban หลักของโรงเรียน (PWK Smart School, Worker "esaraban"): ใช้ชื่อช่องข้อมูลและรหัสชุดเดียวกัน
//     kind incoming/outgoing, urgency normal/urgent/very/immediate, secrecy normal/confidential/secret/top_secret,
//     data.{number, orderYear, reference, documentDate, receivedDate, source, recipient, channel, due, detail}
//  2) Smart Office สพม.สุรินทร์ / ระบบรับ-ส่งหนังสือของหน่วยงานต้นสังกัด: ยังไม่มี API สาธารณะ
//     จึงรองรับการ "คัดลอกข้อความรายละเอียดหนังสือมาวาง" แล้วแยกช่องข้อมูลให้อัตโนมัติ
//  3) ทะเบียนหนังสือรับ/ส่งตามแบบท้ายระเบียบงานสารบรรณ (CSV) สำหรับ Google Sheets / Excel
import { getSettings, HttpError, json, body, requireStaff, str, int, currentStaff, type StaffUser } from "./http.ts";
import { registerLetter, LETTER_SELECT } from "./letters.ts";
import { normalizeDocNo } from "./saraban.ts";
import { hashPin, nowIso, randomToken, timingSafeEqual } from "./util.ts";
import type { SpeedClass } from "./rules.ts";

export const EXCHANGE_SCHEMA = "pwk-saraban-exchange/1";

/** ชั้นความเร็ว: ระบบนี้ ↔ E-Saraban หลัก */
export const URGENCY_OUT: Record<SpeedClass, string> = { normal: "normal", urgent: "urgent", very_urgent: "very", most_urgent: "immediate" };
export const URGENCY_IN: Record<string, SpeedClass> = {
  normal: "normal", urgent: "urgent", very: "very_urgent", immediate: "most_urgent",
  very_urgent: "very_urgent", most_urgent: "most_urgent",
  "ปกติ": "normal", "ด่วน": "urgent", "ด่วนมาก": "very_urgent", "ด่วนที่สุด": "most_urgent",
};
const SECRECY_TH: Record<string, string> = { "ลับ": "confidential", "ลับมาก": "secret", "ลับที่สุด": "top_secret" };
const SECRECY_KEYS = ["normal", "confidential", "secret", "top_secret"];

export interface ExchangeLetter {
  schema?: string;
  id?: string;
  kind: "incoming" | "outgoing";
  title: string;
  unit?: string;
  data: {
    number?: string; orderYear?: string; reference?: string; documentDate?: string; receivedDate?: string;
    source?: string; recipient?: string; channel?: string; urgency?: string; secrecy?: string; due?: string; detail?: string;
    fileUrl?: string; status?: string;
  };
}

const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** แถวในตาราง letters → รูปแบบแลกเปลี่ยน (ซ่อนสาระของหนังสือลับเสมอ) */
export function toExchange(row: Record<string, any>, sourceSystem = "ega"): ExchangeLetter {
  const secret = row.secrecy && row.secrecy !== "normal";
  const bkk = (iso: string | null) => (iso ? new Date(Date.parse(iso) + 7 * 3600_000).toISOString().slice(0, 10) : "");
  return {
    schema: EXCHANGE_SCHEMA,
    id: `${sourceSystem}:${row.id}`,
    kind: row.direction === "out" ? "outgoing" : "incoming",
    title: secret ? "หนังสือที่มีชั้นความลับ (ดูต้นฉบับที่ทะเบียนลับ)" : String(row.subject ?? ""),
    unit: row.owner_department ?? "",
    data: {
      number: String(row.reg_no ?? ""),
      orderYear: String(row.year_be ?? ""),
      reference: row.doc_no ?? "",
      documentDate: row.doc_date ?? "",
      receivedDate: row.direction === "in" ? bkk(row.received_at) : "",
      source: row.from_org ?? "",
      recipient: row.to_org ?? "",
      channel: row.channel ?? "",
      urgency: URGENCY_OUT[row.speed_class as SpeedClass] ?? "normal",
      secrecy: row.secrecy ?? "normal",
      due: row.external_deadline ? bkk(row.external_deadline) : "",
      detail: secret ? "" : row.note ?? "",
      fileUrl: secret ? "" : row.file_url ?? "",
      status: row.status ?? "",
    },
  };
}

/** รูปแบบแลกเปลี่ยน → ข้อมูลสำหรับ registerLetter */
export function fromExchange(x: ExchangeLetter): Record<string, unknown> {
  if (!x || (x.kind !== "incoming" && x.kind !== "outgoing")) throw new HttpError(400, "ข้อมูลนำเข้าต้องระบุ kind เป็น incoming หรือ outgoing");
  const d = x.data ?? {};
  const secrecy = SECRECY_KEYS.includes(String(d.secrecy)) ? d.secrecy : SECRECY_TH[String(d.secrecy)] ?? "normal";
  return {
    direction: x.kind === "outgoing" ? "out" : "in",
    subject: str(x.title, 300),
    doc_no: str(d.reference, 80),
    doc_date: isDate(d.documentDate) ? d.documentDate : "",
    received_at: isDate(d.receivedDate) ? `${d.receivedDate}T08:30` : "",
    from_org: str(d.source, 200),
    to_org: str(d.recipient, 200),
    channel: ["amss", "email", "paper", "other"].includes(String(d.channel)) ? d.channel : "other",
    speed_class: URGENCY_IN[String(d.urgency ?? "normal")] ?? "normal",
    secrecy,
    external_deadline: isDate(d.due) ? `${d.due}T16:30` : "",
    file_url: str(d.fileUrl, 500),
    note: str(d.detail, 1000),
  };
}

// ---------- แยกข้อความที่คัดลอกจาก Smart Office / AMSS++ / หนังสือ PDF ----------
const TH_DIGIT = /[๐-๙]/g;
const toArabic = (s: string) => s.replace(TH_DIGIT, (c) => String(c.charCodeAt(0) - 0x0e50));
const MONTHS: [RegExp, number][] = [
  [/^ม\.?ค\.?$|^มกรา/, 1], [/^ก\.?พ\.?$|^กุมภา/, 2], [/^มี\.?ค\.?$|^มีนา/, 3], [/^เม\.?ย\.?$|^เมษา/, 4],
  [/^พ\.?ค\.?$|^พฤษภา/, 5], [/^มิ\.?ย\.?$|^มิถุนา/, 6], [/^ก\.?ค\.?$|^กรกฎา/, 7], [/^ส\.?ค\.?$|^สิงหา/, 8],
  [/^ก\.?ย\.?$|^กันยา/, 9], [/^ต\.?ค\.?$|^ตุลา/, 10], [/^พ\.?ย\.?$|^พฤศจิกา/, 11], [/^ธ\.?ค\.?$|^ธันวา/, 12],
];

/** "15 ธันวาคม 2569" / "15 ธ.ค. 69" / "15/12/2569" → "2026-12-15" */
export function parseThaiDate(text: string): string | null {
  const t = toArabic(text).trim();
  let m = /(\d{1,2})\s*([ก-๙.]+)\s*(?:พ\.?ศ\.?\s*)?(\d{2,4})/.exec(t);
  let d: number, mo: number | undefined, y: number;
  if (m) {
    d = Number(m[1]);
    mo = MONTHS.find(([re]) => re.test(m![2]))?.[1];
    y = Number(m[3]);
  } else {
    m = /(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/.exec(t);
    if (!m) return null;
    d = Number(m[1]); mo = Number(m[2]); y = Number(m[3]);
  }
  if (!mo || d < 1 || d > 31 || mo > 12) return null;
  if (y < 100) y += 2500;
  if (y > 2400) y -= 543;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export interface ParsedLetter {
  doc_no?: string; doc_date?: string; subject?: string; from_org?: string; to_org?: string;
  speed_class?: SpeedClass; secrecy?: string; external_deadline?: string; found: string[];
}

/** แยกช่องข้อมูลจากข้อความที่ผู้ใช้คัดลอกมาวาง (หน้ารายละเอียดหนังสือใน Smart Office / ข้อความในหนังสือ) */
export function parseLetterText(raw: string): ParsedLetter {
  const text = toArabic(raw.replace(/\r/g, "")).replace(/[ \t ]+/g, " ");
  const out: ParsedLetter = { found: [] };
  const grab = (re: RegExp) => re.exec(text)?.[1]?.trim().replace(/\s+/g, " ");
  const stop = "(?=\\n|ลงวันที่|วันที่|เรื่อง|เรียน|จาก|$)";

  const no = grab(new RegExp(`(?:เลขที่หนังสือ|เลขที่|^ที่|\\nที่)\\s*[:：]?\\s*((?:ศธ|สพม|ที่)?[^\\n]{2,60}?)\\s*${stop}`, "m"));
  if (no) { out.doc_no = no.replace(/^ที่\s*/, ""); out.found.push("doc_no"); }
  const date = grab(/(?:ลงวันที่|วันที่หนังสือ|ลว\.)\s*[:：]?\s*([^\n]{4,40})/);
  const dd = date ? parseThaiDate(date) : null;
  if (dd) { out.doc_date = dd; out.found.push("doc_date"); }
  const subj = grab(/^\s*เรื่อง\s*[:：]?\s*([^\n]{3,300})/m);
  if (subj) { out.subject = subj; out.found.push("subject"); }
  const from = grab(/^\s*(?:จาก|หน่วยงานผู้ส่ง|ส่วนราชการ|ผู้ส่ง)\s*[:：]?\s*([^\n]{2,200})/m);
  if (from) { out.from_org = from; out.found.push("from_org"); }
  const to = grab(/^\s*(?:เรียน|ถึง|หน่วยงานผู้รับ)\s*[:：]?\s*([^\n]{2,200})/m);
  if (to) { out.to_org = to; out.found.push("to_org"); }
  const speed = /ด่วนที่สุด/.test(text) ? "most_urgent" : /ด่วนมาก/.test(text) ? "very_urgent" : /(?:^|\s|ชั้นความเร็ว\s*[:：]?\s*)ด่วน(?:\s|$)/m.test(text) ? "urgent" : null;
  if (speed) { out.speed_class = speed; out.found.push("speed_class"); }
  const sec = /ลับที่สุด/.test(text) ? "top_secret" : /ลับมาก/.test(text) ? "secret" : /(?:^|\s|ชั้นความลับ\s*[:：]?\s*)ลับ(?:\s|$)/m.test(text) ? "confidential" : null;
  if (sec) { out.secrecy = sec; out.found.push("secrecy"); }
  const due = grab(/(?:ภายในวันที่|ภายใน|กำหนดส่ง|ส่งภายใน)\s*[:：]?\s*([^\n]{4,40})/);
  const dueD = due ? parseThaiDate(due) : null;
  if (dueD) { out.external_deadline = `${dueD}T16:30`; out.found.push("external_deadline"); }
  return out;
}

// ---------- ทะเบียนหนังสือตามแบบท้ายระเบียบงานสารบรรณ ----------
export const REGISTER_COLUMNS = {
  in: ["เลขทะเบียนรับ", "ที่", "ลงวันที่", "จาก", "ถึง", "เรื่อง", "การปฏิบัติ", "หมายเหตุ"],
  out: ["เลขทะเบียนส่ง", "ที่", "ลงวันที่", "จาก", "ถึง", "เรื่อง", "การปฏิบัติ", "หมายเหตุ"],
};
const STATUS_TH: Record<string, string> = {
  registered: "ลงทะเบียนแล้ว", proposed: "เสนอเกษียณสั่งการ", forwarded: "ส่งต่อเจ้าภาพแล้ว", sent: "ส่งออกแล้ว", closed: "ปิดงาน", cancelled: "ยกเลิก",
};

export function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function registerCsvRow(row: Record<string, any>, school: string): string[] {
  const secret = row.secrecy !== "normal";
  const action = [STATUS_TH[row.status] ?? row.status, row.owner_department, row.received_by ? `ผู้รับ ${row.received_by}` : "", row.sent_evidence ?? ""]
    .filter(Boolean).join(" · ");
  return [
    `${row.reg_no}/${row.year_be}`,
    row.doc_no ?? "",
    row.doc_date ?? "",
    row.direction === "in" ? row.from_org ?? "" : school,
    row.direction === "in" ? school : row.to_org ?? "",
    secret ? "(หนังสือที่มีชั้นความลับ)" : row.subject,
    action,
    [row.cancel_reason ? `ยกเลิก: ${row.cancel_reason}` : "", row.external_ref ? `อ้างอิง ${row.external_ref}` : ""].filter(Boolean).join(" "),
  ];
}

/** CSV อย่างง่าย (รองรับเครื่องหมายคำพูด) */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

/** CSV ทะเบียนตามแบบระเบียบ → รายการแลกเปลี่ยน */
export function csvToExchange(text: string): ExchangeLetter[] {
  const [head, ...rows] = parseCsv(text);
  if (!head) return [];
  const idx = (names: string[]) => head.findIndex((h) => names.includes(h.trim()));
  const iReg = idx(["เลขทะเบียนรับ", "เลขทะเบียนส่ง", "เลขรับ"]);
  const kind: "incoming" | "outgoing" = head.some((h) => h.includes("ทะเบียนส่ง")) ? "outgoing" : "incoming";
  const iNo = idx(["ที่", "เลขที่หนังสือ"]), iDate = idx(["ลงวันที่", "วันที่หนังสือ"]), iFrom = idx(["จาก"]), iTo = idx(["ถึง"]),
    iSubj = idx(["เรื่อง"]), iNote = idx(["หมายเหตุ"]), iSpeed = idx(["ชั้นความเร็ว"]), iSec = idx(["ชั้นความลับ"]);
  if (iSubj < 0) throw new HttpError(400, "ไฟล์ CSV ต้องมีคอลัมน์ \"เรื่อง\" ตามแบบทะเบียนหนังสือ");
  return rows.map((r) => {
    const get = (i: number) => (i >= 0 ? (r[i] ?? "").trim() : "");
    const dateRaw = get(iDate);
    return {
      kind,
      id: iReg >= 0 && get(iReg) ? `csv:${kind}:${get(iReg)}` : undefined,
      title: get(iSubj),
      data: {
        reference: get(iNo),
        documentDate: isDate(dateRaw) ? dateRaw : parseThaiDate(dateRaw) ?? "",
        source: get(iFrom), recipient: get(iTo), detail: get(iNote),
        urgency: get(iSpeed) || "normal", secrecy: get(iSec) || "normal",
      },
    };
  }).filter((x) => x.title);
}

// ---------- สิทธิ์: เจ้าหน้าที่ (คุกกี้) หรือกุญแจ API สำหรับระบบอื่น ----------
async function exchangeActor(req: Request, db: D1Database): Promise<StaffUser> {
  const key = req.headers.get("x-api-key");
  if (key) {
    const s = await getSettings(db);
    const [salt, hash] = (s.exchange_key_hash ?? "").split(":");
    if (!salt || !hash || !timingSafeEqual(await hashPin(key, salt), hash)) throw new HttpError(401, "กุญแจเชื่อมต่อระบบ (API key) ไม่ถูกต้อง");
    return { id: 0, username: "api", display_name: "ระบบเชื่อมต่อ (API)", role: "staff", daily_capacity_min: 0 };
  }
  const u = await currentStaff(req, db);
  if (!u) throw new HttpError(401, "กรุณาเข้าสู่ระบบ หรือส่งกุญแจเชื่อมต่อระบบ (x-api-key)");
  return u;
}

async function importItems(db: D1Database, actor: StaffUser, items: ExchangeLetter[]) {
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, "ไม่พบรายการหนังสือที่จะนำเข้า");
  if (items.length > 200) throw new HttpError(400, "นำเข้าได้ครั้งละไม่เกิน 200 รายการ");
  const result = { created: 0, duplicate: 0, failed: [] as { index: number; title: string; error: string }[] };
  for (const [i, x] of items.entries()) {
    try {
      const ref = x.id ? str(x.id, 120) : null;
      if (ref?.startsWith("ega:")) { result.duplicate++; continue; } // ข้อมูลของระบบนี้เอง
      const r = await registerLetter(db, actor, fromExchange(x), ref, 400);
      r.duplicate ? result.duplicate++ : result.created++;
    } catch (e) {
      result.failed.push({ index: i + 1, title: str(x?.title, 80), error: e instanceof HttpError ? e.message : "นำเข้าไม่สำเร็จ" });
    }
  }
  return result;
}

export async function handleExchange(req: Request, db: D1Database, url: URL, p: string, school: string): Promise<Response | null> {
  const method = req.method;

  // ส่งออกรูปแบบแลกเปลี่ยน (JSON) — ให้ E-Saraban หลักดึงไปใช้
  if (p === "/api/exchange/letters" && method === "GET") {
    await exchangeActor(req, db);
    const since = str(url.searchParams.get("since"), 30);
    const dir = url.searchParams.get("dir");
    const where = ["1=1"], args: unknown[] = [];
    if (since) { where.push("l.updated_at >= ?"); args.push(since); }
    if (dir === "in" || dir === "out") { where.push("l.direction=?"); args.push(dir); }
    const { results } = await db.prepare(`${LETTER_SELECT} WHERE ${where.join(" AND ")} ORDER BY l.updated_at LIMIT 1000`).bind(...args).all<Record<string, any>>();
    return json({ schema: EXCHANGE_SCHEMA, generated_at: nowIso(), school, items: results.map((r) => toExchange(r)) });
  }

  // นำเข้า (JSON รูปแบบแลกเปลี่ยน หรือข้อความ CSV ทะเบียนตามระเบียบ)
  if (p === "/api/exchange/letters" && method === "POST") {
    const actor = await exchangeActor(req, db);
    const b = await body<{ items?: ExchangeLetter[]; csv?: string }>(req);
    const items = typeof b.csv === "string" ? csvToExchange(b.csv.slice(0, 2_000_000)) : b.items ?? [];
    return json(await importItems(db, actor, items));
  }

  // ทะเบียนหนังสือรับ/ส่งตามแบบท้ายระเบียบงานสารบรรณ (CSV เปิดด้วย Google Sheets / Excel ได้ทันที)
  if (p === "/api/exchange/register.csv" && method === "GET") {
    await exchangeActor(req, db);
    const dir = url.searchParams.get("dir") === "out" ? "out" : "in";
    const year = int(url.searchParams.get("year"));
    const { results } = await db.prepare(`${LETTER_SELECT} WHERE l.direction=? ${year ? "AND l.year_be=?" : ""} ORDER BY l.year_be, l.reg_no`)
      .bind(...(year ? [dir, year] : [dir])).all<Record<string, any>>();
    const lines = [REGISTER_COLUMNS[dir], ...results.map((r) => registerCsvRow(r, school))].map((r) => r.map(csvCell).join(","));
    return new Response("﻿" + lines.join("\n"), {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="register-${dir}${year ? "-" + year : ""}.csv"` },
    });
  }

  // แยกข้อความที่คัดลอกมาจาก Smart Office / หนังสือ เพื่อกรอกแบบลงทะเบียนอัตโนมัติ
  if (p === "/api/exchange/parse" && method === "POST") {
    await requireStaff(req, db);
    const b = await body(req);
    const parsed = parseLetterText(str(b.text, 8000));
    const dup = parsed.doc_no && parsed.doc_date
      ? await db.prepare(`${LETTER_SELECT} WHERE l.direction='in' AND l.doc_no_norm=? AND l.doc_date=? AND l.status<>'cancelled'`)
        .bind(normalizeDocNo(parsed.doc_no), parsed.doc_date).first<Record<string, any>>()
      : null;
    return json({ ...parsed, duplicate_of: dup ? { id: dup.id, reg: `${dup.reg_no}/${dup.year_be}` } : null });
  }

  // ออกกุญแจเชื่อมต่อระบบใหม่ (แสดงครั้งเดียว เก็บเฉพาะค่าแฮช)
  if (p === "/api/exchange/key" && method === "POST") {
    await requireStaff(req, db, ["admin"]);
    const key = `pwk_${randomToken(24)}`;
    const salt = randomToken(12);
    await db.prepare("INSERT INTO settings (key, value) VALUES ('exchange_key_hash', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .bind(`${salt}:${await hashPin(key, salt)}`).run();
    return json({ key });
  }
  if (p === "/api/exchange/key" && method === "DELETE") {
    await requireStaff(req, db, ["admin"]);
    await db.prepare("UPDATE settings SET value='' WHERE key='exchange_key_hash'").run();
    return json({ ok: true });
  }
  return null;
}

