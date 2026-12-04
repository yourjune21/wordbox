// 여러 가정이 함께 쓰는 단어 상자 — 가정·초대 코드·사용량 (Cloudflare KV)
//
// KV 키
//   families            → ["f…", …]          가정 목록
//   fam:<id>            → { id, name, code, admin, bridgeUrl, secret, title, sheetUrl, geminiKey, createdAt, lastSeen, disabled, invite }
//   code:<가정코드>      → "<id>"              기기 연결용 가정 코드
//   invites             → ["ABC123", …]       초대 코드 목록
//   invite:<코드>        → { code, note, createdAt, usedBy, usedAt }
//   site                → { templateUrl }
//   use:<id>:<날짜>      → { req, tts, ttsNew, ai, ocr, words }   하루 사용량(대략)
//
// KV 무료 한도에서 가장 빡빡한 건 '쓰기 하루 1,000번'이라, 사용량은 모아 두었다가 5분에 한 번만 써요.

import { AppError } from './google.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 0/O, 1/I 빼기
export function randomCode(n) {
  const b = crypto.getRandomValues(new Uint8Array(n));
  return [...b].map(x => CODE_CHARS[x % CODE_CHARS.length]).join('');
}
export const cleanCode = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

async function getJ(env, key, d) {
  try { const v = await env.KV.get(key, 'json'); return v == null ? d : v; } catch (e) { return d; }
}
const putJ = (env, key, v) => env.KV.put(key, JSON.stringify(v));

/* ---------- 가정 ---------- */

const famCache = new Map(); // 같은 서버 인스턴스 안에서 30초 동안 다시 읽지 않기
export function forgetFamily(code) { if (code) famCache.delete(code); }

export async function familyByCode(env, code) {
  code = cleanCode(code);
  if (!code || !env.KV) return null;
  const c = famCache.get(code);
  if (c && Date.now() - c.at < 30000) return c.fam;
  const id = await env.KV.get('code:' + code);
  const fam = id ? await getJ(env, 'fam:' + id, null) : null;
  famCache.set(code, { at: Date.now(), fam });
  return fam;
}
export const getFamily = (env, id) => getJ(env, 'fam:' + id, null);
export async function saveFamily(env, fam) {
  await putJ(env, 'fam:' + fam.id, fam);
  forgetFamily(fam.code);
}
export const listFamilyIds = env => getJ(env, 'families', []);

export async function createFamily(env, f) {
  const id = 'f' + Date.now().toString(36) + randomCode(3).toLowerCase();
  let code = '';
  for (let i = 0; i < 5 && !code; i++) { const c = randomCode(10); if (!(await env.KV.get('code:' + c))) code = c; }
  const fam = Object.assign({ id, code, admin: false, createdAt: Date.now(), lastSeen: '', disabled: false, geminiKey: '' }, f, { id, code });
  await putJ(env, 'fam:' + id, fam);
  await env.KV.put('code:' + code, id);
  const ids = await listFamilyIds(env);
  if (!ids.includes(id)) { ids.push(id); await putJ(env, 'families', ids); }
  return fam;
}

export async function rotateCode(env, fam) {
  const old = fam.code;
  let code = '';
  for (let i = 0; i < 5 && !code; i++) { const c = randomCode(10); if (!(await env.KV.get('code:' + c))) code = c; }
  await env.KV.put('code:' + code, fam.id);
  fam.code = code;
  await saveFamily(env, fam);
  if (old) { await env.KV.delete('code:' + old); forgetFamily(old); }
  return code;
}

export async function deleteFamily(env, fam) {
  await env.KV.delete('code:' + fam.code);
  await env.KV.delete('fam:' + fam.id);
  forgetFamily(fam.code);
  const ids = (await listFamilyIds(env)).filter(x => x !== fam.id);
  await putJ(env, 'families', ids);
}

// 하루 한 번만 '마지막 사용일'을 기록 (KV 쓰기 아끼기)
export function touchFamily(env, fam, day, waitUntil) {
  if (fam.lastSeen === day) return;
  fam.lastSeen = day;
  waitUntil(saveFamily(env, fam).catch(() => { }));
}

/* ---------- 초대 코드 ---------- */

export const listInviteCodes = env => getJ(env, 'invites', []);
export const getInvite = (env, code) => getJ(env, 'invite:' + cleanCode(code), null);
export async function createInvite(env, note) {
  let code = '';
  for (let i = 0; i < 5 && !code; i++) { const c = randomCode(6); if (!(await env.KV.get('invite:' + c))) code = c; }
  const inv = { code, note: String(note || '').trim().slice(0, 30), createdAt: Date.now(), usedBy: '', usedAt: 0 };
  await putJ(env, 'invite:' + code, inv);
  const list = await listInviteCodes(env);
  list.push(code);
  await putJ(env, 'invites', list);
  return inv;
}
export async function useInvite(env, inv, famId) {
  inv.usedBy = famId; inv.usedAt = Date.now();
  await putJ(env, 'invite:' + inv.code, inv);
}
export async function deleteInvite(env, code) {
  code = cleanCode(code);
  await env.KV.delete('invite:' + code);
  await putJ(env, 'invites', (await listInviteCodes(env)).filter(c => c !== code));
}

/* ---------- 사이트 설정 ---------- */

export const getSite = env => getJ(env, 'site', {});
export const saveSite = (env, site) => putJ(env, 'site', site);

/* ---------- 사용량 (대략) ---------- */

const usage = new Map(); // famId → { day, base, pend, loaded, lastFlush }
const FLUSH_MS = 5 * 60 * 1000;
const sum = (a, b) => { const o = Object.assign({}, a); Object.entries(b || {}).forEach(([k, v]) => { o[k] = (o[k] || 0) + v; }); return o; };

async function usageSlot(env, famId, day) {
  let u = usage.get(famId);
  if (!u || u.day !== day) {
    u = { day, base: await getJ(env, 'use:' + famId + ':' + day, {}), pend: {}, lastFlush: 0 };
    usage.set(famId, u);
  }
  return u;
}
export async function usageToday(env, famId, day) {
  const u = await usageSlot(env, famId, day);
  return sum(u.base, u.pend);
}
export async function countUsage(env, famId, day, add, waitUntil) {
  if (!env.KV || !famId) return;
  const u = await usageSlot(env, famId, day);
  Object.entries(add).forEach(([k, v]) => { u.pend[k] = (u.pend[k] || 0) + v; });
  if (Date.now() - u.lastFlush < FLUSH_MS) return;
  u.lastFlush = Date.now();
  const merged = sum(u.base, u.pend);
  u.base = merged; u.pend = {};
  // 30일 뒤 자동으로 지워져요
  waitUntil(env.KV.put('use:' + famId + ':' + day, JSON.stringify(merged), { expirationTtl: 60 * 60 * 24 * 30 }).catch(() => { }));
}
export async function usageDays(env, famId, days) {
  const vals = await Promise.all(days.map(d => getJ(env, 'use:' + famId + ':' + d, {})));
  // 이 서버 인스턴스에 아직 안 쓴 오늘 몫 더하기
  const u = usage.get(famId);
  return vals.map((v, i) => (u && u.day === days[i]) ? sum(sum({}, u.base), u.pend) : v);
}

/* ---------- 제미나이 키 ---------- */

export const maskKey = k => k ? k.slice(0, 4) + '…' + k.slice(-4) : '';
export async function checkGeminiKey(key) {
  if (!/^[A-Za-z0-9_\-]{20,80}$/.test(key)) throw new AppError('BAD_GEMINI', 'API 키 모양이 아니에요. AI Studio에서 복사한 키(보통 AIza로 시작)를 그대로 붙여넣어 주세요.');
  let r;
  try {
    r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1&key=' + encodeURIComponent(key), { signal: AbortSignal.timeout(10000) });
  } catch (e) { throw new AppError('GEMINI_NET', '구글에 연결하지 못했어요. 잠시 뒤 다시 해 주세요.', 502); }
  if (r.status === 400 || r.status === 401 || r.status === 403) throw new AppError('BAD_GEMINI', '구글이 이 키를 받아주지 않아요. 키를 다시 확인해 주세요.');
  if (!r.ok) throw new AppError('GEMINI_NET', '키 확인 중 오류가 났어요 (' + r.status + ').', 502);
  return true;
}
