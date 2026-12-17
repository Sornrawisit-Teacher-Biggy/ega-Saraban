// ค่าการเชื่อมต่อที่ผู้ดูแลระบบตั้งจากหน้าเว็บ (ตาราง app_secrets) — ไม่ต้องเข้า Cloudflare
// ลำดับการใช้: Cloudflare secret (ถ้ามี) → ค่าที่ตั้งจากหน้าเว็บ
import CODE_GS from "../apps-script/Code.gs";
import { HttpError, body, json, requireStaff, str } from "./http.ts";
import { callScript, googleEnabled } from "./google.ts";
import { randomToken } from "./util.ts";

export interface ConfigEnv { DB: D1Database; GSYNC_URL?: string; GSYNC_SECRET?: string; ANTHROPIC_API_KEY?: string }

const KEYS = ["gsync_url", "gsync_secret", "anthropic_api_key"] as const;
type Stored = Partial<Record<(typeof KEYS)[number], string>>;
// อนุญาต localhost เพื่อทดสอบด้วยตัวจำลอง Apps Script บนเครื่องผู้พัฒนาเท่านั้น (เหมือน googleEnabled)
const SCRIPT_URL = /^(https:\/\/script\.google\.com\/macros\/s\/[\w-]+|http:\/\/(localhost|127\.0\.0\.1):\d+)\/exec$/;

let cache: { at: number; v: Stored } | null = null;

async function readStored(db: D1Database, fresh = false): Promise<Stored> {
  if (!fresh && cache && Date.now() - cache.at < 15_000) return cache.v;
  const { results } = await db.prepare("SELECT key, value FROM app_secrets").all<{ key: string; value: string }>();
  const v = Object.fromEntries(results.map((r) => [r.key, r.value])) as Stored;
  cache = { at: Date.now(), v };
  return v;
}

async function put(db: D1Database, key: (typeof KEYS)[number], value: string | null) {
  if (value) await db.prepare("INSERT INTO app_secrets (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now')").bind(key, value).run();
  else await db.prepare("DELETE FROM app_secrets WHERE key=?").bind(key).run();
  cache = null;
}

/** รวมค่าที่ตั้งจากหน้าเว็บเข้ากับ env (Cloudflare secret มีลำดับก่อน) */
export async function withConfig<E extends ConfigEnv>(env: E, fresh = false): Promise<E> {
  const s = await readStored(env.DB, fresh);
  return {
    ...env,
    GSYNC_URL: env.GSYNC_URL || s.gsync_url,
    GSYNC_SECRET: env.GSYNC_SECRET || s.gsync_secret,
    ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY || s.anthropic_api_key,
  };
}

/** โค้ด Apps Script ที่ฝังรหัสลับแล้ว พร้อมวางใน script.new */
export function scriptWithSecret(secret: string) {
  if (!/^[\w-]{24,128}$/.test(secret)) throw new HttpError(500, "รหัสลับไม่ถูกต้อง");
  const marker = "var EMBEDDED_SECRET = '';";
  if (!CODE_GS.includes(marker)) throw new HttpError(500, "ไม่พบตำแหน่งรหัสลับในโค้ด Apps Script");
  return CODE_GS.replace(marker, `var EMBEDDED_SECRET = '${secret}';`);
}

async function status(raw: ConfigEnv) {
  const s = await readStored(raw.DB, true);
  const eff = await withConfig(raw, true);
  const src = (cf?: string, db?: string) => (cf ? "cloudflare" : db ? "system" : null);
  const key = eff.ANTHROPIC_API_KEY ?? "";
  return {
    google: {
      enabled: googleEnabled(eff),
      url: eff.GSYNC_URL ?? "",
      url_source: src(raw.GSYNC_URL, s.gsync_url),
      secret_source: src(raw.GSYNC_SECRET, s.gsync_secret),
    },
    ai: { set: Boolean(key), source: src(raw.ANTHROPIC_API_KEY, s.anthropic_api_key), hint: key ? `…${key.slice(-4)}` : "" },
  };
}

export async function handleConnect(req: Request, raw: ConfigEnv, p: string): Promise<Response | null> {
  const db = raw.DB;
  const noStore = { "cache-control": "no-store" };
  if (p === "/api/admin/connect" && req.method === "GET") {
    await requireStaff(req, db, ["admin"]);
    return json(await status(raw), 200, noStore);
  }
  // ขั้นที่ 1: สร้างรหัสลับ (ครั้งเดียว) แล้วส่งโค้ด Apps Script ที่ฝังรหัสลับให้ผู้ดูแลระบบคัดลอก
  if (p === "/api/admin/connect/script" && req.method === "POST") {
    await requireStaff(req, db, ["admin"]);
    let secret = raw.GSYNC_SECRET || (await readStored(db, true)).gsync_secret;
    if (!secret) {
      await db.prepare("INSERT OR IGNORE INTO app_secrets (key, value) VALUES ('gsync_secret', ?)").bind(randomToken(32)).run();
      cache = null;
      secret = (await readStored(db, true)).gsync_secret!;
    }
    return json({ code: scriptWithSecret(secret) }, 200, noStore);
  }
  // ขั้นที่ 2: บันทึก URL ของ Web app แล้วทดสอบการเชื่อมต่อทันที
  if (p === "/api/admin/connect/google" && req.method === "POST") {
    await requireStaff(req, db, ["admin"]);
    const b = await body(req);
    const url = str(b.url, 300).replace(/\s+/g, "");
    if (url && !SCRIPT_URL.test(url)) {
      throw new HttpError(400, /\/dev$/.test(url)
        ? "ลิงก์นี้เป็นลิงก์ทดสอบ (ลงท้าย /dev) กรุณาใช้ลิงก์ \"Web app\" ที่ลงท้ายด้วย /exec จากหน้าต่าง Deploy"
        : "ลิงก์ไม่ถูกต้อง ต้องขึ้นต้นด้วย https://script.google.com/macros/s/ และลงท้ายด้วย /exec");
    }
    await put(db, "gsync_url", url || null);
    if (!url) return json({ saved: true, ping: null });
    const eff = await withConfig(raw, true);
    try {
      return json({ saved: true, ping: await callScript(eff, { action: "ping" }, 30000) });
    } catch (e) {
      return json({ saved: true, ping: null, error: e instanceof HttpError ? e.message : String(e) });
    }
  }
  if (p === "/api/admin/connect/ai" && req.method === "POST") {
    await requireStaff(req, db, ["admin"]);
    const b = await body(req);
    const key = str(b.key, 300).replace(/\s+/g, "");
    if (key && !/^sk-ant-[\w-]{20,}$/.test(key)) throw new HttpError(400, "รหัส API ไม่ถูกต้อง (ต้องขึ้นต้นด้วย sk-ant-)");
    await put(db, "anthropic_api_key", key || null);
    return json({ saved: true, ...(await status(raw)).ai });
  }
  return null;
}
