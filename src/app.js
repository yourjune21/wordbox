// 단어 상자 서버 (Cloudflare Workers) — 여러 가정이 함께 쓰고, 가정마다 자기 구글 시트에 저장해요
// 모든 /api/* 요청을 여기서 처리해요.

import { AppError, A1 } from './google.js';
import { BridgeSheets, isBridgeUrl } from './bridge.js';
import {
  familyByCode, getFamily, saveFamily, createFamily, rotateCode, deleteFamily, touchFamily, listFamilyIds,
  listInviteCodes, getInvite, createInvite, useInvite, deleteInvite, getSite, saveSite,
  countUsage, usageToday, usageDays, maskKey, checkGeminiKey
} from './family.js';

export const VERSION = '8.9';

const TABS = {
  words: { name: '단어', headers: ['id', '영단어', '뜻', '단원', '예문', '발음기호', '음성URL', '등록일', '예문뜻', '보충'] },
  learn: { name: '학습', headers: ['아이', 'id', '상자', '정답', '오답', '다음복습일', '첫학습일', '최근학습일'] },
  log:   { name: '기록', headers: ['일시', '날짜', '아이', 'id', '영단어', '유형', '결과', '구분'] },
  units: { name: '단원', headers: ['단원', '시험일', '메모', '시험형식'] },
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
    if (!env.KV) throw new AppError('NO_KV', '서버에 KV 저장소(바인딩 이름 KV)가 연결되지 않았어요.', 503);
    const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (path === 'config') return json(await getConfig(context));
    if (path === 'invite/check') return json(await inviteCheck(env, body.code || url.searchParams.get('code')));
    if (path === 'family/create') return json(await familyCreate(context, body));

    // 여기부터는 가정 코드가 있어야 해요 — 다른 가정의 시트에는 절대 닿지 않아요
    const fam = await requireFamily(context);
    const day = today(env);
    const E = familyEnv(env, fam);
    E.__count = add => countUsage(env, fam.id, day, add, context.waitUntil);
    touchFamily(env, fam, day, context.waitUntil);
    if (path.startsWith('admin/')) return json(await adminRoute(context, fam, path, body));
    const sh = new BridgeSheets(fam.bridgeUrl, fam.secret);
    const pid = String(body.profile || url.searchParams.get('profile') || '');
    countUsage(env, fam.id, day, { req: 1 }, context.waitUntil);
    switch (path) {
      case 'family/info': return json(await familyInfo(context, fam));
      case 'family/update': return json(await familyUpdate(context, fam, sh, body));
      case 'family/rotate': await requirePin(sh, body.auth); return json({ code: await rotateCode(env, fam) });
      case 'setup': return json(await setup(context, fam, body));
      case 'data': return json(await getData(E, sh, pid));
      case 'words': return json(await addWords(E, sh, body));
      case 'results': return json(await saveResults(E, sh, body));
      case 'word/update': return json(await updateWord(sh, body));
      case 'word/delete': return json(await deleteWord(sh, body));
      case 'word/reset': return json(await resetWord(sh, body));
      case 'settings': return json(await saveSettings(sh, body));
      case 'profiles': return json(await profiles(sh, body));
      case 'units': return json(await saveUnit(sh, body));
      case 'verify-pin': return json({ ok: await verifyPin(sh, body.pin) });
      case 'ocr': countUsage(env, fam.id, day, { ocr: 1 }, context.waitUntil); return json(await ocr(E, body));
      case 'import': return json(await importOld(E, sh, body));
      case 'examples': return json(await fillExamples(E, sh));
      default: throw new AppError('NOT_FOUND', '없는 기능이에요: ' + path, 404);
    }
  } catch (e) {
    const status = e instanceof AppError ? e.status : 500;
    return json({ error: e.code || 'ERROR', message: e.message || String(e) }, status);
  }
}

// 화면은 영문·숫자가 아닌 글자를 인코딩해서 보내요 (예: 한글 비밀번호)
function headerVal(request, name) {
  const v = request.headers.get(name) || '';
  if (!/%[0-9A-Fa-f]{2}/.test(v)) return v;
  try { return decodeURIComponent(v); } catch (e) { return v; }
}
const adminKeyOk = (env, request) => !!env.APP_PASSWORD && (headerVal(request, 'x-app-key') === env.APP_PASSWORD || request.headers.get('x-app-key') === env.APP_PASSWORD);

async function requireFamily(context) {
  const { env, request } = context;
  const code = request.headers.get('x-family') || '';
  if (!code) throw new AppError('NO_FAMILY', '이 기기가 아직 가정에 연결되지 않았어요.', 401);
  const fam = await familyByCode(env, code);
  if (!fam) throw new AppError('NO_FAMILY', '가정 코드가 맞지 않아요. 코드가 바뀌었다면 새 코드를 입력해 주세요.', 401);
  if (fam.disabled) throw new AppError('DISABLED', '이 가정은 지금 사용이 멈춰 있어요. 관리자에게 문의해 주세요.', 403);
  return fam;
}

// 가정마다 자기 제미나이 키를 써요. 관리자 가정만 사이트 키(GEMINI_API_KEY)를 대신 쓸 수 있어요.
function familyEnv(env, fam) {
  const E = Object.create(env);
  E.GEMINI_API_KEY = fam.geminiKey || (fam.admin ? env.GEMINI_API_KEY : '') || '';
  // 요청 하나에 바깥 호출은 50번까지(무료). 뜻·사전·제미나이(모델 목록·재시도 포함)는 모두 합쳐 34번까지,
  // 나머지 16번은 구글 시트 읽기·쓰기 몫으로 남겨 둬요
  E.__budget = { n: 34 };
  E.__fam = fam;
  return E;
}
const famPublic = (env, fam) => ({
  name: fam.name, admin: !!fam.admin, title: fam.title || '', sheetUrl: fam.sheetUrl || '',
  hasGemini: !!(fam.geminiKey || (fam.admin && env.GEMINI_API_KEY)), geminiOwn: !!fam.geminiKey
});

/* ---------------- 시작할 때 상태 확인 ---------------- */

async function getConfig(context) {
  const { env, request } = context;
  const out = { version: VERSION, hasKV: !!env.KV, hasTTS: !!env.AI, needAdminKey: !!env.APP_PASSWORD, family: null, familyError: '', isAdmin: false };
  const ids = await listFamilyIds(env);
  // 예전(한 가정용 v6) 연결을 관리자 가정으로 옮기기
  const legacy = await env.KV.get('config', 'json').catch(() => null);
  if (legacy && legacy.bridgeUrl && !legacy.migratedTo && (!env.APP_PASSWORD || adminKeyOk(env, request))) {
    const fam = await migrateLegacy(env, legacy);
    out.code = fam.code;
    return Object.assign(out, { family: famPublic(env, fam), isAdmin: true, migrated: true });
  }
  out.bootstrap = !ids.length && !(legacy && legacy.bridgeUrl && !legacy.migratedTo);
  out.legacyWaiting = !!(legacy && legacy.bridgeUrl && !legacy.migratedTo);
  const code = request.headers.get('x-family');
  let fam = code ? await familyByCode(env, code) : null;
  if (code && !fam) out.familyError = 'NO_FAMILY';
  // 관리자 비밀번호가 맞으면 관리자 가정 코드를 알려줘요 (관리자의 새 기기 연결용)
  if (!fam && adminKeyOk(env, request)) {
    for (const id of ids) { const f = await getFamily(env, id); if (f && f.admin) { fam = f; out.code = f.code; out.familyError = ''; break; } }
  }
  if (fam) {
    if (fam.disabled) out.familyError = 'DISABLED';
    else { out.family = famPublic(env, fam); out.isAdmin = !!fam.admin && (!env.APP_PASSWORD || adminKeyOk(env, request)); }
  }
  return out;
}

async function migrateLegacy(env, legacy) {
  // 두 기기가 동시에 열어도 관리자 가정이 두 개 생기지 않게
  for (const id of await listFamilyIds(env)) {
    const f = await getFamily(env, id);
    if (f && f.admin && f.bridgeUrl === legacy.bridgeUrl) {
      legacy.migratedTo = f.id; await env.KV.put('config', JSON.stringify(legacy)); return f;
    }
  }
  let name = '우리 가정';
  try {
    const lsh = new BridgeSheets(legacy.bridgeUrl, legacy.secret);
    await ensureTabs(lsh);
    const conf = await readConf(lsh);
    const kid = (conf.profiles[0] || {}).name;
    if (kid) name = kid + '네';
  } catch (e) { }
  const fam = await createFamily(env, { name, admin: true, bridgeUrl: legacy.bridgeUrl, secret: legacy.secret || '', title: legacy.title || '', sheetUrl: legacy.sheetUrl || '', invite: '' });
  legacy.migratedTo = fam.id;
  await env.KV.put('config', JSON.stringify(legacy));
  return fam;
}

async function inviteCheck(env, code) {
  const inv = await getInvite(env, code);
  const site = await getSite(env);
  if (!inv) return { ok: false, message: '없는 초대 코드예요. 코드를 다시 확인해 주세요.' };
  if (inv.usedBy) return { ok: false, message: '이미 사용된 초대 코드예요. 관리자에게 새 코드를 받아 주세요.' };
  return { ok: true, templateUrl: site.templateUrl || '' };
}

/* ---------------- 새 가정 만들기 / 시트 연결 ---------------- */

async function connectBridge(env, url, oldSecret) {
  if (!isBridgeUrl(url)) throw new AppError('BAD_URL', '웹 앱 URL이 아닌 것 같아요. 배포 후 나오는 https://script.google.com/macros/s/…/exec 주소를 붙여넣어 주세요.');
  const secret = oldSecret || crypto.randomUUID();
  const sh = new BridgeSheets(url, secret);
  const info = await sh.ping(secret);
  await ensureTabs(sh);
  const conf = await readConf(sh);
  if (!conf.profiles.length) await writeConf(sh, { profiles: JSON.stringify([{ id: 'p1', name: '' }]) });
  return { secret, title: info.title || '', sheetUrl: sh.url || '' };
}

async function bridgeInUse(env, url, exceptId) {
  for (const id of await listFamilyIds(env)) {
    if (id === exceptId) continue;
    const f = await getFamily(env, id);
    if (f && f.bridgeUrl === url) return true;
  }
  return false;
}

async function familyCreate(context, body) {
  const { env, request } = context;
  const name = String(body.name || '').trim().slice(0, 20);
  if (!name) throw new AppError('BAD_NAME', '가정 이름을 적어 주세요. (예: 민준이네)');
  const url = String(body.bridgeUrl || '').trim();
  const ids = await listFamilyIds(env);
  const legacy = await env.KV.get('config', 'json').catch(() => null);
  let inv = null, admin = false;
  if (!ids.length && !(legacy && legacy.bridgeUrl && !legacy.migratedTo)) {
    // 사이트를 처음 만든 사람 = 관리자
    if (env.APP_PASSWORD && !adminKeyOk(env, request)) throw new AppError('BAD_KEY', '관리자 비밀번호(APP_PASSWORD)가 맞지 않아요.', 401);
    admin = true;
  } else {
    inv = await getInvite(env, body.invite);
    if (!inv) throw new AppError('BAD_INVITE', '없는 초대 코드예요.', 403);
    if (inv.usedBy) throw new AppError('USED_INVITE', '이미 사용된 초대 코드예요. 관리자에게 새 코드를 받아 주세요.', 403);
  }
  if (!isBridgeUrl(url)) throw new AppError('BAD_URL', '웹 앱 URL이 아닌 것 같아요. 배포 후 나오는 https://script.google.com/macros/s/…/exec 주소를 붙여넣어 주세요.');
  if (await bridgeInUse(env, url)) throw new AppError('IN_USE', '이 시트는 이미 다른 가정에 연결돼 있어요. 내 시트를 따로 만들어 주세요.', 409);
  const c = await connectBridge(env, url, '');
  const fam = await createFamily(env, { name, admin, bridgeUrl: url, secret: c.secret, title: c.title, sheetUrl: c.sheetUrl, invite: inv ? inv.code : '' });
  if (inv) await useInvite(env, inv, fam.id);
  return { ok: true, code: fam.code, family: famPublic(env, fam), title: c.title };
}

// 지금 가정의 시트를 다른 시트로 바꾸기
async function setup(context, fam, body) {
  const { env } = context;
  const url = String(body.bridgeUrl || '').trim();
  try {
    const old = new BridgeSheets(fam.bridgeUrl, fam.secret);
    if (!(await verifyPin(old, body.auth))) throw new AppError('BAD_PIN', '부모님 비밀번호가 맞지 않아요.', 403);
  } catch (e) { if (e.code === 'BAD_PIN') throw e; }
  if (url !== fam.bridgeUrl && await bridgeInUse(env, url, fam.id)) throw new AppError('IN_USE', '이 시트는 이미 다른 가정에 연결돼 있어요.', 409);
  const c = await connectBridge(env, url, url === fam.bridgeUrl ? fam.secret : '');
  Object.assign(fam, { bridgeUrl: url, secret: c.secret, title: c.title, sheetUrl: c.sheetUrl });
  await saveFamily(env, fam);
  return { ok: true, title: c.title, sheetUrl: c.sheetUrl, savedOnServer: true };
}

/* ---------------- 우리 가정 (설정 화면) ---------------- */

const LIMITS = env => ({ ttsNew: Number(env.TTS_DAILY) || 400 });

async function familyInfo(context, fam) {
  const { env } = context;
  return Object.assign(famPublic(env, fam), {
    code: fam.code, geminiMasked: maskKey(fam.geminiKey), usage: await usageToday(env, fam.id, today(env)), limits: LIMITS(env)
  });
}

async function familyUpdate(context, fam, sh, body) {
  const { env } = context;
  await requirePin(sh, body.auth);
  if (body.name != null) {
    const n = String(body.name).trim().slice(0, 20);
    if (!n) throw new AppError('BAD_NAME', '가정 이름을 적어 주세요.');
    fam.name = n;
  }
  if (body.geminiKey != null) {
    const k = String(body.geminiKey).trim();
    if (k) await checkGeminiKey(k);
    fam.geminiKey = k;
  }
  await saveFamily(env, fam);
  return familyInfo(context, fam);
}

/* ---------------- 관리자 ---------------- */

async function adminRoute(context, fam, path, body) {
  const { env, request } = context;
  if (!fam.admin) throw new AppError('NOT_ADMIN', '관리자만 쓸 수 있어요.', 403);
  if (env.APP_PASSWORD && !adminKeyOk(env, request)) throw new AppError('BAD_KEY', '관리자 비밀번호가 필요해요.', 401);
  if (path === 'admin/overview') return adminOverview(context);
  if (path === 'admin/invite') {
    if (body.action === 'create') return { invite: await createInvite(env, body.note) };
    if (body.action === 'delete') { await deleteInvite(env, body.code); return { ok: true }; }
  }
  if (path === 'admin/family') {
    const f = await getFamily(env, String(body.id || ''));
    if (!f) throw new AppError('NOT_FOUND', '가정을 찾지 못했어요.', 404);
    if (f.admin && body.action !== 'enable') throw new AppError('ADMIN_FAMILY', '관리자 가정은 멈추거나 지울 수 없어요.');
    if (body.action === 'disable' || body.action === 'enable') { f.disabled = body.action === 'disable'; await saveFamily(env, f); return { ok: true }; }
    if (body.action === 'delete') { await deleteFamily(env, f); return { ok: true }; }
  }
  if (path === 'admin/site') {
    const site = await getSite(env);
    const t = String(body.templateUrl || '').trim();
    const m = t.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/);
    if (t && !m) throw new AppError('BAD_URL', '구글 시트 주소가 아니에요.');
    site.templateUrl = m ? 'https://docs.google.com/spreadsheets/d/' + m[1] + '/copy' : '';
    await saveSite(env, site);
    return { site };
  }
  throw new AppError('BAD_ACTION', '알 수 없는 요청이에요.');
}

async function adminOverview(context) {
  const { env } = context;
  const t = today(env);
  const days = [0, 1, 2, 3, 4, 5, 6].map(i => addDays(t, -i));
  const [ids, codes, site] = await Promise.all([listFamilyIds(env), listInviteCodes(env), getSite(env)]);
  const fams = (await Promise.all(ids.map(id => getFamily(env, id)))).filter(Boolean);
  const nameOf = {}; fams.forEach(f => { nameOf[f.id] = f.name; });
  const invites = (await Promise.all(codes.map(c => getInvite(env, c)))).filter(Boolean)
    .map(i => ({ code: i.code, note: i.note, createdAt: i.createdAt, usedBy: i.usedBy, usedAt: i.usedAt, usedName: i.usedBy ? (nameOf[i.usedBy] || '(지운 가정)') : '' }))
    .sort((a, b) => b.createdAt - a.createdAt);
  // 가정별로 '개수'만 셉니다. 단어·이름 같은 내용은 화면에 보내지 않아요.
  const families = await Promise.all(fams.map(async f => {
    const row = { id: f.id, name: f.name, admin: !!f.admin, disabled: !!f.disabled, createdAt: f.createdAt, lastSeen: f.lastSeen || '', hasGemini: !!f.geminiKey || !!(f.admin && env.GEMINI_API_KEY) };
    const use = await usageDays(env, f.id, days);
    row.today = use[0];
    row.week = use.reduce((a, u) => { Object.entries(u || {}).forEach(([k, v]) => { a[k] = (a[k] || 0) + v; }); return a; }, {});
    try {
      const sh = new BridgeSheets(f.bridgeUrl, f.secret);
      const [w, g, c] = await Promise.race([
        sh.batchGet([A1(TABS.words.name, 'B2:B'), A1(TABS.log.name, 'B2:B'), A1(TABS.conf.name, 'A2:B')]),
        new Promise((_, rej) => setTimeout(() => rej(new Error('시간 초과')), 9000))
      ]);
      const dates = g.map(r => dateStr(r[0])).filter(Boolean);
      row.stats = {
        words: w.filter(r => String(r[0] || '').trim()).length,
        kids: parseConf(c).profiles.length,
        rec7: dates.filter(d => d >= days[6]).length,
        lastStudy: dates.reduce((m, d) => d > m ? d : m, '')
      };
    } catch (e) { row.error = e.message || '시트에 연결하지 못했어요'; }
    return row;
  }));
  families.sort((a, b) => (b.admin - a.admin) || (a.createdAt - b.createdAt));
  return { today: t, invites, families, site, limits: LIMITS(env) };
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
    A1(TABS.units.name, 'A2:D'), A1(TABS.conf.name, 'A2:B')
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
  uRows.forEach(r => { r = pad(r, 4); const n = r[0].trim(); if (n) units[n] = { examDate: dateStr(r[1]), memo: r[2], format: EXAM_FORMATS.includes(r[3].trim()) ? r[3].trim() : '' }; });

  return {
    version: VERSION, today: t, profile, profiles: conf.profiles, words: list, units,
    stats: logStats(logRows, profile.id, t), settings: settingsOf(conf, profile.id),
    hasPin: !!conf.map.pin, hasGemini: !!env.GEMINI_API_KEY, hasTTS: !!env.AI,
    family: env.__fam ? { name: env.__fam.name, admin: !!env.__fam.admin } : null,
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

const ADD_MAX = 200;
// 한 단어가 여러 단원에 속할 수 있어요: 단원 칸에 '3단원, 5단원'처럼 쉼표로
const unitList = s => [...new Set(String(s || '').split(',').map(x => x.trim()).filter(Boolean))];
const unitJoin = a => unitList(a.join(',')).join(', ');
const cleanUnitName = s => String(s || '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
async function addWords(env, sh, body) {
  const unitName = cleanUnitName(body.unit);
  const [rows, uRows] = await sh.batchGet([A1(TABS.words.name, 'B2:D'), A1(TABS.units.name, 'A2:D')]);
  // 이미 있는 단어: 철자 → { 행 번호, 단원들 }
  const existing = new Map();
  rows.forEach((r, i) => { const k = String(r[0] || '').trim().toLowerCase(); if (k && !existing.has(k)) existing.set(k, { row: i + 2, units: unitList(r[2]) }); });
  const seen = new Set(), fresh = [], unitUpd = [];
  let dup = 0, unitAdded = 0;
  (body.entries || []).slice(0, 600).forEach(e => {
    const w = String(e.word || '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
    if (!w || !/^[A-Za-z]/.test(w)) return;
    const k = w.toLowerCase();
    if (existing.has(k) || seen.has(k)) {
      dup++;
      // 이미 있는 단어를 다른 단원으로 넣으면, 기록은 그대로 두고 단원만 덧붙여요
      const ex = existing.get(k);
      if (ex && unitName && !ex.units.includes(unitName)) {
        ex.units.push(unitName); unitAdded++;
        unitUpd.push({ range: A1(TABS.words.name, 'D' + ex.row), values: [[unitJoin(ex.units)]] });
      }
      return;
    }
    seen.add(k);
    fresh.push({ word: w, meaning: String(e.meaning || '').trim(), phonetic: String(e.phonetic || '').trim() });
  });
  if (fresh.length > ADD_MAX) throw new AppError('TOO_MANY', '한 번에 새 단어 ' + ADD_MAX + '개까지만 담을 수 있어요. 나눠서 담아 주세요.');
  if (unitUpd.length) await sh.updateMany(unitUpd);
  if (fresh.length) {
    const t = today(env), unit = unitName;
    // 담을 때는 뜻만 (뜻을 적은 단어는 AI도 안 써요). 예문·예문 뜻·발음기호는 앱이 뒤에서 채워요(/api/examples)
    const need = fresh.map((f, i) => f.meaning ? -1 : i).filter(i => i >= 0);
    const got = need.length ? await lookup(env, need.map(i => ({ word: fresh[i].word, needMeaning: true, needExample: false, needDict: false }))) : [];
    const res = fresh.map(() => ({}));
    need.forEach((i, k) => { res[i] = got[k] || {}; });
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
  if (fresh.length && env.__count) env.__count({ words: fresh.length });
  // 단원을 적었으면 '단원' 탭에도 줄을 만들고, 시험일·형식을 같이 저장해요 (단어가 모두 중복이어도)
  let unitSaved = null;
  if (unitName) unitSaved = await upsertUnit(sh, uRows, unitName, body.examDate, body.format);
  return { added: fresh.length, dup, unitAdded, unit: unitSaved, data: await getData(env, sh, String(body.profile || '')) };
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
  const f = Object.assign({}, body.fields || {});
  if (f.unit != null) f.unit = unitJoin([String(f.unit)]);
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

// 단원별 시험 형식: write(뜻 보고 영어 쓰기) · dictation(듣고 쓰기) · e2k(영어 보고 뜻) · ''(정하지 않음)
const EXAM_FORMATS = ['write', 'dictation', 'e2k'];
// 단원 줄 만들기/고치기. examDate·format이 undefined면 그 칸은 그대로 둬요
async function upsertUnit(sh, rows, unit, examDate, format) {
  unit = cleanUnitName(unit);
  const i = rows.findIndex(r => String(r[0] || '').trim() === unit);
  const exam = examDate === undefined ? undefined : (examDate ? dateStr(examDate) : '');
  const fmt = format === undefined ? undefined : (EXAM_FORMATS.includes(format) ? format : '');
  const data = [{ range: A1(TABS.units.name, 'D1'), values: [['시험형식']] }];
  if (i >= 0) {
    if (exam !== undefined) data.push({ range: A1(TABS.units.name, 'B' + (i + 2)), values: [[exam]] });
    if (fmt !== undefined) data.push({ range: A1(TABS.units.name, 'D' + (i + 2)), values: [[fmt]] });
    if (data.length > 1) await sh.updateMany(data);
  } else {
    await sh.many([
      { op: 'updateMany', args: { data } },
      { op: 'append', args: { tab: TABS.units.name, rows: [[unit, exam || '', '', fmt || '']] } }
    ]);
  }
  const r = i >= 0 ? pad(rows[i], 4) : [unit, '', '', ''];
  return { unit, examDate: exam !== undefined ? exam : dateStr(r[1]), format: fmt !== undefined ? fmt : r[3] };
}
async function saveUnit(sh, body) {
  await requirePin(sh, body.auth);
  const unit = cleanUnitName(body.unit);
  if (!unit) throw new AppError('BAD_UNIT', '단원 이름이 없어요.');
  const [rows] = await sh.batchGet([A1(TABS.units.name, 'A2:D')]);
  const u = await upsertUnit(sh, rows, unit, body.examDate || '', body.format);
  return Object.assign({ ok: true }, u);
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
      newWords.push([id, word, String(x.meaning || '').trim() || NO_MEANING, String(x.unit || '').trim(), String(x.example || '').trim(),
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

const NO_MEANING = '(뜻을 입력해 주세요)';
// 뒤에서 채우기: 뜻이 비었거나, 예문·발음기호가 없는 단어를 30개씩.
// '보충'(J열)에 시도 횟수를 적어서, 구글이 계속 못 만드는 단어는 3번까지만 다시 시도해요
const FILL_TRIES = 3;
async function fillExamples(env, sh) {
  const [rows] = await sh.batchGet([A1(TABS.words.name, 'A2:J')]);
  const words = rows.map(r => pad(r, 10));
  const hasAI = !!env.GEMINI_API_KEY;
  const aiAvail = hasAI && Date.now() >= geminiBusyUntil; // 방금 붐볐으면 예문은 잠시 미뤄요
  const isWord = w => /^[A-Za-z'-]+$/.test(w);
  const need = [];
  words.forEach((r, i) => {
    const w = r[W.word].trim(); if (!w || !r[W.id]) return;
    const tries = Number(r[9]) || 0;
    const noMean = r[W.meaning].trim() === NO_MEANING || !r[W.meaning].trim();
    const noEx = !r[W.example].trim(), noPh = isWord(w) && !r[W.phonetic].trim();
    // 예문: AI가 있으면 3번까지, 없으면 사전 예문 1번만. AI가 붐비는 중이면 미뤄요
    const canEx = noEx && (aiAvail ? tries < FILL_TRIES : (!hasAI && tries === 0));
    if (noMean || (tries === 0 && noPh) || canEx) need.push({ i, noMean });
  });
  // 뜻이 빈 단어를 먼저
  need.sort((a, b) => (b.noMean - a.noMean) || (a.i - b.i));
  const pendingEx = hasAI && !aiAvail && words.some(r => r[W.word].trim() && !r[W.example].trim() && (Number(r[9]) || 0) < FILL_TRIES);
  if (!need.length) return { filled: 0, remaining: 0, updates: {}, busy: pendingEx };
  const batch = need.slice(0, 30).map(x => x.i);
  const res = await lookup(env, batch.map(i => {
    const r = words[i], w = r[W.word].trim(), tries = Number(r[9]) || 0;
    const noMean = r[W.meaning].trim() === NO_MEANING || !r[W.meaning].trim();
    return { word: w, meaning: noMean ? '' : r[W.meaning].trim(), needMeaning: noMean, needExample: !r[W.example].trim(), needDict: tries === 0 && isWord(w) && !r[W.phonetic].trim() };
  }));
  const data = [{ range: A1(TABS.words.name, 'I1:J1'), values: [['예문뜻', '보충']] }], updates = {};
  const exNeed = batch.filter(i => !words[i][W.example].trim()).length;
  const exGot = batch.filter((i, k) => !words[i][W.example].trim() && (res[k] || {}).example).length;
  // AI가 예문을 하나도 못 만들었다면(붐빔 등) 그 단어들의 시도 횟수는 올리지 않아요
  const aiDown = hasAI && exNeed > 0 && exGot === 0;
  let filled = 0;
  batch.forEach((i, k) => {
    const r = words[i], x = res[k] || {}, u = {}, row = i + 2;
    const noMean = r[W.meaning].trim() === NO_MEANING || !r[W.meaning].trim();
    if (x.meaning && noMean) { u.meaning = x.meaning; data.push({ range: A1(TABS.words.name, 'C' + row), values: [[x.meaning]] }); }
    if (x.phonetic && !r[W.phonetic]) { u.phonetic = x.phonetic; data.push({ range: A1(TABS.words.name, 'F' + row), values: [[x.phonetic]] }); }
    if (x.audio && !r[W.audio]) { u.audio = x.audio; data.push({ range: A1(TABS.words.name, 'G' + row), values: [[x.audio]] }); }
    if (x.example && !r[W.example].trim()) {
      u.example = x.example; u.exampleKo = x.exampleKo || '';
      data.push({ range: A1(TABS.words.name, 'E' + row), values: [[x.example]] });
      data.push({ range: A1(TABS.words.name, 'I' + row), values: [[x.exampleKo || '']] });
    }
    const keepTries = aiDown && !r[W.example].trim() && (Number(r[9]) || 0) > 0;
    if (!keepTries) data.push({ range: A1(TABS.words.name, 'J' + row), values: [[String((Number(r[9]) || 0) + 1)]] });
    if (Object.keys(u).length) { filled++; updates[r[W.id]] = u; }
  });
  await sh.updateMany(data);
  // busy: AI가 붐벼서 예문을 하나도 못 만든 경우 → 앱이 잠시 뒤 다시 불러요
  return { filled, remaining: Math.max(0, need.length - batch.length), updates, busy: aiDown || pendingEx, stuck: filled === 0 };
}

/* ---------------- 뜻·발음 자동 찾기 ---------------- */

// 요청 하나에 바깥 호출 수가 정해져 있어서(무료 50번) 남은 횟수 안에서만 불러요
function spend(env) {
  const b = env.__budget;
  if (!b) return true;
  if (b.n <= 0) return false;
  b.n--; return true;
}
async function fetchJson(url, opt, ms) {
  const r = await fetch(url, Object.assign({}, opt, { signal: AbortSignal.timeout(ms || 8000) }));
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

// 구글이 모델을 종종 바꾸고 종료해서, 키로 '쓸 수 있는 모델 목록'을 직접 받아 그중에서 골라요
const GEMINI_GUESS = ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-flash-lite-latest', 'gemini-2.5-flash'];
const modelCache = new Map(); // 키별로 고른 모델 목록 (서버 인스턴스 안에서만)
let geminiBusyUntil = 0; // 모든 모델이 붐비면 1분 동안은 바로 건너뛰고 번역·사전으로 (호출 아끼기)
const GAPI = 'https://generativelanguage.googleapis.com/v1beta/';
async function listGeminiModels(key, env) {
  if (modelCache.has(key)) return modelCache.get(key);
  let names = [];
  if (env && !spend(env)) return GEMINI_GUESS;
  try {
    const r = await fetch(GAPI + 'models?pageSize=200&key=' + encodeURIComponent(key), { signal: AbortSignal.timeout(10000) });
    if (r.ok) {
      const j = await r.json();
      const ver = n => { const m = n.match(/(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : 0; };
      names = (j.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map(m => String(m.name || '').replace(/^models\//, ''))
        .filter(n => /flash/.test(n) && !/image|tts|audio|live|embed|vision|thinking|exp|computer/.test(n))
        // 정식 > preview, lite 아닌 것 > lite, 높은 버전 먼저
        .sort((x, y) => (/preview/.test(x) - /preview/.test(y)) || (/lite/.test(x) - /lite/.test(y)) || (ver(y) - ver(x)))
        .slice(0, 5);
    }
  } catch (e) { }
  const list = [...new Set([...names, ...GEMINI_GUESS])];
  if (names.length) modelCache.set(key, list);
  return list;
}
async function gemini(env, parts, ms) {
  if (Date.now() < geminiBusyUntil) throw new Error('구글 AI 서버가 지금 붐벼요. 1~2분 뒤 다시 시도해 주세요.');
  if (env.__count) env.__count({ ai: 1 });
  const key = env.GEMINI_API_KEY;
  const list = [...new Set([env.GEMINI_MODEL, ...(await listGeminiModels(key, env))].filter(Boolean))];
  const body = JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json', temperature: 0.2 } });
  let last = '', busy = '';
  // 붐빔(503)·일시 오류(500)는 다음 모델로 넘기고, 전부 붐비면 잠깐 쉬었다가 한 번 더
  for (let round = 0; round < 2; round++) {
  if (round) { if (!busy) break; await new Promise(r => setTimeout(r, 2000)); }
  for (const model of list) {
    if (!spend(env)) throw new Error('이번 요청에서 쓸 수 있는 호출 수를 다 써서 AI는 잠시 뒤 다시 해요');
    const r = await fetch(GAPI + 'models/' + model + ':generateContent?key=' + encodeURIComponent(key), { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(ms || 25000) });
    if (!r.ok) {
      const t = (await r.text()).replace(/\s+/g, ' ');
      const msg = ((t.match(/"message"\s*:\s*"([^"]+)"/) || [])[1] || t).slice(0, 140);
      if (r.status === 404 || (r.status === 400 && /not found|not supported|unsupported/i.test(t))) { last = model + ': ' + msg; continue; }
      if (r.status === 503 || r.status === 500 || r.status === 502 || r.status === 504 || (r.status === 429 && /overload|high demand|try again/i.test(t))) { busy = model; last = model + ': ' + msg; continue; }
      if (r.status === 429) throw new Error('제미나이 사용량 한도를 넘었어요. 잠시 뒤나 내일 다시 해 주세요. (' + msg + ')');
      if (r.status === 400 || r.status === 401 || r.status === 403) throw new Error('제미나이 키 문제예요 (' + r.status + '): ' + msg);
      throw new Error('HTTP ' + r.status + ' ' + msg);
    }
    // 되는 모델을 맨 앞으로
    modelCache.set(key, [model, ...list.filter(m => m !== model && m !== env.GEMINI_MODEL)]);
    const j = await r.json();
    const text = (((j.candidates || [])[0] || {}).content || {}).parts ? j.candidates[0].content.parts.map(p => p.text || '').join('') : '[]';
    return JSON.parse(text.replace(/^```(json)?|```$/g, '').trim());
  }
  }
  if (busy) { geminiBusyUntil = Date.now() + 60000; throw new Error('구글 AI 서버가 지금 붐벼요. 1~2분 뒤 다시 시도해 주세요.'); }
  throw new Error('쓸 수 있는 제미나이 모델을 찾지 못했어요 — ' + last);
}

async function lookup(env, items) {
  const out = items.map(() => ({}));
  // 1) Gemini: 초등학생 눈높이의 짧은 뜻 + 아주 쉬운 예문(+ 예문 뜻)
  const allG = items.map((it, i) => (it.needMeaning || it.needExample) ? i : -1).filter(i => i >= 0);
  // 뜻만 찾을 때는 답이 짧아서 한 번에 100개씩, 예문까지 만들 때는 40개씩 (요청 하나에 최대 2번)
  const meaningOnly = allG.every(i => items[i].needExample === false);
  const CH = meaningOnly ? 100 : 40;
  for (let c = 0; c < 2 && env.GEMINI_API_KEY; c++) {
    const needG = allG.slice(c * CH, c * CH + CH);
    if (!needG.length || (env.__budget && env.__budget.n < 2)) break;
    try {
      const list = needG.map(i => items[i].meaning ? { word: items[i].word, meaning: items[i].meaning } : { word: items[i].word });
      const arr = await gemini(env, [{ text: meaningOnly ? [
        '초등학교 3학년 아이의 영어 단어장에 넣을 한국어 뜻을 정해 주세요.',
        '각 영어 단어(또는 표현)마다 초등학생이 이해하기 쉬운 짧은 한국어 뜻. 가장 흔한 뜻 1~2개를 쉼표로, 품사 표시는 빼고.',
        'JSON 배열로만 답하세요: [{"word":"apple","meaning":"사과"}]',
        '목록: ' + JSON.stringify(list.map(x => ({ word: x.word })))
      ].join('\n') : [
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
    } catch (e) { break; /* 아래 구글 번역·사전으로 */ }
  }
  // 2) 구글 번역(보조) + 3) 사전(발음기호·녹음·예문)
  // 뜻이 없는 단어의 번역을 먼저 예약하고, 남은 횟수로 사전(발음기호·녹음) 찾기
  const jobs = [];
  items.forEach((it, i) => {
    if (!it.needMeaning || out[i].meaning || !spend(env)) return;
    jobs.push((async () => {
      try {
        const j = await fetchJson('https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ko&dt=t&q=' + encodeURIComponent(it.word), {}, 6000);
        const t = (j[0] || []).map(x => x[0]).join('').trim();
        if (t && t.toLowerCase() !== it.word.toLowerCase()) out[i].meaning = t;
      } catch (e) { }
    })());
  });
  items.forEach((it, i) => {
    if (!it.needDict || !/^[A-Za-z'-]+$/.test(it.word) || !spend(env)) return;
    jobs.push((async () => {
      try {
        const data = await fetchJson('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(it.word.toLowerCase()), {}, 6000);
        const d = parseDict(data);
        out[i].phonetic = d.phonetic; out[i].audio = d.audio;
        if (!out[i].example && it.needExample !== false) out[i].example = d.example;
      } catch (e) { }
    })());
  });
  await Promise.all(jobs);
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
  if (!String(r[W.meaning]).trim()) r[W.meaning] = l.meaning || NO_MEANING;
  if (!r[W.phonetic] && l.phonetic) r[W.phonetic] = l.phonetic;
  if (!r[W.audio] && l.audio) r[W.audio] = l.audio;
  if (!r[W.example] && l.example) { r[W.example] = l.example; if (l.exampleKo) r[W.exampleKo] = l.exampleKo; }
}

/* ---------------- 사진으로 단어 찾기 ---------------- */

async function ocr(env, body) {
  if (!env.GEMINI_API_KEY) throw new AppError('NO_KEY', '사진 인식을 쓰려면 설정 → 우리 가정에서 제미나이 API 키를 넣어 주세요.', 400);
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
  const text = String(url.searchParams.get('text') || '').trim().slice(0, 200);
  if (!text) throw new AppError('NO_TEXT', '읽을 글자가 없어요.');
  let voice = String(url.searchParams.get('v') || env.TTS_VOICE || 'asteria').toLowerCase();
  if (!VOICES.includes(voice)) voice = 'asteria';
  const model = env.TTS_MODEL || '@cf/deepgram/aura-1';
  const key = 'tts2:' + model + ':' + voice + ':' + text.toLowerCase();
  const headers = { 'content-type': 'audio/mpeg', 'cache-control': 'public, max-age=31536000, immutable' };
  const cacheReq = new Request('https://tts-cache.local/' + encodeURIComponent(key));
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  // 이미 만든 소리는 누구나 같이 써요 (단어 소리는 개인 정보가 아니에요)
  if (cache) { const hit = await cache.match(cacheReq); if (hit) return hit; }
  // 짧은 단어 소리만 KV에 오래 저장 (KV 쓰기 하루 1,000번 한도를 아끼려고 긴 예문은 캐시에만)
  const keep = env.KV && text.length <= 24;
  let buf = keep ? await env.KV.get(key, 'arrayBuffer') : null;
  if (!buf) {
    // 새로 만드는 건 연결된 가정만, 하루 한도 안에서
    const fam = await familyByCode(env, url.searchParams.get('f') || context.request.headers.get('x-family'));
    if (!fam || fam.disabled) throw new AppError('NO_FAMILY', '가정 코드가 없어 소리를 만들 수 없어요.', 401);
    const day = today(env);
    if (((await usageToday(env, fam.id, day)).ttsNew || 0) >= LIMITS(env).ttsNew) throw new AppError('TTS_LIMIT', '오늘 새 서버 음성을 만들 수 있는 양을 다 썼어요. 내일 다시 되거나, 그동안 사전 녹음·기기 목소리로 읽어요.', 429);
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
    countUsage(env, fam.id, day, { ttsNew: 1 }, context.waitUntil);
    if (keep) context.waitUntil(env.KV.put(key, buf).catch(() => { }));
  }
  const resp = new Response(buf, { headers });
  if (cache) context.waitUntil(cache.put(cacheReq, resp.clone()));
  return resp;
}
