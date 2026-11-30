// 缺人通知：把近期缺人的勤務整理成一段文字（附報名連結），可複製或直接分享到 LINE 群組。
// 內容只有勤務名稱、日期、時間、地點、缺幾人，都是行事曆上公開的資料（沒有名字、電話）。
(function () {
  'use strict';

  /** 網站網址；加上 openExternalBrowser=1，從 LINE 點連結會直接用手機的瀏覽器開啟（LINE 內建瀏覽器收不到提醒） */
  /** 這一區的網址（分區：其他區是 …/she/，見 js/region.js） */
  const home = () => (window.Region ? Region.home() : location.origin + location.pathname);

  function siteUrl() {
    return home() + '?openExternalBrowser=1';
  }

  /**
   * 報名連結（2026/11/2 改短）：…/j/?261001e6d044（勤務ID D-20261001-e6d044 去掉「D-20」和「-」），
   * 指定哪一天再加「-261109」；j/index.html 會轉到報名頁並請 LINE 用手機瀏覽器打開。ID 格式不同就用原本的長網址。
   */
  function signupUrl(id, date) {
    const m = /^D-20(\d{6})-([0-9a-f]{6})$/.exec(id || '');
    const d = /^20(\d{2})-(\d{2})-(\d{2})$/.exec(date || '');
    if (!m) return `${siteUrl()}#/duty/${encodeURIComponent(id)}?${date ? `date=${date}&` : ''}go=signup`;
    return `${home()}j/?${m[1]}${m[2]}${d ? `-${d[1]}${d[2]}${d[3]}` : ''}`;
  }

  /** 依勤務名稱配一個小圖示，讓通知比較生動 */
  function dutyEmoji(duty) {
    const n = duty.name || '';
    if (/打掃|掃除|打蠟|洗/.test(n)) return '🧹';
    if (/烹飪|廚|蔬食/.test(n)) return '🍳';
    if (/捐血/.test(n)) return '🩸';
    if (/值夜/.test(n)) return '🌙';
    if (/拜香/.test(n)) return '🙏'; // 表情符號沒有「香」，用合十代替
    if (/敬老|重陽|長青/.test(n)) return '👴';
    if (/志工/.test(n)) return '🙌';
    if (/班/.test(n)) return '📖';
    if (duty.nature === '活動') return '🎉';
    return '✨';
  }

  /**
   * rows：[{ duty, date, state }]，只取缺人（state.kind === 'short'）的，依日期排好。
   * 回傳通知文字；沒有缺人回傳空字串。
   */
  function shortageText(rows) {
    const short = rows.filter((r) => r.state.kind === 'short')
      .slice().sort((a, b) => a.date.localeCompare(b.date) || (a.duty.startTime || '').localeCompare(b.duty.startTime || ''));
    if (!short.length) return '';
    const lines = [window.SITE.shortageTitle, '以下勤務還缺人，歡迎發心了愿報名 💪', '點連結就能報名 👇'];
    let lastDate = '';
    short.forEach(({ duty, date, state }) => {
      if (date !== lastDate) {
        lines.push('', `📅 ${Fmt.shortDate(date)}`);
        lastDate = date;
      }
      const meta = [Fmt.cardTime(duty, date), duty.location].filter(Boolean).join('・');
      lines.push(`${dutyEmoji(duty)} ${duty.name}　🙋 ${state.label}${meta ? `（📍${meta}）` : ''}`);
      lines.push(`👉 ${signupUrl(duty.id, date)}`);
    });
    lines.push('', `🗓️ 行事曆：${siteUrl()}`, '', '感謝大家歡喜了愿，感謝慈悲 🙏😊');
    return lines.join('\n');
  }

  /** 需要人數：勤務寫還缺幾位（共需幾位）；道務、教育寫名額還有幾位，不限名額寫歡迎參加 */
  function needText(duty, day) {
    const d = day || { total: 0, counts: {}, full: false };
    const counts = d.counts || {};
    if (d.full) return '已額滿，感恩大家 🙏';
    if (duty.category === '道務' || duty.category === '教育') {
      if (duty.positions.some((p) => p.max === null)) return '不限名額，歡迎參加';
      const left = duty.positions.reduce((sum, p) => sum + Math.max(p.max - (counts[p.id] || 0), 0), 0);
      return `名額還有 ${left} 位`;
    }
    if (duty.totalNeed) {
      const people = d.people !== undefined ? d.people : d.total;
      const left = Math.max(duty.totalNeed - people, 0);
      return left ? `還缺 ${left} 位（共需 ${duty.totalNeed} 位，已報 ${people} 位）` : `已有 ${people} 位（共需 ${duty.totalNeed} 位），人數足了，還可以報名`;
    }
    const need = duty.positions.reduce((sum, p) => sum + Fmt.effectiveMin(p), 0);
    const short = duty.positions.reduce((sum, p) => sum + Math.max(Fmt.effectiveMin(p) - (counts[p.id] || 0), 0), 0);
    if (short > 0) return `還缺 ${short} 位（共需 ${need} 位）`;
    return need ? `已有 ${d.total} 位（共需 ${need} 位），還可以報名` : `已報 ${d.total} 位，歡迎參加`;
  }

  /**
   * 邀請通知（後台近期勤務「複製通知」）：rows = [{ duty, date }]，一筆或好幾筆合成一則。
   * 只有名稱、日期、時段、地點、需要人數、報名連結（公開資料）。
   */
  // 後台「複製通知不寫需要人數」勾選（記在這支手機）
  const NO_NEED_KEY = 'duty-calendar:invite-no-need';
  function noNeed() {
    try { return localStorage.getItem(NO_NEED_KEY) === '1'; } catch (e) { return false; }
  }
  function setNoNeed(v) {
    try { localStorage.setItem(NO_NEED_KEY, v ? '1' : ''); } catch (e) { /* 無痕模式：不記住 */ }
  }
  /** 勾選框（放在後台複製通知的上面） */
  function noNeedHtml() {
    return `<label class="check invite-opt"><input type="checkbox" data-no-need${noNeed() ? ' checked' : ''}> 複製通知不寫「需要人數」<small class="muted">（人數已經夠的，本來就不寫）</small></label>`;
  }
  function bindNoNeed(container) {
    const box = container.querySelector('[data-no-need]');
    if (box) box.addEventListener('change', () => setNoNeed(box.checked));
  }

  /** 勤務類的人數夠了沒（額滿、或每個項目都到最少人數／共需人數）；道務、教育看名額，不算 */
  function needEnough(duty, day) {
    if (duty.category === '道務' || duty.category === '教育') return false;
    const d = day || { total: 0, counts: {}, full: false };
    if (d.full) return true;
    const counts = d.counts || {};
    if (duty.totalNeed) return (d.people !== undefined ? d.people : d.total) >= duty.totalNeed;
    return (duty.positions || []).every((p) => (counts[p.id] || 0) >= Fmt.effectiveMin(p));
  }

  const CLEAN = /初一十五打掃/;
  const DESC_MAX = 80;

  /** 通知裡的說明（2026/11/2）：勤務說明併成一行（去掉【標題】、**粗體**記號），太長就截斷，寫「詳見報名頁」；職司表的說明很長，不寫 */
  function descLine(duty) {
    if (duty.layout === '職司表') return '';
    const t = String(duty.description || '').replace(/\*\*/g, '').replace(/【(.+?)】/g, '$1：').split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !/^!\[[^\]]*\]\([^)]*\)$/.test(x)).join('　'); // 圖片那行不寫
    return t.length > DESC_MAX ? t.slice(0, DESC_MAX) + '⋯（詳見報名頁）' : t;
  }

  function inviteText(rows) {
    const skipNeed = noNeed();
    const list = rows.slice().sort((a, b) => a.date.localeCompare(b.date) || (a.duty.startTime || '').localeCompare(b.duty.startTime || ''));
    const block = ({ duty, date, signups }) => {
      const out = [`【${duty.name}】`, `📅 日期：${Fmt.rocDate(date)}`];
      const time = Fmt.cardTime(duty, date);
      if (time) out.push(`⏰ 時段：${time}`);
      if (duty.location) out.push(`📍 地點：${duty.location}`);
      if (duty.group) out.push(`👥 負責組：${duty.group}${duty.groupType ? `（${duty.groupType}）` : ''}`); // 有負責組、組長就一起寫上
      if (duty.groupLeader) out.push(`👤 ${Fmt.leaderWord(duty.groupType)}：${duty.groupLeader}`);
      if (descLine(duty)) out.push(`📝 說明：${descLine(duty)}`);
      // 需要人數：人數夠了就不寫；後台勾了「不寫需要人數」也不寫
      if (!skipNeed && duty.mode !== '公告型' && !needEnough(duty, (duty.days || {})[date])) out.push(`🙋 需要人數：${needText(duty, (duty.days || {})[date])}`);
      if (duty.leaderTitle && signups) {
        const ls = [...new Set(signups.filter((s) => s.date === date && s.leader).map((s) => Fmt.who(s, duty)))];
        out.push(`★ ${duty.leaderTitle}：${ls.length ? ls.join('、') : '還需要一位'}`);
      }
      const roster = rosterLines(duty, date, signups);
      if (roster.length) out.push('📋 目前報名：', ...roster);
      out.push(`👉 報名：${signupUrl(duty.id, date)}`);
      return out.join('\n');
    };
    // 好幾天的勤務（例：12人小組一週輪值）不一天一天寫：整段期間合成一則，寫還缺人的日子，報名連結不帶日期
    const weekBlock = ({ duty, date }) => {
      const out = [`【${duty.name}】`, `📅 日期：${Fmt.rocDate(duty.start)}～${Fmt.shortDate(duty.end)}`];
      const time = Fmt.timeRange(duty);
      if (time) out.push(`⏰ 時段：${time}`);
      if (duty.location) out.push(`📍 地點：${duty.location}`);
      if (duty.group) out.push(`👥 負責組：${duty.group}${duty.groupType ? `（${duty.groupType}）` : ''}`);
      if (duty.groupLeader) out.push(`👤 ${Fmt.leaderWord(duty.groupType)}：${duty.groupLeader}`);
      if (descLine(duty)) out.push(`📝 說明：${descLine(duty)}`);
      const left = Fmt.datesBetween(date, duty.end);
      const short = left.filter((x) => !needEnough(duty, (duty.days || {})[x]));
      if (!skipNeed && short.length) out.push(`🙋 還需要人手：${short.length === left.length ? '每天都還需要' : short.map((x) => Fmt.shortDate(x)).join('、')}`);
      out.push(`👉 報名：${signupUrl(duty.id)}`);
      return out.join('\n');
    };
    // 初一十五打掃：佈達用，不寫需要人數、目前報名、報名網址；名稱依那天寫「初一打掃」或「十五打掃」
    const cleanBlock = ({ duty, date }) => {
      const l = window.LunarUtil && window.Solar ? window.LunarUtil.lunarOf(date) : null;
      const word = l && l.isFirst ? '初一' : l && l.isFifteenth ? '十五' : '初一十五';
      const out = [`【${duty.name.replace(CLEAN, word + '打掃')}】`, `📅 日期：${Fmt.rocDate(date)}`];
      const time = Fmt.cardTime(duty, date);
      if (time) out.push(`⏰ 時段：${time}`);
      if (duty.location) out.push(`📍 地點：${duty.location}`);
      if (duty.group) out.push(`👥 負責組：${duty.group}${duty.groupType ? `（${duty.groupType}）` : ''}`);
      if (duty.groupLeader) out.push(`👤 ${Fmt.leaderWord(duty.groupType)}：${duty.groupLeader}`);
      if (descLine(duty)) out.push(`📝 說明：${descLine(duty)}`);
      return out.join('\n');
    };
    const isWeek = (duty) => duty.end && duty.end !== duty.start;
    const seen = new Set();
    const items = list.filter(({ duty }) => !isWeek(duty) || (!seen.has(duty.id) && seen.add(duty.id)));
    const one = (r) => (CLEAN.test(r.duty.name) ? cleanBlock(r) : isWeek(r.duty) ? weekBlock(r) : block(r));
    if (items.length === 1) return one(items[0]) + '\n\n歡迎家人們踴躍參加 🙏';
    return [window.SITE.inviteTitle, '', items.map(one).join('\n\n'), '', '歡迎家人們踴躍參加，感謝慈悲 🙏😊'].join('\n');
  }

  /** 每個了愿項目一行：「・項目了愿人員：名字、名字（陪同）」（人數寫在「需要人數」那行）；signups 沒給（沒讀到名單）就不列 */
  function rosterLines(duty, date, signups) {
    if (!signups || duty.mode === '公告型' || !duty.positions || !duty.positions.length) return [];
    return duty.positions.map((p) => {
      const names = signups.filter((s) => s.date === date && s.positionId === p.id && !s.accompany).map((s) => Fmt.who(s, duty));
      // 陪同也列出來（名字後面寫「（陪同）」，不算在人數裡）
      const acc = signups.filter((s) => s.date === date && s.positionId === p.id && s.accompany).map((s) => Fmt.who(s, duty) + '（陪同）');
      const all = names.concat(acc);
      return `・${p.name}了愿人員：${all.join('、')}`;
    });
  }

  /** 讀每個勤務的報名名單（詳情）再產生邀請通知；讀不到的那筆就不列名單 */
  async function inviteTextFull(rows) {
    const ids = [...new Set(rows.map((r) => r.duty.id))];
    const details = {};
    await Promise.all(ids.map((id) => Api.getDuty(id).then((d) => { details[id] = d; }, () => {})));
    return inviteText(rows.map((r) => {
      const d = details[r.duty.id];
      return d ? { duty: Object.assign({}, r.duty, { days: d.days || r.duty.days, totalNeed: d.totalNeed || r.duty.totalNeed || 0, leaderTitle: d.leaderTitle || '' }), date: r.date, signups: d.signups || [] } : r;
    }));
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      ta.remove();
      return ok;
    }
  }

  /** 缺人提醒框裡的兩個按鈕（複製、傳到 LINE） */
  function buttonsHtml() {
    return `
      <div class="share-actions">
        <button type="button" class="btn" data-share-copy>複製缺人通知</button>
        <button type="button" class="btn btn-line" data-share-line>傳到 LINE</button>
      </div>`;
  }

  /** 在 container 裡的按鈕綁上動作；getText() 在按下時才產生文字（資料可能已更新） */
  function bind(container, getText) {
    const copyBtn = container.querySelector('[data-share-copy]');
    const lineBtn = container.querySelector('[data-share-line]');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const ok = await copyText(getText());
        copyBtn.textContent = ok ? '已複製 ✓' : '複製失敗，請改按「傳到 LINE」';
        setTimeout(() => { copyBtn.textContent = '複製缺人通知'; }, 3000);
      });
    }
    if (lineBtn) {
      lineBtn.addEventListener('click', () => {
        // LINE 官方的分享網址：開啟 LINE 選擇要傳給哪個群組或好友
        window.open('https://line.me/R/msg/text/?' + encodeURIComponent(getText()), '_blank', 'noopener');
      });
    }
  }

  window.Share = { siteUrl, signupUrl, noNeedHtml, bindNoNeed, needEnough, shortageText, inviteText, inviteTextFull, rosterLines, needText, copyText, buttonsHtml, bind };
})();
