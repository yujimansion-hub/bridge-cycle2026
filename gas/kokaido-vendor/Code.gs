/**
 * 旧大津公会堂 前庭 出店者台帳（Googleスプレッドシート ＋ Apps Script）
 * 版：v1（2026-12-14） BRIDGE CYCLE株式会社
 *
 * 目的：出店者・運営・施設（旧大津公会堂）への連絡を、人の手を待たずに届ける。
 *  ・申込を台帳に記録する（会場ページのフォームから。許可証の画像は従来どおり info@ へメール）
 *  ・Stripeの決済が完了したら自動で
 *      ① 施設（旧大津公会堂）へ「出店のお知らせ」
 *      ② 出店者へ「予約確定」＋当日ガイドの専用リンク
 *      ③ 運営（info@）へ通知
 *    台帳にない決済（個別の決済リンク等）は運営に知らせる。運営が台帳の「支払」を「済」にすれば、①②が自動で送られる。
 *  ・前日18時に、出店者へ当日ガイドのリンクを送る
 *  ・当日ガイドから届く設営／撤収の写真と売上報告を記録し、運営へ届ける
 *  ・売上報告のあと、施設へ「出店終了のご報告」を送る（売上の数字は、出店者が共有に同意したときだけ載せる）
 *
 * Stripeの秘密鍵はスクリプトのプロパティ STRIPE_SECRET_KEY に本人が入れる（コードには書かない）。
 * 読み取りだけの制限付きキー（Checkout Sessions と Payment Links の Read）で動く。お金を動かす処理はない。
 * 使い方は同じフォルダの「公開手順.md」。
 */

var TZ = 'Asia/Tokyo';
var OWNER = 'info@bridgecycleco.com';
var SENDER = 'BRIDGE CYCLE（旧大津公会堂 売り場レンタル）';
var GUIDE = 'https://www.bridgecycleco.com/kokaido-day-guide.html';
var LP = 'https://www.bridgecycleco.com/uriba-kokaido.html';
var LINE = 'https://line.me/R/ti/p/@907kxssd';
var SLOTS = { '昼の部': ['09:00', '15:00'], '夜の部': ['15:00', '21:00'], '終日': ['09:00', '21:00'] };
var SLOT_CODE = { '昼の部': 'hiru', '夜の部': 'yoru', '終日': 'all' };
/* 会場ページ（thanks-kokaido.html）の支払リンク。決済がどの会場のものかを見分けるのに使う */
var PAY_LINK_URLS = [
  'https://buy.stripe.com/14AcN78bR5MH5hccV83gk01', 'https://buy.stripe.com/cNi4gBbo35MH7pk4oC3gk02',
  'https://buy.stripe.com/bJe00l8bRfnheRM8ES3gk03', 'https://buy.stripe.com/3cI7sN0Jpa2X6lgf3g3gk04',
  'https://buy.stripe.com/7sYdRbcs77UP250bR43gk05', 'https://buy.stripe.com/3cI28t3VB5MH8to4oC3gk06'
];

var SH = { v: '出店者', day: '当日記録', rep: '売上報告', conf: '設定', log: '通知記録' };
var HEAD = {
  '出店者': ['受付番号', '鍵', '申込日時', '屋号', 'メール', '電話', '出店日', '時間帯', '出店の形', '出店内容', '火気', '営業許可', '状態', '支払', '金額', '決済ID', '通知済み', 'メモ'],
  '当日記録': ['日時', '受付番号', '屋号', '出店日', '種類', '枚数'],
  '売上報告': ['日時', '受付番号', '屋号', '出店日', '時間帯', '売上', '人数', '客単価', '販売数', '売れた時間', '天気', '客層', '満足度', 'また出たいか', 'よかったこと', '困ったこと', '施設への共有'],
  '通知記録': ['日時', '受付番号', '屋号', '種類', '宛先', '結果']
};
var CONF_DEFAULT = [
  ['施設の通知先メール', '', '旧大津公会堂（施設事務所）のメールアドレス。複数はカンマ区切り。空のあいだは施設へは送らない'],
  ['施設の宛名', '旧大津公会堂 ご担当者様', '施設あてメールの書き出し'],
  ['施設へ出店のお知らせ', 'オン', '決済が済んだ（支払が「済」になった）ときに施設へ送る'],
  ['施設へ終了のご報告', 'オン', '売上報告が届いたときに施設へ送る（売上の数字は、出店者が同意したときだけ載せる）'],
  ['前日のお知らせ時刻', '18', '前日のこの時刻（時）に、出店者へ当日ガイドを送る'],
  ['自動通知', 'オン', '「オフ」にすると自動メールを止める（申込の記録は続ける）'],
  ['最後に確認した決済', '', '自動で入る（触らない）']
];

/* ================= 初期設定 ================= */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('出店者台帳')
    .addItem('最初の設定（シートと自動処理）', 'setup')
    .addItem('自分あてにテスト送信', 'testMail')
    .addItem('Stripeの鍵を確かめる', 'checkStripe')
    .addToUi();
}
function setup() {
  var ss = SpreadsheetApp.getActive();
  Object.keys(HEAD).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    if (sh.getLastRow() === 0) { sh.appendRow(HEAD[name]); sh.setFrozenRows(1); sh.getRange(1, 1, 1, HEAD[name].length).setFontWeight('bold').setBackground('#e3eeec'); }
  });
  var conf = ss.getSheetByName(SH.conf) || ss.insertSheet(SH.conf);
  if (conf.getLastRow() === 0) { conf.appendRow(['項目', '値', '説明']); conf.setFrozenRows(1); }
  CONF_DEFAULT.forEach(function (r) { if (conf.createTextFinder(r[0]).matchEntireCell(true).findNext() === null) conf.appendRow(r); });
  var v = ss.getSheetByName(SH.v), col = function (n) { return HEAD['出店者'].indexOf(n) + 1; };
  v.getRange(2, col('状態'), 500).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['申込受付', '確定', '出店済', 'キャンセル'], true).build());
  v.getRange(2, col('支払'), 500).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['', '済'], true).build());
  v.getRange(2, col('時間帯'), 500).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(Object.keys(SLOTS), true).build());
  v.getRange(1, col('出店日')).setNote('「2026/12/15」の形で。個別の決済リンクで払った方は、運営がこの行を手で足して「支払」を「済」にすると、施設と出店者に自動で連絡が行く');
  v.hideColumns(col('鍵')); v.hideColumns(col('通知済み'));
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(10).create();
  ss.toast('シートと自動処理（10分ごと）を準備しました。次に「デプロイ」でウェブアプリとして公開してください。');
}

/* ================= 共通 ================= */
function conf_(key) {
  var sh = SpreadsheetApp.getActive().getSheetByName(SH.conf); if (!sh) return '';
  var v = sh.getDataRange().getValues();
  for (var i = 1; i < v.length; i++) if (v[i][0] === key) return String(v[i][1]).trim();
  return '';
}
function setConf_(key, val) {
  var sh = SpreadsheetApp.getActive().getSheetByName(SH.conf), v = sh.getDataRange().getValues();
  for (var i = 1; i < v.length; i++) if (v[i][0] === key) { sh.getRange(i + 1, 2).setValue(val); return; }
}
function on_(key) { return conf_(key) !== 'オフ'; }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function fmt_(d, f) { return Utilities.formatDate(d, TZ, f || 'yyyy/MM/dd HH:mm'); }
function ymd_(x) {
  if (x instanceof Date) return fmt_(x, 'yyyy-MM-dd');
  var m = String(x || '').match(/(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/);
  return m ? m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : '';
}
function jpDay_(ymd) { if (!ymd) return '（日付未定）'; var p = ymd.split('-'), d = new Date(+p[0], +p[1] - 1, +p[2]); return (+p[1]) + '月' + (+p[2]) + '日（' + '日月火水木金土'.charAt(d.getDay()) + '）'; }
function slotOf_(s) { s = String(s || ''); if (/終日/.test(s)) return '終日'; if (/夜/.test(s)) return '夜の部'; if (/昼/.test(s)) return '昼の部'; return ''; }
function slotText_(slot) { var t = SLOTS[slot]; return t ? slot + ' ' + t[0].replace(/^0/, '') + '〜' + t[1] : '（時間帯未定）'; }
function vendors_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(SH.v), v = sh.getDataRange().getValues(), h = v[0], out = [];
  for (var i = 1; i < v.length; i++) {
    var o = { _row: i + 1 }; h.forEach(function (k, j) { o[k] = v[i][j]; });
    if (!o['受付番号'] && !o['屋号']) continue;
    try { o.sent = JSON.parse(o['通知済み'] || '{}'); } catch (e) { o.sent = {}; }
    o.ymd = ymd_(o['出店日']); o.slot = slotOf_(o['時間帯']);
    out.push(o);
  }
  return out;
}
function setCell_(row, name, val) { var sh = SpreadsheetApp.getActive().getSheetByName(SH.v), h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0], c = h.indexOf(name); if (c >= 0) sh.getRange(row, c + 1).setValue(val); }
function markSent_(o, key) { o.sent[key] = fmt_(new Date()); setCell_(o._row, '通知済み', JSON.stringify(o.sent)); }
function ensureKey_(o) {
  if (o['鍵']) return o['鍵'];
  var k = Utilities.getUuid().replace(/-/g, '').slice(0, 24); setCell_(o._row, '鍵', k); o['鍵'] = k;
  if (!o['受付番号']) { var no = 'K' + fmt_(new Date(), 'yyMMdd') + '-' + k.slice(0, 4).toUpperCase(); setCell_(o._row, '受付番号', no); o['受付番号'] = no; }
  return k;
}
function findByKey_(key) { if (!key) return null; var l = vendors_(); for (var i = 0; i < l.length; i++) if (String(l[i]['鍵']) === String(key)) return l[i]; return null; }
function guideUrl_(o) {
  return GUIDE + '?t=' + encodeURIComponent(ensureKey_(o)) + (o.ymd ? '&d=' + o.ymd : '') + (o.slot ? '&s=' + SLOT_CODE[o.slot] : '') + '&n=' + encodeURIComponent(String(o['屋号'] || ''));
}
function log_(o, kind, to, res) { SpreadsheetApp.getActive().getSheetByName(SH.log).appendRow([new Date(), o['受付番号'] || '', o['屋号'] || '', kind, to, res]); }
function vendorMail_(o, kind, subject, body) {
  var to = String(o['メール'] || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { log_(o, kind, '(宛先なし)', 'skip'); return; }
  var full = (o['屋号'] ? o['屋号'] + ' 様\n\n' : '') + body + '\n\n――――――――――\nBRIDGE CYCLE株式会社（旧大津公会堂 前庭 売り場レンタル）\n当日の連絡：公式LINE ' + LINE + '\nメール：' + OWNER;
  try { MailApp.sendEmail({ to: to, replyTo: OWNER, name: SENDER, subject: subject, body: full }); log_(o, kind, to, 'ok'); } catch (e) { log_(o, kind, to, 'NG ' + e); }
}
function facilityMail_(o, kind, subject, body) {
  var to = conf_('施設の通知先メール');
  if (!to) { log_(o, kind, '(施設の宛先が未設定)', 'skip'); return false; }
  var full = (conf_('施設の宛名') || '旧大津公会堂 ご担当者様') + '\n\nいつもお世話になっております。前庭の売り場レンタルを運営しているBRIDGE CYCLEです。\n\n' + body +
    '\n\n当日は当社スタッフが常駐しないため、出店者には設営前と撤収後に2階の事務所へお声がけするよう案内しています。お気づきの点がありましたら、このメールへの返信か下記までご連絡ください。\n\n――――――――――\nBRIDGE CYCLE株式会社\nメール：' + OWNER + '\n（このメールは出店の予約・報告にあわせて自動でお送りしています）';
  try { MailApp.sendEmail({ to: to, cc: OWNER, replyTo: OWNER, name: 'BRIDGE CYCLE株式会社', subject: subject, body: full }); log_(o, kind, to, 'ok'); return true; } catch (e) { log_(o, kind, to, 'NG ' + e); return false; }
}

/* ================= ウェブアプリ ================= */
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action === 'status') {
    var o = findByKey_(p.t); if (!o) return json_({ ok: false });
    return json_({ ok: true, shop: o['屋号'], date: o.ymd, slot: SLOT_CODE[o.slot] || '', style: /キッチンカー/.test(o['出店の形']) ? 'car' : 'tent', paid: o['支払'] === '済', state: o['状態'],
      photo: { setup: !!o.sent['photo:setup'], cleanup: !!o.sent['photo:cleanup'] }, reported: !!o.sent.report });
  }
  return json_({ ok: true });
}
function doPost(e) {
  var lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    var d = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (d._honey) return json_({ success: true });
    if (d.action === 'apply') return json_(apply_(d));
    if (d.action === 'photo') return json_(photo_(d));
    if (d.action === 'report') return json_(report_(d));
    return json_({ success: false, error: 'unknown_action' });
  } catch (err) {
    return json_({ success: false, error: String(err && err.message || err) });
  } finally { lock.releaseLock(); }
}

/* 申込：会場ページのフォームと同時に届く（許可証の画像は届かない。画像は従来どおり info@ へのメールで確認） */
function apply_(d) {
  var email = String(d.email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { success: false, error: 'invalid_email' };
  var no = String(d['受付番号'] || '').replace(/[^A-Za-z0-9\-]/g, '').slice(0, 20);
  if (no && vendors_().some(function (x) { return x['受付番号'] === no; })) return { success: true, no: no };   // 二重送信
  var key = Utilities.getUuid().replace(/-/g, '').slice(0, 24);
  if (!no) no = 'K' + fmt_(new Date(), 'yyMMdd') + '-' + key.slice(0, 4).toUpperCase();
  var sh = SpreadsheetApp.getActive().getSheetByName(SH.v);
  var vals = { '受付番号': no, '鍵': key, '申込日時': new Date(), '屋号': d['お名前・屋号'], 'メール': email, '電話': d['電話'], '出店日': ymd_(d['希望日']).replace(/-/g, '/'),
    '時間帯': slotOf_(d['希望区画']), '出店の形': d['出店形態'], '出店内容': d['出店内容'], '火気': d['火気の使用'], '営業許可': d['営業許可'], '状態': '申込受付', '通知済み': '{}',
    'メモ': [d['希望区画'], d['備考']].filter(String).join('／') };
  sh.appendRow(HEAD['出店者'].map(function (k) { return vals[k] || ''; }));
  return { success: true, no: no };
}

/* 写真（設営・撤収） */
function photo_(d) {
  var o = findByKey_(d.t); if (!o) return { success: false, error: 'unknown_key' };
  var kind = d.kind === 'cleanup' ? 'cleanup' : 'setup', label = kind === 'cleanup' ? '撤収完了' : '設営完了';
  var blobs = (Array.isArray(d.files) ? d.files : []).slice(0, 3).map(function (f, i) {
    return Utilities.newBlob(Utilities.base64Decode(String(f.data || '')), 'image/jpeg', (o.ymd || 'day') + '_' + kind + '_' + (i + 1) + '.jpg');
  });
  if (!blobs.length) return { success: false, error: 'no_file' };
  SpreadsheetApp.getActive().getSheetByName(SH.day).appendRow([new Date(), o['受付番号'], o['屋号'], o.ymd, label, blobs.length]);
  MailApp.sendEmail({ to: OWNER, name: 'BRIDGE CYCLE 出店者台帳', subject: '【旧大津公会堂 ' + label + 'の写真】' + o['屋号'] + '｜' + o.ymd.slice(5).replace('-', '/') + ' ' + o.slot + ' ' + fmt_(new Date(), 'HH:mm'),
    body: '屋号：' + o['屋号'] + '\n受付番号：' + o['受付番号'] + '\n出店日：' + jpDay_(o.ymd) + ' ' + slotText_(o.slot) + '\n報告：' + label + '（' + fmt_(new Date(), 'HH:mm') + '）\n枚数：' + blobs.length + '\n\n原状回復の確認をお願いします。', attachments: blobs });
  markSent_(o, 'photo:' + kind);
  return { success: true };
}

/* 売上報告 → 運営へ記録・通知、出店者へお礼、施設へ終了のご報告 */
function report_(d) {
  var o = findByKey_(d.t); if (!o) return { success: false, error: 'unknown_key' };
  var sales = Number(d.sales) || 0, people = Number(d.people) || 0, unit = people ? Math.round(sales / people) : '';
  var share = d.share === true || d.share === 'yes';
  SpreadsheetApp.getActive().getSheetByName(SH.rep).appendRow([new Date(), o['受付番号'], o['屋号'], o.ymd, o.slot, sales, people, unit, d.qty || '', d.peak || '', d.weather || '', d.who || '', d.sat || '', d.again || '', d.good || '', d.bad || '', share ? '同意' : 'しない']);
  MailApp.sendEmail({ to: OWNER, name: 'BRIDGE CYCLE 出店者台帳', subject: '【旧大津公会堂 売上報告】' + o['屋号'] + '｜' + o.ymd.slice(5).replace('-', '/') + ' ' + o.slot + '｜売上' + sales.toLocaleString('ja-JP') + '円・' + people + '人',
    body: ['屋号：' + o['屋号'], '出店日：' + jpDay_(o.ymd) + ' ' + slotText_(o.slot), '売上：' + sales + '円', '人数：' + people + '人', '客単価：' + (unit || '-') + '円', '販売数：' + (d.qty || '-'), '売れた時間：' + (d.peak || '-'),
      '天気：' + (d.weather || '-'), '客層：' + (d.who || '-'), '満足度：' + (d.sat || '-'), 'また出たいか：' + (d.again || '-'), 'よかったこと：' + (d.good || '-'), '困ったこと：' + (d.bad || '-'), '施設への売上の共有：' + (share ? '同意' : 'しない')].join('\n') });
  if (!o.sent.report) {
    vendorMail_(o, '報告お礼', '【旧大津公会堂】売上報告を受け取りました。おつかれさまでした',
      jpDay_(o.ymd) + 'の出店、おつかれさまでした。売上報告を受け取りました。\n売上 ' + sales.toLocaleString('ja-JP') + '円・お客さん ' + people + '人' + (unit ? '（客単価 ' + unit.toLocaleString('ja-JP') + '円）' : '') +
      '\n\nまたのご出店をお待ちしています。空いている日は会場ページで確認できます。\n' + LP + '#calendar');
    if (on_('施設へ終了のご報告') && !o.sent.facilityDone) {
      var photos = (o.sent['photo:setup'] ? '設営 ' + o.sent['photo:setup'].slice(11) : '設営 未受領') + '／' + (o.sent['photo:cleanup'] ? '撤収 ' + o.sent['photo:cleanup'].slice(11) : '撤収 未受領');
      var body = '前庭の出店が終わりましたので、ご報告します。\n\n■ 出店日：' + jpDay_(o.ymd) + ' ' + slotText_(o.slot) + '\n■ 出店者：' + o['屋号'] + '\n■ 出店内容：' + (o['出店内容'] || '-') +
        '\n■ 写真による確認：' + photos + '（原状回復の確認に使っています）' +
        (share ? '\n■ 売上・来客：売上 ' + sales.toLocaleString('ja-JP') + '円／お客さん ' + people + '人' + (d.peak ? '／いちばん売れた時間 ' + d.peak : '') + '（出店者の同意を得て共有しています）' : '');
      if (facilityMail_(o, '施設へ終了報告', '【前庭出店 終了のご報告】' + o.ymd.slice(5).replace('-', '/') + ' ' + o.slot + '　' + o['屋号'], body)) markSent_(o, 'facilityDone');
    }
    markSent_(o, 'report');
    setCell_(o._row, '状態', '出店済');
  }
  return { success: true };
}

/* ================= 10分ごとの処理 ================= */
function tick() {
  var lock = LockService.getScriptLock(); if (!lock.tryLock(5000)) return;
  try {
    syncPayments_();
    if (!on_('自動通知')) return;
    var now = new Date(), eveHour = Number(conf_('前日のお知らせ時刻')) || 18;
    vendors_().forEach(function (o) {
      if (o['支払'] !== '済' || o['状態'] === 'キャンセル') return;
      ensureKey_(o);
      // 支払が済んだら：施設へ出店のお知らせ・出店者へ予約確定
      if (!o.sent.confirmed) { confirmed_(o); }
      if (!o.ymd || !SLOTS[o.slot]) return;
      var p = o.ymd.split('-'), t = SLOTS[o.slot], start = new Date(+p[0], +p[1] - 1, +p[2], +t[0].slice(0, 2), 0), end = new Date(+p[0], +p[1] - 1, +p[2], +t[1].slice(0, 2), 0);
      var eve = new Date(+p[0], +p[1] - 1, +p[2] - 1, eveHour, 0);
      if (now >= eve && now < start && !o.sent.eve) {
        vendorMail_(o, '前日', '【旧大津公会堂】明日 ' + jpDay_(o.ymd) + ' は出店日です',
          '明日は出店日です。\n■ 時間：' + slotText_(o.slot) + '\n  準備（設営）と片付け（撤収・清掃・原状回復）も、この時間の中で完了してください。\n■ 着いたら：まず建物2階の施設事務所へお声がけ\n■ 設営後・撤収後：区画の写真を送る\n\n' +
          '■ 当日ガイド（時刻に合わせて、次にやることを表示します）\n' + guideUrl_(o) + '\n\n■ 雨・荒天のとき\n当日朝6時に大津市に警報が出ていれば中止です。中止の連絡は7時までにLINEかメールでお送りします。');
        markSent_(o, 'eve');
      }
      // 報告がまだのとき（終了の3時間後に1回だけ）
      if (now >= new Date(end.getTime() + 3 * 3600000) && !o.sent.report && !o.sent.remind) {
        vendorMail_(o, '報告のお願い', '【旧大津公会堂】売上の報告をお願いします', jpDay_(o.ymd) + 'の出店、おつかれさまでした。\n売上・人数の報告がまだ届いていません。当日ガイドの6番から、2分ほどで送れます。\n' + guideUrl_(o));
        markSent_(o, 'remind');
      }
    });
  } finally { lock.releaseLock(); }
}

function confirmed_(o) {
  var amount = Number(o['金額'] || 0);
  vendorMail_(o, '予約確定', '【旧大津公会堂】ご予約が確定しました（' + jpDay_(o.ymd) + ' ' + (o.slot || '') + '）',
    (amount ? '出店料 ' + amount.toLocaleString('ja-JP') + '円のお支払いを確認しました。' : 'お支払いを確認しました。') + 'ご予約が確定しました。ありがとうございます。\n\n■ 出店日：' + jpDay_(o.ymd) + '\n■ 時間：' + slotText_(o.slot) +
    '\n  準備（設営）と片付け（撤収・清掃・原状回復）も、この時間の中で完了してください。時間外に什器・荷物を残すことはできません。\n\n' +
    '■ 当日ガイド（あなた専用のリンクです）\n' + guideUrl_(o) + '\n当日は時刻に合わせて「いまやること」を表示します。写真の報告・売上の報告もここから送れます。\n\n' +
    '■ 当日のお願い（2つ）\n1. 設営を始める前と、撤収を終えたあとに、建物2階の施設事務所へお声がけください\n2. 設営後と撤収後に、区画の写真を送ってください（当日ガイドから送れます）\n\n電気を使う機器があれば、機器と消費電力（W数）をLINEでお知らせください。');
  markSent_(o, 'confirmed');
  if (on_('施設へ出店のお知らせ') && !o.sent.facilityBooked) {
    var body = '前庭への出店の予約が確定しましたので、お知らせします。\n\n■ 出店日：' + jpDay_(o.ymd) + ' ' + slotText_(o.slot) + '\n  （準備から片付けまで、この時間の中で行います）\n■ 出店者：' + o['屋号'] +
      '\n■ 出店内容：' + (o['出店内容'] || '-') + '\n■ 出店の形：' + (o['出店の形'] || '-') + '\n■ 火気：' + (o['火気'] || '-');
    if (facilityMail_(o, '施設へ出店のお知らせ', '【前庭出店のお知らせ】' + (o.ymd ? o.ymd.slice(5).replace('-', '/') : '') + ' ' + (o.slot || '') + '　' + o['屋号'], body)) markSent_(o, 'facilityBooked');
  }
  if (o['状態'] === '申込受付' || !o['状態']) setCell_(o._row, '状態', '確定');
}

/* Stripeで完了した決済を拾い、台帳の行と突き合わせる（読み取りだけ。お金は動かない） */
function syncPayments_() {
  var key = PropertiesService.getScriptProperties().getProperty('STRIPE_SECRET_KEY'); if (!key) return;
  var links = linkIds_(key);
  var since = Number(conf_('最後に確認した決済')) || Math.floor(Date.now() / 1000) - 86400;
  var res = UrlFetchApp.fetch('https://api.stripe.com/v1/checkout/sessions?limit=100&status=complete&created[gt]=' + since, { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) { console.log('Stripe：' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 200)); return; }
  var list = (JSON.parse(res.getContentText() || '{}').data || []).sort(function (a, b) { return a.created - b.created; });
  var max = since, rows = vendors_();
  list.forEach(function (s) {
    if (s.created <= since) return;
    max = Math.max(max, s.created);
    if (s.payment_status !== 'paid') return;
    var ref = String(s.client_reference_id || ''), no = (ref.match(/^K\d{6}-[A-Z0-9]{4}/) || [''])[0];
    if (links.indexOf(s.payment_link) < 0 && !no) return;           // 公会堂の支払いではない（南草津など）
    if (rows.some(function (o) { return o['決済ID'] === s.id; })) return;
    var email = String((s.customer_details && s.customer_details.email) || '').toLowerCase();
    var o = no ? rows.filter(function (x) { return x['受付番号'] === no; })[0] : null;
    if (!o) o = rows.filter(function (x) { return x['支払'] !== '済' && x['状態'] === '申込受付' && String(x['メール']).toLowerCase() === email; }).pop();
    if (o) {
      setCell_(o._row, '支払', '済'); setCell_(o._row, '金額', s.amount_total); setCell_(o._row, '決済ID', s.id);
    } else {
      MailApp.sendEmail({ to: OWNER, name: 'BRIDGE CYCLE 出店者台帳', subject: '【旧大津公会堂 要確認】台帳にない決済がありました ' + Number(s.amount_total || 0) + '円',
        body: '会場ページの支払リンクで決済がありましたが、台帳の申込と結びつけられませんでした。\n\n金額：' + s.amount_total + '円\nメール：' + email + '\n名前：' + ((s.customer_details && s.customer_details.name) || '') + '\n決済ID：' + s.id +
          '\n\n台帳の「出店者」シートに行を足し（または該当の行を探し）、出店日・時間帯・屋号・メールを入れて「支払」を「済」にしてください。施設へのお知らせと出店者への予約確定メールが自動で送られます。\n台帳：' + SpreadsheetApp.getActive().getUrl() });
    }
  });
  if (max > since) setConf_('最後に確認した決済', String(max));
}
function linkIds_(key) {
  var cache = CacheService.getScriptCache(), c = cache.get('plinks'); if (c) return JSON.parse(c);
  var ids = [], after = '';
  for (var i = 0; i < 5; i++) {
    var r = UrlFetchApp.fetch('https://api.stripe.com/v1/payment_links?limit=100' + (after ? '&starting_after=' + after : ''), { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) break;
    var j = JSON.parse(r.getContentText() || '{}');
    (j.data || []).forEach(function (l) { if (PAY_LINK_URLS.indexOf(String(l.url).split('?')[0]) >= 0) ids.push(l.id); });
    if (!j.has_more || !j.data.length) break; after = j.data[j.data.length - 1].id;
  }
  cache.put('plinks', JSON.stringify(ids), 21600);
  return ids;
}

/* ================= 確認用 ================= */
function testMail() {
  var me = Session.getActiveUser().getEmail() || OWNER;
  MailApp.sendEmail({ to: me, name: SENDER, subject: '【テスト】旧大津公会堂 出店者台帳からのメール', body: 'これはテスト送信です。\n施設の通知先：' + (conf_('施設の通知先メール') || '（未設定）') + '\n当日ガイド：' + GUIDE });
  SpreadsheetApp.getActive().toast(me + ' にテストメールを送りました。');
}
/** Stripeの鍵で、決済と支払リンクの読み取りができるかを確かめる（お金は動かない）。結果は実行ログとトーストに出る */
function checkStripe() {
  var key = PropertiesService.getScriptProperties().getProperty('STRIPE_SECRET_KEY') || '';
  var r = UrlFetchApp.fetch('https://api.stripe.com/v1/checkout/sessions?limit=1', { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
  CacheService.getScriptCache().remove('plinks');
  var ids = r.getResponseCode() === 200 ? linkIds_(key) : [];
  var msg = '決済の読み取り：' + (r.getResponseCode() === 200 ? 'OK' : 'NG ' + r.getResponseCode()) + '／会場の支払リンク：' + ids.length + ' / ' + PAY_LINK_URLS.length + ' 本を確認';
  console.log(msg); try { SpreadsheetApp.getActive().toast(msg); } catch (e) {}
}
