// 여러 가정 API 점검: node test/api-family.mjs (서버: APP_PASSWORD=adminpw LEGACY=AKfycbLEGACY_SIHYUN_AAAAAAAAAAAA PORT=8790 node test/server.mjs)
const B = 'http://localhost:' + (process.env.PORT || 8790);
const call = async (p, body, h = {}) => {
  const r = await fetch(B + '/api/' + p, { method: body ? 'POST' : 'GET', headers: Object.assign({ 'content-type': 'application/json' }, h), body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({})); j._s = r.status; return j;
};
const ok = (c, m) => { if (!c) { console.log('✗ ' + m); process.exitCode = 1; } else console.log('✓ ' + m); };
const U = id => 'https://script.google.com/macros/s/' + id + '/exec';

let c = await call('config');
ok(!c.family && c.legacyWaiting && c.needAdminKey, '키 없으면 이전 안 함');
c = await call('config', null, { 'x-app-key': 'wrong' });
ok(!c.code, '틀린 관리자 키로는 이전 안 함');
c = await call('config', null, { 'x-app-key': 'adminpw' });
ok(c.migrated && c.code && c.family.admin && c.family.name === '우리 가정' || c.family.name.endsWith('네'), '관리자 키로 시현이네 이전: ' + (c.family && c.family.name));
const A = { 'x-family': c.code, 'x-app-key': 'adminpw' };
let d = await call('data', null, A);
ok(d.words && d.hasGemini && d.family.admin, '관리자 가정 데이터 읽기 + 사이트 제미나이 키 사용');
await call('profiles', { action: 'rename', id: d.profile.id, name: '시현' }, A);
await call('words', { entries: [{ word: 'apple' }, { word: 'cat' }], unit: '1과' }, A);

// 다른 기기(관리자 키만 있음) → 관리자 가정 코드 받기
c = await call('config', null, { 'x-app-key': 'adminpw' });
ok(c.code === A['x-family'] && !c.migrated, '관리자 새 기기: 관리자 가정 코드 받음');

// 초대 없이 만들기 불가
let r = await call('family/create', { name: '민준이네', bridgeUrl: U('AKfycbMINJUN_AAAAAAAAAAAAAAAAAA') });
ok(r._s === 403, '초대 코드 없이 가정 만들기 거부');
// 관리자 아닌 사람은 초대 못 만듦
r = await call('admin/invite', { action: 'create', note: '민준' }, { 'x-family': A['x-family'] });
ok(r._s === 401, '관리자 키 없이 관리자 메뉴 거부');
r = await call('admin/invite', { action: 'create', note: '민준 엄마' }, A);
const inv = r.invite.code;
ok(/^[A-Z2-9]{6}$/.test(inv), '초대 코드 생성 ' + inv);
ok((await call('invite/check', { code: inv.toLowerCase() })).ok, '초대 코드 확인 (소문자도 OK)');
r = await call('family/create', { invite: inv, name: '민준이네', bridgeUrl: U('AKfycbLEGACY_SIHYUN_AAAAAAAAAAAA') });
ok(r._s === 409, '이미 다른 가정이 쓰는 시트 거부');
r = await call('family/create', { invite: inv, name: '민준이네', bridgeUrl: U('AKfycbMINJUN_AAAAAAAAAAAAAAAAAA') });
ok(r.ok && r.code && !r.family.admin, '초대 코드로 민준이네 생성');
const M = { 'x-family': r.code };
r = await call('family/create', { invite: inv, name: '또', bridgeUrl: U('AKfycbOTHER_AAAAAAAAAAAAAAAAAAA') });
ok(r._s === 403, '사용한 초대 코드 재사용 거부');

d = await call('data', null, M);
ok(d.words.length === 0 && !d.hasGemini, '민준이네는 빈 단어장 + 제미나이 없음 (시현이 단어 안 보임)');
r = await call('words', { entries: [{ word: 'apple' }, { word: 'orange' }] }, M);
ok(r.added === 2 && r.data.words.find(w => w.word === 'orange').meaning === '주황색' && !r.data.words[0].example.startsWith('I like'), '키 없으면 번역으로 뜻 (제미나이 안 씀)');
r = await call('ocr', { image: 'aaaa' }, M);
ok(r._s === 400 && r.error === 'NO_KEY', '키 없으면 사진 인식 안내');
r = await call('admin/overview', null, M);
ok(r._s === 403, '일반 가정은 관리자 메뉴 거부');
r = await call('family/update', { geminiKey: 'AIzaBAD_KEY_xxxxxxxxxxxxxxxxxxxxxxxx' }, M);
ok(r._s === 400 && r.error === 'BAD_GEMINI', '틀린 제미나이 키 거부');
r = await call('family/update', { geminiKey: 'AIzaMINJUN_KEY_xxxxxxxxxxxxxxxxxxxxx' }, M);
ok(r.hasGemini && r.geminiOwn && r.geminiMasked === 'AIza…xxxx', '민준이네 키 저장');
let st = await (await fetch(B + '/__state')).json();
const before = st.geminiKeys.length;
r = await call('words', { entries: [{ word: 'banana' }] }, M);
st = await (await fetch(B + '/__state')).json();
ok(st.geminiKeys.slice(before).every(k => k === 'AIzaMINJUN_KEY_xxxxxxxxxxxxxxxxxxxxx') && st.geminiKeys.length > before, '민준이네 단어는 민준이네 키로 제미나이 호출');
r = await call('examples', {}, M);
ok(r.filled >= 1, '예문 채우기(민준이네 키): ' + r.filled);

// 시현이네 시트에는 민준이네 단어가 없음
d = await call('data', null, A);
ok(!d.words.find(w => w.word === 'banana') && d.words.length === 2, '가정끼리 데이터 분리');

// TTS
let t = await fetch(B + '/api/tts?text=zebra&v=luna');
ok(t.status === 401, '가정 코드 없이 새 음성 생성 거부');
t = await fetch(B + '/api/tts?text=zebra&v=luna&f=' + M['x-family']);
ok(t.status === 200, '가정 코드로 음성 생성');

// 코드 바꾸기
r = await call('family/rotate', {}, M);
ok(r.code && r.code !== M['x-family'], '가정 코드 바꾸기');
ok((await call('data', null, M))._s === 401, '옛 코드는 더 이상 안 됨');
M['x-family'] = r.code;

// 관리자 현황
r = await call('admin/overview', null, A);
const mj = r.families.find(f => f.name === '민준이네'), sh = r.families.find(f => f.admin);
ok(r.invites[0].usedName === '민준이네', '초대 현황: 사용한 가정 이름');
ok(mj.stats.words === 3 && sh.stats.words === 2 && mj.stats.kids === 1 && mj.hasGemini, '가정별 단어 수/아이 수: 민준 ' + mj.stats.words + ', 시현 ' + sh.stats.words);
ok(!JSON.stringify(r).includes('banana') && !JSON.stringify(r).includes('AIzaMINJUN'), '현황에 단어 내용·키 노출 없음');
ok(mj.today.req >= 1, '오늘 요청 수 집계: ' + JSON.stringify(mj.today));
r = await call('admin/site', { templateUrl: 'https://docs.google.com/spreadsheets/d/TEMPLATE_ID_AAAAAAAAAAAAAAAA/edit#gid=0' }, A);
ok(r.site.templateUrl.endsWith('/TEMPLATE_ID_AAAAAAAAAAAAAAAA/copy'), '템플릿 주소 → 사본 만들기 링크');
r = await call('admin/family', { action: 'disable', id: mj.id }, A);
ok((await call('data', null, M))._s === 403, '사용 중지된 가정 차단');
await call('admin/family', { action: 'enable', id: mj.id }, A);
ok((await call('data', null, M)).words, '다시 사용');
r = await call('admin/family', { action: 'delete', id: sh.id }, A);
ok(r._s === 400, '관리자 가정 삭제 거부');
st = await (await fetch(B + '/__state')).json();
console.log('KV 쓰기 횟수:', st.kvWrites);
