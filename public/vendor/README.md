# ไลบรารีภายนอกสำหรับดูตัวอย่างไฟล์ (คลังแบบฟอร์มอ้างอิง)

โหลดเฉพาะตอนกดดูตัวอย่างไฟล์ Word/Excel และทำงานในเบราว์เซอร์ทั้งหมด ไม่ส่งไฟล์ออกจากเครื่อง

| ไฟล์ | ไลบรารี | รุ่น | สัญญาอนุญาต | ที่มา |
|---|---|---|---|---|
| jszip-3.10.2.min.js | JSZip | 3.10.2 | MIT (เลือกใช้ MIT จาก MIT OR GPL-3.0) — LICENSE-jszip.md | npm `jszip@3.10.2` dist/jszip.min.js |
| docx-preview-0.4.1.min.js | docx-preview | 0.4.1 | Apache-2.0 — LICENSE-docx-preview.txt | npm `docx-preview@0.4.1` dist/docx-preview.min.js (ตัดบรรทัด sourceMappingURL) |

ไฟล์ Excel (.xlsx) อ่านด้วยโค้ดของระบบเองบน JSZip (ไม่ใช้แพ็กเกจ `xlsx` บน npm เพราะรุ่นที่มีบน npm มีช่องโหว่ที่ยังไม่แก้)
