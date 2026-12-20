// คลังแบบฟอร์มอ้างอิง (Reference library)
// แบบฟอร์ม/เอกสารตัวอย่างในโฟลเดอร์คอมพิวเตอร์หรือ Google Drive เป็น "ข้อมูลอ้างอิง" ไม่ใช่ต้นฉบับที่ระบบใช้งาน
// ระบบเก็บเฉพาะดัชนี (ชื่อ ที่อยู่ ขนาด วันที่) ให้เจ้าหน้าที่ค้นหาได้ ตัวไฟล์อยู่ที่เดิม:
//  - โฟลเดอร์คอมพิวเตอร์: เบราว์เซอร์ (Chrome/Edge) อ่านไฟล์จากเครื่องโดยตรงผ่าน File System Access API ไม่ส่งเนื้อไฟล์ขึ้นระบบ
//  - Google Drive: ดูตัวอย่าง/ดาวน์โหลดจาก Google Drive (ต้องมีสิทธิ์เข้าถึงไฟล์นั้น)
// ผู้ดูแลระบบเป็นผู้ตัดสินใจ "เลือกใช้" แบบฟอร์มใด พร้อมหมายเหตุ
import { callScript, type GoogleEnv } from "./google.ts";
import { body, HttpError, int, json, requireStaff, str } from "./http.ts";
import { nowIso } from "./util.ts";

export const MAX_FILES_PER_SOURCE = 20000;
export const MAX_FILES_PER_CHUNK = 500;

/** กลุ่มชนิดไฟล์สำหรับตัวกรอง */
export const FILE_TYPES: Record<string, { label: string; icon: string; ext: string[] }> = {
  word: { label: "Word", icon: "📝", ext: ["doc", "docx", "odt", "rtf", "dot", "dotx", "gdoc"] },
  excel: { label: "Excel", icon: "📊", ext: ["xls", "xlsx", "ods", "csv", "xlsm", "gsheet"] },
  pdf: { label: "PDF", icon: "📕", ext: ["pdf"] },
  slide: { label: "PowerPoint", icon: "📽️", ext: ["ppt", "pptx", "odp", "gslides"] },
  image: { label: "รูปภาพ", icon: "🖼️", ext: ["jpg", "jpeg", "png", "gif", "webp", "bmp", "heic"] },
};

export function extOf(name: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name);
  return m ? m[1].toLowerCase() : "";
}

export interface RefFileIn { path: string; name: string; ext: string; size: number | null; modified_at: string | null; drive_id: string | null }

/** ตรวจและทำความสะอาดรายการไฟล์ที่ส่งมา (ป้องกันที่อยู่แปลก ๆ เช่น ../ หรือขึ้นต้นด้วย /) */
export function cleanFiles(raw: unknown): RefFileIn[] {
  if (!Array.isArray(raw)) throw new HttpError(400, "รูปแบบรายการไฟล์ไม่ถูกต้อง");
  if (raw.length > MAX_FILES_PER_CHUNK) throw new HttpError(400, `ส่งได้ครั้งละไม่เกิน ${MAX_FILES_PER_CHUNK} ไฟล์`);
  const out: RefFileIn[] = [];
  for (const f of raw as Record<string, unknown>[]) {
    const path = str(f?.path, 500).replace(/\\/g, "/").replace(/\/{2,}/g, "/");
    if (!path || path.startsWith("/") || path.split("/").some((s) => !s || s === "." || s === "..")) continue;
    const name = path.split("/").pop()!.slice(0, 200);
    const size = int(f.size);
    const mod = str(f.modified_at, 30);
    const driveId = str(f.drive_id, 100);
    const given = str(f.ext, 10).toLowerCase();
    out.push({
      path, name, ext: /^(gdoc|gsheet|gslides)$/.test(given) ? given : extOf(name),
      size: size !== null && size >= 0 ? size : null,
      modified_at: /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(mod) ? mod : null,
      drive_id: /^[\w-]{10,100}$/.test(driveId) ? driveId : null,
    });
  }
  return out;
}

/** คำค้น: ทุกคำต้องพบในชื่อหรือที่อยู่ไฟล์ */
function searchWhere(q: string, args: unknown[]): string {
  const terms = q.split(/\s+/).map((t) => t.trim()).filter(Boolean).slice(0, 6);
  return terms.map((t) => {
    args.push(`%${t.replace(/[\\%_]/g, (c) => "\\" + c)}%`);
    return `(f.path LIKE ?${args.length} ESCAPE '\\')`;
  }).join(" AND ");
}

function upsertStmt(db: D1Database, sourceId: number, files: RefFileIn[], at: string) {
  return db.prepare(`INSERT INTO ref_files (source_id, path, name, ext, size, modified_at, drive_id, seen, updated_at)
    SELECT ?1, json_extract(value,'$.path'), json_extract(value,'$.name'), json_extract(value,'$.ext'), json_extract(value,'$.size'),
           json_extract(value,'$.modified_at'), json_extract(value,'$.drive_id'), 1, ?2 FROM json_each(?3) WHERE true
    ON CONFLICT(source_id, path) DO UPDATE SET name=excluded.name, ext=excluded.ext, size=excluded.size,
      modified_at=excluded.modified_at, drive_id=excluded.drive_id, seen=1, updated_at=excluded.updated_at`)
    .bind(sourceId, at, JSON.stringify(files));
}

function finishStmts(db: D1Database, sourceId: number, at: string, userId: number, device: string | null) {
  return [
    db.prepare("DELETE FROM ref_files WHERE source_id=? AND seen=0").bind(sourceId),
    db.prepare(`UPDATE ref_sources SET file_count=(SELECT COUNT(*) FROM ref_files WHERE source_id=?1), synced_at=?2, synced_by=?3,
      device=COALESCE(?4, device) WHERE id=?1`).bind(sourceId, at, userId, device),
  ];
}

const GDRIVE_RE = /^https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]{10,100})/;

export async function handleLibrary(req: Request, env: { DB: D1Database } & GoogleEnv, url: URL, p: string): Promise<Response | null> {
  const db = env.DB;
  const method = req.method;

  // ---------- แหล่งข้อมูล ----------
  if (p === "/api/library/sources" && method === "GET") {
    await requireStaff(req, db);
    const { results } = await db.prepare(`SELECT s.*, u.display_name AS synced_by_name,
        (SELECT COUNT(*) FROM ref_files f WHERE f.source_id=s.id AND f.status='selected') AS selected_count
      FROM ref_sources s LEFT JOIN staff_users u ON u.id=s.synced_by ORDER BY s.id`).all();
    return json({ sources: results, types: FILE_TYPES, max_files: MAX_FILES_PER_SOURCE, chunk: MAX_FILES_PER_CHUNK });
  }
  if (p === "/api/library/sources" && method === "POST") {
    await requireStaff(req, db, ["admin"]);
    const b = await body(req);
    const kind = b.kind === "gdrive" ? "gdrive" : b.kind === "local" ? "local" : "";
    const label = str(b.label, 80);
    let location = str(b.location, 300);
    if (!kind || !label) throw new HttpError(400, "กรุณาระบุชนิดและชื่อแหล่งข้อมูล");
    if (kind === "gdrive" && !GDRIVE_RE.test(location)) throw new HttpError(400, "ลิงก์โฟลเดอร์ Google Drive ไม่ถูกต้อง (ต้องขึ้นต้นด้วย https://drive.google.com/drive/folders/)");
    if (kind === "gdrive") location = location.split("?")[0];
    const r = await db.prepare("INSERT INTO ref_sources (kind, label, location, device, exclude) VALUES (?,?,?,?,?) RETURNING *")
      .bind(kind, label, location || null, str(b.device, 60) || null, str(b.exclude, 500) || null).first();
    return json({ source: r }, 201);
  }
  let m = p.match(/^\/api\/library\/sources\/(\d+)$/);
  if (m && method === "PATCH") {
    await requireStaff(req, db, ["admin"]);
    const b = await body(req);
    const r = await db.prepare(`UPDATE ref_sources SET label=COALESCE(?, label), location=COALESCE(?, location), device=COALESCE(?, device), exclude=COALESCE(?, exclude)
      WHERE id=? RETURNING *`).bind(str(b.label, 80) || null, typeof b.location === "string" ? str(b.location, 300) : null,
      typeof b.device === "string" ? str(b.device, 60) : null, typeof b.exclude === "string" ? str(b.exclude, 500) : null, Number(m[1])).first();
    if (!r) throw new HttpError(404, "ไม่พบแหล่งข้อมูล");
    return json({ source: r });
  }
  if (m && method === "DELETE") {
    await requireStaff(req, db, ["admin"]);
    const id = Number(m[1]);
    await db.batch([
      db.prepare("DELETE FROM ref_files WHERE source_id=?").bind(id),
      db.prepare("DELETE FROM ref_sources WHERE id=?").bind(id),
    ]);
    return json({ ok: true });
  }

  // ซิงก์ดัชนีจากโฟลเดอร์คอมพิวเตอร์ (เบราว์เซอร์ส่งรายการไฟล์มาเป็นชุด ๆ): reset ในชุดแรก, done ในชุดสุดท้าย
  m = p.match(/^\/api\/library\/sources\/(\d+)\/sync$/);
  if (m && method === "POST") {
    const who = await requireStaff(req, db, ["admin"]);
    const id = Number(m[1]);
    const src = await db.prepare("SELECT * FROM ref_sources WHERE id=?").bind(id).first<{ kind: string }>();
    if (!src) throw new HttpError(404, "ไม่พบแหล่งข้อมูล");
    if (src.kind !== "local") throw new HttpError(400, "แหล่งข้อมูลนี้ซิงก์จาก Google Drive");
    const b = await body(req);
    const files = cleanFiles(b.files ?? []);
    const at = nowIso();
    const stmts: D1PreparedStatement[] = [];
    if (b.reset === true) stmts.push(db.prepare("UPDATE ref_files SET seen=0 WHERE source_id=?").bind(id));
    if (files.length) stmts.push(upsertStmt(db, id, files, at));
    if (b.done === true) stmts.push(...finishStmts(db, id, at, who.id, str(b.device, 60) || null));
    if (stmts.length) await db.batch(stmts);
    const n = await db.prepare("SELECT COUNT(*) AS n FROM ref_files WHERE source_id=?").bind(id).first<{ n: number }>();
    if ((n?.n ?? 0) > MAX_FILES_PER_SOURCE) throw new HttpError(400, `โฟลเดอร์มีไฟล์เกิน ${MAX_FILES_PER_SOURCE.toLocaleString()} ไฟล์ กรุณาเลือกโฟลเดอร์ย่อยที่เป็นแบบฟอร์มโดยตรง`);
    return json({ ok: true, received: files.length, total: n?.n ?? 0 });
  }

  // ซิงก์ดัชนีจาก Google Drive ผ่าน Apps Script (ต้องเชื่อม Google แล้ว)
  m = p.match(/^\/api\/library\/sources\/(\d+)\/sync-drive$/);
  if (m && method === "POST") {
    const who = await requireStaff(req, db, ["admin"]);
    const id = Number(m[1]);
    const src = await db.prepare("SELECT * FROM ref_sources WHERE id=?").bind(id).first<{ kind: string; location: string; exclude: string | null }>();
    if (!src) throw new HttpError(404, "ไม่พบแหล่งข้อมูล");
    const fid = GDRIVE_RE.exec(src.location ?? "")?.[1];
    if (src.kind !== "gdrive" || !fid) throw new HttpError(400, "แหล่งข้อมูลนี้ไม่ใช่โฟลเดอร์ Google Drive");
    const r = await callScript(env, { action: "list_folder", folder_id: fid, max: MAX_FILES_PER_SOURCE }, 120000).catch((e: unknown) => {
      if (e instanceof HttpError && /ไม่รู้จักคำสั่ง/.test(e.message)) {
        throw new HttpError(502, "โค้ด Google Apps Script ยังเป็นรุ่นเก่า กรุณาคัดลอกโค้ดใหม่จากหน้าตั้งค่าระบบ › เชื่อม Google แล้ว Deploy เวอร์ชันใหม่");
      }
      throw e;
    });
    const ex = (src.exclude ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    const all = (r.files as Record<string, unknown>[] ?? []).filter((f) => !ex.some((k) => String(f.path ?? "").toLowerCase().includes(k)));
    const at = nowIso();
    const stmts: D1PreparedStatement[] = [db.prepare("UPDATE ref_files SET seen=0 WHERE source_id=?").bind(id)];
    for (let i = 0; i < all.length; i += MAX_FILES_PER_CHUNK) stmts.push(upsertStmt(db, id, cleanFiles(all.slice(i, i + MAX_FILES_PER_CHUNK)), at));
    stmts.push(...finishStmts(db, id, at, who.id, null));
    await db.batch(stmts);
    return json({ ok: true, total: all.length, truncated: Boolean(r.truncated) });
  }

  // ---------- ค้นหา / เรียกดูตามโฟลเดอร์ ----------
  if (p === "/api/library/files" && method === "GET") {
    await requireStaff(req, db);
    const q = str(url.searchParams.get("q"), 100);
    const source = int(url.searchParams.get("source"));
    const type = str(url.searchParams.get("type"), 10);
    const status = url.searchParams.get("status") === "selected" ? "selected" : "";
    const dir = str(url.searchParams.get("dir"), 500).replace(/^\/+|\/+$/g, "");
    const limit = Math.min(Math.max(int(url.searchParams.get("limit")) ?? 60, 1), 200);
    const offset = Math.max(int(url.searchParams.get("offset")) ?? 0, 0);
    const args: unknown[] = [];
    const where: string[] = [];
    if (source) { args.push(source); where.push(`f.source_id=?${args.length}`); }
    if (status) where.push("f.status='selected'");
    if (type && FILE_TYPES[type]) where.push(`f.ext IN (${FILE_TYPES[type].ext.map((e) => `'${e}'`).join(",")})`);
    else if (type === "other") where.push(`f.ext NOT IN (${Object.values(FILE_TYPES).flatMap((t) => t.ext).map((e) => `'${e}'`).join(",")})`);
    if (q) where.push(searchWhere(q, args));
    // เรียกดูโฟลเดอร์: แสดงเฉพาะไฟล์ในชั้นนั้น + รายชื่อโฟลเดอร์ย่อย
    let folders: { name: string; count: number }[] = [];
    if (source && !q && !status && !type) {
      const pre = dir ? `${dir}/` : "";
      const { results } = await db.prepare(`SELECT substr(path, ?2) AS rest FROM ref_files WHERE source_id=?1 AND (?3 = '' OR substr(path, 1, length(?3)) = ?3)`)
        .bind(source, pre.length + 1, pre).all<{ rest: string }>();
      const counts = new Map<string, number>();
      for (const r of results) { const i = r.rest.indexOf("/"); if (i > 0) counts.set(r.rest.slice(0, i), (counts.get(r.rest.slice(0, i)) ?? 0) + 1); }
      folders = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, "th"));
      args.push(pre); where.push(`substr(f.path, 1, length(?${args.length})) = ?${args.length} AND instr(substr(f.path, length(?${args.length}) + 1), '/') = 0`);
    }
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const [{ results: items }, total] = await Promise.all([
      db.prepare(`SELECT f.id, f.source_id, f.path, f.name, f.ext, f.size, f.modified_at, f.drive_id, f.status, f.note, s.kind, s.label AS source_label, s.device, s.location
        FROM ref_files f JOIN ref_sources s ON s.id=f.source_id ${w}
        ORDER BY (f.status='selected') DESC, f.name COLLATE NOCASE LIMIT ${limit} OFFSET ${offset}`).bind(...args).all(),
      db.prepare(`SELECT COUNT(*) AS n FROM ref_files f ${w}`).bind(...args).first<{ n: number }>(),
    ]);
    return json({ items, total: total?.n ?? 0, folders, dir });
  }

  // ผู้ดูแลระบบตัดสินใจ "เลือกใช้" แบบฟอร์ม + หมายเหตุ
  m = p.match(/^\/api\/library\/files\/(\d+)$/);
  if (m && method === "PATCH") {
    await requireStaff(req, db, ["admin"]);
    const b = await body(req);
    const status = b.status === "selected" ? "selected" : b.status === "ref" ? "ref" : null;
    const r = await db.prepare("UPDATE ref_files SET status=COALESCE(?, status), note=CASE WHEN ? THEN ? ELSE note END, updated_at=? WHERE id=? RETURNING id, status, note")
      .bind(status, typeof b.note === "string" ? 1 : 0, str(b.note, 500) || null, nowIso(), Number(m[1])).first();
    if (!r) throw new HttpError(404, "ไม่พบไฟล์");
    return json({ file: r });
  }
  return null;
}
