// ฟังก์ชันช่วยเรื่องเวลา (Asia/Bangkok = UTC+7 ไม่มี DST) และการเข้ารหัส PIN

export const BKK_OFFSET_MS = 7 * 3600 * 1000;

export function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** "2026-12-15T13:30" (เวลาไทย) -> ISO UTC */
export function bkkLocalToIso(local: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const t = Date.parse(`${local}:00+07:00`);
  return Number.isNaN(t) ? null : new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** วันที่ตามเวลาไทยของ instant หนึ่ง ในรูป YYYY-MM-DD */
export function bkkDate(d: Date = new Date()): string {
  return new Date(d.getTime() + BKK_OFFSET_MS).toISOString().slice(0, 10);
}

/** เวลาเที่ยงคืนตามเวลาไทยของวันที่ YYYY-MM-DD -> Date (UTC instant) */
export function bkkMidnight(date: string): Date {
  return new Date(Date.parse(`${date}T00:00:00+07:00`));
}

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export type Period = "day" | "week" | "month" | "year" | "fiscal";

/** ช่วงเวลารายงาน คืนค่า [startDate, endDateExclusive] เป็นวันที่ไทย */
export function periodRange(period: Period, date: string): { start: string; end: string; label: string } {
  const [y, m] = date.split("-").map(Number);
  const be = (yy: number) => yy + 543;
  switch (period) {
    case "day":
      return { start: date, end: addDays(date, 1), label: `วันที่ ${thaiDate(date)}` };
    case "week": {
      const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0=อา.
      const start = addDays(date, -((dow + 6) % 7)); // จันทร์
      const end = addDays(start, 7);
      return { start, end, label: `สัปดาห์ ${thaiDate(start)} – ${thaiDate(addDays(end, -1))}` };
    }
    case "month": {
      const start = `${y}-${String(m).padStart(2, "0")}-01`;
      const nm = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
      return { start, end: nm, label: `เดือน${THAI_MONTHS[m - 1]} ${be(y)}` };
    }
    case "year":
      return { start: `${y}-01-01`, end: `${y + 1}-01-01`, label: `ปี พ.ศ. ${be(y)}` };
    case "fiscal": {
      // ปีงบประมาณ: 1 ต.ค. – 30 ก.ย.
      const fy = m >= 10 ? y + 1 : y;
      return { start: `${fy - 1}-10-01`, end: `${fy}-10-01`, label: `ปีงบประมาณ ${be(fy)}` };
    }
  }
}

export const THAI_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];

export const THAI_MONTHS_ABBR = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];

export function thaiDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return `${d} ${THAI_MONTHS_ABBR[m - 1]} ${y + 543}`;
}

/** จำนวนวันทำการ (จ.–ศ.) ในช่วง [start, end) */
export function workingDays(start: string, end: string): number {
  let n = 0;
  for (let d = start; d < end; d = addDays(d, 1)) {
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (dow !== 0 && dow !== 6) n++;
  }
  return n;
}

export function randomToken(bytes = 24): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function hashPin(pin: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 100_000 },
    key,
    256,
  );
  return btoa(String.fromCharCode(...new Uint8Array(bits)));
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
