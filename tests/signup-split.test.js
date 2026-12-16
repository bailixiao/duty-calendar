// 報名填名字：一格好幾個名字的拆法（js/signup.js splitInput）。執行：node --test
const test = require('node:test');
const assert = require('node:assert/strict');

global.window = {};
global.Fmt = {};
require('../js/signup.js');
const { splitInput } = global.window.SignupForm;

test('名單編號拿掉只留名字', () => {
  assert.deepEqual(splitInput('1.測試甲 2.測試乙'), ['測試甲', '測試乙']);
  assert.deepEqual(splitInput('1.測試甲'), ['測試甲']);
  assert.deepEqual(splitInput('1、測試甲 2、測試乙'), ['測試甲', '測試乙']);
  assert.deepEqual(splitInput('(1)測試甲(2)測試乙'), ['測試甲', '測試乙']);
  assert.deepEqual(splitInput('①測試甲②測試乙'), ['測試甲', '測試乙']);
  assert.deepEqual(splitInput('1) 測試甲\n2) 測試乙\n3) 王小明'), ['測試甲', '測試乙', '王小明']);
  assert.deepEqual(splitInput('１．測試甲　２．測試乙'), ['測試甲', '測試乙'], '全形數字');
  assert.deepEqual(splitInput('測試甲1'), ['測試甲']);
});

test('原本的拆法不變', () => {
  assert.deepEqual(splitInput('王小明.測試甲'), ['王小明', '測試甲']);
  assert.deepEqual(splitInput('王小明 測試甲'), ['王小明', '測試甲']);
  assert.deepEqual(splitInput('王小明'), ['王小明']);
  assert.deepEqual(splitInput('Amy Lin'), ['Amy Lin']);
});

test('matchTyped：同名 > 別名 > 沒打姓（本名、別名都可以）', () => {
  const { matchTyped } = global.window.SignupForm;
  const members = [{ name: '李大華', aliases: ['李小明', '阿華'] }, { name: '陳小春', alias: '陳春春' }, { name: '王小春' }];
  const r = (q, list) => { const x = matchTyped(q, list || members); return [x.by, x.list.map((m) => m.name)]; };
  assert.deepEqual(r('小明'), ['given', ['李大華']], '別名沒打姓');
  assert.deepEqual(r('阿華'), ['alias', ['李大華']]);
  assert.deepEqual(r('春春'), ['given', ['陳小春']], '公開查詢的 alias 也可以');
  assert.deepEqual(r('小春'), ['given', ['陳小春', '王小春']], '好幾位都列出來');
  assert.deepEqual(r('小明', members.concat([{ name: '小明' }])), ['name', ['小明']], '完全同名優先');
  assert.deepEqual(r('明'), ['', []], '一個字不猜');
  assert.deepEqual(r(''), ['', []]);
});
