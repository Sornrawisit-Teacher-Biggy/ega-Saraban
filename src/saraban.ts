// กติกาทะเบียนหนังสือรับ–ส่ง (FM-GA-01) ตาม SOP-GA-01 คู่มือ PWK-MAN-GA-001 v0.4
// - ชั้นความเร็ว 4 ระดับ และชั้นความลับ 4 ระดับ (ลับที่สุดห้ามส่งทางอิเล็กทรอนิกส์)
// - หนังสือเข้าหลัง 16.30 น. หรือวันหยุด ยืนยันรับไม่เกิน 10.00 น. ของวันทำการถัดไป (ระเบียบสารบรรณ ฉบับที่ 4 พ.ศ. 2564)
// - SLA ภายใน: ด่วนที่สุด ≤ 30 นาที, ด่วนมาก ≤ 2 ชั่วโมง, ด่วน/ปกติ ส่งต่อเจ้าภาพภายใน 1 วันทำการ

import { BKK_OFFSET_MS } from "./util.ts";
import type { SpeedClass } from "./rules.ts";

export type Secrecy = "normal" | "confidential" | "secret" | "top_secret";
export const SECRECY: { key: Secrecy; label: string }[] = [
  { key: "normal", label: "ปกติ" },
  { key: "confidential", label: "ลับ" },
  { key: "secret", label: "ลับมาก" },
  { key: "top_secret", label: "ลับที่สุด" },
];

export type Channel = "amss" | "email" | "paper" | "other";
export const CHANNELS: { key: Channel; label: string }[] = [
  { key: "amss", label: "ระบบ AMSS++ / MyOffice" },
  { key: "email", label: "อีเมลสารบรรณกลาง" },
  { key: "paper", label: "เอกสารกระดาษ / ไปรษณีย์ / ยื่นด้วยตนเอง" },
  { key: "other", label: "ช่องทางอื่น" },
];

export const SLA_MINUTES: Record<SpeedClass, number | "1wd"> = {
  most_urgent: 30,
  very_urgent: 120,
  urgent: "1wd",
  normal: "1wd",
};

const DAY_START = 8 * 60 + 30; // 08.30 น.
const DAY_END = 16 * 60 + 30; // 16.30 น.
const ACK_BY = 10 * 60; // 10.00 น.

/** เวลาไทยของ instant: วันที่ YYYY-MM-DD, นาทีนับจากเที่ยงคืน, วันในสัปดาห์ */
function local(t: number) {
  const d = new Date(t + BKK_OFFSET_MS);
  return { date: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes(), dow: d.getUTCDay() };
}
/** instant ของวันที่ไทย + นาที */
function at(date: string, minutes: number): number {
  return Date.parse(`${date}T00:00:00+07:00`) + minutes * 60_000;
}
function nextDate(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function isWorkingDay(date: string, holidays: Set<string>): boolean {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  return dow !== 0 && dow !== 6 && !holidays.has(date);
}

export function nextWorkingDay(date: string, holidays: Set<string>): string {
  let d = nextDate(date);
  while (!isWorkingDay(d, holidays)) d = nextDate(d);
  return d;
}

export interface LetterSla {
  /** เวลาเริ่มนับ SLA (เวลาราชการแรกที่หนังสือถึง) */
  clockStart: string;
  /** ต้องยืนยันรับภายใน (กรณีเข้านอกเวลาราชการ) */
  ackDue: string | null;
  /** ต้องเสนอ/ส่งต่อเจ้าภาพภายใน */
  forwardDue: string;
  afterHours: boolean;
}

/** คำนวณกำหนดเวลา SLA ของหนังสือรับตามชั้นความเร็ว */
export function letterSla(receivedAt: string, speed: SpeedClass, holidays: Set<string> = new Set()): LetterSla {
  const t = Date.parse(receivedAt);
  const l = local(t);
  let startDate = l.date;
  let startMin = l.min;
  let afterHours = false;
  if (!isWorkingDay(l.date, holidays) || l.min >= DAY_END) {
    afterHours = true;
    startDate = nextWorkingDay(l.date, holidays);
    startMin = DAY_START;
  } else if (l.min < DAY_START) {
    startMin = DAY_START;
  }
  const start = at(startDate, startMin);
  const ackDue = afterHours ? at(startDate, ACK_BY) : null;

  const rule = SLA_MINUTES[speed] ?? "1wd";
  let due: number;
  if (rule === "1wd") {
    // ภายใน 1 วันทำการ: ถึงเวลาเดียวกันของวันทำการถัดไป (ไม่เกิน 16.30 น.)
    const d = nextWorkingDay(startDate, holidays);
    due = at(d, Math.min(startMin, DAY_END));
  } else {
    // นับเวลาในเวลาราชการ ถ้าเกิน 16.30 น. ให้ต่อในวันทำการถัดไป
    let remain = rule;
    let date = startDate;
    let min = startMin;
    while (min + remain > DAY_END) {
      remain -= Math.max(0, DAY_END - min);
      date = nextWorkingDay(date, holidays);
      min = DAY_START;
    }
    due = at(date, min + remain);
  }
  const iso = (n: number) => new Date(n).toISOString().replace(/\.\d{3}Z$/, "Z");
  return { clockStart: iso(start), ackDue: ackDue ? iso(ackDue) : null, forwardDue: iso(due), afterHours };
}

/** ปรับเลขที่หนังสือให้เทียบซ้ำได้ เช่น "ศธ ๐๔๓๐๓/ว ๑๒๓" กับ "ศธ04303/ว123" */
export function normalizeDocNo(s: string): string {
  const thaiDigits = "๐๑๒๓๔๕๖๗๘๙";
  return s
    .replace(/[๐-๙]/g, (c) => String(thaiDigits.indexOf(c)))
    .replace(/[\s.]/g, "")
    .toLowerCase();
}

/** ชื่อไฟล์มาตรฐานสำหรับไฟล์สแกน: YYYY_CODE_NO.pdf (ปี พ.ศ.) */
export function standardFileName(yearBe: number, direction: "in" | "out", regNo: number): string {
  return `${yearBe}_${direction === "in" ? "IN" : "OUT"}_${String(regNo).padStart(4, "0")}.pdf`;
}

/** อายุการเก็บ: ปกติไม่น้อยกว่า 10 ปี, เอกสารสำคัญทางกฎหมาย/การเงินไม่น้อยกว่า 20 ปี, 0 = เก็บตลอดไป */
export const RETENTION_OPTIONS = [10, 20, 0];

/** ปีที่ครบอายุการเก็บ (พ.ศ.) นับจากสิ้นปีปฏิทินที่ลงทะเบียน */
export function retentionDueYear(yearBe: number, years: number): number | null {
  return years > 0 ? yearBe + years : null;
}
