import { test } from "node:test";
import assert from "node:assert/strict";
import { screenByRules, type ScreenInput } from "../src/rules.ts";
import { periodRange, workingDays, bkkLocalToIso } from "../src/util.ts";

const base: ScreenInput = {
  title: "", detail: "", taskType: "other", quantity: null, forDepartment: "กลุ่มบริหารทั่วไป",
  requesterDepartment: "กลุ่มบริหารวิชาการ", requesterPosition: "ครู", leadHours: 48, minLeadHours: 24, dueAtText: "",
};

test("งานสารบรรณของโรงเรียน = ในขอบข่าย", () => {
  const r = screenByRules({ ...base, taskType: "official_letter", title: "ร่างหนังสือราชการส่ง สพม. ด่วนที่สุด" });
  assert.equal(r.relevance, "in_scope");
  assert.equal(r.priority, "urgent");
});

test("งานพัสดุ = ส่งต่อกลุ่มงบประมาณ", () => {
  const r = screenByRules({ ...base, taskType: "typing_other", title: "พิมพ์เอกสารจัดซื้อพัสดุ", forDepartment: "กลุ่มบริหารงบประมาณ" });
  assert.equal(r.relevance, "out_of_scope");
  assert.equal(r.suggested_owner, "กลุ่มบริหารงบประมาณ");
  assert.equal(r.priority, "low");
});

test("งานส่วนตัว = นอกขอบข่าย", () => {
  const r = screenByRules({ ...base, taskType: "copy_scan", title: "ถ่ายเอกสารผลงานของตัวเองเพื่อเลื่อนวิทยฐานะ", quantity: 200 });
  assert.equal(r.relevance, "out_of_scope");
  assert.ok(r.est_minutes > 15);
});

test("ช่วงรายงาน", () => {
  assert.deepEqual(periodRange("week", "2026-12-17").start, "2026-12-14");
  assert.equal(periodRange("fiscal", "2026-12-17").start, "2026-10-01");
  assert.equal(periodRange("fiscal", "2026-12-17").label, "ปีงบประมาณ 2570");
  assert.equal(workingDays("2026-12-14", "2026-12-21"), 5);
  assert.equal(bkkLocalToIso("2026-12-15T13:30"), "2026-12-15T06:30:00Z");
});
