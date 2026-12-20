-- คลังแบบฟอร์มอ้างอิง: เก็บเฉพาะ "ดัชนี" (ชื่อ ที่อยู่ ขนาด วันที่) ของไฟล์ในโฟลเดอร์คอมพิวเตอร์หรือ Google Drive
-- ตัวไฟล์ไม่ถูกอัปโหลดขึ้นระบบ: เปิดดู/ดาวน์โหลดจากเครื่องที่เชื่อมโฟลเดอร์ไว้ หรือจาก Google Drive โดยตรง
CREATE TABLE IF NOT EXISTS ref_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('local', 'gdrive')),
  label TEXT NOT NULL,
  location TEXT,            -- local: ชื่อโฟลเดอร์/ไดรฟ์ที่เชื่อม (เช่น D:\งานบริหารทั่วไป) · gdrive: ลิงก์โฟลเดอร์
  device TEXT,              -- local: ชื่อเครื่องที่เชื่อมล่าสุด (ผู้ดูแลตั้งเอง)
  exclude TEXT,             -- คำที่ข้ามไม่ทำดัชนี คั่นด้วยจุลภาค
  file_count INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT,
  synced_by INTEGER REFERENCES staff_users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS ref_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL REFERENCES ref_sources(id) ON DELETE CASCADE,
  path TEXT NOT NULL,       -- ที่อยู่สัมพัทธ์ในโฟลเดอร์ เช่น "โครงสร้างกลุ่มบริหารทั่วไป 2569/โครงสร้าง.docx"
  name TEXT NOT NULL,
  ext TEXT NOT NULL DEFAULT '',
  size INTEGER,
  modified_at TEXT,
  drive_id TEXT,            -- gdrive: รหัสไฟล์ (ใช้ดูตัวอย่าง/ดาวน์โหลด)
  status TEXT NOT NULL DEFAULT 'ref' CHECK (status IN ('ref', 'selected')),
  note TEXT,
  seen INTEGER NOT NULL DEFAULT 1,  -- ใช้ระหว่างซิงก์: ไฟล์ที่ไม่พบในรอบใหม่จะถูกลบออกจากดัชนี
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (source_id, path)
);
CREATE INDEX IF NOT EXISTS idx_ref_files_name ON ref_files (name);
CREATE INDEX IF NOT EXISTS idx_ref_files_status ON ref_files (status, source_id);
