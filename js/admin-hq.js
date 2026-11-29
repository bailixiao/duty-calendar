// 宏教分壇分派（2026/11/22）
//   HqAdminPage：分壇的後台（/hq/）—「📣 分派」清單、開／改分派、總表（各區狀態、名額、報名人數、名字、匯出 Excel、提醒文字）
//   HqInbox：各區的後台 — 首頁的「📥 分壇分派」提醒、收件匣頁（看內容、放到本區行事曆、本區不參加）
// 後端：worker/src/hq.js（分壇）、apps-script/Hq.gs（各區）。
(function () {
  'use strict';

  const esc = Fmt.esc;
  const CATS = [['勤務', '總務・勤務'], ['道務', '道務'], ['教育', '教育']];
  const NATURES = { 勤務: ['勤務', '支援', '烹飪', '活動'], 道務: ['法會', '課程', '會議'], 教育: ['課程', '活動'] };
  const STATUS = {
    new: ['還沒看', 'st-new'], seen: ['看過了，還沒放', 'st-seen'], published: ['已放到行事曆', 'st-ok'], declined: ['不參加', 'st-no'],
    withdrawn: ['已收回', 'st-no'], cancelled: ['已取消', 'st-no'], 'not-open': ['還沒開通', 'st-off'], none: ['沒收到', 'st-off'], error: ['連不上', 'st-off']
  };
  /** 這個帳號能選的類別（分壇的總務・勤務／道務／教育帳號只能選自己那一類，2026/11/22） */
  const myCats = () => { const r = (Api.adminWho() || {}).role; return CATS.filter(([v]) => r === '總管理者' || r === '唯讀' || r === v); };
  const readOnly = () => (Api.adminWho() || {}).role === '唯讀'; // 唯讀帳號：只看清單、總表、整組總覽、統計
  const catLabel = (c) => (CATS.find((x) => x[0] === c) || [c, c])[1];
  const when = (c) => [Fmt.shortDate(c.start) + (c.end && c.end !== c.start ? '～' + Fmt.shortDate(c.end) : ''), c.startTime ? c.startTime + (c.endTime ? '–' + c.endTime : '') : '', c.location].filter(Boolean).join('・');
  const soft = (c) => c.quotaMode === 'assigned' && c.quotaFirm === false; // 建議名額（2026/11/23）
  const quotaText = (c, q) => (c.quotaMode === 'none' ? '不限' : q ? (soft(c) ? '建議 ' + q + ' 位' : q + ' 位') : c.quotaMode === 'self' ? '各區自己報' : '不限');
  /** 名額必須／建議的選擇（分配名額時才有） */
  const firmPick = (firm) => `<div class="form-row"><span>這些名額是</span><div class="seg">${[['1', '必須（要派滿）'], ['0', '建議（參考，可以少派）']].map(([v, l]) => `<label class="seg-item"><input type="radio" name="quotaFirm" value="${v}"${(firm ? '1' : '0') === v ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div></div>
      <p class="hint">「建議」：各區少派也可以，不算還差、不會被提醒沒報滿，行事曆也不限制最多人數。</p>`;
  /**
   * 撞期提醒（2026/11/23）：送出前問各區那幾天有沒有勾「讓宏教分壇看得到」的大活動；有的話跳視窗，按「照樣送出」才送。
   * items＝要送的分派（start、end、regions）；查不到（網路）就照送。回傳 true＝繼續送
   */
  async function clashOk(items) {
    const want = {};
    items.forEach((it) => Fmt.datesBetween(it.start, it.end || it.start).forEach((d) => { (want[d] = want[d] || new Set()); (it.regions || []).forEach((r) => want[d].add(r)); }));
    const dates = Object.keys(want);
    const regions = [...new Set([].concat(...items.map((it) => it.regions || [])))];
    if (!dates.length || !regions.length) return true;
    let res;
    Busy.show('看看各區那幾天有沒有活動⋯');
    try { res = await Api.admin('hqClash', { dates, regions }); } catch (e) { Busy.hide(); return true; }
    Busy.hide();
    const list = (res.clashes || []).filter((x) => want[x.date] && want[x.date].has(x.region));
    if (!list.length) return true;
    return Confirm.open({
      title: `⚠️ 有 ${new Set(list.map((x) => x.region)).size} 區那天有自己的大活動`,
      rows: list.slice(0, 12).map((x) => [`${x.regionName} ${Fmt.shortDate(x.date)}`, x.name + (x.time ? '・' + x.time : '') + (x.location ? '・' + x.location : '')]).concat(list.length > 12 ? [['⋯', `還有 ${list.length - 12} 筆`]] : []),
      note: '這些是各區勾了「讓宏教分壇看得到」的活動。可以回去改日期，或照樣送出（那一區可以回覆分壇、請別區支援或寫原因不參加）。',
      confirmText: '照樣送出', cancelText: '回去改日期'
    });
  }

  /** 分派可以送的區（教全區＋14 區，不含分壇）：[[代號, 區名]] */
  const regionList = () => [['main', '教全區']].concat(Object.entries((window.Region && Region.REGIONS) || {}).filter(([c]) => c !== 'hq'));
  const regionNameOf = (code) => (regionList().find(([c]) => c === code) || [code, code])[1];
  /** 「11/23 14:18」 */
  const tm = (s) => String(s || '').slice(5, 16).replace('-', '/');
  const errHtml = (e) => `${esc(e.message || '發生錯誤')}${(e.details || []).map((x) => '<br>' + esc(x.message)).join('')}`;
  const loadXlsx = () => (window.XLSX ? Promise.resolve() : new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'; s.onload = ok; s.onerror = () => no(new Error('無法載入 Excel 工具，請檢查網路')); document.head.appendChild(s); }));

  // =====================================================================
  // 分壇的後台
  // =====================================================================

  async function show(body, guard, sub) {
    if (readOnly() && /^hq\/(new|edit\/|import|group\/|tpl\/)/.test(sub || '')) { location.replace('#/admin'); return; }
    if (/^hq\/tpl\//.test(sub || '')) return form(body, guard, null, decodeURIComponent(sub.slice(7)));
    if (sub === 'hq/import') return importPage(body, guard);
    if (/^hq\/group\//.test(sub || '')) return groupPage(body, guard, decodeURIComponent(sub.slice(9)));
    if (/^hq\/overview\//.test(sub || '')) return overview(body, guard, decodeURIComponent(sub.slice(12)));
    if (sub === 'hqstats') return stats(body, guard);
    if (sub === 'hqnotice') return noticePage(body, guard);
    const m = (sub || '').match(/^hq\/(new|edit\/([^/]+)|([^/]+))$/);
    if (m && m[1] === 'new') return form(body, guard, null);
    if (m && m[2]) return form(body, guard, decodeURIComponent(m[2]));
    if (m && m[3]) return summary(body, guard, decodeURIComponent(m[3]));
    return list(body, guard);
  }

  async function list(body, guard) {
    let data, tpls = [];
    try { [data, tpls] = await Promise.all([Api.admin('hqList', {}), readOnly() ? [] : Api.admin('hqTemplateList', {}, true).then((x) => x.templates || []).catch(() => [])]); } catch (e) { if (guard(e, body)) return; body.innerHTML = `<p class="form-error">${errHtml(e)}</p>`; return; }
    const name = (code) => (data.targets.find((t) => t.code === code) || { name: code }).name;
    const openN = data.targets.filter((t) => t.open).length;
    const rg = replyGroups(data.campaigns, name);
    const waiting = (cs) => cs.reduce((n, c) => n + Object.values(c.replies || {}).filter((x) => x && x.state === 'pending').length, 0);
    body.innerHTML = `
      <div class="notice"><p>📣 <strong>分派</strong>：開一個活動送給各區。各區的<strong>總務・勤務／道務／教育組長</strong>會在後台先看到，看過按「放到本區行事曆」才會出現在那一區的行事曆，家人在自己區報名；這裡的總表看得到每一區的狀態、人數和名字。</p>
      <p class="muted">${data.targets.length} 區已開通 ${openN} 區；還沒開通的區收不到。</p></div>
      ${readOnly() ? '<p class="role-note">👀 唯讀帳號：看得到各區的狀況、報名人數和統計，不能開或修改分派。</p>' : '<div class="admin-actions"><a class="btn btn-primary" href="#/admin/hq/new">＋ 開新的分派</a><a class="btn" href="#/admin/hq/import">📄 從檔案匯入行事曆</a></div>'}
      ${tpls.length ? `<details class="hq-tpls"><summary>⭐ 固定活動範本（${tpls.length}）<small>點一個就帶入內容，填日期就能送出</small></summary>
        <div class="hq-tpl-list">${tpls.map((t, i) => `<div class="hq-tpl"><a class="hq-tpl-go" href="#/admin/hq/tpl/${encodeURIComponent(t.id)}"><strong>${esc(t.name)}</strong><small>${esc([catLabel(t.category), t.startTime ? t.startTime + (t.endTime ? '–' + t.endTime : '') : '', t.location].filter(Boolean).join('・'))}・送給 ${t.regions.length} 區</small><span class="hq-tpl-use">用這個開 ›</span></a><button type="button" class="btn btn-quiet-danger hq-tpl-del" data-tpl-del="${i}" aria-label="刪除範本 ${esc(t.name)}">🗑</button></div>`).join('')}</div></details>` : ''}
      ${repliesHtml(rg, true)}
      ${data.campaigns.some((c) => c.status === 'draft') ? `<p class="hint">📝 草稿：各區還看不到。同一個名稱的併成一組，點進去一起檢查一次，按「送出給各區」。</p>` : ''}
      ${data.campaigns.length ? `<div class="card-list">${draftGroups(data.campaigns).map((g) => `<a class="duty-card hq-card is-draft" href="#/admin/hq/group/${encodeURIComponent(g.key)}">
          <span class="card-main"><span class="card-title"><span class="hq-st st-seen">📝 草稿</span> ${esc(g.items[0].title)}${g.items.length > 1 ? `<small>（${g.items.length} 個日期）</small>` : ''}</span>
          <span class="card-meta">${esc(catLabel(g.items[0].category))}・${esc(datesText(g.items))}</span>
          <span class="card-meta">${g.items.length > 1 ? '一起檢查一次就好・' : ''}預計送給 ${new Set([].concat(...g.items.map((c) => c.regions))).size} 區</span></span></a>`).join('')}${sentGroups(data.campaigns).filter((g) => g.items.length > 1).map((g) => {
        const rs = [...new Set([].concat(...g.items.map((c) => c.regions)))];
        const today = new Date().toISOString().slice(0, 10);
        const next = g.items.filter((c) => c.end >= today).length;
        return `<a class="duty-card hq-card" href="#/admin/hq/overview/${encodeURIComponent(g.key)}">
          <span class="card-main"><span class="card-title">${cancelTag(g.items)}${esc(g.items[0].title)}<small>（${g.items.length} 個日期）</small></span>
          <span class="card-meta">${esc(catLabel(g.items[0].category))}・${esc(datesText(g.items))}</span>
          <span class="card-meta">送給 ${rs.length} 區・${next ? `還有 ${next} 個日期沒到` : '都過了'}${waiting(g.items) ? `・<b class="hq-todo-n">💬 ${waiting(g.items)} 則回覆</b>` : ''}・<strong>點開看整組總覽 ›</strong></span></span></a>`;
      }).join('')}${sentGroups(data.campaigns).filter((g) => g.items.length === 1).map((g) => g.items[0]).sort((a, b) => b.start.localeCompare(a.start)).map((c) => {
        const ok = c.regions.filter((r) => c.delivery && c.delivery[r] === 'ok').length;
        return `<a class="duty-card hq-card${c.status === 'draft' ? ' is-draft' : ''}" href="#/admin/hq/${encodeURIComponent(c.id)}">
          <span class="card-main"><span class="card-title">${c.status === 'draft' ? '<span class="hq-st st-seen">📝 草稿</span> ' : ''}${cancelTag([c])}${esc(c.title)}</span>
          <span class="card-meta">${esc(catLabel(c.category))}・${esc(when(c))}</span>
          <span class="card-meta">${c.status === 'draft' ? `預計送給 ${c.regions.length} 區` : `送給 ${c.regions.length} 區（${esc(c.regions.map(name).join('、'))}）・送到 ${ok} 區`}${waiting([c]) ? `・<b class="hq-todo-n">💬 ${waiting([c])} 則回覆</b>` : ''}</span></span></a>`;
      }).join('')}</div>` : '<p class="panel-empty">還沒有分派。按「＋ 開新的分派」開始。</p>'}
      ${readOnly() ? '' : '<div class="hq-watch" data-hq-watch></div>'}`;
    bindAnswers(body, rg, () => list(body, guard));
    body.querySelectorAll('[data-tpl-del]').forEach((b) => b.addEventListener('click', async () => {
      const t = tpls[Number(b.dataset.tplDel)];
      if (!(await Confirm.open({ title: '確定要刪除這個範本嗎？', rows: [['範本', t.name]], note: '只刪範本，已經開的分派不受影響。', confirmText: '確定刪除', cancelText: '不要刪除', danger: true }))) return;
      Busy.show('刪除中⋯');
      try { await Api.admin('hqTemplateDelete', { id: t.id }); Busy.hide(); list(body, guard); } catch (e) { Busy.hide(); if (!guard(e)) alert(e.message); }
    }));
    drawWatch(body.querySelector('[data-hq-watch]'), guard, true);
  }

  /**
   * 修改分派時取消勾了某幾區（2026/11/29）：先問那幾區的狀況，列出來給分壇確認（「教全區：已放到行事曆・8 位報名」）。
   * 問不到就用簡單的確認。回傳 true＝照樣存檔
   */
  async function withdrawOk(old, regions) {
    const removed = old.regions.filter((r) => regions.indexOf(r) === -1);
    if (!removed.length) return true;
    let rows = [];
    Busy.show('看看那幾區的情形⋯');
    try { rows = (await Api.admin('hqSummary', { id: old.id })).regions || []; } catch (e) { /* 問不到就只列區名 */ }
    Busy.hide();
    return Confirm.open({
      title: `↩️ 收回 ${removed.length} 區`,
      rows: removed.map((code) => [regionNameOf(code), impactText([rows.find((r) => r.code === code)]) || '還沒收到']),
      note: '這幾區不用參加了：收件匣會標「分壇已收回」，組長手機會收到通知。已經放到行事曆的，由組長按「從本區行事曆拿下來」（沒人報名就刪掉，有人報名就標取消、名單留著）。整個活動不辦了，請改用「🚫 取消這個活動」。',
      confirmText: '確定收回並存檔', cancelText: '回去改'
    });
  }

  /** 清單卡片上的「🚫 已取消」（一組裡取消了幾天） */
  const cancelTag = (cs) => { const n = cs.filter((c) => c.status === 'cancelled').length; return n ? `<span class="hq-st st-no">🚫 ${n === cs.length ? '已取消' : n + ' 天取消'}</span> ` : ''; };

  /**
   * 一區受影響的情形（取消、收回前給分壇看）：xs＝那一區每個日期的回報（hqReport_）
   * 回傳「已放到行事曆 2 天、8 位報名」「還沒放到行事曆」「不參加」；沒收到、還沒開通的回傳 ''
   */
  function impactText(xs) {
    xs = xs.filter(Boolean);
    const on = xs.filter((x) => x.onCalendar || x.status === 'published');
    const n = on.reduce((t, x) => t + (x.count || 0), 0);
    if (on.length) return `已放到行事曆${xs.length > 1 ? ' ' + on.length + ' 天' : ''}・${n ? n + ' 位報名' : '還沒有人報名'}`;
    if (xs.some((x) => x.status === 'new' || x.status === 'seen')) return '還沒放到行事曆';
    if (xs.some((x) => x.status === 'declined')) return '不參加';
    return '';
  }

  /**
   * 🚫 取消活動（2026/11/29）：cs＝分派（一個或同一組好幾個日期），regions＝[{code,name}]，cellOf(c, code)＝那一區的回報。
   * 好幾個日期可以勾要取消哪幾天（還沒過的先勾）；下面即時列出各區受影響的情形；要寫原因（可空白）。
   */
  function cancelModal(cs, regions, cellOf, done) {
    const today = new Date().toISOString().slice(0, 10);
    const live = cs.filter((c) => c.status !== 'cancelled' && c.status !== 'draft');
    if (!live.length) return;
    const m = Modal.open(`<h2 class="modal-title">🚫 取消活動</h2>
      <p class="modal-note">${esc(live[0].title)}</p>
      <form class="admin-form" novalidate>
        ${live.length > 1 ? `<fieldset class="form-block"><legend>取消哪幾個日期</legend><div class="hq-regions">${live.map((c, i) => `<label class="check"><input type="checkbox" name="pick" value="${i}"${c.end >= today ? ' checked' : ''}> ${esc(Fmt.shortDate(c.start))}</label>`).join('')}</div>
          <button type="button" class="link-btn" data-pick-all>全選</button></fieldset>` : `<p class="muted">${esc(when(live[0]))}</p>`}
        <div class="hq-impact" data-impact></div>
        <label class="form-row"><span>取消的原因（各區、報名的家人看得到；可空白）</span><input class="input" name="reason" maxlength="30" placeholder="例：颱風停辦"></label>
        <p class="hint">各區已經放到行事曆的，會自動標「取消」（劃線、不能再報名），報名名單留著當紀錄；組長的手機會收到通知。取消後不能再改，要辦請用「📋 複製成新的分派」開新的。</p>
        <div class="form-error" data-error hidden></div>
        <div class="modal-actions"><button type="submit" class="btn btn-danger btn-block" data-go>🚫 確定取消</button><button type="button" class="btn btn-block" data-close>不要取消</button></div>
      </form>`);
    const f = m.el.querySelector('form');
    const picked = () => (live.length > 1 ? [...f.querySelectorAll('input[name=pick]:checked')].map((x) => live[Number(x.value)]) : live);
    const paint = () => {
      const ps = picked();
      const lines = regions.map((r) => [r.name, impactText(ps.map((c) => cellOf(c, r.code)))]).filter(([, t]) => t);
      const people = ps.reduce((t, c) => t + regions.reduce((u, r) => u + ((cellOf(c, r.code) || {}).count || 0), 0), 0);
      f.querySelector('[data-impact]').innerHTML = ps.length ? `<p><strong>會影響：</strong>${ps.length > 1 ? ps.length + ' 個日期、' : ''}${lines.length} 區${people ? `，<b class="hq-todo-n">共 ${people} 位已經報名</b>` : ''}</p>
        ${lines.length ? `<ul class="hq-impact-list">${lines.map(([n, t]) => `<li><span>${esc(n)}</span><span>${esc(t)}</span></li>`).join('')}</ul>` : '<p class="muted">各區都還沒處理。</p>'}` : '<p class="muted">請勾要取消的日期。</p>';
      f.querySelector('[data-go]').textContent = ps.length > 1 ? `🚫 確定取消 ${ps.length} 個日期` : '🚫 確定取消';
    };
    paint();
    f.addEventListener('change', paint);
    const all = f.querySelector('[data-pick-all]');
    if (all) all.addEventListener('click', () => { f.querySelectorAll('input[name=pick]').forEach((x) => { x.checked = true; }); paint(); });
    m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const ps = picked();
      const box = f.querySelector('[data-error]');
      if (!ps.length) { box.textContent = '請勾要取消的日期'; box.hidden = false; return; }
      Busy.show('取消中⋯');
      try {
        const r = await Api.admin('hqCancel', { ids: ps.map((c) => c.id), reason: f.elements.reason.value });
        Busy.hide();
        m.close();
        if (r.failed && r.failed.length) alert(`已經取消。但 ${r.failed.join('、')} 暫時連不上，那一區還不知道；請稍後再看一次或通知他們。`);
        done();
      } catch (e) { Busy.hide(); box.innerHTML = errHtml(e); box.hidden = false; }
    });
  }

  /** 草稿依名稱＋類別分組（同名的一起檢查、一起送出），組內照日期排、組照最早日期排 */
  const groupKey = (c) => c.title.replace(/\s/g, '') + '|' + c.category;
  function draftGroups(campaigns) {
    const m = new Map();
    campaigns.filter((c) => c.status === 'draft').forEach((c) => { const k = groupKey(c); if (!m.has(k)) m.set(k, { key: k, items: [] }); m.get(k).items.push(c); });
    const gs = [...m.values()];
    gs.forEach((g) => g.items.sort((a, b) => a.start.localeCompare(b.start)));
    return gs.sort((a, b) => a.items[0].start.localeCompare(b.items[0].start));
  }
  /** 已送出的依名稱＋類別分組（好幾個日期的一張卡，點開看整組總覽）；組照最近的日期排（新的在前） */
  function sentGroups(campaigns) {
    const m = new Map();
    campaigns.filter((c) => c.status !== 'draft').forEach((c) => { const k = groupKey(c); if (!m.has(k)) m.set(k, { key: k, items: [] }); m.get(k).items.push(c); });
    const gs = [...m.values()];
    gs.forEach((g) => g.items.sort((a, b) => a.start.localeCompare(b.start)));
    return gs.sort((a, b) => b.items[b.items.length - 1].start.localeCompare(a.items[a.items.length - 1].start));
  }

  /**
   * 整組總覽（2026/11/22）：同一個活動好幾個日期 × 各區。每格：狀態或報名人數（有名額的寫「2／3」，不夠的紅字）。
   * 點日期看那一天的總表；點格子看名字。上面有每一區還沒處理幾天、全部報名人數；可以一次提醒、匯出 Excel。
   */
  async function overview(body, guard, key) {
    body.innerHTML = '<p class="panel-empty">問各區的狀況中⋯</p>';
    let list0, d;
    try {
      list0 = await Api.admin('hqList', {});
      const g = sentGroups(list0.campaigns).find((x) => x.key === key);
      if (!g) { body.innerHTML = '<p class="panel-empty">找不到這一組分派，可能已經刪掉了。<a href="#/admin">回分派清單</a></p>'; return; }
      d = await Api.admin('hqGroupSummary', { ids: g.items.map((c) => c.id) });
    } catch (e) { if (guard(e, body)) return; body.innerHTML = `<p class="form-error">${errHtml(e)}</p><p><a href="#/admin">回分派清單</a></p>`; return; }
    const cs = d.campaigns;
    const c0 = cs[0];
    const today = new Date().toISOString().slice(0, 10);
    const cell = (c, r) => d.cells[c.id] && d.cells[c.id][r.code];
    const nameOf = (code) => (list0.targets.find((t) => t.code === code) || { name: code }).name;
    const rg = replyGroups(cs, nameOf);
    const asked = (c, r) => c.replies && c.replies[r.code] && c.replies[r.code].state === 'pending';
    const quotaOf = (c, r, x) => { if (soft(c)) return 0; const q = (x && x.quota) || (c.quotaMode === 'assigned' && c.quotas ? c.quotas[r.code] : ''); return x && (x.status === 'declined' || x.status === 'not-open') ? 0 : Number(q) || 0; };
    const todoBy = {};
    d.regions.forEach((r) => { todoBy[r.code] = cs.filter((c) => { const x = cell(c, r); return c.status !== 'cancelled' && x && (x.status === 'new' || x.status === 'seen') && c.end >= today; }).length; });
    let totalN = 0, totalQ = 0;
    cs.forEach((c) => d.regions.forEach((r) => { const x = cell(c, r); if (x) { totalN += x.count || 0; totalQ += quotaOf(c, r, x); } }));
    const cellHtml = (c, r) => {
      const x = cell(c, r);
      if (!x) return '<td class="ov-none">·</td>';
      const q = quotaOf(c, r, x);
      const ask = asked(c, r) ? '<span class="ov-reply" title="這一區有回覆，等分壇回">💬</span>' : '';
      if (x.status === 'published') return `<td class="ov-ok${q && x.count < q ? ' ov-short' : ''}"><button type="button" class="link-btn" data-cell="${esc(c.id)}|${r.code}">${q ? `${x.count}／${q}` : `✓ ${x.count}`}</button>${ask}</td>`;
      const [l, cls] = STATUS[x.status] || [x.status, ''];
      return `<td><span class="hq-st ${cls}" title="${esc(x.declineReason || '')}">${esc(x.status === 'seen' ? '看過' : l)}</span>${ask}</td>`;
    };
    const pending = d.regions.filter((r) => todoBy[r.code]);
    body.innerHTML = `
      <a class="back-link" href="#/admin">‹ 分派清單</a>
      <h2>${esc(c0.title)}<small>（${cs.length} 個日期）</small></h2>
      <p class="muted">${esc(catLabel(c0.category))}・${esc(c0.location || '')}${c0.startTime ? '・' + esc(c0.startTime) + (c0.endTime ? '–' + esc(c0.endTime) : '') : ''}</p>
      <div class="hq-total"><strong>${totalN}</strong> 位已報名${totalQ ? `／名額 ${totalQ} 位${totalN < totalQ ? `，還差 <strong>${totalQ - totalN}</strong> 位` : ''}` : ''}</div>
      ${pending.length ? `<div class="hq-alert"><div class="hq-alert-head"><span class="hq-alert-icon" aria-hidden="true">!</span><div><strong>${pending.length} 區還有日期沒處理</strong><small>${pending.map((r) => esc(r.name) + ' ' + todoBy[r.code] + ' 天').join('、')}</small></div></div></div>` : '<p class="notice notice-success">✅ 各區都處理好了。</p>'}
      ${repliesHtml(rg, false)}
      <div class="admin-actions">
        ${readOnly() || !cs.some((c) => c.end >= today) ? '' : '<button type="button" class="btn btn-primary" data-hqremind>🔔 通知沒處理、沒報滿的區</button>'}
        <button type="button" class="btn" data-remind>📋 複製提醒文字</button>
        <button type="button" class="btn" data-xlsx>⬇ 匯出 Excel</button>
        ${readOnly() ? '' : '<button type="button" class="btn" data-copy>📋 複製成新的分派</button><button type="button" class="btn" data-save-tpl>⭐ 存成範本</button>'}
        ${readOnly() || !cs.some((c) => c.status !== 'cancelled') ? '' : '<button type="button" class="btn btn-quiet-danger" data-cancel>🚫 取消這一組的日期</button>'}
      </div>
      ${cs.some((c) => c.status === 'cancelled') ? `<p class="notice notice-error">🚫 已取消 ${cs.filter((c) => c.status === 'cancelled').length} 個日期（表格裡劃線的那幾天）。</p>` : ''}
      ${remindedText(cs)}
      <p class="hint">💬＝那一區有回覆或申請調名額，等分壇回。每格：✓ 幾位＝已放到行事曆、幾位報名（有名額的寫「報名／名額」，不夠的紅字）；點數字看名字。點日期看那一天的總表、修改或取消。</p>
      <div class="hq-table-wrap ov-wrap"><table class="hq-table ov-table">
        <thead><tr><th class="ov-date">日期</th>${d.regions.map((r) => `<th>${esc(r.name.replace(/區$/, ''))}${todoBy[r.code] ? `<span class="tab-alert">! ${todoBy[r.code]}</span>` : ''}</th>`).join('')}<th>合計</th></tr></thead>
        <tbody>${cs.map((c) => { const n = d.regions.reduce((s, r) => s + ((cell(c, r) || {}).count || 0), 0); const q = d.regions.reduce((s, r) => s + quotaOf(c, r, cell(c, r)), 0); return `
          <tr class="${c.end < today ? 'ov-past' : ''}${c.status === 'cancelled' ? ' ov-cancel' : ''}"><th class="ov-date"><a href="#/admin/hq/${encodeURIComponent(c.id)}">${esc(Fmt.shortDate(c.start))}</a></th>${d.regions.map((r) => cellHtml(c, r)).join('')}<td class="ov-sum${q && n < q ? ' ov-short' : ''}">${q ? `${n}／${q}` : n}</td></tr>`; }).join('')}</tbody>
      </table></div>`;
    body.querySelectorAll('[data-cell]').forEach((b) => b.addEventListener('click', () => {
      const [id, code] = b.dataset.cell.split('|');
      const c = cs.find((x) => x.id === id);
      const r = d.regions.find((x) => x.code === code);
      const x = cell(c, r);
      const pm = Modal.open(`<h2 class="modal-title">${esc(r.name)}・${esc(Fmt.shortDate(c.start))}：${x.count} 位</h2>
        ${x.people && x.people.length ? `<div class="hq-table-wrap"><table class="hq-table"><thead><tr><th>姓名</th><th>身分</th><th>佛堂</th><th>項目</th></tr></thead>
        <tbody>${x.people.map((p) => `<tr><td>${esc(p.name)}${p.accompany ? '<small>陪同</small>' : ''}</td><td>${esc(p.identity)}</td><td>${esc(p.temple)}</td><td>${esc(p.position)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="panel-empty">還沒有人報名。</p>'}
        <div class="modal-actions"><button type="button" class="btn btn-block" data-close>關閉</button></div>`);
      pm.el.querySelector('[data-close]').addEventListener('click', () => pm.close());
    }));
    bindAnswers(body, rg, () => overview(body, guard, key));
    bindCopy(body, cs);
    const cx = body.querySelector('[data-cancel]');
    if (cx) cx.addEventListener('click', () => cancelModal(cs, d.regions, (c, code) => cell(c, { code }), () => overview(body, guard, key)));
    const hr = body.querySelector('[data-hqremind]');
    if (hr) hr.addEventListener('click', () => remindNow(cs.filter((c) => c.end >= today && c.status !== 'cancelled'), () => overview(body, guard, key)));
    body.querySelector('[data-remind]').addEventListener('click', () => {
      const text = `🙏【宏教分壇分派】${c0.title}（${cs.length} 個日期）\n\n${pending.length ? pending.map((r) => `${r.name}：還有 ${todoBy[r.code]} 天沒處理`).join('\n') + `\n\n請${catLabel(c0.category)}組長到後台「📥 分壇分派」，可以按「📅 一次放到本區行事曆」（或寫原因不參加）。` : '各區都處理好了，感恩 🙏'}`;
      const m = Modal.open(`<h2 class="modal-title">📋 提醒還沒處理的區</h2><p class="modal-note">${pending.length ? `${pending.length} 區還沒處理完。複製下面的文字傳給他們的組長：` : '各區都處理好了。'}</p>
        <textarea class="day-text" rows="8" readonly>${esc(text)}</textarea>
        <div class="modal-actions"><button type="button" class="btn btn-primary btn-block" data-copy>複製文字</button><button type="button" class="btn btn-line btn-block" data-line>傳到 LINE</button><button type="button" class="btn btn-block" data-close>關閉</button></div>`);
      m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
      m.el.querySelector('[data-copy]').addEventListener('click', async (ev) => { ev.target.textContent = (await Share.copyText(text)) ? '已複製 ✓' : '請長按框內文字複製'; });
      m.el.querySelector('[data-line]').addEventListener('click', () => window.open('https://line.me/R/msg/text/?' + encodeURIComponent(text), '_blank', 'noopener'));
    });
    body.querySelector('[data-xlsx]').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      try {
        await loadXlsx();
        const wb = XLSX.utils.book_new();
        const txt = (c, r) => { const x = cell(c, r); if (!x) return ''; const q = quotaOf(c, r, x); return x.status === 'published' ? (q ? `${x.count}/${q}` : x.count) : (STATUS[x.status] || [x.status])[0]; };
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['日期'].concat(d.regions.map((r) => r.name), ['合計'])].concat(cs.map((c) => [c.start].concat(d.regions.map((r) => txt(c, r)), [d.regions.reduce((s, r) => s + ((cell(c, r) || {}).count || 0), 0)])))), '總覽');
        const people = [];
        cs.forEach((c) => d.regions.forEach((r) => ((cell(c, r) || {}).people || []).forEach((p) => people.push([c.start, r.name, p.name, p.identity, p.temple, p.position, p.accompany ? '是' : '']))));
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['日期', '區', '姓名', '身分', '佛堂', '了愿項目', '陪同']].concat(people)), '名單');
        XLSX.writeFile(wb, `${c0.title}_整組總覽_${today}.xlsx`);
      } catch (e) { alert(e.message || '匯出失敗'); }
      btn.disabled = false;
    });
  }

  /**
   * 📊 分壇統計（2026/11/22）：選期間（今年、去年、這個月、自訂）和類別，看各區的配合度與人數：
   * 收到幾次（區 × 日期）、放到行事曆、不參加、還沒處理、報名人次、名額；也依活動加總。可以匯出 Excel。
   */
  async function stats(body, guard) {
    const y = new Date().getFullYear();
    const ym = new Date().toISOString().slice(0, 7);
    const st = { period: 'year', from: y + '-01-01', to: y + '-12-31', cat: '' };
    const periods = { year: ['今年', y + '-01-01', y + '-12-31'], last: ['去年', (y - 1) + '-01-01', (y - 1) + '-12-31'], month: ['這個月', ym + '-01', ym + '-31'], custom: ['自訂', '', ''] };
    const cats = myCats();
    let d = null;
    const load = async () => {
      body.querySelector('[data-out]').innerHTML = '<p class="panel-empty">問各區的狀況中⋯</p>';
      try { d = await Api.admin('hqStats', { from: st.from, to: st.to }); } catch (e) { if (guard(e, body)) return; body.querySelector('[data-out]').innerHTML = `<p class="form-error">${errHtml(e)}</p>`; return; }
      paint();
    };
    body.innerHTML = `
      <h2>📊 分壇統計</h2>
      <p class="hint">看各區有沒有配合分派、報名多少人。只算已經送出的分派（草稿不算），用活動日期算期間；同一個活動好幾個日期，每個日期各算一次。</p>
      <div class="form-row"><span>期間</span><div class="seg">${Object.keys(periods).map((k) => `<label class="seg-item"><input type="radio" name="period" value="${k}"${st.period === k ? ' checked' : ''}><span>${periods[k][0]}</span></label>`).join('')}</div></div>
      <div class="form-grid-2" data-custom hidden>
        <label class="form-row"><span>從</span><input class="input" type="date" name="from" value="${st.from}"></label>
        <label class="form-row"><span>到</span><input class="input" type="date" name="to" value="${st.to}"></label>
      </div>
      ${cats.length > 1 ? `<div class="form-row"><span>類別</span><div class="seg"><label class="seg-item"><input type="radio" name="cat" value="" checked><span>全部</span></label>${cats.map(([v, l]) => `<label class="seg-item"><input type="radio" name="cat" value="${v}"><span>${l}</span></label>`).join('')}</div></div>` : `<p class="muted">類別：${esc(cats[0][1])}</p>`}
      <div data-out></div>`;
    body.querySelectorAll('input[name=period]').forEach((x) => x.addEventListener('change', () => {
      st.period = x.value;
      body.querySelector('[data-custom]').hidden = x.value !== 'custom';
      if (x.value !== 'custom') { st.from = periods[x.value][1]; st.to = periods[x.value][2]; load(); }
    }));
    ['from', 'to'].forEach((k) => body.querySelector(`input[name=${k}]`).addEventListener('change', (ev) => { st[k] = ev.target.value; if (st.from && st.to) load(); }));
    body.querySelectorAll('input[name=cat]').forEach((x) => x.addEventListener('change', () => { st.cat = x.value; paint(); }));

    function compute() {
      const today = new Date().toISOString().slice(0, 10);
      const cs = d.campaigns.filter((c) => !st.cat || c.category === st.cat);
      const reg = {};
      d.regions.forEach((r) => { reg[r.code] = { r, got: 0, pub: 0, dec: 0, todo: 0, late: 0, n: 0, q: 0, off: 0 }; });
      const acts = new Map();
      cs.forEach((c) => {
        const k = groupKey(c);
        if (!acts.has(k)) acts.set(k, { title: c.title, category: c.category, dates: 0, regions: new Set(), pub: 0, n: 0, q: 0 });
        const a = acts.get(k);
        a.dates++;
        c.regions.forEach((code) => {
          const g = reg[code]; const x = (d.cells[c.id] || {})[code];
          if (!g || !x) return;
          a.regions.add(code);
          if (x.status === 'not-open' || x.status === 'none' || x.status === 'error') { g.off++; return; }
          g.got++;
          const q = x.status === 'declined' || soft(c) ? 0 : Number(x.quota || (c.quotaMode === 'assigned' && c.quotas ? c.quotas[code] : '')) || 0;
          if (x.status === 'published') { g.pub++; a.pub++; }
          else if (x.status === 'declined') g.dec++;
          else if (x.status === 'new' || x.status === 'seen') { if (c.end < today) g.late++; else g.todo++; }
          g.n += x.count || 0; a.n += x.count || 0; g.q += q; a.q += q;
        });
      });
      const rows = Object.values(reg).filter((g) => g.got || g.off);
      return { cs, rows, acts: [...acts.values()].sort((p, q) => q.dates - p.dates || p.title.localeCompare(q.title)) };
    }
    const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—');
    function paint() {
      const out = body.querySelector('[data-out]');
      if (!d) return;
      const { cs, rows, acts } = compute();
      if (!cs.length) { out.innerHTML = '<p class="panel-empty">這段期間沒有送出的分派。</p>'; return; }
      const sum = (k) => rows.reduce((s, g) => s + g[k], 0);
      out.innerHTML = `
        <div class="hq-tiles">
          <div class="hq-tile"><b>${acts.length}</b><span>個活動</span><small>${cs.length} 個日期</small></div>
          <div class="hq-tile"><b>${pct(sum('pub'), sum('got'))}</b><span>放到行事曆</span><small>${sum('pub')}／${sum('got')} 次</small></div>
          <div class="hq-tile"><b>${sum('n')}</b><span>報名人次</span><small>${sum('q') ? `名額 ${sum('q')}・${pct(sum('n'), sum('q'))}` : '　'}</small></div>
          <div class="hq-tile${sum('late') + sum('todo') ? ' is-warn' : ''}"><b>${sum('late') + sum('todo')}</b><span>還沒處理</span><small>${sum('late') ? `其中 ${sum('late')} 次已經過了` : '　'}</small></div>
        </div>
        <div class="admin-actions"><button type="button" class="btn" data-xlsx>⬇ 匯出 Excel</button></div>
        <h3>各區</h3>
        <p class="hint">收到＝分派到這一區的次數（區 × 日期）；放上去的比例越高越配合。「過了沒處理」＝活動日期過了還沒放也沒回不參加。</p>
        <div class="hq-table-wrap"><table class="hq-table hq-stat-table">
          <thead><tr><th>區</th><th>收到</th><th>放到行事曆</th><th>不參加</th><th>還沒處理</th><th>過了沒處理</th><th>報名人次</th><th>名額</th></tr></thead>
          <tbody>${rows.sort((a, b) => b.pub / (b.got || 1) - a.pub / (a.got || 1) || b.n - a.n).map((g) => `<tr>
            <th>${esc(g.r.name)}${g.off && !g.got ? '<small>還沒開通</small>' : ''}</th><td>${g.got}</td>
            <td><b>${g.pub}</b><small>${pct(g.pub, g.got)}</small></td><td>${g.dec || '—'}</td>
            <td>${g.todo ? `<span class="hq-st st-new">${g.todo}</span>` : '—'}</td><td>${g.late ? `<span class="hq-st st-no">${g.late}</span>` : '—'}</td>
            <td><b>${g.n}</b></td><td>${g.q ? `${g.q}<small>${pct(g.n, g.q)}</small>` : '—'}</td></tr>`).join('')}</tbody>
          <tfoot><tr><th>合計</th><td>${sum('got')}</td><td><b>${sum('pub')}</b><small>${pct(sum('pub'), sum('got'))}</small></td><td>${sum('dec')}</td><td>${sum('todo')}</td><td>${sum('late')}</td><td><b>${sum('n')}</b></td><td>${sum('q') || '—'}</td></tr></tfoot>
        </table></div>
        <h3>各活動</h3>
        <div class="hq-table-wrap"><table class="hq-table hq-stat-table">
          <thead><tr><th>活動</th><th>類別</th><th>日期數</th><th>送給幾區</th><th>報名人次</th><th>名額</th></tr></thead>
          <tbody>${acts.map((a) => `<tr><th>${esc(a.title)}</th><td>${esc(catLabel(a.category))}</td><td>${a.dates}</td><td>${a.regions.size}</td><td><b>${a.n}</b></td><td>${a.q ? `${a.q}<small>${pct(a.n, a.q)}</small>` : '—'}</td></tr>`).join('')}</tbody>
        </table></div>`;
      out.querySelector('[data-xlsx]').addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          await loadXlsx();
          const wb = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['區', '收到', '放到行事曆', '比例', '不參加', '還沒處理', '過了沒處理', '報名人次', '名額']].concat(rows.map((g) => [g.r.name, g.got, g.pub, pct(g.pub, g.got), g.dec, g.todo, g.late, g.n, g.q || '']))), '各區');
          XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['活動', '類別', '日期數', '送給幾區', '報名人次', '名額']].concat(acts.map((a) => [a.title, catLabel(a.category), a.dates, a.regions.size, a.n, a.q || '']))), '各活動');
          XLSX.writeFile(wb, `分壇統計_${st.from}_${st.to}${st.cat ? '_' + catLabel(st.cat) : ''}.xlsx`);
        } catch (e) { alert(e.message || '匯出失敗'); }
        btn.disabled = false;
      });
    }
    load();
  }

  /** 「11/22、11/24、11/29⋯共 12 天」 */
  function datesText(items) {
    const ds = items.map((c) => Fmt.shortDate(c.start) + (c.end && c.end !== c.start ? '～' + Fmt.shortDate(c.end) : ''));
    return ds.length > 4 ? ds.slice(0, 3).join('、') + `⋯共 ${ds.length} 個日期` : ds.join('、');
  }
  const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

  /** 同名草稿一起檢查：共同的資料填一次，每個日期可改時間、送給哪幾區，一次送出 */
  async function groupPage(body, guard, key) {
    let data;
    try { data = await Api.admin('hqList', {}); } catch (e) { if (guard(e, body)) return; body.innerHTML = `<p class="form-error">${errHtml(e)}</p>`; return; }
    const g = draftGroups(data.campaigns).find((x) => x.key === key);
    if (!g) { body.innerHTML = '<p class="panel-empty">找不到這一組草稿，可能已經送出或刪掉了。<a href="#/admin">回分派清單</a></p>'; return; }
    const f0 = g.items[0];
    const c = { title: f0.title, category: f0.category, nature: f0.nature, location: f0.location, attire: f0.attire || '', description: f0.description, positions: f0.positions && f0.positions.length ? f0.positions : [{ name: '參加' }], quotaMode: f0.quotaMode || 'none', quotaFirm: f0.quotaFirm !== false, quotas: Object.assign({}, f0.quotas), deadlineDays: f0.deadline ? String(dayDiff(f0.deadline, f0.start)) : '', autoRemind: f0.autoRemind !== false };
    const rows = g.items.map((x) => ({ id: x.id, pick: true, start: x.start, end: x.end, startTime: x.startTime, endTime: x.endTime, regions: x.regions.slice(), description: x.description, source: x.source }));
    const sameDesc = rows.every((r) => r.description === f0.description);
    const regionNames = (codes) => (codes.length === data.targets.length ? '全部 ' + codes.length + ' 區' : codes.length ? data.targets.filter((t) => codes.indexOf(t.code) !== -1).map((t) => t.name.replace(/區$/, '')).join('、') : '還沒選');
    const draw = () => {
      const allRegions = data.targets.filter((t) => rows.some((r) => r.pick && r.regions.indexOf(t.code) !== -1));
      const n = rows.filter((r) => r.pick).length;
      body.innerHTML = `
        <a class="back-link" href="#/admin">‹ 分派清單</a>
        <h2><span class="hq-st st-seen">📝 草稿</span> ${esc(c.title)}${rows.length > 1 ? `<small>（${rows.length} 個日期）</small>` : ''}</h2>
        <p class="notice">📝 各區還看不到。${rows.length > 1 ? '同一個名稱的草稿在這裡<strong>一起檢查一次</strong>：上面共同的資料填一次，下面每個日期確認時間和送給哪幾區，' : '補好說明、了愿項目、名額，確認日期時間，'}再按「送出給各區」。</p>
        <form class="admin-form hq-form" novalidate>
          <label class="form-row"><span>名稱</span><input class="input" name="title" maxlength="40" value="${esc(c.title)}" required></label>
          <div class="form-row"><span>類別（送給各區哪一組的組長）</span><div class="seg">${myCats().map(([v, l]) => `<label class="seg-item"><input type="radio" name="category" value="${v}"${c.category === v ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div></div>
          <label class="form-row"><span>性質</span><select class="input" name="nature">${NATURES[c.category].map((x) => `<option${x === c.nature ? ' selected' : ''}>${x}</option>`).join('')}</select></label>
          <label class="form-row"><span>地點</span><input class="input" name="location" maxlength="40" value="${esc(c.location)}"></label>
          <label class="form-row"><span>服裝（可空白）</span><input class="input" name="attire" maxlength="40" value="${esc(c.attire)}"></label>
          <label class="form-row"><span>說明${sameDesc ? '' : '（每個日期 AI 讀到的不一樣，填了這裡就全部用這段；空白＝各自用原本的）'}</span><textarea class="input textarea" name="description" rows="4" maxlength="2000">${esc(sameDesc ? c.description : '')}</textarea></label>
          <label class="form-row"><span>了愿項目（好幾項用「、」分開；只有一項＝大家都報這個）</span><input class="input" name="positions" value="${esc(c.positions.map((p) => p.name).join('、'))}"></label>
          <label class="form-row"><span>報名截止：活動前幾天（可空白）</span><input class="input" name="deadlineDays" inputmode="numeric" maxlength="2" value="${esc(c.deadlineDays)}" placeholder="例：3"></label>
          <label class="check hq-auto-remind"><input type="checkbox" name="autoRemind"${c.autoRemind ? ' checked' : ''}> 🔔 報名截止前 3 天，自動提醒還沒放、沒報滿的區（沒寫截止就看活動日期）</label>
          <fieldset class="form-block">
            <legend>名額（每個日期都一樣）</legend>
            <div class="seg">${[['none', '不限'], ['assigned', '分壇分配'], ['self', '各區自己報']].map(([v, l]) => `<label class="seg-item"><input type="radio" name="quotaMode" value="${v}"${c.quotaMode === v ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>
            ${c.quotaMode === 'assigned' ? `${firmPick(c.quotaFirm)}<p class="hint">每區每次幾位（空白＝那一區不限）。</p>
              <div class="hq-quotas">${allRegions.map((t) => `<label class="form-row" data-quota-row="${t.code}"><span>${esc(t.name)}</span><input class="input" name="q-${t.code}" inputmode="numeric" maxlength="4" value="${esc(c.quotas[t.code] || '')}"></label>`).join('')}</div>` : ''}
            ${c.quotaMode === 'self' ? '<p class="hint">各區組長放到行事曆時自己填要幾位。</p>' : ''}
          </fieldset>
          <fieldset class="form-block">
            <legend>日期（${n}／${rows.length} 個要送出）</legend>
            <div class="hq-import-dates hq-group-dates">${rows.map((r, i) => `
              <div class="hq-import-row${r.pick ? '' : ' is-off'}" data-i="${i}">
                <label class="check"><input type="checkbox" data-k="pick"${r.pick ? ' checked' : ''} aria-label="送出這一天"></label>
                <div class="hq-import-fields">
                  <div class="hq-import-line hq-import-when">
                    <input class="input" type="date" data-k="start" value="${esc(r.start)}" aria-label="日期">
                    <input class="input" type="date" data-k="end" value="${esc(r.end !== r.start ? r.end : '')}" aria-label="結束日（一天就空白）">
                    <input class="input" data-k="startTime" value="${esc(r.startTime)}" placeholder="開始時間" aria-label="開始時間">
                    <input class="input" data-k="endTime" value="${esc(r.endTime)}" placeholder="結束時間" aria-label="結束時間">
                  </div>
                  <details class="hq-import-to"${r.regions.length ? '' : ' open'}>
                    <summary>📨 送給：<strong${r.regions.length ? '' : ' class="form-error"'}>${esc(regionNames(r.regions))}</strong> <small>✏️ 改</small></summary>
                    <div class="hq-regions">${data.targets.map((t) => `<label class="check"><input type="checkbox" data-row-region="${t.code}"${r.regions.indexOf(t.code) !== -1 ? ' checked' : ''}> ${esc(t.name)}${t.open ? '' : '<small class="muted">（還沒開通）</small>'}</label>`).join('')}</div>
                  </details>
                  ${!sameDesc && r.description ? `<small class="muted">${esc(r.description.slice(0, 80))}</small>` : ''}
                </div>
              </div>`).join('')}</div>
            ${rows.length > 1 ? `<details class="hq-import-to"><summary>📨 全部日期改成送給⋯ <small>✏️</small></summary>
              <div class="hq-regions">${data.targets.map((t) => `<label class="check"><input type="checkbox" data-all-region="${t.code}"> ${esc(t.name)}</label>`).join('')}</div>
              <button type="button" class="btn" data-all-apply>套用到勾選的日期</button></details>` : ''}
          </fieldset>
          <div class="form-error" data-error hidden></div>
          <div class="form-actions"><button type="submit" class="btn btn-primary btn-block"${n ? '' : ' disabled'}>送出給各區（${n} 個日期）</button>
            <button type="button" class="btn btn-block" data-save-draft>📝 先存草稿（不送出）</button>
            <button type="button" class="btn btn-quiet-danger btn-block" data-del>🗑 刪除這${rows.length > 1 ? '一組' : '個'}草稿</button></div>
        </form>`;
      const f = body.querySelector('form');
      const sync = () => {
        ['title', 'nature', 'location', 'attire', 'description', 'deadlineDays'].forEach((k) => { c[k] = f.elements[k].value; });
        c.autoRemind = f.elements.autoRemind.checked;
        c.positions = f.elements.positions.value.split(/[\n、,，]+/).map((x) => x.trim()).filter(Boolean).map((name) => ({ name }));
        f.querySelectorAll('[data-quota-row]').forEach((row) => { c.quotas[row.dataset.quotaRow] = row.querySelector('input').value.trim(); });
      };
      const redraw = () => { sync(); const y = scrollY; draw(); scrollTo(0, y); };
      f.querySelectorAll('input[name=category]').forEach((x) => x.addEventListener('change', () => { sync(); c.category = x.value; c.nature = ''; draw(); }));
      f.querySelectorAll('input[name=quotaMode]').forEach((x) => x.addEventListener('change', () => { sync(); c.quotaMode = x.value; draw(); }));
      f.querySelectorAll('input[name=quotaFirm]').forEach((x) => x.addEventListener('change', () => { c.quotaFirm = x.value === '1'; }));
      f.querySelectorAll('[data-i]').forEach((el) => {
        const r = rows[Number(el.dataset.i)];
        el.querySelectorAll('[data-k]').forEach((inp) => inp.addEventListener('change', () => {
          const k = inp.dataset.k;
          if (k === 'pick') { r.pick = inp.checked; redraw(); return; }
          r[k] = inp.value;
          if ((k === 'startTime' || k === 'endTime') && inp.value) { const t = Fmt.parseTime(inp.value); if (t) { r[k] = t; inp.value = t; } }
        }));
        el.querySelectorAll('[data-row-region]').forEach((inp) => inp.addEventListener('change', () => {
          r.regions = [...el.querySelectorAll('[data-row-region]:checked')].map((y) => y.dataset.rowRegion);
          const s = el.querySelector('summary strong'); s.textContent = regionNames(r.regions); s.className = r.regions.length ? '' : 'form-error';
        }));
      });
      const ap = f.querySelector('[data-all-apply]');
      if (ap) ap.addEventListener('click', () => {
        const codes = [...f.querySelectorAll('[data-all-region]:checked')].map((y) => y.dataset.allRegion);
        if (!codes.length) { alert('請先勾要送給哪幾區'); return; }
        rows.forEach((r) => { if (r.pick) r.regions = codes.slice(); });
        redraw();
      });
      const save = async (draft) => {
        sync();
        const box = body.querySelector('[data-error]');
        box.hidden = true;
        const todo = draft ? rows : rows.filter((r) => r.pick);
        const bad = todo.filter((r) => !r.start || (!draft && !r.regions.length));
        if (bad.length) { box.textContent = bad.some((r) => !r.start) ? '有日期沒填' : '有 ' + bad.length + ' 個日期還沒選送給哪幾區：' + bad.map((r) => Fmt.shortDate(r.start)).join('、'); box.hidden = false; return; }
        const days = Number(c.deadlineDays);
        const t = (v) => { const x = Fmt.parseTime(v); return x === null ? v : x; };
        // 一次送出（hqSaveMany：每一區只叫一次），不用一筆一筆等
        const items = todo.map((r) => ({ id: r.id, title: c.title, category: c.category, nature: c.nature, location: c.location, attire: c.attire, description: c.description.trim() || r.description, positions: c.positions, quotaMode: c.quotaMode, quotaFirm: c.quotaFirm, quotas: c.quotas, autoRemind: c.autoRemind,
          start: r.start, end: r.end || r.start, startTime: t(r.startTime), endTime: t(r.endTime), regions: r.regions, deadline: days > 0 ? addDays(r.start, -days) : '' }));
        if (!draft && !(await clashOk(items))) return; // 撞期提醒（2026/11/23）
        Busy.show(`${draft ? '存草稿' : '送出'}中⋯（${todo.length} 個日期）`);
        try {
          const res = await Api.admin('hqSaveMany', { items, draft });
          Busy.hide();
          const bad = draft ? 0 : res.campaigns.filter((x) => Object.values(x.delivery || {}).some((v) => /^error/.test(v))).length;
          location.hash = '#/admin';
          setTimeout(() => { const b = document.querySelector('[data-body]'); if (b) b.insertAdjacentHTML('afterbegin', `<div class="notice notice-success" role="status"><p>✅ ${draft ? '已存草稿' : '已送出給各區'}：${esc(c.title)} ${res.saved} 個日期。${bad ? `<br>⚠️ 有 ${bad} 個日期某幾區沒送到，點進去看，按「✏️ 修改」再存一次會重送。` : ''}</p></div>`); }, 800);
        } catch (e) {
          Busy.hide();
          if (guard(e)) return;
          box.innerHTML = errHtml(e);
          box.hidden = false;
        }
      };
      f.addEventListener('submit', (ev) => { ev.preventDefault(); save(false); });
      body.querySelector('[data-save-draft]').addEventListener('click', () => save(true));
      body.querySelector('[data-del]').addEventListener('click', async () => {
        if (!(await Confirm.open({ title: `確定要刪除${rows.length > 1 ? '這一組' : '這個'}草稿嗎？`, rows: [['名稱', c.title], ['日期', datesText(rows)]], confirmText: '確定刪除', cancelText: '不要刪除', danger: true }))) return;
        Busy.show('刪除中⋯');
        try {
          await Api.admin('hqDeleteDrafts', { ids: rows.map((r) => r.id) });
          Busy.hide(); location.hash = '#/admin';
        } catch (e) { Busy.hide(); if (!guard(e)) alert(e.message); }
      });
    };
    draw();
  }

  async function form(body, guard, id, tplId) {
    let data, tpls = [];
    try { [data, tpls] = await Promise.all([Api.admin('hqList', {}), id ? [] : Api.admin('hqTemplateList', {}, true).then((x) => x.templates || []).catch(() => [])]); } catch (e) { if (guard(e, body)) return; body.innerHTML = `<p class="form-error">${errHtml(e)}</p>`; return; }
    const old = id ? data.campaigns.find((c) => c.id === id) : null;
    if (id && !old) { body.innerHTML = '<p class="panel-empty">找不到這個分派，可能已經刪掉了。<a href="#/admin">回分派清單</a></p>'; return; }
    if (old && old.status === 'cancelled') { location.replace('#/admin/hq/' + encodeURIComponent(old.id)); return; } // 已取消的不能改
    const tpl = tplId ? tpls.find((t) => t.id === tplId) : null;
    if (tplId && !tpl) { body.innerHTML = '<p class="panel-empty">找不到這個範本，可能已經刪掉了。<a href="#/admin">回分派清單</a></p>'; return; }
    const c = old || (tpl && fromTpl(tpl)) || { title: '', category: myCats()[0][0], nature: '', start: '', end: '', startTime: '', endTime: '', location: '', attire: '', description: '', positions: [{ name: '參加' }], deadline: '', quotaMode: 'none', quotas: {}, regions: data.targets.filter((t) => t.open).map((t) => t.code) };
    const st = { category: c.category, quotaMode: c.quotaMode, quotaFirm: c.quotaFirm !== false };
    let asDraft = false;
    const draw = () => {
      body.innerHTML = `
        <a class="back-link" href="${old ? '#/admin/hq/' + encodeURIComponent(old.id) : '#/admin'}">‹ 返回</a>
        <h2>${old ? '✏️ 修改分派' : '＋ 開新的分派'}</h2>
        ${old && old.status !== 'draft' ? '<p class="notice">存檔後會重新送給各區：已經放到行事曆的區，內容會跟著改；組長後台會看到「分壇有更新」。</p>' : ''}
        ${old && old.status === 'draft' ? '<p class="notice">📝 這是草稿，各區還看不到。補好說明、了愿項目、名額，確認日期時間沒錯，再按「送出給各區」。</p>' : ''}
        ${!old && tpls.length ? `<div class="hq-tpl-pick"><label class="form-row"><span>⭐ 從範本開</span><select class="input" data-tpl-pick><option value="">（不用範本，自己填）</option>${tpls.map((t) => `<option value="${esc(t.id)}"${tpl && tpl.id === t.id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
          ${tpl ? `<p class="hint">已帶入範本「${esc(tpl.name)}」，<strong>填日期</strong>就能送出${tpl.days ? `（${tpl.days + 1} 天的活動，結束日沒填會自動算）` : ''}${tpl.deadlineDays !== '' ? `；報名截止＝活動前 ${tpl.deadlineDays} 天（截止日沒填會自動算）` : ''}。</p>` : ''}</div>` : ''}
        <form class="admin-form hq-form" novalidate>
          <label class="form-row"><span>名稱</span><input class="input" name="title" maxlength="40" value="${esc(c.title)}" placeholder="例：總壇運動會觀禮" required></label>
          <div class="form-row"><span>類別（送給各區哪一組的組長）</span><div class="seg">${myCats().map(([v, l]) => `<label class="seg-item"><input type="radio" name="category" value="${v}"${st.category === v ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div></div>
          <label class="form-row"><span>性質</span><select class="input" name="nature">${NATURES[st.category].map((n) => `<option${n === c.nature ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
          <div class="form-grid-2">
            <label class="form-row"><span>日期</span><input class="input" type="date" name="start" value="${esc(c.start)}" required></label>
            <label class="form-row"><span>結束日（一天的不用填）</span><input class="input" type="date" name="end" value="${esc(c.end && c.end !== c.start ? c.end : '')}"></label>
            <label class="form-row"><span>開始時間</span><input class="input" name="startTime" value="${esc(c.startTime)}" placeholder="例：0830"></label>
            <label class="form-row"><span>結束時間</span><input class="input" name="endTime" value="${esc(c.endTime)}" placeholder="例：1200"></label>
          </div>
          <label class="form-row"><span>地點</span><input class="input" name="location" maxlength="40" value="${esc(c.location)}"></label>
          <label class="form-row"><span>服裝（可空白）</span><input class="input" name="attire" maxlength="40" value="${esc(c.attire)}"></label>
          <label class="form-row"><span>說明</span><textarea class="input textarea" name="description" rows="5" maxlength="2000">${esc(c.description)}</textarea></label>
          <label class="form-row"><span>了愿項目（好幾項用「、」或換行分開；只有一項＝大家都報這個）</span><input class="input" name="positions" value="${esc((c.positions || []).map((p) => p.name).join('、'))}" placeholder="例：參加；或：接待、維安、引導"></label>
          <label class="form-row"><span>報名截止日（可空白）</span><input class="input" type="date" name="deadline" value="${esc(c.deadline)}"></label>
          <label class="check hq-auto-remind"><input type="checkbox" name="autoRemind"${c.autoRemind !== false ? ' checked' : ''}> 🔔 報名截止前 3 天，自動提醒還沒放、沒報滿的區（沒寫截止日就看活動日期）</label>
          <fieldset class="form-block">
            <legend>送給哪幾區</legend>
            <div class="hq-regions">${data.targets.map((t) => `<label class="check"><input type="checkbox" name="regions" value="${t.code}"${c.regions.indexOf(t.code) !== -1 ? ' checked' : ''}> ${esc(t.name)}${t.open ? '' : '<small class="muted">（還沒開通，收不到）</small>'}</label>`).join('')}</div>
            <button type="button" class="link-btn" data-all-regions>全選已開通的</button>
          </fieldset>
          <fieldset class="form-block">
            <legend>名額</legend>
            <div class="seg">${[['none', '不限'], ['assigned', '分壇分配'], ['self', '各區自己報']].map(([v, l]) => `<label class="seg-item"><input type="radio" name="quotaMode" value="${v}"${st.quotaMode === v ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>
            ${st.quotaMode === 'assigned' ? `${firmPick(st.quotaFirm)}<p class="hint">每區填幾位（空白＝那一區不限）。名額是「必須」而且只有一個了愿項目時，名額就是那一項最多幾位。</p>
              <div class="hq-quotas">${data.targets.filter((t) => c.regions.indexOf(t.code) !== -1 || !old).map((t) => `<label class="form-row" data-quota-row="${t.code}"><span>${esc(t.name)}</span><input class="input" name="q-${t.code}" inputmode="numeric" maxlength="4" value="${esc((c.quotas || {})[t.code] || '')}"></label>`).join('')}</div>` : ''}
            ${st.quotaMode === 'self' ? '<p class="hint">各區組長放到行事曆時自己填要幾位，總表看得到。</p>' : ''}
          </fieldset>
          <div class="form-error" data-error hidden></div>
          <div class="form-actions"><button type="submit" class="btn btn-primary btn-block">${old && old.status !== 'draft' ? '存檔並重新送出' : '送出給各區'}</button>
            ${!old || old.status === 'draft' ? '<button type="button" class="btn btn-block" data-save-draft>📝 先存成草稿（不送出）</button>' : ''}</div>
        </form>`;
      const tp = body.querySelector('[data-tpl-pick]');
      if (tp) tp.addEventListener('change', () => { location.hash = tp.value ? '#/admin/hq/tpl/' + encodeURIComponent(tp.value) : '#/admin/hq/new'; });
      const f = body.querySelector('form');
      const sync = () => {
        ['title', 'nature', 'start', 'end', 'startTime', 'endTime', 'location', 'attire', 'description', 'deadline'].forEach((k) => { c[k] = f.elements[k].value; });
        c.autoRemind = f.elements.autoRemind.checked;
        c.positions = f.elements.positions.value.split(/[\n、,，]+/).map((x) => x.trim()).filter(Boolean).map((name) => ({ name }));
        c.regions = [...f.querySelectorAll('input[name=regions]:checked')].map((x) => x.value);
        c.quotas = Object.assign({}, c.quotas);
        f.querySelectorAll('[data-quota-row]').forEach((row) => { c.quotas[row.dataset.quotaRow] = row.querySelector('input').value.trim(); });
      };
      f.querySelectorAll('input[name=category]').forEach((r) => r.addEventListener('change', () => { sync(); st.category = r.value; c.nature = ''; draw(); }));
      f.querySelectorAll('input[name=quotaMode]').forEach((r) => r.addEventListener('change', () => { sync(); st.quotaMode = r.value; draw(); }));
      f.querySelectorAll('input[name=quotaFirm]').forEach((r) => r.addEventListener('change', () => { st.quotaFirm = r.value === '1'; }));
      body.querySelector('[data-all-regions]').addEventListener('click', () => { data.targets.forEach((t) => { const x = f.querySelector(`input[name=regions][value=${t.code}]`); if (x) x.checked = t.open; }); });
      const dr = body.querySelector('[data-save-draft]');
      if (dr) dr.addEventListener('click', () => { asDraft = true; f.requestSubmit(); });
      f.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const draft = asDraft;
        asDraft = false;
        sync();
        if (tpl && c.start) { // 範本：結束日、報名截止日沒填就照範本算
          if (!c.end && tpl.days) c.end = addDays(c.start, tpl.days);
          if (!c.deadline && tpl.deadlineDays !== '') c.deadline = addDays(c.start, -tpl.deadlineDays);
        }
        const t = (v) => { const x = Fmt.parseTime(v); return x === null ? v : x; };
        const campaign = Object.assign({}, c, { id: old ? old.id : undefined, category: st.category, quotaMode: st.quotaMode, quotaFirm: st.quotaFirm, startTime: t(c.startTime), endTime: t(c.endTime), end: c.end || c.start });
        const box = body.querySelector('[data-error]');
        box.hidden = true;
        if (!draft && !(await clashOk([campaign]))) return; // 撞期提醒（2026/11/23）
        if (old && old.status !== 'draft' && !(await withdrawOk(old, campaign.regions))) return; // 取消勾的區：先看那幾區的情形（2026/11/29）
        Busy.show('送出中⋯');
        try {
          const r = await Api.admin('hqSave', { campaign, draft });
          Busy.hide();
          location.hash = '#/admin/hq/' + encodeURIComponent(r.campaign.id);
        } catch (e) {
          Busy.hide();
          if (guard(e)) return;
          box.innerHTML = errHtml(e);
          box.hidden = false;
        }
      });
    };
    draw();
  }

  async function summary(body, guard, id) {
    body.innerHTML = '<p class="panel-empty">問各區的狀況中⋯</p>';
    let data;
    try { data = await Api.admin('hqSummary', { id }); } catch (e) { if (guard(e, body)) return; body.innerHTML = `<p class="form-error">${errHtml(e)}</p><p><a href="#/admin">回分派清單</a></p>`; return; }
    const c = data.campaign;
    const rows = data.regions;
    if (c.status === 'draft') { location.replace('#/admin/hq/group/' + encodeURIComponent(groupKey(c))); return; }
    // 還沒開通、還沒收到的區：名額照分壇分配的寫
    rows.forEach((r) => { if (!r.quota && c.quotaMode === 'assigned' && c.quotas && c.quotas[r.code]) r.quota = c.quotas[r.code]; });
    const qOf = (r) => (r.quota && !soft(c) && r.status !== 'not-open' && r.status !== 'declined' ? Number(r.quota) : 0);
    const totalQ = rows.reduce((n, r) => n + qOf(r), 0);
    const totalN = rows.reduce((n, r) => n + (r.count || 0), 0);
    const rp = (code) => (c.replies || {})[code];
    const replyMini = (code) => { const x = rp(code); if (!x || x.state === 'pending') return ''; return `<small class="hq-reply-mini">💬 ${x.supportN ? '請別區支援 ' + x.supportN + ' 位' : x.quotaAsk ? '申請 ' + x.quotaAsk + ' 位' : esc(x.text.slice(0, 20))} → ${x.state === 'ok' ? (x.supportDone ? '已同意，' + esc(regionNameOf(x.supportDone.to)) + '支援' : x.quotaAsk ? '已同意' : '已回覆') : '不同意'}</small>`; };
    const statusHtml = (r) => { const [l, cls] = STATUS[r.status] || [r.status, '']; return `<span class="hq-st ${cls}">${l}</span>${rp(r.code) && rp(r.code).state === 'pending' ? '<span class="ov-reply" title="有回覆，等分壇回">💬</span>' : ''}${r.status === 'declined' && r.declineReason ? `<small>${esc(r.declineReason)}</small>` : ''}${replyMini(r.code)}${r.syncError ? `<small class="form-error">更新失敗：${esc(r.syncError)}</small>` : ''}`; };
    const rg = replyGroups([c], (code) => (rows.find((x) => x.code === code) || { name: code }).name);
    const future = c.end >= new Date().toISOString().slice(0, 10);
    const gone = c.status === 'cancelled';
    const cancelFail = gone && c.cancelDelivery ? c.regions.filter((r) => /^error/.test(c.cancelDelivery[r] || '')) : [];
    body.innerHTML = `
      <p class="hq-back-row"><a class="back-link" href="#/admin">‹ 分派清單</a><a class="link-btn" href="#/admin/hq/overview/${encodeURIComponent(groupKey(c))}">📊 同名的整組總覽</a></p>
      <h2>${esc(c.title)}</h2>
      <p class="muted">${esc(catLabel(c.category))}・${esc(when(c))}${c.deadline ? '・報名截止 ' + esc(Fmt.shortDate(c.deadline)) : ''}・名額：${esc({ none: '不限', assigned: soft(c) ? '分壇分配（建議）' : '分壇分配（必須）', self: '各區自己報' }[c.quotaMode])}</p>
      ${gone ? `<div class="notice notice-error"><p>🚫 <strong>這個活動已經取消</strong>（${esc(tm(c.cancelledAt))}${c.cancelledBy ? ' ' + esc(c.cancelledBy) : ''}${c.cancelReason ? '：' + esc(c.cancelReason) : ''}）。各區已經放到行事曆的標「取消」，報名名單留著；下面是各區取消時的狀況。</p>
        ${cancelFail.length ? `<p class="form-error">${esc(cancelFail.map(regionNameOf).join('、'))} 當時連不上，還不知道取消了。${readOnly() ? '' : '<button type="button" class="btn" data-cancel-retry>再送一次</button>'}</p>` : ''}</div>` : ''}
      <div class="admin-actions">
        ${readOnly() || gone ? '' : `<a class="btn" href="#/admin/hq/edit/${encodeURIComponent(c.id)}">✏️ 修改</a>`}
        ${readOnly() || !future || gone ? '' : '<button type="button" class="btn btn-primary" data-hqremind>🔔 通知沒處理、沒報滿的區</button>'}
        ${gone ? '' : '<button type="button" class="btn" data-remind>📋 複製提醒文字</button>'}
        <button type="button" class="btn" data-xlsx>⬇ 匯出 Excel</button>
        ${readOnly() ? '' : `<button type="button" class="btn" data-copy>📋 複製成新的分派</button><button type="button" class="btn" data-save-tpl>⭐ 存成範本</button>${gone ? '<button type="button" class="btn btn-quiet-danger" data-del>🗑 從清單拿掉</button>' : '<button type="button" class="btn btn-quiet-danger" data-cancel>🚫 取消這個活動</button>'}`}
      </div>
      ${remindedText([c])}
      ${repliesHtml(rg, false)}
      <div class="hq-total"><strong>${totalN}</strong> 位已報名${totalQ ? `／名額 ${totalQ} 位${totalN < totalQ ? `，還差 <strong>${totalQ - totalN}</strong> 位` : ''}` : ''}</div>
      <div class="hq-table-wrap"><table class="hq-table">
        <thead><tr><th>區</th><th>狀態</th><th>名額</th><th>已報名</th><th>還差</th></tr></thead>
        <tbody>${rows.map((r, i) => `
          <tr class="${r.people && r.people.length ? 'has-people' : ''}" data-row="${i}">
            <td>${esc(r.name)}</td><td>${statusHtml(r)}</td><td>${esc(quotaText(c, r.quota))}</td>
            <td>${r.status === 'published' || (r.people && r.people.length) ? `<button type="button" class="link-btn" data-people="${i}">${r.count} 位 ›</button>` : '—'}</td>
            <td>${r.status === 'published' && qOf(r) ? (qOf(r) > r.count ? `<strong>${qOf(r) - r.count}</strong>` : '✅') : '—'}</td>
          </tr>`).join('')}</tbody></table></div>
      <p class="hint">「還沒看」「看過了，還沒放」的區，家人還報不了名；按「📋 提醒還沒處理的區」複製一段文字傳給那一區的組長。名字不含電話；陪同不算人數。活動不辦了按「🚫 取消這個活動」（各區自動標取消）；只是某一區不用來，按「✏️ 修改」把那一區取消勾選。</p>`;
    bindAnswers(body, rg, () => summary(body, guard, id));
    bindCopy(body, [c]);
    const hr = body.querySelector('[data-hqremind]');
    if (hr) hr.addEventListener('click', () => remindNow([c], () => summary(body, guard, id)));
    body.querySelectorAll('[data-people]').forEach((b) => b.addEventListener('click', () => {
      const r = rows[Number(b.dataset.people)];
      const pm = Modal.open(`<h2 class="modal-title">${esc(r.name)}：${r.count} 位</h2>
        <div class="hq-table-wrap"><table class="hq-table"><thead><tr><th>姓名</th><th>身分</th><th>佛堂</th><th>項目</th></tr></thead>
        <tbody>${r.people.map((p) => `<tr><td>${esc(p.name)}${p.accompany ? '<small>陪同</small>' : ''}</td><td>${esc(p.identity)}</td><td>${esc(p.temple)}</td><td>${esc(p.position)}${c.end !== c.start ? '<small>' + esc(Fmt.shortDate(p.date)) + '</small>' : ''}</td></tr>`).join('')}</tbody></table></div>
        <div class="modal-actions"><button type="button" class="btn btn-block" data-close>關閉</button></div>`);
      pm.el.querySelector('[data-close]').addEventListener('click', () => pm.close());
    }));
    body.querySelector('[data-remind]').addEventListener('click', () => {
      const todo = rows.filter((r) => r.status === 'new' || r.status === 'seen');
      const text = `🙏【宏教分壇分派】${c.title}\n${when(c)}\n\n${todo.length ? todo.map((r) => r.name).join('、') + ' 還沒放到行事曆，請' + catLabel(c.category) + '組長到後台首頁「📥 分壇分派」看一下，放到本區行事曆（或寫原因不參加）。' : '各區都處理好了，感恩 🙏'}`;
      const m = Modal.open(`<h2 class="modal-title">📋 提醒還沒處理的區</h2><p class="modal-note">${todo.length ? `${todo.length} 區還沒處理。複製下面的文字傳給他們的組長：` : '各區都處理好了。'}</p>
        <textarea class="day-text" rows="6" readonly>${esc(text)}</textarea>
        <div class="modal-actions"><button type="button" class="btn btn-primary btn-block" data-copy>複製文字</button><button type="button" class="btn btn-line btn-block" data-line>傳到 LINE</button><button type="button" class="btn btn-block" data-close>關閉</button></div>`);
      m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
      m.el.querySelector('[data-copy]').addEventListener('click', async (ev) => { ev.target.textContent = (await Share.copyText(text)) ? '已複製 ✓' : '請長按框內文字複製'; });
      m.el.querySelector('[data-line]').addEventListener('click', () => window.open('https://line.me/R/msg/text/?' + encodeURIComponent(text), '_blank', 'noopener'));
    });
    body.querySelector('[data-xlsx]').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      try {
        await loadXlsx();
        const wb = XLSX.utils.book_new();
        const head = [['區', '狀態', '名額', '已報名', '還差', '不參加原因']].concat(rows.map((r) => [r.name, (STATUS[r.status] || [r.status])[0], quotaText(c, r.quota), r.status === 'published' ? r.count : '', r.status === 'published' && qOf(r) ? Math.max(0, qOf(r) - r.count) : '', r.declineReason || '']));
        head.push(['合計', '', totalQ || '', totalN, totalQ ? Math.max(0, totalQ - totalN) : '', '']);
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(head), '總計');
        rows.filter((r) => r.people && r.people.length).forEach((r) => {
          XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['姓名', '身分', '佛堂', '了愿項目', '日期', '陪同']].concat(r.people.map((p) => [p.name, p.identity, p.temple, p.position, p.date, p.accompany ? '是' : '']))), r.name.slice(0, 31));
        });
        XLSX.writeFile(wb, `${c.title}_各區報名_${new Date().toISOString().slice(0, 10)}.xlsx`);
      } catch (e) { alert(e.message || '匯出失敗'); }
      btn.disabled = false;
    });
    const cx = body.querySelector('[data-cancel]');
    if (cx) cx.addEventListener('click', () => cancelModal([c], rows, (cc, code) => rows.find((r) => r.code === code), () => summary(body, guard, id)));
    const cr = body.querySelector('[data-cancel-retry]');
    if (cr) cr.addEventListener('click', async () => {
      Busy.show('再送一次⋯');
      try { const r = await Api.admin('hqCancel', { ids: [c.id], reason: c.cancelReason || '' }); Busy.hide(); if (r.failed && r.failed.length) alert(r.failed.join('、') + ' 還是連不上，請稍後再試'); summary(body, guard, id); } catch (e) { Busy.hide(); if (!guard(e)) alert(e.message); }
    });
    if (body.querySelector('[data-del]')) body.querySelector('[data-del]').addEventListener('click', async () => {
      const ok = await Confirm.open({ title: '從分派清單拿掉嗎？', rows: [['名稱', c.title], ['日期', when(c)]], note: '這個活動已經取消，各區也處理好了。拿掉後分壇這裡就看不到它的總表（各區的紀錄不受影響）。', confirmText: '拿掉', cancelText: '不要', danger: true });
      if (!ok) return;
      Busy.show('刪除中⋯');
      try { await Api.admin('hqDelete', { id: c.id }); Busy.hide(); location.hash = '#/admin'; } catch (e) { Busy.hide(); if (!guard(e)) alert(e.message); }
    });
  }


  // ---------- 📄 從檔案匯入行事曆（2026/11/22）：AI 讀檔 → 勾選、修改 → 存成草稿 ----------

  const LUNAR_MONTH = { 正: 1, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 冬: 11, 十二: 12, 臘: 12, 腊: 12 };
  const LUNAR_DAY = (s) => { const m = String(s).match(/^(初|十|廿|二十|三十)?([一二三四五六七八九十])?$/); if (!m) return 0; const n = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }; const head = m[1] || ''; const tail = m[2] ? n[m[2]] : 0; if (head === '初') return tail; if (head === '十') return 10 + tail; if (head === '廿' || head === '二十') return 20 + tail; if (head === '三十') return 30; return tail; };
  /** 農曆「九月十五」「閏六月初一」→ 國曆（lunar-javascript）；換不出來回傳 '' */
  function lunarToSolar(text, year) {
    const m = String(text || '').replace(/\s/g, '').match(/^(閏)?(正|十一|十二|冬|臘|腊|一|二|三|四|五|六|七|八|九|十)月(.+)$/);
    if (!m || !window.Lunar) return '';
    const mo = LUNAR_MONTH[m[2]] * (m[1] ? -1 : 1);
    const d = LUNAR_DAY(m[3]);
    if (!d) return '';
    try { return window.Lunar.fromYmd(Number(year) || new Date().getFullYear(), mo, d).getSolar().toYmd(); } catch (e) { return ''; }
  }
  // 檔案拆成一批一批給 AI 讀：搬到 js/member-file.js（MemberFile.chunksOf；2026/11/26 從檔案帶入舊資料也用）
  const chunksOf = (file, pages, onPage, size) => MemberFile.chunksOf(file, pages, onPage, size);

  async function importPage(body, guard) {
    let data;
    try { data = await Api.admin('hqList', {}); } catch (e) { if (guard(e, body)) return; body.innerHTML = `<p class="form-error">${errHtml(e)}</p>`; return; }
    const today = new Date().toISOString().slice(0, 10);
    let rows = []; // 讀到的活動 { pick, title, category, start, end, startTime, endTime, location, description, uncertain, source }
    const st = { regions: data.targets.filter((t) => t.open).map((t) => t.code) };
    body.innerHTML = `
      <a class="back-link" href="#/admin">‹ 分派清單</a>
      <h2>📄 從檔案匯入行事曆</h2>
      <p class="notice">選分壇的行事曆檔案（PDF、Word、Excel 或照片，掃描的也可以），AI 會整理成一筆一筆的活動。<strong>匯入的先存成草稿，各區還看不到</strong>，補好資料再一筆一筆送出。</p>
      <label class="btn btn-block">📂 選檔案（可以好幾個）<input type="file" accept=".pdf,.docx,.doc,.xlsx,.xls,.csv,.ods,image/*" multiple hidden data-files></label>
      <p class="muted" data-picked></p>
      <div class="form-grid-2">
        <label class="form-row"><span>PDF 只讀第幾頁（可空白＝全部，例：6-8, 13）</span><input class="input" data-pages placeholder="例：6-8"></label>
        <label class="form-row"><span>給 AI 的補充說明（可空白）</span><input class="input" data-hint placeholder="例：只要 115 年的；日期是民國年"></label>
      </div>
      <button type="button" class="btn btn-primary btn-block" data-read disabled>先選檔案，才能開始讀</button>
      <p class="hint">檔案會交給 AI 讀（和各區「從照片新增」一樣）；宏教分壇的勤務工作分配表，AI 會照區名縮寫、志工團／烹飪團組別的對照換成各區，團的工作送給全部的區。AI 可能看錯，日期、時間請一定要看過。人名、電話不會整理進來。</p>
      <div data-progress></div>
      <div data-rows></div>`;
    /** AI 寫的區名（「仁孝」「教志區」「全部」）→ 區代號；「仁孝」這種兩個字的，一個字一區 */
    function regionsOf(names) {
      const out = new Set();
      (Array.isArray(names) ? names : []).forEach((s) => {
        s = String(s || '').replace(/\s/g, '');
        if (!s) return;
        if (/全部|各區/.test(s)) { data.targets.forEach((t) => out.add(t.code)); return; }
        const full = data.targets.find((t) => s === t.name || s + '區' === t.name || '教' + s + '區' === t.name || '教' + s === t.name);
        if (full) { out.add(full.code); return; }
        s.replace(/[教區]/g, '').split('').forEach((ch) => { const t = data.targets.find((y) => y.name === '教' + ch + '區'); if (t) out.add(t.code); });
      });
      return data.targets.map((t) => t.code).filter((c) => out.has(c));
    }
    const regionNames = (codes) => (codes.length === data.targets.length ? '全部 ' + codes.length + ' 區' : codes.length ? data.targets.filter((t) => codes.indexOf(t.code) !== -1).map((t) => t.name.replace(/區$/, '')).join('、') : '還沒選');
    let files = [];
    const fin = body.querySelector('[data-files]');
    fin.addEventListener('change', () => {
      files = [...fin.files];
      body.querySelector('[data-picked]').textContent = files.length ? '已選：' + files.map((f) => f.name).join('、') : '';
      const rb = body.querySelector('[data-read]'); rb.disabled = !files.length; rb.textContent = files.length ? '🔍 開始讀' : '先選檔案，才能開始讀';
    });
    const prog = body.querySelector('[data-progress]');
    body.querySelector('[data-read]').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      const careful = false; // 只用 Gemini Flash（2026/11/27）
      let downgraded = false;
      const errs = [];
      let chunks = [];
      prog.innerHTML = '<p class="muted">準備檔案中⋯</p>';
      for (const f of files) {
        try { chunks = chunks.concat((await chunksOf(f, body.querySelector('[data-pages]').value, (p, n) => { prog.innerHTML = `<p class="muted">準備檔案中⋯（${esc(f.name)} 第 ${p}／${n} 頁）</p>`; }, careful ? { text: 2500, images: 1 } : null)).map((c) => Object.assign(c, { file: f.name }))); } catch (e) { errs.push(e.message || String(e)); }
      }
      const found = [];
      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i];
        const t0 = Date.now(); const paint = () => { prog.innerHTML = `<p class="muted">AI 讀檔中⋯（${i + 1}／${chunks.length}：${esc(c.label)}）已經 ${Math.round((Date.now() - t0) / 1000)} 秒，每一批大約 10～60 秒</p><progress max="${chunks.length}" value="${i}"></progress>`; }; paint(); const tick = setInterval(paint, 1000);
        try {
          const r = await Api.admin('hqImportAi', { images: c.images || [], text: c.text || '', hint: body.querySelector('[data-hint]').value, part: c.label, careful });
          if (r.downgraded) downgraded = true;
          r.items.forEach((x) => found.push(Object.assign({}, x, { source: c.label })));
        } catch (e) {
          if (e.code === 'UNAUTHORIZED') { guard(e); return; }
          const half = MemberFile.splitChunk(c); // 等太久：拆一半再讀
          if (e.code === 'NETWORK' && half) { chunks.splice(i + 1, 0, ...half); continue; }
          errs.push(`${c.label}：${e.code === 'NETWORK' ? '等太久沒有回應（這一批可能太多頁，可以用「只讀第幾頁」分開讀）' : e.message}`);
          if (e.code === 'AI_LIMIT' || e.code === 'CONFIG') break;
        } finally { clearInterval(tick); }
      }
      btn.disabled = false;
      // 整理：農曆換國曆、同名同天只留一筆、過去的不勾
      const seen = new Set();
      rows = found.map((x) => {
        let start = /^\d{4}-\d{2}-\d{2}$/.test(x.start || '') ? x.start : '';
        if (!start && x.lunarDate) start = lunarToSolar(x.lunarDate, x.lunarYear);
        const end = /^\d{4}-\d{2}-\d{2}$/.test(x.end || '') && x.end >= start ? x.end : start;
        const tt = (v) => { const t = Fmt.parseTime(String(v || '')); return t || ''; };
        const named = regionsOf(x.regions);
        return { regions: named.length ? named : st.regions.slice(), byAi: named.length > 0, title: String(x.title || '').trim().slice(0, 40), category: myCats().some(([v]) => v === x.category) ? x.category : myCats()[0][0], start, end, startTime: tt(x.startTime), endTime: tt(x.endTime), location: String(x.location || '').slice(0, 40), description: String(x.description || '').slice(0, 2000), lunar: x.lunarDate || '', uncertain: Array.isArray(x.uncertain) ? x.uncertain.join('；') : '', source: x.source };
      }).filter((x) => { const k = x.title + '|' + x.start; if (!x.title || seen.has(k)) return false; seen.add(k); return true; })
        .sort((a, b) => (a.start || '9999').localeCompare(b.start || '9999'));
      rows.forEach((x) => { x.pick = !!x.start && x.start >= today; });
      prog.innerHTML = (downgraded ? '<p class="notice">Gemini Pro 現在不能用（太忙或額度用完），有幾批改用 Flash，請多核對。</p>' : '') + (errs.length ? `<p class="form-error">${errs.map(esc).join('<br>')}</p>` : '') + `<p>讀到 <strong>${rows.length}</strong> 筆活動${rows.length ? '，看一下、改一下，不要的取消勾選。已經過去的日期先不勾。' : '。'}</p>`;
      drawRows();
    });

    function drawRows() {
      const box = body.querySelector('[data-rows]');
      if (!rows.length) { box.innerHTML = ''; return; }
      const n = rows.filter((x) => x.pick).length;
      const redraw = () => { const y = scrollY; drawRows(); scrollTo(0, y); };
      // 同一個活動名稱（同類別）整理成一組，下面一個日期一行
      const gm = new Map();
      rows.forEach((x, i) => { const k = x.title.replace(/\s/g, '') + '|' + x.category; if (!gm.has(k)) gm.set(k, { items: [] }); gm.get(k).items.push(i); });
      const groups = [...gm.values()];
      groups.forEach((g) => g.items.sort((p, q) => (rows[p].start || '9999').localeCompare(rows[q].start || '9999')));
      groups.sort((p, q) => (rows[p.items[0]].start || '9999').localeCompare(rows[q.items[0]].start || '9999'));
      box.innerHTML = `
        <fieldset class="form-block">
          <legend>預設送給哪幾區</legend>
          <p class="hint">下面同一個名稱的活動整理成一組，每個日期一行。表上沒寫哪一區的都用這裡的設定；表上有寫「輪值區別」的，會自動勾那幾區。每個日期的「送給」可以單獨改，也可以用「這一組全部改成送給⋯」一次改。</p>
          <div class="hq-regions">${data.targets.map((t) => `<label class="check"><input type="checkbox" data-region="${t.code}"${st.regions.indexOf(t.code) !== -1 ? ' checked' : ''}> ${esc(t.name)}${t.open ? '' : '<small class="muted">（還沒開通）</small>'}</label>`).join('')}</div>
        </fieldset>
        <div class="hq-import-list">${groups.map((g, gi) => {
          const on = g.items.filter((x) => rows[x].pick).length;
          const f0 = rows[g.items[0]];
          const srcs = [...new Set(g.items.map((x) => rows[x].source))];
          return `
          <section class="hq-import-group${on ? '' : ' is-off'}" data-g="${gi}">
            <div class="hq-import-head">
              <label class="check" title="整組勾選"><input type="checkbox" data-gk="pick"${on === g.items.length ? ' checked' : ''}${on && on < g.items.length ? ' data-partial' : ''} aria-label="整組勾選"></label>
              <div class="hq-import-fields">
                <input class="input hq-import-title" data-gk="title" value="${esc(f0.title)}" aria-label="活動名稱">
                <div class="hq-import-line">
                  <select class="input" data-gk="category" aria-label="類別">${myCats().map(([v, l]) => `<option value="${v}"${f0.category === v ? ' selected' : ''}>${l}</option>`).join('')}</select>
                  <input class="input" data-gk="location" value="${esc(f0.location)}" placeholder="地點" aria-label="地點">
                </div>
                <small class="muted">${g.items.length} 個日期，勾了 ${on} 個・來源：${esc(srcs.join('、'))}</small>
              </div>
            </div>
            <div class="hq-import-dates">${g.items.map((i) => { const x = rows[i]; return `
              <div class="hq-import-row${x.pick ? '' : ' is-off'}${x.start && x.start < today ? ' is-past' : ''}" data-i="${i}">
                <label class="check"><input type="checkbox" data-k="pick"${x.pick ? ' checked' : ''} aria-label="這一天"></label>
                <div class="hq-import-fields">
                  <div class="hq-import-line hq-import-when">
                    <input class="input" type="date" data-k="start" value="${esc(x.start)}" aria-label="日期">
                    <input class="input" type="date" data-k="end" value="${esc(x.end && x.end !== x.start ? x.end : '')}" aria-label="結束日（一天就空白）">
                    <input class="input" data-k="startTime" value="${esc(x.startTime)}" placeholder="開始時間" aria-label="開始時間">
                    <input class="input" data-k="endTime" value="${esc(x.endTime)}" placeholder="結束時間" aria-label="結束時間">
                  </div>
                  <details class="hq-import-to"${x.regions.length ? '' : ' open'}>
                    <summary>📨 送給：<strong${x.regions.length ? '' : ' class="form-error"'}>${esc(regionNames(x.regions))}</strong>${x.byAi && !x.custom ? '<small class="muted">（表上寫的）</small>' : ''} <small>✏️ 改</small></summary>
                    <div class="hq-regions">${data.targets.map((t) => `<label class="check"><input type="checkbox" data-row-region="${t.code}"${x.regions.indexOf(t.code) !== -1 ? ' checked' : ''}> ${esc(t.name)}</label>`).join('')}</div>
                  </details>
                  ${x.lunar || (x.start && x.start < today) || x.description ? `<small class="muted">${x.lunar ? '農曆' + esc(x.lunar) + (x.start ? '（已換成國曆）' : '（換不出國曆，請自己填日期）') + '・' : ''}${x.start && x.start < today ? '已經過了・' : ''}${esc(x.description.slice(0, 60))}</small>` : ''}
                  ${x.uncertain ? `<small class="form-error">AI 不確定：${esc(x.uncertain)}</small>` : ''}
                </div>
              </div>`; }).join('')}</div>
            ${g.items.length > 1 ? `<details class="hq-import-to hq-import-all">
              <summary>📨 這一組全部改成送給⋯ <small>✏️</small></summary>
              <div class="hq-regions">${data.targets.map((t) => `<label class="check"><input type="checkbox" data-g-region="${t.code}"> ${esc(t.name)}</label>`).join('')}</div>
              <button type="button" class="btn" data-g-apply>套用到這一組勾選的日期</button>
            </details>` : ''}
          </section>`; }).join('')}</div>
        <div class="form-error" data-error hidden></div>
        <button type="button" class="btn btn-primary btn-block" data-save${n ? '' : ' disabled'}>📝 存成草稿（${n} 筆）</button>`;
      box.querySelectorAll('[data-partial]').forEach((el) => { el.indeterminate = true; });
      box.querySelectorAll('[data-g]').forEach((sec) => {
        const g = groups[Number(sec.dataset.g)];
        sec.querySelectorAll('[data-gk]').forEach((el) => el.addEventListener('change', () => {
          const k = el.dataset.gk;
          if (k === 'pick') { g.items.forEach((i) => { rows[i].pick = el.checked; }); redraw(); return; }
          g.items.forEach((i) => { rows[i][k] = k === 'title' ? el.value.trim() : el.value; });
        }));
        const ap = sec.querySelector('[data-g-apply]');
        if (ap) ap.addEventListener('click', () => {
          const codes = [...sec.querySelectorAll('[data-g-region]:checked')].map((y) => y.dataset.gRegion);
          if (!codes.length) { alert('請先勾要送給哪幾區'); return; }
          g.items.forEach((i) => { if (rows[i].pick) { rows[i].regions = codes.slice(); rows[i].custom = true; } });
          redraw();
        });
      });
      box.querySelectorAll('[data-i]').forEach((row) => {
        const x = rows[Number(row.dataset.i)];
        row.querySelectorAll('[data-k]').forEach((el) => el.addEventListener('change', () => {
          const k = el.dataset.k;
          if (k === 'pick') { x.pick = el.checked; redraw(); return; }
          x[k] = el.value;
          if ((k === 'startTime' || k === 'endTime') && el.value) { const t = Fmt.parseTime(el.value); if (t) { x[k] = t; el.value = t; } }
        }));
        row.querySelectorAll('[data-row-region]').forEach((el) => el.addEventListener('change', () => {
          x.regions = [...row.querySelectorAll('[data-row-region]:checked')].map((y) => y.dataset.rowRegion);
          x.custom = true;
          const s = row.querySelector('.hq-import-to summary strong');
          s.textContent = regionNames(x.regions);
          s.className = x.regions.length ? '' : 'form-error';
          const m = row.querySelector('.hq-import-to summary .muted'); if (m) m.remove();
        }));
      });
      box.querySelectorAll('[data-region]').forEach((el) => el.addEventListener('change', () => {
        st.regions = [...box.querySelectorAll('[data-region]:checked')].map((y) => y.dataset.region);
        rows.forEach((x) => { if (!x.byAi && !x.custom) x.regions = st.regions.slice(); });
        redraw();
      }));
      box.querySelector('[data-save]').addEventListener('click', async () => {
        const err = box.querySelector('[data-error]');
        err.hidden = true;
        const items = rows.filter((x) => x.pick).map((x) => ({ title: x.title, category: x.category, start: x.start, end: x.end || x.start, startTime: x.startTime, endTime: x.endTime, location: x.location, description: x.description, positions: [], quotaMode: 'none', regions: x.regions, source: x.source }));
        const noDate = items.filter((x) => !x.start);
        if (noDate.length) { err.textContent = '有 ' + noDate.length + ' 筆沒有日期，請填日期或取消勾選：' + noDate.map((x) => x.title).join('、'); err.hidden = false; return; }
        const noRegion = items.filter((x) => !x.regions.length);
        if (noRegion.length) { err.textContent = '有 ' + noRegion.length + ' 筆還沒選送給哪幾區：' + noRegion.map((x) => x.title).join('、'); err.hidden = false; return; }
        Busy.show('存成草稿中⋯');
        try {
          const r = await Api.admin('hqSaveDrafts', { items });
          Busy.hide();
          location.hash = '#/admin';
          setTimeout(() => { const b = document.querySelector('[data-body]'); if (b) b.insertAdjacentHTML('afterbegin', `<div class="notice notice-success" role="status"><p>✅ 已存成 ${r.saved} 筆草稿。同名的活動已經併成一組，點每一組補說明、了愿項目、名額，一起檢查一次就可以「送出給各區」。</p></div>`); }, 800);
        } catch (e) {
          Busy.hide();
          if (guard(e)) return;
          err.innerHTML = errHtml(e);
          err.hidden = false;
        }
      });
    }
  }


  // ---------- 上下溝通（2026/11/23）：各區回覆、一鍵提醒 ----------

  /** 各區還沒回的回覆：同一區、同一個活動、同一段話併成一組（整組日期一起回的，一次回覆） */
  function replyGroups(cs, nameOf) {
    const m = new Map();
    cs.forEach((c) => Object.entries(c.replies || {}).forEach(([code, rp]) => {
      if (!rp || rp.state !== 'pending') return;
      const k = [code, groupKey(c), rp.text, rp.quotaAsk].join('|');
      if (!m.has(k)) m.set(k, { code, name: nameOf(code), rp, cs: [] });
      m.get(k).cs.push(c);
    }));
    const gs = [...m.values()];
    gs.forEach((g) => g.cs.sort((a, b) => a.start.localeCompare(b.start)));
    return gs.sort((a, b) => b.rp.at.localeCompare(a.rp.at));
  }
  const replyAsk = (rp) => (rp.supportN ? `🤝 人手不夠，想請別區支援 <b>${rp.supportN} 位</b>${rp.quotaWas ? `（本區名額 ${rp.quotaWas} 位）` : ''}${rp.supportTo ? `，希望由<b>${esc(regionNameOf(rp.supportTo))}</b>支援` : '，由分壇決定哪一區'}`
    : rp.quotaAsk ? `想把名額${rp.quotaWas ? `從 ${rp.quotaWas} 位` : ''}改成 <b>${rp.quotaAsk} 位</b>` : '');
  function repliesHtml(groups, showTitle) {
    if (!groups.length) return '';
    return `<section class="hq-replies" aria-label="各區回覆">
      <h3>💬 各區回覆：${groups.length} 則等分壇回</h3>
      ${groups.map((g, i) => `<div class="hq-reply">
        <div class="hq-reply-head"><strong>${esc(g.name)}</strong>${showTitle ? `<span>${esc(g.cs[0].title)}</span>` : ''}<small>${esc(datesText(g.cs))}・${esc(g.rp.by || '')} ${esc(tm(g.rp.at))}</small></div>
        ${g.rp.quotaAsk || g.rp.supportN ? `<p class="hq-reply-ask">📝 ${replyAsk(g.rp)}</p>` : ''}
        ${g.rp.text ? `<p class="hq-reply-text">${esc(g.rp.text).replace(/\n/g, '<br>')}</p>` : ''}
        ${readOnly() ? '' : `<button type="button" class="btn btn-primary" data-answer="${i}">回覆${esc(g.name)} ›</button>`}
      </div>`).join('')}
    </section>`;
  }
  /** 回覆按鈕：開回覆視窗，送出後 done() 重畫 */
  function bindAnswers(root, groups, done) {
    root.querySelectorAll('[data-answer]').forEach((b) => b.addEventListener('click', () => answerModal(groups[Number(b.dataset.answer)], done)));
  }
  function answerModal(g, done) {
    const rp = g.rp;
    const m = Modal.open(`<h2 class="modal-title">💬 回覆${esc(g.name)}</h2>
      <p class="modal-note">${esc(g.cs[0].title)}・${esc(datesText(g.cs))}</p>
      <div class="hq-reply hq-reply-in-modal">
        ${rp.quotaAsk || rp.supportN ? `<p class="hq-reply-ask">📝 ${replyAsk(rp)}</p>` : ''}
        ${rp.text ? `<p class="hq-reply-text">${esc(rp.text).replace(/\n/g, '<br>')}</p>` : ''}
      </div>
      ${rp.supportN ? `<label class="form-row"><span>由哪一區支援這 ${rp.supportN} 位</span><select class="input" data-support-to><option value="">請選</option>${regionList().filter(([c]) => c !== g.code).map(([c, n]) => `<option value="${c}"${c === rp.supportTo ? ' selected' : ''}>${esc(n)}${c === rp.supportTo ? '（' + esc(g.name) + '希望的）' : ''}</option>`).join('')}</select></label>
        <p class="hint">同意後：${g.cs[0].quotaMode === 'assigned' ? `${esc(g.name)}的名額減 ${rp.supportN} 位，選的那一區加 ${rp.supportN} 位` : `請選的那一區多派 ${rp.supportN} 位（名額不限，名額不用動）`}；還沒收到這個分派的會一起送過去，組長手機會收到通知。</p>` : ''}
      <label class="form-row"><span>回覆給${esc(g.name)}（${rp.quotaAsk || rp.supportN ? '不同意的話請寫原因' : '可空白'}）</span><textarea class="input textarea" data-answer-text rows="3" maxlength="300"></textarea></label>
      <div class="form-error" data-error hidden></div>
      <div class="modal-actions">
        ${rp.supportN ? `<button type="button" class="btn btn-primary btn-block" data-ok>✅ 同意，${rp.supportN} 位改由選的區支援</button>
          <button type="button" class="btn btn-block btn-quiet-danger" data-no>不同意，名額維持原本的</button>`
        : rp.quotaAsk ? `<button type="button" class="btn btn-primary btn-block" data-ok>✅ 同意，名額改成 ${rp.quotaAsk} 位</button>
          <button type="button" class="btn btn-block btn-quiet-danger" data-no>不同意，名額維持原本的</button>`
        : '<button type="button" class="btn btn-primary btn-block" data-ok>💬 送出回覆</button>'}
        <button type="button" class="btn btn-block" data-close>返回</button>
      </div>`);
    m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
    const box = m.el.querySelector('[data-error]');
    const send = async (ok) => {
      box.hidden = true;
      Busy.show('回覆中⋯');
      try {
        const st = m.el.querySelector('[data-support-to]');
        if (ok && st && !st.value) throw new Error('請選由哪一區支援');
        await Api.admin('hqAnswer', { ids: g.cs.map((c) => c.id), region: g.code, ok, answer: m.el.querySelector('[data-answer-text]').value, supportTo: st ? st.value : undefined });
        Busy.hide();
        m.close();
        done();
      } catch (e) { Busy.hide(); box.innerHTML = errHtml(e); box.hidden = false; }
    };
    m.el.querySelector('[data-ok]').addEventListener('click', () => send(true));
    const no = m.el.querySelector('[data-no]');
    if (no) no.addEventListener('click', () => send(false));
  }
  /** 這支手機要不要收「分壇通知」（分壇：各區回覆；各區：分派、公告、回覆、提醒） */
  async function drawWatch(el, guard, hq) {
    if (!el) return;
    const st = window.PushPage ? PushPage.canNotify() : 'unsupported';
    if (st !== 'ok') { el.innerHTML = '<p class="hint">🔔 分壇通知：這支手機還不能收通知（iPhone 要先加到主畫面；或通知被封鎖）。</p>'; return; }
    const what = hq ? '各區回覆分派時' : '分壇送來分派、公告、回覆或提醒時';
    const paint = (on) => {
      el.innerHTML = on
        ? `<p class="venue-watch-on">🔔 ${what}，這支手機會收到通知 <button type="button" class="link-btn" data-off>關閉</button></p>`
        : `<p class="hint">🔔 想在${what}用手機收到通知？</p><button type="button" class="btn" data-on>開啟分壇通知</button>`;
      const a = el.querySelector('[data-on]');
      const b = el.querySelector('[data-off]');
      if (a) a.addEventListener('click', () => set(true));
      if (b) b.addEventListener('click', () => set(false));
    };
    const set = async (value) => {
      try {
        const endpoint = await PushPage.ensureSub();
        paint((await Api.admin('adminHqWatch', { endpoint, on: value })).on);
      } catch (e) {
        if (guard && guard(e)) return;
        el.insertAdjacentHTML('beforeend', `<p class="form-error">${esc(e.message || '設定失敗')}</p>`);
      }
    };
    const sub = await PushPage.currentSub();
    if (!sub) { paint(false); return; }
    try { paint((await Api.admin('adminHqWatch', { endpoint: sub.endpoint }, true)).on); } catch (e) { paint(false); }
  }
  /** 「🔔 上次提醒：11/23 07:00（自動）」 */
  function remindedText(cs) {
    const r = cs.map((c) => c.reminded).filter(Boolean).sort((a, b) => b.at.localeCompare(a.at))[0];
    return r ? `<p class="muted hq-reminded">🔔 上次提醒：${esc(tm(r.at))}（${r.auto ? '截止前自動提醒' : esc(r.by)}）</p>` : '';
  }
  /** 🔔 通知沒處理、沒報滿的區（各區組長的後台和手機都會收到） */
  async function remindNow(cs, done) {
    const ok = await Confirm.open({ title: '要通知沒處理、沒報滿的區嗎？', rows: [['活動', cs[0].title], ['日期', datesText(cs)]],
      note: '系統會問各區的狀況，只通知「還沒放到行事曆」或「名額還沒報滿」的區：那一區組長的後台會出現提醒，開了通知的手機也會收到。', confirmText: '🔔 通知', cancelText: '先不要' });
    if (!ok) return;
    Busy.show('通知各區中⋯');
    let r;
    try { r = await Api.admin('hqRemind', { ids: cs.map((c) => c.id) }); Busy.hide(); } catch (e) { Busy.hide(); alert(e.message || '通知失敗'); return; }
    const m = Modal.open(`<h2 class="modal-title">🔔 ${r.regions.length ? `已通知 ${r.regions.length} 區` : '不用通知'}</h2>
      ${r.regions.length ? `<ul class="hq-remind-list">${r.regions.map((x) => `<li><strong>${esc(x.name)}</strong>：${x.error ? `<span class="form-error">沒送到（${esc(x.error)}）</span>` : `${x.n} 個日期${x.phones ? `・${x.phones} 支手機收到通知` : '・後台看得到（沒有手機開通知）'}`}</li>`).join('')}</ul>
        <p class="modal-note">各區組長在「📥 分壇分派」頁最下面開「分壇通知」，手機才收得到；沒開的打開後台也看得到提醒。</p>`
      : '<p class="modal-note">各區都放到行事曆、名額也都報滿了 🙏</p>'}
      <div class="modal-actions"><button type="button" class="btn btn-block" data-close>關閉</button></div>`);
    m.el.querySelector('[data-close]').addEventListener('click', () => { m.close(); done(); });
  }

  // ---------- 📢 分壇公告（2026/11/23）：不是活動、只是通知的事，發給選的區；各區按「知道了」這裡看得到已讀 ----------

  async function noticePage(body, guard) {
    let d;
    try { d = await Api.admin('hqNoticeList', {}); } catch (e) { if (guard(e, body)) return; body.innerHTML = `<p class="form-error">${errHtml(e)}</p>`; return; }
    const role = d.role;
    const canEdit = (cat) => !readOnly() && (role === '總管理者' || (!!cat && cat === role));
    const nameOf = (code) => (d.targets.find((t) => t.code === code) || { name: code }).name;
    const catText = (cat) => (cat ? catLabel(cat) + '組長' : '全部組長');
    const reload = () => noticePage(body, guard);
    body.innerHTML = `
      <h2>📢 分壇公告</h2>
      <p class="hint">不是活動、只是要讓各區知道的事（規定、通知、開會），發給選的區。各區組長在後台「📥 分壇分派」最上面看到，按「知道了」這裡就顯示已讀；改了內容各區要重新看。</p>
      ${readOnly() ? '' : '<div class="admin-actions"><button type="button" class="btn btn-primary" data-new>＋ 發公告</button></div>'}
      ${d.notices.length ? `<div class="hq-notices">${d.notices.map((n, i) => {
        const dl = n.delivery || {};
        const reads = n.reads || {};
        const got = n.regions.filter((r) => dl[r] === 'ok' || reads[r]);
        const read = got.filter((r) => reads[r]);
        const unread = got.filter((r) => !reads[r]);
        const off = n.regions.filter((r) => got.indexOf(r) === -1);
        return `<article class="hq-notice">
          <div class="hq-notice-head"><strong>${esc(n.title)}</strong><small>給${esc(catText(n.category))}・${esc(tm(n.updatedAt))}${n.updatedAt !== n.createdAt ? '（改過）' : ''}</small></div>
          ${n.body ? `<p class="hq-notice-body">${esc(n.body).replace(/\n/g, '<br>')}</p>` : ''}
          <p class="hq-notice-read"><b>已讀 ${read.length}／${got.length} 區</b>${unread.length ? `・還有 ${unread.length} 區沒看` : got.length ? '・都看過了 ✅' : ''}</p>
          <div class="hq-chips">${read.map((r) => `<span class="hq-chip is-read" title="${esc((reads[r].by || '') + ' ' + tm(reads[r].at))}">✓ ${esc(nameOf(r))}</span>`).join('')}${unread.map((r) => `<span class="hq-chip is-unread">${esc(nameOf(r))}</span>`).join('')}${off.map((r) => `<span class="hq-chip is-off">${esc(nameOf(r))}（${dl[r] === 'not-open' ? '還沒開通' : '沒送到'}）</span>`).join('')}</div>
          ${canEdit(n.category) ? `<div class="admin-actions"><button type="button" class="btn" data-edit="${i}">✏️ 修改</button><button type="button" class="btn btn-quiet-danger" data-del="${i}">🗑 刪除</button></div>` : ''}
        </article>`; }).join('')}</div>` : '<p class="panel-empty">還沒有公告。</p>'}`;
    const nb = body.querySelector('[data-new]');
    if (nb) nb.addEventListener('click', () => noticeForm(d, null, reload));
    body.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => noticeForm(d, d.notices[Number(b.dataset.edit)], reload)));
    body.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      const n = d.notices[Number(b.dataset.del)];
      if (!(await Confirm.open({ title: '確定要刪除這則公告嗎？', rows: [['標題', n.title]], note: '各區的後台也會一起拿掉。', confirmText: '確定刪除', cancelText: '不要刪除', danger: true }))) return;
      Busy.show('刪除中⋯');
      try { await Api.admin('hqNoticeDelete', { id: n.id }); Busy.hide(); reload(); } catch (e) { Busy.hide(); if (!guard(e)) alert(e.message); }
    }));
  }
  function noticeForm(d, n, done) {
    const role = d.role;
    const cats = role === '總管理者' ? [['', '全部']].concat(CATS) : [[role, catLabel(role)]];
    const cur = n ? n.category : cats[0][0];
    const regions = n ? n.regions : d.targets.filter((t) => t.open).map((t) => t.code);
    const m = Modal.open(`<h2 class="modal-title">${n ? '✏️ 修改公告' : '📢 發公告'}</h2>
      <form class="admin-form" novalidate>
        <label class="form-row"><span>標題</span><input class="input" name="title" maxlength="40" value="${esc(n ? n.title : '')}" placeholder="例：12 月分壇會議改到週六" required></label>
        <label class="form-row"><span>內容（可空白）</span><textarea class="input textarea" name="body" rows="6" maxlength="2000">${esc(n ? n.body : '')}</textarea></label>
        ${cats.length > 1 ? `<div class="form-row"><span>給哪一組的組長看</span><div class="seg">${cats.map(([v, l]) => `<label class="seg-item"><input type="radio" name="category" value="${v}"${cur === v ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div></div>` : `<p class="muted">給${esc(cats[0][1])}組長看</p>`}
        <fieldset class="form-block"><legend>發給哪幾區</legend>
          <div class="hq-regions">${d.targets.map((t) => `<label class="check"><input type="checkbox" name="regions" value="${t.code}"${regions.indexOf(t.code) !== -1 ? ' checked' : ''}> ${esc(t.name)}${t.open ? '' : '<small class="muted">（還沒開通）</small>'}</label>`).join('')}</div>
          <button type="button" class="link-btn" data-all>全選已開通的</button></fieldset>
        ${n ? '<p class="hint">只改發給哪幾區，已讀的留著；改了標題或內容，各區要重新看。</p>' : '<p class="hint">開了「分壇通知」的組長手機會收到通知。</p>'}
        <div class="form-error" data-error hidden></div>
        <div class="modal-actions"><button type="submit" class="btn btn-primary btn-block">${n ? '存檔並重新送出' : '📢 發出公告'}</button><button type="button" class="btn btn-block" data-close>返回</button></div>
      </form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
    m.el.querySelector('[data-all]').addEventListener('click', () => d.targets.forEach((t) => { const x = f.querySelector(`input[name=regions][value=${t.code}]`); if (x) x.checked = t.open; }));
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const box = f.querySelector('[data-error]');
      box.hidden = true;
      const cat = f.querySelector('input[name=category]:checked');
      const notice = { id: n ? n.id : undefined, title: f.elements.title.value, body: f.elements.body.value, category: cat ? cat.value : cats[0][0], regions: [...f.querySelectorAll('input[name=regions]:checked')].map((x) => x.value) };
      Busy.show(n ? '存檔中⋯' : '發出中⋯');
      try { await Api.admin('hqNoticeSave', { notice }); Busy.hide(); m.close(); done(); } catch (e) { Busy.hide(); box.innerHTML = errHtml(e); box.hidden = false; }
    });
  }


  // ---------- ⭐ 固定活動範本、📋 複製成新的分派（2026/11/23） ----------

  const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
  /** 往後一年：國曆同一天（2/29 → 2/28）或農曆同一天（閏月當平常月，三十沒有就用廿九） */
  function nextYear(ymd, lunar) {
    const [y, m, d] = ymd.split('-').map(Number);
    if (lunar && window.Solar && window.Lunar) {
      try {
        const l = window.Solar.fromYmd(y, m, d).getLunar();
        const mo = Math.abs(l.getMonth());
        let day = l.getDay();
        for (; day >= 28; day--) {
          try { return window.Lunar.fromYmd(l.getYear() + 1, mo, day).getSolar().toYmd(); } catch (e) { /* 這個月沒有三十：往前一天 */ }
        }
        return window.Lunar.fromYmd(l.getYear() + 1, mo, day).getSolar().toYmd();
      } catch (e) { /* 換不出來就用國曆 */ }
    }
    const last = new Date(Date.UTC(y + 1, m, 0)).getUTCDate();
    return `${y + 1}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
  }

  /** ⭐ 存成範本：名稱、類別、時間、地點、說明、了愿項目、名額、送給哪幾區、截止前幾天（不含日期） */
  function saveTplModal(cs, done) {
    const c = cs[0];
    const dd = c.deadline ? dayDiff(c.deadline, c.start) : '';
    const m = Modal.open(`<h2 class="modal-title">⭐ 存成固定活動範本</h2>
      <p class="modal-note">每年（或常常）都有的活動，存成範本，下次按「⭐ 從範本開」帶入名稱、類別、時間、地點、說明、了愿項目、名額、送給哪幾區，只要填日期就能送出。</p>
      <form class="admin-form" novalidate>
        <label class="form-row"><span>範本名稱</span><input class="input" name="name" maxlength="40" value="${esc(c.title)}"></label>
        <dl class="modal-rows">
          <div><dt>類別</dt><dd>${esc(catLabel(c.category))}${c.nature ? `（性質：${esc(c.nature)}）` : ''}</dd></div>
          <div><dt>時間、地點</dt><dd>${esc([c.startTime ? c.startTime + (c.endTime ? '–' + c.endTime : '') : '', c.location].filter(Boolean).join('・') || '（沒填）')}</dd></div>
          <div><dt>送給</dt><dd>${c.regions.length} 區・名額${esc({ none: '不限', assigned: '分壇分配', self: '各區自己報' }[c.quotaMode])}</dd></div>
          <div><dt>報名截止</dt><dd>${dd === '' ? '不設' : `活動前 ${dd} 天`}</dd></div>
        </dl>
        <div class="form-error" data-error hidden></div>
        <div class="modal-actions"><button type="submit" class="btn btn-primary btn-block">⭐ 存成範本</button><button type="button" class="btn btn-block" data-close>返回</button></div>
      </form>`);
    m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
    const f = m.el.querySelector('form');
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const box = f.querySelector('[data-error]');
      box.hidden = true;
      Busy.show('存範本中⋯');
      try {
        await Api.admin('hqTemplateSave', { template: Object.assign({}, c, { id: undefined, name: f.elements.name.value, deadlineDays: dd }) });
        Busy.hide();
        m.close();
        done();
      } catch (e) { Busy.hide(); box.innerHTML = errHtml(e); box.hidden = false; }
    });
  }

  /** 📋 複製成新的分派：日期往後一年（國曆或農曆同一天）或往後幾天，先存成草稿，再到草稿頁檢查、送出 */
  function copyModal(cs) {
    const st = { mode: 'year', days: 7 };
    const shift = (ymd) => (st.mode === 'year' ? nextYear(ymd, false) : st.mode === 'lunar' ? nextYear(ymd, true) : addDays(ymd, st.days));
    const m = Modal.open(`<h2 class="modal-title">📋 複製成新的分派</h2>
      <p class="modal-note">${esc(cs[0].title)}・${cs.length} 個日期。內容、名額、送給哪幾區照抄，<strong>先存成草稿</strong>（各區還看不到），到草稿頁改日期、檢查後再送出。</p>
      <form class="admin-form" novalidate>
        <fieldset class="form-block"><legend>新的日期</legend><div class="hq-radio-list">${[['year', '明年・國曆同一天', '例：2026/3/7 → 2027/3/7'], ['lunar', '明年・農曆同一天', '法會、初一十五這種看農曆的'], ['days', '往後幾天', '例：下個月同一個星期幾＝往後 28 天']].map(([v, l, h]) => `<label class="check"><input type="radio" name="mode" value="${v}"${v === st.mode ? ' checked' : ''}> <span><b>${l}</b><small class="muted">${h}</small></span></label>`).join('')}</div></fieldset>
        <label class="form-row" data-days hidden><span>往後幾天</span><input class="input" name="days" inputmode="numeric" maxlength="3" value="${st.days}"></label>
        <fieldset class="form-block"><legend>要複製的日期</legend><div class="hq-copy-dates" data-list></div></fieldset>
        <div class="form-error" data-error hidden></div>
        <div class="modal-actions"><button type="submit" class="btn btn-primary btn-block">📋 複製成草稿</button><button type="button" class="btn btn-block" data-close>返回</button></div>
      </form>`);
    const f = m.el.querySelector('form');
    const picked = cs.map(() => true);
    const paint = () => {
      f.querySelector('[data-list]').innerHTML = cs.map((c, i) => `<label class="check"><input type="checkbox" data-pick="${i}"${picked[i] ? ' checked' : ''}> ${esc(Fmt.shortDate(c.start))} → <b>${esc(Fmt.shortDate(shift(c.start)))}</b><small class="muted">${esc(shift(c.start).slice(0, 4))}</small></label>`).join('');
      f.querySelectorAll('[data-pick]').forEach((x) => x.addEventListener('change', () => { picked[Number(x.dataset.pick)] = x.checked; }));
    };
    paint();
    m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
    f.querySelectorAll('input[name=mode]').forEach((x) => x.addEventListener('change', () => { st.mode = x.value; f.querySelector('[data-days]').hidden = st.mode !== 'days'; paint(); }));
    f.elements.days.addEventListener('input', () => { st.days = Math.max(1, Number(f.elements.days.value) || 1); paint(); });
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const box = f.querySelector('[data-error]');
      box.hidden = true;
      const todo = cs.filter((c, i) => picked[i]);
      if (!todo.length) { box.textContent = '請勾要複製的日期'; box.hidden = false; return; }
      const items = todo.map((c) => {
        const start = shift(c.start);
        return Object.assign({}, c, { id: undefined, start, end: addDays(start, dayDiff(c.start, c.end || c.start)), deadline: c.deadline ? addDays(start, -dayDiff(c.deadline, c.start)) : '', source: '複製自 ' + c.start });
      });
      Busy.show(`複製中⋯（${items.length} 個日期）`);
      try {
        await Api.admin('hqSaveDrafts', { items });
        Busy.hide();
        m.close();
        location.hash = '#/admin/hq/group/' + encodeURIComponent(groupKey(cs[0]));
      } catch (e) { Busy.hide(); box.innerHTML = errHtml(e); box.hidden = false; }
    });
  }

  /** 範本 → 表單的欄位（日期之後填） */
  function fromTpl(t) {
    return { title: t.title, category: t.category, nature: t.nature, start: '', end: '', startTime: t.startTime || '', endTime: t.endTime || '', location: t.location || '', attire: t.attire || '', description: t.description || '',
      positions: (t.positions || []).length ? t.positions : [{ name: '參加' }], deadline: '', quotaMode: t.quotaMode || 'none', quotaFirm: t.quotaFirm !== false, quotas: Object.assign({}, t.quotas), regions: (t.regions || []).slice(), autoRemind: t.autoRemind !== false };
  }

  /** 總表、整組總覽的「📋 複製成新的分派」「⭐ 存成範本」 */
  function bindCopy(root, cs) {
    const a = root.querySelector('[data-copy]');
    if (a) a.addEventListener('click', () => copyModal(cs));
    const b = root.querySelector('[data-save-tpl]');
    if (b) b.addEventListener('click', () => saveTplModal(cs, () => root.insertAdjacentHTML('afterbegin', '<div class="notice notice-success" role="status"><p>⭐ 已存成範本。下次在分派清單的「⭐ 固定活動範本」點它，或開新的分派時「⭐ 從範本開」。</p></div>')));
  }

  window.HqAdminPage = { show };

  // =====================================================================
  // 各區：📥 分壇分派
  // =====================================================================

  let inboxMemo = null;
  const pendingOf = (x) => x.status === 'new' || x.status === 'seen' || x.updated;
  const answeredOf = (x) => !!(x.reply && x.reply.state !== 'pending' && !x.reply.seen);
  /** 首頁、分頁的件數：待處理的分派、沒看的公告、分壇的新回覆（一組算一則） */
  const todoCount = (d) => d.items.filter(pendingOf).length + (d.notices || []).filter((n) => !n.readAt).length + inboxGroups(d.items.filter(answeredOf)).length;

  /** 後台首頁最上面：有待處理的才顯示 */
  /** 收件匣依名稱＋類別分組（同名的好幾個日期一組），組照最早日期排 */
  function inboxGroups(items) {
    const m = new Map();
    items.forEach((x) => { const k = x.c.title.replace(/\s/g, '') + '|' + x.c.category; if (!m.has(k)) m.set(k, []); m.get(k).push(x); });
    const gs = [...m.values()];
    gs.forEach((g) => g.sort((a, b) => a.c.start.localeCompare(b.c.start)));
    return gs.sort((a, b) => ((b.some(pendingOf)) - (a.some(pendingOf))) || a[0].c.start.localeCompare(b[0].c.start));
  }
  const shortDates = (xs, max) => { const ds = xs.map((x) => Fmt.shortDate(x.c.start).replace(/（.）/, '')); return ds.length > max ? ds.slice(0, max).join('、') + `⋯等 ${ds.length} 天` : ds.join('、'); };

  /** 後台首頁最上面：有待處理的才顯示 */
  async function mount(box, guard) {
    if (!box) return;
    const paint = (d) => {
      if (!box.isConnected || !d) return;
      const todo = d.items.filter(pendingOf);
      const unread = (d.notices || []).filter((n) => !n.readAt);
      const ans = inboxGroups(d.items.filter(answeredOf));
      if (!todo.length && !unread.length && !ans.length) { box.innerHTML = ''; return; }
      const gs = inboxGroups(todo);
      const head = [todo.length ? `${todo.length} 件分派待處理` : '', unread.length ? `${unread.length} 則公告還沒看` : '', ans.length ? `${ans.length} 則分壇回覆` : ''].filter(Boolean).join('、');
      box.innerHTML = `<div class="hq-alert" role="status">
          <div class="hq-alert-head"><span class="hq-alert-icon" aria-hidden="true">!</span>
            <div><strong>${esc(d.hqName)}：${head}</strong><small>${todo.length ? '看過按「放到本區行事曆」家人才報得了名' : '點下面的按鈕去看'}</small></div></div>
          <ul class="hq-alert-list">${unread.slice(0, 2).map((n) => `<li><span class="hq-alert-title">📢 ${esc(n.title)}<small>公告</small></span></li>`).join('')}${ans.slice(0, 2).map((g) => `<li><span class="hq-alert-title">💬 ${esc(g[0].c.title)}<small>分壇回覆</small></span><span class="hq-alert-dates">${esc(answerText(g[0].reply))}</span></li>`).join('')}${gs.slice(0, 4).map((g) => { const t = g.filter(pendingOf); const cx = t.some((x) => x.status === 'cancelled'); const wd = t.some((x) => x.status === 'withdrawn'); const upd = t.some((x) => x.updated && x.status === 'published'); const icon = cx ? '🚫 ' : wd ? '↩️ ' : upd ? '🔄 ' : ''; const why = cx ? '（分壇已取消）' : wd ? '（分壇已收回）' : upd ? '（分壇有更新）' : ''; return `<li>
            <span class="hq-alert-title">${icon}${esc(g[0].c.title)}<small>${esc(catLabel(g[0].c.category))}</small></span>
            <span class="hq-alert-dates">${t.length > 1 ? `<b>${t.length} 個日期</b>：` : ''}${esc(shortDates(t, 4))}${why}</span></li>`; }).join('')}
            ${gs.length > 4 ? `<li class="muted">還有 ${gs.length - 4} 個活動⋯</li>` : ''}</ul>
          <a class="btn btn-primary hq-alert-btn" href="#/admin/hqinbox">📥 去${todo.length ? '處理分派' : '看看'} ›</a></div>`;
    };
    paint(inboxMemo);
    try { inboxMemo = await Api.admin('adminHqInbox', {}, true); paint(inboxMemo); } catch (e) { /* 讀不到就不顯示 */ }
  }

  /** 後台上方的「📥 分壇分派」分頁：有分派才出現，有待處理的加紅色驚嘆號和件數 */
  async function tab(el) {
    if (!el) return;
    const paint = (d) => {
      if (!el.isConnected || !d) return;
      if (!d.items.length && !(d.notices || []).length) { el.hidden = true; return; }
      const n = todoCount(d);
      el.hidden = false;
      el.innerHTML = `📥 分壇分派${n ? `<span class="tab-alert" aria-label="${n} 件待處理">! ${n}</span>` : ''}`;
    };
    paint(inboxMemo);
    try { inboxMemo = await Api.admin('adminHqInbox', {}, true); paint(inboxMemo); } catch (e) { /* 讀不到就不顯示 */ }
  }

  /** 收件匣頁 */
  async function page(body, guard) {
    let d;
    try { d = inboxMemo = await Api.admin('adminHqInbox', {}); } catch (e) { if (guard(e, body)) return; body.innerHTML = `<p class="form-error">${errHtml(e)}</p>`; return; }
    const groupsP = Api.admin('adminGroups', {}, true).then((x) => x.groups || []).catch(() => []);
    const draw = () => {
      body.innerHTML = `
        <h2>📥 ${esc(d.hqName)}分派</h2>
        <p class="hint">分壇送來的活動，看過按「📅 放到本區行事曆」才會出現在本區的行事曆，家人才能報名；不參加請按「本區不參加」寫原因（分壇看得到）。內容由分壇統一改；名額不夠或有話要說，按「💬 回覆分壇」。</p>
        ${noticesHtml()}
        ${d.items.length ? `<div class="hq-inbox-groups">${(groupsNow = inboxGroups(d.items)).map((g, gi) => { const todo = g.filter(pendingOf).length; const fresh = g.filter((x) => x.status === 'new' || x.status === 'seen').length; return `
          <section class="hq-inbox-group${todo ? ' has-todo' : ''}">
            <div class="hq-inbox-ghead">
              ${todo ? `<span class="hq-alert-icon" aria-hidden="true">!</span>` : '<span class="hq-ok-icon" aria-hidden="true">✓</span>'}
              <div><strong>${esc(g[0].c.title)}</strong><small>${esc(catLabel(g[0].c.category))}${g.length > 1 ? `・${g.length} 個日期` : ''}${todo ? `・<b class="hq-todo-n">${todo} 件待處理</b>` : '・都處理好了'}</small></div>
            </div>
            <div class="hq-inbox-rows">${g.map((x) => { const [l, cls] = STATUS[x.status] || [x.status, '']; return `
              <button type="button" class="hq-inbox-row${pendingOf(x) ? ' is-todo' : ''}" data-open="${d.items.indexOf(x)}">
                <span class="hq-inbox-when">${esc(when(x.c))}</span>
                <span class="hq-inbox-st"><span class="hq-st ${cls}">${l}</span>${x.status === 'published' ? `<small>${x.count} 位報名</small>` : ''}${(x.status === 'withdrawn' || x.status === 'cancelled') && x.dutyId && !x.takenDown ? `<small>${x.status === 'cancelled' ? '行事曆已標取消' : '還在本區行事曆'}${x.count ? '・' + x.count + ' 位報名' : ''}</small>` : ''}${x.updated && !(x.status === 'withdrawn' || x.status === 'cancelled') ? '<span class="hq-st st-new">分壇有更新</span>' : ''}</span>
                <span class="hq-inbox-go" aria-hidden="true">›</span>
              </button>`; }).join('')}</div>
            ${groupNotes(g)}
            ${fresh > 1 ? `<button type="button" class="btn btn-primary btn-block hq-group-pub" data-group-pub="${gi}">📅 這 ${fresh} 個日期一次放到本區行事曆</button>` : ''}
            ${g.some((x) => !(x.status === 'withdrawn' || x.status === 'cancelled')) ? `<button type="button" class="btn btn-block hq-reply-btn" data-reply="${gi}">💬 回覆分壇${g.some((x) => x.c.quotaMode === 'assigned') ? '／調名額' : ''}／請別區支援</button>` : ''}
          </section>`; }).join('')}</div>` : '<p class="panel-empty">目前沒有分壇分派。</p>'}
        <div class="hq-watch" data-hq-watch></div>`;
      body.querySelectorAll('[data-read]').forEach((b) => b.addEventListener('click', async () => {
        try { const x = await act('adminHqNoticeRead', { id: b.dataset.read }, '處理中⋯'); if (x) draw(); } catch (e) { alert(e.message); }
      }));
      body.querySelectorAll('[data-reply]').forEach((b) => b.addEventListener('click', () => replyModal(groupsNow[Number(b.dataset.reply)])));
      drawWatch(body.querySelector('[data-hq-watch]'), guard, false);
      body.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => open(d.items[Number(b.dataset.open)])));
      body.querySelectorAll('[data-group-pub]').forEach((b) => b.addEventListener('click', () => openGroup(groupsNow[Number(b.dataset.groupPub)])));
    };
    let groupsNow = [];
    /** 分壇公告：沒看的在上面（按「知道了」），看過的收起來 */
    function noticesHtml() {
      const ns = d.notices || [];
      if (!ns.length) return '';
      const un = ns.filter((n) => !n.readAt);
      const rd = ns.filter((n) => n.readAt);
      const one = (n) => `<article class="hq-notice${n.readAt ? ' is-read' : ' is-unread'}">
          <div class="hq-notice-head"><strong>📢 ${esc(n.title)}</strong><small>${n.category ? esc(catLabel(n.category)) + '・' : ''}${esc(tm(n.at))}</small></div>
          ${n.body ? `<p class="hq-notice-body">${esc(n.body).replace(/\n/g, '<br>')}</p>` : ''}
          ${n.readAt ? `<p class="muted">✓ 已讀（${esc(n.readBy)} ${esc(tm(n.readAt))}）</p>` : `<button type="button" class="btn btn-primary" data-read="${esc(n.id)}">✓ 知道了</button>`}
        </article>`;
      return `<section class="hq-notice-box" aria-label="分壇公告">
        <h3>📢 分壇公告${un.length ? `<span class="tab-alert">! ${un.length}</span>` : ''}</h3>
        ${un.map(one).join('')}
        ${rd.length ? `<details class="hq-notice-old"${un.length ? '' : ' open'}><summary>看過的公告（${rd.length}）</summary>${rd.slice(0, 20).map(one).join('')}</details>` : ''}
      </section>`;
    }
    /** 每一組下面：分壇的提醒、本區的回覆和分壇怎麼回 */
    function groupNotes(g) {
      const out = [];
      const rm = g.filter((x) => x.remind && x.status !== 'declined' && !(x.status === 'withdrawn' || x.status === 'cancelled')).sort((a, b) => b.remind.at.localeCompare(a.remind.at));
      if (rm.length && (g.some(pendingOf) || g.some((x) => /還差/.test((x.remind || {}).text || '')))) {
        out.push(`<p class="hq-remind-line">🔔 分壇${rm[0].remind.auto ? '截止前' : ''}提醒（${esc(rm[0].remind.at.slice(5, 10).replace('-', '/'))}）：${esc(rm.slice(0, 3).map((x) => (g.length > 1 ? Fmt.shortDate(x.c.start).replace(/（.）/, '') + ' ' : '') + x.remind.text).join('、'))}${rm.length > 3 ? '⋯' : ''}</p>`);
      }
      const sp = g.filter((x) => x.support).sort((a, b) => b.support.at.localeCompare(a.support.at))[0];
      if (sp) out.push(`<p class="hq-remind-line hq-support-line">🤝 分壇請本區支援（${esc(sp.support.at.slice(5, 10).replace('-', '/'))}）：${esc(sp.support.fromName)}人手不夠，本區多派 ${sp.support.n} 位${sp.c.quotaMode === 'assigned' ? '，名額已經加上去了' : '，麻煩多邀請幾位'}${g.filter((x) => x.support).length > 1 ? `（${g.filter((x) => x.support).length} 個日期）` : ''}</p>`);
      const rp = g.filter((x) => x.reply).sort((a, b) => b.reply.at.localeCompare(a.reply.at))[0];
      if (rp) {
        const x = rp.reply;
        out.push(`<div class="hq-reply-line is-${x.state}${answeredOf(rp) ? ' is-new' : ''}">
          <p>💬 本區回覆（${esc(x.at.slice(5, 10).replace('-', '/'))}）：${x.supportN ? `請別區支援 ${x.supportN} 位${x.supportTo ? '（希望' + esc(regionNameOf(x.supportTo)) + '）' : ''}${x.text ? '，' : ''}` : ''}${x.quotaAsk ? `名額想改成 ${x.quotaAsk} 位${x.text ? '，' : ''}` : ''}${esc(x.text)}</p>
          <p><b>${esc(answerText(x))}</b>${x.answer ? '：' + esc(x.answer) : ''}</p></div>`);
      }
      return out.join('');
    }
    /** 回覆分壇／申請調名額：同一組的日期可以一起回 */
    function replyModal(g) {
      const xs = g.filter((x) => !(x.status === 'withdrawn' || x.status === 'cancelled'));
      if (!xs.length) return;
      const c = xs[0].c;
      const assigned = xs.some((x) => x.c.quotaMode === 'assigned');
      const qs = [...new Set(xs.map((x) => x.quota || '不限'))];
      const m = Modal.open(`<h2 class="modal-title">💬 回覆${esc(d.hqName)}</h2>
        <p class="modal-note">${esc(c.title)}・${esc(catLabel(c.category))}</p>
        <form class="admin-form" novalidate>
          ${xs.length > 1 ? `<fieldset class="form-block"><legend>回覆哪幾個日期</legend><div class="hq-regions">${xs.map((x, i) => `<label class="check"><input type="checkbox" name="pick" value="${i}" checked> ${esc(Fmt.shortDate(x.c.start))}</label>`).join('')}</div></fieldset>` : ''}
          ${assigned ? `<label class="form-row"><span>名額想改成幾位（現在 ${esc(qs.join('、'))}${/不限/.test(qs.join('')) ? '' : ' 位'}；不用改就空白）</span><input class="input" name="quotaAsk" inputmode="numeric" maxlength="4"></label>` : ''}
          ${true ? `<fieldset class="form-block hq-support-ask"><legend>🤝 或者：本區人不夠，請別區支援</legend>
            <div class="form-grid-2"><label class="form-row"><span>請別區支援幾位</span><input class="input" name="supportN" inputmode="numeric" maxlength="4" placeholder="例：2"></label>
            <label class="form-row"><span>希望哪一區（可不選）</span><select class="input" name="supportTo"><option value="">由分壇決定</option>${regionList().filter(([c]) => c !== ((window.Region && Region.code) || 'main')).map(([c, n]) => `<option value="${c}">${esc(n)}</option>`).join('')}</select></label></div>
            <p class="hint">${assigned ? '分壇同意後，本區名額減少，改由別區多派人。' : '分壇同意後，會請那一區多派人來幫忙。'}完全不能去請按日期裡的「本區不參加」。</p></fieldset>` : ''}
          <label class="form-row"><span>要跟分壇說的話</span><textarea class="input textarea" name="text" rows="4" maxlength="300" placeholder="例：本區那天有法會，只能派 2 位"></textarea></label>
          <p class="hint">分壇會在總表看到，回覆後這裡和手機通知都看得到。不參加請改按日期裡的「本區不參加」。</p>
          <div class="form-error" data-error hidden></div>
          <div class="modal-actions"><button type="submit" class="btn btn-primary btn-block">💬 送給分壇</button><button type="button" class="btn btn-block" data-close>返回</button></div>
        </form>`);
      m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
      const fm = m.el.querySelector('form');
      fm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const box = fm.querySelector('[data-error]');
        box.hidden = true;
        const picks = xs.length > 1 ? [...fm.querySelectorAll('input[name=pick]:checked')].map((y) => xs[Number(y.value)]) : xs;
        if (!picks.length) { box.textContent = '請勾要回覆的日期'; box.hidden = false; return; }
        try {
          const res = await act('adminHqReply', { ids: picks.map((x) => x.id), text: fm.elements.text.value, quotaAsk: fm.elements.quotaAsk ? fm.elements.quotaAsk.value : '', supportN: fm.elements.supportN ? fm.elements.supportN.value : '', supportTo: fm.elements.supportTo ? fm.elements.supportTo.value : '' }, '送給分壇中⋯');
          if (!res) return;
          m.close();
          draw();
          body.insertAdjacentHTML('afterbegin', `<div class="notice notice-success" role="status"><p>✅ 已送給分壇：${esc(c.title)}${picks.length > 1 ? ` ${picks.length} 個日期` : ''}。分壇回覆後這裡會顯示。</p></div>`);
        } catch (e) { box.innerHTML = errHtml(e); box.hidden = false; }
      });
    }
    /** 同一個活動好幾個日期：補充說明、負責組、名額填一次，整組放到本區行事曆 */
    async function openGroup(g) {
      const xs = g.filter((x) => x.status === 'new' || x.status === 'seen');
      if (!xs.length) return;
      const groups = await groupsP;
      const types = [...new Set(groups.map((y) => y.type))];
      const c = xs[0].c;
      const self = xs.some((x) => x.c.quotaMode === 'self');
      const m = Modal.open(`
        <h2 class="modal-title">📅 ${esc(c.title)}：一次放 ${xs.length} 個日期</h2>
        <p class="modal-note">${esc(catLabel(c.category))}・${esc(shortDates(xs, 8))}</p>
        <dl class="modal-rows">
          ${c.attire ? `<div><dt>服裝</dt><dd>${esc(c.attire)}</dd></div>` : ''}
          <div><dt>了愿項目</dt><dd>${esc((c.positions || []).map((p) => p.name).join('、') || '參加')}</dd></div>
          <div><dt>名額</dt><dd>${esc(self ? '各區自己報（下面填）' : quotaText(c, xs[0].quota))}</dd></div>
        </dl>
        ${c.description ? `<p class="hq-desc">${esc(c.description).replace(/\n/g, '<br>')}</p>` : ''}
        <form class="admin-form" novalidate>
          ${self ? '<label class="form-row"><span>本區每次要幾位</span><input class="input" name="quota" inputmode="numeric" maxlength="4"></label>' : ''}
          <label class="form-row"><span>本區補充說明（每個日期都一樣；可空白）</span><textarea class="input textarea" name="note" rows="3" maxlength="500"></textarea></label>
          ${types.length ? `<div class="form-grid-2"><label class="form-row"><span>負責組（可空白）</span><select class="input" name="groupType"><option value="">（不指定）</option>${types.map((t) => `<option>${esc(t)}</option>`).join('')}</select></label>
            <label class="form-row"><span>&nbsp;</span><select class="input" name="group" disabled><option value="">（不指定）</option></select></label></div>` : ''}
          <p class="hint">要分開設定的日期（例如不同負責組），先點那一天單獨處理，剩下的再一次放。</p>
          <div class="form-error" data-error hidden></div>
          <div class="modal-actions">
            <button type="submit" class="btn btn-primary btn-block">📅 ${xs.length} 個日期一次放到本區行事曆</button>
            <button type="button" class="btn btn-block" data-close>返回</button>
          </div></form>`);
      m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
      const f = m.el.querySelector('form');
      const gSel = f.elements.group;
      if (gSel) f.elements.groupType.addEventListener('change', () => { const t = f.elements.groupType.value; gSel.innerHTML = `<option value="">（不指定）</option>${groups.filter((y) => y.type === t).map((y) => `<option>${esc(y.name)}</option>`).join('')}`; gSel.disabled = !t; });
      const box = f.querySelector('[data-error]');
      f.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        box.hidden = true;
        try {
          const r = await act('adminHqPublishMany', { ids: xs.map((x) => x.id), note: f.elements.note.value, quota: f.elements.quota ? f.elements.quota.value : undefined, groupType: f.elements.groupType ? f.elements.groupType.value : '', group: gSel ? gSel.value : '' }, `放到行事曆中⋯（${xs.length} 個日期）`);
          if (!r) return;
          m.close();
          draw();
          body.insertAdjacentHTML('afterbegin', `<div class="notice notice-success" role="status"><p>✅ 已放到本區行事曆：${esc(c.title)} ${r.done} 個日期${r.errors && r.errors.length ? `<br>⚠️ 這幾天沒放上去：${r.errors.map((e) => esc(e.message)).join('；')}` : ''}</p></div>`);
          if (window.CalendarPage) CalendarPage.refresh();
          AdminPage.clearMemo();
        } catch (e) { box.innerHTML = errHtml(e); box.hidden = false; }
      });
    }
    async function act(action, payload, busy) {
      Busy.show(busy);
      try { const r = await Api.admin(action, payload); Busy.hide(); d = inboxMemo = r; return r; } catch (e) { Busy.hide(); if (guard(e)) return null; throw e; }
    }
    async function open(x) {
      if (x.status === 'new' || x.updated) { try { await act('adminHqSeen', { id: x.id }, '讀取中⋯'); x = d.items.find((y) => y.id === x.id) || x; draw(); } catch (e) { /* 標不了已讀不影響 */ } }
      const groups = await groupsP;
      const types = [...new Set(groups.map((g) => g.type))];
      const c = x.c;
      const can = !(x.status === 'withdrawn' || x.status === 'cancelled');
      const chg = x.changes && x.changes.length && x.changedAt && !(x.status === 'withdrawn' || x.status === 'cancelled') ? `<div class="hq-changes"><p><strong>🔄 分壇 ${esc(tm(x.changedAt))} 改了：</strong></p><ul>${x.changes.map((y) => `<li>${esc(y.label)}${y.from || y.to ? `：<s>${esc(y.from || '（沒寫）')}</s> → <b>${esc(y.to || '（沒寫）')}</b>` : '有改'}</li>`).join('')}</ul>${x.status === 'published' ? '<p class="muted">本區行事曆已經照新內容改好了' + (x.count ? '，已經報名的 ' + x.count + ' 位家人打開報名頁會看到改了什麼' : '') + '。</p>' : ''}</div>` : '';
      const goneNote = x.status === 'cancelled' ? `<div class="notice notice-error"><p>🚫 <strong>分壇已經取消這個活動</strong>${x.cancelReason ? '：' + esc(x.cancelReason) : ''}（${esc(tm(x.cancelledAt))}）</p>${x.dutyId && !x.takenDown ? `<p>${x.count ? `本區行事曆上已經自動標「取消」，報名的 ${x.count} 位家人打開會看到，名單留著當紀錄。` : '本區行事曆上已經自動標「取消」。沒有人報名，可以直接拿下來。'}</p>` : x.takenDown ? '<p>已經從本區行事曆拿下來了。</p>' : ''}</div>`
        : x.status === 'withdrawn' ? `<div class="notice"><p>↩️ <strong>分壇收回了，本區不用參加</strong>${x.withdrawnAt ? '（' + esc(tm(x.withdrawnAt)) + '）' : ''}。</p>${x.dutyId && !x.takenDown ? `<p>這個活動還在本區行事曆上${x.count ? `，已經有 ${x.count} 位報名` : ''}。按「從本區行事曆拿下來」：${x.count ? '有人報名，會標「取消」（劃線、不能再報名），名單留著當紀錄' : '沒有人報名，會直接刪掉'}。要留著自己辦也可以，到勤務管理照一般的勤務改。</p>` : x.takenDown ? `<p>${x.dutyId ? '本區行事曆上已經標「取消」。' : '已經從本區行事曆拿下來了。'}</p>` : ''}</div>` : '';
      const canDown = (x.status === 'withdrawn' || x.status === 'cancelled') && x.dutyId && !x.takenDown && !(x.status === 'cancelled' && x.count);
      const m = Modal.open(`
        <h2 class="modal-title">📣 ${esc(c.title)}</h2>
        <dl class="modal-rows">
          <div><dt>類別</dt><dd>${esc(catLabel(c.category))}</dd></div>
          <div><dt>時間</dt><dd>${esc(when(c))}</dd></div>
          ${c.attire ? `<div><dt>服裝</dt><dd>${esc(c.attire)}</dd></div>` : ''}
          <div><dt>了愿項目</dt><dd>${esc((c.positions || []).map((p) => p.name).join('、') || '參加')}</dd></div>
          <div><dt>名額</dt><dd>${esc(quotaText(c, x.quota))}</dd></div>
          ${c.deadline ? `<div><dt>報名截止</dt><dd>${esc(Fmt.shortDate(c.deadline))}</dd></div>` : ''}
          <div><dt>狀態</dt><dd>${esc((STATUS[x.status] || [x.status])[0])}${x.status === 'published' ? `（${x.count} 位報名）` : ''}${x.declineReason ? '：' + esc(x.declineReason) : ''}</dd></div>
        </dl>
        ${c.description ? `<p class="hq-desc">${esc(c.description).replace(/\n/g, '<br>')}</p>` : ''}
        ${goneNote}
        ${chg}
        ${x.syncError ? `<p class="form-error">分壇的更新沒有套用成功：${esc(x.syncError)}</p>` : ''}
        ${can ? `<form class="admin-form" novalidate>
          ${c.quotaMode === 'self' ? `<label class="form-row"><span>本區要幾位（分壇要各區自己報名額）</span><input class="input" name="quota" inputmode="numeric" maxlength="4" value="${esc(x.quota || '')}"></label>` : ''}
          <label class="form-row"><span>本區補充說明（可空白，例：集合時間、地點、聯絡人）</span><textarea class="input textarea" name="note" rows="3" maxlength="500">${esc(x.note || '')}</textarea></label>
          ${types.length ? `<div class="form-grid-2"><label class="form-row"><span>負責組（可空白）</span><select class="input" name="groupType"><option value="">（不指定）</option>${types.map((t) => `<option${t === x.groupType ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
            <label class="form-row"><span>&nbsp;</span><select class="input" name="group"></select></label></div>` : ''}
          <div class="form-error" data-error hidden></div>
          <div class="modal-actions">
            <button type="submit" class="btn btn-primary btn-block">${x.status === 'published' ? '更新本區的補充' : '📅 放到本區行事曆'}</button>
            ${x.status === 'published' ? `<a class="btn btn-block" href="#/admin/duty/${encodeURIComponent(x.dutyId)}">看報名名單</a>` : ''}
            ${x.status !== 'declined' ? '<button type="button" class="btn btn-block btn-quiet-danger" data-decline>本區不參加</button>' : ''}
            <button type="button" class="btn btn-block" data-close>返回</button>
          </div></form>` : `<div class="modal-actions">${canDown ? `<button type="button" class="btn btn-primary btn-block" data-takedown>${x.count ? '🚫 在本區行事曆標「取消」' : '🗑 從本區行事曆拿下來'}</button>` : ''}${x.dutyId ? `<a class="btn btn-block" href="#/admin/duty/${encodeURIComponent(x.dutyId)}">看報名名單</a>` : ''}<button type="button" class="btn btn-block" data-close>返回</button></div>`}`);
      m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
      const td = m.el.querySelector('[data-takedown]');
      if (td) td.addEventListener('click', async () => {
        try {
          const r = await act('adminHqTakeDown', { id: x.id }, '處理中⋯');
          if (!r) return;
          m.close();
          draw();
          body.insertAdjacentHTML('afterbegin', `<div class="notice notice-success" role="status"><p>✅ ${r.how === 'deleted' ? '已經從本區行事曆拿下來' : `本區行事曆已標「取消」，${r.signups} 位報名的名單留著`}：${esc(c.title)}</p></div>`);
          if (window.CalendarPage) CalendarPage.refresh();
          AdminPage.clearMemo();
        } catch (e) { alert(e.message || '沒有成功，請再試一次'); }
      });
      const f = m.el.querySelector('form');
      if (!f) return;
      const gSel = f.elements.group;
      const fillGroups = () => { if (!gSel) return; const t = f.elements.groupType.value; gSel.innerHTML = `<option value="">（不指定）</option>${groups.filter((g) => g.type === t).map((g) => `<option${g.name === x.group ? ' selected' : ''}>${esc(g.name)}</option>`).join('')}`; gSel.disabled = !t; };
      if (gSel) { fillGroups(); f.elements.groupType.addEventListener('change', fillGroups); }
      const box = f.querySelector('[data-error]');
      f.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        box.hidden = true;
        try {
          const r = await act('adminHqPublish', { id: x.id, note: f.elements.note.value, quota: f.elements.quota ? f.elements.quota.value : undefined, groupType: f.elements.groupType ? f.elements.groupType.value : '', group: gSel ? gSel.value : '' }, x.status === 'published' ? '更新中⋯' : '放到行事曆中⋯');
          if (!r) return;
          m.close();
          draw();
          body.insertAdjacentHTML('afterbegin', `<div class="notice notice-success" role="status"><p>✅ ${x.status === 'published' ? '已更新' : '已放到本區行事曆'}：${esc(c.title)}　<a href="#/admin/duty/${encodeURIComponent(r.dutyId)}">看名單 ›</a></p></div>`);
          if (window.CalendarPage) CalendarPage.refresh();
          AdminPage.clearMemo();
        } catch (e) { box.innerHTML = errHtml(e); box.hidden = false; }
      });
      const dec = f.querySelector('[data-decline]');
      if (dec) dec.addEventListener('click', async () => {
        const reason = window.prompt('本區不參加的原因（分壇看得到）：', '');
        if (reason === null) return;
        try {
          const r = await act('adminHqDecline', { id: x.id, reason }, '處理中⋯');
          if (!r) return;
          m.close();
          draw();
          if (window.CalendarPage) CalendarPage.refresh();
        } catch (e) { box.innerHTML = errHtml(e); box.hidden = false; }
      });
    }
    draw();
    const seen = d.items.filter(answeredOf).map((x) => x.id);
    if (seen.length) Api.admin('adminHqReplySeen', { ids: seen }, true).then((x) => { inboxMemo = x; }).catch(() => {});
  }

  /** 分壇怎麼回 */
  function answerText(x) {
    if (x.state === 'pending') return '⏳ 等分壇回覆';
    if (x.state === 'no') return '❌ 分壇不同意' + (x.quotaAsk || x.supportN ? '，名額維持原本的' : '');
    if (x.supportN) return `✅ 分壇同意，${x.supportN} 位改由${x.supportToName || '別區'}支援`;
    return x.quotaAsk ? `✅ 分壇同意，名額改成 ${x.quotaAsk} 位` : '✅ 分壇回覆了';
  }

  window.HqInbox = { mount, page, tab };
})();
