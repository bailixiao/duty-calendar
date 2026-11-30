/**
 * 成員照片（2026/11/30）：大頭照、生活照，只有後台看得到（規格「成員照片」）。
 *   - 照片檔案由 Cloudflare 版存（worker/src/app.js 的 adminMemberPhotoUpload：大圖＋縮圖兩個檔案），這裡只記「成員」分頁的「照片」欄。
 *   - 「照片」欄：JSON [{ f: 大圖代號, t: 縮圖代號, at: 時間 }]，第一張＝大頭照；最多 MEMBER_PHOTO_MAX 張。
 *   - 能改成員的帳號（總管理者、道務、教育）才能上傳、刪除、設大頭照。
 */
var MEMBER_PHOTO_MAX = 6;

/** 這位成員的照片（讀不懂就當沒有） */
function memberPhotos_(m) {
  try {
    var a = JSON.parse((m && m['照片']) || '[]');
    return Array.isArray(a) ? a.filter(function (p) { return p && p.f; }) : [];
  } catch (e) { return []; }
}

/** 登入、而且是能改成員的帳號 */
function memberPhotoAuth_(body) {
  var who = requireAdmin_(body);
  if (who.role !== SUPER_ACCOUNT && PEOPLE_EDIT_ROLES.indexOf(who.role) === -1) throw new ApiError_('FORBIDDEN', '這個帳號不能改成員的照片');
  return who;
}

/** 找成員、改照片、寫回去；fn(photos, row) 回傳新的照片陣列。scope＝{ temple, via }：佛堂填寫連結（FamilyFill.gs），只能改那個佛堂的人、只回傳這位的照片 */
function changeMemberPhotos_(body, fn, logText, scope) {
  return withSignupLock_(function () {
    var rows = readTable_(SHEETS.MEMBERS);
    var row = findRowChecked_(rows, body.row, '姓名', body.original, '成員');
    if (scope && !familyFillMember_(row, scope.temple)) throw new ApiError_('FORBIDDEN', '這位不在這個連結的名單上');
    var photos = fn(memberPhotos_(row), row);
    updateRow_(SHEETS.MEMBERS, row, { '照片': photos.length ? JSON.stringify(photos) : '' });
    writeDutyLog_('成員', '照片' + (scope ? '（' + scope.via + '）' : '') + '｜' + row['姓名'] + ' ' + logText);
    SpreadsheetApp.flush();
    invalidateTable_(SHEETS.MEMBERS);
    return scope ? { photos: photos.map(function (p) { return { file: p.f, thumb: p.t || p.f }; }) } : { members: adminMembers_().members };
  });
}

/** 加一張（worker 已經存好檔案）：body = { row, original, file, thumb } */
function adminMemberPhotoAdd_(body, scope) {
  if (!body.file) throw new ApiError_('BAD_REQUEST', '照片沒有傳上來，請再試一次');
  return changeMemberPhotos_(body, function (photos) {
    if (photos.length >= MEMBER_PHOTO_MAX) throw new ApiError_('VALIDATION', '照片最多 ' + MEMBER_PHOTO_MAX + ' 張，請先刪掉不要的');
    return photos.concat([{ f: String(body.file), t: String(body.thumb || ''), at: nowString_() }]);
  }, '新增一張', scope);
}

/** 刪一張：body = { row, original, file }；回傳 { members, files（要刪的檔案代號） } */
function adminMemberPhotoDelete_(body, scope) {
  var files = [];
  var res = changeMemberPhotos_(body, function (photos) {
    var hit = photos.filter(function (p) { return p.f === body.file; })[0];
    if (!hit) throw new ApiError_('NOT_FOUND', '找不到這張照片，可能已經刪掉了');
    files = [hit.f, hit.t].filter(Boolean);
    return photos.filter(function (p) { return p !== hit; });
  }, '刪除一張', scope);
  res.files = files;
  return res;
}

/** 設成大頭照（移到第一張）：body = { row, original, file } */
function adminMemberPhotoCover_(body, scope) {
  return changeMemberPhotos_(body, function (photos) {
    var hit = photos.filter(function (p) { return p.f === body.file; })[0];
    if (!hit) throw new ApiError_('NOT_FOUND', '找不到這張照片，可能已經刪掉了');
    return [hit].concat(photos.filter(function (p) { return p !== hit; }));
  }, '換大頭照', scope);
}
