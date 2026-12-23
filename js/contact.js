/* =============================================================
   K.seq - お問い合わせフォーム
   -------------------------------------------------------------
   役割：
     1. 入力→確認→送信→完了 の状態遷移
     2. フロント検証（必須・形式・文字数）
     3. ハニーポット / 開封→送信の最小経過時間
     4. リクエストID の発行と保持（通信エラー時の冪等性）
     5. CORS-safe な JSON POST（text/plain；GAS doPost 向け）
     6. GA4 カスタムイベントの送信（PII は送らない）
     7. モックモード（CONTACT_ENDPOINT 未設定時は実送信しない）
   ============================================================= */

(function () {
  "use strict";

  /* ---------- 設定 ---------- */

  // GAS で発行した /exec の URL。
  // 空のときは「モックモード」として動作し、本番の GA4 へ成功イベントは送りません。
  // 再デプロイで URL が変わった場合はここを差し替えてください。
  var CONTACT_ENDPOINT = "https://script.google.com/macros/s/AKfycbwA0zD7hX2x25NpZ_ib4WZZIpArjoIVCdUcex7brumh3xJ77wY48sgBHqHYtR7MdXbdqg/exec";

  // 開封→送信までの最低時間（ms）
  var MIN_OPEN_TO_SUBMIT_MS = 3000;

  // 直近送信済みのローカルガード（ms）
  var LOCAL_RECENT_SUBMIT_WINDOW_MS = 10 * 1000;

  // タイムアウト（ms）
  var FETCH_TIMEOUT_MS = 20000;


  /* ---------- ユーティリティ ---------- */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function setHidden(el, hidden) { if (!el) return; if (hidden) el.setAttribute('hidden', ''); else el.removeAttribute('hidden'); }

  function uuid() {
    try {
      if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    } catch (_) {}
    // Fallback: RFC4122-ish v4
    var tpl = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx';
    return tpl.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }

  function trim(s) { return (s == null) ? '' : String(s).trim(); }

  // 本番ドメインのみ GA4 に送る（Codespaces / localhost ではログに留める）。
  // テスト送信が本番 GA4 に混ざらないための安全策。
  var GA_PROD_HOST = 'amekw310-debug.github.io';
  function isGaProd() {
    try { return location.hostname === GA_PROD_HOST; } catch (_) { return false; }
  }
  function gtagSafe() {
    if (!isGaProd()) {
      try { console.info('[GA4 suppressed on non-prod]', Array.prototype.slice.call(arguments)); } catch (_) {}
      return;
    }
    try {
      if (typeof window.gtag === 'function') window.gtag.apply(null, arguments);
    } catch (_) {}
  }

  function isMockMode() { return !CONTACT_ENDPOINT; }


  /* ---------- 要素参照 ---------- */

  var form        = $('#cf-form');
  if (!form) return;

  var confirmView = $('#cf-confirm');
  var doneView    = $('#cf-done');
  var reviewList  = $('#cf-review');
  var receiptEl   = $('#cf-receipt-no');
  var alertEdit   = $('#cf-alert');
  var alertEditTx = $('#cf-alert-text');
  var alertConf   = $('#cf-confirm-alert');
  var alertConfTx = $('#cf-confirm-alert-text');
  var bannerMock  = $('#cf-banner-mock');
  var ridInput    = $('#f-request-id');
  var tsInput     = $('#f-ts-opened');
  var btnEdit     = $('#cf-submit-edit');
  var btnBack     = $('#cf-back');
  var btnSend     = $('#cf-send');

  if (isMockMode()) setHidden(bannerMock, false);


  /* ---------- 状態 ---------- */

  var tsOpened = Date.now();
  if (tsInput) tsInput.value = String(tsOpened);
  if (ridInput && !ridInput.value) ridInput.value = uuid();

  var startedTracked = false;
  function trackStart() {
    if (startedTracked) return;
    startedTracked = true;
    gtagSafe('event', 'contact_form_start', { form_id: 'cf-form' });
  }

  // メール・Instagram リンク計測
  $all('[data-cf-link="email"]').forEach(function (a) {
    a.addEventListener('click', function () { gtagSafe('event', 'contact_email_click'); });
  });
  $all('[data-cf-link="instagram"]').forEach(function (a) {
    a.addEventListener('click', function () { gtagSafe('event', 'contact_instagram_click'); });
  });

  // 初回入力で start イベント
  form.addEventListener('input', trackStart, { once: false });
  form.addEventListener('change', trackStart, { once: false });


  /* ---------- 入力の取得 ---------- */

  function readForm() {
    var fd = new FormData(form);
    var workTypes = fd.getAll('work_types').map(function (x) { return trim(x); }).filter(Boolean);
    return {
      name:            trim(fd.get('name')),
      company:         trim(fd.get('company')),
      email:           trim(fd.get('email')),
      phone:           trim(fd.get('phone')),
      industry:        trim(fd.get('industry')),
      purpose:         trim(fd.get('purpose')),
      project_name:    trim(fd.get('project_name')),
      building_type:   trim(fd.get('building_type')),
      structure:       trim(fd.get('structure')),
      floors:          trim(fd.get('floors')),
      floor_area:      trim(fd.get('floor_area')),
      work_types:      workTypes,
      drawing_status:  trim(fd.get('drawing_status')),
      deadline_type:   trim(fd.get('deadline_type')),
      deadline:        trim(fd.get('deadline')),
      delivery_format: trim(fd.get('delivery_format')),
      message:         trim(fd.get('message')),
      privacy_consent: $('#f-consent').checked === true,
      website:         trim(fd.get('website')),
      request_id:      ridInput ? ridInput.value : '',
      ts_opened:       tsOpened,
      ts_elapsed_ms:   Date.now() - tsOpened,
      // 送信元ページはホスト名も含める。テスト行は
      // "xxxx.app.github.dev/contact.html" のように残り、後で識別・削除しやすい。
      source_page:     (location.hostname + location.pathname)
    };
  }


  /* ---------- フロント検証 ---------- */

  var EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{1,63}$/;
  var PHONE_RE = /^[\d\-+()\s]{6,30}$/;

  function clearErrors() {
    $all('.cf-error').forEach(function (el) { el.textContent = ''; });
    $all('.cf-field input, .cf-field select, .cf-field textarea').forEach(function (el) {
      el.setAttribute('aria-invalid', 'false');
      el.classList.remove('is-invalid');
    });
    setHidden(alertEdit, true);
  }

  function setFieldError(name, msg) {
    var slot = $('.cf-error[data-for="' + name + '"]');
    if (slot) slot.textContent = msg;
    var ctl = form.querySelector('[name="' + name + '"]');
    if (ctl) {
      ctl.setAttribute('aria-invalid', 'true');
      ctl.classList.add('is-invalid');
    }
  }

  function validate(d) {
    var errors = [];

    if (!d.name)  errors.push({ f: 'name',  m: 'お名前を入力してください。' });
    if (!d.email) errors.push({ f: 'email', m: 'メールアドレスを入力してください。' });
    else if (!EMAIL_RE.test(d.email)) errors.push({ f: 'email', m: 'メールアドレスの形式が正しくありません。' });
    if (d.phone && !PHONE_RE.test(d.phone)) errors.push({ f: 'phone', m: '電話番号の形式が正しくありません（数字・ハイフンなど）。' });
    if (!d.industry) errors.push({ f: 'industry', m: '業種を選択してください。' });
    if (!d.purpose)  errors.push({ f: 'purpose',  m: 'お問い合わせ目的を選択してください。' });
    if (!d.message)  errors.push({ f: 'message',  m: '相談内容を入力してください。' });
    else if (d.message.length < 10) errors.push({ f: 'message', m: '相談内容は10文字以上でご記入ください。' });
    else if (d.message.length > 4000) errors.push({ f: 'message', m: '相談内容は4,000文字以内でお願いします。' });
    if (!d.privacy_consent) errors.push({ f: 'privacy_consent', m: 'プライバシーポリシーへの同意が必要です。' });

    return errors;
  }


  /* ---------- 確認画面の構築 ---------- */

  var REVIEW_SPEC = [
    { label: 'お名前',          get: function (d) { return d.name; }, required: true },
    { label: '会社名・屋号',    get: function (d) { return d.company; } },
    { label: 'メールアドレス',  get: function (d) { return d.email; }, required: true },
    { label: 'お電話番号',      get: function (d) { return d.phone; } },
    { label: '業種',            get: function (d) { return d.industry; }, required: true },
    { label: 'お問い合わせ目的', get: function (d) { return d.purpose; }, required: true },
    { label: '案件名',          get: function (d) { return d.project_name; } },
    { label: '建物種別',        get: function (d) { return d.building_type; } },
    { label: '構造',            get: function (d) { return d.structure; } },
    { label: '階数',            get: function (d) { return d.floors; } },
    { label: '延床面積',        get: function (d) { return d.floor_area; } },
    { label: '依頼工種',        get: function (d) { return d.work_types.join('、'); } },
    { label: '図面の準備状況',  get: function (d) { return d.drawing_status; } },
    { label: '希望納期の区分',  get: function (d) { return d.deadline_type; } },
    { label: '希望納期',        get: function (d) { return d.deadline; } },
    { label: '納品書式',        get: function (d) { return d.delivery_format; } },
    { label: '相談内容',        get: function (d) { return d.message; }, required: true, pre: true },
    { label: 'プライバシーポリシー', get: function (d) { return d.privacy_consent ? '同意' : '未同意'; }, required: true }
  ];

  function buildReview(d) {
    if (!reviewList) return;
    reviewList.innerHTML = '';
    REVIEW_SPEC.forEach(function (spec) {
      var v = spec.get(d);
      if (!v && !spec.required) return;
      var dt = document.createElement('dt');
      dt.textContent = spec.label;
      var dd = document.createElement('dd');
      if (spec.pre) {
        var pre = document.createElement('pre');
        pre.className = 'cf-review__pre';
        pre.textContent = v || '';
        dd.appendChild(pre);
      } else {
        dd.textContent = v || '（未入力）';
        if (!v) dd.classList.add('cf-review__empty');
      }
      reviewList.appendChild(dt);
      reviewList.appendChild(dd);
    });
  }


  /* ---------- 状態遷移 ---------- */

  function goStage(stage) {
    form.setAttribute('data-stage', stage);
    if (stage === 'edit')    { setHidden(form, false); setHidden(confirmView, true);  setHidden(doneView, true); }
    if (stage === 'confirm') { setHidden(form, true);  setHidden(confirmView, false); setHidden(doneView, true);
      window.scrollTo({ top: Math.max(document.documentElement.scrollTop - 40, 0), behavior: 'auto' });
      var h = $('#cf-confirm-title'); if (h) h.focus && h.focus();
    }
    if (stage === 'done')    { setHidden(form, true);  setHidden(confirmView, true);  setHidden(doneView, false);
      var dh = $('#cf-done-title'); if (dh) dh.focus && dh.focus();
    }
  }


  /* ---------- 編集→確認 ---------- */

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    clearErrors();
    var d = readForm();

    // ハニーポット：埋まっていたら送らず静かに完了見た目へ（ボットに失敗を伝えない）
    if (d.website) {
      goStage('done');
      if (receiptEl) receiptEl.textContent = '—';
      return;
    }

    var errors = validate(d);
    if (errors.length) {
      errors.forEach(function (er) { setFieldError(er.f, er.m); });
      alertEditTx.textContent = '未入力・誤りがある項目があります。項目ごとのメッセージをご確認ください。';
      setHidden(alertEdit, false);
      gtagSafe('event', 'contact_form_error', { error_type: 'validation', error_count: errors.length });
      // 最初のエラー項目へフォーカス
      var firstCtl = form.querySelector('[name="' + errors[0].f + '"]');
      if (firstCtl && firstCtl.focus) firstCtl.focus();
      return;
    }

    buildReview(d);
    goStage('confirm');
  });


  /* ---------- 確認→編集に戻る ---------- */

  if (btnBack) btnBack.addEventListener('click', function () {
    setHidden(alertConf, true);
    goStage('edit');
  });


  /* ---------- 送信 ---------- */

  var submittingUntil = 0;
  var lastSubmitResult = null;  // { receiptNo, requestId }

  if (btnSend) btnSend.addEventListener('click', function () {
    setHidden(alertConf, true);

    var now = Date.now();
    if (submittingUntil && now < submittingUntil) return;  // 多重クリック
    submittingUntil = now + 2000;

    var d = readForm();

    // 開封→送信の最小経過
    if (d.ts_elapsed_ms < MIN_OPEN_TO_SUBMIT_MS) {
      alertConfTx.textContent = '送信が早すぎます。もう一度「送信する」を押してください。';
      setHidden(alertConf, false);
      gtagSafe('event', 'contact_form_error', { error_type: 'too_fast' });
      return;
    }

    // 直近送信済みの同じ結果があれば再利用（通信失敗後の再送対策）
    if (lastSubmitResult && lastSubmitResult.requestId === d.request_id) {
      showDone(lastSubmitResult.receiptNo, lastSubmitResult.mock);
      return;
    }

    // localStorage の軽い多重送信ガード（補助のみ。必須の防御はサーバー側）
    try {
      var last = parseInt(localStorage.getItem('cf_last_submit_ts'), 10);
      if (!isNaN(last) && (now - last) < LOCAL_RECENT_SUBMIT_WINDOW_MS) {
        // それでも押された場合でも、GAS 側の request_id 冪等性で重複保存は防止される
      }
    } catch (_) {}

    // モックモード
    if (isMockMode()) {
      var mockReceipt = 'MOCK-' + d.request_id.slice(0, 4).toUpperCase();
      lastSubmitResult = { receiptNo: mockReceipt, requestId: d.request_id, mock: true };
      showDone(mockReceipt, true);
      // 本番 GA4 に成功イベントは送らない
      gtagSafe('event', 'contact_form_mock_submit');
      return;
    }

    // 本番送信
    setSending(true);
    postToGas(d).then(function (res) {
      setSending(false);
      if (res && res.status === 'ok' && res.receiptNo) {
        lastSubmitResult = { receiptNo: res.receiptNo, requestId: d.request_id, mock: false };
        try { localStorage.setItem('cf_last_submit_ts', String(Date.now())); } catch (_) {}
        gtagSafe('event', 'generate_lead');  // 保存成功時のみ発火
        showDone(res.receiptNo, false);
        return;
      }
      // 業務エラー
      var msg = (res && res.message) || '送信に失敗しました。時間をおいて再度お試しください。';
      alertConfTx.textContent = msg;
      setHidden(alertConf, false);
      gtagSafe('event', 'contact_form_error', { error_type: (res && res.code) || 'server' });
    }).catch(function (err) {
      setSending(false);
      alertConfTx.textContent = '通信エラーが発生しました。しばらく時間をおいてから再度お試しいただくか、k.seq.office@gmail.com までメールでご連絡ください。';
      setHidden(alertConf, false);
      gtagSafe('event', 'contact_form_error', { error_type: 'network' });
      // ネットワーク失敗時でもリクエストIDは保持される → 再送時にサーバー側で重複判定
    });
  });

  function setSending(on) {
    [btnSend, btnBack].forEach(function (b) { if (b) b.disabled = !!on; });
    if (btnSend) {
      btnSend.setAttribute('aria-busy', on ? 'true' : 'false');
      btnSend.textContent = on ? '送信中…' : '送信する';
    }
    form.classList.toggle('is-sending', !!on);
  }

  function showDone(receiptNo, isMock) {
    if (receiptEl) receiptEl.textContent = receiptNo + (isMock ? '（テスト）' : '');
    goStage('done');
  }

  function postToGas(d) {
    // GAS の doPost は Content-Type: text/plain のとき プリフライトを起こしません。
    // レスポンスを読めるかどうかは実環境で検証する必要があります（STEP 10 で検証）。
    var ctl = ('AbortController' in window) ? new AbortController() : null;
    var timeout = ctl ? setTimeout(function () { try { ctl.abort(); } catch (_) {} }, FETCH_TIMEOUT_MS) : null;

    return fetch(CONTACT_ENDPOINT, {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify(d),
      signal: ctl ? ctl.signal : undefined
    }).then(function (resp) {
      if (timeout) clearTimeout(timeout);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.text();
    }).then(function (txt) {
      try { return JSON.parse(txt); }
      catch (_) { throw new Error('INVALID_JSON'); }
    });
  }

})();
