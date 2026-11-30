/**
 * 佛堂填寫連結（2026/11/30）：後台按佛堂產生一個連結，傳給那個佛堂的人幫忙補成員資料（規格「佛堂填寫連結」）。
 *   - 打開 #/fill/<代碼> 不用登入，只看得到那個佛堂（啟用中、不是待確認）的成員。
 *   - 能填：父母、生日、學校、興趣其他、別名、備註、照片；身分沒填的可以選道親、壇辦、未求道（和後台「👨‍👩‍👧」視窗一樣，adminSetFamily_／MemberPhoto.gs 加 scope）。
 *     不能改姓名、佛堂、已經填好的身分，也不能新增、刪除成員。不回傳電話。
 *   - 連結有期限（3／7／14／30 天），後台可以隨時關掉；寫入都記在操作紀錄「（佛堂填寫連結）」。
 *   - 連結存在指令碼屬性 FAMILY_FILL_LINKS：{ 代碼: { temple, until, at, by, saves, closed } }。
 *   - 同一個網路 10 分鐘最多 FAMILY_FILL_LIMIT 次；代碼錯 10 次鎖 10 分鐘。
 */
var FAMILY_FILL_PROP = 'FAMILY_FILL_LINKS';
var FAMILY_FILL_DAYS = [3, 7, 14, 30];
var FAMILY_FILL_LIMIT = 300;
var FAMILY_FILL_VIA = '佛堂填寫連結';

function familyFillLinks_() {
  try { var o = JSON.parse(PropertiesService.getScriptProperties().getProperty(FAMILY_FILL_PROP) || '{}'); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; }
}
function saveFamilyFillLinks_(o) {
  // 過期或關掉超過 30 天的就不留了
  var cut = addDaysStr_(todayString_(), -30);
  Object.keys(o).forEach(function (k) { if (o[k].until < cut) delete o[k]; });
  PropertiesService.getScriptProperties().setProperty(FAMILY_FILL_PROP, JSON.stringify(o));
}

/** 這位成員在不在這個佛堂的填寫名單上 */
function familyFillMember_(m, temple) {
  return !!m && !!m['姓名'] && m['啟用中'] !== '否' && m['待確認'] !== '是' && cleanText_(m['佛堂']) === temple;
}

function familyFillJson_(token, l) {
  var today = todayString_();
  return { token: token, temple: l.temple, until: l.until, at: l.at, by: l.by || '', saves: l.saves || 0, open: !l.closed && l.until >= today, closed: !!l.closed };
}

/** 後台：所有連結（新的在前面） */
function adminFillLinks_() {
  var o = familyFillLinks_();
  return { links: Object.keys(o).map(function (k) { return familyFillJson_(k, o[k]); }).sort(function (a, b) { return a.at < b.at ? 1 : -1; }), temples: templeList_(), days: FAMILY_FILL_DAYS };
}

/** 後台：body = { temple, days } 產生一個連結 */
function adminFillLinkCreate_(body) {
  var temple = cleanText_(body.temple);
  if (!temple || templeList_().indexOf(temple) === -1) throw new ApiError_('VALIDATION', '請選' + SITE.temple);
  var days = Number(body.days) || 14;
  if (FAMILY_FILL_DAYS.indexOf(days) === -1) throw new ApiError_('VALIDATION', '期限只能選 ' + FAMILY_FILL_DAYS.join('、') + ' 天');
  return withSignupLock_(function () {
    var o = familyFillLinks_();
    var token = Utilities.getUuid().replace(/-/g, '');
    o[token] = { temple: temple, until: addDaysStr_(todayString_(), days - 1), at: nowString_(), by: (ADMIN_SESSION_ && ADMIN_SESSION_.account) || '', saves: 0 };
    saveFamilyFillLinks_(o);
    writeDutyLog_('成員', FAMILY_FILL_VIA + '｜產生 ' + temple + '（' + days + ' 天）');
    var res = adminFillLinks_();
    res.token = token;
    return res;
  });
}

/** 後台：body = { link（連結代碼） } 關掉連結（馬上不能用） */
function adminFillLinkClose_(body) {
  return withSignupLock_(function () {
    var o = familyFillLinks_();
    var l = o[String(body.link || '')];
    if (!l) throw new ApiError_('NOT_FOUND', '找不到這個連結');
    l.closed = true;
    saveFamilyFillLinks_(o);
    writeDutyLog_('成員', FAMILY_FILL_VIA + '｜關閉 ' + l.temple);
    return adminFillLinks_();
  });
}

/** 檢查連結（次數限制、代碼、期限）；回傳 { token, link, scope } */
function familyFillCheck_(body) {
  var cache = CacheService.getScriptCache();
  var client = String(body._client || '');
  if (client) {
    var key = 'ff:' + client + ':' + Math.floor(Date.now() / 600000);
    var n = Number(cache.get(key) || 0) + 1;
    cache.put(key, String(n), 660);
    if (n > FAMILY_FILL_LIMIT) throw new ApiError_('BUSY', '操作太頻繁了，請 10 分鐘後再試，感恩您 🙏');
  }
  var failKey = 'fffail:' + (client || '-');
  if (Number(cache.get(failKey) || 0) >= 10) throw new ApiError_('BUSY', '連結錯太多次，請 10 分鐘後再試');
  var token = String(body.token || '').replace(/[^0-9a-f]/gi, '');
  var l = token && familyFillLinks_()[token];
  if (!l) {
    cache.put(failKey, String(Number(cache.get(failKey) || 0) + 1), 600);
    throw new ApiError_('NOT_FOUND', '找不到這個填寫連結，請向管理者再要一次');
  }
  if (l.closed) throw new ApiError_('FORBIDDEN', '這個填寫連結已經關閉了，要再填請向管理者要新的連結');
  if (l.until < todayString_()) throw new ApiError_('FORBIDDEN', '這個填寫連結已經過期了（到 ' + shortDate_(l.until) + '），要再填請向管理者要新的連結');
  return { token: token, link: l, scope: { temple: l.temple, via: FAMILY_FILL_VIA + '・' + l.temple } };
}

/** 填寫頁：那個佛堂的成員（不含電話、成全紀錄） */
function familyFillGet_(body) {
  var c = familyFillCheck_(body);
  var thisYear = Number(todayString_().slice(0, 4));
  var members = readTable_(SHEETS.MEMBERS).filter(function (m) { return familyFillMember_(m, c.link.temple); }).map(function (m) {
    var by = Number(m['出生年']) || 0;
    return { row: m._row, name: m['姓名'], identity: m['身分'] || '', aliases: splitAliases_(m['別名']), parents: splitAliases_(m['父母']),
      birthYear: by || '', birthday: m['生日'] || '', age: by ? thisYear - by : '', school: m['學校'] || '', interest: m['興趣'] || '', note: m['備註'] || '',
      photos: memberPhotos_(m).map(function (p) { return { file: p.f, thumb: p.t || p.f }; }) };
  });
  return { temple: c.link.temple, until: c.link.until, today: todayString_(), members: members, maxPhotos: MEMBER_PHOTO_MAX };
}

function familyFillCount_(token) {
  withSignupLock_(function () {
    var o = familyFillLinks_();
    if (o[token]) { o[token].saves = (o[token].saves || 0) + 1; saveFamilyFillLinks_(o); }
  });
}

/** 填寫頁存檔：body = { token, row, original, parents, birth, school, interest, note, aliases }；回傳新的名單 */
function familyFillSave_(body) {
  var c = familyFillCheck_(body);
  var input = { row: body.row, original: body.original };
  ['parents', 'birth', 'school', 'interest', 'note', 'aliases', 'identity'].forEach(function (k) { if (body[k] !== undefined) input[k] = body[k]; });
  adminSetFamily_(input, c.scope);
  familyFillCount_(c.token);
  return familyFillGet_(body);
}
