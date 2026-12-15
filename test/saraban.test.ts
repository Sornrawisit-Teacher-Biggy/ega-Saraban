import { test } from "node:test";
import assert from "node:assert/strict";
import { letterSla, normalizeDocNo, standardFileName } from "../src/saraban.ts";
import { screenByRules } from "../src/rules.ts";

const bkk = (s: string) => new Date(`${s}+07:00`).toISOString().replace(".000Z", "Z");

test("SLA ปกติในเวลาราชการ: ส่งต่อเจ้าภาพภายใน 1 วันทำการ", () => {
  const r = letterSla(bkk("2026-12-14T10:00:00"), "normal"); // จันทร์
  assert.equal(r.afterHours, false);
  assert.equal(r.ackDue, null);
  assert.equal(r.forwardDue, bkk("2026-12-15T10:00:00"));
});

test("หนังสือเข้าหลัง 16.30 น.: ยืนยันรับไม่เกิน 10.00 น. วันทำการถัดไป", () => {
  const r = letterSla(bkk("2026-12-14T17:00:00"), "normal");
  assert.equal(r.afterHours, true);
  assert.equal(r.clockStart, bkk("2026-12-15T08:30:00"));
  assert.equal(r.ackDue, bkk("2026-12-15T10:00:00"));
  assert.equal(r.forwardDue, bkk("2026-12-16T08:30:00"));
});

test("ด่วนที่สุดเข้าวันศุกร์เย็น: นับจากเช้าวันจันทร์ ≤ 30 นาที", () => {
  const r = letterSla(bkk("2026-12-18T17:00:00"), "most_urgent");
  assert.equal(r.clockStart, bkk("2026-12-21T08:30:00"));
  assert.equal(r.forwardDue, bkk("2026-12-21T09:00:00"));
});

test("ด่วนมากใกล้เลิกงาน: เวลาที่เหลือต่อในวันทำการถัดไป", () => {
  const r = letterSla(bkk("2026-12-14T16:15:00"), "very_urgent");
  assert.equal(r.forwardDue, bkk("2026-12-15T10:15:00"));
});

test("วันหยุดราชการที่ตั้งไว้ไม่นับเป็นวันทำการ", () => {
  const r = letterSla(bkk("2026-12-13T09:00:00"), "normal", new Set(["2026-12-14"])); // อาทิตย์ + จันทร์หยุด
  assert.equal(r.clockStart, bkk("2026-12-15T08:30:00"));
  assert.equal(r.forwardDue, bkk("2026-12-16T08:30:00"));
});

test("เลขที่หนังสือเลขไทย/ช่องว่างต่างกันถือเป็นฉบับเดียวกัน และชื่อไฟล์มาตรฐาน", () => {
  assert.equal(normalizeDocNo("ศธ ๐๔๓๐๓/ว ๑๒๓"), normalizeDocNo("ศธ04303/ว123"));
  assert.equal(standardFileName(2569, "in", 12), "2569_IN_0012.pdf");
});

test("คำขอจัดซื้อ: ส่งกลุ่มงบประมาณตามเส้นแบ่งอำนาจ พร้อมรหัส OUT-BUD", () => {
  const r = screenByRules({
    title: "ช่วยจัดซื้อกระดาษ A4 50 รีม", detail: "ให้เจ้าหน้าที่ไปจัดซื้อให้", taskType: "other", quantity: 50,
    forDepartment: "กลุ่มบริหารทั่วไป", requesterDepartment: "กลุ่มสาระการเรียนรู้", requesterPosition: "ครู",
    leadHours: 72, minLeadHours: 24, dueAtText: "-",
  });
  assert.equal(r.sop_code, "OUT-BUD");
  assert.match(r.advice, /FM-GA-02/);
  assert.ok(["P3", "P4"].includes(r.sla_level));
});

test("งานสารบรรณ: SOP-GA-01", () => {
  const r = screenByRules({
    title: "ลงทะเบียนรับหนังสือราชการจาก สพม.", detail: "", taskType: "saraban_inout", quantity: 1,
    forDepartment: "กลุ่มบริหารทั่วไป", requesterDepartment: "ผู้บริหารสถานศึกษา", requesterPosition: "รองผู้อำนวยการ",
    leadHours: 48, minLeadHours: 24, dueAtText: "-",
  });
  assert.equal(r.sop_code, "SOP-GA-01");
});
