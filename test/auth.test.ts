import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normUsername, OWNER_USERNAME, passwordProblem } from "../src/auth.ts";

test("นโยบายรหัสผ่านมาตรฐาน", () => {
  assert.equal(passwordProblem("abc12345"), "");
  assert.match(passwordProblem("abc1234"), /8–64/);
  assert.match(passwordProblem("abcdefgh"), /ตัวเลข/);
  assert.match(passwordProblem("12345678"), /ตัวอักษร/);
  assert.match(passwordProblem("abcd 1234"), /ช่องว่าง/);
  assert.match(passwordProblem("a1".repeat(33)), /8–64/);
});

test("ชื่อผู้ใช้ไม่แยกตัวพิมพ์ และบัญชีผู้ดูแลหลักคือ Admin424", () => {
  assert.equal(normUsername("  Admin424 "), OWNER_USERNAME);
  assert.equal(OWNER_USERNAME, "admin424");
});

test("ไม่มีรหัสผ่านจริงในซอร์สโค้ด (เก็บเฉพาะค่าแฮชในฐานข้อมูล)", () => {
  const src = readFileSync(new URL("../src/auth.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /provision/i);
  assert.match(src, /hashPin\(/);
});
