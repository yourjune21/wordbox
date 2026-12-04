// 단어 상자 서버 (Cloudflare Pages Functions)
// 모든 /api/* 요청을 여기서 처리해요.

import { AppError, Sheets, A1, parseSheetId, serviceAccount } from './google.js';
import { BridgeSheets, isBridgeUrl } from './bridge.js';

export const VERSION = '6.6';

const TABS = {
  words: { name: '단어', headers: ['id', '영단어', '뜻', '단원', '예문', '발음기호', '음성URL', '등록일', '예문뜻'] },
  learn: { name: '학습', headers: ['아이', 'id', '상자', '정답', '오답', '다음복습일', '첫학습일', '최근학습일'] },
  log:   { name: '기록', headers: ['일시', '날짜', '아이', 'id', '영단어', '유형', '결과', '구분'] },
  units: { name: '단원', headers: ['단원', '시험일', '메모'] },
  conf:  { name: '설정', headers: ['항목', '값'] }
};
const W = { id: 0, word: 1, meaning: 2, unit: 3, example: 4, phonetic: 5, audio: 6, added: 7, exampleKo: 8 };
const L = { pid: 0, id: 1, box: 2, ok: 3, ng: 4, due: 5, first: 6, last: 7 };
const COLS = 'ABCDEFGHI';

export const DEFAULT_SETTINGS = {
  newPerDay: 5, maxReview: 20, intervals: [1, 2, 4, 7, 14], masterInterval: 30,
  stageModes: ['e2k', 'random', 'tiles', 'dictation', 'dictation'], optionCount: 4,
  retryWrong: true, autoNext: true, autoNextDelay: 1.5, showExample: true, showPhonetic: false,
  testStyle: 'meaning', matchPairs: 6, order: 'new', examBoost: true, examWindow: 7
};
const MODE_KEYS = ['e2k', 'k2e', 'listen', 'random', 'card', 'tiles', 'dictation'];
const MODE_LABEL = {
  card: '카드', e2k: '뜻 고르기', k2e: '영어 고르기', listen: '듣고 고르기', tiles: '철자 타일',
  dictation: '받아쓰기', speak: '말하기', test: '단어 시험', match: '짝꿍 찾기'
};
const VOICES = ['asteria', 'luna', 'stella', 'athena', 'hera', 'orion', 'arcas', 'perseus', 'angus', 'orpheus', 'helios', 'zeus'];

/* ---------------- 공통 ---------------- */

const json = (data, status) => new Response(JSON.stringify(data), {
  status: status || 200,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
});
const tz = env => env.TZ || 'Asia/Seoul';
function today(env) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz(env), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function stamp(env, ms) {
  const d = new Date(ms || Date.now());
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz(env), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(d);
  const g = t => (p.find(x => x.type === t) || {}).value;
  return `${g('year')}-${g('month')}-${g('day')} ${g('hour') === '24' ? '00' : g('hour')}:${g('minute')}:${g('second')}`;
}
function addDays(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function dateStr(v) {
  const m = String(v || '').trim().match(/^(\d{4})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})/);
  return m ? m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0') : '';
}
const pad = (row, n) => { const r = (row || []).slice(0, n); while (r.length < n) r.push(''); return r.map(v => v == null ? '' : String(v)); };
const newId = p => (p || 'w') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const clamp = (v, lo, hi, d) => { const n = Math.round(Number(v)); return isNaN(n) ? d : Math.max(lo, Math.min(hi, n)); };
async function sha(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('wordbox:' + text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/* ---------------- 라우터 ---------------- */

export async function handle(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/?/, '').replace(/\/$/, '');
  try {
    if (path === 'tts') return await tts(context, url);
    if (path === 'config') return json(await getConfig(env, request));
    checkKey(env, request.headers.get('x-app-key'));
    const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (path === 'setup') return json(await setup(env, request, body));
    const sh = await openSheet(env, request);
    const pid = String(body.profile || url.searchParams.get('profile') || '');
    switch (path) {
      case 'data': return json(await getData(env, sh, pid));
      case 'words': return json(await addWords(env, sh, body));
      case 'results': return json(await saveResults(env, sh, body));
      case 'word/update': return json(await updateWord(sh, body));
      case 'word/delete': return json(await deleteWord(sh, body));
      case 'word/reset': return json(await resetWord(sh, body));
      case 'settings': return json(await saveSettings(sh, body));
      case 'profiles': return json(await profiles(sh, body));
      case 'units': return json(await saveUnit(sh, body));
      case 'verify-pin': return json({ ok: await verifyPin(sh, body.pin) });
      case 'ocr': return json(await ocr(env, body));
      case 'import': return json(await importOld(env, sh, body));
      case 'examples': return json(await fillExamples(env, sh));
      default: throw new AppError('NOT_FOUND', '없는 기능이에요: ' + path, 404);
    }
  } catch (e) {
    const status = e instanceof AppError ? e.status : 500;
    return json({ error: e.code || 'ERROR', message: e.message || String(e) }, status);
  }
}

function checkKey(env, key) {
  if (env.APP_PASSWORD && key !== env.APP_PASSWORD) throw new AppError('BAD_KEY', '가족 비밀번호가 맞지 않아요.', 401);
}

async function storedConfig(env) {
  if (!env.KV) return null;
  try { return await env.KV.get('config', 'json'); } catch (e) { return null; }
}

// 연결 방법: ① 시트 연결 스크립트(앱스크립트 웹 앱)  ② (선택) 서비스 계정
async function openSheet(env, request) {
  const c = await storedConfig(env);
  if (c && c.bridgeUrl) return new BridgeSheets(c.bridgeUrl, c.secret);
  const hb = request.headers.get('x-bridge-url');
  if (hb && isBridgeUrl(hb)) return new BridgeSheets(hb, '');
  const id = (c && c.sheetId) || parseSheetId(request.headers.get('x-sheet-id'));
  if (id && env.GOOGLE_SERVICE_ACCOUNT) return new Sheets(env, id);
  throw new AppError('NO_SHEET', '아직 연결된 구글 시트가 없어요.', 409);
}

async function getConfig(env, request) {
  const keyOk = !env.APP_PASSWORD || request.headers.get('x-app-key') === env.APP_PASSWORD;
  let saEmail = '';
  try { saEmail = serviceAccount(env).email; } catch (e) { }
  const c = keyOk ? await storedConfig(env) : null;
  return {
    version: VERSION,
    needKey: !!env.APP_PASSWORD,
    keyOk,
    configured: !!(c && (c.bridgeUrl || c.sheetId)),
    hasKV: !!env.KV,
    hasSA: !!saEmail,
    hasGemini: !!env.GEMINI_API_KEY,
    hasTTS: !!env.AI
  };
}

/* ---------------- 처음 연결 ---------------- */

async function setup(env, request, body) {
  const url = String(body.bridgeUrl || '').trim();
  if (!isBridgeUrl(url)) throw new AppError('BAD_URL', '웹 앱 URL이 아닌 것 같아요. 배포 후 나오는 https://script.google.com/macros/s/…/exec 주소를 붙여넣어 주세요.');
  // 이미 다른 시트가 연결돼 있고 부모 비밀번호가 있으면 확인
  const cur = await storedConfig(env);
  if (cur && cur.bridgeUrl && cur.bridgeUrl !== url) {
    try {
      const old = new BridgeSheets(cur.bridgeUrl, cur.secret);
      if (!(await verifyPin(old, body.auth))) throw new AppError('BAD_PIN', '부모님 비밀번호가 맞지 않아요.', 403);
    } catch (e) { if (e.code === 'BAD_PIN') throw e; }
  }
  // KV가 있으면 이 사이트만 쓸 수 있게 비밀값을 걸어요 (같은 주소로 다시 연결하면 기존 비밀값 사용)
  const secret = env.KV ? ((cur && cur.bridgeUrl === url && cur.secret) || crypto.randomUUID()) : '';
  const sh = new BridgeSheets(url, secret);
  const info = await sh.ping(secret);
  await ensureTabs(sh);
  const conf = await readConf(sh);
  if (!conf.profiles.length) await writeConf(sh, { profiles: JSON.stringify([{ id: 'p1', name: '' }]) });
  let saved = false;
  if (env.KV) { await env.KV.put('config', JSON.stringify({ bridgeUrl: url, secret, title: info.title, sheetUrl: sh.url, at: Date.now() })); saved = true; }
  return { ok: true, title: info.title, sheetUrl: sh.url, savedOnServer: saved };
}

async function ensureTabs(sh) {
  const meta = await sh.meta();
  const sheets = (meta.sheets || []).map(s => s.properties);
  const titles = sheets.map(s => s.title);
  const missing = Object.values(TABS).filter(t => !titles.includes(t.name));
  if (missing.length) {
    const res = await sh.batchUpdate(missing.map(t => ({
      addSheet: { properties: { title: t.name, gridProperties: { frozenRowCount: 1, columnCount: Math.max(t.headers.length, 8) } } }
    })));
    const fmt = [];
    (res.replies || []).forEach(r => {
      const sid = r.addSheet && r.addSheet.properties.sheetId;
      if (sid != null) fmt.push({
        repeatCell: {
          range: { sheetId: sid, startRowIndex: 0, endRowIndex: 1 },
          cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.92, green: 0.94, blue: 1 } } },
          fields: 'userEnteredFormat(textFormat,backgroundColor)'
        }
      });
    });
    await sh.batchUpdate(fmt);
  }
  // 헤더가 비어 있는 탭에 헤더 쓰기
  const tabs = Object.values(TABS);
  const firstRows = await sh.batchGet(tabs.map(t => A1(t.name, 'A1:I1')));
  await sh.updateMany(tabs.filter((t, i) => !(firstRows[i][0] || []).join('').trim())
    .map(t => ({ range: A1(t.name, 'A1'), values: [t.headers] }))
    .concat(((firstRows[0] || [])[0] || []).join('').trim() && !(firstRows[0][0] || [])[8] ? [{ range: A1(TABS.words.name, 'I1'), values: [['예문뜻']] }] : []));
  // 새 시트에 기본으로 있던 빈 탭(시트1/Sheet1) 정리
  if (missing.length) {
    const blank = sheets.filter(s => /^(시트|Sheet)\s?1$/i.test(s.title));
    if (blank.length) {
      const vals = await sh.batchGet(blank.map(s => A1(s.title, 'A1:E5')));
      const del = blank.filter((s, i) => !vals[i].length).map(s => ({ deleteSheet: { sheetId: s.sheetId } }));
      try { await sh.batchUpdate(del); } catch (e) { /* 지우지 못해도 괜찮아요 */ }
    }
  }
  return { title: meta.properties && meta.properties.title || '' };
}

/* ---------------- 설정 탭 ---------------- */

async function readConf(sh) {
  const [rows] = await sh.batchGet([A1(TABS.conf.name, 'A2:B')]);
  return parseConf(rows);
}
function parseConf(rows) {
  const map = {}, rowOf = {};
  (rows || []).forEach((r, i) => { const k = String(r[0] || '').trim(); if (k) { map[k] = r[1] == null ? '' : String(r[1]); rowOf[k] = i + 2; } });
  let profiles = [];
  try { profiles = JSON.parse(map.profiles || '[]'); } catch (e) { profiles = []; }
  return { map, rowOf, profiles: Array.isArray(profiles) ? profiles : [] };
}
async function writeConf(sh, kv, conf) {
  conf = conf || await readConf(sh);
  const updates = [], appends = [];
  Object.entries(kv).forEach(([k, v]) => {
    if (conf.rowOf[k]) updates.push({ range: A1(TABS.conf.name, 'A' + conf.rowOf[k] + ':B' + conf.rowOf[k]), values: [[k, v]] });
    else if (v !== null) appends.push([k, v]);
  });
  await sh.updateMany(updates);
  await sh.append(TABS.conf.name, appends);
}
function settingsOf(conf, pid) {
  let s = {};
  try { s = JSON.parse(conf.map['settings:' + pid] || '{}'); } catch (e) { }
  const out = Object.assign({}, DEFAULT_SETTINGS, s);
  if (!Array.isArray(out.intervals) || out.intervals.length !== 5) out.intervals = DEFAULT_SETTINGS.intervals.slice();
  if (!Array.isArray(out.stageModes) || out.stageModes.length !== 5) out.stageModes = DEFAULT_SETTINGS.stageModes.slice();
  return out;
}
async function verifyPin(sh, pin) {
  const conf = await readConf(sh);
  if (!conf.map.pin) return true;
  return conf.map.pin === await sha(String(pin || ''));
}
async function requirePin(sh, pin) {
  if (!(await verifyPin(sh, pin))) throw new AppError('BAD_PIN', '부모님 비밀번호가 맞지 않아요.', 403);
}

/* ---------------- 데이터 읽기 ---------------- */

async function getData(env, sh, pid) {
  const [wRows, lRows, logRows, uRows, cRows] = await sh.batchGet([
    A1(TABS.words.name, 'A2:I'), A1(TABS.learn.name, 'A2:H'), A1(TABS.log.name, 'B2:H'),
    A1(TABS.units.name, 'A2:C'), A1(TABS.conf.name, 'A2:B')
  ]);
  const conf = parseConf(cRows);
  if (!conf.profiles.length) {
    conf.profiles = [{ id: 'p1', name: '' }];
    await writeConf(sh, { profiles: JSON.stringify(conf.profiles) }, conf);
  }
  const profile = conf.profiles.find(p => p.id === pid) || conf.profiles[0];
  const t = today(env);

  // 시트에 직접 적은 단어: id·등록일 채우고, 뜻이 없으면 자동으로 찾기
  const words = wRows.map(r => pad(r, 9));
  const updates = [], fill = [];
  words.forEach((r, i) => {
    if (!r[W.word].trim()) return;
    const row = i + 2;
    if (!r[W.id].trim()) { r[W.id] = newId(); updates.push({ range: A1(TABS.words.name, 'A' + row), values: [[r[W.id]]] }); }
    if (!dateStr(r[W.added])) { r[W.added] = t; updates.push({ range: A1(TABS.words.name, 'H' + row), values: [[t]] }); }
    if (!r[W.meaning].trim() && fill.length < 20) fill.push(i);
  });
  if (fill.length) {
    const res = await lookup(env, fill.map(i => ({ word: words[i][W.word].trim(), needMeaning: true, needExample: !words[i][W.example], needDict: !words[i][W.phonetic] && !words[i][W.audio] })));
    fill.forEach((i, k) => {
      applyLookup(words[i], res[k]);
      updates.push({ range: A1(TABS.words.name, 'C' + (i + 2) + ':G' + (i + 2)), values: [words[i].slice(2, 7)] });
      if (words[i][W.exampleKo]) updates.push({ range: A1(TABS.words.name, 'I' + (i + 2)), values: [[words[i][W.exampleKo]]] });
    });
  }
  await sh.updateMany(updates);

  const learn = {};
  lRows.forEach(r => { r = pad(r, 8); if (r[L.pid] === profile.id && r[L.id]) learn[r[L.id]] = r; });
  const list = words.filter(r => r[W.word].trim()).map(r => {
    const l = learn[r[W.id]] || pad([], 8);
    return {
      id: r[W.id], word: r[W.word].trim(), meaning: r[W.meaning].trim(), unit: r[W.unit].trim(), example: r[W.example].trim(), exampleKo: r[W.exampleKo].trim(),
      phonetic: r[W.phonetic].trim(), audio: r[W.audio].trim(), addedAt: dateStr(r[W.added]),
      box: Math.max(0, Math.min(5, Number(l[L.box]) || 0)), correct: Number(l[L.ok]) || 0, wrong: Number(l[L.ng]) || 0,
      due: dateStr(l[L.due]), firstStudied: dateStr(l[L.first]), lastStudied: dateStr(l[L.last])
    };
  });

  const units = {};
  uRows.forEach(r => { r = pad(r, 3); const n = r[0].trim(); if (n) units[n] = { examDate: dateStr(r[1]), memo: r[2] }; });

  return {
    version: VERSION, today: t, profile, profiles: conf.profiles, words: list, units,
    stats: logStats(logRows, profile.id, t), settings: settingsOf(conf, profile.id),
    hasPin: !!conf.map.pin, hasGemini: !!env.GEMINI_API_KEY, hasTTS: !!env.AI,
    sheet: { url: sh.url || ('https://docs.google.com/spreadsheets/d/' + sh.id + '/edit') }
  };
}

function logStats(rows, pid, t) {
  // rows: [날짜, 아이, id, 영단어, 유형, 결과, 구분]
  const days = {}, modeAcc = {}, todayReview = new Set();
  let xp = 0;
  rows.forEach(r => {
    r = pad(r, 7);
    if (r[1] !== pid) return;
    const d = dateStr(r[0]); if (!d) return;
    const ok = r[5] === '정답';
    days[d] = (days[d] || 0) + 1;
    const m = r[4];
    if (!modeAcc[m]) modeAcc[m] = { ok: 0, n: 0 };
    modeAcc[m].n++; if (ok) modeAcc[m].ok++;
    xp += ok ? 10 : 2;
    if (d === t && r[6] === '오늘의 학습') todayReview.add(r[2]);
  });
  let streak = 0, d = days[t] ? t : addDays(t, -1);
  while (days[d]) { streak++; d = addDays(d, -1); }
  return { days, modeAcc, xp, streak, todayCount: days[t] || 0, todayReviewed: todayReview.size, totalDays: Object.keys(days).length };
}

/* ---------------- 단어 추가·수정 ---------------- */

async function addWords(env, sh, body) {
  const [rows] = await sh.batchGet([A1(TABS.words.name, 'B2:B')]);
  const existing = new Set(rows.map(r => String(r[0] || '').trim().toLowerCase()).filter(Boolean));
  const seen = new Set(), fresh = [];
  let dup = 0;
  (body.entries || []).slice(0, 300).forEach(e => {
    const w = String(e.word || '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
    if (!w || !/^[A-Za-z]/.test(w)) return;
    const k = w.toLowerCase();
    if (existing.has(k) || seen.has(k)) { dup++; return; }
    seen.add(k);
    fresh.push({ word: w, meaning: String(e.meaning || '').trim(), phonetic: String(e.phonetic || '').trim() });
  });
  if (fresh.length) {
    const t = today(env), unit = String(body.unit || '').trim();
    const res = await lookup(env, fresh.map(f => ({ word: f.word, meaning: f.meaning, needMeaning: !f.meaning, needExample: true, needDict: true })));
    const out = fresh.map((f, i) => {
      const r = [newId(), f.word, f.meaning, unit, '', f.phonetic, '', t, ''];
      applyLookup(r, res[i]);
      return r;
    });
    await sh.many([
      { op: 'updateMany', args: { data: [{ range: A1(TABS.words.name, 'I1'), values: [['예문뜻']] }] } },
      { op: 'append', args: { tab: TABS.words.name, rows: out } }
    ]);
  }
  return { added: fresh.length, dup, data: await getData(env, sh, String(body.profile || '')) };
}

async function findRow(sh, tab, match) {
  const [rows] = await sh.batchGet([A1(tab, 'A2:B')]);
  const i = rows.findIndex(r => match(pad(r, 2)));
  return i < 0 ? 0 : i + 2;
}

async function updateWord(sh, body) {
  await requirePin(sh, body.auth);
  const row = await findRow(sh, TABS.words.name, r => r[0] === body.id);
  if (!row) throw new AppError('NOT_FOUND', '단어를 찾지 못했어요. 새로고침 해주세요.', 404);
  const col = { word: 'B', meaning: 'C', unit: 'D', example: 'E', exampleKo: 'I' };
  const f = body.fields || {};
  await sh.updateMany(Object.keys(col).filter(k => f[k] != null)
    .map(k => ({ range: A1(TABS.words.name, col[k] + row), values: [[String(f[k]).trim()]] })));
  return { ok: true };
}

async function deleteWord(sh, body) {
  await requirePin(sh, body.auth);
  const row = await findRow(sh, TABS.words.name, r => r[0] === body.id);
  if (!row) return { ok: true };
  const meta = await sh.meta();
  const tab = (meta.sheets || []).find(s => s.properties.title === TABS.words.name);
  await sh.batchUpdate([{ deleteDimension: { range: { sheetId: tab.properties.sheetId, dimension: 'ROWS', startIndex: row - 1, endIndex: row } } }]);
  return { ok: true };
}

async function resetWord(sh, body) {
  await requirePin(sh, body.auth);
  const row = await findRow(sh, TABS.learn.name, r => r[0] === body.profile && r[1] === body.id);
  if (row) await sh.updateMany([{ range: A1(TABS.learn.name, 'C' + row), values: [[0]] }, { range: A1(TABS.learn.name, 'F' + row + ':G' + row), values: [['', '']] }]);
  return { ok: true };
}

/* ---------------- 학습 결과 ---------------- */

async function saveResults(env, sh, body) {
  const results = (body.results || []).slice(0, 200);
  const pid = String(body.profile || '');
  if (!results.length || !pid) return { ok: true };
  const [lRows, wRows, cRows] = await sh.batchGet([A1(TABS.learn.name, 'A2:H'), A1(TABS.words.name, 'A2:B'), A1(TABS.conf.name, 'A2:B')]);
  const st = settingsOf(parseConf(cRows), pid);
  const wordOf = {};
  wRows.forEach(r => { r = pad(r, 2); if (r[0]) wordOf[r[0]] = r[1]; });
  const rowIdx = {}, rows = lRows.map(r => pad(r, 8));
  rows.forEach((r, i) => { if (r[L.pid] === pid && r[L.id]) rowIdx[r[L.id]] = i; });
  const t = today(env), changed = new Set(), fresh = [], freshIdx = {}, logs = [];

  results.forEach(res => {
    if (!res || !res.id || !wordOf[res.id]) return;
    let r;
    if (rowIdx[res.id] !== undefined) { r = rows[rowIdx[res.id]]; changed.add(rowIdx[res.id]); }
    else if (freshIdx[res.id] !== undefined) r = fresh[freshIdx[res.id]];
    else { r = [pid, res.id, 0, 0, 0, '', '', '']; freshIdx[res.id] = fresh.length; fresh.push(r); }
    if (res.ok) r[L.ok] = (Number(r[L.ok]) || 0) + 1; else r[L.ng] = (Number(r[L.ng]) || 0) + 1;
    r[L.last] = t;
    if (res.kind === 'review') {
      const box = Number(r[L.box]) || 0;
      if (!dateStr(r[L.first])) r[L.first] = t;
      if (res.ok) {
        const nb = Math.min(box + 1, 5);
        r[L.box] = nb;
        r[L.due] = addDays(t, box >= 5 ? st.masterInterval : st.intervals[nb - 1]);
      } else { r[L.box] = 1; r[L.due] = addDays(t, 1); }
    }
    logs.push([stamp(env, res.at), t, pid, res.id, wordOf[res.id], MODE_LABEL[res.mode] || String(res.mode || ''),
      res.ok ? '정답' : '오답', res.kind === 'review' ? '오늘의 학습' : '자유 연습']);
  });
  await sh.many([
    { op: 'updateMany', args: { data: [...changed].map(i => ({ range: A1(TABS.learn.name, 'A' + (i + 2) + ':H' + (i + 2)), values: [rows[i]] })) } },
    { op: 'append', args: { tab: TABS.learn.name, rows: fresh } },
    { op: 'append', args: { tab: TABS.log.name, rows: logs } }
  ]);
  return { ok: true, saved: logs.length };
}

/* ---------------- 설정·아이·단원 ---------------- */

async function saveSettings(sh, body) {
  const conf = await readConf(sh);
  if (conf.map.pin && conf.map.pin !== await sha(String(body.auth || ''))) throw new AppError('BAD_PIN', '부모님 비밀번호가 맞지 않아요.', 403);
  const pid = String(body.profile || '');
  if (!conf.profiles.find(p => p.id === pid)) throw new AppError('NO_PROFILE', '아이 정보를 찾지 못했어요.');
  const s = body.settings || {}, cur = settingsOf(conf, pid);
  const bool = (v, d) => v == null ? d : !!v;
  const iv = Array.isArray(s.intervals) ? s.intervals : cur.intervals;
  const sm = Array.isArray(s.stageModes) ? s.stageModes : cur.stageModes;
  const clean = {
    newPerDay: clamp(s.newPerDay, 0, 50, cur.newPerDay),
    maxReview: clamp(s.maxReview, 5, 200, cur.maxReview),
    intervals: [0, 1, 2, 3, 4].map(i => clamp(iv[i], 1, 120, DEFAULT_SETTINGS.intervals[i])),
    masterInterval: clamp(s.masterInterval, 1, 365, cur.masterInterval),
    stageModes: [0, 1, 2, 3, 4].map(i => MODE_KEYS.includes(sm[i]) ? sm[i] : DEFAULT_SETTINGS.stageModes[i]),
    optionCount: Number(s.optionCount) === 3 ? 3 : 4,
    retryWrong: bool(s.retryWrong, cur.retryWrong),
    autoNext: bool(s.autoNext, cur.autoNext),
    autoNextDelay: Math.max(0.8, Math.min(4, Number(s.autoNextDelay) || cur.autoNextDelay)),
    showExample: bool(s.showExample, cur.showExample),
    showPhonetic: bool(s.showPhonetic, cur.showPhonetic),
    testStyle: s.testStyle === 'listen' ? 'listen' : 'meaning',
    matchPairs: clamp(s.matchPairs, 3, 8, cur.matchPairs),
    order: s.order === 'random' ? 'random' : 'new',
    examBoost: bool(s.examBoost, cur.examBoost),
    examWindow: clamp(s.examWindow, 1, 30, cur.examWindow)
  };
  const kv = { ['settings:' + pid]: JSON.stringify(clean) };
  if (body.newPin !== null && body.newPin !== undefined) {
    const p = String(body.newPin).trim();
    if (p === '') kv.pin = '';
    else if (/^\d{4}$/.test(p)) kv.pin = await sha(p);
    else throw new AppError('BAD_PIN_FORMAT', '비밀번호는 숫자 4자리로 정해 주세요.');
  }
  await writeConf(sh, kv, conf);
  return { settings: clean, hasPin: kv.pin !== undefined ? !!kv.pin : !!conf.map.pin };
}

async function profiles(sh, body) {
  const conf = await readConf(sh);
  const list = conf.profiles.slice();
  const name = String(body.name || '').trim().slice(0, 12);
  // 이름이 비어 있는 첫 아이 이름 정하기는 비밀번호 없이 허용
  const firstNaming = body.action === 'rename' && list.length === 1 && !list[0].name && body.id === list[0].id;
  if (!firstNaming && conf.map.pin && conf.map.pin !== await sha(String(body.auth || ''))) throw new AppError('BAD_PIN', '부모님 비밀번호가 맞지 않아요.', 403);
  if (body.action === 'add') {
    if (!name) throw new AppError('BAD_NAME', '이름을 입력해 주세요.');
    list.push({ id: newId('p'), name });
  } else if (body.action === 'rename') {
    const p = list.find(x => x.id === body.id);
    if (!p) throw new AppError('NO_PROFILE', '아이를 찾지 못했어요.');
    if (!name) throw new AppError('BAD_NAME', '이름을 입력해 주세요.');
    p.name = name;
  } else if (body.action === 'delete') {
    if (list.length <= 1) throw new AppError('LAST_PROFILE', '마지막 한 명은 지울 수 없어요.');
    const i = list.findIndex(x => x.id === body.id);
    if (i >= 0) list.splice(i, 1);
  } else throw new AppError('BAD_ACTION', '알 수 없는 요청이에요.');
  await writeConf(sh, { profiles: JSON.stringify(list) }, conf);
  return { profiles: list };
}

async function saveUnit(sh, body) {
  await requirePin(sh, body.auth);
  const unit = String(body.unit || '').trim();
  if (!unit) throw new AppError('BAD_UNIT', '단원 이름이 없어요.');
  const exam = body.examDate ? dateStr(body.examDate) : '';
  const [rows] = await sh.batchGet([A1(TABS.units.name, 'A2:C')]);
  const i = rows.findIndex(r => String(r[0] || '').trim() === unit);
  if (i >= 0) await sh.updateMany([{ range: A1(TABS.units.name, 'B' + (i + 2)), values: [[exam]] }]);
  else await sh.append(TABS.units.name, [[unit, exam, '']]);
  return { ok: true, unit, examDate: exam };
}

/* ---------------- 이전 앱(앱스크립트 v1~v5) 기록 가져오기 ---------------- */

async function importOld(env, sh, body) {
  await requirePin(sh, body.auth);
  const pid = String(body.profile || '');
  const items = Array.isArray(body.words) ? body.words.slice(0, 3000) : [];
  const oldLogs = Array.isArray(body.logs) ? body.logs.slice(0, 20000) : [];
  if (!pid) throw new AppError('NO_PROFILE', '아이 정보가 없어요.');
  let [wRows, lRows, gRows] = await sh.batchGet([A1(TABS.words.name, 'A2:H'), A1(TABS.learn.name, 'A2:H'), A1(TABS.log.name, 'A2:D')]);
  let removed = 0;
  if (body.replace) {
    // 기존 단어·학습 단계·학습 기록을 모두 지우고 시작 (아이·설정·단원 시험일은 그대로)
    const meta = await sh.meta();
    const idOf = name => ((meta.sheets || []).find(x => x.properties.title === name) || {}).properties;
    const del = [[TABS.words.name, wRows.length], [TABS.learn.name, lRows.length], [TABS.log.name, gRows.length]]
      .filter(([name, n]) => n > 0 && idOf(name))
      .map(([name, n]) => ({ deleteDimension: { range: { sheetId: idOf(name).sheetId, dimension: 'ROWS', startIndex: 1, endIndex: n + 1 } } }));
    removed = wRows.filter(r => String(r[W.word] || '').trim()).length;
    await sh.batchUpdate(del);
    wRows = []; lRows = []; gRows = [];
  }
  const byWord = {}, ids = new Set();
  wRows.forEach(r => { r = pad(r, 8); if (r[W.word].trim()) { byWord[r[W.word].trim().toLowerCase()] = r[W.id]; ids.add(r[W.id]); } });
  const learned = new Set();
  lRows.forEach(r => { r = pad(r, 8); if (r[L.pid] === pid && (Number(r[L.ok]) || Number(r[L.ng]) || Number(r[L.box]))) learned.add(r[L.id]); });
  const seenLog = new Set(gRows.map(r => { r = pad(r, 4); return r[0] + '|' + r[2] + '|' + r[3]; }));
  const idMap = {}, newWords = [], newLearn = [], t = today(env);
  let added = 0, merged = 0, progress = 0;
  items.forEach(x => {
    const word = String(x.word || '').replace(/\s+/g, ' ').trim();
    if (!word || !/^[A-Za-z]/.test(word)) return;
    const key = word.toLowerCase();
    let id = byWord[key];
    if (id) merged++;
    else {
      id = String(x.id || '').trim();
      if (!id || ids.has(id)) id = newId();
      ids.add(id); byWord[key] = id; added++;
      newWords.push([id, word, String(x.meaning || '').trim() || '(뜻을 입력해 주세요)', String(x.unit || '').trim(), String(x.example || '').trim(),
        String(x.phonetic || '').trim(), String(x.audio || '').trim(), dateStr(x.addedAt) || t, String(x.exampleKo || '').trim()]);
    }
    if (x.id) idMap[String(x.id)] = id;
    const box = Math.max(0, Math.min(5, Math.round(Number(x.box) || 0)));
    const ok = Math.round(Number(x.correct) || 0), ng = Math.round(Number(x.wrong) || 0);
    if (!learned.has(id) && (box || ok || ng)) {
      learned.add(id); progress++;
      newLearn.push([pid, id, box, ok, ng, dateStr(x.due), dateStr(x.firstStudied), dateStr(x.lastStudied)]);
    }
  });
  const logs = [];
  oldLogs.forEach(r => {
    if (!Array.isArray(r)) return;
    const [at, day, oid, word, mode, result, kind] = r.map(v => v == null ? '' : String(v));
    const id = idMap[oid] || byWord[String(word).trim().toLowerCase()];
    if (!id || !dateStr(day)) return;
    const k = at + '|' + pid + '|' + id;
    if (seenLog.has(k)) return;
    seenLog.add(k);
    logs.push([at, dateStr(day), pid, id, word, mode, result, kind]);
  });
  await sh.many([
    { op: 'append', args: { tab: TABS.words.name, rows: newWords } },
    { op: 'append', args: { tab: TABS.learn.name, rows: newLearn } },
    { op: 'append', args: { tab: TABS.log.name, rows: logs } }
  ]);
  return { ok: true, replaced: !!body.replace, removed, added, merged, progress, logs: logs.length, data: await getData(env, sh, pid) };
}

/* ---------------- 예문이 없는 단어에 예문 채우기 (앱이 뒤에서 조금씩 불러요) ---------------- */

async function fillExamples(env, sh) {
  if (!env.GEMINI_API_KEY) return { filled: 0, remaining: 0, updates: {} };
  const [rows] = await sh.batchGet([A1(TABS.words.name, 'A2:I')]);
  const words = rows.map(r => pad(r, 9));
  const need = [];
  words.forEach((r, i) => { if (r[W.word].trim() && r[W.id] && !r[W.example].trim()) need.push(i); });
  const batch = need.slice(0, 30);
  if (!batch.length) return { filled: 0, remaining: 0, updates: {} };
  const res = await lookup(env, batch.map(i => ({ word: words[i][W.word].trim(), meaning: /^\(/.test(words[i][W.meaning]) ? '' : words[i][W.meaning].trim(), needMeaning: false, needExample: true, needDict: false })));
  const data = [{ range: A1(TABS.words.name, 'I1'), values: [['예문뜻']] }], updates = {};
  let filled = 0;
  batch.forEach((i, k) => {
    const ex = res[k].example;
    if (!ex) return;
    filled++;
    data.push({ range: A1(TABS.words.name, 'E' + (i + 2)), values: [[ex]] });
    data.push({ range: A1(TABS.words.name, 'I' + (i + 2)), values: [[res[k].exampleKo || '']] });
    updates[words[i][W.id]] = { example: ex, exampleKo: res[k].exampleKo || '' };
  });
  if (filled) await sh.updateMany(data);
  return { filled, remaining: need.length - filled, updates, stuck: filled === 0 };
}

/* ---------------- 뜻·발음 자동 찾기 ---------------- */

async function fetchJson(url, opt, ms) {
  const r = await fetch(url, Object.assign({}, opt, { signal: AbortSignal.timeout(ms || 8000) }));
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

async function gemini(env, parts, ms) {
  const model = env.GEMINI_MODEL || 'gemini-2.5-flash';
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent?key=' + encodeURIComponent(env.GEMINI_API_KEY);
  const j = await fetchJson(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json', temperature: 0.2 } })
  }, ms || 25000);
  const text = (((j.candidates || [])[0] || {}).content || {}).parts ? j.candidates[0].content.parts.map(p => p.text || '').join('') : '[]';
  return JSON.parse(text.replace(/^```(json)?|```$/g, '').trim());
}

async function lookup(env, items) {
  const out = items.map(() => ({}));
  // 1) Gemini: 초등학생 눈높이의 짧은 뜻 + 아주 쉬운 예문(+ 예문 뜻)
  const needG = items.map((it, i) => (it.needMeaning || it.needExample) ? i : -1).filter(i => i >= 0);
  if (needG.length && env.GEMINI_API_KEY) {
    try {
      const list = needG.map(i => items[i].meaning ? { word: items[i].word, meaning: items[i].meaning } : { word: items[i].word });
      const arr = await gemini(env, [{ text: [
        '초등학교 3학년 아이의 영어 단어 공부용 자료를 만들어 주세요. 아래 목록의 각 영어 단어(또는 표현)마다:',
        '1) meaning: 초등학생이 이해하기 쉬운 짧은 한국어 뜻. 목록에 meaning이 이미 있으면 그대로 쓰세요. 없으면 가장 흔한 뜻 1~2개를 쉼표로, 품사 표시는 빼고.',
        '2) example: 그 단어를 그대로 넣은 아주 쉬운 영어 예문 하나. 8단어 이하, 현재형 위주, 아이 생활(학교·가족·동물·음식·놀이)과 관련된 내용. 주어진 뜻에 맞는 쓰임으로.',
        '3) exampleKo: 예문의 자연스러운 한국어 번역 (아이가 읽기 쉬운 말투).',
        'JSON 배열로만 답하세요: [{"word":"apple","meaning":"사과","example":"I eat an apple every day.","exampleKo":"나는 매일 사과를 먹어요."}]',
        '목록: ' + JSON.stringify(list)
      ].join('\n') }]);
      const map = {};
      (Array.isArray(arr) ? arr : []).forEach(x => { if (x && x.word) map[String(x.word).trim().toLowerCase()] = x; });
      needG.forEach(i => {
        const x = map[items[i].word.toLowerCase()];
        if (!x) return;
        if (items[i].needMeaning) out[i].meaning = String(x.meaning || '').trim();
        if (items[i].needExample !== false) {
          out[i].example = String(x.example || '').trim().slice(0, 140);
          out[i].exampleKo = String(x.exampleKo || '').trim().slice(0, 140);
        }
      });
    } catch (e) { /* 아래 구글 번역·사전으로 */ }
  }
  // 2) 구글 번역(보조) + 3) 사전(발음기호·녹음·예문)
  await Promise.all(items.map(async (it, i) => {
    const jobs = [];
    if (it.needMeaning && !out[i].meaning) jobs.push((async () => {
      try {
        const j = await fetchJson('https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ko&dt=t&q=' + encodeURIComponent(it.word), {}, 6000);
        const t = (j[0] || []).map(x => x[0]).join('').trim();
        if (t && t.toLowerCase() !== it.word.toLowerCase()) out[i].meaning = t;
      } catch (e) { }
    })());
    if (it.needDict && /^[A-Za-z'-]+$/.test(it.word)) jobs.push((async () => {
      try {
        const data = await fetchJson('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(it.word.toLowerCase()), {}, 6000);
        const d = parseDict(data);
        out[i].phonetic = d.phonetic; out[i].audio = d.audio;
        if (!out[i].example && it.needExample !== false) out[i].example = d.example;
      } catch (e) { }
    })());
    await Promise.all(jobs);
  }));
  return out;
}

function parseDict(data) {
  const r = { phonetic: '', audio: '', example: '' };
  (data || []).forEach(entry => {
    const ph = entry.phonetics || [];
    if (!r.phonetic) r.phonetic = entry.phonetic || (ph.find(p => p.text) || {}).text || '';
    if (!r.audio) {
      const us = ph.find(p => p.audio && /-us\.mp3$/.test(p.audio));
      let a = (us || ph.find(p => p.audio) || {}).audio || '';
      if (a.startsWith('//')) a = 'https:' + a;
      r.audio = a;
    }
    if (!r.example) (entry.meanings || []).some(m => (m.definitions || []).some(d => {
      if (d.example && d.example.length <= 90) { r.example = d.example; return true; }
      return false;
    }));
  });
  return r;
}

function applyLookup(r, l) {
  l = l || {};
  if (!String(r[W.meaning]).trim()) r[W.meaning] = l.meaning || '(뜻을 입력해 주세요)';
  if (!r[W.phonetic] && l.phonetic) r[W.phonetic] = l.phonetic;
  if (!r[W.audio] && l.audio) r[W.audio] = l.audio;
  if (!r[W.example] && l.example) { r[W.example] = l.example; if (l.exampleKo) r[W.exampleKo] = l.exampleKo; }
}

/* ---------------- 사진으로 단어 찾기 ---------------- */

async function ocr(env, body) {
  if (!env.GEMINI_API_KEY) throw new AppError('NO_KEY', '서버에 GEMINI_API_KEY가 없어요.', 400);
  const data = String(body.image || '');
  if (!data || data.length > 8000000) throw new AppError('BAD_IMAGE', '사진이 없거나 너무 커요.');
  let arr;
  try {
    arr = await gemini(env, [
      { text: [
        '이 사진은 초등학생 영어 교과서, 학습지 또는 단어 시험지입니다.',
        '사진에 있는 영어 단어·숙어·짧은 문장을 모두 찾아 주세요.',
        '사진에 한국어 뜻이 함께 적혀 있으면 meaning에 그대로 넣고, 없으면 초등학생이 이해하기 쉬운 짧은 한국어 뜻을 넣어 주세요.',
        '문제 번호, 지시문, 페이지 번호, 이름 칸 같은 것은 빼 주세요.',
        'JSON 배열로만 답하세요: [{"word":"apple","meaning":"사과"}]'
      ].join('\n') },
      { inline_data: { mime_type: body.mime || 'image/jpeg', data } }
    ], 40000);
  } catch (e) {
    throw new AppError('OCR_FAIL', '사진 인식에 실패했어요: ' + e.message, 502);
  }
  return {
    items: (Array.isArray(arr) ? arr : [])
      .map(x => ({ word: String(x.word || '').trim(), meaning: String(x.meaning || '').trim() }))
      .filter(x => /^[A-Za-z]/.test(x.word))
  };
}

/* ---------------- 발음 음성 (Workers AI + 캐시) ---------------- */

async function toBuffer(out) {
  if (!out) return null;
  if (out instanceof Response) return out.arrayBuffer();
  if (out instanceof ArrayBuffer) return out;
  if (out instanceof Uint8Array) return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
  if (typeof ReadableStream !== 'undefined' && out instanceof ReadableStream) return new Response(out).arrayBuffer();
  if (typeof out.audio === 'string') {
    const bin = atob(out.audio.replace(/^data:[^,]+,/, ''));
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  }
  return null;
}

async function tts(context, url) {
  const { env } = context;
  checkKey(env, url.searchParams.get('k') || context.request.headers.get('x-app-key'));
  const text = String(url.searchParams.get('text') || '').trim().slice(0, 200);
  if (!text) throw new AppError('NO_TEXT', '읽을 글자가 없어요.');
  let voice = String(url.searchParams.get('v') || env.TTS_VOICE || 'asteria').toLowerCase();
  if (!VOICES.includes(voice)) voice = 'asteria';
  const model = env.TTS_MODEL || '@cf/deepgram/aura-1';
  const key = 'tts2:' + model + ':' + voice + ':' + text.toLowerCase();
  const headers = { 'content-type': 'audio/mpeg', 'cache-control': 'public, max-age=31536000, immutable' };
  const cacheReq = new Request('https://tts-cache.local/' + encodeURIComponent(key));
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  if (cache) { const hit = await cache.match(cacheReq); if (hit) return hit; }
  let buf = env.KV ? await env.KV.get(key, 'arrayBuffer') : null;
  if (!buf) {
    if (!env.AI) throw new AppError('NO_AI', '서버 음성(Workers AI)이 연결되지 않았어요.', 503);
    // 목소리(speaker)는 꼭 넣어서 요청해요. 형식 옵션만 바꿔 가며 다시 시도
    const tries = [{ text, speaker: voice, encoding: 'mp3' }, { text, speaker: voice }];
    let lastErr = '';
    for (const input of tries) {
      try {
        const out = await env.AI.run(model, input, { returnRawResponse: true });
        if (out instanceof Response && !out.ok) { lastErr = 'HTTP ' + out.status + ' ' + (await out.text()).slice(0, 120); continue; }
        if (out instanceof Response && /json/.test(out.headers.get('content-type') || '')) {
          const j = await out.json().catch(() => ({}));
          if (j && typeof j.audio === 'string') { buf = await toBuffer(j); }
          else { lastErr = JSON.stringify(j).slice(0, 120); continue; }
        } else buf = await toBuffer(out);
        if (buf && buf.byteLength >= 200) break;
        buf = null;
      } catch (e) { lastErr = e.message; }
    }
    if (!buf) throw new AppError('TTS_FAIL', '음성을 만들지 못했어요: ' + lastErr, 502);
    if (env.KV) context.waitUntil(env.KV.put(key, buf));
  }
  const resp = new Response(buf, { headers });
  if (cache) context.waitUntil(cache.put(cacheReq, resp.clone()));
  return resp;
}
