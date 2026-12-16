// 報名表單：選了愿項目（額滿反灰）→ 選日期（多天勤務）→ 填名字（自動提示、可多人、選道親／壇辦／未求道；壇辦可選了愿／陪同）→ 確認報名。
// 名額與重複的最終判斷在伺服器（LockService 鎖定），這裡只做提示。
(function () {
  'use strict';

  const esc = Fmt.esc;
  const IDENTITIES = ['道親', '壇辦', '未求道'];
  const KNOWN_IDENTITIES = IDENTITIES.concat(['點傳師']); // 成員名單上可能登記的（點傳師只由名單帶入）

  function normalize(name) {
    return String(name || '').replace(/^[\s　]+|[\s　]+$/g, '');
  }

  // 從 LINE 貼上的名單常有編號：「1.百里 2.淳如」「①百里」「(1)百里」「1、百里」，編號都拿掉只留名字
  const LIST_MARK = /[(（]?[0-9０-９]{1,2}[.．、)）:：](?![0-9０-９])|[(（][0-9０-９]{1,2}[)）]|[①-⑳]/g;
  const cleanPart = (p) => normalize(String(p).replace(/^[\s　0-9０-９\-－]+|[\s　0-9０-９\-－]+$/g, ''));

  /**
   * 一格打了好幾個名字就拆開：王小明.測試甲、王小明 測試甲、一行一個、1.百里 2.淳如（編號拿掉）。
   * 空白只在每段都是兩個字以上的中文時才算分隔（英文名字中間的空白不拆）。
   */
  function splitInput(raw) {
    const text = String(raw || '').replace(LIST_MARK, '、').replace(/\r?\n/g, '、');
    const byMark = text.split(/[、,，.。．\/／;；|]+/).map(cleanPart).filter(Boolean);
    return byMark.flatMap((part) => {
      const bySpace = part.split(/[\s　]+/).map(cleanPart).filter(Boolean);
      return bySpace.length > 1 && bySpace.every((x) => /^[一-鿿]{2,}$/.test(x)) ? bySpace : [part];
    });
  }

  /**
   * 打的名字是成員名單上的誰（2026/12/16）：完全同名 → 完全同別名 → 只打名字沒打姓（本名或別名去掉姓，例：別名「王小明」打「小明」）。
   * members：searchMembers 的結果（alias）或後台成員名單（aliases）。回傳 { by: 'name'|'alias'|'given'|'', list: [成員] }
   */
  function matchTyped(typed, members) {
    const n = normalize(typed);
    const aliases = (m) => m.aliases || (m.alias ? [m.alias] : []);
    const given = (x) => x.length > n.length && x.length <= n.length + 2 && x.slice(-n.length) === n;
    const steps = [['name', (m) => m.name === n], ['alias', (m) => aliases(m).indexOf(n) !== -1]];
    if (n.length >= 2) steps.push(['given', (m) => given(m.name) || aliases(m).some(given)]);
    for (const [by, test] of steps) {
      const list = n ? (members || []).filter(test) : [];
      if (list.length) return { by, list };
    }
    return { by: '', list: [] };
  }

  function mount(el, duty, defaultDate, onSuccess) {
    const allDates = Fmt.datesBetween(duty.start, duty.end);
    const openDates = allDates.filter((d) => d > duty.today); // 勤務當天（含）之後不能報名
    const multiDay = allDates.length > 1;
    const state = {
      // 選到的了愿項目；可兼任的勤務可以複選，其他勤務最多一個
      positionIds: new Set(duty.positions.length === 1 ? [duty.positions[0].id] : []),
      // 好幾天的勤務：一開始都不勾，讓大家自己選；只有一天的直接選那天
      dates: new Set(multiDay ? [] : [openDates[0]].filter(Boolean)),
      entries: [], // { name, identity: '道親'|'壇辦'|'未求道'|'', accompany }
      leader: '', // 勤務有組長職稱時：這次報名誰當組長（名字；空白＝這次沒有）
      showMissing: false, // 送出時有人沒選身分，標示出來
      submitting: false
    };
    // 報名選佛堂的勤務：先選佛堂，再點這個佛堂的家人（2026/11/2）
    const TEMPLE_KEY = 'duty-calendar:signup-temple';
    const templeCache = new Map(); // 佛堂 → 家人 [{ name, identity }]（讀不到是 null）
    let temples = [];
    state.temple = '';
    const searchCache = new Map(); // 查詢字 → 成員陣列
    const knownIdentity = new Map(); // 提示中出現過的成員 → 成員名單上的身分
    let searchToken = 0;
    let searchTimer = null;
    let step = 1;
    // 可兼任（可報多項）的勤務：上面只顯示名額，每個人在自己的名字卡勾項目，不會上下兩處都能選
    const perPerson = !!duty.multi && duty.positions.length > 1;
    // 道務、教育的活動、勤務類的「活動」只有一個「參加」：不用選項目，直接填名字
    const single = (duty.category === '道務' || duty.category === '教育' || duty.nature === '活動') && duty.positions.length === 1;
    // 道務、教育、活動：壇辦不用選了愿／陪同，一律是報名
    const freeJoin = duty.category === '道務' || duty.category === '教育' || (duty.nature === '活動' && duty.positions.length === 1);

    el.innerHTML = `
      <h2>我要報名</h2>
      <form class="signup-form" novalidate>
        <fieldset class="field"${perPerson || single ? ' hidden' : ''}>
          <legend>${perPerson || single ? '了愿項目名額' : `<span class="step">${step++}</span>選了愿項目`}</legend>
          <div class="choices" data-positions></div>
          ${perPerson ? '<p class="hint">這個勤務可以一人兼任多個項目：加入名字後，在每個人的名字下面勾他要報的項目（可以勾好幾項）。</p>' : ''}
        </fieldset>
        ${multiDay ? `
        <fieldset class="field">
          <legend><span class="step">${step++}</span>選日期<small>可複選</small></legend>
          <div class="choices choices-dates" data-dates></div>
        </fieldset>` : ''}
        <fieldset class="field">
          <legend><span class="step">${step++}</span>填名字<small>可一次加入多人</small></legend>
          ${duty.templePick ? '<div class="temple-pick" data-temple-pick><p class="muted small">佛堂讀取中⋯</p></div>' : ''}
          <div class="name-row">
            <input type="text" class="input" data-name-input placeholder="輸入名字" autocomplete="off" enterkeyhint="done" aria-label="名字">
            <button type="button" class="btn" data-add>加入</button>
          </div>
          <div class="suggestions" data-suggestions aria-live="polite"></div>
          <ul class="name-list" data-names></ul>
          ${duty.leaderTitle ? '<div class="leader-pick" data-leader-pick></div>' : ''}
          <p class="hint">幫長輩或家人報名時，可以連續加入多個名字${perPerson ? '，每個名字下面各自勾項目' : duty.positions.length > 1 ? '；有人要報不同的了愿項目，按他名字下的<span class="nw">「這個人改報別的」</span>' : ''}。按<span class="nw">「確認報名」</span>後會跳出視窗，請每個人選<span class="nw">「道親」</span><span class="nw">「壇辦」</span>或<span class="nw">「未求道」</span>（成員名單上已登記的會自動帶入）。壇辦可選<span class="nw">「陪同」</span>，陪同不佔名額。</p>
        </fieldset>
        <div class="form-error" data-error role="alert" hidden></div>
        <button type="submit" class="btn btn-primary btn-block" data-submit>確認報名</button>
      </form>`;

    const $ = (sel) => el.querySelector(sel);
    const form = $('form');
    const input = $('[data-name-input]');

    // ---------- 了愿項目 ----------

    function count(date, positionId) {
      const day = duty.days[date];
      return (day && day.counts[positionId]) || 0;
    }

    function isFull(position, date) {
      return position.max !== null && count(date, position.id) >= position.max;
    }

    function renderPositions() {
      const dates = Array.from(state.dates);
      $('[data-positions]').innerHTML = duty.positions.map((p) => {
        const fullAll = dates.length > 0 && dates.every((d) => isFull(p, d));
        const checked = state.positionIds.has(p.id) && !fullAll;
        let sub;
        if (fullAll) sub = '額滿';
        else if (dates.length === 1) {
          const c = count(dates[0], p.id);
          sub = p.max !== null ? `已報 ${c}／${p.max}` : `已報 ${c} 人`;
        } else sub = p.max !== null ? `每天 ${p.max} 人` : '不限人數';
        if (perPerson) {
          return `<div class="choice is-static${fullAll ? ' is-disabled' : ''}"><span class="choice-main">${esc(p.name)}</span><span class="choice-sub">${esc(sub)}</span></div>`;
        }
        return `
          <label class="choice${fullAll ? ' is-disabled' : ''}${checked ? ' is-checked' : ''}">
            <input type="radio" name="position" value="${esc(p.id)}"${checked ? ' checked' : ''}${fullAll ? ' disabled' : ''}>
            <span class="choice-main">${esc(p.name)}${p.slot && p.name.indexOf(p.slot) === -1 ? `<small>${esc(p.slot)}</small>` : ''}</span>
            <span class="choice-sub">${esc(sub)}</span>
          </label>`;
      }).join('');
      // 額滿（不能勾）的項目從選擇中拿掉
      if (!perPerson) state.positionIds.forEach((id) => { const el = $(`[data-positions] input[value="${id}"]`); if (!el || !el.checked) state.positionIds.delete(id); });
    }

    /** 已選的日期（沒選日期時看所有還能報的日子）這個項目都額滿了 */
    function positionFull(p) {
      const dates = state.dates.size ? Array.from(state.dates) : allDates.filter((d) => d > duty.today);
      return dates.length > 0 && dates.every((d) => isFull(p, d));
    }

    // ---------- 日期（多天勤務） ----------

    /** 組長：選的日期已經有組長就只顯示是誰；沒有就讓這次報名的其中一位當（陪同的不行） */
    function renderLeader() {
      const box = $('[data-leader-pick]');
      if (!box) return;
      const title = duty.leaderTitle;
      const taken = (duty.signups || []).filter((s) => s.leader && state.dates.has(s.date));
      if (taken.length) {
        state.leader = '';
        box.innerHTML = `<p class="leader-taken">★ 已經有${esc(title)}：<strong>${esc([...new Set(taken.map((s) => s.name))].join('、'))}</strong></p>`;
        return;
      }
      const can = state.entries.filter((e) => !e.accompany);
      if (!can.some((e) => e.name === state.leader)) state.leader = '';
      box.innerHTML = `
        <p class="leader-title">★ ${esc(title)}<small>每天一位就好，還沒有人當</small></p>
        ${can.length ? `<div class="leader-options">${can.map((e) => `<label class="segment${state.leader === e.name ? ' is-checked' : ''}"><input type="radio" name="leader" value="${esc(e.name)}" data-leader-name${state.leader === e.name ? ' checked' : ''}>${esc(e.name)}</label>`).join('')}
          <label class="segment${!state.leader ? ' is-checked' : ''}"><input type="radio" name="leader" value="" data-leader-name${!state.leader ? ' checked' : ''}>這次沒有</label></div>`
          : '<p class="muted">加入名字後，可以選一位當' + esc(title) + '。</p>'}`;
    }

    /** 這個人報的項目，某天有沒有額滿（勾他自己的日期用） */
    function entryFull(e, d) {
      const pids = e.custom ? [...e.positionIds] : [...state.positionIds];
      return duty.positions.some((p) => pids.indexOf(p.id) !== -1 && isFull(p, d));
    }

    function renderDates() {
      renderLeader();
      if (!multiDay) return;
      const chosen = duty.positions.filter((p) => state.positionIds.has(p.id) || state.entries.some((e) => e.positionIds.has(p.id)));
      const position = chosen.length === 1 ? chosen[0] : null; // 只選一項時才顯示該項人數
      $('[data-dates]').innerHTML = allDates.map((d) => {
        const past = d <= duty.today;
        const full = chosen.some((p) => isFull(p, d)); // 複選時，任一項額滿那天就不能選（整批報名）
        const disabled = past || full;
        if (disabled) state.dates.delete(d);
        const checked = state.dates.has(d);
        const sub = past ? (d === duty.today ? '當天' : '已過') : full ? '額滿' : position ? (position.max !== null ? `${count(d, position.id)}／${position.max}` : `已報 ${count(d, position.id)}`) : '';
        return `
          <label class="choice choice-date${disabled ? ' is-disabled' : ''}${checked ? ' is-checked' : ''}">
            <input type="checkbox" value="${d}"${checked ? ' checked' : ''}${disabled ? ' disabled' : ''}>
            <span class="choice-main">${Fmt.shortDate(d)}</span>
            ${sub ? `<span class="choice-sub">${sub}</span>` : ''}
          </label>`;
      }).join('');
    }

    // ---------- 名字 ----------

    /** 登記張數的勤務（例：園遊券）：每個人各自填幾張，有面額就算金額 */
    function ticketRow(e, i) {
      return `<div class="option-row">
        <span class="option-label">張數</span>
        <span class="ticket-step">
          <button type="button" class="btn btn-small" data-tk="${i}" data-step="-1" aria-label="少一張"${e.tickets <= 1 ? ' disabled' : ''}>－</button>
          <input class="input ticket-n" type="number" inputmode="numeric" min="1" max="99" data-tk-input="${i}" value="${e.tickets}" aria-label="${esc(e.name)} 的張數"> 張
          <button type="button" class="btn btn-small" data-tk="${i}" data-step="1" aria-label="多一張"${e.tickets >= 99 ? ' disabled' : ''}>＋</button>
          ${duty.price ? `<span class="muted" data-tk-sum="${i}">共 ${e.tickets * duty.price} 元</span>` : ''}
        </span>
      </div>`;
    }

    function renderNames() {
      if (duty.templePick && temples.length) paintTemple();
      $('[data-names]').innerHTML = state.entries.map((e, i) => {
        const missing = state.showMissing && !e.identity;
        const posMissing = state.showMissing && e.custom && !e.positionIds.size;
        return `
        <li class="name-item${missing || posMissing ? ' is-missing' : ''}">
          <div class="name-top">
            <span class="name-text">${esc(e.name)}${e.temple ? `<small class="name-temple">${esc(e.temple)}</small>` : ''}${e.typed ? `<small class="name-typed">打「${esc(e.typed)}」，已對到成員名單</small>` : ''}</span>
            <button type="button" class="btn-remove" data-remove="${i}" aria-label="移除 ${esc(e.name)}">×</button>
          </div>
          ${e.choices ? `<div class="name-choices"><span>名單上有 ${e.choices.length} 位「${esc(e.name)}」，請點是哪一位</span>${e.choices.map((c, j) => `<button type="button" class="suggestion" data-choose="${i}:${j}">${esc(c.name)}${c.alias ? `<small>${esc(c.alias)}</small>` : ''}${c.temple ? `<small>${esc(c.temple)}</small>` : ''}</button>`).join('')}${e.mustChoose ? '' : `<button type="button" class="link-btn" data-choose="${i}:-1">都不是</button>`}</div>` : ''}
          <div class="name-options">
            ${duty.tickets ? ticketRow(e, i) : ""}
            ${e.identity ? `<div class="option-row">
              <span class="option-label">身分</span>
              ${e.locked ? `<span class="identity-fixed"><strong>${esc(e.identity)}</strong><span class="muted">（成員名單登記的，不能改）</span></span>` : `
              <span class="identity-fixed"><strong>${esc(e.identity)}</strong><button type="button" class="btn btn-small entry-btn" data-identity-clear="${i}">改身分</button></span>`}
            </div>` : ''}
            ${duty.positions.length > 1 ? (e.custom ? `<div class="option-row">
              <span class="option-label">項目</span>
              <div>
                <div class="pos-chips" role="group" aria-label="${esc(e.name)} 的了愿項目">
                  ${duty.positions.map((p) => { const full = !e.positionIds.has(p.id) && positionFull(p); return `<label class="pos-chip${e.positionIds.has(p.id) ? ' is-checked' : ''}${full ? ' is-disabled' : ''}">
                    <input type="${duty.multi ? 'checkbox' : 'radio'}" name="epos-${i}" value="${esc(p.id)}" data-entry-pos="${i}"${e.positionIds.has(p.id) ? ' checked' : ''}${full ? ' disabled' : ''}>${esc(p.name)}${full ? '<small>額滿</small>' : ''}</label>`; }).join('')}
                </div>
                ${perPerson ? '' : `<button type="button" class="btn btn-small entry-btn" data-pos-reset="${i}">改回跟上面一樣</button>`}
              </div>
            </div>` : `<div class="option-row">
              <span class="option-label">項目</span>
              <div class="pos-same">
                <span>${state.positionIds.size ? esc(duty.positions.filter((p) => state.positionIds.has(p.id)).map((p) => p.name).join('、')) : '<span class="muted">請在上面選了愿項目</span>'}<span class="muted">（同上面）</span></span>
                <button type="button" class="btn btn-small entry-btn" data-pos-custom="${i}">這個人改報別的</button>
              </div>
            </div>`) : ''}
            ${multiDay ? (e.datesCustom ? `<div class="option-row">
              <span class="option-label">日期</span>
              <div>
                <div class="pos-chips" role="group" aria-label="${esc(e.name)} 的日期">
                  ${allDates.map((d) => { const off = d <= duty.today || (!e.dates.has(d) && entryFull(e, d)); return `<label class="pos-chip${e.dates.has(d) ? ' is-checked' : ''}${off ? ' is-disabled' : ''}">
                    <input type="checkbox" value="${d}" data-entry-date="${i}"${e.dates.has(d) ? ' checked' : ''}${off ? ' disabled' : ''}>${Fmt.shortDate(d)}${!e.dates.has(d) && d > duty.today && entryFull(e, d) ? '<small>額滿</small>' : ''}</label>`; }).join('')}
                </div>
                <button type="button" class="btn btn-small entry-btn" data-date-reset="${i}">改回跟上面一樣</button>
              </div>
            </div>` : `<div class="option-row">
              <span class="option-label">日期</span>
              <div class="pos-same">
                <span>${state.dates.size ? esc([...state.dates].sort().map(Fmt.shortDate).join('、')) : '<span class="muted">請在上面選日期</span>'}<span class="muted">（同上面）</span></span>
                <button type="button" class="btn btn-small entry-btn" data-date-custom="${i}">這個人日期不一樣</button>
              </div>
            </div>`) : ''}
            ${e.identity === '壇辦' && !freeJoin ? `<div class="option-row">
              <span class="option-label">方式</span>
              <div class="segmented" role="radiogroup" aria-label="${esc(e.name)} 的參加方式">
                ${[['了愿', false], ['陪同', true]].map(([label, value]) => `
                  <label class="segment${e.accompany === value ? ' is-checked' : ''}">
                    <input type="radio" name="accompany-${i}" value="${value}" data-accompany="${i}"${e.accompany === value ? ' checked' : ''}>${label}
                  </label>`).join('')}
              </div>
            </div>` : ''}
            ${duty.layout === '職司表' ? `<label class="option-row note-row">
              <span class="option-label">註記</span>
              <input class="input" data-entry-note="${i}" maxlength="100" value="${esc(e.note || '')}" placeholder="例：8:00-19:00、代理人" aria-label="${esc(e.name)} 的註記">
            </label>` : ''}
          </div>
          ${missing ? '<p class="name-missing">請選擇道親、壇辦或未求道</p>' : ''}
          ${posMissing ? '<p class="name-missing">請選這個人的了愿項目</p>' : ''}
        </li>`;
      }).join('');
      renderLeader();
      const n = state.entries.length;
      $('[data-submit]').textContent = state.submitting ? '報名中⋯' : n ? `確認報名（${n} 人）` : '確認報名';
    }

    /**
     * 成員名單上已登記身分的人：身分固定（locked），報名者不能改（統計以成員名單為準）。
     * 從提示點選時直接帶入；手動輸入的名字到成員名單查一次，完全同名且有身分就帶入並固定。
     */
    function addName(raw, identity, temple) {
      const name = normalize(raw);
      if (!name) return false;
      temple = temple || '';
      if (duty.templePick && !temple) temple = state.temple;
      if (duty.templePick && !temple) { showError('請先選佛堂'); return false; }
      // 同一人：名字相近，且佛堂沒有不同（兩邊都有佛堂又不同就是兩個人）
      const same = state.entries.find((e) => Fmt.sameName(e.name, name) && !(e.temple && temple && e.temple !== temple));
      if (same) {
        showError(same.name === name ? `「${name}」已經在名單裡了` : `「${name}」與「${same.name}」視為同一人，已經在名單裡了`);
        return false;
      }
      const known = identity !== undefined ? identity : knownIdentity.get(name + '|');
      const fixed = KNOWN_IDENTITIES.indexOf(known) !== -1 ? known : '';
      // 項目先用上面選的；之後可以在名字卡各自改（custom＝改過，上面再改就不跟著變）
      const entry = { name, temple, identity: fixed, accompany: false, locked: !!fixed, positionIds: perPerson ? new Set() : new Set(state.positionIds), custom: perPerson, datesCustom: false, dates: new Set(), tickets: 1 };
      state.entries.push(entry);
      hideError();
      renderNames();
      flyIn(state.entries.length - 1);
      if (!fixed && known === undefined) lookupIdentity(entry);
      return true;
    }

    /**
     * 加入的動畫：新的名字卡從輸入框的位置滑下來、放大到名單裡（結尾彈一下），再亮黃色，讓人清楚知道加進去了。
     * 直接移動名字卡本身（不用浮在畫面上的標籤），iPhone 鍵盤打開時位置也不會跑掉。
     */
    function flyIn(index) {
      const li = $('[data-names]').children[index];
      if (!li) return;
      li.classList.add('is-new');
      setTimeout(() => li.classList.remove('is-new'), 1800);
      const reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduced || !li.animate) return;
      const dy = input.getBoundingClientRect().top - li.getBoundingClientRect().top;
      li.animate([
        { transform: `translateY(${dy}px) scale(.55)`, opacity: 0.2, offset: 0 },
        { transform: 'translateY(6px) scale(1.03)', opacity: 1, offset: 0.75 },
        { transform: 'none', opacity: 1, offset: 1 }
      ], { duration: 700, easing: 'cubic-bezier(.3, .7, .3, 1)' });
      setTimeout(() => {
        const r = li.getBoundingClientRect();
        if (r.bottom > window.innerHeight - 20 || r.top < 0) li.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 720);
    }

    /** 名字卡換成成員名單上的這一位（打的字不一樣就記在 typed，卡片上說明）；這一位已經在名單裡就拿掉這張 */
    function useMember(entry, m) {
      const dup = state.entries.find((o) => o !== entry && o.name === m.name && (!o.temple || !m.temple || o.temple === m.temple));
      if (dup && entry.name !== m.name) {
        state.entries.splice(state.entries.indexOf(entry), 1);
        showError(`「${esc(entry.name)}」就是「${esc(m.name)}」，已經在名單裡了`);
        return;
      }
      if (entry.name !== m.name) { entry.typed = entry.name; entry.name = m.name; }
      entry.temple = entry.temple || m.temple || '';
      entry.choices = null;
      if (KNOWN_IDENTITIES.indexOf(m.identity) === -1) return;
      entry.identity = m.identity;
      entry.locked = true;
      if (entry.identity !== '壇辦') entry.accompany = false;
    }

    /** 手動輸入的名字：查成員名單（本名、別名、沒打姓都可以），對到一位就換成他、帶入身分 */
    async function lookupIdentity(entry) {
      try {
        const res = await Api.searchMembers(entry.name, duty.groupType, duty.group);
        if (state.entries.indexOf(entry) === -1) return; // 等的時候已經移除了
        const found = matchTyped(entry.name, res.members);
        // 已經選了佛堂：先看那個佛堂的
        const near = entry.temple ? found.list.filter((x) => x.temple === entry.temple) : [];
        const list = near.length ? near : found.list;
        if (list.length > 1 && !(found.by === 'name' && entry.temple)) { // 好幾位：直接在名字卡上請他點是哪一位
          entry.choices = list.slice(0, 8);
          entry.mustChoose = found.by === 'name'; // 完全同名的，伺服器一定要知道是哪一位
          renderNames();
          return;
        }
        if (list.length) useMember(entry, list[0]);
        renderNames();
      } catch (e) { /* 查不到就讓報名者自己選，伺服器存檔時仍會以成員名單為準 */ }
    }

    function addFromInput() {
      const parts = splitInput(input.value);
      if (parts.length > 1) {
        let added = 0;
        parts.forEach((p) => { if (addName(p)) added += 1; });
        input.value = '';
        clearSuggestions();
        if (added) {
          const note = document.createElement('p');
          note.className = 'hint split-note';
          note.textContent = `已幫您分成 ${added} 個名字，一個名字一張卡片 😊`;
          const old = el.querySelector('.split-note');
          if (old) old.remove();
          $('[data-names]').insertAdjacentElement('beforebegin', note);
          setTimeout(() => note.remove(), 6000);
        }
        input.focus();
        return;
      }
      if (addName(parts.length === 1 ? parts[0] : input.value)) { // 「1.百里」也只留「百里」
        input.value = '';
        clearSuggestions();
      }
      input.focus();
    }

    // ---------- 報名選佛堂 ----------

    function paintTemple() {
      const box = $('[data-temple-pick]');
      const list = templeCache.get(state.temple);
      const taken = new Set(state.entries.map((e) => e.name + '|' + (e.temple || '')));
      const left = (list || []).filter((m) => !taken.has(m.name + '|' + state.temple));
      let members = '';
      if (state.temple) {
        if (list === undefined) members = '<p class="muted small">名單讀取中⋯</p>';
        else if (list === null) members = '<p class="muted small">讀不到名單，請直接在下面打名字按「加入」</p>';
        else members = `
          <p class="temple-label">點名字加入<small>${esc(state.temple)}的家人；名單上沒有的，在下面打名字按「加入」</small></p>
          <div class="temple-members">${left.map((m) => `<button type="button" class="suggestion" data-temple-member="${esc(m.name)}" data-identity="${esc(m.identity)}">${esc(m.name)}</button>`).join('')
            || `<span class="muted small">${list.length ? '這個佛堂的家人都加入了' : '名單上還沒有這個佛堂的家人，請在下面打名字'}</span>`}</div>`;
      }
      box.innerHTML = `
        <p class="temple-label">先選佛堂</p>
        <div class="temple-choices">${temples.map((t) => `<button type="button" class="temple-btn${t === state.temple ? ' is-checked' : ''}" data-temple="${esc(t)}" aria-pressed="${t === state.temple}">${esc(t)}</button>`).join('')}</div>
        ${members}`;
    }

    async function pickTemple(temple) {
      state.temple = temple;
      try { localStorage.setItem(TEMPLE_KEY, temple); } catch (e) { /* 不記住也沒關係 */ }
      paintTemple();
      if (templeCache.has(temple)) return;
      try { templeCache.set(temple, (await Api.templeMembers(duty.id, temple)).members); } catch (e) { templeCache.set(temple, null); }
      if (state.temple === temple) paintTemple();
    }

    async function initTemple() {
      const box = $('[data-temple-pick]');
      let saved = '';
      try { saved = localStorage.getItem(TEMPLE_KEY) || ''; } catch (e) { /* 沒記過 */ }
      try {
        const res = await Api.templeMembers(duty.id, saved);
        temples = res.temples || [];
        if (saved && temples.indexOf(saved) !== -1) { state.temple = saved; templeCache.set(saved, res.members); }
      } catch (e) {
        box.innerHTML = '<p class="muted small">佛堂清單讀不到，請重新整理再試一次</p>';
        return;
      }
      paintTemple();
      box.addEventListener('click', (ev) => {
        const t = ev.target.closest('[data-temple]');
        if (t) { pickTemple(t.dataset.temple); return; }
        const m = ev.target.closest('[data-temple-member]');
        if (m) addName(m.dataset.templeMember, m.dataset.identity, state.temple);
      });
    }

    // ---------- 名字自動提示（至少一個字才查詢） ----------

    function clearSuggestions() {
      searchToken += 1;
      $('[data-suggestions]').innerHTML = '';
    }

    /** 這個字查過就不用再等伺服器。只認一模一樣的字：查「小」的結果不會帶全部別名，拿來篩「小明」會漏掉用別名找的人（2026/12/16） */
    function fromCache(q) {
      return searchCache.get(q) || null;
    }

    /** pending：伺服器還沒回來，先顯示查過的結果，後面加「搜尋中」 */
    function renderSuggestions(list, pending) {
      const taken = new Set(state.entries.map((e) => e.name + '|' + (e.temple || '')));
      const items = list.filter((m) => !taken.has(m.name + '|' + (m.temple || '')));
      items.forEach((m) => { knownIdentity.set(m.name + '|' + (m.temple || ''), m.identity || ''); if (!m.dup) knownIdentity.set(m.name + '|', m.identity || ''); });
      const inGroup = (m) => duty.groupType && duty.group && m.groups && m.groups[duty.groupType] === duty.group;
      $('[data-suggestions]').innerHTML = items.length
        ? items.map((m) => `<button type="button" class="suggestion" data-suggest="${esc(m.name)}" data-temple="${esc(m.temple || '')}">${esc(m.name)}${m.alias ? `<small>${esc(m.alias)}</small>` : ''}${m.dup ? `<small>${esc(m.temple || '未填佛堂')}</small>` : ''}${inGroup(m) ? '<small>本組</small>' : ''}</button>`).join('')
        : '';
      if (pending) $('[data-suggestions]').insertAdjacentHTML('beforeend', '<span class="muted small">搜尋更多中⋯</span>');
    }

    function onInput() {
      clearTimeout(searchTimer);
      const q = normalize(input.value);
      if (!q) {
        clearSuggestions();
        return;
      }
      const cached = fromCache(q);
      if (cached) {
        renderSuggestions(cached);
        return;
      }
      // 伺服器每次約 1.5–2 秒：先用查過的結果（不完整也沒關係）在本機篩選先顯示，等伺服器回來再補齊
      const early = partialFromCache(q);
      if (early.length) renderSuggestions(early, true);
      searchTimer = setTimeout(async () => {
        const t = ++searchToken;
        if (!early.length) $('[data-suggestions]').innerHTML = '<span class="muted small">搜尋中⋯ 也可以直接打完整名字按「加入」</span>';
        try {
          const res = await Api.searchMembers(q, duty.groupType, duty.group);
          searchCache.set(q, res.members);
          if (t === searchToken) renderSuggestions(res.members);
        } catch (e) {
          if (t === searchToken && !early.length) $('[data-suggestions]').innerHTML = '';
        }
      }, 250);
    }

    /** 查過的結果中，名字含有這次輸入的（可能不完整，只是先顯示） */
    function partialFromCache(q) {
      const seen = new Map();
      for (const list of searchCache.values()) list.forEach((m) => { if (m.name.indexOf(q) !== -1 || (m.alias || '').indexOf(q) !== -1) seen.set(m.name + '|' + (m.temple || ''), m); });
      return [...seen.values()];
    }

    // ---------- 錯誤訊息 ----------

    function showError(html) {
      const box = $('[data-error]');
      box.innerHTML = html;
      box.hidden = false;
    }

    function hideError() {
      $('[data-error]').hidden = true;
    }

    function detailText(d) {
      const who = d.name ? esc(d.name) : '';
      const when = d.date ? Fmt.shortDate(d.date) : '';
      const prefix = who && when ? `${who}（${when}）：` : who ? `${who}：` : when ? `${when}：` : '';
      return prefix + esc(d.message);
    }

    // ---------- 送出 ----------

    async function submit(ev) {
      if (ev) ev.preventDefault();
      if (state.submitting) return;
      if (normalize(input.value)) { // 打了名字但還沒按「加入」：提醒他按，不自動加入
        showError(`「${esc(normalize(input.value))}」還沒加入名單，請先按旁邊的「加入」`);
        input.focus();
        return;
      }

      const problems = [];
      // 共用的項目沒選（有人跟著上面）→ 請選上面；改報別的人沒選 → 請選他自己的
      if (!perPerson && !state.positionIds.size && (!state.entries.length || state.entries.some((e) => !e.custom))) problems.push('請選擇了愿項目');
      if (state.entries.some((e) => e.custom && !e.positionIds.size)) {
        problems.push(perPerson ? '請在每個名字下面勾他要報的了愿項目' : '改報別的人，請選他的了愿項目');
        state.showMissing = true;
        renderNames();
      }
      // 上面的日期：有人「同上面」才一定要選；自己選日期的人要至少勾一天
      if (!state.dates.size && (!state.entries.length || state.entries.some((e) => !e.datesCustom))) problems.push('請選擇日期');
      if (state.entries.some((e) => e.datesCustom && !e.dates.size)) problems.push('「這個人日期不一樣」的人，請勾他的日期');
      if (!state.entries.length) problems.push('請填寫名字，並按「加入」');
      state.entries.filter((e) => e.choices).forEach((e) => problems.push(`「${e.name}」有好幾位，請在名字下面點是哪一位`));
      if (problems.length) {
        showError(problems.map(esc).join('<br>'));
        return;
      }
      // 身分：按「確認報名」後才跳出視窗一個一個選（成員名單上登記過的會自動帶入，不用選）
      if (state.entries.some((e) => !e.identity)) {
        if (!(await askIdentities(state.entries.filter((e) => !e.identity)))) return;
        renderNames();
      }

      hideError();
      state.submitting = true;
      $('[data-submit]').disabled = true;
      form.inert = true;
      renderNames();
      Busy.show('報名中，請稍候⋯', '約需 3–5 秒，請不要關閉畫面');
      const slowTimer = setTimeout(() => Busy.show('報名中，請稍候⋯', '伺服器較慢，仍在處理中，請不要關閉畫面'), 10000);
      const nameOf = (id) => (duty.positions.find((p) => p.id === id) || {}).name || '';
      const chosen = duty.positions.filter((p) => state.entries.some((e) => e.positionIds.has(p.id)));
      const payload = {
        dutyId: duty.id,
        positionId: chosen[0].id,
        positionIds: chosen.map((p) => p.id),
        dates: [...new Set(state.entries.flatMap((e) => [...(e.datesCustom ? e.dates : state.dates)]))].sort(),
        entries: state.entries.map((e) => ({ dates: [...(e.datesCustom ? e.dates : state.dates)].sort(), name: e.name, temple: e.temple || '', identity: e.identity, noTemple: !!e.noTemple, birth: e.birth || undefined, accompany: e.accompany, leader: !!duty.leaderTitle && !e.accompany && e.name === state.leader, note: duty.layout === '職司表' ? String(e.note || '').trim() : '', tickets: duty.tickets ? e.tickets : undefined, positionIds: duty.positions.filter((p) => e.positionIds.has(p.id)).map((p) => p.id) }))
      };
      // 每個人報的項目不一樣時，成功訊息逐人列出
      const same = payload.entries.every((e) => e.positionIds.join() === payload.entries[0].positionIds.join());
      const result = {
        dutyId: duty.id, dates: payload.dates, positionId: chosen[0].id, sameDates: payload.entries.every((e) => e.dates.join() === payload.entries[0].dates.join()),
        positionName: same ? payload.entries[0].positionIds.map(nameOf).join('、') : '',
        entries: payload.entries.map((e) => Object.assign({}, e, { positionLabel: e.positionIds.map(nameOf).join('、') }))
      };
      const knownIds = new Set((duty.signups || []).map((s) => s.id)); // 送出前已有的報名，查證時用（名單還沒載入時為空）
      try {
        // 名單已載入時，回應太久就邊等邊查名單：伺服器常常早就寫好了，只是回應卡在 Google 那邊
        const request = signupWithRetry(payload, slowTimer);
        const res = Array.isArray(duty.signups) ? await raceWithVerify(request, payload, knownIds) : await request;
        clearTimeout(slowTimer);
        Busy.hide();
        onSuccess(result, res);
      } catch (err) {
        clearTimeout(slowTimer);
        if (err.code === 'NETWORK') {
          // 沒收到回應不代表沒報到（伺服器可能已寫入），自動重新讀名單查證
          Busy.show('正在確認報名結果⋯', '請不要關閉畫面');
          const verified = await verify(payload, knownIds);
          if (verified) {
            Busy.hide();
            onSuccess(result, verified);
            return;
          }
          fail(verified === false
            ? '<strong>報名沒有成功</strong>（伺服器沒有收到），請再按一次「確認報名」。'
            : '網路不穩，無法確定是否報名成功。請按「回行事曆」後重新點進來，查看名單上有沒有名字，再決定是否重報。');
          return;
        }
        // 新朋友：問佛堂、生日，填好自動再送一次（2026/11/23）
        if (window.Newcomer && Newcomer.is(err)) {
          fail('');
          hideError();
          if (await Newcomer.ask(err, state.entries)) { renderNames(); submit(); } else showError('新朋友要選佛堂、填生日（可以只填出生年）才能報名，填好再按「確認報名」。');
          return;
        }
        if (err.code === 'VALIDATION' && err.details.length) {
          fail(`<strong>${esc(err.message)}</strong><br>${err.details.map(detailText).join('<br>')}`);
        } else {
          fail(esc(err.message || '報名失敗，請稍後再試'));
        }
      }
    }

    /** 報名；人太多（BUSY）時自動排隊重送 */
    function signupWithRetry(payload, slowTimer) {
      return Api.retryBusy(() => Api.signup(payload), () => {
        clearTimeout(slowTimer);
        Busy.show('報名的人較多，正在排隊⋯', '系統會自動重試，請不要關閉畫面');
      });
    }

    /**
     * 等報名回應的同時，12 秒後開始每隔幾秒重新讀名單；名單上已經有這次報名就直接當作成功，
     * 不用等卡住的回應。名單上還沒有（可能還在排隊）就繼續等。回應本身失敗時照原本流程處理。
     */
    function raceWithVerify(request, payload, knownIds) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
        request.then((v) => done(resolve, v), (e) => done(reject, e));
        (async () => {
          await new Promise((r) => setTimeout(r, 12000));
          while (!settled) {
            const verified = await verify(payload, knownIds);
            if (verified) { done(resolve, verified); return; }
            await new Promise((r) => setTimeout(r, 5000));
          }
        })();
      });
    }

    function fail(html) {
      Busy.hide();
      state.submitting = false;
      $('[data-submit]').disabled = false;
      form.inert = false;
      renderNames();
      showError(html);
    }

    /**
     * 報名回應沒收到時，重新讀名單確認是否已寫入。
     * 回傳：與報名回應相同格式的物件（已寫入）｜false（確定沒寫入）｜null（查證也失敗，無法確定）
     * 報名是整批全有或全無，所以只要每個名字在每個日期都出現新的一筆，就是成功。
     */
    async function verify(payload, knownIds) {
      let fresh;
      try {
        fresh = await Api.getDuty(payload.dutyId);
      } catch (e) {
        return null;
      }
      const added = fresh.signups.filter((s) => !knownIds.has(s.id) && payload.positionIds.indexOf(s.positionId) !== -1);
      const found = [];
      for (const e of payload.entries) {
        for (const pid of e.positionIds) {
          for (const date of e.dates) {
            const s = added.find((x) => x.positionId === pid && x.date === date && x.name === e.name);
            if (!s) return found.length ? null : false;
            found.push({ id: s.id, date, name: s.name, identity: e.identity, accompany: s.accompany, positionId: pid });
          }
        }
      }
      return { created: found, days: fresh.days };
    }

    // ---------- 事件 ----------

    $('[data-positions]').addEventListener('change', (ev) => {
      if (duty.multi) {
        if (ev.target.checked) state.positionIds.add(ev.target.value);
        else state.positionIds.delete(ev.target.value);
      } else {
        state.positionIds = new Set([ev.target.value]);
      }
      state.entries.forEach((e) => { if (!e.custom) e.positionIds = new Set(state.positionIds); });
      renderNames();
      renderPositions();
      renderDates();
    });

    if (multiDay) {
      $('[data-dates]').addEventListener('change', (ev) => {
        if (ev.target.checked) state.dates.add(ev.target.value);
        else state.dates.delete(ev.target.value);
        renderDates();
        renderPositions();
        renderNames(); // 名字卡的「日期（同上面）」跟著變
      });
    }

    $('[data-add]').addEventListener('click', addFromInput);
    if (duty.templePick) initTemple();
    input.addEventListener('input', onInput);
    input.addEventListener('focus', () => { if (!searchCache.size) Api.warmUp(); }, { once: true });
    // 鍵盤上的「✓／Enter」不加入名字（注音選字時常按到，會把還沒打完的字加進去，甚至送出報名），只收起鍵盤；
    // 一定要按「加入」按鈕（或點提示的名字）才算加入
    input.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
      ev.preventDefault();
      input.blur();
    });

    $('[data-suggestions]').addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-suggest]');
      if (!btn) return;
      addName(btn.dataset.suggest, knownIdentity.get(btn.dataset.suggest + '|' + (btn.dataset.temple || '')), btn.dataset.temple || '');
      input.value = '';
      clearSuggestions();
      input.focus();
    });

    $('[data-names]').addEventListener('click', (ev) => {
      // 好幾位同名：點是哪一位
      const ch = ev.target.closest('[data-choose]');
      if (ch) {
        const [i, j] = ch.dataset.choose.split(':').map(Number);
        const entry = state.entries[i];
        hideError();
        if (j >= 0) {
          const m = entry.choices[j];
          entry.temple = m.temple || entry.temple;
          useMember(entry, m);
        } else entry.choices = null;
        renderNames();
        return;
      }
      // 登記張數：＋／－（1～99 張）
      const tk = ev.target.closest('[data-tk]');
      if (tk) {
        const entry = state.entries[Number(tk.dataset.tk)];
        entry.tickets = Math.min(99, Math.max(1, entry.tickets + Number(tk.dataset.step)));
        renderNames();
        return;
      }
      // 這個人改報別的項目：展開自己的選擇（先帶入上面選的）
      const custom = ev.target.closest('[data-pos-custom]');
      if (custom) {
        const entry = state.entries[Number(custom.dataset.posCustom)];
        entry.custom = true;
        entry.positionIds = new Set(state.positionIds);
        renderNames();
        return;
      }
      // 這個人日期不一樣：先帶入上面選的日期
      const dc = ev.target.closest('[data-date-custom]');
      if (dc) {
        const entry = state.entries[Number(dc.dataset.dateCustom)];
        entry.datesCustom = true;
        entry.dates = new Set(state.dates);
        renderNames();
        return;
      }
      const dr = ev.target.closest('[data-date-reset]');
      if (dr) {
        const entry = state.entries[Number(dr.dataset.dateReset)];
        entry.datesCustom = false;
        entry.dates = new Set();
        renderNames();
        return;
      }
      // 改回跟上面一樣
      const reset = ev.target.closest('[data-pos-reset]');
      if (reset) {
        const entry = state.entries[Number(reset.dataset.posReset)];
        entry.custom = false;
        entry.positionIds = new Set(state.positionIds);
        renderNames();
        renderDates();
        return;
      }
      // 改身分：跳出同一個選身分的視窗
      const ic = ev.target.closest('[data-identity-clear]');
      if (ic) {
        askIdentities([state.entries[Number(ic.dataset.identityClear)]]).then((ok) => { if (ok) renderNames(); });
        return;
      }
      const btn = ev.target.closest('[data-remove]');
      if (!btn) return;
      state.entries.splice(Number(btn.dataset.remove), 1);
      renderNames();
    });

    /**
     * 選身分的視窗：每個名字一排大按鈕（道親／壇辦／未求道），壇辦再選了愿或陪同。
     * 全部選好才能按「確定」；回傳 true＝選好了（已寫回 entries），false＝按了返回。
     */
    function askIdentities(list) {
      return new Promise((resolve) => {
        let done = false;
        const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
        const picked = list.map((e) => ({ identity: e.identity || '', accompany: !!e.accompany }));
        const m = Modal.open(`
          <h2 class="modal-title">請選每個人的身分</h2>
          <p class="modal-note">成員名單上已經登記的會自動帶入，這裡只列還不知道的。</p>
          <div class="identity-ask" data-ask></div>
          <div class="modal-actions">
            <button type="button" class="btn btn-primary btn-block" data-ask-ok disabled>確定，送出報名</button>
            <button type="button" class="btn btn-block" data-close>返回</button>
          </div>`, () => finish(false)); // 按 Esc 或點外面關掉＝返回
        if (list.length === 1 && state.entries.indexOf(list[0]) !== -1 && list[0].identity) m.el.querySelector('[data-ask-ok]').textContent = '確定';
        const draw = () => {
          m.el.querySelector('[data-ask]').innerHTML = list.map((e, i) => `
            <div class="identity-ask-row">
              <p class="identity-ask-name">${esc(e.name)}</p>
              <div class="segmented segmented-3" role="radiogroup" aria-label="${esc(e.name)} 的身分">
                ${IDENTITIES.map((id) => `<label class="segment${picked[i].identity === id ? ' is-checked' : ''}"><input type="radio" name="ask-id-${i}" value="${id}" data-ask-id="${i}"${picked[i].identity === id ? ' checked' : ''}>${id}</label>`).join('')}
              </div>
              ${picked[i].identity === '壇辦' && !freeJoin ? `<div class="segmented identity-ask-acc" role="radiogroup" aria-label="${esc(e.name)} 的參加方式">
                ${[['了愿', false], ['陪同（不佔名額）', true]].map(([label, v]) => `<label class="segment${picked[i].accompany === v ? ' is-checked' : ''}"><input type="radio" name="ask-acc-${i}" value="${v}" data-ask-acc="${i}"${picked[i].accompany === v ? ' checked' : ''}>${label}</label>`).join('')}
              </div>` : ''}
            </div>`).join('');
          m.el.querySelector('[data-ask-ok]').disabled = picked.some((p) => !p.identity);
        };
        draw();
        m.el.querySelector('[data-ask]').addEventListener('change', (ev) => {
          const t = ev.target;
          if (t.dataset.askId !== undefined) {
            const p = picked[Number(t.dataset.askId)];
            p.identity = t.value;
            if (p.identity !== '壇辦') p.accompany = false;
          }
          if (t.dataset.askAcc !== undefined) picked[Number(t.dataset.askAcc)].accompany = t.value === 'true';
          draw();
        });
        m.el.querySelector('[data-close]').addEventListener('click', () => m.close());
        m.el.querySelector('[data-ask-ok]').addEventListener('click', () => {
          list.forEach((e, i) => { e.identity = picked[i].identity; e.accompany = picked[i].accompany; });
          if (state.entries.every((e) => e.identity)) hideError();
          finish(true);
          m.close();
        });
      });
    }

    const leaderBox = $('[data-leader-pick]');
    if (leaderBox) leaderBox.addEventListener('change', (ev) => {
      if (ev.target.dataset.leaderName !== undefined) { state.leader = ev.target.value; renderLeader(); }
    });
    // 張數直接打數字：打的時候只更新金額（不重畫，鍵盤不會收起來）；打完（change）再整理成 1～99
    const typedTickets = (v) => Math.min(99, Math.max(1, Math.floor(Number(v)) || 1));
    $('[data-names]').addEventListener('input', (ev) => {
      const t = ev.target;
      if (t.dataset.tkInput === undefined) return;
      const i = Number(t.dataset.tkInput);
      state.entries[i].tickets = typedTickets(t.value);
      const sum = $(`[data-tk-sum="${i}"]`);
      if (sum) sum.textContent = `共 ${state.entries[i].tickets * duty.price} 元`;
    });
    $('[data-names]').addEventListener('change', (ev) => {
      const t = ev.target;
      if (t.dataset.tkInput !== undefined) {
        state.entries[Number(t.dataset.tkInput)].tickets = typedTickets(t.value);
        renderNames();
        return;
      }
      if (t.dataset.entryDate !== undefined) {
        const entry = state.entries[Number(t.dataset.entryDate)];
        if (t.checked) entry.dates.add(t.value); else entry.dates.delete(t.value);
        renderNames();
        return;
      }
      if (t.dataset.entryPos !== undefined) {
        const entry = state.entries[Number(t.dataset.entryPos)];
        if (duty.multi) { if (t.checked) entry.positionIds.add(t.value); else entry.positionIds.delete(t.value); }
        else entry.positionIds = new Set([t.value]);
        entry.custom = true;
        renderNames();
        renderDates();
        return;
      }
      if (t.dataset.accompany !== undefined) {
        state.entries[Number(t.dataset.accompany)].accompany = t.value === 'true';
        renderNames();
      }
      if (t.dataset.identity !== undefined) {
        const entry = state.entries[Number(t.dataset.identity)];
        entry.identity = t.value;
        if (entry.identity !== '壇辦') entry.accompany = false; // 只有壇辦可以陪同，道親、未求道一律了愿
        renderNames();
        if (!state.entries.some((e) => !e.identity)) hideError();
      }
    });

    // 職司表的註記：打字時只記下來，不重畫（避免游標跑掉）
    form.addEventListener('input', (ev) => {
      const t = ev.target;
      if (t.dataset.entryNote !== undefined) state.entries[Number(t.dataset.entryNote)].note = t.value;
    });
    form.addEventListener('submit', submit);

    renderPositions();
    renderDates();
    renderPositions(); // 日期可能因額滿被移除，了愿項目狀態再算一次
    renderNames();

    // 🎤 語音報名（2026/11/27，js/voice.js）：幫忙填好的名字、了愿項目、日期；報名的人看過再按「送出報名」
    const pre = window.Voice && Voice.takeSignup ? Voice.takeSignup(duty.id) : null;
    if (pre) {
      const key = (x) => String(x || '').replace(/[s（）()]/g, '');
      const pos = pre.position ? duty.positions.find((p) => key(p.name) === key(pre.position)) || duty.positions.find((p) => key(p.name).indexOf(key(pre.position)) !== -1 || key(pre.position).indexOf(key(p.name)) !== -1) : null;
      if (pos) { state.positionIds = new Set([pos.id]); }
      if (multiDay && pre.date && openDates.indexOf(pre.date) !== -1) state.dates.add(pre.date);
      renderPositions();
      renderDates();
      (pre.names || []).forEach((n) => addName(n));
      const note = document.createElement('p');
      note.className = 'notice voice-filled';
      note.textContent = '🎤 已經幫您填好了，請看一下名字、身分、項目，沒問題再按「送出報名」。';
      form.insertAdjacentElement('beforebegin', note);
      setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
    }
  }

  window.SignupForm = { mount, splitInput, matchTyped };
})();
