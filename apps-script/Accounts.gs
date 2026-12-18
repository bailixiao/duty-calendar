/**
 * 管理後台的帳號與權限（規格第 2、8 節）。
 *   角色：總管理者（全部，含帳號管理）、勤務／道務／教育（只管自己類別的勤務）、唯讀（全部都能看、都不能改）。
 *   - 總管理者沿用原本的管理密碼（Script Properties 的 ADMIN_PASSWORD），帳號欄可留空或填「總管理者」。
 *   - 其他帳號存在「帳號」分頁：密碼只存加密後的雜湊與鹽，不存原文；此分頁不會同步到 Google 試算表。
 *   - 權限一律由伺服器檢查（adminAuthorize_），畫面只是把用不到的按鈕藏起來。
 *   - 每個帳號各自只能一台裝置登入。
 */

var ROLES = ['總管理者', '勤務', '道務', '教育', '唯讀', '場管']; // 場管＝區中心場管：只審核場地借用
var CATEGORIES = ['勤務', '道務', '教育'];
var SUPER_ACCOUNT = '總管理者';
var PASSWORD_MIN = 8;

/** 太簡單的密碼：全部同一個字、連號、常見的 */
function weakPassword_(p) {
  var s = String(p || '').toLowerCase();
  if (/^(.)\1+$/.test(s)) return true;
  if ('0123456789012345678901234567890'.indexOf(s) !== -1 || '9876543210987654321098765432109'.indexOf(s) !== -1) return true;
  if ('abcdefghijklmnopqrstuvwxyz'.indexOf(s) !== -1) return true;
  return ['password', 'password1', 'qwerty123', 'qwertyui', 'iloveyou', 'admin123', 'aa123456', 'a1234567', '11223344', '88888888', '00000000'].indexOf(s) !== -1;
}

/**
 * 一次幫每個佛堂開帳號時擋掉太好猜的密碼（2026/12/18）：帳號名稱公開列在登入選單，這些帳號又看得到全區成員資料。
 * 回傳說明文字；可以用就回傳空字串。單獨新增、改密碼仍不擋（2026/11/16 總管理者決定）。
 */
function batchPasswordProblem_(password, account) {
  var p = String(password || '');
  if (!p) return '沒有密碼';
  if (p.length < 6) return '密碼至少要 6 個字';
  if (p.length > 100) return '密碼太長了';
  var kinds = {};
  p.split('').forEach(function (c) { kinds[c] = true; });
  if (p === account || Object.keys(kinds).length < 4 || weakPassword_(p)) return '密碼太好猜了（例如 111111、123456、佛堂名稱），請換一組';
  return '';
}

/** 目前這次請求的登入者（{ account, role }）；操作紀錄記下是誰做的 */
var ADMIN_SESSION_ = null;

function hashPassword_(password, salt) {
  var h = String(salt) + '|' + String(password);
  for (var i = 0; i < 500; i++) {
    h = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h + '|' + salt)
      .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
  }
  return h;
}

function dutyCategory_(duty) {
  var c = duty && duty['類別'];
  return CATEGORIES.indexOf(c) !== -1 ? c : '勤務';
}

function accountRows_() {
  return readTable_(SHEETS.ACCOUNTS);
}

/** 操作紀錄後面加的註記：總管理者「（管理者）」，其他帳號「（帳號名稱）」 */
function adminTag_() {
  if (!ADMIN_SESSION_ || ADMIN_SESSION_.role === SUPER_ACCOUNT) return '（管理者）';
  return '（' + ADMIN_SESSION_.account + '）';
}

/** 登入：回傳 { account, role } 或丟出錯誤（連錯 10 次鎖 10 分鐘） */
function checkLogin_(account, password) {
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('admin-fails') || 0);
  if (fails >= ADMIN_MAX_FAILS) throw new ApiError_('LOCKED', '密碼錯誤太多次，請 10 分鐘後再試');
  var name = String(account || '').trim();
  var ok = null;
  if (!name || name === SUPER_ACCOUNT) {
    var pw = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD');
    if (!pw) throw new ApiError_('CONFIG', '尚未設定管理密碼，請依部署說明在「指令碼屬性」設定 ADMIN_PASSWORD');
    if (String(password || '') === pw) ok = { account: SUPER_ACCOUNT, role: SUPER_ACCOUNT };
  } else {
    var row = accountRows_().filter(function (r) { return r['帳號'] === name && r['啟用'] !== '否'; })[0];
    if (row && hashPassword_(password, row['鹽']) === row['密碼雜湊'] && ROLES.indexOf(row['角色']) !== -1) {
      ok = { account: name, role: row['角色'], row: row };
    }
  }
  if (!ok) {
    cache.put('admin-fails', String(fails + 1), ADMIN_LOCK_SEC);
    throw new ApiError_('UNAUTHORIZED', name && name !== SUPER_ACCOUNT ? '帳號或密碼不正確' : '密碼不正確');
  }
  cache.remove('admin-fails');
  if (ok.row) updateRow_(SHEETS.ACCOUNTS, ok.row, { '最後登入': nowString_() });
  return { account: ok.account, role: ok.role };
}

function currentTokenKey_(account) {
  return account === SUPER_ACCOUNT ? 'ADMIN_CURRENT_TOKEN' : 'ADMIN_CURRENT_TOKEN:' + account;
}

// ---------- 權限 ----------

// 所有角色都能用的讀取
var ADMIN_READ_ACTIONS = ['adminPing', 'adminLogout', 'adminMe', 'adminRecent', 'adminDuty', 'adminLogs', 'adminDay', 'adminRoster',
  'adminDutyList', 'adminDutyForEdit', 'adminStats', 'adminMembers', 'adminGroups', 'adminGoals', 'adminVenue', 'adminVenueStats', 'adminPushList', 'adminFaq', 'adminRepairs', 'adminRecentSignups', 'adminSignupDigestWatch', 'adminNoticeTail', 'adminHqInbox', 'adminHqWatch', 'adminEduCareList', 'adminAttendPending', 'adminTodo', 'adminSiteReportList'];
// 依勤務類別判斷的寫入（勤務／道務／教育帳號只能動自己類別）
var ADMIN_CATEGORY_ACTIONS = ['adminCancel', 'adminReschedule', 'adminRestore', 'adminCreateDuties', 'adminUpdateDuty',
  'adminDeleteDuty', 'adminSetAttendance', 'adminAddAttendee', 'adminDraftFromImages', 'adminUpdateStatsSheet', 'adminSetTeachers', 'adminSaveGoals', 'adminVenueDecide', 'adminVenueEdit', 'adminVenueConvert', 'adminGridMove', 'adminGridNote', 'adminPushSave', 'adminPushDelete', 'adminAutoPushSave', 'adminRollcallLink', 'adminReportLink', 'adminImportAttendance', 'adminSetMemberExtra', 'adminSplitSignup', 'adminMoveSignups', 'adminSetPinned', 'adminChangePosition', 'adminAdjustPositions', 'adminHqSeen', 'adminHqPublish', 'adminHqPublishMany', 'adminHqDecline', 'adminHqTakeDown', 'adminHqReplySeen', 'adminEduCare', 'adminEduCareClaim', 'adminStatsGroupsSave', 'adminAttendOk'];

// 成員、分組的編輯動作，與可以編輯的帳號（總管理者另外全部可以）
var PEOPLE_EDIT_ACTIONS = ['adminSaveMember', 'adminDeleteMember', 'adminMemberCandidates', 'adminAddMembers', 'adminMergeNames', 'adminClearCandidates',
  'adminConfirmMembers', 'adminMergePendingMember', 'adminSaveGroup', 'adminDeleteGroup', 'adminMergeMembers', 'adminImportMembers', 'adminSameNameSignups', 'adminAssignSignupTemple', 'adminMergeTemple', 'adminSetFamily', 'adminAssignGroups', 'adminDupIgnore', 'adminFillLinks', 'adminFillLinkCreate', 'adminFillLinkClose'];
var PEOPLE_EDIT_ROLES = ['道務', '教育'];

function findDutyById_(id) {
  return findById_(readTableCached_(SHEETS.DUTIES), '勤務ID', id) || null;
}

function dutyOfSignup_(signupId) {
  var s = readTable_(SHEETS.SIGNUPS).filter(function (r) { return r['報名ID'] === signupId; })[0];
  return s ? findDutyById_(s['勤務ID']) : null;
}

/** 這個請求會動到的勤務（找不到回傳 null，交給原本的函式回錯誤） */
function targetDuties_(body) {
  switch (body.action) {
    case 'adminCancel': case 'adminReschedule': case 'adminChangePosition': case 'adminAdjustPositions': case 'adminSetAttendance': case 'adminRestore': case 'adminGridMove': case 'adminGridNote':
      return [dutyOfSignup_(body.signupId)];
    case 'adminMoveSignups': // 兩邊的勤務都要是自己類別的
      return [dutyOfSignup_((body.ids || [])[0]), findDutyById_(body.to)];
    case 'adminAddAttendee':
      return [findDutyById_(body.dutyId)];
    case 'adminUpdateDuty': // 同名勤務一次改：一起改的那些也要檢查
      return [findDutyById_(body.id)].concat((body.alsoIds || []).map(findDutyById_));
    case 'adminSetTeachers':
      return (body.items || []).map(function (it) { return findDutyById_(it.id); });
    case 'adminDeleteDuty': // 同名一起刪：一起刪的那些也要檢查
      return [findDutyById_(body.id)].concat((body.alsoIds || []).map(findDutyById_));
    case 'adminAttendOk':
      return (body.items || []).map(function (it) { return findDutyById_(it && it.dutyId); });
    case 'adminRollcallLink': case 'adminReportLink':
      return [findDutyById_(body.dutyId)];
    case 'adminImportAttendance': // 新增的場次在 adminImportAttendance_ 裡固定成帳號的類別
      return (body.sessions || []).filter(function (s) { return s && s.dutyId; }).map(function (s) { return findDutyById_(s.dutyId); });
    case 'adminDuty': case 'adminDutyForEdit': case 'adminSetPinned':
      return [findDutyById_(body.id)];
    default:
      return [];
  }
}

/** 檢查權限；勤務／道務／教育帳號新增、修改勤務時，類別固定成自己的類別 */
function adminAuthorize_(session, body) {
  var role = session.role;
  var action = body.action;
  if (role === SUPER_ACCOUNT || action === 'adminChangeMyPassword') return; // 改自己的密碼：每個帳號都可以
  var denied = function () { throw new ApiError_('FORBIDDEN', '這個帳號沒有權限做這件事'); };
  // 區中心場管：只看、只審核場地借用
  if (role === '場管') {
    if (['adminPing', 'adminLogout', 'adminMe', 'adminVenue', 'adminVenueDecide', 'adminVenueEdit', 'adminVenueConvert', 'adminVenueChangeDecide', 'adminVenueStats', 'adminVenueWatch', 'adminFaq', 'adminRepairs', 'adminRepairUpdate'].indexOf(action) === -1) denied();
    return;
  }
  // 唯讀不看操作紀錄、名單（有個資與聯絡細節）、勤務管理
  if (role === '唯讀' && ['adminLogs', 'adminDay', 'adminRoster', 'adminDutyList', 'adminDutyForEdit', 'adminRecentSignups', 'adminSignupDigestWatch'].indexOf(action) !== -1) denied();
  // 操作紀錄、舊的單日名單只給總管理者（「名單」分頁的 adminRoster 勤務／道務／教育帳號也能用，只看自己類別）
  if (['adminLogs', 'adminDay'].indexOf(action) !== -1) denied();
  // 各佛堂道務目標：總管理者、道務、唯讀看得到；只有總管理者、道務能改
  if (action === 'adminGoals' && (role === '勤務' || role === '教育')) denied();
  if (action === 'adminSaveGoals' && role !== '道務') denied();
  // 場地借用：總管理者、場管審核；其他帳號只能看
  if (['adminVenueDecide', 'adminVenueEdit', 'adminVenueConvert', 'adminVenueChangeDecide', 'adminVenueWatch', 'adminRepairUpdate'].indexOf(action) !== -1) denied();
  // 後台推播：總管理者、勤務、道務、教育（類別帳號只看、只改自己類別，在 PushMore.gs 檢查）
  if (/^adminPush/.test(action) && PUSH_PLAN_ROLES.indexOf(role) === -1) denied();
  if (ADMIN_READ_ACTIONS.indexOf(action) !== -1) {
    if (CATEGORIES.indexOf(role) !== -1 && (action === 'adminDuty' || action === 'adminDutyForEdit')) {
      var d = targetDuties_(body)[0];
      if (d && dutyCategory_(d) !== role) throw new ApiError_('FORBIDDEN', '這是「' + dutyCategory_(d) + '」的勤務，這個帳號不能查看');
    }
    return;
  }
  // 成員、分組：總管理者、道務、教育帳號可以編輯（2026/10/6）
  if (PEOPLE_EDIT_ACTIONS.indexOf(action) !== -1) {
    if (PEOPLE_EDIT_ROLES.indexOf(role) !== -1) return;
    denied();
  }
  if (role === '唯讀' || CATEGORIES.indexOf(role) === -1) denied();
  if (ADMIN_CATEGORY_ACTIONS.indexOf(action) === -1) denied(); // 匯入歷史、帳號：只有總管理者
  targetDuties_(body).forEach(function (d) {
    if (d && dutyCategory_(d) !== role) throw new ApiError_('FORBIDDEN', '這是「' + dutyCategory_(d) + '」的勤務，這個帳號不能修改');
  });
  if (action === 'adminCreateDuties') (body.duties || []).forEach(function (d) { if (d) d.category = role; });
  if (action === 'adminUpdateDuty' && body.duty) body.duty.category = role;
}

/** 讀取結果依帳號類別過濾（勤務／道務／教育帳號只看到自己類別） */
function adminScope_(session, action, result) {
  var role = session.role;
  if (CATEGORIES.indexOf(role) === -1 || !result) return result;
  var mine = function (d) { return (d.category || '勤務') === role; };
  if ((action === 'adminRecent' || action === 'adminDutyList' || action === 'adminDay') && Array.isArray(result.duties)) {
    result.duties = result.duties.filter(mine);
  }
  if (action === 'adminRoster' && Array.isArray(result.days)) {
    result.days = result.days.map(function (day) { return { date: day.date, duties: day.duties.filter(mine) }; })
      .filter(function (day) { return day.duties.length; });
  }
  if (action === 'adminStats' && Array.isArray(result.events)) result.events = result.events.filter(mine);
  if (action === 'adminRecentSignups' && Array.isArray(result.items)) result.items = result.items.filter(mine);
  if (action === 'adminStats' && Array.isArray(result.eduSessions)) result.eduSessions = result.eduSessions.filter(mine);
  if (action === 'adminDutyForEdit' && Array.isArray(result.siblings)) result.siblings = result.siblings.filter(mine);
  return result;
}

/** 帳號依角色排序：勤務、道務、教育、唯讀；同角色照建立順序 */
function sortedAccountRows_() {
  return accountRows_().filter(function (r) { return r['帳號']; })
    .map(function (r, i) { return { r: r, i: i }; })
    .sort(function (a, b) { return (ROLES.indexOf(a.r['角色']) - ROLES.indexOf(b.r['角色'])) || (a.i - b.i); })
    .map(function (x) { return x.r; });
}

/** 登入畫面的帳號下拉選單：總管理者＋啟用中的帳號名稱（不含角色、密碼） */
function loginAccounts_() {
  return {
    accounts: [SUPER_ACCOUNT].concat(sortedAccountRows_().filter(function (r) { return r['啟用'] !== '否'; })
      .map(function (r) { return r['帳號']; }))
  };
}

/**
 * 改自己的密碼（2026/11/19）：每個帳號都能改，要輸入舊密碼。總管理者改的是 ADMIN_PASSWORD。
 * 教全區在 Cloudflare 改了以後，Google 端的 ADMIN_PASSWORD 由下一次同步（每 10 分鐘）自動換成新的（worker/src/app.js 的 syncExport）。
 * 這台裝置繼續登入；每個帳號本來就只有一台裝置能登入，所以不用另外讓別台登出。
 */
function adminChangeMyPassword_(body) {
  var oldPw = String(body.oldPassword || '');
  var newPw = String(body.newPassword || '');
  if (!newPw.trim()) throw new ApiError_('VALIDATION', '請輸入新密碼');
  if (newPw.length > 100) throw new ApiError_('VALIDATION', '密碼太長了');
  if (newPw === oldPw) throw new ApiError_('VALIDATION', '新密碼和舊密碼一樣');
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('admin-fails') || 0);
  if (fails >= ADMIN_MAX_FAILS) throw new ApiError_('LOCKED', '密碼錯誤太多次，請 10 分鐘後再試');
  var wrong = function () {
    cache.put('admin-fails', String(fails + 1), ADMIN_LOCK_SEC);
    throw new ApiError_('VALIDATION', '舊密碼不正確');
  };
  var props = PropertiesService.getScriptProperties();
  if (ADMIN_SESSION_.role === SUPER_ACCOUNT) {
    if (oldPw !== props.getProperty('ADMIN_PASSWORD')) wrong();
    props.setProperty('ADMIN_PASSWORD', newPw);
    return {};
  }
  return withSignupLock_(function () {
    var row = accountRows_().filter(function (r) { return r['帳號'] === ADMIN_SESSION_.account; })[0];
    if (!row) throw new ApiError_('NOT_FOUND', '找不到這個帳號，請重新登入');
    if (hashPassword_(oldPw, row['鹽']) !== row['密碼雜湊']) wrong();
    var salt = Utilities.getUuid().replace(/-/g, '');
    updateRow_(SHEETS.ACCOUNTS, row, { '鹽': salt, '密碼雜湊': hashPassword_(newPw, salt) });
    SpreadsheetApp.flush();
    invalidateTable_(SHEETS.ACCOUNTS);
    return {};
  });
}

// ---------- 帳號管理（只有總管理者） ----------

function accountToJson_(r) {
  return { account: r['帳號'], name: r['名稱'], role: r['角色'], active: r['啟用'] !== '否', createdAt: r['建立時間'], lastLogin: r['最後登入'] };
}

function adminAccounts_() {
  return { accounts: sortedAccountRows_().map(accountToJson_), roles: ROLES.slice(1), temples: templeList_() }; // temples：一次幫每個佛堂開帳號用
}

/** body.account = { account, name, role, active, password（新帳號必填；舊帳號留空表示不改）, original（修改時原本的帳號） } */
function adminSaveAccount_(body) {
  var a = body.account || {};
  var account = String(a.account || '').trim();
  var errors = [];
  if (!account) errors.push('請填帳號');
  if (account === SUPER_ACCOUNT) errors.push('「總管理者」是保留的名稱，請換一個');
  if (account && !/^[^\s]{2,20}$/.test(account)) errors.push('帳號要 2～20 個字，不能有空白');
  if (ROLES.indexOf(a.role) <= 0) errors.push('請選角色（勤務、道務、教育、唯讀或場管）');
  var password = String(a.password || '');
  // 2026/11/16 起密碼不限長度、不擋簡單的（總管理者決定）；新帳號仍要有密碼（下面檢查）
  return withSignupLock_(function () {
    var rows = accountRows_();
    var original = String(a.original || '');
    var row = original ? rows.filter(function (r) { return r['帳號'] === original; })[0] : null;
    if (original && !row) errors.push('找不到原本的帳號，請重新整理');
    if (!original && !password) errors.push('新帳號要設定密碼');
    if (rows.some(function (r) { return r['帳號'] === account && r !== row; })) errors.push('「' + account + '」這個帳號已經有了');
    if (errors.length) throw new ApiError_('VALIDATION', errors.join('；'));
    var changes = { '帳號': account, '名稱': String(a.name || '').trim(), '角色': a.role, '啟用': a.active === false ? '否' : '是' };
    if (password) {
      var salt = Utilities.getUuid().replace(/-/g, '');
      changes['鹽'] = salt;
      changes['密碼雜湊'] = hashPassword_(password, salt);
    }
    if (row) updateRow_(SHEETS.ACCOUNTS, row, changes);
    else appendRows_(SHEETS.ACCOUNTS, [Object.assign({ '建立時間': nowString_(), '最後登入': '' }, changes)]);
    // 改了密碼、停用、改名或改角色：讓那個帳號現有的登入失效，重新登入
    if (row && (password || changes['啟用'] === '否' || original !== account || row['角色'] !== a.role)) {
      PropertiesService.getScriptProperties().setProperty(currentTokenKey_(original), 'revoked-' + Utilities.getUuid());
    }
    SpreadsheetApp.flush();
    invalidateTable_(SHEETS.ACCOUNTS);
    return adminAccounts_();
  });
}

/**
 * 一次幫好幾個佛堂各開一個唯讀帳號（2026/12/18）：body.accounts = [{ account, name, password }]。
 * 密碼由總管理者訂一組共用，或在畫面上自動產生（伺服器只存雜湊、不回傳）；太好猜的不收（batchPasswordProblem_）。有一個不對就全部不建，不會只建一半；角色固定唯讀，要改再到那個帳號改。
 */
var ACCOUNTS_BATCH_MAX = 60;
function adminSaveAccounts_(body) {
  var list = (Array.isArray(body.accounts) ? body.accounts : []).map(function (a) {
    return { account: String((a && a.account) || '').trim(), name: String((a && a.name) || '').trim(), password: String((a && a.password) || '') };
  });
  if (!list.length) throw new ApiError_('VALIDATION', '請至少勾一個佛堂');
  if (list.length > ACCOUNTS_BATCH_MAX) throw new ApiError_('VALIDATION', '一次最多 ' + ACCOUNTS_BATCH_MAX + ' 個');
  return withSignupLock_(function () {
    var used = {};
    accountRows_().forEach(function (r) { used[r['帳號']] = true; });
    var errors = [];
    list.forEach(function (a) {
      if (a.account === SUPER_ACCOUNT || !/^[^\s]{2,20}$/.test(a.account)) errors.push('「' + a.account + '」不能當帳號（要 2～20 個字，不能有空白）');
      else if (used[a.account]) errors.push('「' + a.account + '」這個帳號已經有了');
      var problem = batchPasswordProblem_(a.password, a.account);
      if (problem && errors.indexOf(problem) === -1) errors.push(problem); // 共用一組時每個佛堂都一樣，只說一次
      used[a.account] = true;
    });
    if (errors.length) throw new ApiError_('VALIDATION', errors.join('；'));
    var now = nowString_();
    appendRows_(SHEETS.ACCOUNTS, list.map(function (a) {
      var salt = Utilities.getUuid().replace(/-/g, '');
      return { '帳號': a.account, '名稱': a.name, '角色': '唯讀', '啟用': '是', '鹽': salt, '密碼雜湊': hashPassword_(a.password, salt), '建立時間': now, '最後登入': '' };
    }));
    SpreadsheetApp.flush();
    invalidateTable_(SHEETS.ACCOUNTS);
    return adminAccounts_();
  });
}

/**
 * 一次刪掉好幾個唯讀帳號（2026/12/18）：body.accounts = [帳號名稱]。只能刪唯讀的（其他角色請用停用），有一個不是唯讀就全部不刪。
 * 已經不在的略過（網路不穩重按一次也沒關係）。刪掉的帳號現有的登入立即失效，同名的可以馬上再建。
 */
function adminDeleteAccounts_(body) {
  var names = (Array.isArray(body.accounts) ? body.accounts : []).map(String);
  if (!names.length) throw new ApiError_('VALIDATION', '請至少勾一個帳號');
  return withSignupLock_(function () {
    var rows = accountRows_().filter(function (r) { return names.indexOf(r['帳號']) !== -1; });
    var other = rows.filter(function (r) { return r['角色'] !== '唯讀'; });
    if (other.length) throw new ApiError_('VALIDATION', '「' + other[0]['帳號'] + '」不是唯讀帳號，不能一次刪除，請改用停用');
    var props = PropertiesService.getScriptProperties();
    rows.forEach(function (r) { props.setProperty(currentTokenKey_(r['帳號']), 'revoked-' + Utilities.getUuid()); });
    if (rows.length) deleteRows_(SHEETS.ACCOUNTS, rows.map(function (r) { return r._row; }));
    SpreadsheetApp.flush();
    invalidateTable_(SHEETS.ACCOUNTS);
    return adminAccounts_();
  });
}
