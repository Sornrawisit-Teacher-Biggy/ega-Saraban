-- ค่าการเชื่อมต่อที่ผู้ดูแลระบบตั้งจากหน้า "ตั้งค่าระบบ" (ใช้แทน Cloudflare secret ได้ ไม่ต้องเข้า Cloudflare)
-- ไม่ส่งค่าเหล่านี้กลับไปยังหน้าเว็บ ยกเว้นรหัสลับ Google ที่ฝังในโค้ด Apps Script ให้ผู้ดูแลระบบคัดลอกเท่านั้น
CREATE TABLE app_secrets (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
