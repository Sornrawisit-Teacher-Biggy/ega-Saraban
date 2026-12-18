import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import vm from "node:vm";
import { bkk, cell, hmacHex, letterRow, LETTER_COLUMNS, receiptMessage, requestRow, REQUEST_COLUMNS, ticketMessage } from "../src/google.ts";

// โหลด apps-script/Code.gs จริง พร้อม Utilities จำลอง เพื่อตรวจว่าลายเซ็นตรงกันทั้งสองฝั่ง
function loadGas(secret: string) {
  const ctx: Record<string, any> = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => (k === "SHARED_SECRET" ? secret : null) }) },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (t: string) => ({ t, setMimeType() { return this; } }) },
    Utilities: {
      Charset: { UTF_8: "utf8" },
      computeHmacSha256Signature: (m: string, k: string) => [...createHmac("sha256", k).update(m, "utf8").digest()].map((b) => (b > 127 ? b - 256 : b)),
      base64Decode: (s: string) => [...Buffer.from(s, "base64")],
      newBlob: (bytes: number[], mime: string, name: string) => ({ bytes, mime, name }),
    },
    DriveApp: { getFolderById: () => folder },
  };
  const files: any[] = [];
  const folder: any = {
    getFoldersByName: () => ({ hasNext: () => false }), createFolder: () => folder,
    createFile: (b: any) => { files.push(b); return { getId: () => "FILEID1234567890", getUrl: () => "https://drive.google.com/file/d/FILEID1234567890/view", setDescription() {} }; },
  };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL("../apps-script/Code.gs", import.meta.url), "utf8"), ctx);
  return { ctx, files };
}

test("ลายเซ็นใบอนุญาต/ใบรับ ตรงกันระหว่าง Worker และ Apps Script", async () => {
  const secret = "s".repeat(48);
  const { ctx, files } = loadGas(secret);
  const t = { kind: "request" as const, ref: 12, year: 2569, prefix: "GA2569-0012", exp: Date.now() + 60_000, max: 10 * 1048576 };
  const sig = await hmacHex(secret, ticketMessage(t));
  assert.equal(ctx.hmacHex_(secret, ticketMessage(t)), sig);
  const call = (b: unknown) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(b) } }).t);
  const ok = call({ action: "upload_ticket", ticket: { ...t, sig }, name: "a/b.pdf", mime: "application/pdf", base64: Buffer.from("%PDF").toString("base64") });
  assert.equal(ok.ok, true);
  assert.equal(files[0].name, "GA2569-0012_a_b.pdf");
  assert.equal(ok.receipt, await hmacHex(secret, receiptMessage(sig, ok.id, ok.url, ok.size)));
  // แก้ไขใบอนุญาต / หมดอายุ / ไม่มีรหัสลับ
  assert.equal(call({ action: "upload_ticket", ticket: { ...t, ref: 13, sig }, base64: "QQ==", name: "x" }).ok, false);
  const old = { ...t, exp: Date.now() - 1 };
  assert.equal(call({ action: "upload_ticket", ticket: { ...old, sig: await hmacHex(secret, ticketMessage(old)) }, base64: "QQ==", name: "x" }).ok, false);
  assert.match(call({ action: "sync", tables: {} }).error, /รหัสลับ/);
});

test("กันสูตรในเซลล์และแปลงเวลาเป็นเวลาไทย", () => {
  assert.equal(cell("=IMPORTXML(1)"), "'=IMPORTXML(1)");
  assert.equal(cell("+66 81"), "'+66 81");
  assert.equal(cell("ปกติ"), "ปกติ");
  assert.equal(cell(5), 5);
  assert.equal(cell(null), "");
  assert.equal(bkk("2026-12-15T02:30:00Z"), "2026-12-15 09:30");
  assert.equal(bkk(null), "");
});

test("แถว Sheets: คำขอไม่มีเบอร์โทร และหนังสือลับไม่เปิดเผยสาระ", () => {
  const row = requestRow({ code: "GA2569-0001", requester_phone: "0812345678", title: "ขอหนังสือ", status: "done", completed_at: "2026-12-01T00:00:00Z", due_at: "2026-12-02T00:00:00Z", channel: "verbal", ai_sop_code: "SOP-GA-01" }, "", "1=นาง ก");
  assert.equal(row.length, REQUEST_COLUMNS.length);
  assert.ok(!row.includes("0812345678"));
  assert.equal(row[REQUEST_COLUMNS.indexOf("ทันกำหนด")], "ทัน");
  assert.equal(row[REQUEST_COLUMNS.indexOf("ช่องทาง")], "สั่งด้วยวาจา");
  assert.equal(row[REQUEST_COLUMNS.indexOf("ผู้รับผิดชอบที่แนะนำ")], "นาง ก");
  const l = letterRow({ direction: "in", reg_no: 7, year_be: 2569, subject: "เรื่องลับ", secrecy: "secret", file_url: "https://x", owner_person: "ก", note: "n" });
  assert.equal(l.length, LETTER_COLUMNS.length);
  assert.equal(l[0], "รับ 7/2569");
  assert.ok(!l.includes("เรื่องลับ") && !l.includes("https://x"));
});

test("โค้ด Apps Script ที่ฝังรหัสลับจากหน้าตั้งค่า ใช้งานได้โดยไม่ต้องตั้ง Script properties", async () => {
  const src = readFileSync(new URL("../apps-script/Code.gs", import.meta.url), "utf8");
  const marker = "var EMBEDDED_SECRET = '';";
  assert.equal(src.split(marker).length, 2, "ต้องมีตำแหน่งรหัสลับเพียงหนึ่งแห่ง (src/config.ts ใช้แทนค่า)");
  const secret = "Ab3_-".repeat(9);
  const ctx: Record<string, any> = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (t: string) => ({ t, setMimeType() { return this; } }) },
  };
  vm.createContext(ctx);
  vm.runInContext(src.replace(marker, `var EMBEDDED_SECRET = '${secret}';`), ctx);
  const call = (b: unknown) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(b) } }).t);
  assert.equal(call({ action: "nope", secret: "wrong" }).error, "รหัสลับไม่ถูกต้อง");
  assert.match(call({ action: "nope", secret }).error, /ไม่รู้จักคำสั่ง/);
  // ไม่มีรหัสลับเลย → ปฏิเสธทุกคำขอ
  const empty: Record<string, any> = { ...ctx };
  vm.createContext(empty);
  vm.runInContext(src, empty);
  assert.match(JSON.parse(empty.doPost({ postData: { contents: JSON.stringify({ action: "ping", secret: "" }) } }).t).error, /ยังไม่มีรหัสลับ/);
});

test("เวอร์ชันใน package.json ตรงกับประวัติการปรับปรุง และเรียงใหม่สุดก่อน", async () => {
  const { RELEASES, VERSION } = await import("../src/version.ts");
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, VERSION);
  const key = (v: string) => v.split(".").map((n) => n.padStart(4, "0")).join(".");
  for (let i = 1; i < RELEASES.length; i++) {
    assert.ok(key(RELEASES[i - 1].version) > key(RELEASES[i].version), "เวอร์ชันต้องเรียงจากใหม่ไปเก่า");
    assert.ok(RELEASES[i - 1].date >= RELEASES[i].date);
  }
  for (const r of RELEASES) assert.match(r.date, /^\d{4}-\d{2}-\d{2}$/);
});
