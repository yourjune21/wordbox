/**
 * 단어 상자 — 구글 시트 연결 스크립트
 *
 * 쓰는 법
 *  1) 단어를 저장할 구글 시트에서 [확장 프로그램 → Apps Script]를 열어요.
 *  2) 기본으로 있는 내용을 지우고 이 코드를 통째로 붙여넣은 뒤 저장(💾)해요.
 *  3) [배포 → 새 배포 → 유형 선택(⚙️) → 웹 앱]
 *       - 실행 사용자: 나
 *       - 액세스 권한이 있는 사용자: 모든 사용자
 *     [배포]를 누르고 권한을 승인해요.
 *  4) 나온 "웹 앱 URL"(https://script.google.com/macros/s/…/exec)을 단어 상자 앱에 붙여넣어요.
 *
 * 이 스크립트는 시트를 읽고 쓰는 일만 해요. 화면은 단어 상자 사이트에서 보여줘요.
 * 다른 단어 상자와 연결을 풀고 싶으면 아래 resetConnection 함수를 한 번 실행하세요.
 */
const BRIDGE_VERSION = '1';

function doGet() {
  return out_({ ok: true, result: { message: '단어 상자 연결 스크립트가 동작 중이에요. 이 주소를 앱에 붙여넣으세요.', version: BRIDGE_VERSION } });
}

function doPost(e) {
  let body = {};
  try { body = JSON.parse(e.postData.contents); } catch (err) {
    return out_({ ok: false, error: 'BAD_REQUEST', message: '잘못된 요청이에요.' });
  }
  const props = PropertiesService.getScriptProperties();
  const saved = props.getProperty('SECRET');
  const args = body.args || {};
  if (body.op === 'ping' && args.claim) {
    if (!saved) props.setProperty('SECRET', String(args.claim));
    else if (saved !== String(args.claim)) {
      return out_({ ok: false, error: 'BAD_SECRET', message: '이 시트는 이미 다른 단어 상자에 연결돼 있어요. Apps Script 편집기에서 resetConnection 함수를 한 번 실행하면 다시 연결할 수 있어요.' });
    }
  } else if (saved && body.secret !== saved) {
    return out_({ ok: false, error: 'BAD_SECRET', message: '연결 정보가 맞지 않아요. 앱에서 시트를 다시 연결해 주세요.' });
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const result = run_(ss, body.op, args);
    return out_({ ok: true, result: result, url: ss.getUrl() });
  } catch (err) {
    return out_({ ok: false, error: 'SCRIPT', message: String((err && err.message) || err) });
  } finally {
    lock.releaseLock();
  }
}

function resetConnection() {
  PropertiesService.getScriptProperties().deleteProperty('SECRET');
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function run_(ss, op, a) {
  switch (op) {
    case 'ping':
      return { title: ss.getName(), version: BRIDGE_VERSION };
    case 'meta':
      return {
        properties: { title: ss.getName() },
        sheets: ss.getSheets().map(function (s, i) { return { properties: { sheetId: s.getSheetId(), title: s.getName(), index: i } }; })
      };
    case 'batchGet':
      return (a.ranges || []).map(function (r) { return read_(ss, r); });
    case 'updateMany':
      (a.data || []).forEach(function (d) { write_(ss, d.range, d.values); });
      return true;
    case 'append':
      return append_(ss, a.tab, a.rows || []);
    case 'batchUpdate':
      return { replies: (a.requests || []).map(function (rq) { return request_(ss, rq); }) };
    case 'many':
      return (a.ops || []).map(function (o) { return run_(ss, o.op, o.args || {}); });
  }
  throw new Error('알 수 없는 요청: ' + op);
}

/* 'Tab'!A2:H 같은 범위 → 0부터 세는 행·열 번호 */
function parseA1_(a1) {
  const m = String(a1).match(/^'((?:[^']|'')+)'(?:!([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?)?$/);
  if (!m) throw new Error('범위를 읽지 못했어요: ' + a1);
  const col = function (c) { return c.split('').reduce(function (n, ch) { return n * 26 + ch.charCodeAt(0) - 64; }, 0) - 1; };
  const single = m[2] && !m[4];
  return {
    tab: m[1].replace(/''/g, "'"),
    c1: m[2] ? col(m[2]) : 0,
    r1: m[3] ? Number(m[3]) - 1 : 0,
    c2: m[4] ? col(m[4]) : (single ? col(m[2]) : 25),
    r2: m[5] ? Number(m[5]) - 1 : (single && m[3] ? Number(m[3]) - 1 : 1e9)
  };
}

function sheet_(ss, tab) {
  const sh = ss.getSheetByName(tab);
  if (!sh) throw new Error("'" + tab + "' 탭이 없어요.");
  return sh;
}

function read_(ss, a1) {
  const p = parseA1_(a1), sh = sheet_(ss, p.tab);
  const lastR = sh.getLastRow(), lastC = sh.getLastColumn();
  const r2 = Math.min(p.r2, lastR - 1), c2 = Math.min(p.c2, lastC - 1);
  if (r2 < p.r1 || c2 < p.c1) return [];
  const vals = sh.getRange(p.r1 + 1, p.c1 + 1, r2 - p.r1 + 1, c2 - p.c1 + 1).getDisplayValues();
  const out = vals.map(function (row) {
    const r = row.slice();
    while (r.length && r[r.length - 1] === '') r.pop();
    return r;
  });
  while (out.length && !out[out.length - 1].length) out.pop();
  return out;
}

function rect_(values) {
  const w = values.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
  return { w: w, rows: values.map(function (r) { const x = r.map(function (v) { return v == null ? '' : String(v); }); while (x.length < w) x.push(''); return x; }) };
}

function ensureRows_(sh, last) {
  const max = sh.getMaxRows();
  if (last > max) sh.insertRowsAfter(max, last - max);
}

function write_(ss, a1, values) {
  if (!values || !values.length) return;
  const p = parseA1_(a1), sh = sheet_(ss, p.tab), r = rect_(values);
  if (!r.w) return;
  ensureRows_(sh, p.r1 + r.rows.length);
  sh.getRange(p.r1 + 1, p.c1 + 1, r.rows.length, r.w).setNumberFormat('@').setValues(r.rows);
}

function append_(ss, tab, rows) {
  if (!rows.length) return true;
  const sh = sheet_(ss, tab), r = rect_(rows);
  const start = sh.getLastRow() + 1;
  ensureRows_(sh, start + r.rows.length - 1);
  sh.getRange(start, 1, r.rows.length, r.w).setNumberFormat('@').setValues(r.rows);
  return true;
}

function byId_(ss, id) {
  const s = ss.getSheets().filter(function (x) { return x.getSheetId() === id; })[0];
  if (!s) throw new Error('탭을 찾지 못했어요.');
  return s;
}

function request_(ss, rq) {
  if (rq.addSheet) {
    const pr = rq.addSheet.properties || {};
    const sh = ss.insertSheet(pr.title);
    if (pr.gridProperties && pr.gridProperties.frozenRowCount) sh.setFrozenRows(pr.gridProperties.frozenRowCount);
    return { addSheet: { properties: { sheetId: sh.getSheetId(), title: sh.getName() } } };
  }
  if (rq.repeatCell) {
    const sh = byId_(ss, rq.repeatCell.range.sheetId);
    sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 8)).setFontWeight('bold').setBackground('#ebf0ff');
    return {};
  }
  if (rq.deleteSheet) {
    ss.deleteSheet(byId_(ss, rq.deleteSheet.sheetId));
    return {};
  }
  if (rq.deleteDimension) {
    const r = rq.deleteDimension.range;
    byId_(ss, r.sheetId).deleteRows(r.startIndex + 1, r.endIndex - r.startIndex);
    return {};
  }
  return {};
}
