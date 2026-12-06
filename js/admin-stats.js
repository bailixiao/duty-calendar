// 管理後台：統計（#/admin/stats）。規格第 10 節。
// 月／季／年切換；大數字＋比上一期、比去年同期；最近幾期趨勢圖；依勤務分類；出勤排行；明細；
// 複製文字報告（貼 LINE）、列印、更新試算表「統計」分頁。計算在 stats-calc.js。
(function () {
  'use strict';

  const esc = Fmt.esc;
  const C = window.StatsCalc;
  const TREND_COUNT = { month: 12, quarter: 8, year: 5 };
  const state = { unit: 'month', period: null, rankKind: 'all', rankAll: false, category: '勤務', eduCourse: {}, eduRankAll: false, eduGridAll: false, eduItemsOpen: false, eduPick: {}, careDays: 60, busyMin: 8, careOpen: false };

  function show(body, guard) {
    AdminPage.swr('stats', () => Api.admin('adminStats', {}, true), (data, stale) => {
      if (!state.period || state.period.unit !== state.unit) state.period = C.periodOf(state.unit, data.today);
      render(body, guard, data, stale);
      if (!stale) autoUpdateSheet(body, data);
    }, body);
  }

  // 試算表「統計」分頁超過 6 小時沒更新（或從沒產生過）：打開統計頁時在背景更新今年的，不用等
  const SHEET_STALE_MS = 6 * 3600 * 1000;
  let autoUpdating = false;
  function autoUpdateSheet(body, data) {
    const last = data.sheetUpdatedAt ? new Date(data.sheetUpdatedAt.replace(' ', 'T') + '+08:00').getTime() : 0;
    // 唯讀帳號不能寫試算表（2026/12/6）：不自動更新，免得每次都顯示「更新失敗」
    if (autoUpdating || Api.adminWho().role === '唯讀' || Date.now() - last < SHEET_STALE_MS) return;
    autoUpdating = true;
    const note = () => body.querySelector('[data-sheet-note]');
    if (note()) note().textContent = '正在背景更新試算表「統計」分頁⋯（不用等，可以繼續看）';
    Api.admin('adminUpdateStatsSheet', { year: Number(data.today.slice(0, 4)) })
      .then((res) => {
        data.sheetUpdatedAt = res.updatedAt;
        if (note()) note().textContent = `試算表「統計」分頁已自動更新（${res.updatedAt}）。`;
      })
      .catch(() => { if (note()) note().textContent = '試算表「統計」分頁自動更新失敗，可以按上面的按鈕再試一次。'; })
      .finally(() => { autoUpdating = false; });
  }

  /** 一行比較：左邊「比上月」、右邊 ▲ 12（綠）／▼ 3（紅）／＝ 持平／—（沒有資料） */
  // sub（2026/12/1）：下面一行小字，比的是哪幾天、那時的數字（例「7/1～8/31：13 位」「那時 18 位」）
  function deltaHtml(name, d, sub) {
    if (!name) return '';
    let cls = '';
    let val = '—';
    if (d.text === '持平') val = '＝ 持平';
    else if (d.text !== null) {
      cls = d.sign > 0 ? 'is-up' : 'is-down';
      val = (d.sign > 0 ? '▲ ' : '▼ ') + d.text.replace(/^[+−]/, '');
    } else cls = 'is-none';
    return `<div class="cmp-row"><span class="cmp-label">${esc(name)}${sub ? `<span class="cmp-sub">${esc(sub)}</span>` : ''}</span><span class="cmp-val ${cls}">${esc(val)}</span></div>`;
  }

  /** 比較那一行的小字：本期還沒過完寫「7/1～8/31：13 位」，過完了寫「那時 18 位」；沒有資料不寫 */
  function cmpSub(range, before, fmt) {
    if (before === null || before === undefined) return '';
    return (range ? range + '：' : '那時 ') + fmt(before);
  }
  const mdOf = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const dayMsOf = (x) => Date.UTC(+x.slice(0, 4), +x.slice(5, 7) - 1, +x.slice(8, 10));
  /** 本期還沒過完時，比較的期間 q 算到哪天：「7/1～8/31」（和 StatsCalc.compare 一樣算到相同天數） */
  function cutRange(q, p, today) {
    if (!q || !C.contains(p, today)) return '';
    const el = Math.round((dayMsOf(today) - dayMsOf(C.startOf(p))) / 86400000);
    return mdOf(C.startOf(q)) + '～' + mdOf(C.addDays(C.startOf(q), el));
  }
  /** 整期的日期：「7/1～9/30」（年寫「2025 整年」） */
  function fullRange(q) {
    if (!q) return '';
    if (q.unit === 'year') return q.year + ' 整年';
    return mdOf(C.startOf(q)) + '～' + mdOf(C.addDays(C.startOf(C.shift(q, 1)), -1));
  }
  const fmtN = (u) => (v) => v + ' ' + u;
  const fmtPct = (v) => (v === null ? '—' : Math.round(v * 100) + '%');

  /** 卡片下方的比較區（上一期、去年同期各一行） */
  function cmpList(rows) {
    return `<div class="cmp-list">${rows.join('')}</div>`;
  }

  function render(body, guard, data, stale) {
    // 類別：勤務／道務／教育帳號只拿得到自己類別的資料；總管理者、唯讀可以切換
    const canPick = ['總管理者', '唯讀'].indexOf(Api.adminWho().role) !== -1;
    // 教育：改成以課程為單位的統計
    // 教育、道務：改成以課程（道務含法會、會議）為單位的統計
    const eduCat = canPick ? state.category : Api.adminWho().role;
    if (eduCat === '教育' || eduCat === '道務') return renderEdu(body, guard, data, stale, canPick, eduCat);
    const ev = canPick && state.category !== '全部' ? data.events.filter((e) => (e.category || '勤務') === state.category) : data.events;
    const p = state.period;
    // 本期還沒過完時，比較期間只算到相同天數（見 StatsCalc.compare）
    const { now: s, prev, prevP, ly, lyP, partial } = C.compare(ev, p, data.today);
    const prevName = C.prevName(p.unit);
    const lyName = C.lastYearName(p.unit);
    const cmpVal = (o, key) => (o && o.hasData ? o[key] : null);
    const prevLabel = '比' + prevName + (partial ? '同期' : '');
    const prevR = cutRange(prevP, p, data.today);
    const lyR = cutRange(lyP, p, data.today);
    // 一張卡片的兩行比較（2026/12/1 多寫比的是哪幾天、那時的數字）
    const dutyCmp = (now, key, fmt, isRatio) => cmpList([
      deltaHtml(prevLabel, C.delta(now, cmpVal(prev, key), isRatio), cmpSub(prevR, cmpVal(prev, key), fmt)),
      lyName ? deltaHtml('比' + lyName, C.delta(now, cmpVal(ly, key), isRatio), cmpSub(lyR, cmpVal(ly, key), fmt)) : ''
    ]);
    const nowP = C.periodOf(p.unit, data.today);
    const atLatest = p.year === nowP.year && p.n === nowP.n;

    // 長條圖固定以本期結尾（點舊的期間時，長條不會移動，只有框框換位置）；看的期間太舊才改用它結尾（2026/11/23）
    const trendNow = C.trend(ev, nowP, TREND_COUNT[p.unit]);
    const trend = trendNow.some((t) => t.period.year === p.year && t.period.n === p.n) ? trendNow : C.trend(ev, p, TREND_COUNT[p.unit]);
    const maxTotal = Math.max(1, ...trend.map((t) => t.total));
    const cats = C.byCategory(ev, p);
    const maxCat = Math.max(1, ...cats.map((c) => c.total));
    const rank = C.ranking(ev, p, state.rankKind);
    const missing = C.missingIdentity(ev, p);
    const details = C.eventsIn(ev, p);

    body.innerHTML = `
      ${AdminPage.staleNote(stale)}
      <div class="stats" data-stats>
        <div class="stats-top no-print">
          ${canPick ? `<div class="seg stats-cats">${['勤務', '道務', '教育'].map((c) => `<label class="seg-item"><input type="radio" name="scat" value="${c}"${c === state.category ? ' checked' : ''}><span>${Fmt.catLabel(c)}</span></label>`).join('')}</div>` : `<p class="stats-cat-fixed">「${esc(Api.adminWho().role)}」類的統計</p>`}
          <div class="seg stats-units">${[['month', '月'], ['quarter', '季'], ['year', '年']].map(([v, l]) =>
            `<label class="seg-item"><input type="radio" name="unit" value="${v}"${v === p.unit ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>
        </div>
        <div class="stats-nav">
          <button type="button" class="btn btn-icon no-print" data-move="-1" aria-label="上一${C.UNIT_NAME[p.unit]}">‹</button>
          <h2 class="stats-title">${esc(C.label(p))}</h2>
          <button type="button" class="btn btn-icon no-print" data-move="1" aria-label="下一${C.UNIT_NAME[p.unit]}"${atLatest ? ' disabled' : ''}>›</button>
        </div>
        ${atLatest ? '' : `<p class="no-print stats-back"><button type="button" class="btn btn-small" data-latest>回到本${C.UNIT_NAME[p.unit]}</button></p>`}

        <div class="stat-cards">
          <div class="stat-card">
            <span class="stat-label">出勤人次</span>
            <span class="stat-num">${s.total}</span>
            <span class="stat-hint">每場每人算 1 次<br>（來 3 場＝3 人次）</span>
            ${dutyCmp(s.total, 'total', fmtN('人次'))}
          </div>
          <div class="stat-card">
            <span class="stat-label">道親佔比</span>
            <span class="stat-num">${C.pct(s.ratio)}</span>
            <span class="stat-sub">道親 ${s.dao}・壇辦 ${s.tan}${s.unknown ? `・未填 ${s.unknown}` : ''}</span>
            ${dutyCmp(s.ratio, 'ratio', fmtPct, true)}
          </div>
          <div class="stat-card">
            <span class="stat-label">${AdminPage.term()}場次</span>
            <span class="stat-num">${s.events}</span>
            ${dutyCmp(s.events, 'events', fmtN('場'))}
          </div>
          <div class="stat-card">
            <span class="stat-label">參與人數（不重複）</span>
            <span class="stat-num">${s.people}</span>
            <span class="stat-hint">同一人只算 1 位</span>
            ${dutyCmp(s.people, 'people', fmtN('位'))}
          </div>
        </div>
        ${partial ? `<p class="stats-note">本${C.UNIT_NAME[p.unit]}還沒結束：算到今天 ${Number(data.today.slice(5, 7))}/${Number(data.today.slice(8, 10))}，比較的期間也只算到相同日期。</p>` : ""}
        ${s.shortEvents || s.accompany || s.absent ? `<p class="stats-note">${[s.shortEvents ? `缺人的場次 ${s.shortEvents} 場` : '', s.accompany ? `陪同 ${s.accompany} 人次（不算人數）` : '', s.absent ? `報名但未到 ${s.absent} 人次` : ''].filter(Boolean).join('・')}</p>` : ''}
        ${missing.length ? `<div class="notice notice-error no-print"><p><strong>${missing.length} 位沒有填身分</strong>（道親佔比可能不準）：${missing.map(esc).join('、')}</p><p>請到勤務名單或試算表「報名」分頁補上身分。</p></div>` : ''}

        <section class="stats-section" data-trend>
          <h3 class="admin-sub">最近 ${trend.length} ${p.unit === 'month' ? '個月' : p.unit === 'quarter' ? '季' : '年'}的出勤人次</h3>
          <div class="trend-legend">
            <span><i class="trend-sw is-dao"></i>道親</span>
            <span><i class="trend-sw is-tan"></i>壇辦</span>
            <span><b class="trend-sample">41%</b> 道親佔比</span>
          </div>
          <p class="trend-explain">長條上面的數字＝那一${C.UNIT_NAME[p.unit]}的<b>出勤人次</b>（每人每場算 1 次）；長條裡的 %＝出勤的人裡<b>道親佔幾成</b>。點長條，下面的內容全部換成那一${C.UNIT_NAME[p.unit]}的。</p>
          ${atLatest ? '' : `<p class="trend-now no-print">現在看：<b>${esc(C.label(p))}</b> <button type="button" class="btn btn-small" data-latest-here>回到本${C.UNIT_NAME[p.unit]}</button></p>`}
          <div class="trend">
            ${trend.map((t, i) => {
              const h = Math.round((t.total / maxTotal) * 100);
              const daoH = t.total ? Math.round((t.dao / t.total) * h) : 0;
              const cur = t.period.year === p.year && t.period.n === p.n;
              return `<button type="button" class="trend-col${cur ? ' is-current is-picked' : ''}" data-pick="${i}"${t.total || cur ? '' : ' disabled'} aria-label="${esc(C.label(t.period))}：出勤 ${t.total} 人次，道親 ${t.dao}、壇辦 ${t.tan}">
                <span class="trend-val">${t.total || ''}</span>
                <span class="trend-bar" style="height:${h}%"><span class="trend-dao" style="height:${h ? Math.round((daoH / h) * 100) : 0}%"></span>${t.total ? `<span class="trend-in${daoH * 1.7 >= 24 ? '' : ' is-above'}" style="bottom:${h ? Math.round((daoH / h) * 100) : 0}%">${C.pct(t.ratio)}</span>` : ''}</span>
                <span class="trend-label">${esc(C.label(t.period, true)).replace('年', '年<br>')}</span>
              </button>`;
            }).join('')}
          </div>
          <div class="trend-detail" data-trend-detail aria-live="polite"></div>
          ${ratioLineHtml(trend, p)}
        </section>

        ${heatHtml(ev, p, data.today)}

        <section class="stats-section">
          <h3 class="admin-sub">比較</h3>
          <table class="stats-table">
            <thead><tr><th></th><th>場次</th><th>人次</th><th>道親</th><th>壇辦</th><th>佔比</th></tr></thead>
            <tbody>
              ${[[C.label(p), s, true], [`${prevName}（${C.label(prevP, 'plain')}）`, prev], lyP ? [`${lyName}（${C.label(lyP, 'plain')}）`, ly] : null].filter(Boolean).map(([l, o, me]) => `
                <tr${me ? ' class="is-me"' : ''}><th>${esc(l)}</th>${o.hasData ? `<td>${o.events}</td><td>${o.total}</td><td>${o.dao}</td><td>${o.tan}</td><td>${C.pct(o.ratio)}</td>` : '<td colspan="5" class="muted">沒有資料</td>'}</tr>`).join('')}
            </tbody>
          </table>
        </section>

        ${whyHtml(ev, p, data.today, lyP, data.statsGroups || {})}

        ${cats.length ? `
        <section class="stats-section">
          <h3 class="admin-sub">依勤務分類</h3>
          <ul class="cat-list">${cats.map((c) => `
            <li><span class="cat-name">${esc(c.name)}<span class="muted">（${c.events} 場）</span></span>
              <span class="cat-bar"><span style="width:${Math.round((c.total / maxCat) * 100)}%"></span></span>
              <span class="cat-val">${c.total} 人次</span></li>`).join('')}</ul>
        </section>` : ''}

        ${rank.length ? `
        <section class="stats-section">
          <h3 class="admin-sub">出勤次數排行<span class="h2-sub">感謝名單</span></h3>
          <div class="seg rank-kind no-print">${[['all', '全部'], ['dao', '道親'], ['tan', '壇辦']].map(([v, l]) =>
            `<label class="seg-item"><input type="radio" name="rank" value="${v}"${v === state.rankKind ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>
          <ol class="rank-list">${(state.rankAll ? rank : rank.slice(0, 10)).map((r) => `
            <li><span class="rank-name">${esc(r.name)}${r.identity ? ` <span class="tag">${esc(r.identity)}</span>` : ''}</span><span class="rank-count">${r.count} 次</span></li>`).join('')}</ol>
          ${rank.length > 10 ? `<button type="button" class="btn btn-small no-print" data-rank-all>${state.rankAll ? '只看前 10 名' : `看全部 ${rank.length} 位`}</button>` : ''}
        </section>` : ''}

        ${careHtml(ev, data.today, data.events)}
        ${busyHtml(ev, data.today)}

        <section class="stats-section">
          <h3 class="admin-sub">勤務明細<span class="h2-sub">${details.length} 場</span></h3>
          ${details.length ? `<ul class="detail-list">${details.map((e) => {
            const total = e.tan.length + e.dao.length + e.unknown.length;
            return `<li class="detail-item">
              <div class="stat-detail-head"><span>${esc(Fmt.shortDate(e.date))} ${esc(e.name)}</span><strong>${total} 人</strong></div>
              ${e.tan.length ? `<p>壇辦 ${e.tan.length}：${e.tan.map(esc).join('、')}</p>` : ''}
              ${e.dao.length ? `<p>道親 ${e.dao.length}：${e.dao.map(esc).join('、')}</p>` : ''}
              ${e.unknown.length ? `<p class="warn">未填身分：${e.unknown.map(esc).join('、')}</p>` : ''}
              ${e.accompany.length ? `<p class="muted">陪同：${e.accompany.map(esc).join('、')}</p>` : ''}
            </li>`;
          }).join('')}</ul>` : '<p class="panel-empty">這段期間沒有出勤紀錄</p>'}
        </section>

        <div class="stats-actions no-print">
          <button type="button" class="btn btn-primary" data-copy>複製文字報告（貼 LINE）</button>
          <button type="button" class="btn" data-xlsx>⬇ 匯出 Excel</button>
          <button type="button" class="btn" data-print>列印</button>
          <button type="button" class="btn" data-year-report>📄 年度報表</button>
          <button type="button" class="btn" data-sheet>更新試算表「統計」分頁</button>
          <a class="btn" href="#/admin/history">匯入歷史資料（舊 Excel）</a>
        </div>
        <p class="hint no-print" data-sheet-note>${data.sheetUpdatedAt ? `試算表統計最後更新：${esc(data.sheetUpdatedAt)}` : '試算表「統計」分頁還沒產生過'}。只算出席、非陪同的人；人次＝每場每人算一次；只算今天以前。</p>
      </div>`;

    const rerender = () => { const y = window.scrollY; render(body, guard, data, false); window.scrollTo(0, y); }; // 重畫後停在原地
    bindNav(body, data, rerender);
    // 長條圖（2026/11/23 重新設計）：點長條先顯示那一期的說明卡；按卡片上的「看這一期的完整統計」才換期間（畫面停在原地）
    const trendDetail = (i) => {
      const t = trend[i];
      const box = body.querySelector('[data-trend-detail]');
      if (!box || !t) return;
      const cur = t.period.year === p.year && t.period.n === p.n;
      box.innerHTML = t.total ? `
        <p class="trend-d-title">${esc(C.label(t.period))}${cur ? '<small>（目前看的這一期）</small>' : ''}</p>
        <p class="trend-d-main">出勤 <b>${t.total}</b> 人次</p>
        <div class="trend-d-bar"><span class="is-dao" style="width:${Math.round((t.dao / t.total) * 100)}%"></span><span class="is-tan" style="width:${Math.round((t.tan / t.total) * 100)}%"></span></div>
        <p class="trend-d-split"><span><i class="trend-sw is-dao"></i>道親 <b>${t.dao}</b> 人次（${C.pct(t.ratio)}）</span><span><i class="trend-sw is-tan"></i>壇辦 <b>${t.tan}</b> 人次</span>${t.unknown ? `<span>沒填身分 ${t.unknown}</span>` : ''}</p>
        <p class="trend-d-more">${t.events} 場・${t.people} 位不同的人（同一人只算 1 位）</p>
        ${cur ? '' : `<button type="button" class="btn btn-small btn-primary no-print" data-jump="${t.period.year}-${t.period.n}">看這一${C.UNIT_NAME[p.unit]}的完整統計 ›</button>`}`
        : `<p class="trend-d-title">${esc(C.label(t.period))}</p><p class="muted">這一${C.UNIT_NAME[p.unit]}沒有資料。</p>`;
      const j = box.querySelector('[data-jump]');
      if (j) j.addEventListener('click', () => {
        const [y, n] = j.dataset.jump.split('-').map(Number);
        state.period = { unit: state.unit, year: y, n };
        keepPlace(body, '[data-trend]', rerender); // 畫面停在長條圖這裡，不要跳
      });
    };
    // 點長條：下面全部內容（說明卡、比較、排行⋯）換成那一期，畫面停在原地（2026/11/23）
    body.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => {
      const t = trend[Number(b.dataset.pick)];
      if (!t || (t.period.year === p.year && t.period.n === p.n)) return;
      state.period = { unit: state.unit, year: t.period.year, n: t.period.n };
      keepPlace(body, '[data-trend]', rerender);
    }));
    trendDetail(trend.findIndex((t) => t.period.year === p.year && t.period.n === p.n));
    bindGroups(body, guard, data, rerender, ev);
    body.querySelectorAll('[data-heat]').forEach((b) => b.addEventListener('click', () => {
      const [y, m] = b.dataset.heat.split('-').map(Number);
      state.unit = 'month';
      state.period = { unit: 'month', year: y, n: m };
      keepPlace(body, '[data-heatmap]', rerender);
    }));
    body.querySelectorAll('input[name=heatkind]').forEach((x) => x.addEventListener('change', () => { state.heatKind = x.value; keepPlace(body, '[data-heatmap]', rerender); }));
    body.querySelectorAll('input[name=whyvs]').forEach((x) => x.addEventListener('change', () => { state.whyVs = x.value; rerender(); }));
    body.querySelectorAll('[data-why-more]').forEach((x) => x.addEventListener('click', () => { state.whyAll = !state.whyAll; rerender(); }));
    const lh = body.querySelector('[data-latest-here]');
    if (lh) lh.addEventListener('click', () => { state.period = C.periodOf(state.unit, data.today); keepPlace(body, '[data-trend]', rerender); });
    body.querySelectorAll('input[name=rank]').forEach((r) => r.addEventListener('change', () => { state.rankKind = r.value; rerender(); }));
    const all = body.querySelector('[data-rank-all]');
    if (all) all.addEventListener('click', () => { state.rankAll = !state.rankAll; rerender(); });
    bindCare(body, ev, data.today, rerender, data.events);
    body.querySelector('[data-print]').addEventListener('click', () => window.print());
    body.querySelector('[data-year-report]').addEventListener('click', () => YearReport.open(data.events, p.year, data.today, (window.Region && Region.name) || (window.SITE && SITE.name) || '', data.statsGroups || {}));
    body.querySelector('[data-copy]').addEventListener('click', () => copyReport(C.textReport(ev, p)));
    body.querySelector('[data-xlsx]').addEventListener('click', () => exportXlsx(body, () => StatsExport.general(ev, p, Fmt.catLabel(canPick ? state.category : Api.adminWho().role))));
    body.querySelector('[data-sheet]').addEventListener('click', () => updateSheet(body, guard, p.year));
  }

  // 教育統計的「各班師資」只看這幾個班（課程名稱含這幾個字）
  const EDU_TEACHER_CLASSES = window.SITE.eduTeacherClasses; // 在 js/site.js

  // 教育、道務統計的用詞
  const EDU_LABELS = {
    教育: { item: '課程', unit: '堂', person: '學生', staff: '師資', staffTitle: '各課程負責師資', pick: '選課程',
      empty: '這段期間沒有課程（教育類、性質「課程」）', noStaff: '還沒有填師資。新增或編輯教育的課程時，在「師資」欄填上負責的師資。' },
    道務: { item: '項目', unit: '場', person: '參與者', staff: '負責人員', staffTitle: '負責人員（講師・帶班・助理帶班）', pick: '選項目',
      empty: '這段期間沒有道務的課程、法會或會議', noStaff: '還沒有填講師、帶班、助理帶班。在道務的編輯畫面填寫，或用「安排整年的人員」一次排好。' }
  };

  const GRID_FIRST = 10; // 出缺勤表先列幾位
  const NATURE_ORDER = ['法會', '課程', '會議']; // 道務的性質

  /** 「項目」卡片展開的清單：依性質分，寫場次；點名稱看出缺勤表 */
  function itemsListHtml(courses, L, cat) {
    if (!courses.length) return `<div class="items-box"><p class="muted">${L.empty}</p></div>`;
    const idx = (c) => courses.indexOf(c);
    const groups = cat === '道務'
      ? NATURE_ORDER.concat([...new Set(courses.map((c) => c.nature).filter((n) => NATURE_ORDER.indexOf(n) === -1))])
        .map((n) => [n || '其他', courses.filter((c) => (c.nature || '') === n || (!n && !c.nature))]).filter(([, cs]) => cs.length)
      : [[L.item, courses]];
    return `<div class="items-box">${groups.map(([n, cs]) => `
      <div class="items-group"><h4>${esc(n)}<span>（${cs.length}）</span></h4>
        <ul>${cs.slice().sort((a, b) => b.sessions.length - a.sessions.length).map((c) => `<li><button type="button" class="link-btn" data-course="${idx(c)}">${esc(c.name)}</button><small>${c.sessions.length} ${L.unit}・${c.students.length} 人</small></li>`).join('')}</ul>
      </div>`).join('')}<p class="hint">點名稱看那個${L.item}的出缺勤表。</p></div>`;
  }

  /** 教育、道務的統計：以課程（道務也含法會、會議）為單位（參與量、出缺勤表、出席排行、負責人員） */
  function renderEdu(body, guard, data, stale, canPick, cat) {
    const L = EDU_LABELS[cat];
    const p = state.period;
    const nowP = C.periodOf(p.unit, data.today);
    const atLatest = p.year === nowP.year && p.n === nowP.n;
    const r = EduStats.summarize(data.eduSessions || [], data.events, (d) => C.contains(p, d), cat);
    const allCourses = r.courses;
    // 選課程：沒勾＝全部；勾了就只算勾的（卡片、參與量、出缺勤、排行、人員都跟著）
    const pickList = state.eduPick[cat] || [];
    const picked = pickList.filter((n) => allCourses.some((c) => c.name === n));
    const courses = picked.length ? allCourses.filter((c) => picked.indexOf(c.name) !== -1) : allCourses;
    const teacherList = EduStats.teachersOf(courses);
    const cur = courses.find((c) => c.name === state.eduCourse[cat]) || courses[0];
    const students = new Set(courses.flatMap((c) => c.students));
    const present = courses.reduce((n, c) => n + c.present, 0);
    const absent = courses.reduce((n, c) => n + c.absent, 0);
    const expected = courses.reduce((n, c) => n + (c.expected || 0), 0); // 教育：應到人次（班上學生每堂都算，2026/11/27）
    // 比上一期、比去年同期（2026/11/27）。2026/12/1 起道務、教育和上一期、去年同期的「整期」比（課一個月才 1～2 堂，只比前幾天沒有意義）；總務照舊比相同天數
    const partial = C.contains(p, data.today);
    const totalsOf = (q) => (q ? EduStats.totals(data.eduSessions || [], data.events, (d) => C.contains(q, d), cat, picked) : null);
    const prevQ = C.shift(p, -1);
    const lyQ = p.unit === 'year' ? null : { unit: p.unit, year: p.year - 1, n: p.n };
    const prevE = totalsOf(prevQ);
    const lyE = totalsOf(lyQ);
    const EDU_UNIT = { sessions: cat === '教育' ? '堂' : '場', students: '位' };
    const nowRate = cat === '教育' ? (expected ? present / expected : null) : present + absent ? present / (present + absent) : null;
    const eduCmp = (now, key, isRatio) => {
      const fmt = isRatio ? fmtPct : fmtN(EDU_UNIT[key]);
      const pv = prevE && prevE.hasData ? prevE[key] : null;
      const lv = lyE && lyE.hasData ? lyE[key] : null;
      return cmpList([
        deltaHtml('比' + C.prevName(p.unit), C.delta(now, pv, isRatio), cmpSub(fullRange(prevQ), pv, fmt)),
        p.unit === 'year' ? '' : deltaHtml('比' + C.lastYearName(p.unit), C.delta(now, lv, isRatio), cmpSub(fullRange(lyQ), lv, fmt))
      ]);
    };
    const pctText = (v) => (v === null ? '—' : Math.round(v * 100) + '%');
    const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
    // 只有一種角色：只寫角色（場數看右邊「共 N 場」）；兩種以上才寫各幾場
    const roleText = (t) => { const ks = Object.keys(t.byRole); return ks.length === 1 ? ks[0] : ks.map((k) => `${k} ${t.byRole[k]}`).join('・'); };

    body.innerHTML = `
      ${AdminPage.staleNote(stale)}
      <div class="stats" data-stats>
        <div class="stats-top no-print">
          ${canPick ? `<div class="seg stats-cats">${['勤務', '道務', '教育'].map((c) => `<label class="seg-item"><input type="radio" name="scat" value="${c}"${c === state.category ? ' checked' : ''}><span>${Fmt.catLabel(c)}</span></label>`).join('')}</div>` : `<p class="stats-cat-fixed">「${cat}」類的統計</p>`}
          <div class="seg stats-units">${[['month', '月'], ['quarter', '季'], ['year', '年']].map(([v, l]) =>
            `<label class="seg-item"><input type="radio" name="unit" value="${v}"${v === p.unit ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>
        </div>
        <div class="stats-nav">
          <button type="button" class="btn btn-icon no-print" data-move="-1" aria-label="上一${C.UNIT_NAME[p.unit]}">‹</button>
          <h2 class="stats-title">${esc(C.label(p))}</h2>
          <button type="button" class="btn btn-icon no-print" data-move="1" aria-label="下一${C.UNIT_NAME[p.unit]}"${atLatest ? ' disabled' : ''}>›</button>
        </div>
        ${atLatest ? '' : `<p class="no-print stats-back"><button type="button" class="btn btn-small" data-latest>回到本${C.UNIT_NAME[p.unit]}</button></p>`}

        ${allCourses.length > 1 ? `<div class="edu-pick no-print">
          <span class="edu-pick-label">${L.pick}：</span>
          <button type="button" class="edu-pick-btn${picked.length ? '' : ' is-on'}" data-pick-all>全部</button>
          ${allCourses.map((c) => `<button type="button" class="edu-pick-btn${picked.indexOf(c.name) !== -1 ? ' is-on' : ''}" data-pick="${esc(c.name)}">${picked.indexOf(c.name) !== -1 ? '✓ ' : ''}${esc(c.name)}</button>`).join('')}
        </div>${picked.length ? `<p class="stats-note">只看：${picked.map(esc).join('、')}</p>` : ''}` : ''}

        <div class="stat-cards">
          <button type="button" class="stat-card stat-card-btn${state.eduItemsOpen ? ' is-open' : ''}" data-items-toggle aria-expanded="${state.eduItemsOpen}"><span class="stat-label">${L.item} ${state.eduItemsOpen ? '▴' : '▾'}</span><span class="stat-num">${courses.length}</span><span class="stat-hint">${cat === '道務' && courses.length ? NATURE_ORDER.map((n) => `${n} ${courses.filter((c) => c.nature === n).length}`).join('・') : `同名的算同一個${L.item}`}</span></button>
          <div class="stat-card"><span class="stat-label">${cat === '教育' ? '上課堂數' : '場次'}</span><span class="stat-num">${courses.reduce((n, c) => n + c.sessions.length, 0)}</span><span class="stat-hint">只算今天以前</span>${eduCmp(courses.reduce((n, c) => n + c.sessions.length, 0), 'sessions')}</div>
          <div class="stat-card"><span class="stat-label">${L.person}（不重複）</span><span class="stat-num">${students.size}</span><span class="stat-hint">同一人只算 1 位，不含陪同</span>${eduCmp(students.size, 'students')}</div>
          <div class="stat-card"><span class="stat-label">出席率</span><span class="stat-num">${cat === '教育' ? pctText(expected ? present / expected : null) : pctText(present + absent ? present / (present + absent) : null)}</span><span class="stat-hint">${cat === '教育' ? `出席 ${present}／應到 ${expected} 人次（學生從第一次來這門課起，每堂都算）` : `出席 ${present} 人次・未到 ${absent} 人次`}</span>${eduCmp(nowRate, 'rate', true)}</div>
        </div>

        ${partial ? `<p class="stats-note">本${C.UNIT_NAME[p.unit]}還沒結束：算到今天 ${Number(data.today.slice(5, 7))}/${Number(data.today.slice(8, 10))}；比的是${p.unit === 'year' ? '前一年整年' : C.prevName(p.unit) + '、' + C.lastYearName(p.unit) + '的整' + C.UNIT_NAME[p.unit]}，本${C.UNIT_NAME[p.unit]}的數字之後還會增加。</p>` : ''}
        ${state.eduItemsOpen ? itemsListHtml(courses, L, cat) : ''}
        ${eduTrendHtml(data, cat, p, picked, L)}

        <section class="stats-section">
          <h3 class="admin-sub">各${L.item}${L.person}量<span class="h2-sub">點${L.item}看出缺勤表</span></h3>
          ${courseBarsHtml(courses, cur, L)}
          ${courses.length ? `<div class="edu-table-wrap"><table class="edu-table">
            <thead><tr><th>${L.item}</th><th>${L.unit}數</th><th>${L.person}</th><th>平均每${L.unit}</th><th>出席率</th><th>${L.staff}</th></tr></thead>
            <tbody>${courses.map((c, i) => `
              <tr class="${c === cur ? 'is-current' : ''}">
                <th scope="row"><button type="button" class="link-btn edu-course" data-course="${i}">${esc(c.name)}</button></th>
                <td>${c.sessions.length}</td><td>${c.students.length} 人</td><td>${c.avg} 人</td><td>${pctText(c.rate)}</td>
                <td class="edu-teachers">${c.teachers.length ? c.teachers.map(esc).join('、') : '<span class="muted">未填</span>'}</td>
              </tr>`).join('')}</tbody>
          </table></div>` : `<p class="panel-empty">${L.empty}</p>`}
        </section>

        ${cur ? `
        <section class="stats-section" data-grid-section>
          <h3 class="admin-sub">出缺勤表：${esc(cur.name)}<span class="h2-sub">${cat === '教育' ? '✓ 出席・灰底＝沒來・白底＝還沒開始來（不算）' : '✓ 出席・✗ 未到・空白＝沒報名'}</span></h3>
          ${sessionLineHtml(cur, L)}
          ${cur.students.length ? `<div class="edu-table-wrap"><table class="edu-table edu-grid">
            <thead><tr><th class="edu-sticky">姓名</th>${cur.sessions.map((s) => `<th>${md(s.date)}<small>（${esc(Fmt.weekday(s.date))}）</small></th>`).join('')}<th>出席</th></tr></thead>
            <tbody>${(state.eduGridAll ? cur.students : cur.students.slice(0, GRID_FIRST)).map((n) => `
              <tr><th scope="row" class="edu-sticky">${personHtml(n, '')}</th>${cur.sessions.map((s) => {
                const v = cur.grid[n][s.key] || '';
                const miss = !v && cat === '教育' && cur.since && cur.since[n] && s.date >= cur.since[n] && cur.perSession[s.key] > 0; // 該來沒來（2026/12/2）
                return `<td class="${v === '✓' ? 'is-here' : v === '✗' ? 'is-away' : miss ? 'is-miss' : ''}"${miss ? ' title="沒來"' : ''}>${v}</td>`;
              }).join('')}<td class="edu-sum">${cur.perStudent[n]}/${cur.sessions.length}</td></tr>`).join('')}</tbody>
            <tfoot><tr><th class="edu-sticky">每${L.unit}出席</th>${cur.sessions.map((s) => `<td>${cur.perSession[s.key]}</td>`).join('')}<td></td></tr></tfoot>
          </table></div>
          ${cur.students.length > GRID_FIRST ? `<button type="button" class="btn btn-small no-print grid-more" data-grid-all>${state.eduGridAll ? `只看前 ${GRID_FIRST} 位` : `看全部 ${cur.students.length} 位`}</button>` : ''}
          <div class="admin-actions no-print"><button type="button" class="btn" data-copy-grid>複製出缺勤表（貼到試算表或 LINE）</button></div>` : `<p class="muted">這個${L.item}這段期間還沒有人報名</p>`}
          <p class="hint">沒來的人：到後台這${L.unit}的報名名單按「改未到」；沒報名但有來的人：按「補登」。</p>
        </section>` : ''}

        ${cur ? (() => {
          // 每個課程的人不同：只排目前選的（點上面的名稱切換）
          const rank = EduStats.ranking(courses, cur.name);
          return `
        <section class="stats-section">
          <h3 class="admin-sub">${L.person}出席排行：${esc(cur.name)}<span class="h2-sub">出席次數多的在前${courses.length > 1 ? `・點上面的${L.item}換一個` : ''}</span></h3>
          ${rank.length ? `<ol class="rank-list edu-rank">${(state.eduRankAll ? rank : rank.slice(0, 10)).map((x) => `
            <li><span class="rank-name">${personHtml(x.name, '')}${x.absent ? ` <span class="tag tag-warn">未到 ${x.absent}</span>` : ''}</span>
              <span class="rank-count">${x.count}／${cur.sessions.length} ${L.unit}</span></li>`).join('')}</ol>
          ${rank.length > 10 ? `<button type="button" class="btn btn-small no-print" data-erank-all>${state.eduRankAll ? '只看前 10 名' : `看全部 ${rank.length} 位`}</button>` : ''}` : `<p class="muted">還沒有${L.person}報名</p>`}
        </section>`;
        })() : ''}

        ${cat === '教育' ? (() => {
          // 教育：只看讀經班、青少年班、高大班、青年班的師資（課程名稱含這幾個字），一班一區
          const groups = EDU_TEACHER_CLASSES.map((k) => {
            const cs = allCourses.filter((c) => c.name.indexOf(k) !== -1);
            return { name: k, sessions: cs.reduce((n, c) => n + c.sessions.length, 0), teachers: EduStats.teachersOf(cs) };
          });
          return `
        <section class="stats-section">
          <h3 class="admin-sub">各班師資<span class="h2-sub">${EDU_TEACHER_CLASSES.join('・')}</span></h3>
          <div class="edu-class-teachers">${groups.map((g) => `
            <div class="edu-class-card">
              <div class="edu-class-head"><strong>${esc(g.name)}</strong><span class="muted">${g.sessions ? `這段期間 ${g.sessions} 堂` : '這段期間沒有課'}</span></div>
              ${g.teachers.length ? `<ul class="edu-class-list">${g.teachers.map((t) => `<li><span>${esc(t.name)}</span><span class="edu-teacher-total">${t.total} 堂</span></li>`).join('')}</ul>`
                : `<p class="muted">${g.sessions ? '還沒有填師資' : '—'}</p>`}
            </div>`).join('')}</div>
          <p class="hint">依上面選的期間（月／季／年）計算；師資在新增或編輯課程時的「師資」欄填寫。</p>
        </section>`;
        })() : ''}
        ${cat === '教育' ? '<section class="stats-section" data-age-classes><h3 class="admin-sub">各年齡層適合的班</h3><p class="panel-empty">讀取成員名單中⋯</p></section><section class="stats-section" data-edu-care><h3 class="admin-sub">💛 這個月的關心名單</h3><p class="panel-empty">讀取中⋯</p></section>' : ''}
        <section class="stats-section"${cat === '教育' ? ' hidden' : ''}>
          <h3 class="admin-sub">${L.staffTitle}</h3>
          ${teacherList.length ? `<ul class="edu-teacher-list">${teacherList.map((t) => `
            <li><span class="edu-teacher-name">${esc(t.name)}</span><span class="edu-teacher-total">共 ${t.total} ${L.unit}</span>
              ${cat === '道務' ? `<span class="edu-teacher-roles">${esc(roleText(t))}</span>` : ''}
              <span class="edu-teacher-courses">${t.courses.map((c) => `${esc(c.name)} ${c.count} ${L.unit}`).join('、')}</span></li>`).join('')}</ul>`
            : `<p class="muted">${L.noStaff}</p>`}
        </section>
        ${careHtml((data.events || []).filter((e) => (e.category || '勤務') === cat), data.today, data.events)}
        ${busyHtml((data.events || []).filter((e) => (e.category || '勤務') === cat), data.today)}
        <div class="stats-actions no-print"><button type="button" class="btn btn-primary" data-xlsx>⬇ 匯出 Excel（${L.item}總覽＋每個${L.item}的出缺勤表）</button></div>
        ${cat === '道務' ? '<section class="stats-section" data-veg></section><section class="stats-section" data-ages></section><section class="stats-section" data-goals></section>' : ''}
      </div>`;

    bindNav(body, data, () => render(body, guard, data, false));
    body.__rerender = () => render(body, guard, data, false);
    bindPersonClicks(body, guard);
    body.querySelectorAll('[data-course]').forEach((b) => b.addEventListener('click', () => {
      state.eduCourse[cat] = courses[Number(b.dataset.course)].name;
      render(body, guard, data, false);
      const sec = body.querySelector('[data-grid-section]');
      if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
    body.querySelectorAll('[data-etrend-pick]').forEach((b) => b.addEventListener('click', () => {
      state.period = { unit: p.unit, year: Number(b.dataset.y), n: Number(b.dataset.n) };
      keepPlace(body, '[data-etrend]', () => render(body, guard, data, false));
    }));
    const it = body.querySelector('[data-items-toggle]');
    if (it) it.addEventListener('click', () => { state.eduItemsOpen = !state.eduItemsOpen; render(body, guard, data, false); });
    const ea = body.querySelector('[data-erank-all]');
    if (ea) ea.addEventListener('click', () => { state.eduRankAll = !state.eduRankAll; render(body, guard, data, false); });
    const ga = body.querySelector('[data-grid-all]');
    if (ga) ga.addEventListener('click', () => {
      state.eduGridAll = !state.eduGridAll;
      render(body, guard, data, false);
      if (!state.eduGridAll) body.querySelector('[data-grid-section]').scrollIntoView({ block: 'start' }); // 收起來後回到表格開頭
    });
    body.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => {
      const n = b.dataset.pick;
      const set = new Set(state.eduPick[cat] || []);
      if (set.has(n)) set.delete(n); else set.add(n);
      state.eduPick[cat] = [...set];
      render(body, guard, data, false);
    }));
    const pa = body.querySelector('[data-pick-all]');
    if (pa) pa.addEventListener('click', () => { state.eduPick[cat] = []; render(body, guard, data, false); });
    const cp = body.querySelector('[data-copy-grid]');
    if (cp) cp.addEventListener('click', () => copyReport(EduStats.gridText(cur)));
    body.querySelector('[data-xlsx]').addEventListener('click', () => exportXlsx(body, () => StatsExport.edu(courses, teacherList, L, cat, p)));
    bindCare(body, (data.events || []).filter((e) => (e.category || '勤務') === cat), data.today, () => render(body, guard, data, false), data.events);
    // 各年齡層適合的班（2026/11/23）
    const ac = body.querySelector('[data-age-classes]');
    if (ac) mountAgeClasses(ac, allCourses, data.today, guard);
    // 教育組的關心名單（2026/11/23，js/edu-care.js）
    const ec = body.querySelector('[data-edu-care]');
    if (ec) eduMembers().then((members) => EduCare.mount(ec, { members, guard, personHtml })).catch((e) => { if (!guard(e)) ec.innerHTML = '<p class="form-error">' + esc(e.message || '讀不到成員名單') + '</p>'; });
    // 各佛堂道務目標（年度跟著上面選的期間）
    const veg = body.querySelector('[data-veg]');
    if (veg) MemberStats.mount(veg, body.querySelector('[data-ages]'), { canEdit: ['總管理者', '道務'].indexOf(Api.adminWho().role) !== -1, guard, activity: C.activity(data.events || [], data.today) });
    const goals = body.querySelector('[data-goals]');
    if (goals) GoalsPage.mount(goals, p.year, { canEdit: ['總管理者', '道務'].indexOf(Api.adminWho().role) !== -1, guard });
  }

  // ---------- 教育統計的名字點開編輯（2026/11/23）：父母、生日、學校、興趣其他、備註、別名 ----------

  /** 這個帳號能不能改成員的家庭資料（總管理者、道務、教育） */
  const canEditPerson = () => ['總管理者', '道務', '教育'].indexOf((Api.adminWho() || {}).role) !== -1;
  /** 名字：能改的帳號變成可以點的按鈕（data-member） */
  function personHtml(name, temple, cls) {
    if (!canEditPerson()) return `<span class="${cls || ''}">${esc(name)}</span>`;
    return `<button type="button" class="link-btn person-link ${cls || ''}" data-member="${esc(name)}" data-temple="${esc(temple || '')}" title="點一下編輯父母、學校、興趣、備註、別名">${esc(name)}</button>`;
  }
  /** body 上點名字（只綁一次）：找成員名單上的那一位，打開編輯視窗；存好後重畫 */
  function bindPersonClicks(body, guard) {
    if (body.__personClick) return;
    body.__personClick = true;
    body.addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-member]');
      if (!b || !body.contains(b)) return;
      ev.preventDefault();
      let members;
      try { members = await eduMembers(); } catch (e) { if (!guard(e)) alert(e.message || '讀不到成員名單'); return; }
      const name = b.dataset.member, temple = b.dataset.temple;
      const hits = members.filter((m) => m.name === name || (m.aliases || []).indexOf(name) !== -1);
      const m = (temple && hits.find((x) => x.temple === temple)) || hits[0];
      if (!m) { alert(`成員名單上沒有「${name}」（可能是新朋友、或名字寫法不一樣）。請到「👥 人員 → 成員」新增或加別名。`); return; }
      PeoplePage.editPerson(m, { guard, onSaved: () => { ageMembersMemo = null; AdminPage.clearMemo(); if (body.__rerender) body.__rerender(); } });
    });
  }

  // ---------- 各年齡層適合的班（2026/11/23）：依成員生日（出生年）分到讀經班、青少年班、高大班、青年班 ----------

  /** 成員名單 1 分鐘內不重讀（切換期間、展開名單不用等） */
  let ageMembersMemo = null;
  async function eduMembers() {
    if (!ageMembersMemo || Date.now() - ageMembersMemo.at > 60000) ageMembersMemo = { at: Date.now(), list: (await Api.admin('adminMembers', {}, true)).members || [] };
    return ageMembersMemo.list;
  }
  async function mountAgeClasses(box, courses, today, guard) {
    let members;
    try {
      members = await eduMembers();
    } catch (e) {
      if (guard && guard(e)) return;
      box.innerHTML = `<h3 class="admin-sub">各年齡層適合的班</h3><p class="form-error">${esc(e.message || '讀不到成員名單')}</p>`;
      return;
    }
    if (!box.isConnected) return;
    const r = EduStats.ageClasses(members, courses, today, Family.schoolStage);
    const filled = members.filter((m) => m.active !== false && !m.pending && m.birthYear).length;
    const open = state.ageOpen || (state.ageOpen = {});
    const people = (list, showCame) => `<ul class="age-people">${list.map((p) => `<li${showCame && !p.attended ? ' class="is-not-yet"' : ''}><span class="age-name">${personHtml(p.name, p.temple)}${p.temple ? `<small>${esc(p.temple)}</small>` : ''}</span><span class="age-label">${esc(p.label)}</span>${showCame ? `<span class="age-came">${p.attended ? '✓ 有來' : '還沒來'}</span>` : ''}</li>`).join('')}</ul>`;
    const others = [['preschool', '學齡前（3 歲以下）', r.preschool], ['older', '36 歲以上', r.older], ['unknown', '還沒填生日', r.unknown]];
    box.innerHTML = `
      <h3 class="admin-sub">各年齡層適合的班<span class="h2-sub">依成員生日（出生年）算・${filled} 位有填生日</span></h3>
      <div class="age-classes">${r.classes.map((k, i) => {
        const came = k.people.filter((p) => p.attended).length;
        return `<div class="edu-class-card age-card">
          <div class="edu-class-head"><strong>${esc(k.name)}</strong><span class="muted">${esc(k.range)}</span></div>
          <div class="age-nums"><span><b>${k.people.length}</b> 位適合</span><span>這段期間有來上課 <b>${k.attended}</b> 位</span></div>
          ${k.people.length ? `<div class="age-bar" role="img" aria-label="適合的 ${k.people.length} 位裡有來過 ${came} 位"><span class="is-came" style="width:${Math.round((came / k.people.length) * 100)}%"></span></div>` : ''}
          <p class="age-sub">${k.people.length ? `適合的人裡有來過 ${came} 位、還沒來 ${k.people.length - came} 位` : '名單上沒有這個年齡的人'}${k.outside.length ? `；另外 ${k.outside.length} 位有來但不在這個年齡` : ''}</p>
          ${k.people.length || k.outside.length ? `<button type="button" class="btn btn-small no-print" data-age-open="${i}" aria-expanded="${!!open[i]}">${open[i] ? '收起名單 ▴' : '看是哪些人 ▾'}</button>` : ''}
          ${open[i] ? `${people(k.people, true)}${k.outside.length ? `<p class="age-outside">有來上課、不在這個年齡：${k.outside.map((n) => personHtml(n, '')).join('、')}</p>` : ''}
            <button type="button" class="btn btn-small no-print" data-age-copy="${i}">複製名單</button>` : ''}
        </div>`;
      }).join('')}</div>
      <p class="age-others">${others.map(([key, label, list]) => `<button type="button" class="link-btn" data-age-other="${key}">${label} ${list.length} 位</button>`).join('・')}</p>
      ${others.filter(([key]) => open[key]).map(([key, label, list]) => `<div class="edu-class-card"><div class="edu-class-head"><strong>${label}</strong><span class="muted">${list.length} 位</span></div>${list.length ? people(list, false) : '<p class="muted">沒有</p>'}</div>`).join('')}
      <p class="hint">讀經班＝幼兒園～國小 4 年級、青少年班＝國小 5 年級～國中、高大班＝高中、大學、青年班＝大學畢業～35 歲（學年 9 月開始；只算啟用中的成員）。「有來上課」看上面選的期間、課程名稱含班名的課。生日在「👥 人員 → 成員」補。</p>`;
    const redraw = () => mountAgeClasses(box, courses, today, guard);
    box.querySelectorAll('[data-age-open]').forEach((b) => b.addEventListener('click', () => { const i = b.dataset.ageOpen; open[i] = !open[i]; redraw(); }));
    box.querySelectorAll('[data-age-other]').forEach((b) => b.addEventListener('click', () => { const k = b.dataset.ageOther; open[k] = !open[k]; redraw(); }));
    box.querySelectorAll('[data-age-copy]').forEach((b) => b.addEventListener('click', () => {
      const k = r.classes[Number(b.dataset.ageCopy)];
      copyReport(`【${k.name}】適合的人（${k.range}）共 ${k.people.length} 位\n` + k.people.map((p) => `${p.name}${p.temple ? '（' + p.temple + '）' : ''} ${p.label}${p.attended ? ' ✓有來' : ''}`).join('\n'));
    }));
  }

  // ---------- 關懷名單：以前常來、最近很久沒來的人 ----------

  /** 關懷名單：🆕 新朋友（來過一次、一個月沒再來，2026/11/24）排前面，再來是以前常來、最近很久沒來的人 */
  //   新朋友看全部類別（別的類別常來的不算新朋友），只列這一頁的類別裡來過的
  function careItems(events, today, all) {
    const here = new Set();
    events.forEach((e) => [e.tan, e.dao, e.unknown].forEach((l) => (l || []).forEach((n) => here.add(n))));
    return C.newcomerList(all || events, today).filter((v) => here.has(v.name)).concat(C.careList(events, today, state.careDays, 3));
  }

  function careHtml(events, today, all) {
    const list = careItems(events, today, all);
    return `
        <section class="stats-section care-section">
          <h3 class="admin-sub">💛 關懷名單<span class="h2-sub">過去一年來過 3 次以上，最近 ${state.careDays} 天沒有出席</span></h3>
          <div class="seg care-days no-print">${[30, 60, 90].map((d) => `<label class="seg-item"><input type="radio" name="careDays" value="${d}"${d === state.careDays ? ' checked' : ''}><span>${d} 天</span></label>`).join('')}</div>
          ${list.length ? `<ul class="care-list">${list.slice(0, state.careOpen ? list.length : 5).map((v, i) => `
            <li data-away="${i}"${v.isNew ? ' class="is-new"' : ''}><span class="care-name">${esc(v.name)}${v.isNew ? ' <span class="tag tag-new">🆕 新朋友</span>' : ''}${v.identity ? ` <span class="tag">${esc(v.identity)}</span>` : ''}</span>
              <span class="care-meta">${v.isNew ? `第一次來：${esc(Fmt.shortDate(v.last))} ${esc(v.lastName)}（${v.daysAgo} 天前），之後還沒再來` : `最後一次：${esc(Fmt.shortDate(v.last))} ${esc(v.lastName)}（${v.daysAgo} 天前）・過去一年 ${v.count} 次`}</span>
              <span class="care-act" data-away-act></span></li>`).join('')}</ul>
          ${list.length > 5 ? `<div class="care-more no-print"><button type="button" class="btn" data-care-more>${state.careOpen ? '▴ 收起來（只看前 5 位）' : `▾ 全部打開（還有 ${list.length - 5} 位）`}</button></div>` : ''}
          <div class="admin-actions no-print"><button type="button" class="btn" data-care-copy>複製關懷名單</button></div>` : '<p class="muted">沒有需要關懷的人 😊</p>'}
          <p class="hint">🆕 新朋友＝第一次來之後一個月還沒再來的人，第二次會不會來，最需要有人主動邀請。可以打電話或在 LINE 問候一下，邀請他們回來 🙏 問候過了按「✓ 已關心」記一句，大家就不會重複找同一位，以前誰關心過、說了什麼也看得到（也會記進那位成員的成全紀錄）。（只算出席、非陪同的紀錄）</p>
        </section>`;
  }

  /** ⚖️ 人力負荷（2026/11/24）：最近 30 天出勤比較多次的人，別都靠那幾位 */
  function busyHtml(events, today) {
    const r = C.busyList(events, today, 30, state.busyMin);
    return `
        <section class="stats-section busy-section">
          <h3 class="admin-sub">⚖️ 最近 30 天排比較多次的人<span class="h2-sub">有來的 ${r.total} 位平均 ${r.avg.toFixed(1)} 次</span></h3>
          <div class="seg busy-min no-print">${[6, 8, 10].map((d) => `<label class="seg-item"><input type="radio" name="busyMin" value="${d}"${d === state.busyMin ? ' checked' : ''}><span>${d} 次以上</span></label>`).join('')}</div>
          ${r.people.length ? `<ul class="busy-list">${r.people.slice(0, 20).map((v) => `
            <li><span class="busy-name">${esc(v.name)}${v.identity ? ` <span class="tag">${esc(v.identity)}</span>` : ''}</span>
              <span class="busy-count">${v.count} 次・${v.days} 天</span>
              <span class="busy-items">${v.items.slice(0, 4).map((x) => `${esc(x.name)} ${x.count}`).join('、')}${v.items.length > 4 ? `⋯等 ${v.items.length} 項` : ''}</span></li>`).join('')}</ul>`
            : `<p class="muted">最近 30 天沒有人出勤 ${state.busyMin} 次以上 😊</p>`}
          <p class="hint">感謝這幾位常常來！也留意別都靠同幾位：可以問問他們累不累，排班時邀請出勤排行後面、或關懷名單上的人一起分擔。</p>
        </section>`;
  }

  function bindCare(body, events, today, rerender, all) {
    body.querySelectorAll('input[name=busyMin]').forEach((r) => r.addEventListener('change', () => { state.busyMin = Number(r.value); keepPlace(body, '.busy-section', rerender); }));
    const more = body.querySelector('[data-care-more]');
    if (more) more.addEventListener('click', () => { state.careOpen = !state.careOpen; keepPlace(body, '.care-section', rerender); });
    body.querySelectorAll('input[name=careDays]').forEach((r) => r.addEventListener('change', () => { state.careDays = Number(r.value); rerender(); }));
    const list = careItems(events, today, all);
    if (list.length && body.querySelector('[data-away]')) awayCare(body, list);
    const cp = body.querySelector('[data-care-copy]');
    if (cp) cp.addEventListener('click', () => {
      copyReport(['💛 關懷名單（最近 ' + state.careDays + ' 天沒有出席；🆕＝新朋友）', ...list.map((v) => (v.isNew
        ? `🆕 ${v.name}：第一次來 ${Fmt.shortDate(v.last)} ${v.lastName}（${v.daysAgo} 天前），之後還沒再來`
        : `${v.name}：最後 ${Fmt.shortDate(v.last)} ${v.lastName}（${v.daysAgo} 天前），過去一年 ${v.count} 次`))].join('\n'));
    });
  }

  /**
   * 關懷名單的「✓ 已關心」（2026/11/24）：紀錄和教育的關心名單放在一起（EduCare.gs），代號＝名字|away|最後出席日
   * （回來又沒來，最後出席日變了，就是新的一筆）。名字是「名字（佛堂）」的拆開來。
   */
  async function awayCare(body, list) {
    let d;
    try { d = await Api.admin('adminEduCareList', {}, true); } catch (e) { return; } // 讀不到就只顯示名單
    const split = (n) => { const m = /^(.+)（(.+)）$/.exec(n); return m ? { name: m[1], temple: m[2] } : { name: n, temple: '' }; };
    const draw = () => body.querySelectorAll('[data-away]').forEach((li) => {
      const v = list[Number(li.dataset.away)];
      const p = split(v.name);
      const key = `${p.name}|${v.isNew ? 'new' : 'away'}|${v.last}`;
      const label = v.isNew ? '新朋友回訪' : '久沒來的關懷';
      const c = d.care[key];
      const last = EduCare.lastText(d.care, p.name, key);
      const box = li.querySelector('[data-away-act]');
      box.innerHTML = c ? `<span class="ecare-done">✓ 已關心（${esc(c.by)} ${esc(String(c.at).slice(5, 10).replace('-', '/'))}）${c.note ? '：' + esc(c.note) : ''}</span>${d.canEdit ? ' <button type="button" class="link-btn" data-away-undo>取消</button>' : ''}`
        : `${last ? `<span class="care-last">${esc(last)}</span>` : ''}${EduCare.claimLine((d.claims || {})[key], d.canEdit)}${d.canEdit ? `<span class="care-btns"><button type="button" class="btn btn-small btn-primary" data-away-ok>✓ 已關心</button>${(d.claims || {})[key] ? '' : '<button type="button" class="btn btn-small" data-claim>🙋 我來關心</button>'}</span>` : ''}`;
      li.classList.toggle('is-done', !!c);
      const ok = box.querySelector('[data-away-ok]');
      if (ok) ok.addEventListener('click', () => EduCare.openCare({ key, name: p.name, temple: p.temple, label, icon: v.isNew ? '🆕' : '💛', reason: v.isNew ? `第一次來是 ${Fmt.shortDate(v.last)} ${v.lastName}，${v.daysAgo} 天了還沒再來` : `最近 ${v.daysAgo} 天沒有來（最後一次 ${Fmt.shortDate(v.last)} ${v.lastName}）` }, d.care, (nd) => { d = nd; draw(); }));
      const cl = box.querySelector('[data-claim]');
      if (cl) cl.addEventListener('click', () => EduCare.openClaim({ key, name: p.name }, (nd) => { d = nd; draw(); }));
      const cu = box.querySelector('[data-claim-undo]');
      if (cu) cu.addEventListener('click', () => EduCare.undoClaim({ key, name: p.name }, (nd) => { d = nd; draw(); }));
      const un = box.querySelector('[data-away-undo]');
      if (un) un.addEventListener('click', async () => { try { d = await Api.admin('adminEduCare', { key, name: p.name, label, undo: true }); draw(); } catch (e) { alert(e.message); } });
    });
    draw();
  }

  /** 匯出 Excel：按鈕顯示處理中，失敗時提示 */
  async function exportXlsx(body, run) {
    const btn = body.querySelector('[data-xlsx]');
    const text = btn.textContent;
    btn.disabled = true;
    btn.textContent = '產生中⋯';
    try {
      await run();
      btn.textContent = '已下載 ✓';
    } catch (e) {
      alert(e.message || '匯出失敗，請再試一次');
      btn.textContent = text;
    }
    setTimeout(() => { btn.disabled = false; btn.textContent = text; }, 2500);
  }

  /** 類別、月季年、上一期下一期的按鈕（一般統計與教育統計共用） */
  // ---------- 📈 道親佔比折線圖（2026/11/23）：和長條圖同樣的期間，虛線是這幾期的平均 ----------

  // ---------- 道務、教育的圖（2026/12/2） ----------

  const shortP = (q) => (q.unit === 'quarter' ? (q.year - 1911) + 'Q' + q.n : q.unit === 'month' ? q.n + '月' : (q.year - 1911) + '年');
  const pctOf = (v) => (v === null || v === undefined ? '—' : Math.round(v * 100) + '%');

  /**
   * 簡單的折線圖：points＝[{ x（下面的字）, v（數字，null＝不畫）, cur（目前看的） }]
   * opts：{ title, note, fmt(v), avg（虛線，可省）, pct（0～1 的比例） }；少於 2 點不畫
   */
  function lineSvg(points, opts) {
    const has = points.map((pt, i) => Object.assign({ i }, pt)).filter((pt) => pt.v !== null && pt.v !== undefined);
    if (has.length < 2) return '';
    const n = points.length;
    const W = 480, H = 220, top = 34, bottom = 30; // 寬度固定：點多時字也不會變太小
    const vs = has.map((pt) => pt.v).concat(opts.avg !== undefined && opts.avg !== null ? [opts.avg] : []);
    let lo = Math.min(...vs), hi = Math.max(...vs);
    if (opts.pct) { lo = Math.max(0, lo - 0.08); hi = Math.min(1, hi + 0.08); } else { const pad = Math.max(1, (hi - lo) * 0.2); lo = Math.max(0, lo - pad); hi += pad; }
    const X = (i) => (W / n) * (i + 0.5);
    const Y = (v) => top + (1 - (v - lo) / Math.max(opts.pct ? 0.01 : 1, hi - lo)) * (H - top - bottom);
    const every = Math.ceil(n / 8); // 點太多：每隔幾個才寫字
    const showVal = (pt) => pt.cur || n <= 8 || pt.i % every === 0 || pt.i === n - 1;
    const avg = opts.avg;
    return `
          <div class="ratio-line">
            <p class="ratio-title">${opts.title}${opts.note ? `<small>${opts.note}</small>` : ''}</p>
            <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.title.replace(/<[^>]+>/g, ''))}：${has.map((pt) => esc(pt.x) + ' ' + opts.fmt(pt.v)).join('、')}">
              ${avg !== undefined && avg !== null ? `<line x1="0" x2="${W}" y1="${Y(avg).toFixed(1)}" y2="${Y(avg).toFixed(1)}" class="rl-avg"/>` : ''}
              <polyline points="${has.map((pt) => X(pt.i).toFixed(1) + ',' + Y(pt.v).toFixed(1)).join(' ')}" class="rl-line"/>
              ${has.map((pt) => `<circle cx="${X(pt.i).toFixed(1)}" cy="${Y(pt.v).toFixed(1)}" r="${pt.cur ? 7 : 5}" class="rl-dot${avg === undefined || avg === null || pt.v >= avg ? ' is-hi' : ' is-lo'}${pt.cur ? ' is-cur' : ''}"/>
              ${showVal(pt) ? `<text x="${X(pt.i).toFixed(1)}" y="${(Y(pt.v) - 12).toFixed(1)}" text-anchor="middle" class="rl-val${pt.cur ? ' is-cur' : ''}">${opts.fmt(pt.v)}</text>` : ''}`).join('')}
              ${points.map((pt, i) => (n <= 8 || i % every === 0 || i === n - 1 || pt.cur ? `<text x="${X(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" class="rl-x${pt.cur ? ' is-cur' : ''}">${esc(pt.x)}</text>` : '')).join('')}
            </svg>
          </div>`;
  }

  /** 📈 最近幾期的人數（長條）與出席率（折線）；點長條換期間 */
  function eduTrendHtml(data, cat, p, picked, L) {
    const N = TREND_COUNT[p.unit];
    const nowP = C.periodOf(p.unit, data.today);
    const listTo = (end) => Array.from({ length: N }, (_, k) => C.shift(end, k - N + 1));
    let ps = listTo(nowP);
    if (!ps.some((q) => q.year === p.year && q.n === p.n)) ps = listTo(p);
    const rows = ps.map((q) => ({ q, t: EduStats.totals(data.eduSessions || [], data.events, (d) => C.contains(q, d), cat, picked) }));
    if (rows.filter((r) => r.t.hasData).length < 2) return '';
    const max = Math.max(1, ...rows.map((r) => r.t.students));
    const isCur = (q) => q.year === p.year && q.n === p.n;
    const U = C.UNIT_NAME[p.unit];
    const pres = rows.reduce((s, r) => s + r.t.present, 0);
    const base = rows.reduce((s, r) => s + (cat === '教育' ? r.t.expected : r.t.present + r.t.absent), 0);
    const nowIn = C.contains(nowP, data.today) && rows.some((r) => isCur(r.q) || (r.q.year === nowP.year && r.q.n === nowP.n));
    return `
        <section class="stats-section" data-etrend>
          <h3 class="admin-sub">📈 最近 ${N} ${p.unit === 'month' ? '個月' : U}的${L.person}人數與出席率</h3>
          <p class="trend-explain">長條＝那一${U}來過的${L.person}（同一人只算 1 位），上面是人數、下面小字是上了幾${L.unit}；折線是出席率。點長條，整頁換成那一${U}。${nowIn ? `最右邊的本${U}還沒結束，之後還會增加。` : ''}</p>
          <div class="trend etrend">
            ${rows.map((r, i) => {
              const h = Math.round((r.t.students / max) * 100);
              return `<button type="button" class="trend-col${isCur(r.q) ? ' is-current' : ''}" data-etrend-pick="${i}" data-y="${r.q.year}" data-n="${r.q.n}"${r.t.hasData || isCur(r.q) ? '' : ' disabled'} aria-label="${esc(C.label(r.q))}：${L.person} ${r.t.students} 位、${r.t.sessions} ${L.unit}、出席率 ${pctOf(r.t.rate)}">
                <span class="trend-val">${r.t.hasData ? r.t.students : ''}</span>
                <span class="trend-bar is-edu" style="height:${h}%"></span>
                <span class="trend-label">${esc(C.label(r.q, true)).replace('年', '年<br>')}${r.t.hasData ? `<em>${r.t.sessions} ${L.unit}</em>` : ''}</span>
              </button>`;
            }).join('')}
          </div>
          ${lineSvg(rows.map((r) => ({ x: shortP(r.q), v: r.t.hasData ? r.t.rate : null, cur: isCur(r.q) })), { pct: true, fmt: pctOf, avg: base ? pres / base : null, title: '📈 出席率的升降', note: `虛線＝這 ${N} ${p.unit === 'month' ? '個月' : U}的平均 ${base ? pctOf(pres / base) : '—'}；${cat === '教育' ? '學生從第一次來這門課起，每' + L.unit + '都算' : '出席÷（出席＋未到）'}` })}
        </section>`;
  }

  /** 各課程比一比：橫條＝人數，旁邊出席率（顏色：8 成以上綠、6 成以上黃、以下紅）；點了看出缺勤表 */
  function courseBarsHtml(courses, cur, L) {
    if (courses.length < 2) return '';
    const max = Math.max(1, ...courses.map((c) => c.students.length));
    const tone = (r) => (r === null ? '' : r >= 0.8 ? ' is-good' : r >= 0.6 ? ' is-mid' : ' is-low');
    return `<div class="cbars">${courses.map((c, i) => `
            <button type="button" class="cbar${c === cur ? ' is-current' : ''}" data-course="${i}">
              <span class="cbar-name">${esc(c.name)}</span>
              <span class="cbar-track"><span class="cbar-lane"><span class="cbar-fill" style="width:${Math.max(2, Math.round((c.students.length / max) * 100))}%"></span></span><b class="cbar-n">${c.students.length} 位</b></span>
              <span class="cbar-rate${tone(c.rate)}">出席率 ${pctOf(c.rate)}</span>
            </button>`).join('')}</div>
          <p class="hint">長條＝${L.person}人數（同一人只算 1 位）；出席率 8 成以上綠色、6～8 成黃色、6 成以下紅色。點一個${L.item}看下面的出缺勤表。</p>`;
  }

  /** 每堂（場）來了幾位：選到的那個課程；沒有出席紀錄的那堂不畫 */
  function sessionLineHtml(c, L) {
    if (c.sessions.length < 2) return '';
    const md = (d) => Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10));
    const pts = c.sessions.map((s) => ({ x: md(s.date), v: c.perSession[s.key] || null }));
    const vals = pts.filter((pt) => pt.v !== null).map((pt) => pt.v);
    if (vals.length < 2) return '';
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    return lineSvg(pts, { title: `👥 每${L.unit}來了幾位`, note: `虛線＝平均每${L.unit} ${Math.round(avg * 10) / 10} 位；高於虛線＝比平常多人。沒有出席紀錄的那${L.unit}不畫。`, fmt: (v) => (Math.round(v * 10) / 10) + '', avg });
  }

  function ratioLineHtml(trend, p) {
    const pts = trend.map((t, i) => ({ i, t, v: t.total ? t.dao / t.total : null }));
    const has = pts.filter((x) => x.v !== null);
    if (has.length < 2) return '';
    const sumDao = trend.reduce((n, t) => n + t.dao, 0), sumAll = trend.reduce((n, t) => n + t.total, 0);
    const avg = sumAll ? sumDao / sumAll : 0;
    const W = trend.length * 60, H = 230, top = 34, bottom = 30;
    // 上下範圍依資料放大（升降才看得清楚）
    const vs = has.map((x) => x.v).concat([avg]);
    const lo = Math.max(0, Math.min(...vs) - 0.08), hi = Math.min(1, Math.max(...vs) + 0.08);
    const X = (i) => i * 60 + 30;
    const Y = (v) => top + (1 - (v - lo) / Math.max(0.01, hi - lo)) * (H - top - bottom);
    const line = has.map((x) => `${X(x.i)},${Y(x.v).toFixed(1)}`).join(' ');
    const isCur = (t) => t.period.year === p.year && t.period.n === p.n;
    return `
          <div class="ratio-line" data-ratio-line>
            <p class="ratio-title">📈 道親佔比的升降<small>虛線＝這 ${trend.length} ${p.unit === 'month' ? '個月' : p.unit === 'quarter' ? '季' : '年'}的平均 ${C.pct(avg)}；高於虛線＝道親比例比平常高</small></p>
            <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="道親佔比折線圖：${has.map((x) => esc(C.label(x.t.period, 'plain')) + ' ' + C.pct(x.v)).join('、')}">
              <line x1="0" x2="${W}" y1="${Y(avg).toFixed(1)}" y2="${Y(avg).toFixed(1)}" class="rl-avg"/>
              <text x="4" y="${(Y(avg) + 18).toFixed(1)}" text-anchor="start" class="rl-avg-t">平均 ${C.pct(avg)}</text>
              <polyline points="${line}" class="rl-line"/>
              ${has.map((x) => `<circle cx="${X(x.i)}" cy="${Y(x.v).toFixed(1)}" r="${isCur(x.t) ? 7 : 5}" class="rl-dot${x.v >= avg ? ' is-hi' : ' is-lo'}${isCur(x.t) ? ' is-cur' : ''}"/>
              <text x="${X(x.i)}" y="${(Y(x.v) - 12).toFixed(1)}" text-anchor="middle" class="rl-val${isCur(x.t) ? ' is-cur' : ''}">${C.pct(x.v)}</text>`).join('')}
              ${trend.map((t, i) => `<text x="${X(i)}" y="${H - 8}" text-anchor="middle" class="rl-x${isCur(t) ? ' is-cur' : ''}">${esc(p.unit === 'quarter' ? (t.period.year - 1911) + 'Q' + t.period.n : p.unit === 'month' ? t.period.n + '月' : (t.period.year - 1911) + '年')}</text>`).join('')}
            </svg>
          </div>`;
  }

  // ---------- 🗓 月份熱度表（2026/11/23）：一列一年、一格一個月，顏色越深人次越多；點格子看那個月 ----------

  function heatHtml(ev, p, today) {
    if (!ev.length) return '';
    const kind = state.heatKind === 'ratio' ? 'ratio' : 'total';
    const cells = {};
    ev.forEach((e) => {
      const k = e.date.slice(0, 7);
      const c = cells[k] || (cells[k] = { total: 0, dao: 0, events: 0 });
      c.total += e.dao.length + e.tan.length + e.unknown.length;
      c.dao += e.dao.length;
      c.events += 1;
    });
    const years = [];
    const y0 = Number(Object.keys(cells).sort()[0].slice(0, 4)), y1 = Number(today.slice(0, 4));
    for (let y = y1; y >= y0; y--) years.push(y);
    const max = Math.max(1, ...Object.values(cells).map((c) => c.total));
    const val = (c) => (kind === 'ratio' ? (c.total ? c.dao / c.total : null) : c.total);
    const shade = (c) => { const v = val(c); if (v === null || !c.total) return 0; return kind === 'ratio' ? v : v / max; };
    const curK = p.unit === 'month' ? `${p.year}-${String(p.n).padStart(2, '0')}` : '';
    return `
        <section class="stats-section" data-heatmap>
          <h3 class="admin-sub">🗓 每個月的熱度</h3>
          <div class="seg heat-kind no-print">${[['total', '出勤人次'], ['ratio', '道親佔比']].map(([v, l]) => `<label class="seg-item"><input type="radio" name="heatkind" value="${v}"${v === kind ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>
          <p class="hint">一列一個月、一欄一年（同一個月可以比不同年）；顏色越深＝${kind === 'ratio' ? '道親佔比越高' : '人次越多'}。哪幾個月每年都比較冷，一眼就看得出來。點格子看那個月的統計。</p>
          <div class="heat-wrap"><table class="heat">
            <thead><tr><th></th>${years.slice().reverse().map((y) => `<th>${y - 1911} 年</th>`).join('')}</tr></thead>
            <tbody>${Array.from({ length: 12 }, (_, i) => `<tr><th>${i + 1} 月</th>${years.slice().reverse().map((y) => {
              const k = `${y}-${String(i + 1).padStart(2, '0')}`;
              const c = cells[k];
              if (k > today.slice(0, 7)) return '<td class="heat-future"></td>';
              if (!c) return `<td class="heat-empty${k === curK ? ' is-cur' : ''}">·</td>`;
              const a = shade(c);
              const ratio = c.total ? c.dao / c.total : null;
              return `<td class="${k === curK ? 'is-cur' : ''}"><button type="button" class="heat-cell${a > 0.55 ? ' is-dark' : ''}" style="--a:${(0.12 + a * 0.88).toFixed(2)}" data-heat="${y}-${i + 1}" title="${y - 1911} 年 ${i + 1} 月：${c.total} 人次、道親 ${C.pct(ratio)}、${c.events} 場"><b>${kind === 'ratio' ? C.pct(ratio) : c.total}</b><small>${kind === 'ratio' ? c.total + ' 人次' : '道親 ' + C.pct(ratio)}</small></button></td>`;
            }).join('')}</tr>`).join('')}</tbody>
          </table></div>
          <p class="heat-legend"><span>少</span><i style="--a:.15"></i><i style="--a:.4"></i><i style="--a:.65"></i><i style="--a:.9"></i><span>多</span>${kind === 'ratio' ? '<small>（大字＝道親佔比，小字＝人次）</small>' : '<small>（大字＝出勤人次，小字＝道親佔比）</small>'}</p>
        </section>`;
  }

  // ---------- 🔍 變化的原因（2026/11/23）：和上一期、去年同期比，差在哪裡 ----------

  function whyHtml(ev, p, today, lyP, groups) {
    const vs = state.whyVs === 'ly' && lyP ? 'ly' : 'prev';
    const r = C.explain(ev, p, today, vs, groups);
    const pickVs = `<div class="seg why-vs no-print">${[['prev', '比' + C.prevName(p.unit)], lyP ? ['ly', '比' + C.lastYearName(p.unit)] : null].filter(Boolean).map(([v, l]) => `<label class="seg-item"><input type="radio" name="whyvs" value="${v}"${v === vs ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>`;
    if (!r) return `<section class="stats-section why"><h3 class="admin-sub">🔍 變化的原因</h3>${pickVs}<p class="muted">${vs === 'ly' ? C.lastYearName(p.unit) : C.prevName(p.unit)}沒有資料，沒辦法比。</p></section>`;
    const qName = esc(C.label(r.q, 'plain'));
    const n = (x) => (x > 0 ? '+' + x : x < 0 ? '−' + -x : '0');
    const cls = (x) => (x > 0 ? 'is-up' : x < 0 ? 'is-down' : '');
    const items = state.whyAll ? r.items : r.items.slice(0, 6);
    const names = (list) => list.slice(0, 30).map(esc).join('、') + (list.length > 30 ? `⋯等 ${list.length} 位` : '');
    return `
        <section class="stats-section why">
          <h3 class="admin-sub">🔍 變化的原因<span class="h2-sub">和${qName}比</span></h3>
          ${pickVs}
          ${r.partial ? `<p class="hint">這一${C.UNIT_NAME[p.unit]}還沒過完，${qName}只算到相同天數，比較才公平。</p>` : ''}
          <ul class="why-list">
            <li><b>👥 道親佔比</b><span>${esc(r.ratio.why || '—')}</span></li>
            <li><b>📊 出勤人次</b><span>${esc(r.count.why)}</span></li>
          </ul>
          ${r.items.length ? `
          <h4 class="why-h">差最多的活動<small>（人次：${qName} → 這一${C.UNIT_NAME[p.unit]}）</small></h4>
          <div class="hq-table-wrap"><table class="stats-table why-table">
            <thead><tr><th>活動</th><th>${esc(C.label(r.q, true))}</th><th>這一${C.UNIT_NAME[p.unit]}</th><th>差</th><th>道親</th><th>壇辦</th></tr></thead>
            <tbody>${items.map((x) => `<tr><th>${esc(x.name)}${!x.b.events ? `<small class="why-tag">這一${C.UNIT_NAME[p.unit]}才有</small>` : !x.a.events ? `<small class="why-tag is-gone">這一${C.UNIT_NAME[p.unit]}沒有</small>` : ''}</th>
              <td>${x.b.total}<small>（${x.b.events} 場）</small></td><td>${x.a.total}<small>（${x.a.events} 場）</small></td>
              <td class="${cls(x.d)}"><b>${n(x.d)}</b></td><td class="${cls(x.dDao)}">${n(x.dDao)}</td><td class="${cls(x.dTan)}">${n(x.dTan)}</td></tr>`).join('')}</tbody>
          </table></div>
          ${r.items.length > 6 ? `<button type="button" class="btn btn-small no-print" data-why-more>${state.whyAll ? '只看前 6 個' : `看全部 ${r.items.length} 個活動`}</button>` : ''}` : ''}
          <h4 class="why-h">道親的變化</h4>
          <details class="why-people"${r.lostDao.length ? '' : ' hidden'}><summary>${qName}有來、這一${C.UNIT_NAME[p.unit]}沒來的道親：<b>${r.lostDao.length} 位</b>（點開看是誰，可以去關心）</summary><p>${names(r.lostDao)}</p></details>
          <details class="why-people"${r.newDao.length ? '' : ' hidden'}><summary>這一${C.UNIT_NAME[p.unit]}新來的道親（${qName}都沒來過）：<b>${r.newDao.length} 位</b></summary><p>${names(r.newDao)}</p></details>
          ${!r.lostDao.length && !r.newDao.length ? '<p class="muted">來的道親和以前一樣。</p>' : ''}
          <p class="hint">「差」＝這一${C.UNIT_NAME[p.unit]}減${qName}的人次（＋多、−少）。道親佔比下降，不一定是道親沒來，也可能是那段期間壇辦特別多（例如大活動）。</p>
          ${groupsHtml(ev, groups)}
        </section>`;
  }

  /** 🔗 活動改過名字：把新舊名稱對起來（只影響統計；2026/11/23） */
  const canGroup = () => ['總管理者', '勤務', '道務', '教育'].indexOf((Api.adminWho() || {}).role) !== -1;
  function groupsHtml(ev, groups) {
    const keys = Object.keys(groups);
    const sug = canGroup() ? C.suggestGroups(ev, groups) : [];
    const names = [...new Set(ev.map((e) => e.series || e.name))].sort((a, b) => a.localeCompare(b, 'zh-Hant'));
    return `<details class="why-groups no-print"${state.grpOpen || (!keys.length && sug.length) ? ' open' : ''} data-grp>
      <summary>🔗 活動改過名字？把新舊名稱對起來${keys.length ? `（已對好 ${keys.length} 個）` : sug.length ? `（有 ${sug.length} 個建議）` : ''}</summary>
      <p class="hint">同一種活動換了名字（例：「區中心打掃」改成「初一十五打掃」），統計會當成兩個活動，「差最多的活動」就看不準。對起來以後，舊名稱算成新名稱。只影響統計，不會改到勤務。</p>
      ${keys.length ? `<ul class="grp-list">${keys.map((k) => `<li><span>${esc(k)}</span><b>→ ${esc(groups[k])}</b>${canGroup() ? `<button type="button" class="btn btn-small btn-quiet-danger" data-grp-del="${esc(k)}" aria-label="不要對起來：${esc(k)}">🗑</button>` : ''}</li>`).join('')}</ul>` : ''}
      ${sug.length ? `<p class="grp-sub">💡 系統找到的可能是同一個活動（舊名稱只在以前出現、新名稱只在後來出現），勾對的：</p>
        <ul class="grp-list">${sug.map((x, i) => `<li><label class="check"><input type="checkbox" data-grp-sug="${i}"> ${esc(x.from)}</label><b>→ ${esc(x.to)}</b></li>`).join('')}</ul>
        <button type="button" class="btn btn-small btn-primary" data-grp-apply>把勾的對起來</button>` : ''}
      ${canGroup() ? `<div class="grp-add"><span>自己對：</span><select class="input" data-grp-from><option value="">舊名稱</option>${names.map((n) => `<option>${esc(n)}</option>`).join('')}</select><span>→</span><select class="input" data-grp-to><option value="">算成</option>${names.map((n) => `<option>${esc(n)}</option>`).join('')}</select><button type="button" class="btn btn-small" data-grp-add>加入</button></div>` : ''}
    </details>`;
  }
  /** 存歸類（勾的建議、自己對的、刪掉的），存好重畫、畫面停在原地 */
  function bindGroups(body, guard, data, rerender, ev) {
    const box = body.querySelector('[data-grp]');
    if (!box) return;
    box.addEventListener('toggle', () => { state.grpOpen = box.open; });
    const save = async (next) => {
      Busy.show('存檔中⋯');
      try {
        const res = await Api.admin('adminStatsGroupsSave', { groups: next });
        data.statsGroups = res.statsGroups;
        Busy.hide();
        state.grpOpen = true;
        keepPlace(body, '[data-grp]', rerender);
      } catch (e) { Busy.hide(); if (!guard(e)) alert(e.message); }
    };
    const cur = () => Object.assign({}, data.statsGroups || {});
    box.querySelectorAll('[data-grp-del]').forEach((b) => b.addEventListener('click', () => { const g = cur(); delete g[b.dataset.grpDel]; save(g); }));
    const ap = box.querySelector('[data-grp-apply]');
    if (ap) ap.addEventListener('click', () => {
      const sug = C.suggestGroups(ev, data.statsGroups || {});
      const picked = [...box.querySelectorAll('[data-grp-sug]:checked')].map((x) => sug[Number(x.dataset.grpSug)]).filter(Boolean);
      if (!picked.length) { alert('請先勾要對起來的名稱'); return; }
      const g = cur();
      picked.forEach((x) => { g[x.from] = x.to; });
      save(g);
    });
    const add = box.querySelector('[data-grp-add]');
    if (add) add.addEventListener('click', () => {
      const from = box.querySelector('[data-grp-from]').value, to = box.querySelector('[data-grp-to]').value;
      if (!from || !to || from === to) { alert('請選兩個不一樣的名稱'); return; }
      const g = cur();
      g[from] = to;
      save(g);
    });
  }

  /** 重畫但畫面停在原地：sel 那一塊重畫前後在螢幕上同一個位置（不會跳到最上面） */
  function keepPlace(body, sel, fn) {
    const a = body.querySelector(sel);
    const before = a ? a.getBoundingClientRect().top : null;
    fn();
    const b = body.querySelector(sel);
    if (b && before !== null) window.scrollBy(0, b.getBoundingClientRect().top - before);
  }

  function bindNav(body, data, rerender) {
    body.querySelectorAll('input[name=scat]').forEach((r) => r.addEventListener('change', () => { state.category = r.value; rerender(); }));
    body.querySelectorAll('input[name=unit]').forEach((r) => r.addEventListener('change', () => {
      state.unit = r.value;
      state.period = C.periodOf(state.unit, data.today);
      rerender();
    }));
    body.querySelectorAll('[data-move]').forEach((b) => b.addEventListener('click', () => {
      state.period = C.shift(state.period, Number(b.dataset.move));
      rerender();
    }));
    const latest = body.querySelector('[data-latest]');
    if (latest) latest.addEventListener('click', () => { state.period = C.periodOf(state.unit, data.today); rerender(); });
  }

  async function copyReport(text) {
    try {
      await navigator.clipboard.writeText(text);
      showText(text, '已複製，可以直接貼到 LINE');
    } catch (e) {
      showText(text, '無法自動複製，請長按下面的文字全選後複製');
    }
  }

  function showText(text, title) {
    const m = Modal.open(`
      <h2 class="modal-title">${esc(title)}</h2>
      <textarea class="day-text" rows="10" readonly>${esc(text)}</textarea>
      <div class="modal-actions"><button type="button" class="btn btn-block" data-close>關閉</button></div>`);
    m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
  }

  async function updateSheet(body, guard, year) {
    Busy.show(`更新 ${year - 1911} 年統計中⋯`, '約需 10–20 秒');
    try {
      const res = await Api.admin('adminUpdateStatsSheet', { year });
      Busy.hide();
      const note = body.querySelector('[data-sheet-note]');
      if (note) note.textContent = `試算表「統計」分頁已更新（${res.updatedAt}）。到試算表選「檔案 → 下載 → Microsoft Excel」就能存成 .xlsx。`;
    } catch (err) {
      Busy.hide();
      if (!guard(err)) showText(err.message || '更新失敗', '更新失敗');
    }
  }

  window.StatsPage = { show };
})();
