import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanFiles, extOf, FILE_TYPES, MAX_FILES_PER_CHUNK } from "../src/library.ts";

test("ชนิดไฟล์จากนามสกุล", () => {
  assert.equal(extOf("แบบฟอร์ม.DOCX"), "docx");
  assert.equal(extOf("ไม่มีนามสกุล"), "");
  assert.equal(extOf("a.b.pdf"), "pdf");
  assert.ok(FILE_TYPES.word.ext.includes("gdoc") && FILE_TYPES.excel.ext.includes("gsheet"));
});

test("รายชื่อไฟล์จากเครื่อง: ตัดที่อยู่ไม่ปลอดภัยและทำความสะอาดค่า", () => {
  const out = cleanFiles([
    { path: "งานอาคาร\\แบบคำขอ.docx", size: 100, modified_at: "2026-11-01T03:00:00.000Z" },
    { path: "../ลับ.txt" }, { path: "/etc/passwd" }, { path: "a//b/./c.pdf" }, { path: "" },
    { path: "ทะเบียนพัสดุ", ext: "gsheet", drive_id: "DRV0000000004", size: -1, modified_at: "เมื่อวาน" },
    { path: "x.exe", ext: "pdf", drive_id: "bad id!" },
  ]);
  assert.deepEqual(out.map((f) => f.path), ["งานอาคาร/แบบคำขอ.docx", "ทะเบียนพัสดุ", "x.exe"]);
  assert.equal(out[0].name, "แบบคำขอ.docx");
  assert.equal(out[0].ext, "docx");
  assert.equal(out[1].ext, "gsheet");
  assert.equal(out[1].size, null);
  assert.equal(out[1].modified_at, null);
  assert.equal(out[2].ext, "exe", "นามสกุลที่ส่งมาใช้ได้เฉพาะไฟล์ Google");
  assert.equal(out[2].drive_id, null);
});

test("จำกัดจำนวนไฟล์ต่อชุด", () => {
  assert.throws(() => cleanFiles(Array.from({ length: MAX_FILES_PER_CHUNK + 1 }, (_, i) => ({ path: `${i}.pdf` }))), /ไม่เกิน/);
  assert.throws(() => cleanFiles("x"), /ไม่ถูกต้อง/);
});
