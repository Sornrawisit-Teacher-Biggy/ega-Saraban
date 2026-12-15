import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { splitSql } from "../src/split-sql.ts";

test("แยกคำสั่ง SQL ของ migration ได้ครบ", () => {
  const stmts = splitSql(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  assert.equal(stmts.filter((s) => s.startsWith("CREATE TABLE")).length, 8);
  assert.ok(stmts.every((s) => !s.includes("--")));
});

test("ไม่ตัด -- ที่อยู่ในข้อความ", () => {
  assert.deepEqual(splitSql("INSERT INTO t VALUES ('a--b'); -- c\nSELECT 1;"), ["INSERT INTO t VALUES ('a--b')", "SELECT 1"]);
});
