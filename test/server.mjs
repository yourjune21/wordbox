// 로컬 통합 테스트용: 구글 API·Cloudflare 바인딩을 흉내 내고 public/ + /api 를 띄워요
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { handle } from '../src/app.js';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../public');
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });

// ---- 가짜 구글 시트 ----
export const BOOKS = {};
export const geminiKeys = [];
export const geminiModels = [];
const LINK_SHARED = new Set(['SHEET_LINK_SHARED_AAAAAAAAAAAA']);
function book(id) {
  if (!BOOKS[id]) BOOKS[id] = { title: '새 스프레드시트', sheets: [{ id: 0, title: '시트1', rows: [] }] };
  return BOOKS[id];
}
const colN = c => c.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
function parseA1(a1) {
  const m = a1.match(/^'((?:[^']|'')+)'(?:!([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?)?$/);
  if (!m) throw new Error('bad a1 ' + a1);
  return { tab: m[1].replace(/''/g, "'"), c1: m[2] ? colN(m[2]) : 0, r1: m[3] ? +m[3] - 1 : 0, c2: m[4] ? colN(m[4]) : (m[2] && !m[4] ? colN(m[2]) : 25), r2: m[5] ? +m[5] - 1 : (m[3] && !m[4] ? +m[3] - 1 : 1e9) };
}
function getRange(b, a1) {
  const p = parseA1(a1), sh = b.sheets.find(s => s.title === p.tab);
  if (!sh) throw Object.assign(new Error('Unable to parse range: ' + a1), { status: 400 });
  const out = [];
  for (let r = p.r1; r <= Math.min(p.r2, sh.rows.length - 1); r++) {
    const row = (sh.rows[r] || []).slice(p.c1, p.c2 + 1).map(v => v == null ? '' : String(v));
    while (row.length && row[row.length - 1] === '') row.pop();
    out.push(row);
  }
  while (out.length && !out[out.length - 1].length) out.pop();
  return out;
}
function setRange(b, a1, values) {
  const p = parseA1(a1), sh = b.sheets.find(s => s.title === p.tab);
  values.forEach((row, i) => {
    const r = p.r1 + i;
    while (sh.rows.length <= r) sh.rows.push([]);
    row.forEach((v, j) => { sh.rows[r][p.c1 + j] = v == null ? '' : String(v); });
  });
}
function lastRow(sh) { let n = sh.rows.length; while (n > 0 && !(sh.rows[n - 1] || []).some(v => v !== '' && v != null)) n--; return n; }
let tokenCalls = 0;
export const stats = { get tokenCalls() { return tokenCalls; } };

async function fakeGoogle(url, opt) {
  const u = new URL(url);
  const body = opt && opt.body ? (typeof opt.body === 'string' && opt.body.startsWith('{') ? JSON.parse(opt.body) : opt.body) : null;
  const J = (o, s) => new Response(JSON.stringify(o), { status: s || 200, headers: { 'content-type': 'application/json' } });
  if (u.hostname === 'oauth2.googleapis.com') { tokenCalls++; return String(body).includes('assertion=ey') ? J({ access_token: 'tok', expires_in: 3600 }) : J({ error: 'invalid_grant' }, 400); }
  if (u.hostname === 'sheets.googleapis.com') {
    const m = u.pathname.match(/^\/v4\/spreadsheets\/([^/:]+)(.*)$/);
    const id = decodeURIComponent(m[1]), rest = decodeURIComponent(m[2]);
    if (!LINK_SHARED.has(id) && !BOOKS[id]) return J({ error: { message: 'The caller does not have permission' } }, 403);
    const b = book(id);
    try {
      if (rest === '' ) return J({ properties: { title: b.title }, sheets: b.sheets.map((s, i) => ({ properties: { sheetId: s.id, title: s.title, index: i } })) });
      if (rest === '/values:batchGet') return J({ valueRanges: u.searchParams.getAll('ranges').map(r => ({ range: r, values: getRange(b, r) })) });
      if (rest === '/values:batchUpdate') { body.data.forEach(d => setRange(b, d.range, d.values)); return J({}); }
      if (rest.startsWith('/values/') && rest.endsWith(':append')) {
        const a1 = rest.slice(8, -7), p = parseA1(a1), sh = b.sheets.find(s => s.title === p.tab);
        const start = lastRow(sh);
        body.values.forEach((row, i) => { sh.rows[start + i] = row.map(v => v == null ? '' : String(v)); });
        return J({});
      }
      if (rest === ':batchUpdate') {
        const replies = body.requests.map(rq => {
          if (rq.addSheet) { const id2 = Math.floor(Math.random() * 1e9); b.sheets.push({ id: id2, title: rq.addSheet.properties.title, rows: [] }); return { addSheet: { properties: { sheetId: id2, title: rq.addSheet.properties.title } } }; }
          if (rq.deleteSheet) { b.sheets = b.sheets.filter(s => s.id !== rq.deleteSheet.sheetId); return {}; }
          if (rq.deleteDimension) { const r = rq.deleteDimension.range, sh = b.sheets.find(s => s.id === r.sheetId); sh.rows.splice(r.startIndex, r.endIndex - r.startIndex); return {}; }
          return {};
        });
        return J({ replies });
      }
    } catch (e) { return J({ error: { message: e.message } }, e.status || 400); }
    return J({ error: { message: 'unknown ' + rest } }, 404);
  }
  if (u.hostname === 'generativelanguage.googleapis.com') {
    const key = u.searchParams.get('key');
    geminiKeys.push(key);
    if (key === 'AIzaBAD_KEY_xxxxxxxxxxxxxxxxxxxxxxxx') return J({ error: { message: 'API key not valid' } }, 400);
    if (u.pathname.endsWith('/models')) return J({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-9.9-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-9.9-flash-lite', supportedGenerationMethods: ['generateContent'] }, { name: 'models/text-embedding-9', supportedGenerationMethods: ['embedContent'] }] });
    if (process.env.ONLY_MODEL ? !u.pathname.includes(process.env.ONLY_MODEL + ':') : /gemini-flash-latest|gemini-2\.5-flash:/.test(u.pathname)) { geminiModels.push('404:' + u.pathname.split('/').pop()); return J({ error: { message: 'models/x is not found' } }, 404); }
    if (process.env.ALL_BUSY && u.pathname.includes(':generateContent')) { geminiModels.push('503:' + u.pathname.split('/').pop()); return J({ error: { message: 'This model is currently experiencing high demand.' } }, 503); }
    if (process.env.BUSY_MODEL && u.pathname.includes(process.env.BUSY_MODEL + ':')) { geminiModels.push('503:' + u.pathname.split('/').pop()); return J({ error: { message: 'This model is currently experiencing high demand.' } }, 503); }
    geminiModels.push(u.pathname.split('/').pop());
    const txt = JSON.stringify(body);
    if (txt.includes('inline_data')) return J({ candidates: [{ content: { parts: [{ text: '[{"word":"tiger","meaning":"호랑이"},{"word":"lion","meaning":"사자"}]' }] } }] });
    const prompt = body.contents[0].parts[0].text;
    const list = JSON.parse(prompt.slice(prompt.indexOf('목록: ') + 4));
    const dict = { apple: '사과', banana: '바나나', grape: '포도', cat: '고양이', dog: '개', 'get up': '일어나다' };
    const out = list.map(x => ({ word: x.word, meaning: x.meaning || dict[x.word.toLowerCase()] || ('뜻:' + x.word), example: `I like the ${x.word}.`, exampleKo: `나는 ${x.meaning || dict[x.word.toLowerCase()] || x.word}이(가) 좋아요.` })).filter(x => x.meaning || true);
    return J({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }] });
  }
  if (u.hostname === 'translate.googleapis.com') { const q = u.searchParams.get('q'); return J([[[q === 'orange' ? '주황색' : q + '(번역)', q]]]); }
  if (u.hostname === 'api.dictionaryapi.dev') {
    const w = decodeURIComponent(u.pathname.split('/').pop());
    if (w === 'apple') return J([{ phonetic: '/ˈæp.əl/', phonetics: [{ text: '/ˈæp.əl/', audio: '//ssl.gstatic.com/dictionary/apple-us.mp3' }], meanings: [{ definitions: [{ example: 'An apple a day.' }] }] }]);
    return J({ title: 'No Definitions Found' }, 404);
  }
  return J({ error: 'blocked ' + u.hostname }, 599);
}

// ---- 가짜 '시트 연결 스크립트' : public/bridge.gs 를 실제로 돌려요 ----
const BRIDGE_SRC = fs.readFileSync(path.join(ROOT, 'bridge.gs'), 'utf8');
export const GAS = {};
function mkSheet(id, name) {
  const sh = {
    id, name, rows: [], maxRows: 1000,
    getSheetId: () => id, getName: () => sh.name,
    getLastRow() { let n = sh.rows.length; while (n > 0 && !(sh.rows[n - 1] || []).some(v => v !== '' && v != null)) n--; return n; },
    getLastColumn() { return sh.rows.reduce((m, r) => { let n = (r || []).length; while (n > 0 && (r[n - 1] === '' || r[n - 1] == null)) n--; return Math.max(m, n); }, 0); },
    getMaxRows: () => sh.maxRows, insertRowsAfter(a, n) { sh.maxRows += n; }, setFrozenRows() { },
    deleteRows(start, n) { sh.rows.splice(start - 1, n); },
    getRange(r, c, nr, nc) {
      if (r + nr - 1 > sh.maxRows) throw new Error('범위가 시트 크기를 넘어요');
      const rg = {
        getDisplayValues() { const out = []; for (let i = 0; i < nr; i++) { const row = sh.rows[r - 1 + i] || []; const o = []; for (let j = 0; j < nc; j++) o.push(row[c - 1 + j] == null ? '' : String(row[c - 1 + j])); out.push(o); } return out; },
        setValues(v) { if (v.length !== nr || v.some(x => x.length !== nc)) throw new Error('setValues 크기가 맞지 않아요'); v.forEach((row, i) => { while (sh.rows.length < r + i) sh.rows.push([]); row.forEach((x, j) => { sh.rows[r - 1 + i][c - 1 + j] = x; }); }); return rg; },
        setNumberFormat() { return rg; }, setFontWeight() { return rg; }, setBackground() { return rg; }
      };
      return rg;
    }
  };
  return sh;
}
function gasFor(id) {
  if (GAS[id]) return GAS[id];
  let nextId = 1;
  const book = { title: '시현 단어장', sheets: [mkSheet(0, '시트1')], props: {} };
  const ss = {
    getName: () => book.title, getUrl: () => 'https://docs.google.com/spreadsheets/d/FAKE_' + id + '/edit',
    getSheets: () => book.sheets.slice(), getSheetByName: n => book.sheets.find(x => x.name === n) || null,
    insertSheet(n) { if (book.sheets.find(x => x.name === n)) throw new Error('이미 있는 이름'); const sh = mkSheet(nextId++ * 1000, n); book.sheets.push(sh); return sh; },
    deleteSheet(sh) { book.sheets = book.sheets.filter(x => x !== sh); }
  };
  const ctx = vm.createContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => book.props[k] || null, setProperty: (k, v) => { book.props[k] = v; }, deleteProperty: k => { delete book.props[k]; } }) },
    LockService: { getScriptLock: () => ({ waitLock() { }, releaseLock() { } }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ text: t, setMimeType() { return this; } }) }
  });
  vm.runInContext(BRIDGE_SRC, ctx);
  GAS[id] = { book, ctx, calls: 0 };
  return GAS[id];
}
async function fakeBridge(url, opt) {
  const id = url.split('/s/')[1].split('/')[0];
  if (id.includes('NOTDEPLOYED')) return new Response('<html><body>Google 계정 로그인</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const g = gasFor(id); g.calls++;
  const out = g.ctx.doPost({ postData: { contents: opt.body } });
  return new Response(out.text, { status: 200, headers: { 'content-type': 'application/json' } });
}

const realFetch = globalThis.fetch;
export const fetchCount = { n: 0 };
globalThis.fetch = (url, opt) => {
  const s = typeof url === 'string' ? url : url.url;
  fetchCount.n++;
  if (s.startsWith('https://script.google.com/macros/')) return fakeBridge(s, opt);
  if (/googleapis\.com|dictionaryapi\.dev/.test(s)) return fakeGoogle(s, opt);
  return realFetch(url, opt);
};

// ---- 가짜 Cloudflare 바인딩 ----
const kvStore = new Map();
export const kvWrites = { n: 0 };
if (process.env.LEGACY) kvStore.set('config', JSON.stringify({ bridgeUrl: 'https://script.google.com/macros/s/' + process.env.LEGACY + '/exec', secret: '', title: '시현 단어장' }));
export const aiCalls = [];
const MP3 = new Uint8Array(1200).fill(0xff);
export const env = {
  GOOGLE_SERVICE_ACCOUNT: process.env.WITH_SA ? JSON.stringify({ type: 'service_account', client_email: 'wordbox@test.iam.gserviceaccount.com', private_key: privateKey }) : '',
  GEMINI_API_KEY: process.env.NO_GEMINI ? '' : 'test',
  APP_PASSWORD: process.env.APP_PASSWORD || '',
  KV: process.env.NO_KV ? undefined : {
    async get(k, type) { const v = kvStore.get(k); if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { kvWrites.n++; kvStore.set(k, v); },
    async delete(k) { kvStore.delete(k); }
  },
  AI: { async run(model, input) { aiCalls.push(input.text + '|' + input.speaker); return new Response(MP3, { headers: { 'content-type': 'audio/mpeg' } }); } }
};

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/__state') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ geminiModels, fetches: fetchCount.n, BOOKS, aiCalls, geminiKeys, kvWrites: kvWrites.n, kvData: Object.fromEntries([...kvStore].filter(([k]) => !k.startsWith('tts')).map(([k, v]) => [k, typeof v === 'string' ? v : '(bin)'])), kv: [...kvStore.keys()], gas: Object.fromEntries(Object.entries(GAS).map(([k, g]) => [k, { calls: g.calls, props: g.book.props, sheets: g.book.sheets.map(x => ({ name: x.name, rows: x.rows })) }])) })); return; }
  if (url.pathname.startsWith('/api/')) {
    const chunks = []; for await (const c of req) chunks.push(c);
    const request = new Request(url.href, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
    const r = await handle({ request, env, waitUntil: p => p && p.catch && p.catch(() => {}) });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
    return;
  }
  let f = path.join(ROOT, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
  res.end(fs.readFileSync(f));
});
server.listen(+process.env.PORT || 8788, () => console.log('listening ' + (process.env.PORT || 8788)));
