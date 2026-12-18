-- ดัชนีเพิ่มความเร็ว (ซิงก์ Google, สถิติหน้าแรก, จำกัดการวิเคราะห์ล่วงหน้า, ล้างเซสชันหมดอายุ)
CREATE INDEX IF NOT EXISTS idx_requests_updated ON requests (updated_at);
CREATE INDEX IF NOT EXISTS idx_requests_completed ON requests (completed_at);
CREATE INDEX IF NOT EXISTS idx_letters_updated ON letters (updated_at);
CREATE INDEX IF NOT EXISTS idx_usage_event_sid ON usage_events (event, sid, at);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);

-- ป้องกันการเดารหัสผ่าน: บันทึกการเข้าสู่ระบบที่ไม่สำเร็จ (ตาม IP และชื่อผู้ใช้)
CREATE TABLE IF NOT EXISTS login_failures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_login_failures ON login_failures (key, at);
