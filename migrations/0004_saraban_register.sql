-- PWK e-Saraban: ทะเบียนหนังสือรับ–ส่งอิเล็กทรอนิกส์ (FM-GA-01) ตาม SOP-GA-01
-- และการจัดหมวดคำขอตาม SOP-GA-01..18 / ระดับ SLA P1–P4 (คู่มือ PWK-MAN-GA-001 v0.4)

CREATE TABLE letters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  year_be INTEGER NOT NULL,
  reg_no INTEGER NOT NULL,
  registered_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'paper',
  doc_no TEXT,
  doc_no_norm TEXT,
  doc_date TEXT,
  from_org TEXT,
  to_org TEXT,
  subject TEXT NOT NULL,
  speed_class TEXT NOT NULL DEFAULT 'normal',
  secrecy TEXT NOT NULL DEFAULT 'normal' CHECK (secrecy IN ('normal','confidential','secret','top_secret')),
  external_deadline TEXT,
  owner_department_id INTEGER REFERENCES departments(id),
  owner_person TEXT,
  director_order TEXT,
  signer TEXT,
  sla_clock_start TEXT,
  ack_due_at TEXT,
  forward_due_at TEXT,
  proposed_at TEXT,
  forwarded_at TEXT,
  received_by TEXT,
  sent_at TEXT,
  sent_evidence TEXT,
  closed_at TEXT,
  close_note TEXT,
  status TEXT NOT NULL DEFAULT 'registered'
    CHECK (status IN ('registered','proposed','forwarded','sent','closed','cancelled')),
  cancel_reason TEXT,
  replaces_id INTEGER REFERENCES letters(id),
  request_id INTEGER REFERENCES requests(id),
  file_url TEXT,
  retention_years INTEGER NOT NULL DEFAULT 10,
  note TEXT,
  created_by INTEGER REFERENCES staff_users(id),
  updated_at TEXT NOT NULL,
  UNIQUE (direction, year_be, reg_no)
);
CREATE INDEX idx_letters_received ON letters (received_at);
CREATE INDEX idx_letters_status ON letters (status);
CREATE INDEX idx_letters_docno ON letters (doc_no_norm, doc_date);

-- ปูมบันทึกการใช้งาน (Audit Log) ของทะเบียน
CREATE TABLE letter_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  letter_id INTEGER NOT NULL REFERENCES letters(id),
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_letter_events ON letter_events (letter_id);

ALTER TABLE requests ADD COLUMN ai_sop_code TEXT;
ALTER TABLE requests ADD COLUMN ai_sla_level TEXT;

INSERT OR IGNORE INTO settings (key, value) VALUES ('doc_prefix', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('holidays', '');
