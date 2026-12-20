// สร้าง/อัปเดตตารางในฐานข้อมูลอัตโนมัติเมื่อ Worker เริ่มทำงาน
// ใช้ตาราง d1_migrations แบบเดียวกับ `wrangler d1 migrations` จึงใช้ร่วมกันได้
import { splitSql } from "./split-sql.ts";
import m0001 from "../migrations/0001_init.sql";
import m0002 from "../migrations/0002_archive.sql";
import m0003 from "../migrations/0003_formal_fields.sql";
import m0004 from "../migrations/0004_saraban_register.sql";
import m0005 from "../migrations/0005_contacts_interop_usage.sql";
import m0006 from "../migrations/0006_google_files.sql";
import m0007 from "../migrations/0007_app_secrets.sql";
import m0008 from "../migrations/0008_perf_security.sql";
import m0009 from "../migrations/0009_ref_library.sql";
import m0010 from "../migrations/0010_admin_standard.sql";

const MIGRATIONS: [string, string][] = [
  ["0001_init.sql", m0001],
  ["0002_archive.sql", m0002],
  ["0003_formal_fields.sql", m0003],
  ["0004_saraban_register.sql", m0004],
  ["0005_contacts_interop_usage.sql", m0005],
  ["0006_google_files.sql", m0006],
  ["0007_app_secrets.sql", m0007],
  ["0008_perf_security.sql", m0008],
  ["0009_ref_library.sql", m0009],
  ["0010_admin_standard.sql", m0010],
];

let done: Promise<void> | null = null;

export function ensureSchema(db: D1Database): Promise<void> {
  done ??= run(db).catch((e) => {
    done = null; // ลองใหม่ในคำขอถัดไป
    throw e;
  });
  return done;
}

async function run(db: D1Database) {
  await db
    .prepare("CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)")
    .run();
  const { results } = await db.prepare("SELECT name FROM d1_migrations").all<{ name: string }>();
  const applied = new Set(results.map((r) => r.name));
  for (const [name, sql] of MIGRATIONS) {
    if (applied.has(name)) continue;
    await db.batch([
      ...splitSql(sql).map((s) => db.prepare(s)),
      db.prepare("INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)").bind(name),
    ]);
  }
}
