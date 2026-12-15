// PWK e-Saraban: ทะเบียนหนังสือรับ–ส่งอิเล็กทรอนิกส์ (FM-GA-01) ตาม SOP-GA-01
// จุดควบคุมภายในที่บังคับในระบบ:
//  1) หนังสือลับที่สุด: ไม่เก็บเรื่อง/ไฟล์ในระบบ ให้ดำเนินการแบบกระดาษ (ห้ามส่งทางอิเล็กทรอนิกส์)
//  2) หนังสือซ้ำ (เลขที่+ลงวันที่เดียวกัน): ใช้เลขรับเดิมและบันทึกเชื่อมโยง ไม่สร้างงานซ้ำ
//  3) ห้ามแก้ไขสาระของหนังสือหลังออกเลข: แก้ได้โดยยกเลิก (ระบุเหตุผล) แล้วลงทะเบียนใหม่อ้างอิงเลขเดิม
//  4) ทุกการกระทำบันทึกในปูมบันทึก (Audit Log)
import { body, getSettings, HttpError, int, json, requireStaff, str, type StaffUser } from "./http.ts";
import { SPEED_CLASSES, type SpeedClass } from "./rules.ts";
import { CHANNELS, letterSla, normalizeDocNo, RETENTION_OPTIONS, SECRECY, standardFileName, type Secrecy } from "./saraban.ts";
import { bkkDate, bkkLocalToIso, bkkMidnight, nowIso } from "./util.ts";

const TOP_SECRET_SUBJECT = "หนังสือลับที่สุด — ดำเนินการแบบกระดาษตามระเบียบว่าด้วยการรักษาความลับของทางราชการ";

const SELECT = `SELECT l.*, d.name AS owner_department, u.display_name AS created_by_name
  FROM letters l LEFT JOIN departments d ON d.id=l.owner_department_id LEFT JOIN staff_users u ON u.id=l.created_by`;

function holidaysOf(settings: Record<string, string>): Set<string> {
  return new Set((settings.holidays ?? "").split(/[\s,]+/).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)));
}

/** ซ่อนสาระของหนังสือลับจากรายการรวม (เห็นได้เฉพาะหัวหน้ากลุ่ม/ผู้ดูแลในหน้ารายละเอียด) */
function present(row: Record<string, unknown>, user: StaffUser, detail = false) {
  const secret = row.secrecy !== "normal";
  const canSee = detail && (user.role === "head" || user.role === "admin");
  const now = Date.now();
  const due = row.forward_due_at ? Date.parse(String(row.forward_due_at)) : null;
  const doneAt = row.forwarded_at ?? row.sent_at;
  const overdue = row.direction === "in" && due !== null && row.status !== "cancelled" &&
    (doneAt ? Date.parse(String(doneAt)) > due : now > due);
  return {
    ...row,
    subject: secret && !canSee && row.secrecy !== "top_secret" ? "🔒 หนังสือลับ (ดูรายละเอียดได้เฉพาะผู้มีสิทธิ์)" : row.subject,
    file_name: standardFileName(Number(row.year_be), row.direction as "in" | "out", Number(row.reg_no)),
    sla_overdue: overdue,
    sla_met: row.direction === "in" && doneAt && due !== null ? Date.parse(String(doneAt)) <= due : null,
  };
}

async function log(db: D1Database, id: number, actor: string, action: string, note?: string | null) {
  await db.prepare("INSERT INTO letter_events (letter_id, actor, action, note) VALUES (?,?,?,?)").bind(id, actor, action, note ?? null).run();
}

export { present as presentLetter, SELECT as LETTER_SELECT };

export async function handleLetters(req: Request, db: D1Database, url: URL, p: string): Promise<Response | null> {
  const method = req.method;

  // ---------- รายการ / ค้นหา ----------
  if (p === "/api/letters" && method === "GET") {
    const u = await requireStaff(req, db);
    const dir = url.searchParams.get("dir");
    const view = url.searchParams.get("view") ?? "open";
    const q = str(url.searchParams.get("q"), 100);
    const year = int(url.searchParams.get("year"));
    const where: string[] = [];
    const args: unknown[] = [];
    if (dir === "in" || dir === "out") { where.push("l.direction=?"); args.push(dir); }
    if (year) { where.push("l.year_be=?"); args.push(year); }
    if (view === "open") where.push("l.status IN ('registered','proposed','forwarded')");
    else if (view === "overdue")
    { where.push("l.direction='in' AND l.status IN ('registered','proposed') AND l.forward_due_at < ?"); args.push(nowIso()); }
    else if (view === "retention") {
      // บัญชีหนังสือครบอายุการเก็บ (เสนอคณะกรรมการทำลาย) ณ สิ้นปีปฏิทินปัจจุบัน
      const be = Number(bkkDate().slice(0, 4)) + 543;
      where.push("l.retention_years > 0 AND l.year_be + l.retention_years <= ? AND l.status <> 'cancelled'");
      args.push(be);
    }
    if (q) {
      where.push("(l.subject LIKE ? OR l.doc_no LIKE ? OR l.from_org LIKE ? OR l.to_org LIKE ? OR CAST(l.reg_no AS TEXT)=?)");
      args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, q);
    }
    const sql = `${SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY l.received_at DESC, l.id DESC LIMIT 300`;
    const { results } = await db.prepare(sql).bind(...args).all<Record<string, unknown>>();
    return json({ items: results.map((r) => present(r, u)) });
  }

  // ---------- สรุปตัวชี้วัด SOP-GA-01 (KPI มิติที่ 1) ----------
  if (p === "/api/letters/summary" && method === "GET") {
    await requireStaff(req, db);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("from") ?? "") ? url.searchParams.get("from")! : bkkDate().slice(0, 8) + "01";
    const to = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("to") ?? "") ? url.searchParams.get("to")! : bkkDate();
    const a = bkkMidnight(from).toISOString();
    const b = new Date(bkkMidnight(to).getTime() + 86400_000).toISOString();
    const row = await db.prepare(`SELECT
        SUM(direction='in') AS in_n, SUM(direction='out') AS out_n,
        SUM(direction='in' AND status='cancelled') AS in_cancelled,
        SUM(direction='in' AND status<>'cancelled' AND forwarded_at IS NOT NULL) AS forwarded,
        SUM(direction='in' AND status<>'cancelled' AND forwarded_at IS NOT NULL AND forwarded_at <= forward_due_at) AS on_time,
        SUM(direction='in' AND status IN ('registered','proposed')) AS waiting,
        SUM(direction='in' AND status IN ('registered','proposed') AND forward_due_at < ?3) AS overdue,
        SUM(direction='in' AND external_deadline IS NOT NULL AND status<>'cancelled') AS with_deadline,
        SUM(direction='in' AND external_deadline IS NOT NULL AND status='closed' AND closed_at <= external_deadline) AS deadline_met,
        SUM(secrecy='top_secret') AS top_secret
      FROM letters WHERE received_at >= ?1 AND received_at < ?2`).bind(a, b, nowIso()).first<Record<string, number | null>>();
    const n = (k: string) => Number(row?.[k] ?? 0);
    return json({
      from, to,
      incoming: n("in_n"), outgoing: n("out_n"), cancelled: n("in_cancelled"),
      forwarded: n("forwarded"), on_time: n("on_time"),
      on_time_pct: n("forwarded") ? (n("on_time") / n("forwarded")) * 100 : null,
      waiting: n("waiting"), overdue: n("overdue"),
      with_deadline: n("with_deadline"), deadline_met: n("deadline_met"),
      top_secret_paper_only: n("top_secret"),
      target_on_time_pct: 95,
    });
  }

  // ---------- ลงทะเบียนรับ / ออกเลขส่ง ----------
  if (p === "/api/letters" && method === "POST") {
    const u = await requireStaff(req, db);
    const r = await registerLetter(db, u, await body(req));
    return json(r, r.duplicate ? 200 : 201);
  }

  const m = /^\/api\/letters\/(\d+)(\/action)?$/.exec(p);
  if (!m) return null;
  const id = Number(m[1]);

  if (!m[2] && method === "GET") {
    const u = await requireStaff(req, db);
    const row = await db.prepare(`${SELECT} WHERE l.id=?`).bind(id).first<Record<string, unknown>>();
    if (!row) throw new HttpError(404, "ไม่พบหนังสือ");
    const { results: events } = await db.prepare("SELECT * FROM letter_events WHERE letter_id=? ORDER BY id").bind(id).all();
    return json({ ...present(row, u, true), events });
  }

  if (m[2] && method === "POST") {
    const u = await requireStaff(req, db);
    const b = await body(req);
    const action = str(b.action, 20);
    const cur = await db.prepare("SELECT * FROM letters WHERE id=?").bind(id).first<Record<string, unknown>>();
    if (!cur) throw new HttpError(404, "ไม่พบหนังสือ");
    if (cur.status === "cancelled" || cur.status === "closed") throw new HttpError(409, "หนังสือนี้ปิดหรือยกเลิกแล้ว ไม่สามารถดำเนินการต่อได้");
    const now = nowIso();
    const note = str(b.note, 1000);
    let sql = "";
    let args: unknown[] = [];
    switch (action) {
      case "propose": // เสนอผู้บริหารเกษียณสั่งการ
        if (cur.direction !== "in" || cur.status !== "registered") throw new HttpError(409, "ดำเนินการได้เฉพาะหนังสือรับที่เพิ่งลงทะเบียน");
        sql = "UPDATE letters SET status='proposed', proposed_at=?, updated_at=? WHERE id=?"; args = [now, now, id];
        break;
      case "forward": { // ส่งต่อเจ้าภาพพร้อมลายมือชื่อผู้รับเรื่อง
        if (cur.direction !== "in" || !["registered", "proposed"].includes(String(cur.status))) throw new HttpError(409, "หนังสือนี้ส่งต่อแล้ว");
        const dept = int(b.owner_department_id) ?? (cur.owner_department_id as number | null);
        const receivedBy = str(b.received_by, 120);
        if (!dept) throw new HttpError(400, "กรุณาระบุกลุ่มงาน/ฝ่ายที่เป็นเจ้าภาพ");
        if (!receivedBy) throw new HttpError(400, "กรุณาระบุชื่อผู้รับเรื่อง (แทนลายมือชื่อในสมุดส่งเอกสาร)");
        sql = `UPDATE letters SET status='forwarded', forwarded_at=?, owner_department_id=?, owner_person=COALESCE(?, owner_person),
               director_order=COALESCE(?, director_order), received_by=?, updated_at=? WHERE id=?`;
        args = [now, dept, str(b.owner_person, 120) || null, str(b.director_order, 1000) || null, receivedBy, now, id];
        break;
      }
      case "send": // หนังสือส่ง: บันทึกหลักฐานการส่ง
        if (cur.direction !== "out") throw new HttpError(409, "ใช้ได้เฉพาะหนังสือส่ง");
        if (!note) throw new HttpError(400, "กรุณาระบุหลักฐานการส่ง เช่น เลขไปรษณีย์ลงทะเบียน หรือเลขรับของหน่วยงานปลายทาง");
        sql = "UPDATE letters SET status='sent', sent_at=?, sent_evidence=?, updated_at=? WHERE id=?"; args = [now, note, now, id];
        break;
      case "close": // ปิดงาน: เจ้าภาพรายงานผล / ปลายทางยืนยันรับ
        if (cur.direction === "in" && cur.status !== "forwarded") throw new HttpError(409, "ต้องส่งต่อเจ้าภาพก่อนปิดงาน");
        sql = "UPDATE letters SET status='closed', closed_at=?, close_note=?, updated_at=? WHERE id=?"; args = [now, note || null, now, id];
        break;
      case "attach": { // แนบลิงก์ไฟล์สแกน (เฉพาะหนังสือไม่มีชั้นความลับ)
        const fileUrl = str(b.file_url, 500);
        if (!/^https:\/\//.test(fileUrl)) throw new HttpError(400, "ลิงก์ไฟล์ต้องขึ้นต้นด้วย https://");
        if (cur.secrecy !== "normal") throw new HttpError(400, "หนังสือที่มีชั้นความลับ ห้ามแนบไฟล์ผ่านช่องทางทั่วไป");
        sql = "UPDATE letters SET file_url=?, updated_at=? WHERE id=?"; args = [fileUrl, now, id];
        break;
      }
      case "cancel": // ยกเลิก (แทนการแก้ไขย้อนหลัง)
        if (note.length < 5) throw new HttpError(400, "กรุณาระบุเหตุผลการยกเลิก (การแก้ไขหนังสือหลังออกเลขต้องยกเลิกและลงทะเบียนใหม่)");
        sql = "UPDATE letters SET status='cancelled', cancel_reason=?, updated_at=? WHERE id=?"; args = [note, now, id];
        break;
      default:
        throw new HttpError(400, "คำสั่งไม่ถูกต้อง");
    }
    await db.prepare(sql).bind(...args).run();
    await log(db, id, u.display_name, action, note || str(b.received_by, 120) || null);
    const row = await db.prepare(`${SELECT} WHERE l.id=?`).bind(id).first<Record<string, unknown>>();
    return json(present(row!, u, true));
  }
  return null;
}

/** ลงทะเบียนรับ/ออกเลขส่ง 1 ฉบับ (ใช้ทั้งหน้าทะเบียนและการนำเข้าจากระบบอื่น) */
export async function registerLetter(db: D1Database, u: StaffUser, b: Record<string, unknown>, externalRef: string | null = null, maxBackfillDays = 7): Promise<{ duplicate: boolean; letter: Record<string, unknown> }> {
  const direction = b.direction === "out" ? "out" : "in";
  const settings = await getSettings(db);
  const secrecy = (SECRECY.some((s) => s.key === b.secrecy) ? b.secrecy : "normal") as Secrecy;
  const speed = (SPEED_CLASSES.some((s) => s.key === b.speed_class) ? b.speed_class : "normal") as SpeedClass;
  const channel = CHANNELS.some((c) => c.key === b.channel) ? String(b.channel) : "paper";
  let subject = str(b.subject, 300);
  let fileUrl = str(b.file_url, 500);
  if (secrecy === "top_secret") { subject = TOP_SECRET_SUBJECT; fileUrl = ""; }
  else if (!subject) throw new HttpError(400, "กรุณากรอกเรื่อง");
  if (fileUrl && !/^https:\/\//.test(fileUrl)) throw new HttpError(400, "ลิงก์ไฟล์ต้องขึ้นต้นด้วย https://");
  if (fileUrl && secrecy !== "normal") throw new HttpError(400, "หนังสือที่มีชั้นความลับ ห้ามแนบไฟล์ผ่านช่องทางทั่วไป ให้จัดเก็บในแฟ้มปกปิดจำกัดสิทธิ์");

  const now = nowIso();
  // วันเวลาที่หนังสือเข้า: ใช้เวลาปัจจุบัน หรือย้อนหลังได้ไม่เกิน 7 วัน (กรณีบันทึกเข้าระบบหลังระบบขัดข้อง)
  let receivedAt = now;
  if (b.received_at) {
    const iso = bkkLocalToIso(str(b.received_at, 20));
    if (!iso) throw new HttpError(400, "วันเวลาที่รับไม่ถูกต้อง");
    if (Date.parse(iso) > Date.now() + 5 * 60_000) throw new HttpError(400, "วันเวลาที่รับต้องไม่เกินเวลาปัจจุบัน");
    if (Date.now() - Date.parse(iso) > maxBackfillDays * 86400_000) throw new HttpError(400, `บันทึกย้อนหลังได้ไม่เกิน ${maxBackfillDays} วัน`);
    receivedAt = iso;
  }
  const docNo = str(b.doc_no, 80);
  const docDate = /^\d{4}-\d{2}-\d{2}$/.test(str(b.doc_date, 10)) ? str(b.doc_date, 10) : null;
  const docNoNorm = docNo ? normalizeDocNo(docNo) : null;

  if (direction === "in") {
    if (speed === "most_urgent" && !docNo) throw new HttpError(400, "หนังสือชั้นความเร็ว \"ด่วนที่สุด\" ต้องระบุเลขที่หนังสือ (ที่ ...) เพื่อใช้อ้างอิง");
    if (!str(b.from_org, 200)) throw new HttpError(400, "กรุณาระบุหน่วยงานผู้ส่ง (จาก)");
    // หนังสือซ้ำ: เชื่อมเลขรับเดิม ไม่ลงทะเบียนใหม่
    if (docNoNorm && docDate) {
      const dup = await db.prepare("SELECT id, year_be, reg_no FROM letters WHERE direction='in' AND doc_no_norm=? AND doc_date=? AND status<>'cancelled'")
        .bind(docNoNorm, docDate).first<{ id: number; year_be: number; reg_no: number }>();
      if (dup) {
        await log(db, dup.id, u.display_name, "duplicate_received", `ได้รับซ้ำทางช่องทาง ${CHANNELS.find((c) => c.key === channel)?.label}`);
        const row = await db.prepare(`${SELECT} WHERE l.id=?`).bind(dup.id).first<Record<string, unknown>>();
        return { duplicate: true, letter: present(row!, u) };
      }
    }
  } else if (!str(b.to_org, 200)) throw new HttpError(400, "กรุณาระบุหน่วยงานผู้รับ (ถึง)");

  if (externalRef) {
    const ext = await db.prepare(`${SELECT} WHERE l.external_ref=?`).bind(externalRef).first<Record<string, unknown>>();
    if (ext) return { duplicate: true, letter: present(ext, u) };
  }
  const sla = direction === "in" ? letterSla(receivedAt, speed, holidaysOf(settings)) : null;
  const yearBe = Number(new Date(Date.parse(receivedAt) + 7 * 3600_000).toISOString().slice(0, 4)) + 543;
  const deadline = b.external_deadline ? bkkLocalToIso(str(b.external_deadline, 20)) : null;
  const retention = RETENTION_OPTIONS.includes(Number(b.retention_years)) ? Number(b.retention_years) : 10;
  const replaces = int(b.replaces_id);

  let id = 0;
  for (let attempt = 0; attempt < 3 && !id; attempt++) {
    try {
      const r = await db.prepare(`INSERT INTO letters (direction, year_be, reg_no, registered_at, received_at, channel, doc_no, doc_no_norm, doc_date,
          from_org, to_org, subject, speed_class, secrecy, external_deadline, owner_department_id, owner_person, signer,
          sla_clock_start, ack_due_at, forward_due_at, status, replaces_id, request_id, file_url, retention_years, note, created_by, updated_at, external_ref)
        SELECT ?1, ?2, COALESCE(MAX(reg_no),0)+1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?3, ?28
        FROM letters WHERE direction=?1 AND year_be=?2 RETURNING id`)
        .bind(direction, yearBe, now, receivedAt, channel, docNo || null, docNoNorm, docDate,
          str(b.from_org, 200) || null, str(b.to_org, 200) || null, subject, speed, secrecy, deadline,
          int(b.owner_department_id), str(b.owner_person, 120) || null, str(b.signer, 120) || null,
          sla?.clockStart ?? null, sla?.ackDue ?? null, sla?.forwardDue ?? null,
          "registered", replaces, int(b.request_id), fileUrl || null, retention, str(b.note, 1000) || null, u.id || null, externalRef)
        .first<{ id: number }>();
      id = r?.id ?? 0;
    } catch (e) {
      if (!String(e).includes("UNIQUE")) throw e;
    }
  }
  if (!id) throw new HttpError(409, "ออกเลขทะเบียนไม่สำเร็จ กรุณาลองใหม่");
  if (direction === "out" && settings.doc_prefix && !docNo) {
    const row = await db.prepare("SELECT reg_no FROM letters WHERE id=?").bind(id).first<{ reg_no: number }>();
    const no = `${settings.doc_prefix}${row!.reg_no}`;
    await db.prepare("UPDATE letters SET doc_no=?, doc_no_norm=? WHERE id=?").bind(no, normalizeDocNo(no), id).run();
  }
  if (replaces) await log(db, replaces, u.display_name, "replaced_by", `ลงทะเบียนฉบับแก้ไขแทน (id ${id})`);
  await log(db, id, u.display_name, direction === "in" ? "registered" : "numbered", externalRef ? `นำเข้าจาก ${externalRef}` : sla?.afterHours ? "หนังสือเข้านอกเวลาราชการ: ยืนยันรับไม่เกิน 10.00 น. วันทำการถัดไป" : null);
const row = await db.prepare(`${SELECT} WHERE l.id=?`).bind(id).first<Record<string, unknown>>();
  return { duplicate: false, letter: present(row!, u, true) };
}
