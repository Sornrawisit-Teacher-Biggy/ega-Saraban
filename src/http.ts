// ฟังก์ชันช่วยฝั่ง API ที่ใช้ร่วมกันทุกโมดูล
import { nowIso } from "./util.ts";

export type Role = "staff" | "head" | "admin";
export interface StaffUser { id: number; username: string; display_name: string; role: Role; daily_capacity_min: number; is_owner?: number }

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });

export async function body<T = Record<string, unknown>>(req: Request): Promise<T> {
  try { return (await req.json()) as T; } catch { throw new HttpError(400, "รูปแบบข้อมูลไม่ถูกต้อง"); }
}

export const str = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
export const int = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && v !== "" && v != null ? Math.round(n) : null; };

export async function getSettings(db: D1Database): Promise<Record<string, string>> {
  const { results } = await db.prepare("SELECT key, value FROM settings").all<{ key: string; value: string }>();
  return Object.fromEntries(results.map((r) => [r.key, r.value]));
}

export async function currentStaff(req: Request, db: D1Database): Promise<StaffUser | null> {
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.get("cookie") ?? "");
  if (!m) return null;
  return db
    .prepare(`SELECT u.id, u.username, u.display_name, u.role, u.daily_capacity_min, u.is_owner FROM sessions s
              JOIN staff_users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at > ? AND u.active=1 AND u.deleted_at IS NULL`)
    .bind(m[1], nowIso())
    .first<StaffUser>();
}

export async function requireStaff(req: Request, db: D1Database, roles: Role[] = ["staff", "head", "admin"]): Promise<StaffUser> {
  const u = await currentStaff(req, db);
  if (!u) throw new HttpError(401, "กรุณาเข้าสู่ระบบ");
  if (!roles.includes(u.role)) throw new HttpError(403, "ท่านไม่มีสิทธิ์ดำเนินการในส่วนนี้");
  return u;
}

