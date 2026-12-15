-- PWK e-Saraban: บันทึกการติดต่อประสานงาน, การแลกเปลี่ยนข้อมูลกับ E-Saraban หลัก/Smart Office สพม.สุรินทร์,
-- เลขที่หนังสืออ้างอิงสำหรับงานด่วนที่สุด และสถิติการใช้งานระบบ (หลังบ้าน)

-- คำขอ: ช่องทางที่รับ (web = ยื่นเอง, verbal/phone/line/walk_in = เจ้าหน้าที่บันทึกแทน) และหนังสืออ้างอิง
ALTER TABLE requests ADD COLUMN channel TEXT NOT NULL DEFAULT 'web';
ALTER TABLE requests ADD COLUMN ref_doc_no TEXT;
ALTER TABLE requests ADD COLUMN ref_doc_date TEXT;
ALTER TABLE requests ADD COLUMN recorded_by INTEGER REFERENCES staff_users(id);

-- หนังสือ: รหัสอ้างอิงจากระบบต้นทาง (เช่น esaraban:<uuid>, smartoffice:<เลขรับ>) กันนำเข้าซ้ำ
ALTER TABLE letters ADD COLUMN external_ref TEXT;
CREATE UNIQUE INDEX idx_letters_external_ref ON letters (external_ref) WHERE external_ref IS NOT NULL;

-- ทะเบียนการติดต่อประสานงานรายวัน (มาติดต่อด้วยตนเอง โทรศัพท์ LINE สั่งงานด้วยวาจา ประชุม)
CREATE TABLE contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('walk_in','phone','line','verbal','meeting','other')),
  person TEXT NOT NULL,
  department_id INTEGER REFERENCES departments(id),
  org_text TEXT,
  purpose TEXT NOT NULL,
  outcome TEXT,
  minutes INTEGER,
  request_id INTEGER REFERENCES requests(id),
  recorded_by INTEGER REFERENCES staff_users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_contacts_at ON contacts (at);

-- สถิติการใช้งาน (ไม่เก็บข้อมูลส่วนบุคคล: sid เป็นเลขสุ่มต่อแท็บ)
CREATE TABLE usage_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  sid TEXT,
  page TEXT NOT NULL,
  event TEXT NOT NULL,
  device TEXT,
  ms INTEGER,
  meta TEXT
);
CREATE INDEX idx_usage_at ON usage_events (at);

INSERT OR IGNORE INTO settings (key, value) VALUES ('exchange_key_hash', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('division_owners', '');
