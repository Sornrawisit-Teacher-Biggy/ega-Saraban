-- เชื่อม Google Sheets (เก็บข้อมูลการใช้งาน/รายละเอียด) และ Google Drive (ไฟล์แนบ/รูปภาพ)
CREATE TABLE attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER REFERENCES requests(id),
  letter_id INTEGER REFERENCES letters(id),
  name TEXT NOT NULL,
  mime TEXT,
  size INTEGER,
  drive_id TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  uploaded_by TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_att_request ON attachments (request_id);
CREATE INDEX idx_att_letter ON attachments (letter_id);

-- สถานะการซิงก์ (จุดอ้างอิงล่าสุดของแต่ละตาราง และผลการทำงานครั้งล่าสุด)
CREATE TABLE gsync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT OR IGNORE INTO settings (key, value) VALUES ('google_sheet_url', 'https://docs.google.com/spreadsheets/d/1xJR74s4WO8GzLjAeIg6TUmyB9pjVCH0jcBm0lbLRkDg/edit');
INSERT OR IGNORE INTO settings (key, value) VALUES ('google_folder_url', 'https://drive.google.com/drive/folders/1ZTe8mPsZzhOZqXsLNatXzoqbLqPWPEma');
INSERT OR IGNORE INTO settings (key, value) VALUES ('bigdata_url', 'https://docs.google.com/spreadsheets/d/1TvCHsvd46dk43vz5XeUpN65Sl7JNl-v_/edit');
