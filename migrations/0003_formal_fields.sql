-- ช่องข้อมูลมาตรฐานของแบบคำขอ: ชั้นความเร็ว ผู้สั่งการ หน่วยนับ และคำรับรองของผู้ยื่นคำขอ
ALTER TABLE requests ADD COLUMN speed_class TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE requests ADD COLUMN ordered_by TEXT;
ALTER TABLE requests ADD COLUMN quantity_unit TEXT;
ALTER TABLE requests ADD COLUMN certified INTEGER NOT NULL DEFAULT 0;

-- ปรับชื่อกลุ่มงานให้เป็นภาษาราชการ
UPDATE departments SET name = 'ผู้บริหารสถานศึกษา' WHERE name = 'ผู้อำนวยการ / รองผู้อำนวยการ';
UPDATE departments SET name = 'กลุ่มสาระการเรียนรู้' WHERE name = 'กลุ่มสาระการเรียนรู้ / งานสอน';
UPDATE departments SET name = 'งานกิจการนักเรียน' WHERE name = 'งานกิจการนักเรียน';
UPDATE departments SET name = 'หน่วยงานต้นสังกัด / หน่วยงานภายนอก' WHERE name = 'หน่วยงานภายนอก / ต้นสังกัด';
UPDATE departments SET name = 'งานเฉพาะบุคคล (มิใช่งานของหน่วยงาน)' WHERE name = 'งานส่วนตัว (ไม่ใช่งานของหน่วยงาน)';
