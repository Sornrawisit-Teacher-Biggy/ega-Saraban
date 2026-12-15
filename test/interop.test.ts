import { test } from "node:test";
import assert from "node:assert/strict";
import { csvToExchange, fromExchange, parseLetterText, parseThaiDate, registerCsvRow, toExchange, URGENCY_OUT } from "../src/interop.ts";
import { checkUrgentRef, routeOf } from "../src/requests.ts";

test("วันที่ภาษาไทยหลายรูปแบบ → ISO", () => {
  assert.equal(parseThaiDate("15 ธันวาคม 2569"), "2026-12-15");
  assert.equal(parseThaiDate("๓ ม.ค. ๗๐"), "2027-01-03");
  assert.equal(parseThaiDate("1/10/2569"), "2026-10-01");
  assert.equal(parseThaiDate("ไม่มีวันที่"), null);
});

test("แยกข้อความที่คัดลอกจาก Smart Office", () => {
  const p = parseLetterText(`ด่วนที่สุด
ที่ ศธ ๐๔๓๐๓/ว๑๒๓๔
ลงวันที่ ๑๔ ธันวาคม ๒๕๖๙
จาก สำนักงานเขตพื้นที่การศึกษามัธยมศึกษาสุรินทร์
เรื่อง ขอให้รายงานข้อมูลนักเรียนรายบุคคล
เรียน ผู้อำนวยการโรงเรียนในสังกัด
โปรดรายงานภายในวันที่ 18 ธันวาคม 2569`);
  assert.equal(p.doc_no, "ศธ 04303/ว1234");
  assert.equal(p.doc_date, "2026-12-14");
  assert.equal(p.subject, "ขอให้รายงานข้อมูลนักเรียนรายบุคคล");
  assert.equal(p.from_org, "สำนักงานเขตพื้นที่การศึกษามัธยมศึกษาสุรินทร์");
  assert.equal(p.to_org, "ผู้อำนวยการโรงเรียนในสังกัด");
  assert.equal(p.speed_class, "most_urgent");
  assert.equal(p.external_deadline, "2026-12-18T16:30");
  assert.equal(p.secrecy, undefined);
});

test("รหัสชั้นความเร็วตรงกับ E-Saraban หลัก และแปลงไป-กลับได้", () => {
  assert.equal(URGENCY_OUT.most_urgent, "immediate");
  const row = { id: 7, direction: "in", reg_no: 12, year_be: 2569, subject: "ทดสอบ", doc_no: "ศธ 1/2", doc_date: "2026-12-14",
    received_at: "2026-12-15T02:00:00Z", from_org: "สพม.สุรินทร์", speed_class: "very_urgent", secrecy: "normal", status: "registered" };
  const x = toExchange(row);
  assert.equal(x.kind, "incoming");
  assert.equal(x.data.urgency, "very");
  assert.equal(x.data.receivedDate, "2026-12-15");
  const back = fromExchange(x);
  assert.equal(back.direction, "in");
  assert.equal(back.speed_class, "very_urgent");
  assert.equal(back.subject, "ทดสอบ");
  assert.equal(back.doc_no, "ศธ 1/2");
});

test("หนังสือลับไม่ส่งสาระออกนอกระบบ", () => {
  const x = toExchange({ id: 1, direction: "in", subject: "เรื่องลับ", secrecy: "secret", file_url: "https://x" });
  assert.ok(!x.title.includes("เรื่องลับ"));
  assert.equal(x.data.fileUrl, "");
  const row = registerCsvRow({ reg_no: 1, year_be: 2569, direction: "in", subject: "เรื่องลับ", secrecy: "confidential", status: "registered" }, "รร.");
  assert.ok(!row.join().includes("เรื่องลับ"));
});

test("CSV ทะเบียนตามแบบระเบียบ → นำเข้า", () => {
  const items = csvToExchange("﻿เลขทะเบียนรับ,ที่,ลงวันที่,จาก,ถึง,เรื่อง,การปฏิบัติ,หมายเหตุ\n15/2569,ศธ 04303/ว9,14 ธ.ค. 2569,สพม.สุรินทร์,รร.,\"เรื่อง, มีจุลภาค\",,\n");
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "incoming");
  assert.equal(items[0].title, "เรื่อง, มีจุลภาค");
  assert.equal(items[0].data.documentDate, "2026-12-14");
  assert.equal(items[0].id, "csv:incoming:15/2569");
});

test("ด่วนที่สุดต้องมีเลขที่หนังสืออ้างอิง", () => {
  assert.ok(checkUrgentRef("most_urgent", ""));
  assert.ok(checkUrgentRef("most_urgent", " ศ "));
  assert.equal(checkUrgentRef("most_urgent", "ศธ 04303/ว1234"), null);
  assert.equal(checkUrgentRef("very_urgent", ""), null);
});

test("แนะนำฝ่ายและผู้รับผิดชอบจาก SOP", () => {
  const r = routeOf("SOP-GA-12", "1=นางสาว ก\n3=นาย ข");
  assert.equal(r.division, 3);
  assert.equal(r.person, "นาย ข");
  assert.match(r.division_name, /ยานพาหนะ/);
  assert.equal(routeOf("OUT-BUD").division, null);
});
