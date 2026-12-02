// 佛堂填寫連結（2026/11/30）：後台按佛堂產生連結，拿到連結的人不用登入，幫那個佛堂的成員補父母、生日、學校等資料。
// 測試用的名字一律用假名，本儲存庫不放真實人名。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv } = require('./env');

function setup(now) {
  const env = createEnv(now || Date.UTC(2026, 11, 1, 2, 0, 0)); // 12/1
  const token = env.post({ action: 'adminLogin', password: 'test-pass' }).data.token;
  const call = (action, body) => env.post(Object.assign({ action, token }, body));
  call('adminSaveMember', { member: { name: '測試爸', identity: '道親', temple: '測試甲佛堂', phone: '0900000000' } });
  call('adminSaveMember', { member: { name: '測試小孩', identity: '道親', temple: '測試甲佛堂' } });
  call('adminSaveMember', { member: { name: '測試別堂', identity: '道親', temple: '測試乙佛堂' } });
  return { env, token, call };
}

test('佛堂填寫連結：產生、打開只看到那個佛堂、能補父母生日學校興趣別名備註；不回傳電話', () => {
  const { env, call } = setup();
  const made = call('adminFillLinkCreate', { temple: '測試甲佛堂', days: 7 });
  assert.equal(made.ok, true, JSON.stringify(made.error));
  const t = made.data.token;
  assert.match(t, /^[0-9a-f]{32}$/);
  const link = made.data.links.find((l) => l.token === t);
  assert.deepEqual([link.temple, link.until, link.open], ['測試甲佛堂', '2026-12-07', true]);

  const got = env.post({ action: 'familyFillGet', token: t });
  assert.equal(got.ok, true, JSON.stringify(got.error));
  assert.deepEqual(got.data.members.map((m) => m.name).sort(), ['測試小孩', '測試爸']);
  assert.ok(!/0900000000|phone|電話|careNote/.test(JSON.stringify(got.data)), '沒有電話、成全紀錄');

  const kid = got.data.members.find((m) => m.name === '測試小孩');
  const saved = env.post({ action: 'familyFillSave', token: t, row: kid.row, original: kid.name, parents: '測試爸', birth: '2018/3/7', school: '測試國小', interest: '畫畫', note: '測試備註', aliases: '小孩孩' });
  assert.equal(saved.ok, true, JSON.stringify(saved.error));
  const k2 = saved.data.members.find((m) => m.name === '測試小孩');
  assert.deepEqual([k2.parents, k2.birthYear, k2.birthday, k2.school, k2.interest, k2.note, k2.aliases], [['測試爸'], 2018, '03-07', '測試國小', '畫畫', '測試備註', ['小孩孩']]);
  // 後台看得到，操作紀錄寫是誰改的
  const adm = call('adminMembers').data.members.find((m) => m.name === '測試小孩');
  assert.equal(adm.school, '測試國小');
  assert.equal(call('adminFillLinks').data.links[0].saves, 1);

  // 父母不在名單上：擋
  const bad = env.post({ action: 'familyFillSave', token: t, row: kid.row, original: kid.name, parents: '測試不存在' });
  assert.equal(bad.error.code, 'VALIDATION');
  // 別的佛堂的人：擋
  const other = call('adminMembers').data.members.find((m) => m.name === '測試別堂');
  const no = env.post({ action: 'familyFillSave', token: t, row: other.row, original: other.name, school: '測試學校' });
  assert.equal(no.error.code, 'FORBIDDEN');
  // 身分沒填的可以選；已經有身分的不能改
  call('adminSaveMember', { member: { name: '測試沒身分', temple: '測試甲佛堂' } });
  const nob = env.post({ action: 'familyFillGet', token: t }).data.members.find((m) => m.name === '測試沒身分');
  assert.equal(nob.identity, '');
  const setId = env.post({ action: 'familyFillSave', token: t, row: nob.row, original: nob.name, identity: '道親' });
  assert.equal(setId.ok, true, JSON.stringify(setId.error));
  assert.equal(setId.data.members.find((m) => m.name === '測試沒身分').identity, '道親');
  assert.equal(env.post({ action: 'familyFillSave', token: t, row: nob.row, original: nob.name, identity: '壇辦' }).error.code, 'VALIDATION', '已經有身分了');
  assert.equal(env.post({ action: 'familyFillSave', token: t, row: kid.row, original: kid.name, identity: '點傳師' }).error.code, 'VALIDATION');
  // 不能改姓名、身分、佛堂（沒有這些欄位，送了也不理）
  env.post({ action: 'familyFillSave', token: t, row: kid.row, original: kid.name, name: '測試改名', temple: '測試乙佛堂' });
  const k3 = call('adminMembers').data.members.find((m) => m.row === kid.row);
  assert.deepEqual([k3.name, k3.identity, k3.temple], ['測試小孩', '道親', '測試甲佛堂']);
  // 外組線（2026/12/2）：填寫連結可以勾、取消；勾了照樣列在填寫頁
  const out = env.post({ action: 'familyFillSave', token: t, row: nob.row, original: nob.name, outside: true });
  assert.equal(out.ok, true, JSON.stringify(out.error));
  assert.equal(out.data.members.find((m) => m.name === '測試沒身分').outside, true);
  assert.equal(call('adminMembers').data.members.find((m) => m.row === nob.row).outside, true);
  const back = env.post({ action: 'familyFillSave', token: t, row: nob.row, original: nob.name, outside: false });
  assert.equal(back.data.members.find((m) => m.name === '測試沒身分').outside, false);
});

test('佛堂填寫連結：關掉、過期、代碼錯都不能用；只有能改成員的帳號能產生', () => {
  const { env, call } = setup();
  assert.equal(env.post({ action: 'familyFillGet', token: 'abc' }).error.code, 'NOT_FOUND');
  assert.equal(call('adminFillLinkCreate', { temple: '沒有這個佛堂', days: 7 }).error.code, 'VALIDATION');
  assert.equal(call('adminFillLinkCreate', { temple: '測試甲佛堂', days: 5 }).error.code, 'VALIDATION');
  const t = call('adminFillLinkCreate', { temple: '測試甲佛堂', days: 3 }).data.token;
  assert.equal(env.post({ action: 'familyFillGet', token: t }).ok, true);
  const closed = call('adminFillLinkClose', { link: t });
  assert.equal(closed.ok, true, JSON.stringify(closed.error));
  assert.equal(closed.data.links[0].open, false);
  assert.equal(env.post({ action: 'familyFillGet', token: t }).error.code, 'FORBIDDEN');

  // 過期：3 天的連結第 4 天不能用
  const t2 = call('adminFillLinkCreate', { temple: '測試甲佛堂', days: 3 }).data.token;
  env.clock.now = Date.UTC(2026, 11, 3, 15, 0, 0); // 12/3 晚上 11 點（台灣）還能用
  assert.equal(env.post({ action: 'familyFillGet', token: t2 }).ok, true);
  env.clock.now = Date.UTC(2026, 11, 4, 2, 0, 0); // 12/4
  const late = env.post({ action: 'familyFillGet', token: t2 });
  assert.equal(late.error.code, 'FORBIDDEN');
  assert.match(late.error.message, /過期/);

  // 勤務帳號不能產生
  call('adminSaveAccount', { account: { account: '勤務組', name: '勤務負責人', role: '勤務', password: 'abc12345' } });
  const t3 = env.post({ action: 'adminLogin', account: '勤務組', password: 'abc12345' }).data.token;
  assert.equal(env.post({ action: 'adminFillLinkCreate', token: t3, temple: '測試甲佛堂', days: 7 }).error.code, 'FORBIDDEN');
});

test('缺資料（和成員頁一樣）：生日、身分、學生（國小～大學）的學校；生日只有年是選填；學齡前不算學生', () => {
  global.window = global.window || {};
  const F = require('../js/family.js');

  const today = '2026-12-01';
  const keys = (m) => F.missingOf(m, today).filter((x) => !x.optional).map((x) => x.key);
  assert.deepEqual(keys({ birthYear: '', identity: '' }), ['age', 'identity']);
  assert.deepEqual(keys({ birthYear: 2017, birthday: '03-07', identity: '道親', school: '' }), ['school'], '國小沒填學校');
  assert.deepEqual(keys({ birthYear: 2025, birthday: '03-07', identity: '道親' }), [], '學齡前不用填學校');
  assert.deepEqual(keys({ birthYear: 2022, birthday: '03-07', identity: '道親' }), [], '幼兒園不用填學校');
  assert.deepEqual(F.missingOf({ birthYear: 1980, birthday: '', identity: '道親' }, today).map((x) => [x.key, !!x.optional]), [['birthday', true]]);
});

test('佛堂填寫連結：一次勾好幾個佛堂；已經有連結的沿用', () => {
  const { env, call } = setup();
  const one = call('adminFillLinkCreate', { temple: '測試甲佛堂', days: 7 }).data.token;
  const r = call('adminFillLinkCreate', { temples: ['測試甲佛堂', '測試乙佛堂'], days: 14 });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.data.tokens.length, 2);
  assert.equal(r.data.tokens[0], one, '甲佛堂沿用原本的連結');
  assert.deepEqual(r.data.reused, ['測試甲佛堂']);
  assert.equal(r.data.links.filter((l) => l.open).length, 2);
  assert.deepEqual(env.post({ action: 'familyFillGet', token: r.data.tokens[1] }).data.members.map((m) => m.name), ['測試別堂']);
  assert.equal(call('adminFillLinkCreate', { temples: ['測試甲佛堂', '沒有這個'], days: 14 }).error.code, 'VALIDATION');
  assert.equal(call('adminFillLinkCreate', { temples: [], days: 14 }).error.code, 'VALIDATION');
});
