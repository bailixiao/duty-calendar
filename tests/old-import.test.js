// 從檔案帶入舊資料：AI 提示、AI 結果整理、匯入（新增勤務帶結束日、性質）與還原。執行：node --test
// 測試用的名字一律用假名，本儲存庫不放真實人名。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv } = require('./env');

const NOW = Date.UTC(2026, 9, 1, 2, 0, 0);

test('AI 提示與結果整理：民國換西元、不要個資、格式不對的清掉', () => {
  const env = createEnv(NOW);
  const p = env.fn('oldImportPrompt_')('日期是民國年', '活動.pdf 第 1～2 頁', '2024');
  assert.match(p, /民國 114 年 = 2025 年/);
  assert.match(p, /用 2024 年/);
  assert.match(p, /不要抄電話/);
  assert.match(p, /管理者補充說明：日期是民國年/);
  const x = env.fn('oldImportClean_')({
    name: ' 宏宗打掃 ', category: '勤務', date: '2025-03-07', end: '2025-03-01', startTime: '8:00', endTime: '午後',
    people: [{ name: '測試 甲', identity: '壇辦' }, '測試乙', { name: '', identity: '道親' }, { name: '測試丙', identity: '老師' }],
    uncertain: '第3個名字看不清楚'
  });
  assert.deepEqual(x, {
    name: '宏宗打掃', category: '勤務', date: '2025-03-07', end: '', startTime: '08:00', endTime: '', location: '',
    people: [{ name: '測試甲', identity: '壇辦' }, { name: '測試乙', identity: '' }, { name: '測試丙', identity: '' }],
    uncertain: ['第3個名字看不清楚']
  });
  assert.equal(env.fn('oldImportClean_')({ name: '課', category: '其他', date: '3/7' }).category, '');
});

test('匯入：新增的勤務帶結束日、結束時間、性質；同一場再匯入只補名單；可以還原', () => {
  const env = createEnv(NOW);
  const token = env.post({ action: 'adminLogin', password: 'test-pass' }).data.token;
  const call = (action, body) => env.post(Object.assign({ action, token }, body));
  const r = call('adminImportAttendance', { sessions: [
    { create: { name: '測試研究班', category: '道務', nature: '亂寫', startTime: '09:00', endTime: '17:00', location: '區中心', end: '2025-03-09' }, date: '2025-03-07', entries: [{ name: '測試甲', identity: '壇辦' }, { name: '測試新人' }] }
  ] });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const id = r.data.results[0].dutyId;
  const d = call('adminDutyForEdit', { id }).data.duty;
  assert.deepEqual([d.category, d.nature, d.start, d.end, d.startTime, d.endTime, d.location], ['道務', '法會', '2025-03-07', '2025-03-09', '09:00', '17:00', '區中心']);
  // 再帶一次同一場：只補新的人
  const again = call('adminImportAttendance', { sessions: [{ create: { name: '測試研究班', category: '道務' }, date: '2025-03-07', entries: [{ name: '測試甲' }, { name: '測試乙', identity: '道親' }] }] });
  assert.equal(again.data.results[0].dutyId, id);
  assert.deepEqual([again.data.results[0].added, again.data.results[0].skipped], [1, ['測試甲']]);
  // 還原第二次：只取消測試乙，勤務還在
  const logs = () => call('adminLogs', { offset: 0, limit: 10 }).data.logs.filter((l) => l.action !== '還原' && /匯入出勤名單/.test(l.summary) && !l.restoredAt);
  assert.equal(logs()[0].undoLabel, '還原');
  assert.equal(call('adminRestore', { row: logs()[0].row, signupId: '' }).ok, true);
  assert.deepEqual(call('adminDuty', { id }).data.signups.map((s) => s.name).sort(), ['測試新人', '測試甲'].sort());
  // 還原第一次：名單取消，勤務是這次新增的，一起刪掉
  assert.equal(call('adminRestore', { row: logs()[0].row, signupId: '' }).ok, true);
  assert.equal(call('adminDutyForEdit', { id }).error.code, 'NOT_FOUND');
});

test('從照片或檔案新增：提示照順序找活動、本區要幾人，多回本區那一段和總人數', () => {
  const env = createEnv(NOW);
  const p = env.fn('aiDraftPrompt_')('我們負責香積');
  assert.match(p, /1\. 先找出每個活動/);
  assert.match(p, /2\. 再找「教全區」在表上的那一行/);
  assert.match(p, /"regionText"/);
  assert.match(p, /"regionNeed"/);
  assert.match(p, /min 和 max 都填那個數字/);
  assert.match(p, /管理者補充說明：我們負責香積/);
});

test('分壇勤務工作分配表的規則：各區新增、分壇匯入的提示都有（兩套組別、全團工作）', () => {
  const env = createEnv(NOW);
  const p = env.fn('aiDraftPrompt_')('');
  assert.match(p, /志工團的「第 X 組」：1＝真、志/);
  assert.match(p, /烹飪團的「第 X 組」.*三＝志、慧/);
  assert.match(p, /絕對不能混用/);
  assert.match(p, /「學苑」→「學苑烹飪」/);
  assert.match(p, /「統班志工」/);
  assert.match(p, /只整理「教全區」（教全）有份的/);
  assert.match(p, /團的工作（本區團員要知道）/);
  const h = env.fn('hqImportPrompt_')('', '');
  assert.ok(h.includes('["教慈", "教理"]'));
  assert.ok(h.includes('regions 寫 ["全部"]'));
  assert.doesNotMatch(h, /有份的/);
});

test('帶入時名字前面寫工作（2026/11/27）：表格與畫面都認得，記到同名或包含它的了愿項目，找不到的回報', () => {
  const OldParse = require('../js/old-parse.js');
  assert.deepEqual(OldParse.withRoles(['上禮:測試甲', '站班：測試乙', '測試丙', '測試丁']).map((p) => p.position + '/' + p.name),
    ['上禮/測試甲', '站班/測試乙', '站班/測試丙', '站班/測試丁']);
  assert.deepEqual(OldParse.withRoles(['測試甲', '測試乙']).map((p) => p.position), ['', '']);
  const t = OldParse.parseTable([['日期', '名稱', '人員'], ['2026/3/19', '拜香輪值', '上禮：測試甲、站班：測試乙、測試丙、茶水： 測試丁']], {});
  assert.deepEqual(t.sessions[0].people.map((p) => p.position + '/' + p.name), ['上禮/測試甲', '站班/測試乙', '站班/測試丙', '茶水/測試丁']);

  const env = createEnv(NOW);
  const token = env.post({ action: 'adminLogin', password: 'test-pass' }).data.token;
  const c = env.post({ action: 'adminCreateDuties', token, duties: [{ name: '二月初一拜香輪值', category: '勤務', start: '2026-03-19', end: '2026-03-19',
    positions: [{ name: '上禮', min: 1, max: 1 }, { name: '站班', min: 2, max: 2 }, { name: '經理、講師茶水', min: 1 }] }] });
  assert.equal(c.ok, true, JSON.stringify(c.error));
  const id = c.data.ids[0];
  const r = env.post({ action: 'adminImportAttendance', token, sessions: [{ dutyId: id, date: '2026-03-19', entries: [
    { name: '測試甲', position: '上禮' }, { name: '測試乙', position: '站班' }, { name: '測試丙', position: '茶水' }, { name: '測試丁', position: '端供果' }, { name: '測試戊' }] }] });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.deepEqual(r.data.results[0].noRole, ['端供果']);
  const d = env.post({ action: 'adminDuty', token, id }).data;
  const pos = new Map(d.positions.map((p) => [p.id, p.name]));
  const got = Object.fromEntries(d.signups.map((s) => [s.name, pos.get(s.positionId)]));
  assert.deepEqual(got, { 測試甲: '上禮', 測試乙: '站班', 測試丙: '經理、講師茶水', 測試丁: '上禮', 測試戊: '上禮' });
});
