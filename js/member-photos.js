// 成員照片（2026/11/30）：大頭照、生活照，只有後台看得到。規格見 docs/spec.md「成員照片」。
//   MemberPhotos.mount(el, m, { onChange(members) })：「編輯成員」和點名字的視窗裡的「📷 照片」區（一傳就存好，不用按存檔）
//     佛堂填寫連結（js/family-fill.js）也用：opts = { edit: true, call(kind, payload) }，kind＝upload／delete／cover，回 { photos }
//   （2026/11/30 起立刻載入，家人們的填寫頁也要用）
//   MemberPhotos.avatar(m)：成員清單上的圓形大頭照（沒有照片回空字串）
// 後端：worker/src/app.js adminMemberPhotoUpload／Delete／Cover，apps-script/MemberPhoto.gs。
(function () {
  'use strict';

  const esc = Fmt.esc;
  const MAX = 6;
  const canEdit = () => ['總管理者', '道務', '教育'].indexOf((Api.adminWho() || {}).role) !== -1; // 和改成員的權限一樣
  const ADMIN_ACTIONS = { upload: 'adminMemberPhotoUpload', delete: 'adminMemberPhotoDelete', cover: 'adminMemberPhotoCover' };

  function avatar(m) {
    const p = m && m.photos && m.photos[0];
    return p ? `<img class="mphoto-avatar" src="${esc(Api.fileUrl(p.thumb))}" alt="" loading="lazy">` : '';
  }

  /** 視窗裡的照片區。m 要有 row、name、photos；照片改了會更新 m.photos，並呼叫 onChange(新的成員名單) */
  function mount(el, m, opts) {
    opts = opts || {};
    const edit = opts.edit !== undefined ? opts.edit : canEdit();
    const call = opts.call || ((kind, payload) => Api.admin(ADMIN_ACTIONS[kind], payload));
    const ident = () => ({ row: m.row, original: m.name });
    const after = (res) => {
      const me = res && res.members && res.members.find((x) => x.row === m.row && x.name === m.name);
      if (me) m.photos = me.photos;
      if (res && res.photos) m.photos = res.photos;
      if (opts.onChange) opts.onChange(res && res.members);
      draw();
    };

    function draw(status) {
      const ps = m.photos || [];
      if (!edit && !ps.length) { el.innerHTML = ''; return; }
      el.innerHTML = `
        <div class="mphoto">
          <p class="mphoto-head">📷 照片<small>（${opts.call ? "大頭照、生活照；只有管理者和拿到這個連結的人看得到" : "行事曆、報名名單上看不到"}）</small></p>
          ${ps.length ? `<ul class="mphoto-grid">${ps.map((p, i) => `
            <li><button type="button" class="mphoto-thumb" data-view="${i}" aria-label="看第 ${i + 1} 張照片"><img src="${esc(Api.fileUrl(p.thumb))}" alt="" loading="lazy"></button>${i === 0 ? '<span class="mphoto-cover">大頭照</span>' : ''}</li>`).join('')}</ul>` : '<p class="muted">還沒有照片</p>'}
          ${status ? `<p class="mphoto-status">${esc(status)}</p>` : ''}
          ${edit && ps.length < MAX ? '<label class="btn btn-block btn-photo mphoto-add">📷 加照片（可以一次選好幾張）<input type="file" accept="image/*" multiple hidden data-add></label>' : ''}
          ${edit ? `<p class="hint">第一張是大頭照。點照片看大圖，可以換成大頭照或刪除；最多 ${MAX} 張。照片一傳就存好。</p>` : ''}
        </div>`;
      el.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => view(Number(b.dataset.view))));
      const inp = el.querySelector('[data-add]');
      if (inp) inp.addEventListener('change', () => upload([...inp.files]));
    }

    async function upload(files) {
      const room = MAX - (m.photos || []).length;
      const list = files.slice(0, room);
      let done = 0;
      try {
        for (const file of list) {
          draw(`上傳中⋯ ${done + 1}／${list.length}`);
          const big = await Album.shrink(file, 1600, 0.82);
          const small = await Album.shrink(file, 400, 0.8);
          after(await call('upload', Object.assign(ident(), { mime: 'image/jpeg', data: big, thumb: small })));
          done++;
        }
        draw(files.length > room ? `傳好 ${done} 張；最多 ${MAX} 張，多的沒有傳` : `傳好 ${done} 張`);
      } catch (err) {
        if (opts.guard && err.code === 'UNAUTHORIZED') { opts.guard(err); return; }
        draw((done ? `傳好 ${done} 張，` : '') + '有一張沒傳成功：' + ((err && err.message) || '請再試一次'));
      }
    }

    function view(i) {
      const p = (m.photos || [])[i];
      if (!p) return;
      const mod = Modal.open(`
        <h2 class="modal-title">${esc(m.name)}${i === 0 ? '<small class="mphoto-cover-title">大頭照</small>' : ''}</h2>
        <img class="mphoto-big" src="${esc(Api.fileUrl(p.file))}" alt="${esc(m.name)}的照片">
        <div class="form-error" data-error hidden></div>
        <div class="modal-actions">
          ${edit && i > 0 ? '<button type="button" class="btn btn-block" data-cover>⭐ 設成大頭照</button>' : ''}
          ${edit ? '<button type="button" class="btn btn-block btn-quiet-danger" data-del>🗑 刪除這張</button>' : ''}
          <button type="button" class="btn btn-block" data-close>返回</button>
        </div>`);
      const box = mod.el;
      box.querySelector('[data-close]').addEventListener('click', () => mod.close());
      const act = async (kind, sure) => {
        if (sure && !(await Confirm.open(sure))) return;
        Busy.show('處理中⋯');
        try {
          const res = await call(kind, Object.assign(ident(), { file: p.file }));
          Busy.hide();
          mod.close();
          after(res);
        } catch (err) {
          Busy.hide();
          if (opts.guard && err.code === 'UNAUTHORIZED') { mod.close(); opts.guard(err); return; }
          const e = box.querySelector('[data-error]');
          e.textContent = (err && err.message) || '沒有成功，請再試一次';
          e.hidden = false;
        }
      };
      const c = box.querySelector('[data-cover]');
      if (c) c.addEventListener('click', () => act('cover'));
      const d = box.querySelector('[data-del]');
      if (d) d.addEventListener('click', () => act('delete', { title: '確定要刪除這張照片嗎？', rows: [['成員', m.name]], confirmText: '刪除', danger: true, note: '刪除後找不回來。' }));
    }

    draw();
  }

  window.MemberPhotos = { mount, avatar };
})();
