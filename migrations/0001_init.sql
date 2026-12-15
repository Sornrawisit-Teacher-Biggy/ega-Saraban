-- ระบบคัดกรองคำขอใช้งานเจ้าหน้าที่กลุ่มบริหารทั่วไป
CREATE TABLE departments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  is_home INTEGER NOT NULL DEFAULT 0,      -- 1 = กลุ่มบริหารทั่วไป (กลุ่มเจ้าของเจ้าหน้าที่)
  sort_order INTEGER NOT NULL DEFAULT 100,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE requesters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  position TEXT,
  department_id INTEGER REFERENCES departments(id),
  phone TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE staff_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('staff','head','admin')),
  pin_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  daily_capacity_min INTEGER NOT NULL DEFAULT 360,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES staff_users(id),
  expires_at TEXT NOT NULL
);

CREATE TABLE requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  requester_id INTEGER NOT NULL REFERENCES requesters(id),
  requester_department_id INTEGER REFERENCES departments(id),
  for_department_id INTEGER REFERENCES departments(id),
  task_type TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT,
  quantity INTEGER,
  doc_link TEXT,
  ordered_at TEXT NOT NULL,
  due_at TEXT NOT NULL,
  lead_hours REAL NOT NULL,
  is_rush INTEGER NOT NULL DEFAULT 0,
  -- ผลคัดกรอง AI
  ai_relevance TEXT,           -- in_scope | partial | out_of_scope
  ai_relevance_score INTEGER,  -- 0-100
  ai_priority TEXT,            -- urgent | high | normal | low
  ai_category TEXT,
  ai_reason TEXT,
  ai_references TEXT,          -- JSON array
  ai_suggested_owner TEXT,
  ai_est_minutes INTEGER,
  ai_advice TEXT,
  ai_source TEXT,              -- claude | rules
  needs_head_approval INTEGER NOT NULL DEFAULT 0,
  -- การดำเนินการ
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','rejected','redirected','in_progress','done','cancelled')),
  decision_by INTEGER REFERENCES staff_users(id),
  decision_note TEXT,
  decided_at TEXT,
  assigned_to INTEGER REFERENCES staff_users(id),
  started_at TEXT,
  completed_at TEXT,
  actual_minutes INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_requests_ordered ON requests(ordered_at);
CREATE INDEX idx_requests_status ON requests(status);
CREATE INDEX idx_requests_requester ON requests(requester_id);

CREATE TABLE request_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES requests(id),
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  note TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_events_request ON request_events(request_id);

CREATE TABLE kb_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'คู่มือ',
  content TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO departments (name, is_home, sort_order) VALUES
  ('กลุ่มบริหารทั่วไป', 1, 1),
  ('กลุ่มบริหารวิชาการ', 0, 2),
  ('กลุ่มบริหารงบประมาณ', 0, 3),
  ('กลุ่มบริหารงานบุคคล', 0, 4),
  ('ผู้อำนวยการ / รองผู้อำนวยการ', 0, 5),
  ('กลุ่มสาระการเรียนรู้ / งานสอน', 0, 6),
  ('งานกิจการนักเรียน', 0, 7),
  ('หน่วยงานภายนอก / ต้นสังกัด', 0, 8),
  ('งานส่วนตัว (ไม่ใช่งานของหน่วยงาน)', 0, 99);

INSERT INTO settings (key, value) VALUES
  ('min_lead_hours', '24'),
  ('daily_capacity_min', '360'),
  ('require_head_for_out_of_scope', '1'),
  ('require_head_for_rush', '1');
