// 佛堂填寫連結（#/fill/<代碼>，2026/11/30）：管理者按佛堂產生連結傳到佛堂群組，大家不用登入，
// 幫忙補那個佛堂成員的父母、生日、學校、興趣、別名、備註、照片（見 apps-script/FamilyFill.gs、docs/spec.md「佛堂填寫連結」）。
// 只能補資料，不能改姓名、佛堂、已經填好的身分，也不能新增、刪除成員。
(function () {
  'use strict';

  const esc = Fmt.esc;
  const st = { token: '', data: null, filter: 'all', q: '', flash: '' };

  /** 這位還缺什麼（和後台成員頁「資料」選單一樣：生日、身分、學生的學校；生日月日是選填） */
  const missing = (m, today) => Family.missingOf(m, today).filter((x) => !x.optional).map((x) => x.label);
  const FILL_IDENTITIES = ['道親', '壇辦', '未求道']; // 身分沒填的才能選（點傳師、改身分請找管理者）
  const onlyYear = (m) => !!m.birthYear && !m.birthday;

  function show(token) {
    st.token = token;
    st.flash = '';
    const root = document.getElementById('view-fill');
    root.innerHTML = '<h1 class="page-title">📝 幫忙填資料</h1><div data-ff><p class="panel-empty">載入中⋯</p></div>';
    load(root);
  }

  async function load(root) {
    try {
      st.data = await Api.familyFillGet({ token: st.token });
      draw(root);
    } catch (err) {
      root.querySelector('[data-ff]').innerHTML = `<div class="notice notice-error" role="alert"><p>${esc(err.message || '讀取失敗，請稍後再試')}</p></div>`;
    }
  }

  function draw(root) {
    const d = st.data;
    const T = window.SITE.temple;
    root.querySelector('.page-title').textContent = `📝 幫忙填資料・${d.temple}`;
    const rows = d.members.map((m) => ({ m, st: Family.schoolStage(m.birthYear, d.today), miss: missing(m, d.today) }));
    const kids = rows.filter((r) => r.st);
    const box = root.querySelector('[data-ff]');
    box.innerHTML = `
      <p class="hint">感恩您幫忙！這裡是<strong>${esc(d.temple)}</strong>的成員，請幫忙把每位<strong>缺的資料補齊</strong>（名字旁邊會寫「缺：生日、身分、學校」，缺資料的排在前面），也可以填興趣、別名、備註、放照片。點名字就能填，填好按「存檔」。<br>這個連結到 <strong>${esc(Fmt.rocDate(d.until))}</strong> 為止。資料只有管理者和拿到這個連結的人看得到，請不要轉傳到${esc(T)}以外的地方。</p>
      ${st.flash}
      <div class="list-filter">
        <select class="input" data-ff-filter aria-label="篩選">
          <option value="all"${st.filter === 'all' ? ' selected' : ''}>全部（${rows.length}）</option>
          <option value="kids"${st.filter === 'kids' ? ' selected' : ''}>小朋友、學生（${kids.length}）</option>
        </select>
        <input class="input" type="search" data-ff-q placeholder="搜尋姓名、父母、學校" value="${esc(st.q)}">
      </div>
      <div data-ff-rows></div>`;
    st.flash = '';
    const list = box.querySelector('[data-ff-rows]');
    const order = { '學齡前': 0, '幼兒園': 1, '國小': 2, '國中': 3, '高中': 4, '大學': 5 };
    const paint = () => {
      const q = st.q.trim();
      const pick = rows.filter((r) => {
        if (st.filter === 'kids' && !r.st) return false;
        const hay = [r.m.name, r.m.school].concat(r.m.parents, r.m.aliases).join(' ');
        return !q || hay.indexOf(q) !== -1;
      }).sort((a, b) => (b.miss.length ? 1 : 0) - (a.miss.length ? 1 : 0) || (a.st ? order[a.st.stage] * 10 + a.st.grade : 99) - (b.st ? order[b.st.stage] * 10 + b.st.grade : 99) || Fmt.byStroke(a.m.name, b.m.name));
      list.innerHTML = pick.length ? `<p class="muted">${pick.length} 位${pick.some((r) => r.miss.length) ? `・還缺資料 ${pick.filter((r) => r.miss.length).length} 位` : '・都填好了，感恩您！'}${st.filter === 'kids' ? '・沒填生日的小朋友不會在這裡，請切到「全部」找' : ''}</p><ul class="people-list">${pick.map((r) => `
        <li><button type="button" class="person-card" data-ff-row="${r.m.row}">
          <span class="person-card-name">${MemberPhotos.avatar(r.m)}${esc(r.m.name)}${r.st ? `<span class="tag tag-stage">${esc(r.st.label)}</span>` : ''}${r.m.age !== '' ? `<span class="tag">${r.m.age} 歲</span>` : ''}${r.m.outside ? `<span class="tag tag-outside">${esc(r.m.outsideRegion ? '🗺 ' + r.m.outsideRegion : '🔗 外組線')}</span>` : r.miss.length ? `<span class="tag tag-missing">缺：${esc(r.miss.join('、'))}</span>` : '<span class="tag tag-done">✔ 填好了</span>'}${onlyYear(r.m) ? '<span class="tag">可補：生日月日</span>' : ''}</span>
          <span class="person-card-meta">${esc([r.m.aliases.length ? '別名：' + r.m.aliases.join('、') : '', r.m.parents.length ? '父母：' + r.m.parents.join('、') : '', r.m.school ? '🏫 ' + r.m.school : ''].filter(Boolean).join('・') || '點這裡填資料')}</span>
        </button></li>`).join('')}</ul>`
        : `<p class="panel-empty">${st.filter === 'kids' && !q ? '還沒有小朋友（要填生日才分得出來）。請切到「全部」找。' : '沒有符合的成員。'}</p>`;
    };
    paint();
    box.querySelector('[data-ff-filter]').addEventListener('change', (ev) => { st.filter = ev.target.value; paint(); });
    box.querySelector('[data-ff-q]').addEventListener('input', (ev) => { st.q = ev.target.value; paint(); });
    list.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-ff-row]');
      const m = b && d.members.find((x) => String(x.row) === b.dataset.ffRow);
      if (m) edit(root, m);
    });
  }

  function edit(root, m) {
    const mod = Modal.open(`<form class="modal-form" novalidate>
      <h2 class="modal-title">${esc(m.name)}</h2>
      <p class="modal-note">${esc([st.data.temple, m.identity].filter(Boolean).join('・'))}</p>
      <div data-photos></div>
      ${m.identity ? '' : `<label class="form-row"><span>身分（還沒填）</span><select class="input" name="identity"><option value="">請選擇</option>${FILL_IDENTITIES.map((x) => `<option>${x}</option>`).join('')}</select></label>`}
      <label class="form-row"><span>父母（成員名單上的爸爸、媽媽，打一兩個字會出現名單，用「、」分開）</span><input class="input" name="parents" value="${esc(m.parents.join('、'))}" placeholder="例：王大明、李美美"></label>
      <label class="form-row"><span>生日（只知道出生年就填年）</span><input class="input" name="birth" maxlength="16" value="${esc(Family.birthText(m))}" placeholder="例：2018/3/7、民國107/3/7，或只填 2018"></label>
      <p class="birth-hint" data-birth-hint></p>
      <label class="form-row"><span>學校（選填）</span><input class="input" name="school" maxlength="50" value="${esc(m.school)}" placeholder="例：某某國小"></label>
      <label class="form-row"><span>興趣、其他（選填）</span><input class="input" name="interest" maxlength="200" value="${esc(m.interest)}" placeholder="例：畫畫、打鼓、喜歡幫忙"></label>
      <label class="form-row"><span>別名（選填，小名、以前的名字，用「、」分開）</span><input class="input" name="aliases" maxlength="100" value="${esc(m.aliases.join('、'))}" placeholder="例：小明"></label>
      <label class="form-row"><span>備註（選填）</span><input class="input" name="note" maxlength="200" value="${esc(m.note)}"></label>
      <label class="check"><input type="checkbox" name="outside"${m.outside ? ' checked' : ''}> 🔗 ${m.outsideRegion ? esc(m.outsideRegion) + '的人' : '外組線'}（不是本區的人，例如其他區、出遊邀請一起來同樂；勾了統計就不算這位）</label>
      <div class="form-error" data-error hidden></div>
      <div class="modal-actions">
        <button type="submit" class="btn btn-block btn-primary">存檔</button>
        <button type="button" class="btn btn-block" data-close>返回</button>
      </div></form>`);
    const f = mod.el.querySelector('form');
    mod.el.querySelector('[data-close]').addEventListener('click', () => mod.close());
    MemberPhotos.mount(mod.el.querySelector('[data-photos]'), m, {
      edit: true,
      call: (kind, payload) => Api.familyFillPhoto(kind, Object.assign({ token: st.token }, payload)),
      onChange: () => draw(root)
    });
    MemberSuggest.attach(f.elements.parents, { multi: true });
    const paintBirth = () => {
      const el = f.querySelector('[data-birth-hint]');
      const v = f.elements.birth.value.trim();
      if (!v) { el.textContent = ''; return; }
      const b = Family.parseBirth(v);
      const y = new Date().getFullYear();
      el.className = 'birth-hint' + (b ? '' : ' form-error');
      const s = b && Family.schoolStage(b.year, st.data.today);
      el.textContent = b ? `→ ${b.year} 年生・今年 ${y - b.year} 歲${b.md ? `・生日 ${Number(b.md.slice(0, 2))}/${Number(b.md.slice(3))}` : ''}${s ? '・' + s.label : ''}` : '看不懂，請填 2018/3/7、民國107/3/7，或只填出生年 2018';
    };
    f.elements.birth.addEventListener('input', paintBirth);
    paintBirth();
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const birth = f.elements.birth.value.trim();
      const err = f.querySelector('[data-error]');
      if (birth && !Family.parseBirth(birth)) { err.textContent = '生日看不懂，請填 2018/3/7、民國107/3/7，或只填出生年 2018'; err.hidden = false; return; }
      Busy.show('存檔中⋯');
      try {
        st.data = await Api.familyFillSave({ token: st.token, row: m.row, original: m.name, parents: f.elements.parents.value, birth: birth === Family.birthText(m) ? undefined : birth, school: f.elements.school.value, interest: f.elements.interest.value, aliases: f.elements.aliases.value, note: f.elements.note.value, identity: f.elements.identity ? f.elements.identity.value || undefined : undefined, outside: f.elements.outside.checked });
        Busy.hide();
        mod.close();
        st.flash = `<div class="notice notice-success" role="status"><p>✅ ${esc(m.name)} 存好了，感恩您！</p></div>`;
        draw(root);
      } catch (e) {
        Busy.hide();
        err.textContent = e.message || '沒有存成功，請再試一次';
        err.hidden = false;
        err.scrollIntoView({ block: 'center' });
      }
    });
  }

  window.FamilyFillPage = { show };
})();
