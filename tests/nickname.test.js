// 名單顯示小名或真名（2026/11/30）：小名＝成員的第一個別名；每台自己選；勤務勾「名單用真名」（報保險）一律真名。
// 測試用的名字一律用假名，本儲存庫不放真實人名。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv } = require('./env');
global.window = global.window || {};
require('../js/format.js');
const Fmt = global.window.Fmt;

test('小名：名單帶第一個別名、沒有別名就空白；切換顯示；名單用真名', () => {
  const env = createEnv(Date.UTC(2026, 11, 1, 2, 0, 0)); // 12/1
  const token = env.post({ action: 'adminLogin', password: 'test-pass' }).data.token;
  const call = (action, body) => env.post(Object.assign({ action, token }, body));
  call('adminSaveMember', { member: { name: '測試甲', identity: '壇辦', aliases: '小甲、阿甲' } });
  call('adminSaveMember', { member: { name: '測試乙', identity: '道親' } });
  call('adminSaveMember', { member: { name: '測試丙', identity: '道親', temple: '', aliases: '丙丙' } });
  const made = call('adminCreateDuties', { duties: [{ name: '測試出遊', category: '勤務', nature: '活動', mode: '報名型', start: '2026-12-12', end: '2026-12-12', location: '測試地點', positions: [{ name: '參加' }] }] });
  assert.equal(made.ok, true, JSON.stringify(made.error));
  const id = made.data.ids[0];
  const d0 = env.get({ action: 'getDuty', id }).data;
  const r = env.post({ action: 'signup', dutyId: id, positionId: d0.positions[0].id, dates: ['2026-12-12'], entries: [{ name: '阿甲', identity: '壇辦' }, { name: '測試乙', identity: '道親' }, { name: '測試丙', identity: '道親' }] });
  assert.equal(r.ok, true, JSON.stringify(r.error));

  const d = env.get({ action: 'getDuty', id }).data;
  const by = Object.fromEntries(d.signups.map((s) => [s.name, s.nick]));
  assert.deepEqual(by, { 測試甲: '小甲', 測試乙: '', 測試丙: '丙丙' }, '打別名報名記真名，小名是第一個別名');
  assert.equal(d.realName, false);

  // 開網站一次拿的（getBundle）也有小名
  const b = env.get({ action: 'getBundle', from: '2026-12-01', to: '2026-12-31' }).data;
  assert.equal(b.details[id].signups.find((s) => s.name === '測試甲').nick, '小甲');

  // 顯示：還沒選＝真名；選小名後有小名的顯示小名、沒有的照舊真名
  const store = {};
  global.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  const jia = d.signups.find((s) => s.name === '測試甲');
  const yi = d.signups.find((s) => s.name === '測試乙');
  assert.equal(Fmt.nameMode(), 'real');
  assert.equal(Fmt.who(jia, d), '測試甲');
  Fmt.setNameMode('nick');
  assert.equal(Fmt.who(jia, d), '小甲');
  assert.equal(Fmt.who(yi, d), '測試乙', '沒有小名照舊真名');

  // 勤務勾「名單用真名」：存得起來，一律真名
  const edit = call('adminDutyForEdit', { id }).data;
  const input = edit.duty || edit;
  const saved = call('adminUpdateDuty', { id, duty: Object.assign({}, input, { realName: true }) });
  assert.equal(saved.ok, true, JSON.stringify(saved.error));
  const d2 = env.get({ action: 'getDuty', id }).data;
  assert.equal(d2.realName, true);
  assert.equal(Fmt.who(d2.signups.find((s) => s.name === '測試甲'), d2), '測試甲', '報保險的活動一律真名');
  assert.equal(call('adminDutyForEdit', { id }).data.duty.realName, '是', '編輯畫面帶得出來');
  Fmt.setNameMode('real');
  delete global.localStorage;
});

test('大家看到別名：成員勾了，名單一律顯示第一個別名（報保險的活動除外）；感謝排行榜也是；沒有別名不能勾', () => {
  const env = createEnv(Date.UTC(2026, 11, 20, 2, 0, 0)); // 12/20
  const token = env.post({ action: 'adminLogin', password: 'test-pass' }).data.token;
  const call = (action, body) => env.post(Object.assign({ action, token }, body));
  call('adminSaveMember', { member: { name: '測試甲', identity: '壇辦', aliases: '小甲' } });
  call('adminSaveMember', { member: { name: '測試乙', identity: '道親', aliases: '小乙' } });
  call('adminSaveMember', { member: { name: '測試丙', identity: '道親' } });
  let ms = call('adminMembers').data.members;
  const jia = ms.find((m) => m.name === '測試甲');
  const ok = call('adminSaveMember', { row: jia.row, original: jia.name, member: { name: '測試甲', identity: '壇辦', aliases: '小甲', showAlias: true } });
  assert.equal(ok.ok, true, JSON.stringify(ok.error));
  const bing = call('adminMembers').data.members.find((m) => m.name === '測試丙');
  const bad = call('adminSaveMember', { row: bing.row, original: bing.name, member: { name: '測試丙', identity: '道親', showAlias: true } });
  assert.equal(bad.error.code, 'VALIDATION', '沒有別名不能勾');
  ms = call('adminMembers').data.members;
  assert.equal(ms.find((m) => m.name === '測試甲').showAlias, true);
  assert.equal(ms.find((m) => m.name === '測試乙').showAlias, false);

  const made = call('adminCreateDuties', { duties: [{ name: '測試打掃', category: '勤務', nature: '勤務', mode: '報名型', start: '2026-12-13', end: '2026-12-13', location: '測試地點', positions: [{ name: '參加' }] }] });
  const id = made.data.ids[0];
  const d0 = env.get({ action: 'getDuty', id }).data;
  for (const [name, identity] of [['測試甲', '壇辦'], ['測試乙', '道親']]) {
    const r = call('adminAddAttendee', { dutyId: id, positionId: d0.positions[0].id, date: '2026-12-13', name, identity }); // 補登（活動已經過了）
    assert.equal(r.ok, true, JSON.stringify(r.error));
  }
  const d = env.get({ action: 'getDuty', id }).data;
  const s1 = d.signups.find((s) => s.name === '測試甲');
  const s2 = d.signups.find((s) => s.name === '測試乙');
  assert.deepEqual([s1.nick, s1.showNick, s2.nick, s2.showNick], ['小甲', true, '小乙', false]);
  global.localStorage = { getItem: () => null, setItem: () => {} }; // 這台還沒選＝真名
  assert.equal(Fmt.who(s1, d), '小甲', '勾了的人一律小名');
  assert.equal(Fmt.who(s2, d), '測試乙', '沒勾的人照這台的選擇');
  assert.equal(Fmt.who(s1, Object.assign({}, d, { realName: true })), '測試甲', '報保險的活動一律真名');
  delete global.localStorage;
  const th = env.get({ action: 'thanks' }).data.list.map((x) => x.name).sort();
  assert.deepEqual(th, ['小甲', '測試乙'], '感謝排行榜也顯示別名');
});
