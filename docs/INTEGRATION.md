# การเชื่อมต่อข้อมูล: E-Saraban หลักของโรงเรียน และ Smart Office สพม.สุรินทร์

เป้าหมาย: ใช้ข้อมูลร่วมกันโดยไม่ต้องกรอกซ้ำหรือแปลงข้อมูลมาก

## 1. หลักการ

- **รหัสชุดเดียวกับ E-Saraban หลัก** (Worker `esaraban` ในบัญชี PWK Smart School) ทั้งชั้นความเร็ว ชั้นความลับ และชื่อช่องข้อมูลใน `data`
- **คอลัมน์ทะเบียนตามแบบท้ายระเบียบงานสารบรรณ** สำหรับ CSV/Google Sheets: เลขทะเบียน, ที่, ลงวันที่, จาก, ถึง, เรื่อง, การปฏิบัติ, หมายเหตุ
- **ไม่นำเข้าซ้ำ**: ตรวจด้วยรหัสต้นทาง (`id` เช่น `esaraban:<uuid>`) และเลขที่หนังสือ + ลงวันที่ (แปลงเลขไทยและช่องว่างก่อนเทียบ)
- **หนังสือมีชั้นความลับไม่ส่งสาระออก** ส่งออกเฉพาะเลขทะเบียน เรื่องเป็นข้อความแทน และไม่มีลิงก์ไฟล์

## 2. รหัสข้อมูล

| ความหมาย | ระบบนี้ (`letters`) | รูปแบบแลกเปลี่ยน / E-Saraban หลัก |
|---|---|---|
| หนังสือรับ / ส่ง | `direction` in / out | `kind` incoming / outgoing |
| ปกติ · ด่วน · ด่วนมาก · ด่วนที่สุด | normal · urgent · very_urgent · most_urgent | normal · urgent · very · immediate |
| ชั้นความลับ | normal · confidential · secret · top_secret | เหมือนกัน |
| เรื่อง | `subject` | `title` |
| เลขทะเบียน / ปี พ.ศ. | `reg_no` / `year_be` | `data.number` / `data.orderYear` |
| ที่ (เลขที่หนังสือ) | `doc_no` | `data.reference` |
| ลงวันที่ | `doc_date` | `data.documentDate` (YYYY-MM-DD) |
| วันที่รับ | `received_at` | `data.receivedDate` |
| จาก / ถึง | `from_org` / `to_org` | `data.source` / `data.recipient` |
| กำหนดส่งตามหนังสือ | `external_deadline` | `data.due` |
| ฝ่าย/กลุ่มงานเจ้าภาพ | `owner_department` | `unit` |

## 3. API

ทุกเส้นทางใช้ได้ทั้งเจ้าหน้าที่ที่เข้าสู่ระบบ และระบบภายนอกที่ส่งกุญแจในส่วนหัว `x-api-key`
ออกกุญแจได้ที่ **ตั้งค่าระบบ › การเชื่อมต่อข้อมูล** (เฉพาะผู้ดูแลระบบ; ระบบแสดงกุญแจครั้งเดียวและเก็บเฉพาะค่าแฮช)

```
GET  /api/exchange/letters?since=<ISO>&dir=in|out   → { schema: "pwk-saraban-exchange/1", items: [...] }
POST /api/exchange/letters  { "items": [ ... ] }    → { created, duplicate, failed: [...] }
POST /api/exchange/letters  { "csv": "<ข้อความ CSV>" }
GET  /api/exchange/register.csv?dir=in|out&year=2569
POST /api/exchange/parse    { "text": "<ข้อความที่คัดลอกมา>" }   (เจ้าหน้าที่)
```

ตัวอย่างรายการ:

```json
{
  "id": "esaraban:3f2a…",
  "kind": "incoming",
  "title": "ขอให้รายงานข้อมูลนักเรียนรายบุคคล",
  "data": { "reference": "ศธ 04303/ว1234", "documentDate": "2026-12-14", "receivedDate": "2026-12-15",
            "source": "สพม.สุรินทร์", "urgency": "immediate", "secrecy": "normal", "due": "2026-12-18" }
}
```

## 4. E-Saraban หลักของโรงเรียน

- ดึงหนังสือรับจากระบบนี้เป็นระยะ ด้วย `GET /api/exchange/letters?since=` (เก็บเวลาที่ดึงล่าสุดไว้ฝั่ง E-Saraban หลัก)
- หรือส่งหนังสือที่ลงรับใน E-Saraban หลักเข้ามา ด้วย `POST /api/exchange/letters` โดยใช้ `id` = `esaraban:<record id>` เพื่อกันซ้ำ
- ทั้งสองระบบส่งออกเป็น Google Sheets ได้ตรงคอลัมน์ทะเบียนตามระเบียบ

> ยังไม่ได้แก้โค้ดฝั่ง E-Saraban หลัก งานถัดไปคือเพิ่มงานตั้งเวลา (scheduled) ฝั่งนั้นให้เรียก API นี้ด้วยกุญแจที่ออกให้

## 5. Smart Office สพม.สุรินทร์

ยังไม่พบ API สาธารณะของระบบสำนักงานอิเล็กทรอนิกส์ของ สพม.สุรินทร์ จึงใช้ 2 ทาง
1. **วางข้อความ**: คัดลอกหน้ารายละเอียดหนังสือ (ที่ / ลงวันที่ / เรื่อง / เรียน / จาก / ภายในวันที่) มาวางในแบบลงทะเบียนรับ
   ระบบแยกช่องข้อมูลให้ รองรับเลขไทย วันที่ไทยเต็มและย่อ และเตือนเมื่อหนังสือลงรับแล้ว
2. **CSV**: หากส่งออกรายการหนังสือเป็น Excel/CSV ได้ ให้ตั้งชื่อคอลัมน์ตามแบบทะเบียน แล้วนำเข้าที่ปุ่ม "⇅ นำเข้า/ส่งออก"

หาก สพม.สุรินทร์ เปิด API ในอนาคต ให้เพิ่มตัวแปลงใน `src/interop.ts` (`fromExchange`) โดยไม่ต้องแก้ส่วนอื่น
