/**
 * General e-Saraban — ตัวเชื่อม Google Sheets / Google Drive (Google Apps Script Web App)
 *
 * หน้าที่
 *  1) รับข้อมูลจากระบบ (Cloudflare Worker) แล้วบันทึกลง Google Sheets ตามแผ่นงาน (upsert ตามคอลัมน์แรก หรือเพิ่มต่อท้าย)
 *  2) รับไฟล์/รูปภาพจากเบราว์เซอร์ (ด้วยใบอนุญาตที่ระบบลงนาม) แล้วจัดเก็บใน Google Drive แยกโฟลเดอร์ตามปี พ.ศ. และประเภท
 *  3) อ่านโครงสร้างไฟล์ Bigdata (ชื่อแผ่นงานและหัวคอลัมน์) เพื่อตรวจสอบก่อนนำข้อมูลมาใช้
 *  4) อ่านรายชื่อไฟล์ในโฟลเดอร์แบบฟอร์มอ้างอิง (เฉพาะชื่อ/ขนาด/วันที่ ไม่อ่านเนื้อไฟล์) เพื่อทำดัชนีค้นหาในระบบ
 *
 * วิธีติดตั้ง (แบบง่าย): หน้า "ตั้งค่าระบบ" › ขั้นตอนเชื่อม Google › ปุ่ม "คัดลอกโค้ด"
 *   ระบบใส่รหัสลับใน EMBEDDED_SECRET ให้อัตโนมัติ ไม่ต้องตั้งค่าเพิ่ม (รายละเอียด: docs/GOOGLE.md)
 * อย่าเผยแพร่โค้ดที่ใส่รหัสลับแล้ว หรือนำไปเก็บในที่สาธารณะ
 */

// รหัสลับร่วมกับระบบ: ระบบเติมให้เมื่อคัดลอกโค้ดจากหน้าตั้งค่า (Script properties: SHARED_SECRET มีลำดับก่อน)
var EMBEDDED_SECRET = '';

function secret_() {
  return PropertiesService.getScriptProperties().getProperty('SHARED_SECRET') || EMBEDDED_SECRET;
}

// ปลายทางตามที่โรงเรียนกำหนด (แก้ได้ที่ Script properties: SHEET_ID / FOLDER_ID / BIGDATA_ID)
var DEFAULTS = {
  SHEET_ID: '1xJR74s4WO8GzLjAeIg6TUmyB9pjVCH0jcBm0lbLRkDg',
  FOLDER_ID: '1ZTe8mPsZzhOZqXsLNatXzoqbLqPWPEma',
  BIGDATA_ID: '1TvCHsvd46dk43vz5XeUpN65Sl7JNl-v_'
};

function prop_(k) {
  var v = PropertiesService.getScriptProperties().getProperty(k);
  return v || DEFAULTS[k] || '';
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return out_({ ok: true, service: 'pwk-esaraban-google', note: 'ใช้งานผ่าน POST เท่านั้น' });
}

function doPost(e) {
  var body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, error: 'รูปแบบข้อมูลไม่ถูกต้อง' }); }
  var secret = secret_();
  if (!secret || secret.length < 24) return out_({ ok: false, error: 'ยังไม่มีรหัสลับ กรุณาคัดลอกโค้ดใหม่จากหน้าตั้งค่าระบบ' });
  // ไฟล์จากเบราว์เซอร์ผู้ใช้: ไม่มีรหัสลับ ต้องมีใบอนุญาตที่ระบบลงนาม
  if (body.action === 'upload_ticket') {
    try { return out_(uploadTicket_(body, secret)); } catch (err) { return out_({ ok: false, error: String(err && err.message || err) }); }
  }
  if (body.secret !== secret) return out_({ ok: false, error: 'รหัสลับไม่ถูกต้อง' });
  try {
    switch (body.action) {
      case 'ping': return out_(ping_());
      case 'sync': return out_(sync_(body.tables || {}));
      case 'bigdata': return out_(bigdata_());
      case 'list_folder': return out_(listFolder_(body.folder_id, body.max));
      default: return out_({ ok: false, error: 'ไม่รู้จักคำสั่ง ' + body.action });
    }
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message || err) });
  }
}

function ping_() {
  var ss = SpreadsheetApp.openById(prop_('SHEET_ID'));
  var folder = DriveApp.getFolderById(prop_('FOLDER_ID'));
  return {
    ok: true,
    sheet: { title: ss.getName(), url: ss.getUrl(), tabs: ss.getSheets().map(function (s) { return s.getName(); }) },
    folder: { name: folder.getName(), url: folder.getUrl() },
    bigdata: bigdata_()
  };
}

/**
 * tables: { "<ชื่อแผ่นงาน>": { columns: [...], rows: [[...]], mode: "upsert" | "append" } }
 * upsert ใช้คอลัมน์แรกเป็นคีย์ (เช่น เลขที่คำขอ) แทนที่แถวเดิม ไม่เกิดข้อมูลซ้ำ
 */
function sync_(tables) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var ss = SpreadsheetApp.openById(prop_('SHEET_ID'));
    var result = {};
    Object.keys(tables).forEach(function (name) {
      var t = tables[name];
      var cols = t.columns || [];
      var rows = (t.rows || []).map(function (r) { return cols.map(function (_, i) { return r[i] === null || r[i] === undefined ? '' : r[i]; }); });
      var sh = ss.getSheetByName(name) || ss.insertSheet(name);
      sh.getRange('A:A').setNumberFormat('@'); // คอลัมน์คีย์เป็นข้อความเสมอ (กันวันที่/ตัวเลขถูกแปลงรูปแบบ)
      if (sh.getLastRow() === 0) {
        sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold').setBackground('#fde3d3');
        sh.setFrozenRows(1);
      } else if (sh.getLastColumn() < cols.length) {
        // เพิ่มหัวคอลัมน์ใหม่ต่อท้าย (เมื่อระบบเพิ่มฟิลด์)
        sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold').setBackground('#fde3d3');
      }
      if (!rows.length) { result[name] = { inserted: 0, updated: 0 }; return; }
      var inserted = 0, updated = 0, toAppend = [];
      if (t.mode === 'upsert') {
        var last = sh.getLastRow();
        var keys = last > 1 ? sh.getRange(2, 1, last - 1, 1).getDisplayValues().map(function (r) { return r[0]; }) : [];
        var index = {};
        keys.forEach(function (k, i) { index[k] = i + 2; });
        rows.forEach(function (r) {
          var at = index[String(r[0])];
          if (at) { sh.getRange(at, 1, 1, cols.length).setValues([r]); updated++; }
          else { toAppend.push(r); index[String(r[0])] = -1; }
        });
      } else {
        toAppend = rows;
      }
      if (toAppend.length) {
        sh.getRange(sh.getLastRow() + 1, 1, toAppend.length, cols.length).setValues(toAppend);
        inserted = toAppend.length;
      }
      result[name] = { inserted: inserted, updated: updated };
    });
    return { ok: true, result: result };
  } finally {
    lock.releaseLock();
  }
}

function subFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function hmacHex_(secret, message) {
  var bytes = Utilities.computeHmacSha256Signature(message, secret, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { var v = (b + 256) % 256; return (v < 16 ? '0' : '') + v.toString(16); }).join('');
}

var KIND_FOLDER = { request: 'คำขอรับบริการ', 'in': 'หนังสือรับ', out: 'หนังสือส่ง' };

/**
 * อัปโหลดด้วยใบอนุญาต (ticket) ที่ระบบลงนามด้วย HMAC อายุ 15 นาที
 * ต้องตรงกับ ticketMessage / receiptMessage ใน src/google.ts
 */
function uploadTicket_(body, secret) {
  var t = body.ticket || {};
  var msg = ['upload', t.kind, t.ref, t.year, t.prefix, t.exp, t.max].join('|');
  if (!t.sig || hmacHex_(secret, msg) !== t.sig) return { ok: false, error: 'ใบอนุญาตอัปโหลดไม่ถูกต้อง' };
  if (Number(t.exp) < Date.now()) return { ok: false, error: 'ใบอนุญาตอัปโหลดหมดอายุ กรุณาแนบไฟล์ใหม่' };
  if (!KIND_FOLDER[t.kind]) return { ok: false, error: 'ประเภทไฟล์แนบไม่ถูกต้อง' };
  var bytes = Utilities.base64Decode(String(body.base64 || ''));
  if (!bytes.length || bytes.length > Number(t.max)) return { ok: false, error: 'ขนาดไฟล์ไม่ถูกต้อง (ไม่เกิน 10 MB)' };
  var name = String(body.name || 'file').replace(/[\\/:*?"<>|]/g, '_').slice(0, 150);
  var root = DriveApp.getFolderById(prop_('FOLDER_ID'));
  var folder = subFolder_(subFolder_(root, String(t.year)), KIND_FOLDER[t.kind]);
  var file = folder.createFile(Utilities.newBlob(bytes, String(body.mime || 'application/octet-stream'), t.prefix + '_' + name));
  file.setDescription('General e-Saraban ' + t.prefix);
  var url = file.getUrl();
  return { ok: true, id: file.getId(), url: url, size: bytes.length,
    receipt: hmacHex_(secret, ['receipt', t.sig, file.getId(), url, bytes.length].join('|')) };
}

/** อ่านเฉพาะโครงสร้าง (ชื่อแผ่นงาน จำนวนแถว และหัวคอลัมน์) ไม่ส่งข้อมูลรายบุคคลออก */
function bigdata_() {
  var id = prop_('BIGDATA_ID');
  if (!id) return { ok: false, error: 'ไม่ได้กำหนด BIGDATA_ID' };
  try {
    var ss = SpreadsheetApp.openById(id);
    return {
      ok: true, title: ss.getName(), url: ss.getUrl(),
      sheets: ss.getSheets().map(function (s) {
        var c = s.getLastColumn();
        return { name: s.getName(), rows: Math.max(0, s.getLastRow() - 1), headers: c ? s.getRange(1, 1, 1, Math.min(c, 40)).getDisplayValues()[0] : [] };
      })
    };
  } catch (err) {
    var f = DriveApp.getFileById(id);
    return { ok: false, title: f.getName(), mime: f.getMimeType(), url: f.getUrl(),
      error: 'ไฟล์นี้ไม่ใช่ Google Sheets (เช่น .xlsx) กรุณาเปิดแล้วเลือก ไฟล์ › บันทึกเป็น Google ชีต แล้วใส่รหัสไฟล์ใหม่ใน BIGDATA_ID' };
  }
}

/**
 * รายชื่อไฟล์ในโฟลเดอร์ (รวมโฟลเดอร์ย่อย) สำหรับคลังแบบฟอร์มอ้างอิง: คืนเฉพาะข้อมูลไฟล์ ไม่อ่านเนื้อหา
 * ไฟล์ Google Docs/Sheets/Slides ไม่มีนามสกุล จึงระบุชนิดให้เป็น gdoc / gsheet / gslides
 */
var NATIVE_EXT_ = {
  'application/vnd.google-apps.document': 'gdoc',
  'application/vnd.google-apps.spreadsheet': 'gsheet',
  'application/vnd.google-apps.presentation': 'gslides'
};
function listFolder_(folderId, max) {
  if (!/^[\w-]{10,100}$/.test(String(folderId || ''))) return { ok: false, error: 'รหัสโฟลเดอร์ไม่ถูกต้อง' };
  max = Math.min(Number(max) || 5000, 20000);
  var root = DriveApp.getFolderById(folderId);
  var files = [], truncated = false, started = Date.now();
  var queue = [{ folder: root, prefix: '' }];
  while (queue.length) {
    var cur = queue.shift();
    var it = cur.folder.getFiles();
    while (it.hasNext()) {
      if (files.length >= max || Date.now() - started > 100000) { truncated = true; break; }
      var f = it.next();
      var name = f.getName();
      if (/^(~\$|\.)/.test(name)) continue;
      var mime = f.getMimeType();
      if (mime === 'application/vnd.google-apps.shortcut') continue;
      files.push({
        path: cur.prefix + name.replace(/\//g, '／'), drive_id: f.getId(), ext: NATIVE_EXT_[mime] || '',
        size: NATIVE_EXT_[mime] ? null : f.getSize(), modified_at: f.getLastUpdated().toISOString()
      });
    }
    if (truncated) break;
    var sub = cur.folder.getFolders();
    while (sub.hasNext()) {
      var d = sub.next();
      queue.push({ folder: d, prefix: cur.prefix + d.getName().replace(/\//g, '／') + '/' });
    }
  }
  return { ok: true, name: root.getName(), files: files, truncated: truncated };
}

/** เรียกครั้งเดียวจากตัวแก้ไขสคริปต์ เพื่อสร้างรหัสลับและอนุญาตสิทธิ์ (ดู docs/GOOGLE.md) */
function setup() {
  var p = PropertiesService.getScriptProperties();
  if (!secret_()) p.setProperty('SHARED_SECRET', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  Logger.log('SHARED_SECRET = ' + secret_());
  Logger.log(JSON.stringify(ping_(), null, 2));
}
