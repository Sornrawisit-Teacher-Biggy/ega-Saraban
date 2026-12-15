// แยกไฟล์ migration เป็นคำสั่ง SQL ทีละคำสั่ง (ตัด comment `--` ที่อยู่นอกเครื่องหมายคำพูด)
export function splitSql(sql: string): string[] {
  return sql
    .split("\n")
    .map((line) => line.replace(/('(?:[^']|'')*')|--.*$/g, (_m, quoted: string | undefined) => quoted ?? ""))
    .join("\n")
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}
