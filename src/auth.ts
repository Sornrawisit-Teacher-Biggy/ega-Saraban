// มาตรฐานการเข้าสู่ระบบหลังบ้าน (PWK Admin Standard v1) — ใช้แบบเดียวกันทุกโครงการ
//  - บัญชีผู้ดูแลหลัก: ชื่อผู้ใช้ Admin424 (ไม่แยกตัวพิมพ์เล็ก/ใหญ่) มีบัญชีเดียว ลบ/ระงับ/ลดสิทธิ์ไม่ได้
//    รหัสผ่านเปลี่ยนได้โดยเจ้าของบัญชีเท่านั้น และไม่เก็บรหัสผ่านไว้ในซอร์สโค้ด (เก็บเฉพาะค่าแฮช PBKDF2 ในฐานข้อมูล)
//  - ผู้ดูแลระบบ (admin) เพิ่ม/แก้ไข/ระงับ/ลบบัญชีผู้ใช้และทีมงาน และตั้งรหัสผ่านใหม่ให้ได้
//  - ทุกคนเปลี่ยนรหัสผ่านของตนเองได้
//  - รหัสผ่าน 8–64 ตัวอักษร มีทั้งตัวอักษรภาษาอังกฤษและตัวเลข
//  - ผิดเกิน 8 ครั้ง/15 นาที ต่อบัญชี+เครื่อง (30 ครั้งต่อเครื่อง) ระงับชั่วคราว · เซสชัน 12 ชั่วโมง (คุกกี้ HttpOnly, SameSite=Strict)
import { body, HttpError, int, json, requireStaff, str, type Role, type StaffUser } from "./http.ts";
import { hashPin, nowIso, randomToken, timingSafeEqual } from "./util.ts";

export const OWNER_USERNAME = "admin424";
export const OWNER_LABEL = "Admin424";
export const ROLES: Role[] = ["staff", "head", "admin"];
const USERNAME_RE = /^[a-z0-9_.-]{3,40}$/;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_PER_USER = 8;
const LOGIN_MAX_PER_IP = 30;
const SESSION_HOURS = 12;

// ตั้งรหัสผ่านบัญชีผู้ดูแลหลักครั้งเดียว ผ่าน HTTPS (ไม่เก็บรหัสผ่านในซอร์สโค้ด): เก็บเฉพาะ SHA-256 ของรหัสใช้ครั้งเดียวแบบสุ่ม
// ใช้แล้วหรือพ้นกำหนดจะใช้ไม่ได้อีก
const PROVISION_TOKEN_SHA256 = "55186e677387b7234b2d8b5125a7379d6031f888dcc7271140ac88d61e6397fb";
const PROVISION_UNTIL = "2026-12-27T00:00:00Z";

export function passwordProblem(pw: string): string {
  if (pw.length < 8 || pw.length > 64) return "รหัสผ่านต้องมีความยาว 8–64 ตัวอักษร";
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return "รหัสผ่านต้องมีทั้งตัวอักษรภาษาอังกฤษและตัวเลข";
  if (/\s/.test(pw)) return "รหัสผ่านต้องไม่มีช่องว่าง";
  return "";
}
export const normUsername = (v: unknown) => str(v, 40).toLowerCase();
function checkUsername(u: string) {
  if (!USERNAME_RE.test(u)) throw new HttpError(400, "ชื่อผู้ใช้ต้องเป็นภาษาอังกฤษ ตัวเลข หรือ . _ - ยาว 3–40 ตัวอักษร");
}
function checkPassword(pw: string) {
  const e = passwordProblem(pw);
  if (e) throw new HttpError(400, e);
}
async function sha256Hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function newHash(pw: string) {
  const salt = randomToken(12);
  return { salt, hash: await hashPin(pw, salt) };
}

export interface AuthEnv { DB: D1Database; ADMIN_PASSWORD?: string }

/** ยังไม่มีผู้ใช้และตั้ง Secret ADMIN_PASSWORD ไว้: สร้างบัญชีผู้ดูแลหลัก Admin424 ให้อัตโนมัติ (คืนค่า true เมื่อมีผู้ใช้แล้ว) */
export async function ensureOwner(db: D1Database, env: AuthEnv, seed: (db: D1Database) => D1PreparedStatement[]): Promise<boolean> {
  const n = await db.prepare("SELECT COUNT(*) AS n FROM staff_users").first<{ n: number }>();
  if ((n?.n ?? 0) > 0) return true;
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 6) return false;
  const { salt, hash } = await newHash(env.ADMIN_PASSWORD);
  try {
    await db.batch([
      db.prepare("INSERT INTO staff_users (username, display_name, role, pin_hash, salt, is_owner, password_changed_at) VALUES (?, 'ผู้ดูแลระบบ', 'admin', ?, ?, 1, ?)")
        .bind(OWNER_USERNAME, hash, salt, nowIso()),
      ...seed(db),
    ]);
  } catch (e) {
    if (!String(e).includes("UNIQUE")) throw e; // คำขอพร้อมกันสร้างไปแล้ว
  }
  return true;
}

interface Target { id: number; username: string; role: Role; active: number; is_owner: number }
async function target(db: D1Database, id: number): Promise<Target> {
  const t = await db.prepare("SELECT id, username, role, active, is_owner FROM staff_users WHERE id=? AND deleted_at IS NULL").bind(id).first<Target>();
  if (!t) throw new HttpError(404, "ไม่พบบัญชีผู้ใช้ที่ระบุ");
  return t;
}
async function otherActiveAdmins(db: D1Database, id: number) {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM staff_users WHERE role='admin' AND active=1 AND deleted_at IS NULL AND id<>?").bind(id).first<{ n: number }>();
  return r?.n ?? 0;
}
const sessionCookie = (token: string, secure: boolean) =>
  `sid=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}${secure ? "; Secure" : ""}`;
const sidOf = (req: Request) => /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.get("cookie") ?? "")?.[1] ?? "";

export async function handleAuth(req: Request, env: AuthEnv, url: URL, p: string, seed: (db: D1Database) => D1PreparedStatement[]): Promise<Response | null> {
  const db = env.DB;
  const method = req.method;

  // ---------- ตั้งค่าครั้งแรก: สร้างบัญชีผู้ดูแลหลัก Admin424 ----------
  if (p === "/api/setup" && method === "POST") {
    const b = await body(req);
    const pw = str(b.password ?? b.pin, 64);
    checkPassword(pw);
    const { salt, hash } = await newHash(pw);
    // สร้างได้เฉพาะเมื่อยังไม่มีผู้ใช้เลย (ตรวจและเพิ่มในคำสั่งเดียว ป้องกันการกดพร้อมกันจากสองเครื่อง)
    const ins = await db.prepare(`INSERT INTO staff_users (username, display_name, role, pin_hash, salt, is_owner, password_changed_at)
        SELECT ?, ?, 'admin', ?, ?, 1, ? WHERE NOT EXISTS (SELECT 1 FROM staff_users)`)
      .bind(OWNER_USERNAME, str(b.display_name, 120) || "ผู้ดูแลระบบ", hash, salt, nowIso()).run();
    if (!ins.meta.changes) throw new HttpError(409, "ระบบได้รับการตั้งค่าเรียบร้อยแล้ว");
    await db.batch(seed(db));
    return json({ ok: true, username: OWNER_LABEL });
  }

  // ---------- เข้าสู่ระบบ ----------
  if (p === "/api/login" && method === "POST") {
    await ensureOwner(db, env, seed);
    const b = await body(req);
    const username = normUsername(b.username);
    const pw = str(b.password ?? b.pin, 64);
    if (!username || !pw) throw new HttpError(400, "กรุณากรอกชื่อผู้ใช้และรหัสผ่าน");
    // ป้องกันการเดารหัสผ่าน: นับต่อ "บัญชี+เครื่อง" (ผู้อื่นจึงล็อกบัญชีผู้ดูแลจากเครื่องตนเองไม่ได้) และต่อเครื่องรวมทุกบัญชี
    const ip = req.headers.get("cf-connecting-ip") ?? "local";
    const userKey = `u:${username}|${ip}`;
    const since = new Date(Date.now() - LOGIN_WINDOW_MS).toISOString();
    const fails = await db.prepare(`SELECT
        (SELECT COUNT(*) FROM login_failures WHERE key=? AND at > ?) AS by_user,
        (SELECT COUNT(*) FROM login_failures WHERE key=? AND at > ?) AS by_ip`)
      .bind(userKey, since, `ip:${ip}`, since).first<{ by_user: number; by_ip: number }>();
    if ((fails?.by_user ?? 0) >= LOGIN_MAX_PER_USER || (fails?.by_ip ?? 0) >= LOGIN_MAX_PER_IP)
      throw new HttpError(429, "กรอกรหัสผ่านผิดหลายครั้ง ระบบระงับการเข้าสู่ระบบชั่วคราว 15 นาที เพื่อความปลอดภัย");
    const u = await db.prepare("SELECT id, pin_hash, salt, active FROM staff_users WHERE username=? AND deleted_at IS NULL")
      .bind(username).first<{ id: number; pin_hash: string; salt: string; active: number }>();
    const okPw = u ? timingSafeEqual(await hashPin(pw, u.salt), u.pin_hash) : (await hashPin(pw, "x"), false);
    if (!u || !okPw) {
      const now = nowIso();
      await db.batch([
        db.prepare("INSERT INTO login_failures (key, at) VALUES (?, ?)").bind(userKey, now),
        db.prepare("INSERT INTO login_failures (key, at) VALUES (?, ?)").bind(`ip:${ip}`, now),
        db.prepare("DELETE FROM login_failures WHERE at < ?").bind(new Date(Date.now() - 86400_000).toISOString()),
      ]);
      const left = LOGIN_MAX_PER_USER - (fails?.by_user ?? 0) - 1;
      throw new HttpError(401, `ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง${left > 0 && left <= 3 ? ` (เหลืออีก ${left} ครั้งก่อนถูกระงับชั่วคราว)` : ""}`);
    }
    if (!u.active) throw new HttpError(403, "บัญชีนี้ถูกระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ");
    const token = randomToken();
    const now = nowIso();
    await db.batch([
      db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
      db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)").bind(token, u.id, new Date(Date.now() + SESSION_HOURS * 3600_000).toISOString()),
      db.prepare("DELETE FROM login_failures WHERE key=?").bind(userKey),
      db.prepare("UPDATE staff_users SET last_login_at=? WHERE id=?").bind(now, u.id),
    ]);
    return json({ ok: true }, 200, { "set-cookie": sessionCookie(token, url.protocol === "https:") });
  }

  if (p === "/api/logout" && method === "POST") {
    const sid = sidOf(req);
    if (sid) await db.prepare("DELETE FROM sessions WHERE token=?").bind(sid).run();
    return json({ ok: true }, 200, { "set-cookie": "sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0" });
  }

  // ---------- เปลี่ยนรหัสผ่านของตนเอง ----------
  if (p === "/api/me/password" && method === "POST") {
    const me = await requireStaff(req, db);
    const b = await body(req);
    const cur = await db.prepare("SELECT pin_hash, salt FROM staff_users WHERE id=?").bind(me.id).first<{ pin_hash: string; salt: string }>();
    if (!cur || !timingSafeEqual(await hashPin(str(b.current, 64), cur.salt), cur.pin_hash)) throw new HttpError(400, "รหัสผ่านปัจจุบันไม่ถูกต้อง");
    const pw = str(b.password, 64);
    checkPassword(pw);
    if (pw === str(b.current, 64)) throw new HttpError(400, "รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเดิม");
    const { salt, hash } = await newHash(pw);
    await db.batch([
      db.prepare("UPDATE staff_users SET pin_hash=?, salt=?, password_changed_at=? WHERE id=?").bind(hash, salt, nowIso(), me.id),
      db.prepare("DELETE FROM sessions WHERE user_id=? AND token<>?").bind(me.id, sidOf(req)), // ออกจากระบบเครื่องอื่นทั้งหมด
    ]);
    return json({ ok: true });
  }

  // ---------- บัญชีผู้ใช้และทีมงาน ----------
  if (p === "/api/staff" && method === "GET") {
    await requireStaff(req, db, ["head", "admin"]);
    const { results } = await db.prepare(`SELECT id, username, display_name, role, daily_capacity_min, active, is_owner, last_login_at, password_changed_at, created_at
      FROM staff_users WHERE deleted_at IS NULL ORDER BY is_owner DESC, active DESC, role='admin' DESC, role='head' DESC, id`).all();
    return json(results);
  }
  if (p === "/api/staff" && method === "POST") {
    const me = await requireStaff(req, db, ["admin"]);
    const b = await body(req);
    if (b.id) return updateStaff(db, me, Number(b.id), b, req); // รองรับรูปแบบเดิม
    const username = normUsername(b.username);
    checkUsername(username);
    const role = str(b.role, 10) as Role;
    if (!ROLES.includes(role)) throw new HttpError(400, "บทบาทไม่ถูกต้อง");
    const pw = str(b.password ?? b.pin, 64);
    checkPassword(pw);
    const exists = await db.prepare("SELECT 1 FROM staff_users WHERE username=?").bind(username).first();
    if (exists) throw new HttpError(409, `ชื่อผู้ใช้ "${username}" มีอยู่แล้ว`);
    const { salt, hash } = await newHash(pw);
    const r = await db.prepare(`INSERT INTO staff_users (username, display_name, role, pin_hash, salt, daily_capacity_min, password_changed_at)
        VALUES (?,?,?,?,?,?,?) RETURNING id`)
      .bind(username, str(b.display_name, 120) || username, role, hash, salt, Math.min(Math.max(int(b.daily_capacity_min) ?? 360, 0), 1440), nowIso()).first<{ id: number }>();
    return json({ ok: true, id: r?.id }, 201);
  }
  let m = p.match(/^\/api\/staff\/(\d+)$/);
  if (m && method === "PATCH") {
    const me = await requireStaff(req, db, ["admin"]);
    return updateStaff(db, me, Number(m[1]), await body(req), req);
  }
  if (m && method === "DELETE") {
    const me = await requireStaff(req, db, ["admin"]);
    const t = await target(db, Number(m[1]));
    if (t.is_owner) throw new HttpError(400, `ลบบัญชีผู้ดูแลหลัก ${OWNER_LABEL} ไม่ได้`);
    if (t.id === me.id) throw new HttpError(400, "ลบบัญชีของตนเองไม่ได้");
    if (t.role === "admin" && t.active && (await otherActiveAdmins(db, t.id)) < 1) throw new HttpError(400, "ต้องมีผู้ดูแลระบบที่ใช้งานได้อย่างน้อย 1 บัญชี");
    // เก็บประวัติไว้ (งาน/ทะเบียนที่บัญชีนี้เคยทำยังแสดงชื่อเดิม) และคืนชื่อผู้ใช้ให้นำไปใช้ใหม่ได้
    await db.batch([
      db.prepare("UPDATE staff_users SET active=0, deleted_at=?, username=username || '~' || id WHERE id=?").bind(nowIso(), t.id),
      db.prepare("DELETE FROM sessions WHERE user_id=?").bind(t.id),
    ]);
    return json({ ok: true });
  }
  m = p.match(/^\/api\/staff\/(\d+)\/password$/);
  if (m && method === "POST") {
    const me = await requireStaff(req, db, ["admin"]);
    const t = await target(db, Number(m[1]));
    if (t.is_owner && t.id !== me.id) throw new HttpError(403, `รหัสผ่านบัญชีผู้ดูแลหลัก ${OWNER_LABEL} เปลี่ยนได้โดยเจ้าของบัญชีเท่านั้น`);
    const pw = str((await body(req)).password, 64);
    checkPassword(pw);
    const { salt, hash } = await newHash(pw);
    await db.batch([
      db.prepare("UPDATE staff_users SET pin_hash=?, salt=?, password_changed_at=? WHERE id=?").bind(hash, salt, nowIso(), t.id),
      db.prepare("DELETE FROM sessions WHERE user_id=? AND token<>?").bind(t.id, sidOf(req)),
    ]);
    return json({ ok: true });
  }

  // ---------- ตั้งบัญชีผู้ดูแลหลักครั้งเดียว (ย้ายจากระบบเดิม) ----------
  if (p === "/api/admin/provision" && method === "POST") {
    const b = await body(req);
    const used = await db.prepare("SELECT value FROM settings WHERE key='owner_provisioned_at'").first<{ value: string }>();
    if (used || Date.now() > Date.parse(PROVISION_UNTIL) || !timingSafeEqual(await sha256Hex(str(b.token, 100)), PROVISION_TOKEN_SHA256))
      throw new HttpError(403, "ไม่อนุญาต");
    const pw = str(b.password, 64);
    checkPassword(pw);
    const { salt, hash } = await newHash(pw);
    const now = nowIso();
    const owner = await db.prepare("SELECT id FROM staff_users WHERE is_owner=1").first<{ id: number }>();
    const clash = await db.prepare("SELECT id FROM staff_users WHERE username=?").bind(OWNER_USERNAME).first<{ id: number }>();
    const stmts: D1PreparedStatement[] = [];
    let id = owner?.id ?? clash?.id ?? null;
    if (clash && owner && clash.id !== owner.id) {
      // มีบัญชีชื่อ admin424 อยู่แล้วแต่ไม่ใช่ผู้ดูแลหลัก: ย้ายสถานะผู้ดูแลหลักไปที่บัญชีนั้น
      stmts.push(db.prepare("UPDATE staff_users SET is_owner=0 WHERE id=?").bind(owner.id));
      id = clash.id;
    }
    if (id) {
      stmts.push(
        db.prepare("UPDATE staff_users SET username=?, display_name='ผู้ดูแลระบบ', role='admin', active=1, deleted_at=NULL, is_owner=1, pin_hash=?, salt=?, password_changed_at=? WHERE id=?")
          .bind(OWNER_USERNAME, hash, salt, now, id),
        db.prepare("DELETE FROM sessions WHERE user_id=?").bind(id),
      );
    } else {
      stmts.push(db.prepare("INSERT INTO staff_users (username, display_name, role, pin_hash, salt, is_owner, password_changed_at) VALUES (?, 'ผู้ดูแลระบบ', 'admin', ?, ?, 1, ?)")
        .bind(OWNER_USERNAME, hash, salt, now));
    }
    stmts.push(db.prepare("INSERT INTO settings (key, value) VALUES ('owner_provisioned_at', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(now));
    await db.batch(stmts);
    return json({ ok: true, username: OWNER_LABEL });
  }
  return null;
}

async function updateStaff(db: D1Database, me: StaffUser, id: number, b: Record<string, unknown>, req: Request) {
  const t = await target(db, id);
  const role = (b.role === undefined ? t.role : str(b.role, 10)) as Role;
  if (!ROLES.includes(role)) throw new HttpError(400, "บทบาทไม่ถูกต้อง");
  const active = b.active === undefined ? t.active : b.active === false || b.active === 0 || b.active === "0" ? 0 : 1;
  if (t.is_owner && (role !== "admin" || !active)) throw new HttpError(400, `บัญชีผู้ดูแลหลัก ${OWNER_LABEL} ต้องเป็นผู้ดูแลระบบที่ใช้งานอยู่เสมอ`);
  if (t.id === me.id && (role !== "admin" || !active)) throw new HttpError(400, "ลดสิทธิ์หรือระงับบัญชีของตนเองไม่ได้");
  if (t.role === "admin" && t.active && (role !== "admin" || !active) && (await otherActiveAdmins(db, t.id)) < 1)
    throw new HttpError(400, "ต้องมีผู้ดูแลระบบที่ใช้งานได้อย่างน้อย 1 บัญชี");
  const name = str(b.display_name, 120);
  const cap = int(b.daily_capacity_min);
  const stmts = [db.prepare("UPDATE staff_users SET display_name=COALESCE(?, display_name), role=?, active=?, daily_capacity_min=COALESCE(?, daily_capacity_min) WHERE id=?")
    .bind(name || null, role, active, cap === null ? null : Math.min(Math.max(cap, 0), 1440), t.id)];
  if (!active) stmts.push(db.prepare("DELETE FROM sessions WHERE user_id=?").bind(t.id));
  // รูปแบบเดิม: ส่งรหัสผ่านมาพร้อมการแก้ไข
  const pw = str(b.password ?? b.pin, 64);
  if (pw) {
    if (t.is_owner && t.id !== me.id) throw new HttpError(403, `รหัสผ่านบัญชีผู้ดูแลหลัก ${OWNER_LABEL} เปลี่ยนได้โดยเจ้าของบัญชีเท่านั้น`);
    checkPassword(pw);
    const { salt, hash } = await newHash(pw);
    stmts.push(db.prepare("UPDATE staff_users SET pin_hash=?, salt=?, password_changed_at=? WHERE id=?").bind(hash, salt, nowIso(), t.id),
      db.prepare("DELETE FROM sessions WHERE user_id=? AND token<>?").bind(t.id, sidOf(req)));
  }
  await db.batch(stmts);
  return json({ ok: true });
}
