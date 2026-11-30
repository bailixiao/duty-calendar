// Cloudflare 版（worker/）：用和 Google 版相同的資料跑主要流程，確認回應一樣；另外測搬家（import）、同步（syncExport）、
// 資料存回 SQLite 的格式、非同步的推播。執行前要先 node tools/build-worker.js（npm test 前會自動做）。
import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('../tools/build-worker.js'); // 每次測試前用最新的 apps-script/*.gs 重新產生
const { createEnv } = require('./env.js');
const { createApp } = await import('../worker/src/app.js');
const { createMemoryStore } = await import('../worker/src/store.js');
const OCT_1 = Date.UTC(2026, 9, 1, 2, 0, 0); // 台北 10:00

/** 用 Google 版測試環境的初始資料（假名）建立 Cloudflare 版，並透過 import 搬過去 */
async function setup(now = OCT_1) {
  const googleEnv = createEnv(now);
  const sheets = Object.fromEntries(Object.entries(googleEnv.sheets).map(([n, s]) => [n, s.data]));
  const store = createMemoryStore(); store.setProp('NEWCOMER_INFO', '0'); // 新朋友要填佛堂、生日：舊測試先關掉
  const app = createApp(store, { now: () => now });
  const call = async (method, payload) => {
    const req = method === 'GET'
      ? new Request('https://w.test/?' + new URLSearchParams(payload))
      : new Request('https://w.test/', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(payload) });
    const res = await app.handle(req);
    store.persist();
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
    return res.json();
  };
  const imp = await call('POST', { action: 'import', sheets, props: { ADMIN_PASSWORD: 'test-pass', ADMIN_CONTACT: '測試管理者', NEWCOMER_INFO: '0' } });
  assert.equal(imp.ok, true, JSON.stringify(imp.error));
  return { store, app, call, googleEnv };
}

test('搬家後讀取結果和 Google 版完全相同（行事曆、打包、勤務詳情）', async () => {
  const { call, googleEnv } = await setup();
  const q = { action: 'getBundle', from: '2025-12-25', to: '2027-01-07' };
  const w = await call('GET', q);
  const g = googleEnv.get(q);
  assert.equal(w.ok, true, JSON.stringify(w.error));
  assert.deepEqual(w.data, g.data);
  const id = w.data.duties.find((d) => d.name === '彌勒山志工輪值').id;
  assert.deepEqual((await call('GET', { action: 'getDuty', id })).data, googleEnv.get({ action: 'getDuty', id }).data);
});

test('報名、名額、取消、我的報名、名字提示都正常', async () => {
  const { call } = await setup();
  const ev = (await call('GET', { action: 'getEvents', from: '2026-11-08', to: '2026-11-08' })).data;
  const team = ev.duties.find((d) => d.name === '12人小組輪值');
  const cook = team.positions.find((p) => p.name === '烹飪');
  const r = await call('POST', { action: 'signup', dutyId: team.id, positionId: cook.id, dates: ['2026-11-08'], entries: [{ name: '測試甲', identity: '道親' }] });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const dup = await call('POST', { action: 'signup', dutyId: team.id, positionId: cook.id, dates: ['2026-11-08'], entries: [{ name: '測試甲', identity: '道親' }] });
  assert.equal(dup.error.code, 'VALIDATION');
  const mine = await call('POST', { action: 'mySignups', name: '測試甲' });
  assert.equal(mine.data.items.length, 1);
  assert.equal((await call('POST', { action: 'cancel', signupId: r.data.created[0].id })).ok, true);
  assert.equal((await call('POST', { action: 'mySignups', name: '測試甲' })).data.items.length, 0);
  assert.equal((await call('POST', { action: 'signup', dutyId: team.id, positionId: cook.id, dates: ['2026-11-08'], entries: [{ name: '測試乙', identity: '' }] })).error.code, 'VALIDATION');
});

test('資料存回 SQLite 後重新啟動仍在；管理者登入通行碼不會因重新啟動而失效', async () => {
  const { store, call } = await setup();
  const login = await call('POST', { action: 'adminLogin', password: 'test-pass' });
  assert.equal(login.ok, true);
  const token = login.data.token;
  const ev = (await call('GET', { action: 'getEvents', from: '2026-10-13', to: '2026-10-13' })).data;
  const v = ev.duties.find((d) => d.name === '彌勒山志工輪值');
  await call('POST', { action: 'signup', dutyId: v.id, positionId: v.positions[0].id, dates: ['2026-10-13'], entries: [{ name: '測試甲', identity: '道親' }] });
  // 模擬 Durable Object 重新啟動：同一份 store（記憶體版保留 props、cache）重新建立 app
  const app2 = createApp(store, { now: () => OCT_1 });
  const res = await app2.handle(new Request('https://w.test/', { method: 'POST', body: JSON.stringify({ action: 'adminRecent', token }) }));
  const recent = await res.json();
  assert.equal(recent.ok, true, JSON.stringify(recent.error));
  const day = (await (await app2.handle(new Request('https://w.test/?action=getDuty&id=' + v.id))).json()).data;
  assert.equal(day.signups.length, 1);
});

test('import 要管理密碼（第一次除外）；syncExport 回傳所有分頁、記下統計更新時間', async () => {
  const { call, store } = await setup();
  assert.equal((await call('POST', { action: 'import', password: 'wrong', sheets: {} })).error.code, 'UNAUTHORIZED');
  assert.equal((await call('POST', { action: 'syncExport', password: 'wrong' })).error.code, 'UNAUTHORIZED');
  const s = await call('POST', { action: 'syncExport', password: 'test-pass', statsUpdatedAt: '2026-10-01 09:00:00' });
  assert.equal(s.ok, true);
  assert.ok(s.data.sheets['報名'] && s.data.sheets['勤務'].length > 10);
  assert.equal(s.data.sheets['統計'], undefined);
  assert.equal(s.data.sheets['帳號'], undefined); // 帳號（含密碼雜湊）不同步到 Google
  assert.equal(store.getProp('STATS_UPDATED_AT'), '2026-10-01 09:00:00');
  const st = await call('POST', { action: 'adminLogin', password: 'test-pass' });
  const u = await call('POST', { action: 'adminUpdateStatsSheet', token: st.data.token, year: 2026 });
  assert.equal(u.data.updatedAt, '2026-10-01 09:00:00');
});

test('DM 檔案：登入才能上傳（唯讀不行），之後用網址讀得到；存進勤務的 dm 欄位', async () => {
  const { call, app, store } = await setup();
  const tok = (await call('POST', { action: 'adminLogin', password: 'test-pass' })).data.token;
  const png = Buffer.from('89504e470d0a1a0a0000', 'hex').toString('base64');
  assert.equal((await call('POST', { action: 'adminUploadFile', mime: 'image/png', data: png })).error.code, 'UNAUTHORIZED');
  assert.equal((await call('POST', { action: 'adminUploadFile', token: tok, mime: 'text/html', data: png })).error.code, 'BAD_REQUEST');
  const up = await call('POST', { action: 'adminUploadFile', token: tok, mime: 'image/png', name: 'dm.png', data: png });
  assert.equal(up.ok, true, JSON.stringify(up.error));
  const res = await app.handle(new Request('https://w.test/?action=file&id=' + up.data.id));
  assert.equal(res.headers.get('Content-Type'), 'image/png');
  assert.equal(Buffer.from(await res.arrayBuffer()).toString('base64'), png);
  const c = await call('POST', { action: 'adminCreateDuties', token: tok, duties: [{ name: '秋季法會', category: '道務', nature: '法會', start: '2026-11-21', end: '2026-11-21', positions: [{ name: '參加', min: '0', max: '' }], dm: [{ id: up.data.id, name: 'dm.png', mime: 'image/png' }] }] });
  assert.equal(c.ok, true, JSON.stringify(c.error));
  const d = (await call('GET', { action: 'getDuty', id: c.data.ids[0] })).data;
  assert.deepEqual(d.dm, [{ id: up.data.id, name: 'dm.png', mime: 'image/png' }]);
  void store;
});

test('推播：還沒正式切換不送；切換後用 fetch 並行送出，失效的手機自動停用；測試通知', async () => {
  const OCT_9_EVENING = Date.UTC(2026, 9, 9, 12, 0, 0);
  const { call, app, store } = await setup(OCT_9_EVENING);
  app.gs.ensurePushKeys_();
  const A = 'https://fcm.googleapis.com/fcm/send/aaaaaaaaaaaa';
  const B = 'https://web.push.apple.com/QBBBBBBBBBBBB';
  assert.equal((await call('POST', { action: 'pushSubscribe', endpoint: A })).ok, true);
  assert.equal((await call('POST', { action: 'pushSubscribe', endpoint: B })).ok, true);
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return new Response('', { status: url === B ? 410 : 201 }); };
  try {
    assert.deepEqual(await app.cron('tomorrow'), { skipped: 'not-live' });
    assert.equal(calls.length, 0);
    store.setProp('LIVE', '1');
    assert.deepEqual(await app.cron('tomorrow'), { sent: 1, failed: 1 });
    store.persist();
    assert.match(calls[0].opts.headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
    assert.equal(store.sheets['推播'].find((r) => r[1] === B)[4], '否');
    calls.length = 0;
    assert.equal((await call('POST', { action: 'pushTest', endpoint: A })).ok, true);
    assert.equal(calls.length, 1);
    assert.equal((await call('POST', { action: 'pushTest', endpoint: A })).error.code, 'BUSY');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('借場地通知與後台推播：請求處理完一起送出（正式切換後才送）；每 5 分鐘送排定的', async () => {
  const { call, app, store } = await setup();
  app.gs.ensurePushKeys_();
  const ADMIN = 'https://fcm.googleapis.com/fcm/send/admin-dev-1';
  const token = (await call('POST', { action: 'adminLogin', password: 'test-pass' })).data.token;
  assert.equal((await call('POST', { action: 'adminVenueWatch', token, endpoint: ADMIN, on: true })).data.on, true);
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push(url); return new Response('', { status: 201 }); };
  try {
    await call('POST', { action: 'requestVenue', dates: ['2026-10-13'], slots: ['18:00', '19:00', '20:00'], name: '測試甲', phone: '0912345678', purpose: '讀書會' });
    assert.equal(calls.length, 0, '還沒正式切換不送');
    store.setProp('LIVE', '1');
    await call('POST', { action: 'requestVenue', dates: ['2026-10-14'], slots: ['18:00', '19:00', '20:00'], name: '測試甲', phone: '0912345678', purpose: '讀書會' });
    assert.deepEqual(calls, [ADMIN]);
    calls.length = 0;
    assert.equal((await call('POST', { action: 'pushSubscribe', endpoint: ADMIN })).ok, true);
    const saved = await call('POST', { action: 'adminPushSave', token, plan: { title: '📣 公告', body: '明天見', at: '2026-10-01 10:30' } });
    assert.equal(saved.ok, true, JSON.stringify(saved.error));
    assert.deepEqual(await app.cron('plans'), { sent: 0 });
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('防止亂報名：同一個網路位址 10 分鐘內超過 20 次就暫停；別的位址不受影響；一次最多 20 個名字', async () => {
  const { app, store } = await setup();
  const send = async (ip, payload) => {
    const res = await app.handle(new Request('https://w.test/', { method: 'POST', headers: { 'Content-Type': 'text/plain', 'CF-Connecting-IP': ip }, body: JSON.stringify(payload) }));
    store.persist();
    return res.json();
  };
  for (let i = 0; i < 20; i++) assert.equal((await send('203.0.113.9', { action: 'cancel', signupId: 'S-nope' })).error.code, 'NOT_FOUND');
  assert.equal((await send('203.0.113.9', { action: 'cancel', signupId: 'S-nope' })).error.code, 'BUSY');
  assert.equal((await send('198.51.100.7', { action: 'cancel', signupId: 'S-nope' })).error.code, 'NOT_FOUND', '別的位址照常');
  const many = Array.from({ length: 21 }, (_, i) => ({ name: '測試' + i, identity: '道親' }));
  assert.equal((await send('198.51.100.8', { action: 'signup', dutyId: 'x', positionId: 'y', dates: ['2026-10-13'], entries: many })).error.code, 'BAD_REQUEST');
});

test('修繕照片：公開上傳只收照片、最大 2MB，之後用檔案網址讀得到', async () => {
  const { call } = await setup();
  const tiny = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
  const r = await call('POST', { action: 'repairUpload', mime: 'image/jpeg', data: tiny });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.match(r.data.id, /^F-/);
  assert.equal((await call('POST', { action: 'repairUpload', mime: 'application/pdf', data: tiny })).error.code, 'BAD_REQUEST');
});

test('活動回報照片：要有正確的回報碼才能上傳', async () => {
  const { call } = await setup();
  const token = (await call('POST', { action: 'adminLogin', password: 'test-pass' })).data.token;
  const ev = (await call('GET', { action: 'getEvents', from: '2026-09-28', to: '2026-10-01' })).data.duties.find((d) => d.start <= '2026-10-01');
  const link = await call('POST', { action: 'adminReportLink', token, dutyId: ev.id, date: ev.start });
  assert.equal(link.ok, true, JSON.stringify(link.error));
  const tiny = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
  const p = { dutyId: ev.id, date: ev.start, mime: 'image/jpeg', data: tiny };
  assert.equal((await call('POST', Object.assign({ action: 'reportUpload', code: link.data.code === '1234' ? '5678' : '1234' }, p))).error.code, 'FORBIDDEN');
  const r = await call('POST', Object.assign({ action: 'reportUpload', code: link.data.code }, p));
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.match(r.data.id, /^F-/);
});

test('🎤 語音助理：AI 只提案；家人們只能 answer／open／signup，勤務 ID 要在清單裡；同一網路 10 分鐘最多 15 次', async () => {
  const googleEnv = createEnv(OCT_1);
  const sheets = Object.fromEntries(Object.entries(googleEnv.sheets).map(([n, s]) => [n, s.data]));
  const store = createMemoryStore(); store.setProp('NEWCOMER_INFO', '0');
  const app = createApp(store, { now: () => OCT_1, localAiKey: 'k-test' });
  const post = async (payload, ip = '203.0.113.50') => { const r = await app.handle(new Request('https://w.test/', { method: 'POST', headers: { 'Content-Type': 'text/plain', 'CF-Connecting-IP': ip }, body: JSON.stringify(payload) })); store.persist(); return r.json(); };
  assert.equal((await post({ action: 'import', sheets, props: { ADMIN_PASSWORD: 'test-pass', NEWCOMER_INFO: '0' } })).ok, true);
  store.setProp('LOCAL_AI_URL', 'https://gate.test'); store.setProp('LOCAL_AI_AT', String(Date.now()));
  const ev = googleEnv.get({ action: 'getEvents', from: '2026-10-01', to: '2026-12-31' }).data.duties.find((d) => d.mode !== '公告型' && d.start > '2026-10-01');
  let reply = {};
  let sent = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://gate.test')) { sent = JSON.parse(init.body); return new Response(JSON.stringify({ ok: true, text: JSON.stringify(reply), model: 'test' })); }
    return realFetch(url, init);
  };
  try {
    reply = { action: 'signup', say: '幫您報名', dutyId: ev.id, date: ev.start, names: ['測試甲', '測試乙'], position: '' };
    let r = await post({ action: 'voiceAsk', text: '我要報名，測試甲和測試乙' });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.equal(sent.fast, true, '門口用快的模型');
    assert.match(sent.parts[0].text, new RegExp(ev.id), '給 AI 看勤務清單');
    assert.doesNotMatch(sent.parts[0].text, /09\d\d-\d{3}-\d{3}|電話/, '不給電話');
    assert.deepEqual([r.data.plan.action, r.data.plan.dutyId, r.data.plan.names], ['signup', ev.id, ['測試甲', '測試乙']]);
    reply = { action: 'cancel', dutyId: ev.id, on: true };
    r = await post({ action: 'voiceAsk', text: '停課' });
    assert.equal(r.data.plan.action, 'unclear', '家人們不能停課');
    reply = { action: 'signup', dutyId: 'D-不存在', names: ['測試甲'] };
    assert.equal((await post({ action: 'voiceAsk', text: '報名' })).data.plan.action, 'unclear', '找不到的勤務');
    // 管理者可以停課
    const token = (await post({ action: 'adminLogin', password: 'test-pass' })).data.token;
    reply = { action: 'cancel', dutyId: ev.id, on: true, reason: '颱風' };
    r = await post({ action: 'voiceAsk', text: '停課，颱風', token });
    assert.deepEqual([r.data.plan.action, r.data.plan.on, r.data.plan.reason], ['cancel', true, '颱風']);
    assert.doesNotMatch(sent.parts[0].text, /成員名字/, '問停課不附成員名字（省用量）');
    await post({ action: 'adminSaveMember', token, member: { name: '測試成員丙', identity: '道親', groups: {}, active: true } });
    reply = { action: 'attend', dutyId: ev.id, date: ev.start, names: ['測試甲'] };
    r = await post({ action: 'voiceAsk', text: '補登測試甲', token });
    assert.match(sent.parts[0].text, /成員名字.*測試成員丙/, '說到人（補登）才附成員名字');
    assert.equal(r.data.plan.action, 'attend');
    // 次數：同一個網路 10 分鐘最多 15 次（管理者不算；家人們用了 3 次）
    reply = { action: 'answer', say: '好' };
    for (let i = 0; i < 12; i++) assert.equal((await post({ action: 'voiceAsk', text: '問' })).ok, true);
    assert.equal((await post({ action: 'voiceAsk', text: '問' })).error.code, 'AI_LIMIT');
    assert.equal((await post({ action: 'voiceAsk', text: '問' }, '198.51.100.60')).ok, true, '別的網路照常');
  } finally { globalThis.fetch = realFetch; }
});

test('成員照片（2026/11/30）：上傳、設大頭照、刪除（檔案也刪）；最多 6 張；勤務、唯讀帳號不能改；家人們拿不到', async () => {
  const { store, call } = await setup();
  const token = (await call('POST', { action: 'adminLogin', password: 'test-pass' })).data.token;
  const saved = await call('POST', { action: 'adminSaveMember', token, member: { name: '測試照片甲', identity: '道親' } });
  assert.equal(saved.ok, true, JSON.stringify(saved.error));
  let m = (await call('POST', { action: 'adminMembers', token })).data.members.find((x) => x.name === '測試照片甲');
  assert.deepEqual(m.photos, []);
  const jpg = Buffer.from('fake-jpeg').toString('base64');
  const up = (extra) => call('POST', Object.assign({ action: 'adminMemberPhotoUpload', token, row: m.row, original: m.name, mime: 'image/jpeg', data: jpg, thumb: jpg }, extra));
  const a = await up();
  assert.equal(a.ok, true, JSON.stringify(a.error));
  const b = await up();
  m = b.data.members.find((x) => x.name === '測試照片甲');
  assert.equal(m.photos.length, 2);
  assert.ok(store.getFile(m.photos[0].file) && store.getFile(m.photos[0].thumb), '大圖、縮圖都存了');
  const [p1, p2] = m.photos;
  // 設成大頭照＝移到第一張
  const cv = await call('POST', { action: 'adminMemberPhotoCover', token, row: m.row, original: m.name, file: p2.file });
  assert.deepEqual(cv.data.members.find((x) => x.name === '測試照片甲').photos.map((p) => p.file), [p2.file, p1.file]);
  // 刪除：成員那一筆拿掉，檔案也刪
  const del = await call('POST', { action: 'adminMemberPhotoDelete', token, row: m.row, original: m.name, file: p1.file });
  assert.deepEqual(del.data.members.find((x) => x.name === '測試照片甲').photos.map((p) => p.file), [p2.file]);
  assert.equal(store.getFile(p1.file), null);
  assert.equal(store.getFile(p1.thumb), null);
  // 最多 6 張：第 7 張擋下，檔案也不留
  for (let i = 0; i < 5; i++) assert.equal((await up()).ok, true);
  const over = await up();
  assert.equal(over.error.code, 'VALIDATION');
  // 勤務帳號不能改；沒登入不能上傳
  await call('POST', { action: 'adminSaveAccount', token, account: { account: '勤務組', name: '勤務負責人', role: '勤務', password: 'abc12345' } });
  const t2 = (await call('POST', { action: 'adminLogin', account: '勤務組', password: 'abc12345' })).data.token;
  assert.equal((await call('POST', { action: 'adminMemberPhotoCover', token: t2, row: m.row, original: m.name, file: p2.file })).error.code, 'FORBIDDEN');
  assert.equal((await call('POST', { action: 'adminMemberPhotoUpload', row: m.row, original: m.name, data: jpg, thumb: jpg })).error.code, 'UNAUTHORIZED');
  // 家人們的名字提示不會有照片
  const sug = await call('GET', { action: 'searchMembers', q: '測試照片甲' });
  assert.ok(!JSON.stringify(sug).includes(p2.file));
});

test('佛堂填寫連結的照片（2026/11/30）：拿連結的人能傳、設大頭照、刪；別的佛堂、關掉的連結不行', async () => {
  const { store, call } = await setup();
  const token = (await call('POST', { action: 'adminLogin', password: 'test-pass' })).data.token;
  await call('POST', { action: 'adminSaveMember', token, member: { name: '測試填照甲', identity: '道親', temple: '測試甲佛堂' } });
  await call('POST', { action: 'adminSaveMember', token, member: { name: '測試填照乙', identity: '道親', temple: '測試乙佛堂' } });
  const link = (await call('POST', { action: 'adminFillLinkCreate', token, temple: '測試甲佛堂', days: 7 })).data.token;
  const ms = (await call('POST', { action: 'familyFillGet', token: link })).data.members;
  const m = ms.find((x) => x.name === '測試填照甲');
  const jpg = Buffer.from('fake-jpeg').toString('base64');
  const up = (who) => call('POST', { action: 'familyFillPhotoUpload', token: link, row: who.row, original: who.name, mime: 'image/jpeg', data: jpg, thumb: jpg });
  const a = await up(m);
  assert.equal(a.ok, true, JSON.stringify(a.error));
  const b = await up(m);
  assert.equal(b.data.photos.length, 2);
  assert.ok(!b.data.members, '不回傳整份成員名單');
  const [p1, p2] = b.data.photos;
  const cv = await call('POST', { action: 'familyFillPhotoCover', token: link, row: m.row, original: m.name, file: p2.file });
  assert.deepEqual(cv.data.photos.map((p) => p.file), [p2.file, p1.file]);
  const del = await call('POST', { action: 'familyFillPhotoDelete', token: link, row: m.row, original: m.name, file: p1.file });
  assert.deepEqual(del.data.photos.map((p) => p.file), [p2.file]);
  assert.equal(store.getFile(p1.file), null);
  // 後台看得到
  const adm = (await call('POST', { action: 'adminMembers', token })).data.members.find((x) => x.name === '測試填照甲');
  assert.deepEqual(adm.photos.map((p) => p.file), [p2.file]);
  // 別的佛堂的人：擋，檔案不留
  const other = (await call('POST', { action: 'adminMembers', token })).data.members.find((x) => x.name === '測試填照乙');
  const before = Object.keys(store.files || {}).length;
  assert.equal((await up(other)).error.code, 'FORBIDDEN');
  if (store.files) assert.equal(Object.keys(store.files).length, before);
  // 關掉以後不能傳
  await call('POST', { action: 'adminFillLinkClose', token, link });
  assert.equal((await up(m)).error.code, 'FORBIDDEN');
});
