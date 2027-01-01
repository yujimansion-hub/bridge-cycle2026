/**
 * 旧大津公会堂 前庭 出店者台帳（Googleスプレッドシート ＋ Apps Script）
 * 版：v3（2027-01-01） BRIDGE CYCLE株式会社
 *   v3：申込の自動返信を台帳から送る（台帳に届かなかった申込は、申込メールから拾い直す）／出店者あてのメールも再送する／
 *       前日に彦根地方気象台の予報を調べて、出店できる見込みかを知らせる／当日朝6時の警報を確かめる／「承認」で支払いリンクを送る
 *   v2：施設への報告に、出店者の連絡先・許可証の写し・最新の一覧表（xlsx）を付ける／取りやめも自動で知らせる／
 *       送信に失敗したら再送する／運営が来場者数・売上を手で入れても終了のご報告が出る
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
 *  ・施設に知らせたあとで「キャンセル」にすると、施設へ「取りやめ」を送る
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
  '出店者': ['受付番号', '鍵', '申込日時', '屋号', 'メール', '電話', '出店日', '時間帯', '出店の形', '出店内容', '火気', '営業許可', '車両の全長(m)', '車両の全幅(m)', '賠償責任保険', '食品衛生責任者', '備考', '状態', '支払', '金額', '来場者数', '売上', '売上の共有', '決済ID', '通知済み', 'メモ'],
  '当日記録': ['日時', '受付番号', '屋号', '出店日', '種類', '枚数'],
  '売上報告': ['日時', '受付番号', '屋号', '出店日', '時間帯', '売上', '人数', '客単価', '販売数', '売れた時間', '天気', '客層', '満足度', 'また出たいか', 'よかったこと', '困ったこと', '施設への共有'],
  '通知記録': ['日時', '受付番号', '屋号', '種類', '宛先', '結果']
};
var CONF_DEFAULT = [
  ['施設の通知先メール', '', '旧大津公会堂（施設事務所）のメールアドレス。複数はカンマ区切り。空のあいだは施設へは送らない'],
  ['施設の宛名', '旧大津公会堂 ご担当者様', '施設あてメールの書き出し'],
  ['施設へ出店のお知らせ', 'オン', '決済が済んだ（支払が「済」になった）ときに施設へ送る'],
  ['施設へ取りやめのお知らせ', 'オン', '施設に知らせた出店を「キャンセル」にしたときに送る'],
  ['施設へ許可証と一覧表を添付', 'オン', '許可証の写し（申込メールから探す）と、最新の申込一覧・出店実績（xlsx）を付ける'],
  ['施設へ終了のご報告', 'オン', '売上報告が届いたときに施設へ送る（売上の数字は、出店者が同意したときだけ載せる）'],
  ['前日のお知らせ時刻', '18', '前日のこの時刻（時）に、出店者へ天気の見込みと当日ガイドを送る（気象台の予報は17時ごろに新しくなる）'],
  ['当日朝の警報で中止を自動連絡', 'オフ', '「オン」にすると、当日朝6時に大津市へ警報が出ているとき、出店者と施設へ中止を自動で知らせる（規約 第14条）。「オフ」なら運営に知らせるだけ'],
  ['自動通知', 'オン', '「オフ」にすると自動メールを止める（申込の記録は続ける）'],
  ['最後に確認した決済', '', '決済を見はじめる時刻。最初の設定で自動で入る（触らない）']
];

/* これまでの出店（一覧表・実績に載せる分）。個人情報なので公開リポジトリには入れない。「貼り付け用」の Code.gs にだけ入っている */
var PAST = [];

/* ================= 初期設定 ================= */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('出店者台帳')
    .addItem('最初の設定（シートと自動処理）', 'setup')
    .addItem('施設あてメールの見本を自分に送る', 'previewFacility')
    .addItem('前日の天気メールの見本を自分に送る', 'previewWeather')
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
  v.getRange(2, col('状態'), 500).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['申込受付', '承認', '確定', '出店済', 'キャンセル', '荒天中止'], true).build());
  v.getRange(2, col('支払'), 500).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['', '済'], true).build());
  v.getRange(2, col('時間帯'), 500).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(Object.keys(SLOTS), true).build());
  v.getRange(1, col('出店日')).setNote('「2026/12/15」の形で。個別の決済リンクで払った方は、運営がこの行を手で足して「支払」を「済」にすると、施設と出店者に自動で連絡が行く');
  v.hideColumns(col('鍵')); v.hideColumns(col('通知済み'));
  v.getRange(2, col('売上の共有'), 500).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['同意', 'しない', '報告済み'], true).build());
  v.getRange(1, col('来場者数')).setNote('当日ガイドの売上報告が届くと自動で入る。LINEやメールで聞いた場合は、運営が来場者数・売上・売上の共有を入れると、施設へ終了のご報告が出る');
  v.getRange(1, col('状態')).setNote('承認：キッチンカー・火気の申込を「承認」にすると、出店者へ支払いリンクを送る\nキャンセル：施設へ取りやめを知らせる\n荒天中止：出店者と施設へ中止を知らせる（返金の手続きはStripeで運営が行う）');
  v.getRange(1, col('備考')).setNote('施設へ送る一覧表に載る');
  v.getRange(1, col('メモ')).setNote('社内用。施設へは送らない');
  if (v.getLastRow() === 1) PAST.forEach(function (o) { v.appendRow(HEAD['出店者'].map(function (k) { return o[k] === undefined ? '' : k === '電話' ? tel_(o[k]) : o[k]; })); });
  if (!conf_('最後に確認した決済')) setConf_('最後に確認した決済', String(Math.floor(Date.now() / 1000)));
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(5).create();
  ss.toast('シートと自動処理（5分ごと）を準備しました。次に「デプロイ」でウェブアプリとして公開してください。');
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
function vendorMail_(o, kind, subject, body, sampleTo) {
  var to = sampleTo || String(o['メール'] || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { log_(o, kind, '(宛先なし)', 'skip'); return false; }
  var full = (o['屋号'] ? o['屋号'] + ' 様\n\n' : '') + body + '\n\n――――――――――\nBRIDGE CYCLE株式会社（旧大津公会堂 前庭 売り場レンタル）\n当日の連絡：公式LINE ' + LINE + '\nメール：' + OWNER;
  try { MailApp.sendEmail({ to: to, replyTo: OWNER, name: SENDER, subject: (sampleTo ? '【見本】' : '') + subject, body: full }); if (!sampleTo) log_(o, kind, to, 'ok'); return true; } catch (e) { log_(o, kind, to, 'NG ' + e); return false; }
}
/* 出店者へ1回だけ送る。失敗したら次の回に再送し、3回続けて失敗したら運営へ知らせる */
function vendorOnce_(o, key, kind, subject, body) {
  if (o.sent[key]) return true;
  var n = Number(o.sent[key + ':ng'] || 0); if (n >= 3) return false;
  if (vendorMail_(o, kind, subject, body)) { markSent_(o, key); return true; }
  o.sent[key + ':ng'] = n + 1; setCell_(o._row, '通知済み', JSON.stringify(o.sent));
  if (n + 1 >= 3) ownerAlert_('出店者へのメールを送れませんでした', o, '「' + kind + '」を3回試しましたが送れませんでした。台帳のメールアドレス（' + (o['メール'] || '空') + '）を確かめ、お手数ですがLINEか電話でご連絡ください。');
  return false;
}
/* 施設あて。to を渡すと見本として運営だけに送る */
function facilityMail_(o, kind, subject, body, files, sampleTo) {
  var to = sampleTo || conf_('施設の通知先メール');
  if (!to) return false;
  var full = (conf_('施設の宛名') || '旧大津公会堂 ご担当者様') + '\n\nいつもお世話になっております。前庭の売り場レンタルを運営しているBRIDGE CYCLEです。\n\n' + body +
    '\n\nお気づきの点がありましたら、このメールへの返信でご連絡ください。\n\n――――――――――\nBRIDGE CYCLE株式会社 中村裕二\nメール：' + OWNER + '\n（このメールは出店の予約・報告にあわせて自動でお送りしています）';
  var m = { to: to, replyTo: OWNER, name: 'BRIDGE CYCLE株式会社', subject: (sampleTo ? '【見本】' : '') + subject, body: full };
  if (!sampleTo) m.cc = OWNER;
  if (files && files.length) m.attachments = files;
  try { MailApp.sendEmail(m); if (!sampleTo) log_(o, kind, to, 'ok'); return true; } catch (e) { log_(o, kind, to, 'NG ' + e); return false; }
}
/* 施設へ1回だけ送る。失敗したら次の回に再送し、3回続けて失敗したら運営へ知らせる */
function facilityOnce_(o, key, kind, subject, body, files) {
  if (o.sent[key] || !conf_('施設の通知先メール')) return;
  var n = Number(o.sent[key + ':ng'] || 0); if (n >= 3) return;
  if (facilityMail_(o, kind, subject, body, files)) { markSent_(o, key); return; }
  o.sent[key + ':ng'] = n + 1; setCell_(o._row, '通知済み', JSON.stringify(o.sent));
  if (n + 1 >= 3) ownerAlert_('施設へのメールを送れませんでした', o, kind + 'を3回試しましたが送れませんでした。「設定」の施設の通知先メールを確かめ、お手数ですが施設へ直接ご連絡ください。');
}
function ownerAlert_(title, o, text) {
  MailApp.sendEmail({ to: OWNER, name: 'BRIDGE CYCLE 出店者台帳', subject: '【旧大津公会堂 要確認】' + title + '｜' + (o['屋号'] || ''), body: text + '\n\n屋号：' + (o['屋号'] || '') + '\n受付番号：' + (o['受付番号'] || '') + '\n出店日：' + jpDay_(o.ymd) + ' ' + slotText_(o.slot) + '\n台帳：' + SpreadsheetApp.getActive().getUrl() });
}
function short_(o) { return (o.ymd ? (+o.ymd.slice(5, 7)) + '/' + (+o.ymd.slice(8)) : '') + ' ' + (o.slot || '') + '　' + o['屋号']; }

/* 施設へ：出店のお知らせ */
function bookedBody_(o, permits, list) {
  var car = o['車両の全長(m)'] ? '（全長' + o['車両の全長(m)'] + 'm × 全幅' + (o['車両の全幅(m)'] || '-') + 'm）' : '';
  var at = []; if (permits) at.push('営業許可証の写し'); if (list) at.push('出店申込一覧・出店実績');
  return '前庭への出店の予約が確定しましたので、お知らせします。\n\n■ 出店日：' + jpDay_(o.ymd) + ' ' + slotText_(o.slot) + '\n  （準備から片付けまで、この時間の中で行います）\n■ 出店者：' + o['屋号'] +
    '\n  電話：' + (o['電話'] || '-') + (o['申込日時'] ? '／申込日：' + jpDay_(ymd_(o['申込日時'])) : '') + '\n■ 出店内容：' + (o['出店内容'] || '-') + '\n■ 出店の形：' + (o['出店の形'] || '-') + car + '\n■ 火気：' + (o['火気'] || '-') +
    '\n■ 営業許可：' + (o['営業許可'] || '-') + (o['賠償責任保険'] ? '\n■ 賠償責任保険：' + o['賠償責任保険'] : '') + (at.length ? '\n\n添付：' + at.join('、') : '') +
    '\n\n当日は当社スタッフが常駐しないため、出店者には設営前と撤収後に2階の事務所へお声がけするよう案内しています。';
}
/* 施設へ：終了のご報告 */
function doneBody_(o, list) {
  var share = shared_(o), num = function (x) { return Number(x || 0).toLocaleString('ja-JP'); };
  var ph = function (k, l) { return l + (o.sent['photo:' + k] ? ' ' + o.sent['photo:' + k].slice(11) + '受領' : ' 台帳では未受領'); };
  return '前庭の出店が終わりましたので、ご報告します。\n\n■ 出店日：' + jpDay_(o.ymd) + ' ' + slotText_(o.slot) + '\n■ 出店者：' + o['屋号'] + '\n■ 出店内容：' + (o['出店内容'] || '-') +
    (share ? '\n■ 来場者数：' + num(o['来場者数']) + '人\n■ 売上：' + num(o['売上']) + '円\n  （出店者の自己申告です。出店者の同意を得て共有しています）' : '\n■ 来場者数・売上：出店者の同意がないため、数字は控えます') +
    '\n■ 写真による確認：' + ph('setup', '設営') + '／' + ph('cleanup', '撤収') + (list ? '\n\n添付：出店申込一覧・出店実績（この出店を反映した最新版）' : '');
}
/* 「報告済み」は、台帳を始める前に運営が施設へ報告していた分 */
function shared_(o) { return o['売上の共有'] === '同意' || o['売上の共有'] === '報告済み'; }
/* 電話の先頭の0が消えないよう、文字として入れる */
function tel_(x) { x = String(x || '').trim(); return x ? "'" + x : ''; }
function attachOn_() { return on_('施設へ許可証と一覧表を添付'); }
function facilityBooked_(o) {
  if (o.sent.facilityBooked || !conf_('施設の通知先メール')) return;
  var ps = attachOn_() ? permits_(o) : [], li = attachOn_() ? listFile_() : null;
  facilityOnce_(o, 'facilityBooked', '施設へ出店のお知らせ', '【前庭出店のお知らせ】' + short_(o), bookedBody_(o, ps.length, li), ps.concat(li ? [li] : []));
  if (o.sent.facilityBooked && attachOn_() && !ps.length) ownerAlert_('許可証の写しを付けられませんでした', o, '施設へ出店のお知らせは送りましたが、営業許可証の画像が申込メールから見つかりませんでした。必要なら施設へ別にお送りください。');
}
function facilityDone_(o) {
  if (o.sent.facilityDone || !conf_('施設の通知先メール')) return;
  var li = attachOn_() ? listFile_() : null;
  facilityOnce_(o, 'facilityDone', '施設へ終了報告', '【前庭出店 終了のご報告】' + short_(o), doneBody_(o, li), li ? [li] : []);
}

/* 申込メール（件名に受付番号が入る）から、営業許可証の画像を取り出す。読むだけで、メールは変更しない */
function permits_(o) {
  var no = String(o['受付番号'] || ''); if (!/^K\d{6}-[A-Z0-9]{4}$/.test(no) || typeof Gmail === 'undefined') return [];
  try {
    var ids = (Gmail.Users.Messages.list('me', { q: 'subject:"' + no + '" has:attachment', maxResults: 5 }).messages || []), out = [], seen = {}, size = 0;
    ids.forEach(function (x) {
      var msg = Gmail.Users.Messages.get('me', x.id);
      var subj = ((msg.payload.headers || []).filter(function (h) { return h.name.toLowerCase() === 'subject'; })[0] || {}).value || '';
      if (subj.indexOf('出店申込') < 0 || subj.indexOf(no) < 0) return;
      (function walk(p) {
        (p.parts || []).forEach(walk);
        if (!p.filename || !/^(image\/|application\/pdf)/.test(p.mimeType) || !p.body || !p.body.attachmentId || seen[p.filename] || out.length >= 3) return;
        var d = Gmail.Users.Messages.Attachments.get('me', x.id, p.body.attachmentId).data;
        var bytes = typeof d === 'string' ? Utilities.base64DecodeWebSafe(d) : d;
        size += bytes.length; if (size > 12 * 1024 * 1024) return;
        seen[p.filename] = 1; out.push(Utilities.newBlob(bytes, p.mimeType, '営業許可証_' + (out.length + 1) + (/pdf/.test(p.mimeType) ? '.pdf' : /png/.test(p.mimeType) ? '.png' : '.jpg')));
      })(msg.payload);
    });
    return out;
  } catch (e) { console.log('許可証：' + e); return []; }
}

/* 出店申込一覧・出店実績を xlsx にする（これまで手で送っていた一覧表の代わり）。支払が済んだ出店だけを載せる */
function listRows_() {
  var l = vendors_().filter(function (o) { return o['支払'] === '済' && o.ymd; }).sort(function (a, b) { return a.ymd < b.ymd ? -1 : a.ymd > b.ymd ? 1 : 0; }), today = fmt_(new Date(), 'yyyy/M/d');
  var d = function (x) { return x ? x.replace(/-0?/g, '/') : ''; };
  var stamp = function (x) { return x instanceof Date ? fmt_(x, 'yyyy/M/d H:mm') : String(x || ''); };
  var A = [['旧大津公会堂 出店申込一覧（' + today + '更新）'], [], ['申込日時', 'お名前・屋号', 'メール', '電話', '出店日', '時間帯', '出店内容', '出店形態', '営業許可', '火気の使用', '賠償責任保険', '食品衛生責任者', '車両の全長(m)', '車両の全幅(m)', '備考']];
  l.forEach(function (o) { A.push([stamp(o['申込日時']), o['屋号'], o['メール'], String(o['電話'] || ''), d(o.ymd), slotText_(o.slot), o['出店内容'], o['出店の形'], o['営業許可'], o['火気'], o['賠償責任保険'], o['食品衛生責任者'], o['車両の全長(m)'], o['車両の全幅(m)'], o['備考']]); });
  var B = [['旧大津公会堂 前庭 出店実績（' + today + '時点）'], [], ['出店日', '曜日', '時間帯', '出店者', '出店形態', '実施状況', '来場者数（人）', '売上（円）', '備考']], n = 0, pp = 0, ss = 0;
  l.forEach(function (o) {
    var st = /キャンセル|荒天中止/.test(o['状態']) ? '中止' : o['状態'] === '出店済' ? '実施' : '予定', sh = shared_(o) && st === '実施', p = o.ymd.split('-');
    if (st === '実施') n++; if (sh) { pp += Number(o['来場者数'] || 0); ss += Number(o['売上'] || 0); }
    B.push([d(o.ymd), '日月火水木金土'.charAt(new Date(+p[0], +p[1] - 1, +p[2]).getDay()), o.slot, o['屋号'], /キッチンカー/.test(o['出店の形']) ? 'キッチンカー' : 'テント', st, sh ? Number(o['来場者数'] || 0) : '', sh ? Number(o['売上'] || 0) : '', st === '実施' && !sh ? '数字は非公開（出店者の同意なし）' : o['備考']]);
  });
  B.push([], ['実施回数', '', n], ['来場者数 計', '', pp], ['売上 計', '', ss], [], ['※ 来場者数・売上は出店者からの自己申告です。合計は、共有に同意のあった出店の分です。']);
  return [['出店申込一覧', A, [16, 28, 28, 15, 12, 20, 34, 16, 34, 26, 18, 16, 13, 13, 40]], ['出店実績', B, [13, 6, 11, 28, 14, 11, 14, 12, 40]]];
}
function listFile_() { try { return xlsx_('旧大津公会堂_出店申込一覧_' + fmt_(new Date(), 'yyyyMMdd') + '.xlsx', listRows_()); } catch (e) { console.log('一覧表：' + e); return null; } }
function xlsx_(name, sheets) {
  var esc = function (x) { return String(x).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
  var col = function (i) { return String.fromCharCode(65 + i); }, H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006/';
  var f = {}, ov = '', sl = '', rl = '';
  sheets.forEach(function (s, k) {
    var id = k + 1, rows = s[1].map(function (r, i) {
      return '<row r="' + (i + 1) + '">' + r.map(function (c, j) {
        if (c === '' || c === undefined || c === null) return '';
        var st = i === 0 ? 1 : i === 2 ? 2 : 3, ref = col(j) + (i + 1);
        return typeof c === 'number' ? '<c r="' + ref + '" s="4"><v>' + c + '</v></c>' : '<c r="' + ref + '" s="' + (r.length === 1 && i ? 0 : st) + '" t="inlineStr"><is><t xml:space="preserve">' + esc(c) + '</t></is></c>';
      }).join('') + '</row>';
    }).join('');
    f['xl/worksheets/sheet' + id + '.xml'] = H + '<worksheet xmlns="' + M + '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' + s[2].map(function (w, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'; }).join('') + '</cols><sheetData>' + rows + '</sheetData><pageSetup paperSize="9" orientation="landscape"/></worksheet>';
    ov += '<Override PartName="/xl/worksheets/sheet' + id + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
    sl += '<sheet name="' + esc(s[0]) + '" sheetId="' + id + '" r:id="rId' + id + '"/>'; rl += '<Relationship Id="rId' + id + '" Type="' + R + '/worksheet" Target="worksheets/sheet' + id + '.xml"/>';
  });
  f['[Content_Types].xml'] = H + '<Types xmlns="' + P + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + ov + '</Types>';
  f['_rels/.rels'] = H + '<Relationships xmlns="' + P + 'relationships"><Relationship Id="rId1" Type="' + R + '/officeDocument" Target="xl/workbook.xml"/></Relationships>';
  f['xl/workbook.xml'] = H + '<workbook xmlns="' + M + '" xmlns:r="' + R + '"><sheets>' + sl + '</sheets></workbook>';
  f['xl/_rels/workbook.xml.rels'] = H + '<Relationships xmlns="' + P + 'relationships">' + rl + '<Relationship Id="rId99" Type="' + R + '/styles" Target="styles.xml"/></Relationships>';
  f['xl/styles.xml'] = H + '<styleSheet xmlns="' + M + '"><fonts count="3"><font><sz val="11"/><name val="Yu Gothic"/></font><font><b/><sz val="14"/><name val="Yu Gothic"/></font><font><b/><sz val="11"/><name val="Yu Gothic"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE3EEEC"/></patternFill></fill></fills><borders count="2"><border/><border><left style="thin"><color rgb="FFBFC9C7"/></left><right style="thin"><color rgb="FFBFC9C7"/></right><top style="thin"><color rgb="FFBFC9C7"/></top><bottom style="thin"><color rgb="FFBFC9C7"/></bottom></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="5"><xf xfId="0"/><xf fontId="1" applyFont="1" xfId="0"/><xf fontId="2" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" xfId="0"><alignment vertical="center" wrapText="1"/></xf><xf borderId="1" applyBorder="1" xfId="0"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="3" borderId="1" applyNumberFormat="1" applyBorder="1" xfId="0"><alignment vertical="top"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  var z = Utilities.zip(Object.keys(f).map(function (k) { return Utilities.newBlob(f[k], 'application/xml', k); }), name);
  return z.setContentType('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').setName(name);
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
  var vals = { '受付番号': no, '鍵': key, '申込日時': new Date(), '屋号': d['お名前・屋号'], 'メール': email, '電話': tel_(d['電話']), '出店日': ymd_(d['希望日']).replace(/-/g, '/'),
    '時間帯': slotOf_(d['希望区画']), '出店の形': d['出店形態'], '出店内容': d['出店内容'], '火気': d['火気の使用'], '営業許可': d['営業許可'], '車両の全長(m)': d['車両の全長（縦・m）'], '車両の全幅(m)': d['車両の全幅（横・m）'], '賠償責任保険': d['賠償責任保険の確認'], '食品衛生責任者': d['食品衛生責任者の確認'], '備考': d['備考'], '状態': '申込受付', '通知済み': '{}',
    'メモ': [d['希望区画'], d['商品プラン']].filter(Boolean).join('／') };
  if (d['自動返信'] !== '台帳') vals['通知済み'] = JSON.stringify({ applied: '申込フォーム側で送信' });
  sh.appendRow(HEAD['出店者'].map(function (k) { return vals[k] || ''; }));
  var o = vendors_().filter(function (x) { return x['受付番号'] === no; })[0];
  if (o && on_('自動通知')) applied_(o);
  return { success: true, no: no };
}

/* ---- 申込の自動返信 ---- */
/* 申込の区画・プランから支払いリンクを決める。受付番号を付けるので、払うと自動で台帳に結びつく */
function pay_(o) {
  var m = String(o['メモ'] || ''), k = -1;
  if (/販売データパック/.test(m)) k = 4; else if (/販売実証パック/.test(m)) k = 5; else if (/レギュラー/.test(m)) k = -1;
  else if (/平日/.test(m)) k = o.slot === '終日' ? 2 : 0; else if (/土日/.test(m)) k = o.slot === '終日' ? 3 : 1;
  return k < 0 ? null : { url: PAY_LINK_URLS[k] + '?client_reference_id=' + encodeURIComponent(o['受付番号']), yen: [1500, 2500, 3000, 5000, 9800, 33000][k] };
}
function needsReview_(o) { return /キッチンカー/.test(o['出店の形']) || /使用する|ガス/.test(String(o['火気']).replace('使用しない', '')) || /レギュラー/.test(o['メモ']) || !pay_(o); }
function summary_(o) { return '■ 受付番号：' + o['受付番号'] + '\n■ 希望日：' + jpDay_(o.ymd) + ' ' + slotText_(o.slot) + '\n■ 出店の形：' + (o['出店の形'] || '-') + '\n■ 出店内容：' + (o['出店内容'] || '-'); }
function applied_(o) {
  if (o.sent.applied || o['状態'] !== '申込受付' || o['支払'] === '済') return;
  var p = pay_(o), rev = needsReview_(o);
  vendorOnce_(o, 'applied', '申込の自動返信', '【旧大津公会堂】お申し込みを受け付けました（' + jpDay_(o.ymd) + ' ' + (o.slot || '') + '）',
    'お申し込みありがとうございます。次の内容で受け付けました（このメールは自動返信です）。\n\n' + summary_(o) + '\n\n' +
    (rev ? '■ このあとの流れ\n車両の寸法・火気・空き状況を確認し、原則2営業日以内にご案内します。お受けできる場合は、お支払いリンクをメールでお送りします。\n※この時点では、予約はまだ確定していません。'
      : '■ お支払いで予約確定です\n送信後の画面でお支払いがまだの方は、こちらからお願いします。\n' + p.url + '\n出店料：' + p.yen.toLocaleString('ja-JP') + '円（税込）\n※予約はお支払いの完了順に確定します。すでにお支払いの方は、数分以内に「予約確定」のメールが届きます。') +
    '\n\n内容に誤りがあるときは、このメールへの返信でお知らせください。');
}
/* キッチンカー・火気の申込：運営が「承認」にしたら支払いリンクを送る */
function approved_(o) {
  if (o.sent.payLink || o['状態'] !== '承認') return;
  ensureKey_(o); var p = pay_(o);
  if (!p) { if (!o.sent.noPlan) { ownerAlert_('支払いリンクを決められません', o, '「承認」になりましたが、「メモ」から料金の区分（平日／土日など）を読み取れませんでした。支払いリンクを個別にお送りください。'); markSent_(o, 'noPlan'); } return; }
  vendorOnce_(o, 'payLink', '支払いのご案内', '【旧大津公会堂】出店をお受けできます。お支払いのご案内（' + jpDay_(o.ymd) + ' ' + (o.slot || '') + '）',
    'お申し込みの内容を確認しました。出店をお受けできます。\n\n' + summary_(o) + '\n\n■ お支払い\n' + p.url + '\n出店料：' + p.yen.toLocaleString('ja-JP') + '円（税込）\n\nお支払いの完了で予約が確定します。数分以内に「予約確定」のメールと当日ガイドをお送りします。');
}
function bytes_(d) { return typeof d === 'string' ? Utilities.base64DecodeWebSafe(d) : d; }
/* 申込メール（info@ から info@ に届く）を読み、台帳に届いていない申込を拾う。通信の途切れによる取りこぼし防止 */
function pickMissed_() {
  if (typeof Gmail === 'undefined') return;
  var props = PropertiesService.getScriptProperties(), seen = JSON.parse(props.getProperty('MAILSEEN') || '[]');
  var from = Math.max(Number(conf_('最後に確認した決済')) || 0, Math.floor(Date.now() / 1000) - 3 * 86400);
  (Gmail.Users.Messages.list('me', { q: 'from:' + OWNER + ' subject:出店申込 after:' + from, maxResults: 30 }).messages || []).forEach(function (x) {
    if (seen.indexOf(x.id) >= 0) return;
    var msg = Gmail.Users.Messages.get('me', x.id);
    if (Date.now() - Number(msg.internalDate) < 4 * 60000) return;      // ふつうの経路で届くのを少し待つ
    seen.push(x.id);
    var subj = ((msg.payload.headers || []).filter(function (h) { return h.name.toLowerCase() === 'subject'; })[0] || {}).value || '', no = (subj.match(/K\d{6}-[A-Z0-9]{4}/) || [''])[0];
    if (!no || subj.indexOf('旧大津公会堂 出店申込') < 0 || vendors_().some(function (o) { return o['受付番号'] === no; })) return;
    var text = ''; (function walk(p) { if (!text && p.mimeType === 'text/plain' && !p.filename && p.body && p.body.data) text = Utilities.newBlob(bytes_(p.body.data)).getDataAsString('UTF-8'); (p.parts || []).forEach(walk); })(msg.payload);
    var d = {}, last = ''; text.split(/\r?\n/).forEach(function (l) { var m = l.match(/^([^：\s]{1,20})：(.*)$/); if (m && !(m[1] in d)) { last = m[1]; d[last] = m[2].trim(); } else if (last === '備考' || last === '出店内容') d[last] += ' ' + l.trim(); });
    d['受付番号'] = no;
    var res = apply_(d);
    if (!res.success) ownerAlert_('台帳に入れられない申込があります', { '屋号': d['お名前・屋号'], '受付番号': no, ymd: ymd_(d['希望日']), slot: slotOf_(d['希望区画']) }, '申込メールは届いていますが、台帳に自動で入れられませんでした。内容を確かめて手で追加してください。');
  });
  props.setProperty('MAILSEEN', JSON.stringify(seen.slice(-120)));
}

/* ---- 天気（気象庁・彦根地方気象台の発表） ---- */
var WX = { forecast: 'https://www.jma.go.jp/bosai/forecast/data/forecast/250000.json', prob: 'https://www.jma.go.jp/bosai/probability/data/probability/r8/250000.json', warn: 'https://www.jma.go.jp/bosai/warning/data/r8/250000.json', warnTime: 'https://www.jma.go.jp/bosai/warning/data/r8/map_time.json',
  page: 'https://www.jma.go.jp/bosai/forecast/#area_type=offices&area_code=250000', warnPage: 'https://www.jma.go.jp/bosai/warning/#area_type=offices&area_code=250000', south: '250010', otsu: ['2520101', '2520102'] };
var WARN_NAME = { '10': '大雨注意報', '29': '土砂災害注意報', '19': '高潮注意報', '15': '強風注意報', '13': '風雪注意報', '12': '大雪注意報', '16': '波浪注意報', '14': '雷注意報', '17': '融雪注意報', '20': '濃霧注意報', '21': '乾燥注意報', '22': 'なだれ注意報', '23': '低温注意報', '24': '霜注意報', '25': '着氷注意報', '26': '着雪注意報',
  '03': '大雨警報', '09': '土砂災害警報', '08': '高潮警報', '05': '暴風警報', '02': '暴風雪警報', '06': '大雪警報', '07': '波浪警報', '43': '大雨危険警報', '49': '土砂災害危険警報', '48': '高潮危険警報', '33': '大雨特別警報', '39': '土砂災害特別警報', '38': '高潮特別警報', '35': '暴風特別警報', '32': '暴風雪特別警報', '36': '大雪特別警報', '37': '波浪特別警報' };
function getJson_(u) { var r = UrlFetchApp.fetch(u, { muteHttpExceptions: true }); if (r.getResponseCode() !== 200) throw new Error('HTTP ' + r.getResponseCode() + ' ' + u); return JSON.parse(r.getContentText('UTF-8')); }
function fresh_(iso, hours) { var t = new Date(iso).getTime(); if (!(t > Date.now() - hours * 3600000)) throw new Error('発表が古い ' + iso); }
/* 大津市に今出ている警報・注意報。配信が止まっているときは例外にして「なし」と取り違えない */
function otsuWarnings_() {
  fresh_(getJson_(WX.warnTime).latestControlDatetime, 48);
  var out = {}, hit = 0;
  getJson_(WX.warn).forEach(function (rep) {
    ((rep.warning || {}).class20Items || []).forEach(function (a) {
      if (WX.otsu.indexOf(a.areaCode) < 0) return; hit++;
      (a.kinds || []).forEach(function (k) { if (k.code && k.status !== '解除') out[k.code] = WARN_NAME[k.code] || '種類不明の警報・注意報（番号' + k.code + '）'; });
    });
  });
  if (!hit) throw new Error('大津市の欄が見つからない');
  var names = Object.keys(out).map(function (c) { return out[c]; }), bad = names.filter(function (n) { return !/注意報$/.test(n); });
  return { all: names, warning: bad };
}
/* 出店日の予報。level：ok／caution／risk／stop。取れないときは null */
function weather_(ymd, slot) {
  try {
    var day = function (h) { return new Date(ymd + 'T' + ('0' + h).slice(-2) + ':00:00+09:00').getTime(); };
    var s = day(+SLOTS[slot][0].slice(0, 2)), e = day(+SLOTS[slot][1].slice(0, 2)), f = getJson_(WX.forecast)[0]; fresh_(f.reportDatetime, 18);
    var area = function (ts, c) { return ts.areas.filter(function (a) { return (a.area ? a.area.code : a.code) === c; })[0]; }, w = { at: f.reportDatetime };
    var t0 = f.timeSeries[0], i = t0.timeDefines.map(function (x) { return x.slice(0, 10); }).indexOf(ymd); if (i < 0) throw new Error('予報の日付がない');
    var a0 = area(t0, WX.south); w.text = a0.weathers[i].replace(/[\s　]+/g, ' ').trim(); w.wind = a0.winds[i].replace(/[\s　]+/g, ' ').trim();
    var t1 = f.timeSeries[1], a1 = area(t1, WX.south); w.pops = [];
    t1.timeDefines.forEach(function (x, k) { var b = new Date(x).getTime(); if (x.slice(0, 10) === ymd && b < e && b + 6 * 3600000 > s && a1.pops[k] !== '') w.pops.push({ h: Number(x.slice(11, 13)), v: Number(a1.pops[k]) }); });
    var t2 = f.timeSeries[2], a2 = t2 && area(t2, '60216'); if (a2) t2.timeDefines.forEach(function (x, k) { if (x.slice(0, 13) === ymd + 'T09') w.max = a2.temps[k]; });
    w.high = []; w.mid = [];
    var pr = getJson_(WX.prob); fresh_(pr[0].reportDatetime, 18); var seen = false;
    pr.forEach(function (rep) { rep.timeSeries.forEach(function (ts) {
      var a = area(ts, WX.south); if (!a || !ts.timeDefineArray) return;
      ts.timeDefineArray.forEach(function (d, k) {
        var h = (d.duration.match(/PT(\d+)H/) || [])[1] || 24, b = new Date(d.dateTime).getTime(); if (!(b < e && b + h * 3600000 > day(6))) return; seen = true;
        a.properties.forEach(function (p) { var v = (p.probabilities || [])[k], n = p.type.replace('の警報級の可能性', ''); if (v === '高' && w.high.indexOf(n) < 0) w.high.push(n); if (v === '中' && w.mid.indexOf(n) < 0) w.mid.push(n); });
      });
    }); });
    if (!seen) throw new Error('警報級の可能性の時間帯がない');
    w.now = otsuWarnings_();
    var pop = Math.max.apply(null, [0].concat(w.pops.map(function (x) { return x.v; }))), strong = /強く/.test(w.wind.replace(/やや強く/g, ''));
    w.level = w.high.length ? 'stop' : (w.mid.length || w.now.warning.length || strong) ? 'risk' : (pop >= 50 || /やや強く/.test(w.wind) || /雪|雷/.test(w.text)) ? 'caution' : 'ok';
    return w;
  } catch (err) { console.log('天気：' + err); return null; }
}
var WX_HEAD = { ok: '出店できる見込みです', caution: '出店できる見込みです（雨・風への備えをお願いします）', risk: '天候により中止の可能性があります', stop: '中止になる可能性が高い見込みです' };
function eveMail_(o, w) {
  var subj = w ? '【旧大津公会堂】明日 ' + jpDay_(o.ymd) + ' は、' + WX_HEAD[w.level].replace(/（.*/, '') : '【旧大津公会堂】明日 ' + jpDay_(o.ymd) + ' は出店日です', b = '';
  if (w) {
    b = '明日の出店について、彦根地方気象台の発表をもとにお知らせします。\n\n◆ ' + WX_HEAD[w.level] + '\n\n■ 明日の予報（滋賀県南部・' + fmt_(new Date(w.at), 'M/d H:mm') + ' 発表）\n天気：' + w.text + '\n風：' + w.wind +
      (w.pops.length ? '\n降水確率：' + w.pops.map(function (x) { return x.h + '〜' + (x.h + 6) + '時 ' + x.v + '%'; }).join('／') : '') + (w.max ? '\n予想最高気温（大津）：' + w.max + '度' : '') +
      '\n警報級になる可能性：' + (w.high.length || w.mid.length ? [w.high.length ? '高い（' + w.high.join('・') + '）' : '', w.mid.length ? 'ある（' + w.mid.join('・') + '）' : ''].filter(String).join('、') : '高い・中程度の発表なし') + '\n大津市に今出ている警報・注意報：' + (w.now.all.join('、') || 'なし');
    if (/強く/.test(w.wind)) b += '\n\n風が強い予報です。テントの重石を増やし、のぼり・看板も固定してください。危険を感じたら無理に設営せず、LINEでご連絡ください。';
  } else b = '明日は出店日です。\n\n気象台の予報を自動で確かめられませんでした。お手数ですが、こちらで天気をご確認ください。\n' + WX.page;
  return { subject: subj, body: b + '\n\n■ 最終判断は当日の朝です\n当日朝6時の時点で大津市に警報が出ている場合や、安全な出店が難しいと運営が判断した場合は中止です。7時までにLINEかメールでご連絡します（全額返金または振替）。連絡がなければ実施します。' +
    '\n\n■ 出店時間：' + slotText_(o.slot) + '\n  準備（設営）と片付け（撤収・清掃・原状回復）も、この時間の中で完了してください。\n■ 着いたら：まず建物2階の施設事務所へお声がけ\n■ 設営後・撤収後：区画の写真を送る\n\n■ 当日ガイド（時刻に合わせて、次にやることを表示します）\n' + guideUrl_(o) + (w ? '\n\n出典：気象庁（彦根地方気象台）の発表をもとに、BRIDGE CYCLEが作成。最新の予報：' + WX.page : '') };
}
/* 荒天中止：出店者と施設へ知らせる */
function stormStop_(o) {
  vendorOnce_(o, 'storm', '荒天中止', '【重要・旧大津公会堂】' + jpDay_(o.ymd) + ' の出店は中止です', '天候のため、' + jpDay_(o.ymd) + ' ' + slotText_(o.slot) + ' の出店は中止とします。会場へはお越しにならないようお願いします。' + (o.sent.warnText ? '\n\n大津市に出ている警報：' + o.sent.warnText : '') +
    '\n\n出店料は「全額返金」か「別の日への振替」をお選びいただけます。手数料は当社が負担します。どちらをご希望か、このメールへの返信かLINEでお知らせください。');
  if (o.sent.facilityBooked && on_('施設へ取りやめのお知らせ')) facilityOnce_(o, 'facilityCancel', '施設へ荒天中止', '【前庭出店 荒天中止のお知らせ】' + short_(o), '天候のため、次の出店を中止しました。\n\n■ 出店日：' + jpDay_(o.ymd) + ' ' + slotText_(o.slot) + '\n■ 出店者：' + o['屋号'], []);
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
    markSent_(o, 'report');
    var put = { '状態': '出店済', '来場者数': people, '売上': sales, '売上の共有': share ? '同意' : 'しない' };
    Object.keys(put).forEach(function (k) { o[k] = put[k]; setCell_(o._row, k, put[k]); });
    if (on_('自動通知') && on_('施設へ終了のご報告')) facilityDone_(o);
  }
  return { success: true };
}

/* ================= 5分ごとの処理 ================= */
function tick() {
  var lock = LockService.getScriptLock(); if (!lock.tryLock(5000)) return;
  try {
    try { pickMissed_(); } catch (e) { console.log('申込メール：' + e); }
    syncPayments_();
    if (!on_('自動通知')) return;
    var now = new Date(), eveHour = Number(conf_('前日のお知らせ時刻')) || 18;
    vendors_().forEach(function (o) {
      if (o['支払'] !== '済') { applied_(o); approved_(o); return; }
      var today = fmt_(now, 'yyyy-MM-dd');
      if (o['状態'] === 'キャンセル') {
        if (o.sent.facilityBooked && !o.sent.facilityDone && o.ymd >= today && on_('施設へ取りやめのお知らせ'))
          facilityOnce_(o, 'facilityCancel', '施設へ取りやめ', '【前庭出店 取りやめのお知らせ】' + short_(o), '先にお知らせした前庭の出店は、取りやめになりました。\n\n■ 出店日：' + jpDay_(o.ymd) + ' ' + slotText_(o.slot) + '\n■ 出店者：' + o['屋号'], []);
        return;
      }
      // 出店日か時間帯が読めないときは、まちがった連絡をしないよう止めて運営に知らせる
      if (!o.ymd || !SLOTS[o.slot]) { if (!o.sent.badDate) { ownerAlert_('出店日か時間帯が空です', o, '支払は済んでいますが、出店日か時間帯が読み取れないため、出店者と施設への連絡を止めています。台帳に入れると5分以内に送られます。'); markSent_(o, 'badDate'); } return; }
      ensureKey_(o);
      if (o['状態'] === '荒天中止') { if (o.ymd >= today) stormStop_(o); return; }
      // 支払が済んだら：施設へ出店のお知らせ・出店者へ予約確定
      confirmed_(o);
      if (o.ymd >= today && on_('施設へ出店のお知らせ')) facilityBooked_(o);
      var p = o.ymd.split('-'), t = SLOTS[o.slot], start = new Date(+p[0], +p[1] - 1, +p[2], +t[0].slice(0, 2), 0), end = new Date(+p[0], +p[1] - 1, +p[2], +t[1].slice(0, 2), 0);
      var eve = new Date(+p[0], +p[1] - 1, +p[2] - 1, eveHour, 0);
      // 前日：気象台の予報を調べて知らせる。取れないときは40分まで待って取り直す
      if (now >= eve && now < start && !o.sent.eve) {
        var w = fmt_(now, 'yyyy-MM-dd') < o.ymd ? weather_(o.ymd, o.slot) : null;
        if (w || now >= new Date(eve.getTime() + 40 * 60000)) {
          var m = eveMail_(o, w); vendorOnce_(o, 'eve', '前日', m.subject, m.body);
          if (o.sent.eve && (!w || w.level === 'risk' || w.level === 'stop')) ownerAlert_(w ? '明日の出店：' + WX_HEAD[w.level] : '明日の予報を取れませんでした', o, '出店者へ次の内容を送りました。中止にするときは、台帳の「状態」を「荒天中止」にすると、出店者と施設へ知らせます。\n\n' + m.body);
        }
      }
      // 当日朝6時：大津市の警報を確かめる（規約 第14条）
      var six = new Date(+p[0], +p[1] - 1, +p[2], 6, 0);
      if (now >= six && now < new Date(six.getTime() + 3600000) && !o.sent.morning) {
        var wn = null; try { wn = otsuWarnings_(); } catch (e) { console.log('警報：' + e); }
        if (wn && wn.warning.length) {
          o.sent.warnText = wn.warning.join('、'); markSent_(o, 'morning');
          if (conf_('当日朝の警報で中止を自動連絡') === 'オン') { o['状態'] = '荒天中止'; setCell_(o._row, '状態', '荒天中止'); stormStop_(o); ownerAlert_('警報のため中止を連絡しました', o, '大津市に' + o.sent.warnText + 'が出ているため、規約第14条により中止を出店者と施設へ知らせました。返金か振替の希望を確かめ、返金はStripeで行ってください。'); return; }
          ownerAlert_('【至急】今朝6時、大津市に警報が出ています', o, '大津市に' + o.sent.warnText + 'が出ています。規約第14条では中止です。7時までに、台帳の「状態」を「荒天中止」にしてください。出店者と施設へ中止を知らせます。');
        } else if (wn) markSent_(o, 'morning');
        else if (now >= new Date(six.getTime() + 20 * 60000)) { ownerAlert_('【至急】今朝の警報を確かめられませんでした', o, '自動で警報を確認できませんでした。こちらでご確認ください。中止にするときは「状態」を「荒天中止」にしてください。\n' + WX.warnPage); markSent_(o, 'morning'); }
      }
      // 報告がまだのとき（終了の3時間後に1回だけ）
      if (now >= new Date(end.getTime() + 3 * 3600000) && !o.sent.report && !o.sent.remind) {
        vendorOnce_(o, 'remind', '報告のお願い', '【旧大津公会堂】売上の報告をお願いします', jpDay_(o.ymd) + 'の出店、おつかれさまでした。\n売上・人数の報告がまだ届いていません。当日ガイドの6番から、2分ほどで送れます。\n' + guideUrl_(o));
      }
      // 運営が来場者数・売上を台帳に手で入れたとき（LINEやメールで聞いた場合）も、終了のご報告を出す
      if (now >= end && o['売上'] !== '' && o['来場者数'] !== '' && o['売上の共有']) {
        if (o['状態'] !== '出店済') { o['状態'] = '出店済'; setCell_(o._row, '状態', '出店済'); }
        if (!o.sent.report) markSent_(o, 'report');
        if (on_('施設へ終了のご報告')) facilityDone_(o);
      } else if (now >= new Date(end.getTime() + 24 * 3600000) && !o.sent.report && !o.sent.noReport) {
        ownerAlert_('売上報告がまだ届いていません', o, '出店の翌日になりましたが、売上報告が届いていないため、施設への終了のご報告も止まっています。出店者に確かめて、台帳の「来場者数」「売上」「売上の共有」を入れると、施設へ自動で送られます。');
        markSent_(o, 'noReport');
      }
    });
  } finally { lock.releaseLock(); }
}

function confirmed_(o) {
  var amount = Number(o['金額'] || 0);
  if (!vendorOnce_(o, 'confirmed', '予約確定', '【旧大津公会堂】ご予約が確定しました（' + jpDay_(o.ymd) + ' ' + (o.slot || '') + '）',
    (amount ? '出店料 ' + amount.toLocaleString('ja-JP') + '円のお支払いを確認しました。' : 'お支払いを確認しました。') + 'ご予約が確定しました。ありがとうございます。\n\n■ 出店日：' + jpDay_(o.ymd) + '\n■ 時間：' + slotText_(o.slot) +
    '\n  準備（設営）と片付け（撤収・清掃・原状回復）も、この時間の中で完了してください。時間外に什器・荷物を残すことはできません。\n\n' +
    '■ 当日ガイド（あなた専用のリンクです）\n' + guideUrl_(o) + '\n当日は時刻に合わせて「いまやること」を表示します。写真の報告・売上の報告もここから送れます。\n\n' +
    '■ 当日のお願い（2つ）\n1. 設営を始める前と、撤収を終えたあとに、建物2階の施設事務所へお声がけください\n2. 設営後と撤収後に、区画の写真を送ってください（当日ガイドから送れます）\n\n電気を使う機器があれば、機器と消費電力（W数）をLINEでお知らせください。')) return;
  if (o['状態'] === '申込受付' || o['状態'] === '承認' || !o['状態']) setCell_(o._row, '状態', '確定');
}

/* Stripeで完了した決済を拾い、台帳の行と突き合わせる（読み取りだけ。お金は動かない） */
function syncPayments_() {
  var key = PropertiesService.getScriptProperties().getProperty('STRIPE_SECRET_KEY'); if (!key) { stripeNg_('鍵が入っていません'); return; }
  var links = linkIds_(key);
  // 決済画面を開いてから払い終わるまで最長24時間あくので、毎回さかのぼって見る（同じ決済は決済IDで除く）
  var props = PropertiesService.getScriptProperties(), known = JSON.parse(props.getProperty('SEEN') || '[]');
  var since = Math.max(Number(conf_('最後に確認した決済')) || 0, Math.floor(Date.now() / 1000) - 2 * 86400);
  var res = UrlFetchApp.fetch('https://api.stripe.com/v1/checkout/sessions?limit=100&status=complete&created[gt]=' + since, { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) { console.log('Stripe：' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 200)); stripeNg_('HTTP ' + res.getResponseCode()); return; }
  var list = (JSON.parse(res.getContentText() || '{}').data || []).sort(function (a, b) { return a.created - b.created; });
  var rows = vendors_();
  list.forEach(function (s) {
    if (s.payment_status !== 'paid' || known.indexOf(s.id) >= 0) return;
    var ref = String(s.client_reference_id || ''), no = (ref.match(/^K\d{6}-[A-Z0-9]{4}/) || [''])[0];
    if (links.indexOf(s.payment_link) < 0 && !no) return;           // 公会堂の支払いではない（南草津など）
    if (rows.some(function (o) { return o['決済ID'] === s.id; })) return;
    known.push(s.id);
    var email = String((s.customer_details && s.customer_details.email) || '').toLowerCase();
    var o = no ? rows.filter(function (x) { return x['受付番号'] === no && x['支払'] !== '済'; })[0] : null;
    if (!o) o = rows.filter(function (x) { return x['支払'] !== '済' && /申込受付|承認/.test(x['状態']) && String(x['メール']).toLowerCase() === email; }).pop();
    if (o) {
      setCell_(o._row, '支払', '済'); setCell_(o._row, '金額', s.amount_total); setCell_(o._row, '決済ID', s.id); o['支払'] = '済'; o['決済ID'] = s.id;
    } else {
      MailApp.sendEmail({ to: OWNER, name: 'BRIDGE CYCLE 出店者台帳', subject: '【旧大津公会堂 要確認】台帳にない決済がありました ' + Number(s.amount_total || 0) + '円',
        body: '会場ページの支払リンクで決済がありましたが、台帳の申込と結びつけられませんでした。\n\n金額：' + s.amount_total + '円\nメール：' + email + '\n名前：' + ((s.customer_details && s.customer_details.name) || '') + '\n決済ID：' + s.id +
          '\n\n台帳の「出店者」シートに行を足し（または該当の行を探し）、出店日・時間帯・屋号・メールを入れて「支払」を「済」にしてください。施設へのお知らせと出店者への予約確定メールが自動で送られます。\n台帳：' + SpreadsheetApp.getActive().getUrl() });
    }
  });
  props.setProperty('SEEN', JSON.stringify(known.slice(-80)));
}
/* 決済を確認できない状態が続くと予約確定メールが出ないので、1日1回まで運営へ知らせる */
function stripeNg_(why) {
  var props = PropertiesService.getScriptProperties(), d = fmt_(new Date(), 'yyyy-MM-dd'); if (props.getProperty('STRIPE_NG') === d) return;
  props.setProperty('STRIPE_NG', d);
  MailApp.sendEmail({ to: OWNER, name: 'BRIDGE CYCLE 出店者台帳', subject: '【旧大津公会堂 要確認】決済を確認できません', body: 'Stripeの決済を読み取れないため、予約確定メールと施設へのお知らせが止まっています（' + why + '）。\n台帳のメニュー「Stripeの鍵を確かめる」を実行してください。\n台帳：' + SpreadsheetApp.getActive().getUrl() });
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
/** 明日の予報で、前日メールの見本を自分だけに送る */
function previewWeather() {
  var l = vendors_().filter(function (o) { return o.ymd && o.slot; }), b = l[l.length - 1]; if (!b) { SpreadsheetApp.getActive().toast('「出店者」シートに1件入れてから実行してください。'); return; }
  var o = {}; Object.keys(b).forEach(function (k) { o[k] = b[k]; }); o.ymd = fmt_(new Date(Date.now() + 86400000), 'yyyy-MM-dd');
  var w = weather_(o.ymd, o.slot), m = eveMail_(o, w); vendorMail_(o, '見本', m.subject, m.body, OWNER);
  SpreadsheetApp.getActive().toast(w ? '予報を取得できました。見本を ' + OWNER + ' に送りました。' : '予報を取得できませんでした。実行ログを確かめてください。');
}
/** 台帳のいちばん新しい出店を使って、施設あての2通（お知らせ・終了）の見本を自分だけに送る。施設へは送らない */
function previewFacility() {
  var l = vendors_().filter(function (o) { return o.ymd && o.slot; }), o = l[l.length - 1];
  if (!o) { SpreadsheetApp.getActive().toast('「出店者」シートに1件入れてから実行してください。'); return; }
  var ps = permits_(o), li = listFile_();
  facilityMail_(o, '見本', '【前庭出店のお知らせ】' + short_(o), bookedBody_(o, ps.length, li), ps.concat(li ? [li] : []), OWNER);
  facilityMail_(o, '見本', '【前庭出店 終了のご報告】' + short_(o), doneBody_(o, li), li ? [li] : [], OWNER);
  SpreadsheetApp.getActive().toast('見本2通を ' + OWNER + ' に送りました（許可証 ' + ps.length + '件）。施設へは送っていません。');
}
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
