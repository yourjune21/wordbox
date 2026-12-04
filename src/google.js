// 구글 서비스 계정으로 Sheets API를 쓰는 작은 도우미 (Cloudflare Workers 환경용)

export class AppError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status || 400;
  }
}

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
let tokenCache = { token: null, exp: 0 };

function b64url(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToDer(pem) {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\\n/g, '').replace(/\s+/g, '');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export function serviceAccount(env) {
  const raw = env.GOOGLE_SERVICE_ACCOUNT;
  if (!raw) throw new AppError('NO_SA', '서버에 구글 서비스 계정 키(GOOGLE_SERVICE_ACCOUNT)가 등록되지 않았어요. README의 설치 방법을 확인해 주세요.', 500);
  let j;
  try { j = JSON.parse(raw); } catch (e) {
    throw new AppError('BAD_SA', 'GOOGLE_SERVICE_ACCOUNT 값이 올바른 JSON이 아니에요. 내려받은 키 파일 내용을 통째로 붙여넣어 주세요.', 500);
  }
  if (!j.client_email || !j.private_key) throw new AppError('BAD_SA', '서비스 계정 키에 client_email 또는 private_key가 없어요.', 500);
  return { email: j.client_email, key: j.private_key };
}

export async function accessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (tokenCache.token && tokenCache.exp - 120 > now) return tokenCache.token;
  const { email, key } = serviceAccount(env);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({ iss: email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 }));
  let cryptoKey;
  try {
    cryptoKey = await crypto.subtle.importKey('pkcs8', pemToDer(key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  } catch (e) {
    throw new AppError('BAD_SA', '서비스 계정 private_key를 읽지 못했어요: ' + e.message, 500);
  }
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, new TextEncoder().encode(header + '.' + claim));
  const jwt = header + '.' + claim + '.' + b64url(sig);
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + jwt
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new AppError('AUTH', '구글 인증에 실패했어요: ' + (j.error_description || j.error || r.status), 500);
  tokenCache = { token: j.access_token, exp: now + (j.expires_in || 3600) };
  return tokenCache.token;
}

export function parseSheetId(input) {
  const s = String(input || '').trim();
  const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  if (m) return m[1];
  if (/^[a-zA-Z0-9_-]{20,}$/.test(s)) return s;
  return null;
}

const q = name => "'" + String(name).replace(/'/g, "''") + "'";
export const A1 = (tab, range) => q(tab) + (range ? '!' + range : '');

export class Sheets {
  constructor(env, id) {
    this.env = env;
    this.id = id;
    this.base = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(id);
  }

  async req(path, opt = {}) {
    const token = await accessToken(this.env);
    const r = await fetch(this.base + path, {
      method: opt.method || 'GET',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: opt.body ? JSON.stringify(opt.body) : undefined
    });
    if (r.ok) return r.json();
    const j = await r.json().catch(() => ({}));
    const msg = (j.error && j.error.message) || ('HTTP ' + r.status);
    if (r.status === 403 || r.status === 404) {
      let email = '';
      try { email = serviceAccount(this.env).email; } catch (e) { }
      throw new AppError('NO_ACCESS',
        '시트에 접근할 수 없어요. 시트 공유 설정을 "링크가 있는 모든 사용자 - 편집자"로 바꾸거나, ' +
        (email ? '서비스 계정(' + email + ')을 편집자로 추가해 주세요.' : '서비스 계정을 편집자로 추가해 주세요.') +
        ' (' + msg + ')', 403);
    }
    throw new AppError('SHEETS', '구글 시트 오류: ' + msg, 502);
  }

  meta() {
    return this.req('?fields=properties.title,sheets.properties(sheetId,title,index)');
  }

  async batchGet(ranges) {
    const qs = ranges.map(r => 'ranges=' + encodeURIComponent(r)).join('&');
    const j = await this.req('/values:batchGet?' + qs + '&majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE');
    return (j.valueRanges || []).map(v => v.values || []);
  }

  updateMany(data) {
    if (!data.length) return Promise.resolve();
    return this.req('/values:batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW', data } });
  }

  append(tab, rows) {
    if (!rows.length) return Promise.resolve();
    return this.req('/values/' + encodeURIComponent(A1(tab, 'A1')) + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS',
      { method: 'POST', body: { values: rows } });
  }

  batchUpdate(requests) {
    if (!requests.length) return Promise.resolve({ replies: [] });
    return this.req(':batchUpdate', { method: 'POST', body: { requests } });
  }

  async many(ops) {
    const out = [];
    for (const o of ops) {
      const a = o.args || {};
      if (o.op === 'updateMany') out.push(await this.updateMany(a.data || []));
      else if (o.op === 'append') out.push(await this.append(a.tab, a.rows || []));
      else if (o.op === 'batchGet') out.push(await this.batchGet(a.ranges || []));
      else if (o.op === 'batchUpdate') out.push(await this.batchUpdate(a.requests || []));
    }
    return out;
  }
}
