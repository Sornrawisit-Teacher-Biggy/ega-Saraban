import { test } from "node:test";
import assert from "node:assert/strict";
import { ORG_2569, ROOMS, STRUCTURE_KB, unitOf } from "../src/kb-structure.ts";
import { matchSop } from "../src/sop.ts";
import { routeOf } from "../src/requests.ts";
import { screenByRules, type ScreenInput } from "../src/rules.ts";

const base: ScreenInput = {
  title: "", detail: "", taskType: "other", quantity: null, forDepartment: "กลุ่มบริหารทั่วไป",
  requesterDepartment: "กลุ่มบริหารวิชาการ", requesterPosition: "ครู", leadHours: 48, minLeadHours: 24, dueAtText: "",
};

test("โครงสร้าง 2569 มี 5 งาน และไม่มีชื่อบุคคลในฐานความรู้", () => {
  assert.equal(ORG_2569.length, 5);
  const all = JSON.stringify(STRUCTURE_KB);
  assert.doesNotMatch(all, /(^|[\s(])(นาย|นางสาว|นาง|ว่าที่ ?ร\.ต\.)[ก-ฮ][ก-๙]+ [ก-๙]{2,}/);
  assert.ok(ROOMS.some((r) => r.includes("หอประชุม")));
  assert.equal(new Set(STRUCTURE_KB.map((d) => d.title)).size, STRUCTURE_KB.length);
});

test("จับคู่คำขอกับงานตามคำสั่ง 2569", () => {
  assert.equal(unitOf("หลอดไฟห้อง 412 ดับ ปลั๊กไม่มีไฟ")?.sub, "งานไฟฟ้าและแสงสว่าง");
  assert.equal(unitOf("ขอยืมไมโครโฟนและโปรเจคเตอร์")?.sub, "งานโสตทัศนูปกรณ์");
  assert.equal(unitOf("ลงทะเบียนรับหนังสือราชการจาก สพม.")?.unit, "งานธุรการ");
  assert.equal(unitOf("ขอเปลี่ยนเครื่องกรองน้ำดื่ม")?.sub, "งานบริการน้ำดื่ม");
  assert.equal(unitOf("ขอดูภาพจากกล้องวงจรปิด")?.sub, "งานระบบกล้องวงจรปิด");
  assert.equal(unitOf("พิมพ์แผนการสอนวิชาคณิตศาสตร์"), null);
});

test("matchSop คืนมาตรฐานงานที่ตรงคำสำคัญ (เดิมคืน null เสมอ)", () => {
  assert.equal(matchSop("ขอให้ซ่อมแอร์และไฟฟ้าห้องประชุม")?.code, "SOP-GA-10");
  assert.equal(matchSop("ขอข้อมูลสอบถามทั่วไป"), null);
});

test("ผู้รับผิดชอบตามชื่องานที่ผู้ดูแลกำหนด", () => {
  const r = routeOf("SOP-GA-10", "งานไฟฟ้าและแสงสว่าง=ครูผู้รับผิดชอบไฟฟ้า", "ไฟดับทั้งอาคาร");
  assert.equal(r.unit_sub, "งานไฟฟ้าและแสงสว่าง");
  assert.equal(r.person, "ครูผู้รับผิดชอบไฟฟ้า");
  const r2 = routeOf("SOP-GA-10", "3=หัวหน้าฝ่ายอาคาร\nงานไฟฟ้าและแสงสว่าง=ครู ก.", "ไฟดับ");
  assert.equal(r2.person, "หัวหน้าฝ่ายอาคาร");
  assert.equal(r2.unit_person, "ครู ก.");
  assert.equal(routeOf("OUT-ACA", "", "ไฟดับ").unit, "");
});

test("กฎคัดกรองระบุงานที่รับผิดชอบ", () => {
  const r = screenByRules({ ...base, title: "ท่อประปาแตกหน้าห้องน้ำอาคาร 2" });
  assert.equal(r.relevance, "in_scope");
  assert.match(r.suggested_owner, /งานประปาและระบบระบายน้ำ/);
});

test("เรื่องมีน้ำหนักมากกว่ารายละเอียด", () => {
  assert.equal(unitOf("ขอใช้หอประชุมจัดอบรม\nอุปกรณ์เสริม: เครื่องเสียงสำหรับประชุม, โปรเจคเตอร์")?.sub, "งานบริหารจัดการห้องเรียน ห้องบริการ และห้องพิเศษ");
});
