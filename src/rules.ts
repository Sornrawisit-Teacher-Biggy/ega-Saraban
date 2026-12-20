// ตัวคัดกรองแบบกฎ (ใช้เมื่อไม่มี API key หรือเรียก AI ไม่สำเร็จ) — ทำงานได้เสมอ ไม่ต้องพึ่งอินเทอร์เน็ต
import { matchSop, type SlaLevel } from "./sop.ts";
import { unitOf } from "./kb-structure.ts";

export type Relevance = "in_scope" | "partial" | "out_of_scope";
export type Priority = "urgent" | "high" | "normal" | "low";
/** ชั้นความเร็วตามระเบียบสำนักนายกรัฐมนตรีว่าด้วยงานสารบรรณ (ผู้ยื่นคำขอระบุ) */
export type SpeedClass = "normal" | "urgent" | "very_urgent" | "most_urgent";
export const SPEED_CLASSES: { key: SpeedClass; label: string }[] = [
  { key: "normal", label: "ปกติ" },
  { key: "urgent", label: "ด่วน" },
  { key: "very_urgent", label: "ด่วนมาก" },
  { key: "most_urgent", label: "ด่วนที่สุด" },
];

export interface ScreenInput {
  title: string;
  detail: string;
  taskType: string;
  quantity: number | null;
  quantityUnit?: string;
  speedClass?: SpeedClass;
  orderedBy?: string;
  forDepartment: string;
  requesterDepartment: string;
  requesterPosition: string;
  leadHours: number;
  minLeadHours: number;
  dueAtText: string;
}

export interface ScreenResult {
  relevance: Relevance;
  relevance_score: number;
  priority: Priority;
  category: string;
  reason: string;
  references: string[];
  suggested_owner: string;
  est_minutes: number;
  advice: string;
  /** รหัสมาตรฐานงาน SOP-GA-01..18 หรือ OUT-ACA/OUT-BUD/OUT-PER/PERSONAL */
  sop_code: string;
  /** ระดับ SLA ภายใน P1–P4 ตามคู่มือข้อ 2.4 */
  sla_level: SlaLevel;
  source: "claude" | "rules";
}

/** ประเภทงาน → SOP หลักที่เกี่ยวข้อง */
export const TASK_SOP: Record<string, string> = {
  saraban_inout: "SOP-GA-01", official_letter: "SOP-GA-01", order_announce: "SOP-GA-01", doc_search: "SOP-GA-01",
  copy_scan: "SOP-GA-01", meeting: "SOP-GA-02", pr: "SOP-GA-07", facility: "SOP-GA-09", personal: "PERSONAL",
};

export const TASK_TYPES: { key: string; label: string; scope: Relevance; minutes: number }[] = [
  { key: "saraban_inout", label: "งานสารบรรณ: ลงทะเบียนรับ-ส่งหนังสือราชการ", scope: "in_scope", minutes: 20 },
  { key: "official_letter", label: "จัดทำ/ร่างหนังสือราชการของสถานศึกษา", scope: "in_scope", minutes: 45 },
  { key: "order_announce", label: "จัดทำคำสั่ง/ประกาศของสถานศึกษา", scope: "in_scope", minutes: 45 },
  { key: "meeting", label: "จัดเตรียมการประชุมและจัดทำรายงานการประชุม", scope: "in_scope", minutes: 90 },
  { key: "pr", label: "ประชาสัมพันธ์งานของสถานศึกษา", scope: "in_scope", minutes: 40 },
  { key: "facility", label: "ขอใช้อาคารสถานที่ ยานพาหนะ หรือโสตทัศนูปกรณ์", scope: "in_scope", minutes: 15 },
  { key: "doc_search", label: "ค้นหาและสำเนาเอกสารราชการที่จัดเก็บ", scope: "in_scope", minutes: 20 },
  { key: "copy_scan", label: "ถ่ายสำเนา สแกน หรือเข้าเล่มเอกสาร", scope: "partial", minutes: 15 },
  { key: "typing_other", label: "จัดพิมพ์เอกสารของกลุ่มงานอื่นหรือโครงการ", scope: "partial", minutes: 60 },
  { key: "personal", label: "งานเฉพาะบุคคล (ผลงานหรือเอกสารการสอนของตนเอง)", scope: "out_of_scope", minutes: 60 },
  { key: "other", label: "อื่น ๆ (โปรดระบุในรายละเอียด)", scope: "partial", minutes: 30 },
];

const IN_SCOPE_KW = [
  "หนังสือราชการ", "สารบรรณ", "ลงรับ", "ลงทะเบียนรับ", "ทะเบียนส่ง", "หนังสือส่ง", "บันทึกข้อความ",
  "คำสั่งโรงเรียน", "ประกาศโรงเรียน", "ประชุมครู", "ประชุมประจำเดือน", "รายงานการประชุม",
  "ประชาสัมพันธ์", "อาคารสถานที่", "ยานพาหนะ", "สำมะโน", "รับนักเรียน", "คณะกรรมการสถานศึกษา",
  "ควบคุมภายใน", "สารสนเทศ", "เขตพื้นที่", "สพป", "สพม", "สพฐ", "ต้นสังกัด", "ผู้อำนวยการสั่ง", "ผอ.สั่ง",
];

const OUT_GROUPS: { owner: string; code: string; kw: string[] }[] = [
  { owner: "กลุ่มบริหารวิชาการ", code: "OUT-ACA", kw: ["แผนการสอน", "หลักสูตร", "ผลการเรียน", "ปพ.", "ปพ5", "ตารางสอน", "ข้อสอบ", "วัดผล", "ทะเบียนนักเรียน", "นิเทศ", "sar", "ประกันคุณภาพ"] },
  { owner: "กลุ่มบริหารงบประมาณ", code: "OUT-BUD", kw: ["พัสดุ", "จัดซื้อ", "จัดจ้าง", "เบิกจ่าย", "การเงิน", "บัญชี", "ใบเสร็จ", "ฎีกา", "งบประมาณ"] },
  { owner: "กลุ่มบริหารงานบุคคล", code: "OUT-PER", kw: ["ใบลา", "การลา", "วิทยฐานะ", "ประเมินผลการปฏิบัติงาน", "เลื่อนเงินเดือน", "ทะเบียนประวัติ", "ก.พ.7", "pa", "ว.9"] },
];

const PERSONAL_KW = ["ส่วนตัว", "ของตัวเอง", "ผลงานของ", "ทำผลงาน", "เลื่อนวิทยฐานะ", "เอกสารการสอนของ", "ใบงานของ", "งานลูก", "งานบ้าน"];

const URGENT_KW = ["ด่วนที่สุด", "ด่วนมาก", "วันนี้", "ทันที", "ภายในวันนี้"];

function includesAny(text: string, kws: string[]): string[] {
  const t = text.toLowerCase();
  return kws.filter((k) => t.includes(k.toLowerCase()));
}

export function screenByRules(i: ScreenInput): ScreenResult {
  const text = `${i.title}\n${i.detail}`;
  const type = TASK_TYPES.find((t) => t.key === i.taskType) ?? TASK_TYPES[TASK_TYPES.length - 1];
  let relevance: Relevance = type.scope;
  let score = relevance === "in_scope" ? 80 : relevance === "partial" ? 50 : 15;
  let owner = "กลุ่มบริหารทั่วไป";
  const reasons: string[] = [`ประเภทงาน "${type.label}"`];
  let sop = TASK_SOP[type.key] ?? matchSop(text)?.code ?? "SOP-GA-01";
  const refs: string[] = [];

  const inHits = includesAny(text, IN_SCOPE_KW);
  // จับคู่กับ "งาน" ตามคำสั่งโครงสร้างกลุ่มบริหารทั่วไป 2569
  const unit = unitOf(text);
  if (unit) {
    owner = `กลุ่มบริหารทั่วไป › ${unit.unit}${unit.sub !== unit.unit ? ` › ${unit.sub}` : ""}`;
    refs.push(`โครงสร้างกลุ่มบริหารทั่วไป 2569: ${unit.unit}`);
    if (!inHits.length) inHits.push(unit.sub);
  }
  if (inHits.length) {
    score += 10 * Math.min(inHits.length, 2);
    reasons.push(`เนื้อหาเกี่ยวข้องกับภารกิจกลุ่มบริหารทั่วไป ได้แก่ ${inHits.slice(0, 3).join(", ")}`);
    refs.push("ขอบข่ายงานกลุ่มบริหารทั่วไป");
    if (relevance === "partial" && i.forDepartment === "กลุ่มบริหารทั่วไป") relevance = "in_scope";
  }

  for (const g of OUT_GROUPS) {
    const hits = includesAny(text, g.kw);
    if (hits.length) {
      score -= 25;
      owner = g.owner;
      sop = g.code;
      reasons.push(`เนื้องานเกี่ยวกับ ${hits.slice(0, 3).join(", ")} ซึ่งเป็นภารกิจของ${g.owner}`);
      refs.push("ขอบข่ายงานกลุ่มบริหารทั่วไป (หมายเหตุการแบ่งความรับผิดชอบ)");
      if (relevance === "in_scope") relevance = "partial";
      else relevance = "out_of_scope";
      break;
    }
  }

  const personal = includesAny(text, PERSONAL_KW);
  if (personal.length || i.forDepartment.startsWith("งานส่วนตัว") || i.forDepartment.startsWith("งานเฉพาะบุคคล") || type.key === "personal") {
    relevance = "out_of_scope";
    score = Math.min(score, 10);
    owner = "ผู้ยื่นคำขอดำเนินการเอง";
    sop = "PERSONAL";
    reasons.push("เป็นงานเฉพาะบุคคล มิใช่ภาระงานของเจ้าหน้าที่กลุ่มบริหารทั่วไป");
  }

  if (i.forDepartment && i.forDepartment !== "กลุ่มบริหารทั่วไป" && relevance === "in_scope" && !inHits.length) {
    relevance = "partial";
    owner = i.forDepartment;
    reasons.push(`เป็นงานของ${i.forDepartment}`);
  }

  score = Math.max(0, Math.min(100, score));

  // ลำดับความสำคัญ
  let priority: Priority = "normal";
  const urgentHits = includesAny(text, URGENT_KW);
  const sc = i.speedClass ?? "normal";
  if ((urgentHits.length || sc === "most_urgent") && relevance !== "out_of_scope") priority = "urgent";
  else if ((sc === "very_urgent" || sc === "urgent") && relevance === "in_scope") priority = "high";
  else if (i.leadHours < 24 && relevance === "in_scope") priority = "high";
  if (relevance === "out_of_scope") priority = "low";
  else if (relevance === "partial" && priority === "normal") priority = "low";

  let minutes = type.minutes;
  if (i.quantity && i.quantity > 1 && (type.key === "copy_scan" || type.key === "typing_other")) {
    minutes = Math.round(type.minutes + Math.min(i.quantity, 500) * (type.key === "copy_scan" ? 0.2 : 3));
  }

  const advice: string[] = [];
  if (i.leadHours < i.minLeadHours)
    advice.push(`ยื่นคำขอล่วงหน้าเพียง ${i.leadHours.toFixed(1)} ชั่วโมง น้อยกว่าที่กำหนด (${i.minLeadHours} ชั่วโมง)` +
      (relevance === "in_scope" ? " เนื่องจากเป็นงานในขอบข่าย ให้ดำเนินการตามความเร่งด่วน" : " จึงต้องเสนอหัวหน้ากลุ่มบริหารทั่วไปพิจารณา"));
  if (relevance === "out_of_scope") advice.push(`ควรประสาน${owner}เพื่อดำเนินการ`);
  if (sop === "OUT-BUD")
    advice.push("ตามเส้นแบ่งอำนาจข้ามกลุ่ม กลุ่มบริหารทั่วไปห้ามจัดซื้อจัดจ้างหรือก่อหนี้ผูกพันเอง ให้จัดทำรายละเอียดความต้องการตามแบบ FM-GA-02 ส่งกลุ่มบริหารงบประมาณ");
  if (relevance === "partial") advice.push("รับดำเนินการได้เมื่อไม่กระทบภาระงานหลัก และควรได้รับความเห็นชอบจากหัวหน้ากลุ่ม");

  return {
    relevance,
    relevance_score: score,
    priority,
    category: type.label,
    reason: reasons.join(" • "),
    references: [...new Set(refs)],
    suggested_owner: owner,
    est_minutes: minutes,
    advice: advice.join(" • ") || "อยู่ในขอบข่ายงาน ให้ดำเนินการตามลำดับความสำคัญ",
    sop_code: sop,
    sla_level: priority === "urgent" ? "P2" : priority === "low" ? "P4" : "P3",
    source: "rules",
  };
}
