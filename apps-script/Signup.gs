/**
 * 報名 API。
 * 用 LockService 鎖住「讀取 → 檢查 → 寫入」整段，避免兩人同時搶最後一個名額造成超收。
 * 任何一筆有錯，整批都不寫入。
 */

var MAX_ENTRIES_PER_SIGNUP = 20;
var MAX_DATES_PER_SIGNUP = 31;

/**
 * body = { dutyId, positionId | positionIds: [..]（可兼任的勤務可多個）, dates: ['yyyy-MM-dd'], entries: [{ name, identity, accompany, note, leader, dates? }] }
 * entries[].dates：這個人自己的日期（每個人可以不同）；沒給就用 body.dates
 * leader：勤務有組長職稱時，這次報名的其中一位當組長（一天一位）
 * note：職司表的勤務才收（例：8:00-19:00、代理人），最多 100 字
 */
function signup_(body) {
  var entries = Array.isArray(body.entries) ? body.entries : [];
  // 每個人自己的日期（沒給就用整批的）；dates＝全部人的日期合起來
  var baseDates = uniqueList_(body.dates);
  var entryDates = entries.map(function (e) { var own = uniqueList_(e && e.dates); return own.length ? own : baseDates; });
  var dates = uniqueList_([].concat.apply([], entryDates)).sort();
  if (entries.length > MAX_ENTRIES_PER_SIGNUP) {
    throw new ApiError_('BAD_REQUEST', '一次最多報名 ' + MAX_ENTRIES_PER_SIGNUP + ' 人');
  }
  if (dates.length > MAX_DATES_PER_SIGNUP) {
    throw new ApiError_('BAD_REQUEST', '一次最多選 ' + MAX_DATES_PER_SIGNUP + ' 天');
  }

  // 勤務與了愿項目在報名過程中不會變動，在排隊前先讀，縮短每筆佔用鎖的時間（壓力測試：每筆約 0.9 秒）
  // 成員名單上已登記身分的人，一律以名單為準（報名者不能改，統計才一致）
  entries = withMemberIdentity_(entries).map(function (e, i) { return Object.assign({}, e, { _dates: entryDates[i] }); });
  checkAmbiguous_(entries);
  checkNewcomers_(entries);

  var duty = readTableCached_(SHEETS.DUTIES).filter(function (d) { return d['勤務ID'] === body.dutyId; })[0];
  var positions = duty ? readTableCached_(SHEETS.POSITIONS).filter(function (p) { return p['勤務ID'] === duty['勤務ID']; }) : [];
  // 登記張數的勤務：每位填 1～99 張
  if (duty && duty['登記張數'] === '是') {
    var badTickets = entries.filter(function (e) { return e.tickets !== undefined && e.tickets !== '' && !/^\d{1,2}$/.test(String(e.tickets).trim()) || String(e.tickets).trim() === '0'; });
    if (badTickets.length) throw new ApiError_('BAD_REQUEST', '張數請填 1～99：「' + badTickets.map(function (e) { return normalizeName_(e.name); }).join('、') + '」');
  }
  // 報名選佛堂的勤務：每位都要有佛堂
  if (duty && duty['報名選佛堂'] === '是') {
    var noTemple = entries.filter(function (e) { return !e.temple; }).map(function (e) { return normalizeName_(e.name); });
    if (noTemple.length) throw new ApiError_('BAD_REQUEST', '這個勤務報名要選佛堂：「' + noTemple.join('、') + '」還沒選佛堂');
  }

  // 同時報名的人多時要排隊；最多等 30 秒，等不到就回 BUSY（確定沒寫入，前端會自動重試）
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    throw new ApiError_('BUSY', '目前報名的人較多，請稍後再試一次');
  }
  try {
    var signups = duty ? readTable_(SHEETS.SIGNUPS).filter(function (s) { return s['勤務ID'] === duty['勤務ID']; }) : [];

    // 登記張數的勤務（園遊券）：同一人同一天已經登記過，就把張數加上去，不算重複報名（2026/11/3）
    var accumulate = [];
    if (duty && duty['登記張數'] === '是') {
      var today = todayString_();
      var closed = function (date) { return date <= today || (duty['報名截止日'] && today > duty['報名截止日']); };
      entries = entries.filter(function (e) {
        if (e.accompany) return true;
        var rest = e._dates.filter(function (date) {
          if (closed(date)) return true; // 截止、當天以後照原本的規則擋
          var had = signups.filter(function (x) { return x['日期'] === date && x['狀態'] !== '已取消' && x['陪同'] !== '是' && !earlierBatch_(duty, x, today) && samePerson_(x['姓名'], x['佛堂'], e.name, e.temple); })[0]; // 分批：只加到這一批的那行
          if (!had) return true;
          accumulate.push({ row: had, add: ticketCount_(e.tickets), name: normalizeName_(e.name) });
          return false;
        });
        e._dates = rest;
        return rest.length > 0;
      });
    }

    // 每個名字可以各自選了愿項目（entry.positionIds），沒選的用整批的 positionIds／positionId。
    // 可兼任的勤務每人可以報好幾項；其他勤務每人只能一項（不同人可以不同項）。
    var defaults = uniqueList_(Array.isArray(body.positionIds) && body.positionIds.length ? body.positionIds : [body.positionId]);
    var multi = !!(duty && duty['可兼任'] === '是');
    var entryPids = entries.map(function (e) {
      return uniqueList_(e && Array.isArray(e.positionIds) && e.positionIds.length ? e.positionIds : defaults);
    });
    if (entryPids.some(function (p) { return p.length > 1; }) && !multi) {
      throw new ApiError_('BAD_REQUEST', '這個勤務一次只能報一個了愿項目');
    }
    // 依勤務裡的項目順序處理；每個項目只檢查報這一項的人
    var positionIds = positions.map(function (p) { return p['了愿項目ID']; })
      .filter(function (id) { return entryPids.some(function (p) { return p.indexOf(id) !== -1; }); });
    entryPids.forEach(function (p) { p.forEach(function (id) { if (positionIds.indexOf(id) === -1) positionIds.push(id); }); });
    var now = nowString_();
    var signupRows = [];
    var logRows = [];
    var created = [];
    var errors = [];
    positionIds.forEach(function (pid) {
      var position = positions.filter(function (p) { return p['了愿項目ID'] === pid; })[0];
     dates.forEach(function (date) {
      // 報這個項目、而且這天有選的人（每個人的日期可以不同）
      var group = entries.filter(function (e, i) { return entryPids[i].indexOf(pid) !== -1 && e._dates.indexOf(date) !== -1; });
      if (!group.length) return;
      // 前面幾個項目、日期這次要新增的也算進去（名額、重複檢查才正確）
      var errs = validateSignup_({
        duty: duty,
        positions: positions,
        signups: signups.concat(signupRows),
        positionId: pid,
        dates: [date],
        entries: group,
        today: todayString_()
      });
      if (positionIds.length > 1 && position) {
        errs.forEach(function (e) { e.message = '「' + position['了愿項目名稱'] + '」' + e.message; });
      }
      errors = errors.concat(errs);
      if (errs.length || !position) return;

      [date].forEach(function (date) {
        group.forEach(function (e) {
          var name = normalizeName_(e.name);
          var accompany = !!e.accompany && dutyCategory_(duty) === '勤務'; // 道務、教育沒有陪同
          var id = newId_('S');
          var row = {
            '報名ID': id,
            '勤務ID': duty['勤務ID'],
            '日期': date,
            '了愿項目ID': position['了愿項目ID'],
            '姓名': name,
            '身分': e.identity,
            '佛堂': e.temple || '',
            '陪同': accompany ? '是' : '否',
            '出席': '出席',
            '狀態': '有效',
            '建立時間': now,
            '更新時間': now
          };
          if (duty['登記張數'] === '是') row['張數'] = String(ticketCount_(e.tickets));
          if (duty['版面'] === '職司表' && e.note) row['註記'] = cleanText_(e.note).replace(/[\r\n]+/g, ' ').slice(0, 100);
          signupRows.push(row);
          logRows.push({
            '時間': now,
            '動作': '報名',
            '報名ID': id,
            '內容摘要': [name + '（' + e.identity + (accompany ? '・陪同' : '') + '）', date, duty['名稱'], position['了愿項目名稱']].join('｜'),
            '還原用的前一版資料': ''
          });
          created.push({ id: id, date: date, name: name, identity: e.identity, accompany: accompany, positionId: position['了愿項目ID'], tickets: Number(row['張數']) || 0 });
        });
      });
     });
    });
    // 組長：一次只能一位、那天已經有組長就擋；標在這個人那天的第一筆
    var leaders = entries.filter(function (e) { return e && e.leader; });
    if (leaders.length) {
      var title = duty['組長職稱'] || '';
      if (!title) errors.push({ message: '這個勤務不需要選組長' });
      else if (leaders.length > 1) errors.push({ message: title + '只要一位，請只選一位' });
      else if (leaders[0].accompany) errors.push({ message: '陪同的人不能當' + title });
      else {
        var lname = normalizeName_(leaders[0].name);
        leaders[0]._dates.forEach(function (date) {
          var has = signups.filter(function (s) { return s['日期'] === date && s['狀態'] !== '已取消' && s['組長'] === '是'; })[0];
          if (has) { errors.push({ message: Fmt_shortDate_(date) + '已經有' + title + '（' + has['姓名'] + '）了' }); return; }
          var first = signupRows.filter(function (r) { return r['日期'] === date && r['姓名'] === lname; })[0];
          if (first) {
            first['組長'] = '是';
            created.forEach(function (c) { if (c.id === first['報名ID']) c.leader = true; });
          }
        });
      }
    }
    if (errors.length) {
      throw new ApiError_('VALIDATION', '報名沒有完成，請看下面的說明', errors);
    }

    var added = accumulate.map(function (a) {
      var before = rowSnapshot_(SHEETS.SIGNUPS, a.row);
      var total = Math.min(TICKET_TOTAL_MAX, (Number(a.row['張數']) || 1) + a.add);
      updateRow_(SHEETS.SIGNUPS, a.row, { '張數': String(total), '更新時間': now });
      a.row['張數'] = String(total);
      logRows.push({
        '時間': now,
        '動作': '加張數',
        '報名ID': a.row['報名ID'],
        '內容摘要': [normalizeName_(a.row['姓名']), a.row['日期'], duty['名稱'], '加 ' + a.add + ' 張，共 ' + total + ' 張'].join('｜'),
        '還原用的前一版資料': JSON.stringify(before)
      });
      return { id: a.row['報名ID'], date: a.row['日期'], name: normalizeName_(a.row['姓名']), added: a.add, tickets: total };
    });

    appendRows_(SHEETS.SIGNUPS, signupRows);
    appendRows_(SHEETS.LOGS, logRows);
    addPendingMembers_(signupRows, duty['名稱'], birthsOf_(entries));
    SpreadsheetApp.flush();
    invalidateTable_(SHEETS.SIGNUPS);

    var all = signups.concat(signupRows);
    // 和勤務詳情的名單同樣的欄位（別名、佛堂、註記⋯），畫面直接加進名單
    var nicks = memberNickMap_();
    created.forEach(function (c) {
      var row = signupRows.filter(function (r) { return r['報名ID'] === c.id; })[0];
      if (row) Object.assign(c, signupJson_(duty, row, nicks));
    });
    return {
      created: created,
      added: added, // 登記張數：加到原本報名上的（{ id, date, name, added, tickets＝加完的總張數 }）
      days: daysStatus_(duty, positions, all.filter(function (s) { return s['狀態'] !== '已取消'; }), dates)
    };
  } finally {
    lock.releaseLock();
  }
}

/** 'yyyy-MM-dd' → 'M/D'（錯誤訊息用） */
function Fmt_shortDate_(date) {
  return Number(date.slice(5, 7)) + '/' + Number(date.slice(8, 10));
}

function uniqueList_(list) {
  var seen = {};
  return (Array.isArray(list) ? list : []).map(String).filter(function (x) {
    if (seen[x]) return false;
    seen[x] = true;
    return true;
  });
}

var TICKET_TOTAL_MAX = 999; // 同一人同一天累計最多幾張

/** 登記的張數：1～99，沒填算 1 張 */
function ticketCount_(v) {
  var n = Number(String(v === undefined || v === null ? '' : v).trim());
  return n >= 1 && n <= 99 && Math.floor(n) === n ? n : 1;
}

/** 報名的每個名字：成員名單（啟用中）上完全同名且有登記身分的，身分改用名單上的 */
function withMemberIdentity_(entries) {
  // 名字 → 名單上的人（同名可能好幾位，用佛堂分）
  var map = {};
  readTableCached_(SHEETS.MEMBERS).forEach(function (m) {
    if (m['啟用中'] === '否' || m['待確認'] === '是' || !m['姓名']) return;
    var n = normalizeName_(m['姓名']);
    (map[n] = map[n] || []).push(m);
  });
  var alias = memberAliasMap_();
  return entries.map(function (e) {
    // 打的是別名（而且不是別人的本名）：換成主要名字
    var typed = normalizeName_(e && e.name);
    if (!map[typed] && alias[typed]) e = Object.assign({}, e, { name: alias[typed].name, temple: (e && e.temple) || alias[typed].temple });
    var list = map[normalizeName_(e && e.name)] || [];
    var temple = cleanText_((e && e.temple) || '');
    var m = temple ? list.filter(function (x) { return x['佛堂'] === temple; })[0] : list.length === 1 ? list[0] : null;
    var out = Object.assign({}, e, { temple: temple || (m ? m['佛堂'] || '' : '') });
    if (m && OPTIONS.identity.indexOf(m['身分']) !== -1) out.identity = m['身分'];
    // 名單上有好幾位同名、又沒說是哪個佛堂的：標記起來，由呼叫的地方擋下
    if (!temple && list.length > 1) out.ambiguous = list.map(function (x) { return x['佛堂'] || '未填佛堂'; });
    return out;
  });
}

/**
 * 新朋友（名字不在成員名單上，含待確認、別名，2026/11/23）：一定要選佛堂（沒有就選「沒有」＝noTemple）、填生日（可以只填出生年）。
 * 少了就回 NEWCOMER，details＝[{ name, message }]，最後一筆 { temples }（佛堂清單，前端跳視窗問）。
 */
function checkNewcomers_(entries) {
  if (PropertiesService.getScriptProperties().getProperty('NEWCOMER_INFO') === '0') return; // 指令碼屬性 NEWCOMER_INFO=0 可以關掉（測試用）
  var known = {};
  readTableCached_(SHEETS.MEMBERS).forEach(function (m) {
    if (!m['姓名']) return;
    known[normalizeName_(m['姓名'])] = true;
    splitAliases_(m['別名']).forEach(function (a) { known[a] = true; });
  });
  var bad = entries.filter(function (e) {
    var n = normalizeName_(e && e.name);
    if (!n || known[n]) return false;
    var b = birthInput_(e.birth);
    return !(e.temple || e.noTemple) || !b || !b.year;
  });
  if (!bad.length) return;
  throw new ApiError_('NEWCOMER', '新朋友請選佛堂、填生日（可以只填出生年）', bad.map(function (e) {
    var b = birthInput_(e.birth);
    return { name: normalizeName_(e.name), message: '「' + normalizeName_(e.name) + '」' + [!(e.temple || e.noTemple) ? '還沒選佛堂（沒有就選「沒有」）' : '', !b || !b.year ? (e.birth ? '生日看不懂（例：1965/3/7、民國54/3/7，或只填 1965）' : '還沒填生日（可以只填出生年）') : ''].filter(Boolean).join('、') };
  }).concat([{ temples: templeList_() }]));
}
/** 報名的人 → 生日（給新名字自動加入成員用） */
function birthsOf_(entries) {
  var out = {};
  entries.forEach(function (e) { if (e && e.birth) out[normalizeName_(e.name)] = e.birth; });
  return out;
}

/** 有同名又沒選佛堂的：擋下並說明 */
function checkAmbiguous_(entries) {
  var bad = entries.filter(function (e) { return e.ambiguous; });
  if (bad.length) throw new ApiError_('VALIDATION', '名單上有同名的人，請選是哪一位', bad.map(function (e) {
    return { name: normalizeName_(e.name), message: '名單上有 ' + e.ambiguous.length + ' 位「' + normalizeName_(e.name) + '」（' + e.ambiguous.join('、') + '），請從名字提示點選是哪個佛堂的' };
  }));
}

/** 別名 → { name: 主要名字, temple }（啟用中、非待確認的成員） */
function memberAliasMap_() {
  var out = {};
  readTableCached_(SHEETS.MEMBERS).forEach(function (m) {
    if (!m['姓名'] || m['啟用中'] === '否' || m['待確認'] === '是' || !m['別名']) return;
    splitAliases_(m['別名']).forEach(function (a) { out[a] = { name: normalizeName_(m['姓名']), temple: m['佛堂'] || '' }; });
  });
  return out;
}

function splitAliases_(text) {
  return String(text || '').split(/[、，,\s]+/).map(function (x) { return normalizeName_(x); }).filter(Boolean);
}

/** 名字如果是某人的別名，換成主要名字（查我的報名、手機提醒的「我是誰」用） */
function canonicalName_(name) {
  var n = normalizeName_(name);
  var isMember = readTableCached_(SHEETS.MEMBERS).some(function (m) { return normalizeName_(m['姓名']) === n; });
  if (isMember) return n;
  var a = memberAliasMap_()[n];
  return a ? a.name : n;
}
