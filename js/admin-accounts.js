// 管理後台：帳號（#/admin/accounts，只有總管理者看得到）。規格第 2、8 節。
// 新增勤務／道務／教育／唯讀帳號、改名稱與角色、重設密碼、停用。密碼只在設定時輸入，伺服器只存加密後的雜湊。
(function () {
  'use strict';

  const esc = Fmt.esc;
  const ROLE_NOTE = {
    勤務: '只能新增、修改「勤務」類的勤務與報名',
    道務: '只能新增、修改「道務」類的課程、法會、布達',
    教育: '只能新增、修改「教育」類的課程、布達',
    唯讀: '什麼都能看，什麼都不能改',
    場管: window.SITE.venue + '場管：只看、只審核場地借用'
  };
  // 宏教分壇（2026/11/22）：只有總務・勤務／道務／教育帳號，各自只管自己那一類的分派
  const isHq = !!(window.Region && Region.code === 'hq');
  if (isHq) { ROLE_NOTE.勤務 = '總務・勤務的分派：開、改、送出、看總表和統計'; ROLE_NOTE.道務 = '道務的分派：開、改、送出、看總表和統計'; ROLE_NOTE.教育 = '教育的分派：開、改、送出、看總表和統計'; ROLE_NOTE.唯讀 = '全部分派的總表、整組總覽、統計都看得到，什麼都不能改'; }

  /** 好唸好打的密碼：去掉容易看錯的字（0 O 1 l I） */
  function makePassword() {
    const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
    return [...crypto.getRandomValues(new Uint32Array(8))].map((n) => chars[n % chars.length]).join('');
  }

  // 剛剛一次建立的帳號和密碼（2026/12/18）：只放在這個畫面的記憶體，重新整理就沒了；伺服器只有雜湊
  let fresh = [];
  const loginUrl = () => location.href.split('#')[0].split('?')[0] + '#/admin';
  const freshText = (x) => `【${window.SITE.name}後台（只能看）】\n帳號：${x.account}\n密碼：${x.password}\n登入：${loginUrl()}\n請不要傳給別人 🙏`;

  function freshHtml() {
    return !fresh.length ? '' : `
      <section class="form-block" data-fresh>
        <h3 class="admin-sub">🔑 剛建立的 ${fresh.length} 組帳號密碼</h3>
        <p class="notice notice-error"><strong>密碼只有現在看得到</strong>，離開或重新整理就沒了。請先按「下載 Excel」存起來，再一組一組傳給各${esc(window.SITE.temple)}。</p>
        <div class="admin-toolbar"><button type="button" class="btn btn-primary" data-fresh-xlsx>⬇ 下載 Excel</button><button type="button" class="btn" data-fresh-all>📋 複製全部</button></div>
        <ul class="fresh-list">${fresh.map((x, i) => `<li><span><strong>${esc(x.account)}</strong><code>${esc(x.password)}</code></span><button type="button" class="btn btn-small" data-fresh-one="${i}">複製這組</button></li>`).join('')}</ul>
        <button type="button" class="btn btn-block" data-fresh-done>我存好了，不用再顯示</button>
      </section>`;
  }

  function bindFresh(body) {
    const box = body.querySelector('[data-fresh]');
    if (!box) return;
    const copy = async (btn, text) => {
      const ok = await Share.copyText(text);
      const old = btn.textContent;
      btn.textContent = ok ? '已複製 ✓' : '複製失敗';
      setTimeout(() => { btn.textContent = old; }, 2000);
    };
    box.querySelector('[data-fresh-all]').addEventListener('click', (ev) => copy(ev.target, fresh.map((x) => x.account + '　' + x.password).join('\n')));
    box.querySelectorAll('[data-fresh-one]').forEach((b) => b.addEventListener('click', () => copy(b, freshText(fresh[Number(b.dataset.freshOne)]))));
    box.querySelector('[data-fresh-xlsx]').addEventListener('click', async (ev) => {
      try { await StatsExport.accounts(fresh, loginUrl()); ev.target.textContent = '已下載 ✓'; } catch (e) { alert(e.message || '下載失敗，請改按「複製全部」'); }
    });
    box.querySelector('[data-fresh-done]').addEventListener('click', () => { fresh = []; box.remove(); });
  }

  function show(body, guard) {
    body.innerHTML = '<p class="panel-empty">載入中⋯</p>';
    Api.admin('adminAccounts', {}, true).then((data) => render(body, guard, data), (err) => guard(err, body));
  }

  /** 超過 90 天沒登入（建立超過 90 天又從沒登入也算） */
  function staleLogin(a) {
    const t = a.lastLogin || a.createdAt;
    if (!t) return false;
    return Date.now() - new Date(String(t).replace(' ', 'T') + '+08:00').getTime() > 90 * 86400000;
  }

  function render(body, guard, data, flash) {
    body.innerHTML = `
      ${flash || ''}
      ${freshHtml()}
      <div class="admin-toolbar"><button type="button" class="btn btn-primary" data-new>＋ 新增帳號</button>${isHq || !(data.temples || []).length ? '' : `<button type="button" class="btn" data-temples>🏠 每個${esc(window.SITE.temple)}開一個帳號</button>`}${isHq || !data.accounts.some((a) => a.role === '唯讀') ? '' : '<button type="button" class="btn" data-del-many>🗑 一次刪除唯讀帳號</button>'}${isHq ? '' : '<button type="button" class="btn" data-backup>💾 下載完整備份</button>'}</div>
      ${isHq ? '<p class="notice">分壇的總務・勤務、道務、教育負責人各開一個帳號：登入後只看得到、改得了自己那一類的分派（也看得到那一類的統計）。總管理者看得到全部。</p>' : '<p class="hint">完整備份：所有資料存成一個 Excel 檔（不含帳號密碼、手機推播網址），建議每個月下載一次留在電腦裡。</p>'}
      <p class="hint">總管理者就是你現在用的帳號（帳號欄留空或填「總管理者」＋原本的管理密碼），不會列在下面。</p>
      ${data.accounts.length ? `<ul class="account-list">${data.accounts.map((a, i) => `
        <li class="account-item${a.active ? '' : ' is-off'}">
          <button type="button" class="account-main" data-edit="${i}">
            <span class="account-name">${esc(a.account)}${a.name ? `<small>${esc(a.name)}</small>` : ''}</span>
            <span class="account-role role-${esc(a.role)}">${esc(isHq && a.role === '勤務' ? '總務・勤務' : a.role)}</span>
            <span class="account-meta">${a.active ? '' : '已停用・'}${a.lastLogin ? '最後登入 ' + esc(a.lastLogin) : '還沒登入過'}${a.active && staleLogin(a) ? '<strong class="account-stale">⚠️ 很久沒登入，可以考慮停用</strong>' : ''}</span>
          </button>
        </li>`).join('')}</ul>` : '<p class="panel-empty">還沒有其他帳號，按上面的「＋ 新增帳號」建立。</p>'}`;
    bindFresh(body);
    if (body.querySelector('[data-temples]')) body.querySelector('[data-temples]').addEventListener('click', templeAccounts);
    if (body.querySelector('[data-del-many]')) body.querySelector('[data-del-many]').addEventListener('click', deleteMany);
    body.querySelector('[data-new]').addEventListener('click', () => edit(null));
    if (body.querySelector('[data-backup]')) body.querySelector('[data-backup]').addEventListener('click', async (ev) => {
      const btn = ev.target;
      btn.disabled = true;
      btn.textContent = '準備備份中⋯';
      try {
        const res = await Api.admin('adminBackup', {});
        await StatsExport.backup(res);
        btn.textContent = '已下載 ✓';
      } catch (err) {
        if (!guard(err)) alert(err.message || '備份失敗，請再試一次');
        btn.textContent = '💾 下載完整備份';
      }
      btn.disabled = false;
      setTimeout(() => { btn.textContent = '💾 下載完整備份'; }, 3000);
    });
    body.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => edit(data.accounts[Number(b.dataset.edit)])));

    /** 🏠 每個佛堂開一個唯讀帳號（2026/12/18）：帳號＝佛堂名稱，密碼自己訂一組共用、留空就自動產生；已經有同名帳號的不再開 */
    function templeAccounts() {
      const T = esc(window.SITE.temple);
      const has = new Set(data.accounts.map((a) => a.account));
      const items = data.temples.map((t) => ({ temple: t, account: t.replace(/[\s　]+/g, '').slice(0, 20) })).map((x) => Object.assign(x, { taken: has.has(x.account) }));
      const m = Modal.open(`
        <h2 class="modal-title">🏠 每個${T}開一個帳號</h2>
        <form class="admin-form" novalidate>
          <p class="hint">帳號就是${T}名稱，角色是「唯讀」。</p>
          <label class="form-row"><span>密碼（每個${T}都用這一組）</span><input class="input" name="shared" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="100"></label>
          <p class="hint">至少 6 個字，好記、但外人猜不到的；111111、123456、${T}名稱不能用。<strong>留空</strong>就自動產生，每個${T}一組不同的密碼。</p>
          <p class="notice"><strong>先知道這三件事</strong><br>① 唯讀帳號看得到<strong>全區</strong>成員的資料（生日、備註、成全紀錄、照片），不是只有自己的${T}。<br>② 同一個帳號一次只能在一台手機或電腦登入，別人登入，前一位會被登出。<br>③ 登入畫面的帳號選單會列出這些帳號名稱。</p>
          <div class="admin-toolbar"><button type="button" class="btn btn-small" data-all>全選</button><button type="button" class="btn btn-small" data-none>全不選</button></div>
          <div class="temple-acc">${items.map((x, i) => `<label class="de-check"><input type="checkbox" value="${i}"${x.taken ? ' disabled' : ' checked'}> ${esc(x.temple)}${x.taken ? '<small class="muted">（已經有帳號）</small>' : ''}</label>`).join('')}</div>
          <div class="form-error" data-error hidden></div>
          <div class="modal-actions"><button type="submit" class="btn btn-block btn-primary" data-ok></button><button type="button" class="btn btn-block" data-close>返回</button></div>
        </form>`);
      const boxes = [...m.el.querySelectorAll('.temple-acc input')];
      const ok = m.el.querySelector('[data-ok]');
      const count = () => { const n = boxes.filter((b) => b.checked).length; ok.textContent = n ? `建立 ${n} 個帳號` : '請勾' + window.SITE.temple; ok.disabled = !n; };
      const all = (on) => { boxes.forEach((b) => { if (!b.disabled) b.checked = on; }); count(); };
      m.el.querySelector('[data-all]').addEventListener('click', () => all(true));
      m.el.querySelector('[data-none]').addEventListener('click', () => all(false));
      m.el.querySelector('.temple-acc').addEventListener('change', count);
      m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
      count();
      m.el.querySelector('form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const shared = m.el.querySelector('[name=shared]').value.trim();
        const made = boxes.filter((b) => b.checked).map((b) => ({ account: items[Number(b.value)].account, name: '', password: shared || makePassword() }));
        if (!made.length) return;
        const finish = (res) => {
          Busy.hide();
          m.close();
          fresh = fresh.concat(made);
          render(body, guard, res, AdminPage.notice('success', `已建立 ${made.length} 個唯讀帳號`, '帳號密碼列在下面，請先存起來。'));
          window.scrollTo(0, 0);
        };
        Busy.show(`建立 ${made.length} 個帳號中⋯`, '請不要關閉畫面');
        try {
          finish(await Api.admin('adminSaveAccounts', { accounts: made }));
        } catch (e) {
          // 沒收到回應不代表沒建好：重新讀清單，已經建好就照樣把密碼列出來（不然密碼就沒人知道了）
          if (e.code === 'NETWORK') {
            try {
              const res = await Api.admin('adminAccounts', {}, true);
              if (made.every((x) => res.accounts.some((a) => a.account === x.account))) { finish(res); return; }
            } catch (e2) { /* 下面照原本的錯誤說明 */ }
          }
          Busy.hide();
          if (e.code === 'UNAUTHORIZED') { m.close(); guard(e); return; }
          const err = m.el.querySelector('[data-error]');
          err.textContent = e.message || '建立失敗，請再試一次';
          err.hidden = false;
        }
      });
    }

    /** 🗑 一次刪除唯讀帳號（2026/12/18）：先勾好和佛堂同名的；按兩次才刪 */
    function deleteMany() {
      const T = esc(window.SITE.temple);
      const temples = new Set((data.temples || []).map((t) => t.replace(/[\s　]+/g, '').slice(0, 20)));
      const items = data.accounts.filter((a) => a.role === '唯讀');
      const m = Modal.open(`
        <h2 class="modal-title">🗑 一次刪除唯讀帳號</h2>
        <form class="admin-form" novalidate>
          <p class="hint">已先勾好和${T}同名的帳號，要留的請取消勾選。只刪帳號，成員、勤務、報名都不會動。</p>
          <p class="notice notice-error"><strong>刪掉不能復原</strong>，正在用這些帳號的人會立刻被登出。刪完可以馬上用同樣的名稱重新建立。</p>
          <div class="admin-toolbar"><button type="button" class="btn btn-small" data-all>全選</button><button type="button" class="btn btn-small" data-none>全不選</button></div>
          <div class="temple-acc">${items.map((a, i) => `<label class="de-check"><input type="checkbox" value="${i}"${temples.has(a.account) ? ' checked' : ''}> ${esc(a.account)}<small class="muted">（${a.lastLogin ? '最後登入 ' + esc(a.lastLogin) : '還沒登入過'}）</small></label>`).join('')}</div>
          <div class="form-error" data-error hidden></div>
          <div class="modal-actions"><button type="submit" class="btn btn-block btn-danger" data-ok></button><button type="button" class="btn btn-block" data-close>返回</button></div>
        </form>`);
      const boxes = [...m.el.querySelectorAll('.temple-acc input')];
      const ok = m.el.querySelector('[data-ok]');
      let sure = false;
      const count = () => { const n = boxes.filter((b) => b.checked).length; sure = false; ok.textContent = n ? `刪除 ${n} 個帳號` : '請勾要刪的帳號'; ok.disabled = !n; };
      const all = (on) => { boxes.forEach((b) => { b.checked = on; }); count(); };
      m.el.querySelector('[data-all]').addEventListener('click', () => all(true));
      m.el.querySelector('[data-none]').addEventListener('click', () => all(false));
      m.el.querySelector('.temple-acc').addEventListener('change', count);
      m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
      count();
      m.el.querySelector('form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const names = boxes.filter((b) => b.checked).map((b) => items[Number(b.value)].account);
        if (!names.length) return;
        if (!sure) { sure = true; ok.textContent = `確定刪除這 ${names.length} 個？再按一次`; return; }
        Busy.show(`刪除 ${names.length} 個帳號中⋯`, '請不要關閉畫面');
        try {
          const res = await Api.admin('adminDeleteAccounts', { accounts: names });
          Busy.hide();
          m.close();
          fresh = fresh.filter((x) => names.indexOf(x.account) === -1);
          render(body, guard, res, AdminPage.notice('success', `已刪除 ${names.length} 個帳號`, `要重新建立，按下面的「🏠 每個${window.SITE.temple}開一個帳號」。`));
          window.scrollTo(0, 0);
        } catch (e) {
          Busy.hide();
          if (e.code === 'UNAUTHORIZED') { m.close(); guard(e); return; }
          const err = m.el.querySelector('[data-error]');
          err.textContent = e.message || '刪除失敗，請再試一次';
          err.hidden = false;
          count();
        }
      });
    }

    function edit(a) {
      const isNew = !a;
      const m = Modal.open(`
        <h2 class="modal-title">${isNew ? '新增帳號' : '修改帳號'}</h2>
        <form class="admin-form" novalidate>
          <label class="form-row"><span>帳號（登入時輸入）</span><input class="input" id="acc-account" name="account" value="${esc(a ? a.account : '')}" placeholder="例：道務組" autocomplete="off"></label>
          <label class="form-row"><span>名稱或負責人（選填）</span><input class="input" id="acc-name" name="name" value="${esc(a ? a.name : '')}"></label>
          <div class="form-row"><span>角色</span><div class="role-pick">${data.roles.filter((r) => !isHq || ['勤務', '道務', '教育', '唯讀'].indexOf(r) !== -1).map((r) => `
            <label class="role-option"><input type="radio" name="role" value="${esc(r)}"${(a ? a.role : '') === r ? ' checked' : ''}><b>${esc(isHq && r === '勤務' ? '總務・勤務' : r)}</b><small>${esc(ROLE_NOTE[r] || '')}</small></label>`).join('')}</div></div>
          <label class="form-row"><span>${isNew ? '密碼' : '新密碼（不改就留空）'}</span>
            <div class="pw-row"><input class="input" id="acc-password" name="password" type="text" autocomplete="new-password"><button type="button" class="btn btn-small" data-gen>產生一組</button></div></label>
          <p class="hint">密碼設定後只會加密保存，之後看不到原本的密碼；忘記了就在這裡重設。請把帳號、密碼親自交給負責的人。</p>
          ${isNew ? '' : `<label class="de-check"><input type="checkbox" name="active"${a.active ? ' checked' : ''}> 啟用中（取消勾選＝停用，這個帳號就不能登入）</label>`}
          <div class="form-error" data-error hidden></div>
          <div class="modal-actions">
            <button type="submit" class="btn btn-block btn-primary">${isNew ? '建立帳號' : '儲存'}</button>
            <button type="button" class="btn btn-block" data-close>返回</button>
          </div>
        </form>`);
      const f = m.el.querySelector('form');
      m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
      m.el.querySelector('[data-gen]').addEventListener('click', () => {
        f.elements.password.value = makePassword();
      });
      f.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const err = m.el.querySelector('[data-error]');
        const role = f.querySelector('input[name="role"]:checked');
        Busy.show('儲存中⋯');
        try {
          const res = await Api.admin('adminSaveAccount', { account: {
            account: f.elements.account.value.trim(), name: f.elements.name.value.trim(), role: role ? role.value : '',
            password: f.elements.password.value, active: f.elements.active ? f.elements.active.checked : true, original: a ? a.account : ''
          } });
          Busy.hide();
          m.close();
          render(body, guard, res, AdminPage.notice('success', isNew ? '已建立帳號' : '已儲存', f.elements.password.value ? '請記下密碼交給負責的人；之後畫面上不會再顯示。' : ''));
        } catch (e) {
          Busy.hide();
          if (e.code === 'UNAUTHORIZED') { m.close(); guard(e); return; }
          err.textContent = e.message || '儲存失敗';
          err.hidden = false;
        }
      });
    }
  }

  window.AccountsPage = { show };
})();
