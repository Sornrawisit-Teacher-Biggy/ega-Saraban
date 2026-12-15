// ตัวคัดกรองแบบกฎ (ใช้เมื่อไม่มี API key หรือเรียก AI ไม่สำเร็จ) — ทำงานได้เสมอ ไม่ต้องพึ่งอินเทอร์เน็ต

export type Relevance = "in_scope" | "partial" | "out_of_scope";
export type Priority = "urgent" | "high" | "normal" | "low";

export interface ScreenInput {
  title: string;
  detail: string;
  taskType: string;
  quantity: number | null;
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
  source: "claude" | "rules";
}

export const TASK_TYPES: { key: string; label: string; scope: Relevance; minutes: number }[] = [
  { key: "saraban_inout", label: "ลงรับ-ส่งหนังสือราชการ (งานสารบรรณ)", scope: "in_scope", minutes: 20 },
  { key: "official_letter", label: "ร่าง/พิมพ์หนังสือราชการของโรงเรียน", scope: "in_scope", minutes: 45 },
  { key: "order_announce", label: "จัดทำคำสั่ง/ประกาศโรงเรียน", scope: "in_scope", minutes: 45 },
  { key: "meeting", label: "เตรียมประชุม/บันทึกรายงานการประชุมของโรงเรียน", scope: "in_scope", minutes: 90 },
  { key: "pr", label: "ประชาสัมพันธ์งานของโรงเรียน", scope: "in_scope", minutes: 40 },
  { key: "facility", label: "ขอใช้อาคารสถานที่/ยานพาหนะ/โสตฯ", scope: "in_scope", minutes: 15 },
  { key: "doc_search", label: "ค้นหา/สำเนาเอกสารราชการที่เก็บไว้", scope: "in_scope", minutes: 20 },
  { key: "copy_scan", label: "ถ่ายเอกสาร/สแกน/เข้าเล่ม", scope: "partial", minutes: 15 },
  { key: "typing_other", label: "พิมพ์งาน/จัดทำเอกสารของกลุ่มงานอื่น/โครงการ", scope: "partial", minutes: 60 },
  { key: "personal", label: "งานส่วนบุคคล (ผลงาน/เอกสารการสอนของตนเอง)", scope: "out_of_scope", minutes: 60 },
  { key: "other", label: "อื่น ๆ", scope: "partial", minutes: 30 },
];

const IN_SCOPE_KW = [
  "หนังสือราชการ", "สารบรรณ", "ลงรับ", "ลงทะเบียนรับ", "ทะเบียนส่ง", "หนังสือส่ง", "บันทึกข้อความ",
  "คำสั่งโรงเรียน", "ประกาศโรงเรียน", "ประชุมครู", "ประชุมประจำเดือน", "รายงานการประชุม",
  "ประชาสัมพันธ์", "อาคารสถานที่", "ยานพาหนะ", "สำมะโน", "รับนักเรียน", "คณะกรรมการสถานศึกษา",
  "ควบคุมภายใน", "สารสนเทศ", "เขตพื้นที่", "สพป", "สพม", "สพฐ", "ต้นสังกัด", "ผู้อำนวยการสั่ง", "ผอ.สั่ง",
];

const OUT_GROUPS: { owner: string; kw: string[] }[] = [
  { owner: "กลุ่มบริหารวิชาการ", kw: ["แผนการสอน", "หลักสูตร", "ผลการเรียน", "ปพ.", "ปพ5", "ตารางสอน", "ข้อสอบ", "วัดผล", "ทะเบียนนักเรียน", "นิเทศ", "sar", "ประกันคุณภาพ"] },
  { owner: "กลุ่มบริหารงบประมาณ", kw: ["พัสดุ", "จัดซื้อ", "จัดจ้าง", "เบิกจ่าย", "การเงิน", "บัญชี", "ใบเสร็จ", "ฎีกา", "งบประมาณ"] },
  { owner: "กลุ่มบริหารงานบุคคล", kw: ["ใบลา", "การลา", "วิทยฐานะ", "ประเมินผลการปฏิบัติงาน", "เลื่อนเงินเดือน", "ทะเบียนประวัติ", "ก.พ.7", "pa", "ว.9"] },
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
  const refs: string[] = [];

  const inHits = includesAny(text, IN_SCOPE_KW);
  if (inHits.length) {
    score += 10 * Math.min(inHits.length, 2);
    reasons.push(`พบคำที่เกี่ยวกับงานบริหารทั่วไป: ${inHits.slice(0, 3).join(", ")}`);
    refs.push("ขอบข่ายงานกลุ่มบริหารทั่วไป");
    if (relevance === "partial" && i.forDepartment === "กลุ่มบริหารทั่วไป") relevance = "in_scope";
  }

  for (const g of OUT_GROUPS) {
    const hits = includesAny(text, g.kw);
    if (hits.length) {
      score -= 25;
      owner = g.owner;
      reasons.push(`เนื้องานเกี่ยวกับ ${hits.slice(0, 3).join(", ")} ซึ่งเป็นภารกิจของ${g.owner}`);
      refs.push("ขอบข่ายงานกลุ่มบริหารทั่วไป (หมายเหตุการแบ่งความรับผิดชอบ)");
      if (relevance === "in_scope") relevance = "partial";
      else relevance = "out_of_scope";
      break;
    }
  }

  const personal = includesAny(text, PERSONAL_KW);
  if (personal.length || i.forDepartment.startsWith("งานส่วนตัว") || type.key === "personal") {
    relevance = "out_of_scope";
    score = Math.min(score, 10);
    owner = "ผู้ขอดำเนินการเอง";
    reasons.push("เป็นงานส่วนบุคคล ไม่ใช่ภาระงานของเจ้าหน้าที่กลุ่มบริหารทั่วไป");
  }

  if (i.forDepartment && i.forDepartment !== "กลุ่มบริหารทั่วไป" && relevance === "in_scope" && !inHits.length) {
    relevance = "partial";
    owner = i.forDepartment;
    reasons.push(`งานนี้ทำให้ ${i.forDepartment}`);
  }

  score = Math.max(0, Math.min(100, score));

  // ลำดับความสำคัญ
  let priority: Priority = "normal";
  const urgentHits = includesAny(text, URGENT_KW);
  if (urgentHits.length && relevance !== "out_of_scope") priority = "urgent";
  else if (i.leadHours < 24 && relevance === "in_scope") priority = "high";
  if (relevance === "out_of_scope") priority = "low";
  else if (relevance === "partial" && priority === "normal") priority = "low";

  let minutes = type.minutes;
  if (i.quantity && i.quantity > 1 && (type.key === "copy_scan" || type.key === "typing_other")) {
    minutes = Math.round(type.minutes + Math.min(i.quantity, 500) * (type.key === "copy_scan" ? 0.2 : 3));
  }

  const advice: string[] = [];
  if (i.leadHours < i.minLeadHours)
    advice.push(`แจ้งล่วงหน้าเพียง ${i.leadHours.toFixed(1)} ชม. น้อยกว่าข้อตกลง ${i.minLeadHours} ชม.` +
      (relevance === "in_scope" ? " (งานในขอบข่าย ดำเนินการตามความเร่งด่วน)" : " ต้องให้หัวหน้ากลุ่มพิจารณา"));
  if (relevance === "out_of_scope") advice.push(`แนะนำให้ประสาน ${owner}`);
  if (relevance === "partial") advice.push("รับได้เมื่อภาระงานหลักไม่ล้น และควรได้รับความเห็นชอบจากหัวหน้ากลุ่ม");

  return {
    relevance,
    relevance_score: score,
    priority,
    category: type.label,
    reason: reasons.join(" • "),
    references: [...new Set(refs)],
    suggested_owner: owner,
    est_minutes: minutes,
    advice: advice.join(" • ") || "อยู่ในขอบข่ายงาน ดำเนินการตามลำดับคิว",
    source: "rules",
  };
}
