import { test } from "node:test";
import assert from "node:assert/strict";
import { dayList, addDaysStr } from "../src/dashboard.ts";

test("dayList: ย้อนหลังครบจำนวนวันและจบที่วันที่เลือก ข้ามเดือน/ปีได้", () => {
  const d = dayList("2027-01-02", 7);
  assert.equal(d.length, 7);
  assert.equal(d[0], "2026-12-27");
  assert.equal(d[6], "2027-01-02");
  assert.equal(addDaysStr("2028-02-28", 1), "2028-02-29");
});
