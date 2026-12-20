-- มาตรฐานการเข้าสู่ระบบผู้ดูแลระบบ (PWK Admin Standard)
-- บัญชีผู้ดูแลหลัก (is_owner) มีได้บัญชีเดียว ลบ/ระงับ/ลดสิทธิ์ไม่ได้
ALTER TABLE staff_users ADD COLUMN is_owner INTEGER NOT NULL DEFAULT 0;
-- ลบบัญชีแบบเก็บประวัติ (ชื่อผู้ปฏิบัติงานในคำขอ/ทะเบียนเดิมยังอยู่)
ALTER TABLE staff_users ADD COLUMN deleted_at TEXT;
ALTER TABLE staff_users ADD COLUMN last_login_at TEXT;
ALTER TABLE staff_users ADD COLUMN password_changed_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_one_owner ON staff_users (is_owner) WHERE is_owner = 1;
-- ผู้ดูแลระบบคนแรกที่ใช้งานอยู่เป็นบัญชีผู้ดูแลหลัก
UPDATE staff_users SET is_owner = 1
  WHERE id = (SELECT MIN(id) FROM staff_users WHERE role = 'admin' AND active = 1);
