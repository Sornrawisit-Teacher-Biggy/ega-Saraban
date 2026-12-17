# ติดตั้งระบบบน Cloudflare แบบไม่ต้องใช้รหัส API (กดในหน้าเว็บอย่างเดียว)

ระบบนี้ติดตั้งได้โดย**ไม่ต้องสร้าง API Token และไม่ต้องตั้ง Secret ใด ๆ**
ฐานข้อมูลสร้างให้อัตโนมัติ ตารางข้อมูลสร้างเองเมื่อเปิดใช้ครั้งแรก
ส่วนการเชื่อม Google และ AI ตั้งค่าได้จากหน้า "ตั้งค่าระบบ" ของเว็บ

## ทาง 1 — เปลี่ยนชื่อที่อยู่เว็บของระบบเดิม (ง่ายที่สุด ข้อมูลเดิมอยู่ครบ)
ที่อยู่ `general-esaraban.<ชื่อบัญชี>.workers.dev` ส่วน `<ชื่อบัญชี>` ตั้งได้เอง
1. เปิด Cloudflare บัญชีที่ระบบทำงานอยู่ → **Workers & Pages**
2. ด้านขวาของหน้า หัวข้อ **Account details** → **Subdomain** → **Change**
3. พิมพ์ชื่อใหม่ เช่น `pwk-general` → **Change** (รอ 1–5 นาที)
4. ที่อยู่ใหม่: `https://general-esaraban.pwk-general.workers.dev`

หมายเหตุ: ทุก Worker ในบัญชีนั้นจะเปลี่ยนที่อยู่ตามไปด้วย

## ทาง 2 — ติดตั้งในบัญชี Cloudflare ใหม่ (ได้ฐานข้อมูลใหม่ว่างเปล่า)
1. เปิดบัญชีใหม่ → **Workers & Pages** → **Create** → แท็บ **Workers** → **Import a repository**
2. **Connect GitHub** (ครั้งแรก) → อนุญาตให้เข้าถึง repository `ega-saraban`
3. เลือก repository `ega-saraban` → **Next**
4. ตั้งค่าโปรเจกต์
   - Project name: `general-esaraban`
   - Build command: ว่างไว้ · Deploy command: `npx wrangler deploy` (ค่าเริ่มต้น)
   - **Advanced settings › Branch** หรือ Production branch: `claude/epic-allen-2hh4fp`
5. **Deploy** → รอ 1–3 นาทีจนขึ้น Success
6. ถ้าชื่อบัญชีในที่อยู่มีคำที่ไม่ต้องการ ให้เปลี่ยนตาม "ทาง 1" ข้อ 2–3
7. เปิด `https://general-esaraban.<ชื่อบัญชี>.workers.dev/admin` **ทันที** → สร้างบัญชีผู้ดูแลระบบ
   (ผู้ที่เปิดหน้านี้คนแรกจะเป็นผู้ตั้งค่า จึงควรทำทันทีหลังติดตั้ง)
8. หน้า "ตั้งค่าระบบ" → ทำ 5 ขั้นตอนเชื่อม Google (ดู [GOOGLE.md](GOOGLE.md))

หลังจากนี้ทุกครั้งที่มีการปรับปรุงโค้ดใน GitHub ระบบจะ Deploy ให้อัตโนมัติ
