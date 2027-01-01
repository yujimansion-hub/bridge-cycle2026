"""売り場レンタル（旧大津公会堂）Instagram画像 1080x1350。名刺（2027年1月）とそろえた焦げ茶・生成り・金のデザイン。
使い方: python3 ig/make_uriba.py posts.json   → ig/<slug>.jpg
JSON: [{"slug":"uriba_0105_tue","style":"photo"|"text","photo":"mon","h":"見出し1行目<br>2行目","sub":"補足1<br>補足2"}]
 photo … 会場の実写真をアーチに入れる（見出しは2行まで・1行10字以内、補足は2行まで）。photo は PHOTOS の名前で指定。
         kokaido-02・03 と切り抜かない写真は、隣の店の看板・のぼりが大きく写るので使わない
 text  … 生成り地の文字だけ（見出しは3行まで・1行9字以内）
必要なもの: playwright(chromium)、Noto Serif/Sans CJK JP（入っていない環境では Shippori Mincho 等で代替表示される）"""
import io, json, sys, pathlib, base64, html
from PIL import Image
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent
PHOTOS = {  # 名前: (ファイル, 切り抜き範囲)。隣の店ののぼりが入らない範囲
    "mon": ("kokaido-04.jpg", (500, 70, 1280, 675)),     # 石の門と青空
    "maeniwa": ("kokaido-05.jpg", (80, 0, 1080, 775)),   # 前庭の石だたみ
    "renga": ("kokaido-hero.jpg", (250, 40, 1250, 815)), # レンガの建物と前庭
    "midori": ("kokaido-band.jpg", (190, 0, 1000, 628)), # 門と緑
}
CSS = """*{margin:0;box-sizing:border-box}body{width:1080px;height:1350px;position:relative;overflow:hidden;font-family:'Noto Sans CJK JP','Noto Sans JP',sans-serif;font-feature-settings:'palt'}
.s{font-family:'Noto Serif CJK JP','Noto Serif JP','Shippori Mincho',serif;font-weight:500}.br{font-family:'Cormorant Garamond','EB Garamond','Noto Serif CJK JP',serif;letter-spacing:.16em;font-weight:600}
.photo{background:#2f2723;color:#f4efe4}.text{background:#f4efe4;color:#3a302a}
.top{position:absolute;left:90px;right:90px;top:84px;display:flex;justify-content:space-between;align-items:baseline;font-size:34px}.top small{font-size:27px;letter-spacing:.06em}
.photo .top{color:#b59a6a}.text .top{color:#8d7440}h1{position:absolute;left:86px;right:60px;letter-spacing:.03em;line-height:1.38;white-space:nowrap}
.photo h1{top:172px;font-size:86px}.text h1{top:330px;font-size:104px}.arch{position:absolute;left:140px;width:800px;top:478px;height:570px;border-radius:400px 400px 0 0;background-size:cover}
.ring{position:absolute;left:128px;width:824px;top:466px;height:582px;border:3px solid #b59a6a;border-bottom:0;border-radius:412px 412px 0 0}
.sub{position:absolute;left:90px;right:90px;line-height:1.75}.photo .sub{top:1084px;font-size:32px;text-align:center}.text .sub{top:850px;font-size:36px}
.bar{position:absolute;left:90px;top:262px;width:80px;height:4px;background:#b59a6a}
.foot{position:absolute;left:90px;right:90px;bottom:62px;border-top:2px solid #b59a6a;padding-top:18px;display:flex;justify-content:space-between;font-size:26px}"""
def page(p):
    st = p.get('style', 'text'); br = lambda t: '<br>'.join(html.escape(x) for x in t.split('<br>'))
    arch = ''
    if st == 'photo':
        f, box = PHOTOS[p['photo']]; buf = io.BytesIO(); Image.open(ROOT / f).convert('RGB').crop(box).save(buf, 'JPEG', quality=93)
        b = base64.b64encode(buf.getvalue()).decode()
        arch = f'<div class="ring"></div><div class="arch" style="background-image:url(data:image/jpeg;base64,{b});background-position:50% 50%"></div>'
    return f'<meta charset=utf-8><style>{CSS}</style><body class="{st}"><div class="top"><span class="br">BRIDGE CYCLE</span><small>売り場レンタル｜旧大津公会堂</small></div>' + ('<div class="bar"></div>' if st == 'text' else '') + f'<h1 class="s">{br(p["h"])}</h1>{arch}<div class="sub">{br(p["sub"])}</div><div class="foot"><span>浜大津駅すぐ・前庭で半日から</span><span>プロフィールのリンクから →</span></div>'
with sync_playwright() as pw:
    b = pw.chromium.launch(); g = b.new_page(viewport={'width': 1080, 'height': 1350})
    for p in json.load(open(sys.argv[1], encoding='utf-8')):
        g.set_content(page(p)); g.wait_for_timeout(150)
        over = g.evaluate("(()=>{const r=document.createRange();r.selectNodeContents(document.querySelector('h1'));const a=r.getBoundingClientRect();r.selectNodeContents(document.querySelector('.sub'));const s=r.getBoundingClientRect(),f=document.querySelector('.foot').getBoundingClientRect();return [a.right>1020,s.bottom>f.top-8]})()")
        out = ROOT / 'ig' / (p['slug'] + '.jpg'); g.screenshot(path=str(out), type='jpeg', quality=90)
        print(out.name, 'はみ出し:見出し' if over[0] else '', 'はみ出し:補足' if over[1] else '', 'OK' if not any(over) else '→文言を短く')
    b.close()
