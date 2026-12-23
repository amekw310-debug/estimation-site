/**
 * K.seq｜お問い合わせ・案件管理 ― Google Apps Script バックエンド
 * ============================================================
 *
 * 役割：
 *   1. GitHub Pages 上のお問い合わせフォームから POST を受け付ける（doPost）
 *   2. 入力検証・迷惑メール対策・冪等性チェックを行う
 *   3. スプレッドシートに保存する（LockService で直列化）
 *   4. 管理者通知メール／お客様への自動返信メールを送る
 *   5. 初回セットアップ関数（setupSpreadsheet）で3シートを自動構築する
 *
 * 公開リポジトリに秘密情報は書きません。
 * 可変値は PropertiesService（スクリプトプロパティ）に保存してください。
 *
 * 必要な OAuth スコープ（最小構成）：
 *   https://www.googleapis.com/auth/spreadsheets   ― SpreadsheetApp.*
 *   https://www.googleapis.com/auth/gmail.send     ― GmailApp.sendEmail(...)
 *   （UrlFetchApp / ScriptApp / MailApp.sendEmail は使わないため、
 *     script.external_request / script.scriptapp / script.send_mail は不要）
 *
 * 必要なスクリプトプロパティ（初回のみ設定）：
 *   SPREADSHEET_ID   ― このスクリプトが書き込むスプレッドシートのID
 *   ADMIN_EMAIL      ― 管理者通知の宛先（例：k.seq.office@gmail.com）
 *   POLICY_VERSION   ― 現行プライバシーポリシーのバージョン文字列（例：2026-12-20）
 *
 * 任意のスクリプトプロパティ（上限緩和・値の上書きに使用。未設定なら既定値）：
 *   RATE_PER_EMAIL_PER_HOUR    ― 同一メール/時間あたりの上限（既定：3）
 *   RATE_GLOBAL_PER_HOUR       ― 全体/時間あたりの上限（既定：30）
 *   DAILY_SUBMIT_LIMIT         ― 全体/日あたりの上限（既定：80）
 *   GMAIL_DAILY_SOFT_LIMIT     ― Gmail送信の自衛ソフトリミット（既定：80。Gmail無料は100/日）
 *   MESSAGE_MAX_LEN            ― 相談内容の文字数上限（既定：4000）
 *   MIN_SUBMIT_INTERVAL_MS     ― ページ開封→送信までの最小経過（既定：3000）
 *   IDEMPOTENCY_LOOKBACK_DAYS  ― リクエストID再送の判定対象日数（既定：14）
 *
 * デプロイ：
 *   「デプロイ」→「新しいデプロイ」→種類「ウェブアプリ」
 *     実行するユーザー：自分
 *     アクセスできるユーザー：全員
 *   表示された /exec の URL を HP 側（js/contact.js の CONTACT_ENDPOINT）に貼ってください。
 *
 * 重要な制約：
 *   ・GAS の doPost は Origin / IP ヘッダを取得できないため、Origin 検証は行いません。
 *     セキュリティは「頻度制限・冪等性・入力検証・ハニーポット」で守ります。
 *   ・自動返信メールは 悪用防止のため お客様入力の自由記述・案件情報を本文に含めません。
 *     本文は定型テキスト＋受付番号のみです。
 *   ・メール送信（管理者通知／自動返信）に失敗しても、保存済みの問い合わせ行は削除しません。
 *     送信状況列に「失敗」を書き残します。
 */

// --- シート名・ポリシーバージョン ---
var SHEET_INQUIRY     = 'お問い合わせ一覧';
var SHEET_PROJECT     = '案件管理';
var SHEET_DASHBOARD   = '集計ダッシュボード';
var SPREADSHEET_NAME  = 'K.seq｜お問い合わせ・案件管理';

// --- 既定値 ---
var DEFAULTS = {
  RATE_PER_EMAIL_PER_HOUR:   3,
  RATE_GLOBAL_PER_HOUR:      30,
  DAILY_SUBMIT_LIMIT:        80,
  GMAIL_DAILY_SOFT_LIMIT:    80,
  MESSAGE_MAX_LEN:           4000,
  MIN_SUBMIT_INTERVAL_MS:    3000,
  IDEMPOTENCY_LOOKBACK_DAYS: 14
};

// --- 列定義（順序そのまま。シート見出しの正本もここ） ---
var INQUIRY_HEADERS = [
  '受付日時', '受付番号', 'ステータス', 'リクエストID', '送信元ページ',
  'お名前', '会社名・屋号', 'メール', '電話',
  '業種', 'お問い合わせ目的', '案件名',
  '建物種別', '構造', '階数', '延床面積',
  '依頼工種', '図面の準備状況',
  '希望納期の区分', '希望納期', '納品書式',
  '相談内容',
  'プライバシーポリシー同意', '同意日時', '同意したポリシーのバージョン',
  '管理者通知の送信状況', '管理者通知の送信日時',
  'お客様への自動返信の送信状況', 'お客様への自動返信の送信日時',
  '備考'
];

var PROJECT_HEADERS = [
  '受付番号', '案件名', 'お客様名', '会社名・屋号', 'ステータス',
  '対応開始日', '希望納期', '対応工種', '金額(税抜)', '請求状況', '入金状況',
  '最終対応日', '管理メモ'
];

// ステータスプルダウンの候補
var INQUIRY_STATUSES = ['新規', '対応中', '保留', '完了', '対応不可'];
var PROJECT_STATUSES = ['未着手', '対応中', '保留', '納品済み', '完了', '対応不可'];
var SEND_STATUSES    = ['送信済み', '失敗', '未送信', '上限到達'];


/* ===========================================================
 *  公開エンドポイント
 * =========================================================== */

function doGet(e) {
  return jsonOutput({ status: 'ok', service: 'K.seq Contact Form API' });
}

function doPost(e) {
  // doPost は Lock で直列化（受付番号重複・頻度制限の整合性を守る）
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (lockErr) {
    return jsonOutput({ status: 'error', code: 'BUSY', message: 'サーバーが混み合っています。時間をおいて再度お試しください。' });
  }
  try {
    return handleSubmit(e);
  } catch (err) {
    console.error('doPost unhandled', err && err.stack ? err.stack : err);
    return jsonOutput({ status: 'error', code: 'INTERNAL', message: '送信処理でエラーが発生しました。時間をおいて再度お試しいただくか、k.seq.office@gmail.com までご連絡ください。' });
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

function handleSubmit(e) {
  var props = getProps_();

  // ---- 1. JSON パース ----
  var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '';
  if (!raw) return jsonOutput({ status: 'error', code: 'EMPTY_BODY', message: '送信データが空です。' });

  var data;
  try { data = JSON.parse(raw); }
  catch (_) { return jsonOutput({ status: 'error', code: 'INVALID_JSON', message: '送信データの形式が不正です。' }); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return jsonOutput({ status: 'error', code: 'INVALID_JSON', message: '送信データの形式が不正です。' });
  }

  // ---- 2. ハニーポット（HP欄＝ボットは埋める。空であること） ----
  if (data.website && String(data.website).trim() !== '') {
    // 静かに受理してログだけ残す（ボットに「失敗」を知らせない）
    console.warn('honeypot filled', shallowSummary_(data));
    return jsonOutput({ status: 'ok', receiptNo: 'HONEYPOT', dedup: false });
  }

  // ---- 3. 送信までの最小経過時間 ----
  var minMs = numProp_(props, 'MIN_SUBMIT_INTERVAL_MS', DEFAULTS.MIN_SUBMIT_INTERVAL_MS);
  if (typeof data.ts_elapsed_ms === 'number' && data.ts_elapsed_ms < minMs) {
    console.warn('submit too fast', data.ts_elapsed_ms, '<', minMs);
    return jsonOutput({ status: 'error', code: 'TOO_FAST', message: '送信が早すぎます。ページを開き直してから再度お試しください。' });
  }

  // ---- 4. 必須／形式検証 ----
  var v = validateInput_(data, props);
  if (!v.ok) return jsonOutput({ status: 'error', code: v.code, message: v.message, field: v.field });

  // ---- 5. シート取得 ----
  var ss, inquirySheet;
  try {
    ss = SpreadsheetApp.openById(getRequiredProp_(props, 'SPREADSHEET_ID'));
    inquirySheet = ss.getSheetByName(SHEET_INQUIRY);
    if (!inquirySheet) throw new Error('SHEET_NOT_FOUND:' + SHEET_INQUIRY);
  } catch (err) {
    console.error('sheet open failed', err && err.message);
    return jsonOutput({ status: 'error', code: 'SHEET_UNAVAILABLE', message: '保存先の準備ができていません。管理者（k.seq.office@gmail.com）にご連絡ください。' });
  }

  // ---- 6. 冪等性（同一リクエストIDの再送は既存を返す） ----
  if (data.request_id) {
    var dedupHit = findByRequestId_(inquirySheet, String(data.request_id).substr(0, 64),
      numProp_(props, 'IDEMPOTENCY_LOOKBACK_DAYS', DEFAULTS.IDEMPOTENCY_LOOKBACK_DAYS));
    if (dedupHit) {
      return jsonOutput({ status: 'ok', receiptNo: dedupHit, dedup: true });
    }
  }

  // ---- 7. 頻度制限 ----
  var rl = rateLimitCheck_(inquirySheet, v.clean.email, props);
  if (!rl.ok) return jsonOutput({ status: 'error', code: rl.code, message: rl.message });

  // ---- 8. 受付番号採番 ----
  var receiptNo = issueReceiptNo_(inquirySheet);

  // ---- 9. 保存（この時点で送信状況列は「未送信」） ----
  var now = new Date();
  var nowStr = formatDateTime_(now);
  var row = buildInquiryRow_(v.clean, receiptNo, nowStr, props);
  inquirySheet.appendRow(row);
  var lastRow = inquirySheet.getLastRow();

  // ---- 10. 管理者通知 ----
  var adminStatus = sendAdminNotification_(v.clean, receiptNo, nowStr, props);
  updateSendStatus_(inquirySheet, lastRow, 'admin', adminStatus);

  // ---- 11. 自動返信（受付番号＋定型文のみ。自由記述は入れない） ----
  var replyStatus = sendAutoReply_(v.clean, receiptNo, props);
  updateSendStatus_(inquirySheet, lastRow, 'reply', replyStatus);

  // ---- 12. 応答 ----
  return jsonOutput({
    status: 'ok',
    receiptNo: receiptNo,
    dedup: false,
    sendStatus: { admin: adminStatus.code, reply: replyStatus.code }
  });
}


/* ===========================================================
 *  入力検証
 * =========================================================== */

function validateInput_(d, props) {
  var clean = {};
  var MAX_MSG = numProp_(props, 'MESSAGE_MAX_LEN', DEFAULTS.MESSAGE_MAX_LEN);

  // 必須：お名前
  var name = str_(d.name, 100);
  if (!name) return { ok: false, code: 'REQUIRED', field: 'name', message: 'お名前は必須です。' };
  clean.name = name;

  // 任意：会社・屋号
  clean.company = str_(d.company, 120);

  // 必須：メール
  var email = str_(d.email, 254).toLowerCase();
  if (!email) return { ok: false, code: 'REQUIRED', field: 'email', message: 'メールアドレスは必須です。' };
  if (!isValidEmail_(email)) return { ok: false, code: 'FORMAT', field: 'email', message: 'メールアドレスの形式が正しくありません。' };
  clean.email = email;

  // 任意：電話（数字・ハイフン・空白・括弧のみ、6〜20文字）
  var phone = str_(d.phone, 30);
  if (phone && !/^[\d\-+()\s]{6,30}$/.test(phone)) {
    return { ok: false, code: 'FORMAT', field: 'phone', message: '電話番号の形式が正しくありません。' };
  }
  clean.phone = phone;

  // 必須：業種
  var industry = str_(d.industry, 60);
  if (!industry) return { ok: false, code: 'REQUIRED', field: 'industry', message: '業種は必須です。' };
  clean.industry = industry;

  // 必須：お問い合わせ目的
  var purpose = str_(d.purpose, 60);
  if (!purpose) return { ok: false, code: 'REQUIRED', field: 'purpose', message: 'お問い合わせ目的は必須です。' };
  clean.purpose = purpose;

  // 案件・建物情報（任意）
  clean.projectName  = str_(d.project_name,  120);
  clean.buildingType = str_(d.building_type, 60);
  clean.structure    = str_(d.structure,     60);
  clean.floors       = str_(d.floors,        30);
  clean.floorArea    = str_(d.floor_area,    30);

  // 依頼工種（任意・複数可：配列で受け、カンマ区切りに整形）
  var workTypes = Array.isArray(d.work_types) ? d.work_types : [];
  clean.workTypes = workTypes
    .filter(function (x) { return typeof x === 'string'; })
    .map(function (x) { return x.substr(0, 40); })
    .slice(0, 12)
    .join(', ');

  // 任意：図面の準備状況
  clean.drawingStatus = str_(d.drawing_status, 60);

  // 任意：希望納期区分／希望納期／納品書式
  clean.deadlineType   = str_(d.deadline_type,   60);
  clean.deadline       = str_(d.deadline,        60);
  clean.deliveryFormat = str_(d.delivery_format, 60);

  // 必須：相談内容
  var message = str_(d.message, MAX_MSG);
  if (!message) return { ok: false, code: 'REQUIRED', field: 'message', message: '相談内容は必須です。' };
  if (message.length < 10) return { ok: false, code: 'LENGTH', field: 'message', message: '相談内容は10文字以上でご記入ください。' };
  // 連続URLが多すぎるとスパム判定
  var urlMatches = message.match(/https?:\/\//g);
  if (urlMatches && urlMatches.length >= 5) {
    return { ok: false, code: 'SUSPICIOUS', field: 'message', message: 'URLが多すぎます。本文を見直してください。' };
  }
  clean.message = message;

  // 必須：プライバシーポリシー同意
  if (d.privacy_consent !== true) {
    return { ok: false, code: 'CONSENT_REQUIRED', field: 'privacy_consent', message: 'プライバシーポリシーへの同意が必要です。' };
  }
  clean.consent = true;

  // 送信元ページ
  clean.sourcePage = str_(d.source_page, 500);

  // リクエストID（UUID 推奨。英数とハイフンのみ 8〜64）
  var rid = str_(d.request_id, 64);
  if (!rid || !/^[a-zA-Z0-9\-]{8,64}$/.test(rid)) {
    return { ok: false, code: 'BAD_REQUEST_ID', field: 'request_id', message: 'リクエストIDが不正です。ページを再読込してお試しください。' };
  }
  clean.requestId = rid;

  return { ok: true, clean: clean };
}


/* ===========================================================
 *  頻度制限
 * =========================================================== */

function rateLimitCheck_(sheet, email, props) {
  var perEmailHr = numProp_(props, 'RATE_PER_EMAIL_PER_HOUR', DEFAULTS.RATE_PER_EMAIL_PER_HOUR);
  var globalHr   = numProp_(props, 'RATE_GLOBAL_PER_HOUR',    DEFAULTS.RATE_GLOBAL_PER_HOUR);
  var dailyMax   = numProp_(props, 'DAILY_SUBMIT_LIMIT',      DEFAULTS.DAILY_SUBMIT_LIMIT);

  var now = Date.now();
  var oneHrAgo = now - 3600 * 1000;
  var todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);

  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return { ok: true };

  // 直近を見るだけで十分（最大 200 行まで走査）
  var start = Math.max(2, lastRow - 200);
  var rangeRows = lastRow - start + 1;
  // 列：A=受付日時, H=メール（1-based: 1 と 8）
  var values = sheet.getRange(start, 1, rangeRows, 8).getValues();

  var perEmailHit = 0, globalHrHit = 0, dailyHit = 0;
  for (var i = 0; i < values.length; i++) {
    var ts = values[i][0];
    var em = (values[i][7] || '').toString().toLowerCase();
    var ms = ts instanceof Date ? ts.getTime() : parseDateLoose_(ts);
    if (!ms) continue;
    if (ms >= todayStart.getTime()) dailyHit++;
    if (ms >= oneHrAgo) {
      globalHrHit++;
      if (em === email) perEmailHit++;
    }
  }

  if (perEmailHit >= perEmailHr) {
    return { ok: false, code: 'RATE_EMAIL', message: '同じメールアドレスからの送信が短時間に続いています。しばらく時間をおいてからお試しください。' };
  }
  if (globalHrHit >= globalHr) {
    return { ok: false, code: 'RATE_GLOBAL', message: 'アクセスが集中しています。時間をおいて再度お試しください。' };
  }
  if (dailyHit >= dailyMax) {
    return { ok: false, code: 'DAILY_LIMIT', message: '本日の受付上限に達しました。恐れ入りますが明日以降にお試しいただくか、k.seq.office@gmail.com までメールでご連絡ください。' };
  }
  return { ok: true };
}


/* ===========================================================
 *  冪等性（リクエストID 検索）
 * =========================================================== */

function findByRequestId_(sheet, requestId, lookbackDays) {
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return null;
  var cutoff = Date.now() - lookbackDays * 86400 * 1000;
  // 列：A=受付日時, B=受付番号, D=リクエストID
  var values = sheet.getRange(2, 1, lastRow - 1, 4).getValues();
  for (var i = values.length - 1; i >= 0; i--) {
    var ts = values[i][0];
    var ms = ts instanceof Date ? ts.getTime() : parseDateLoose_(ts);
    if (ms && ms < cutoff) continue;
    if ((values[i][3] || '').toString() === requestId) {
      return (values[i][1] || '').toString();
    }
  }
  return null;
}


/* ===========================================================
 *  受付番号採番
 * =========================================================== */

function issueReceiptNo_(sheet) {
  var lastRow = sheet.getLastRow();
  var max = 0;
  if (lastRow > 1) {
    // 列 B = 受付番号
    var nos = sheet.getRange(2, 2, lastRow - 1, 1).getValues();
    for (var i = 0; i < nos.length; i++) {
      var m = /^KS-(\d+)$/.exec((nos[i][0] || '').toString().trim());
      if (m) { var n = parseInt(m[1], 10); if (n > max) max = n; }
    }
  }
  var next = max + 1;
  return 'KS-' + ('0000' + next).slice(-4);
}


/* ===========================================================
 *  行データ組み立て
 * =========================================================== */

function buildInquiryRow_(c, receiptNo, nowStr, props) {
  var policyVer = props.getProperty('POLICY_VERSION') || '';
  // 数式インジェクション対策は safeCell_ で統一適用
  return [
    safeCell_(nowStr),                 // 受付日時
    safeCell_(receiptNo),              // 受付番号
    '新規',                             // ステータス
    safeCell_(c.requestId),            // リクエストID
    safeCell_(c.sourcePage),           // 送信元ページ
    safeCell_(c.name),                 // お名前
    safeCell_(c.company),              // 会社名・屋号
    safeCell_(c.email),                // メール
    safeCell_(c.phone),                // 電話
    safeCell_(c.industry),             // 業種
    safeCell_(c.purpose),              // お問い合わせ目的
    safeCell_(c.projectName),          // 案件名
    safeCell_(c.buildingType),         // 建物種別
    safeCell_(c.structure),            // 構造
    safeCell_(c.floors),               // 階数
    safeCell_(c.floorArea),            // 延床面積
    safeCell_(c.workTypes),            // 依頼工種
    safeCell_(c.drawingStatus),        // 図面の準備状況
    safeCell_(c.deadlineType),         // 希望納期の区分
    safeCell_(c.deadline),             // 希望納期
    safeCell_(c.deliveryFormat),       // 納品書式
    safeCell_(c.message),              // 相談内容
    '同意',                             // プライバシーポリシー同意
    safeCell_(nowStr),                 // 同意日時
    safeCell_(policyVer),              // 同意したポリシーのバージョン
    '未送信', '',                       // 管理者通知 (状況/日時)
    '未送信', '',                       // 自動返信 (状況/日時)
    ''                                  // 備考
  ];
}

function updateSendStatus_(sheet, row, which, result) {
  // 管理者通知：列26,27。自動返信：列28,29。
  var startCol = (which === 'admin') ? 26 : 28;
  var ts = result.sentAt ? formatDateTime_(result.sentAt) : '';
  sheet.getRange(row, startCol, 1, 2).setValues([[result.code, ts]]);
}


/* ===========================================================
 *  メール送信
 * =========================================================== */

function getGmailQuotaOrNull_() {
  // MailApp.getRemainingDailyQuota() は script.send_mail スコープが必要。
  // 最小権限設定（gmail.send のみ）では例外になるため null で縮退する。
  // null のときは quota 情報なしとして送信を試み、Gmail 側のハード上限
  // (100/日) で失敗した場合は sendAdminNotification_/sendAutoReply_ の
  // try/catch が「失敗」として送信状況列に記録する。
  try { return MailApp.getRemainingDailyQuota(); }
  catch (_) { return null; }
}

function sendAdminNotification_(c, receiptNo, nowStr, props) {
  var remaining = getGmailQuotaOrNull_();
  var softLimit = numProp_(props, 'GMAIL_DAILY_SOFT_LIMIT', DEFAULTS.GMAIL_DAILY_SOFT_LIMIT);
  if (remaining !== null && remaining <= (100 - softLimit)) {
    // 残量が自衛上限を割ったら送らず記録のみ
    return { code: '上限到達', sentAt: null };
  }
  try {
    var admin = getRequiredProp_(props, 'ADMIN_EMAIL');
    var subject = '【K.seq】新規お問い合わせがありました（' + receiptNo + '）';
    var body = buildAdminBody_(c, receiptNo, nowStr);
    GmailApp.sendEmail(admin, subject, body, {
      name: 'K.seq お問い合わせフォーム'
    });
    return { code: '送信済み', sentAt: new Date() };
  } catch (err) {
    console.error('admin mail failed', err && err.message);
    return { code: '失敗', sentAt: new Date() };
  }
}

function sendAutoReply_(c, receiptNo, props) {
  var remaining = getGmailQuotaOrNull_();
  var softLimit = numProp_(props, 'GMAIL_DAILY_SOFT_LIMIT', DEFAULTS.GMAIL_DAILY_SOFT_LIMIT);
  if (remaining !== null && remaining <= (100 - softLimit)) {
    return { code: '上限到達', sentAt: null };
  }
  try {
    var subject = 'K.seq：お問い合わせを受け付けました（' + receiptNo + '）';
    var body = buildAutoReplyBody_(receiptNo);
    GmailApp.sendEmail(c.email, subject, body, {
      name: 'K.seq（建築躯体積算）',
      replyTo: getRequiredProp_(props, 'ADMIN_EMAIL')
    });
    return { code: '送信済み', sentAt: new Date() };
  } catch (err) {
    console.error('auto-reply failed', err && err.message);
    return { code: '失敗', sentAt: new Date() };
  }
}

/**
 * 管理者宛本文（全項目を含む。plain text）
 */
function buildADMIN_HEADER_() {
  return [
    '新しいお問い合わせを受け付けました。',
    '─────────────────────────'
  ].join('\n');
}
function buildAdminBody_(c, receiptNo, nowStr) {
  var rows = [
    ['受付番号',   receiptNo],
    ['受付日時',   nowStr],
    ['お名前',     c.name],
    ['会社名・屋号', c.company],
    ['メール',     c.email],
    ['電話',       c.phone],
    ['業種',       c.industry],
    ['目的',       c.purpose],
    ['案件名',     c.projectName],
    ['建物種別',   c.buildingType],
    ['構造',       c.structure],
    ['階数',       c.floors],
    ['延床面積',   c.floorArea],
    ['依頼工種',   c.workTypes],
    ['図面の準備', c.drawingStatus],
    ['納期区分',   c.deadlineType],
    ['希望納期',   c.deadline],
    ['納品書式',   c.deliveryFormat],
    ['送信元ページ', c.sourcePage]
  ];
  var out = [buildADMIN_HEADER_(), ''];
  rows.forEach(function (r) {
    out.push(r[0] + ': ' + (r[1] || '(未入力)'));
  });
  out.push('');
  out.push('─── 相談内容 ───');
  out.push(c.message || '(未入力)');
  out.push('');
  out.push('─────────────────────────');
  out.push('スプレッドシートで対応状況を管理してください。');
  return out.join('\n');
}

/**
 * お客様向け自動返信本文
 * ※ 悪用防止のため、お客様入力の自由記述・案件情報は含めません。
 *   受付番号と定型文のみを返します。
 *   営業時間・返信目安などの未確定情報は記載しません。
 */
function buildAutoReplyBody_(receiptNo) {
  return [
    'お問い合わせをありがとうございます。',
    'K.seq（建築躯体積算・数量拾い）です。',
    '',
    '以下の受付番号でお問い合わせを受け付けました。',
    '',
    '  受付番号：' + receiptNo,
    '',
    'お問い合わせ内容を確認のうえ、担当者よりご返信いたします。',
    'このメールは自動配信です。本メールへの返信ではなく、',
    '恐れ入りますが追加のご連絡は k.seq.office@gmail.com までお願いいたします。',
    '',
    '────────────────────────',
    'K.seq（建築躯体積算・数量拾い）',
    'Email : k.seq.office@gmail.com',
    'Web   : https://amekw310-debug.github.io/estimation-site/',
    '────────────────────────'
  ].join('\n');
}


/* ===========================================================
 *  初期セットアップ（スプレッドシート構築）
 *
 *  このスクリプトを紐付けたスプレッドシートを、業務で使える状態に
 *  一括で整えます。既存の問い合わせ／案件データは削除しません。
 *
 *  使い方：
 *    Apps Script エディタで setupSpreadsheet を選択し ▶ で実行。
 * =========================================================== */

function setupSpreadsheet() {
  var props = getProps_();
  var ssId = props.getProperty('SPREADSHEET_ID');
  var ss = ssId ? SpreadsheetApp.openById(ssId) : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('スプレッドシートが特定できません。先にスクリプトプロパティ SPREADSHEET_ID を設定してください。');

  // 1. シートを用意（既存はヘッダのみ補正。データ行はそのまま）
  var inquiry   = ensureSheet_(ss, SHEET_INQUIRY,   INQUIRY_HEADERS);
  var project   = ensureSheet_(ss, SHEET_PROJECT,   PROJECT_HEADERS);
  var dashboard = ensureSheet_(ss, SHEET_DASHBOARD, null);

  // 2. シート名を正にそろえる
  if (ss.getName() !== SPREADSHEET_NAME) ss.rename(SPREADSHEET_NAME);

  // 3. お問い合わせ一覧の装飾
  styleInquirySheet_(inquiry);

  // 4. 案件管理の装飾
  styleProjectSheet_(project, inquiry);

  // 5. ダッシュボードの数式配置
  buildDashboard_(dashboard, inquiry);

  // 6. 空のデフォルトシート「シート1 / Sheet1」を削除（データが無ければ）
  cleanupDefaultSheet_(ss);

  SpreadsheetApp.flush();
  return 'OK: ' + SPREADSHEET_NAME + ' を初期化しました。';
}

function ensureSheet_(ss, name, headers) {
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (headers) {
    var current = sh.getRange(1, 1, 1, Math.max(1, headers.length)).getValues()[0];
    var isEmptyRow = current.every(function (c) { return c === '' || c == null; });
    if (isEmptyRow) {
      sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    } else {
      // 既存ヘッダが違う場合でも、データ保護のため上書きせず警告のみ
      for (var i = 0; i < headers.length; i++) {
        var want = headers[i];
        var got = current[i] || '';
        if (got !== want) {
          console.warn('ヘッダ不一致：' + name + ' 列' + (i + 1) + ' want="' + want + '" got="' + got + '" ─ 既存ヘッダを尊重します。必要であれば手で修正してください。');
        }
      }
    }
  }
  return sh;
}

function styleInquirySheet_(sh) {
  var nCols = INQUIRY_HEADERS.length;

  // 見出し行の体裁
  var header = sh.getRange(1, 1, 1, nCols);
  header.setBackground('#223456').setFontColor('#ffffff').setFontWeight('bold')
        .setHorizontalAlignment('center').setVerticalAlignment('middle')
        .setFontFamily('Noto Sans JP').setFontSize(11);
  sh.setRowHeight(1, 36);

  // 固定行
  sh.setFrozenRows(1);
  sh.setFrozenColumns(3);  // 受付日時・受付番号・ステータスまで

  // 列幅（列順は INQUIRY_HEADERS）
  var widths = [150, 90, 100, 230, 180,  // 受付日時, 受付番号, ステータス, リクエストID, 送信元ページ
                130, 150, 220, 130,       // 氏名, 会社, メール, 電話
                110, 150, 180,            // 業種, 目的, 案件名
                120, 90, 70, 90,          // 建物種別, 構造, 階数, 延床
                220, 150,                 // 依頼工種, 図面の準備
                120, 110, 120,            // 納期区分, 希望納期, 納品書式
                360,                      // 相談内容
                110, 150, 180,            // 同意, 同意日時, 同意バージョン
                130, 150,                 // 管理者通知 (状況/日時)
                130, 150,                 // 自動返信 (状況/日時)
                260];                     // 備考
  for (var i = 0; i < nCols && i < widths.length; i++) {
    sh.setColumnWidth(i + 1, widths[i]);
  }

  // データ行の縦位置・折返し
  var dataRange = sh.getRange(2, 1, Math.max(sh.getMaxRows() - 1, 1), nCols);
  dataRange.setVerticalAlignment('top').setWrap(true);

  // 相談内容 (列22) は少し広めの行高で表示
  // Googleは明示設定しないと自動調整のまま。ここでは既定高のまま。

  // フィルタ（既存があれば残す。無ければ付ける）
  if (!sh.getFilter()) {
    sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), nCols).createFilter();
  }

  // ステータスのプルダウン（列3 = C）
  var statusRange = sh.getRange(2, 3, Math.max(sh.getMaxRows() - 1, 1), 1);
  statusRange.setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInList(INQUIRY_STATUSES, true)
      .setAllowInvalid(false).build()
  );

  // 同意列 (列23 = W)
  sh.getRange(2, 23, Math.max(sh.getMaxRows() - 1, 1), 1).setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInList(['同意', '未同意'], true)
      .setAllowInvalid(false).build()
  );

  // 送信状況列（列26・28）
  [26, 28].forEach(function (col) {
    sh.getRange(2, col, Math.max(sh.getMaxRows() - 1, 1), 1).setDataValidation(
      SpreadsheetApp.newDataValidation()
        .requireValueInList(SEND_STATUSES, true)
        .setAllowInvalid(true).build()
    );
  });

  // 条件付き書式：ステータスで行の背景を薄く色分け
  var rules = sh.getConditionalFormatRules().slice();
  rules.push(
    newRowStatusRule_(sh, 'C', '新規',       '#fff4e6', nCols),
    newRowStatusRule_(sh, 'C', '対応中',     '#e7f1ff', nCols),
    newRowStatusRule_(sh, 'C', '保留',       '#f3f1ea', nCols),
    newRowStatusRule_(sh, 'C', '完了',       '#eaf6ea', nCols),
    newRowStatusRule_(sh, 'C', '対応不可',   '#fde7e7', nCols)
  );
  // 送信失敗の列セルを赤表示
  rules.push(cellTextRule_(sh.getRange(2, 26, Math.max(sh.getMaxRows() - 1, 1), 1), '失敗', '#fbe9e7', '#c5221f'));
  rules.push(cellTextRule_(sh.getRange(2, 28, Math.max(sh.getMaxRows() - 1, 1), 1), '失敗', '#fbe9e7', '#c5221f'));
  sh.setConditionalFormatRules(rules);
}

function styleProjectSheet_(sh, inquirySheet) {
  var nCols = PROJECT_HEADERS.length;
  var header = sh.getRange(1, 1, 1, nCols);
  header.setBackground('#223456').setFontColor('#ffffff').setFontWeight('bold')
        .setHorizontalAlignment('center').setVerticalAlignment('middle')
        .setFontFamily('Noto Sans JP').setFontSize(11);
  sh.setRowHeight(1, 36);
  sh.setFrozenRows(1);
  sh.setFrozenColumns(2);

  var widths = [100, 220, 130, 150, 100, 110, 110, 220, 120, 120, 110, 110, 320];
  for (var i = 0; i < nCols && i < widths.length; i++) {
    sh.setColumnWidth(i + 1, widths[i]);
  }

  var dataRange = sh.getRange(2, 1, Math.max(sh.getMaxRows() - 1, 1), nCols);
  dataRange.setVerticalAlignment('top').setWrap(true);

  if (!sh.getFilter()) {
    sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), nCols).createFilter();
  }

  // 受付番号（列A）プルダウン：お問い合わせ一覧のB列を参照
  var refRange = inquirySheet.getRange('B2:B');
  sh.getRange(2, 1, Math.max(sh.getMaxRows() - 1, 1), 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInRange(refRange, true)
      .setAllowInvalid(true).build()
  );

  // ステータス（列E）
  sh.getRange(2, 5, Math.max(sh.getMaxRows() - 1, 1), 1).setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInList(PROJECT_STATUSES, true)
      .setAllowInvalid(false).build()
  );

  // 請求・入金状況
  ['未請求', '請求済み', '保留', '不要'].forEach(function (_) { });
  sh.getRange(2, 10, Math.max(sh.getMaxRows() - 1, 1), 1).setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInList(['未請求', '請求済み', '保留', '不要'], true)
      .setAllowInvalid(true).build()
  );
  sh.getRange(2, 11, Math.max(sh.getMaxRows() - 1, 1), 1).setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInList(['未入金', '入金済み', '一部入金', '不要'], true)
      .setAllowInvalid(true).build()
  );

  // 条件付き書式（ステータス）
  var rules = sh.getConditionalFormatRules().slice();
  rules.push(
    newRowStatusRule_(sh, 'E', '未着手',     '#fff4e6', nCols),
    newRowStatusRule_(sh, 'E', '対応中',     '#e7f1ff', nCols),
    newRowStatusRule_(sh, 'E', '保留',       '#f3f1ea', nCols),
    newRowStatusRule_(sh, 'E', '納品済み',   '#eaf6ea', nCols),
    newRowStatusRule_(sh, 'E', '完了',       '#eaf6ea', nCols),
    newRowStatusRule_(sh, 'E', '対応不可',   '#fde7e7', nCols)
  );
  sh.setConditionalFormatRules(rules);
}

function buildDashboard_(sh, inquirySheet) {
  // 既存のユーザー編集を温存するため、A1:F が空のときのみ書き込む
  var probe = sh.getRange('A1:F1').getValues()[0];
  var isEmpty = probe.every(function (c) { return c === '' || c == null; });
  if (!isEmpty) {
    console.info('ダッシュボードは既にレイアウトが入っているため、再構築をスキップしました。');
    return;
  }

  var qName = "'" + SHEET_INQUIRY + "'";
  var inqA = qName + '!A2:A';
  var inqJ = qName + '!J2:J'; // 業種
  var inqK = qName + '!K2:K'; // 目的
  var inqC = qName + '!C2:C'; // ステータス
  var inqQ = qName + '!Q2:Q'; // 依頼工種（カンマ区切り）

  sh.clear();

  // 見出し帯
  sh.getRange('A1').setValue('K.seq｜お問い合わせ 集計ダッシュボード')
    .setFontSize(16).setFontWeight('bold').setFontColor('#ffffff');
  sh.getRange('A1:F1').setBackground('#223456').merge().setHorizontalAlignment('left');
  sh.setRowHeight(1, 40);
  sh.getRange('A2').setValue('更新：スプレッドシートを開く／再読込で最新化されます（関数で自動集計）')
    .setFontColor('#6a7183').setFontStyle('italic');

  // セクション1：件数
  sh.getRange('A4').setValue('件数サマリ').setFontWeight('bold').setFontSize(12);
  var countBlock = [
    ['累計の問い合わせ件数',   '=COUNTA(' + inqA + ')'],
    ['今月の問い合わせ件数',   '=COUNTIFS(' + inqA + ',">="&EOMONTH(TODAY(),-1)+1,' + inqA + ',"<"&EOMONTH(TODAY(),0)+1)'],
    ['先月の問い合わせ件数',   '=COUNTIFS(' + inqA + ',">="&EOMONTH(TODAY(),-2)+1,' + inqA + ',"<"&EOMONTH(TODAY(),-1)+1)'],
    ['今週の問い合わせ件数',   '=COUNTIFS(' + inqA + ',">="&TODAY()-WEEKDAY(TODAY(),2)+1,' + inqA + ',"<="&TODAY())'],
    ['本日の問い合わせ件数',   '=COUNTIFS(' + inqA + ',">="&TODAY(),' + inqA + ',"<"&TODAY()+1)']
  ];
  sh.getRange(5, 1, countBlock.length, 2).setValues(countBlock);
  sh.getRange(5, 1, countBlock.length, 1).setFontWeight('bold');

  // セクション2：ステータス別
  sh.getRange('A11').setValue('ステータス別の件数（累計）').setFontWeight('bold').setFontSize(12);
  var statusBlock = INQUIRY_STATUSES.map(function (s) {
    return [s, '=COUNTIF(' + inqC + ',"' + s + '")'];
  });
  sh.getRange(12, 1, statusBlock.length, 2).setValues(statusBlock);

  // セクション3：業種別（Query）
  sh.getRange('D4').setValue('業種別の件数（累計／多い順）').setFontWeight('bold').setFontSize(12);
  sh.getRange('D5').setFormula(
    '=IFERROR(QUERY(' + qName + '!J2:J, "select J, count(J) where J is not null group by J order by count(J) desc label J \'業種\', count(J) \'件数\'", 0), "まだデータがありません")'
  );

  // セクション4：目的別（Query）
  sh.getRange('D14').setValue('お問い合わせ目的別の件数（累計／多い順）').setFontWeight('bold').setFontSize(12);
  sh.getRange('D15').setFormula(
    '=IFERROR(QUERY(' + qName + '!K2:K, "select K, count(K) where K is not null group by K order by count(K) desc label K \'目的\', count(K) \'件数\'", 0), "まだデータがありません")'
  );

  // セクション5：月別推移（直近12ヶ月）
  sh.getRange('A17').setValue('月別の問い合わせ件数（直近12ヶ月）').setFontWeight('bold').setFontSize(12);
  var months = [];
  for (var m = 11; m >= 0; m--) {
    var label = '=TEXT(EOMONTH(TODAY(),-' + m + '-1)+1,"yyyy/mm")';
    var start = 'EOMONTH(TODAY(),-' + m + '-1)+1';
    var end   = 'EOMONTH(TODAY(),-' + m + ')+1';
    var cnt = '=COUNTIFS(' + inqA + ',">="&' + start + ',' + inqA + ',"<"&' + end + ')';
    months.push([label, cnt]);
  }
  sh.getRange(18, 1, months.length, 2).setValues(months);

  // 列幅と区切り
  sh.setColumnWidth(1, 220);
  sh.setColumnWidth(2, 90);
  sh.setColumnWidth(3, 30);
  sh.setColumnWidth(4, 260);
  sh.setColumnWidth(5, 90);
  sh.setColumnWidth(6, 30);

  sh.getRange('A1:F60').setFontFamily('Noto Sans JP');
  sh.getRange('A4:B9').setBackground('#fbfbf9');
  sh.getRange('A11:B16').setBackground('#fbfbf9');
  sh.getRange('A17:B30').setBackground('#fbfbf9');
  sh.getRange('D4:E12').setBackground('#fbfbf9');
  sh.getRange('D14:E24').setBackground('#fbfbf9');
}

function cleanupDefaultSheet_(ss) {
  ['シート1', 'Sheet1', 'シート 1'].forEach(function (nm) {
    var sh = ss.getSheetByName(nm);
    if (!sh) return;
    if (sh.getLastRow() > 0 && (sh.getLastRow() !== 1 || sh.getLastColumn() > 0)) {
      // データがあるので削除しない
      var hasAny = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), Math.max(sh.getLastColumn(), 1))
        .getValues().some(function (r) { return r.some(function (v) { return v !== '' && v != null; }); });
      if (hasAny) return;
    }
    ss.deleteSheet(sh);
  });
}


/* ===========================================================
 *  ユーティリティ
 * =========================================================== */

function jsonOutput(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getProps_() { return PropertiesService.getScriptProperties(); }

function getRequiredProp_(props, key) {
  var v = props.getProperty(key);
  if (!v) throw new Error('MissingScriptProperty:' + key);
  return v;
}

function numProp_(props, key, dflt) {
  var v = parseInt(props.getProperty(key), 10);
  return (isNaN(v) || v < 0) ? dflt : v;
}

function str_(x, maxLen) {
  if (x === null || x === undefined) return '';
  var s = String(x);
  // 改行以外の制御文字を除去
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  s = s.replace(/[ \t]+$/gm, '').replace(/^[ \t]+/gm, function (m) { return m; }); // keep indents? trim start spaces? safer: leave
  s = s.trim();
  if (s.length > maxLen) s = s.substr(0, maxLen);
  return s;
}

/**
 * 数式インジェクション対策：= + - @ タブ 等で始まる文字列に `'` を前置。
 * （Excel/Sheets が式として解釈するのを防ぐ）
 */
function safeCell_(v) {
  if (v === null || v === undefined) return '';
  var s = String(v);
  if (s === '') return '';
  var first = s.charAt(0);
  if (first === '=' || first === '+' || first === '-' || first === '@' || first === '\t' || first === '\r') {
    return "'" + s;
  }
  return s;
}

function isValidEmail_(s) {
  return /^[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{1,63}$/.test(s);
}

function formatDateTime_(d) {
  return Utilities.formatDate(d, 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
}

function parseDateLoose_(v) {
  if (!v) return 0;
  if (v instanceof Date) return v.getTime();
  var ms = Date.parse(v);
  return isNaN(ms) ? 0 : ms;
}

function shallowSummary_(obj) {
  try {
    return JSON.stringify(obj).substr(0, 200);
  } catch (_) { return ''; }
}

function newRowStatusRule_(sh, colLetter, value, bg, nCols) {
  var range = sh.getRange(2, 1, Math.max(sh.getMaxRows() - 1, 1), nCols);
  return SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=$' + colLetter + '2="' + value + '"')
    .setBackground(bg)
    .setRanges([range])
    .build();
}

function cellTextRule_(range, text, bg, fg) {
  return SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo(text)
    .setBackground(bg)
    .setFontColor(fg)
    .setRanges([range])
    .build();
}


/* ===========================================================
 *  セルフテスト（Apps Script の「関数を選択」から選び、▶ で実行）
 *
 *  末尾にアンダースコアを付けない名前にしてあるため、関数選択欄に
 *  表示されます（アンダースコア末尾の関数は private 扱いで出ません）。
 *
 *  動作：
 *   1. setupSpreadsheet() を一度実行（既にセットアップ済みなら
 *      ヘッダ・書式の確認のみ、データ行は削除しません）
 *   2. 疑似的な POST 本体を組み立てて doPost() を呼ぶ
 *   3. スプレッドシートに 1 行追加され、
 *      管理者通知が k.seq.office@gmail.com に、
 *      自動返信が k.seq.office+test01@gmail.com（＝同じ受信箱）に届きます
 *
 *  ※ テスト宛先は Gmail の「+エイリアス」を使っており、実在のお客様
 *     データではありません。何度実行しても request_id が毎回異なるため
 *     新規行として登録されます（冪等性の確認には、同じ request_id で
 *     2 回呼び出す別のテストを使ってください）。
 * =========================================================== */
function selftest() {
  console.log('setupSpreadsheet ->', setupSpreadsheet());
  var mock = {
    postData: { contents: JSON.stringify({
      request_id: 'test-' + Date.now(),
      name: 'テスト太郎', company: '株式会社テスト',
      email: 'k.seq.office+test01@gmail.com', phone: '03-0000-0000',
      industry: 'ゼネコン', purpose: '見積依頼',
      project_name: 'テスト案件', building_type: '事務所', structure: 'RC造',
      floors: '地上5階', floor_area: '1500㎡',
      work_types: ['コンクリート', '型枠'],
      drawing_status: '確認申請図あり',
      deadline_type: '相談希望', deadline: '', delivery_format: 'Excel',
      message: 'セルフテスト用のダミー入力です。実案件ではありません。',
      privacy_consent: true,
      source_page: 'selftest',
      ts_elapsed_ms: 5000,
      website: ''
    }) }
  };
  var out = doPost(mock);
  console.log('doPost ->', out.getContent());
}
