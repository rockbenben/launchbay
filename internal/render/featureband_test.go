package render

import (
	"strings"
	"testing"

	"github.com/rockbenben/launchbay/internal/model"
	"github.com/rockbenben/launchbay/internal/store"
)

// 大卡那一档（2026-10-14）：设成 `feature` 的分组**从正文搬进顶部那条带子**，
// 而不是再画一遍。
//
// 这条判据钉的是「搬走」：同一组在一页里出现两次，那才是真的坏——它会让
// "点哪个"变成一个问题，而这一页的全部意义是让人不用想。
func Test大卡那一组从正文搬进顶部而不是复制(t *testing.T) {
	s := seeded(t)
	b := store.EmptyBookmarks()
	b.Rev = 3
	b.Groups = []model.Group{
		{ID: "hot", Title: "每天必点", Layout: model.LayoutFeature,
			Items: []model.Item{{ID: "h1", Name: "NAS", URL: "http://10.0.2.3:5000"}}},
		{ID: "cold", Title: "一年一次", Layout: model.LayoutTiles,
			Items: []model.Item{{ID: "c1", Name: "旧的", URL: "http://10.0.2.3:9000"}}},
	}
	if err := s.SaveBookmarks("dad", b); err != nil {
		t.Fatal(err)
	}
	p, err := renderer(t, s).ProfilePage(PageRequest{ID: "dad"})
	if err != nil {
		t.Fatal(err)
	}
	body := string(p.Body)

	if n := strings.Count(body, `data-gid="hot"`); n != 1 {
		t.Errorf("「每天必点」在页面上出现了 %d 次，要 1 次（搬走不是复制）：\n%s", n, bandOnly(body))
	}
	if !strings.Contains(body, `<section class="feat"`) {
		t.Fatalf("没有大卡带：\n%s", bandOnly(body))
	}
	// 正文的分组序列里不该再有它：判据是「它在 .feat 里，而不在普通 section 里」。
	if strings.Contains(body, `<section aria-labelledby="g-hot"`) {
		t.Error("大卡那一组同时还在正文里：同一组一页两处")
	}
	// 正向证人：另一个分组照旧在正文里。
	if !strings.Contains(body, `<section aria-labelledby="g-cold"`) {
		t.Error("没设大卡的那一组被一起搬走了")
	}
}

// 大卡那一组**不许从分组导航里消失**——它只是换了位置。
func Test大卡那一组仍然在分组导航里(t *testing.T) {
	s := seeded(t)
	b := store.EmptyBookmarks()
	b.Rev = 3
	b.Groups = []model.Group{
		{ID: "hot", Title: "每天必点", Layout: model.LayoutFeature,
			Items: []model.Item{{ID: "h1", Name: "NAS", URL: "http://10.0.2.3:5000"}}},
	}
	if err := s.SaveBookmarks("dad", b); err != nil {
		t.Fatal(err)
	}
	p, err := renderer(t, s).ProfilePage(PageRequest{ID: "dad"})
	if err != nil {
		t.Fatal(err)
	}
	body := string(p.Body)
	if !strings.Contains(body, `href="#f-hot" title="每天必点"><span>每天必点</span><b class="cnt">1</b>`) ||
		!strings.Contains(body, `id="f-hot"`) {
		t.Error("分组导航应当显示大卡组的计数，并指向该组标题")
	}
}

// 大卡那一行灰色小字给的是**主机名**，而 `chrome://` 那一类给的是原地址。
//
// 2026-10-14 实拍踩过：`url.Parse("chrome://extensions/")` 把 `extensions`
// 当成 Host，于是那一行显示成「extensions」——看上去像一个域名，而它是
// 这条协议的路径段。
func Test大卡的主机名只认http与https(t *testing.T) {
	for _, tc := range []struct{ raw, want string }{
		{"http://10.0.2.3:5000", "10.0.2.3:5000"},
		{"https://github.com/a/b", "github.com"},
		{"chrome://extensions/", "chrome://extensions/"},
		{"chrome://apps", "chrome://apps"},
		{"file:///D:/x.html", "file:///D:/x.html"},
		{"不是地址", "不是地址"},
	} {
		if got := hostOf(tc.raw); got != tc.want {
			t.Errorf("hostOf(%q) = %q，要 %q", tc.raw, got, tc.want)
		}
	}
}

// 多个分组都设成大卡时，它们**并进同一块**，而不是各占一块。
//
// 2026-10-15 改判：原来一个分组一块，于是想把两组都提上来就得到两块一模一样的
// 带子、中间隔一条线——那不是"一个放大的区域"，是两块小区域。现在所有大卡分组
// 共处一块，跨分组一起扫过去不再断开；分组名从整块的 h2 降成块内的 `.feat-g`，
// **合并是为了扫得更顺，不是为了把分组信息丢掉**——所以段数仍然等于分组数。
func Test多个大卡分组合进同一块(t *testing.T) {
	s := seeded(t)
	b := store.EmptyBookmarks()
	b.Rev = 3
	b.Groups = []model.Group{
		{ID: "a", Title: "甲", Layout: model.LayoutFeature,
			Items: []model.Item{{ID: "a1", Name: "一", URL: "http://10.0.0.1/"},
				{ID: "a2", Name: "二", URL: "http://10.0.0.2/"}}},
		{ID: "b", Title: "乙", Layout: model.LayoutFeature,
			Items: []model.Item{{ID: "b1", Name: "三", URL: "http://10.0.0.3/"}}},
		{ID: "c", Title: "丙", Layout: model.LayoutTiles,
			Items: []model.Item{{ID: "c1", Name: "四", URL: "http://10.0.0.4/"}}},
	}
	if err := s.SaveBookmarks("dad", b); err != nil {
		t.Fatal(err)
	}
	p, err := renderer(t, s).ProfilePage(PageRequest{ID: "dad"})
	if err != nil {
		t.Fatal(err)
	}
	body := string(p.Body)

	if n := strings.Count(body, `<section class="feat"`); n != 1 {
		t.Errorf("大卡那块有 %d 段外壳，要 1 段（多个分组共用一块）：\n%s", n, bandOnly(body))
	}
	// 分组信息不许被合并掉：块内每一段有自己的标题。
	if n := strings.Count(body, `class="feat-g"`); n != 2 {
		t.Errorf("块内只有 %d 个分段标题，要 2 个（每组一个）", n)
	}
	for _, name := range []string{"甲", "乙"} {
		if !strings.Contains(body, `<span class="sec-leaf">`+name+`</span></h2>`) {
			t.Errorf("大卡组 %s 的标题应该以组名收尾", name)
		}
	}
	if n := strings.Count(body, `class="feat-row"`); n != 2 {
		t.Errorf("块内只有 %d 个条目行，要 2 个", n)
	}
	// 三张卡一张都不许少（两段共 3 条）。数 class 名而不是数标签：带内的
	// `<li>` 与正文的同构，用 li 会把正文的也算进来。
	//
	// **先摘掉内联的 `<style>`**（2026-10-15）：整页正文里含 base.css，而那里
	// 已经有 `[data-profile-view=dense] .card:not(.feat-card)` 这样的选择器——
	// 数 class 名于是把**样式里提到的**那个也算进来，一条也没少却数出 7。
	// 这条闸要数的是卡片，不是提到卡片这个词的那些地方。
	markup := stripStyle(body)
	if n := strings.Count(markup, "feat-card"); n != 3 {
		t.Errorf("大卡张数不对：feat-card 出现 %d 次，要 3 次", n)
	}
	// 没设大档的那一组仍然在正文里。
	if !strings.Contains(body, `<section aria-labelledby="g-c"`) {
		t.Error("没设大卡的那一组被一起搬走了")
	}
	if strings.Contains(body, `<section aria-labelledby="g-a"`) || strings.Contains(body, `<section aria-labelledby="g-b"`) {
		t.Error("大卡分组同时还在正文里")
	}
}

// 大卡排之间的行距（2026-10-15 用户实拍指出「多行间没有行距」）。
//
// `.feat-row` 原来写的是 `gap:0 12px`。那个 0 是当初为了压掉 `.plain` 漏进来的
// `gap:8px` 顺手写的，而**压 8px 靠的不是它**：那是**卡内部**两行字之间的行距，
// 由 `.feat-card{gap:0 12px}` 收掉（app.css 在 base.css 之后，同为 0,1,0 的
// 它靠顺序赢）。`.feat-row` 的 gap 管的是**卡与卡之间**，两件事互不相干——
// 于是行距被顺手当成 row-gap 收了 0，多排大卡上下贴着，390 那一档最明显。
//
// 钉的是「行距不许是 0」这个形状，不是 12/10 那两个数：那两个是量出来的
// （行距与列距取同一个数），可调；归零不是可调，是**少了一样东西**。
func Test大卡排之间有行距(t *testing.T) {
	css := stripCSSComments(readWeb(t, "web/app.css"))

	row := extractRule(css, ".feat-row{")
	if row == "" {
		t.Fatal("app.css 里找不到 .feat-row")
	}
	if !strings.Contains(row, "gap:12px") {
		t.Errorf(".feat-row 少了 gap:12px（行距与列距同一个数）：\n%s", row)
	}
	// `.feat-card` 那一处仍然要写 `gap:0 12px`——那是**卡内部**的，别被顺手改成 12。
	card := extractRule(css, ".feat-card{display:grid")
	if card == "" {
		t.Fatal("app.css 里找不到 .feat-card")
	}
	if !strings.Contains(card, "gap:0 12px") {
		t.Errorf(".feat-card 的内部行距不是 gap:0 12px（.plain 的 gap:8px 会漏进来，两种卡差 6px）：\n%s", card)
	}

	// 窄屏那一档跟着列距一起收窄到 10，但**同样不许收成 0**。
	i := strings.Index(css, "@media (max-width:700px){")
	if i < 0 {
		t.Fatal("app.css 里找不到 700 那一档")
	}
	want := ".feat-row{grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px}"
	if !strings.Contains(css[i:], want) {
		t.Errorf("700 那一档的 .feat-row 不是 %q：\n%s", want, css[i:i+220])
	}
}

func TestHeroCardBackgroundAndCleanControls(t *testing.T) {
	css := stripCSSComments(readWeb(t, "web/app.css"))
	if strings.Contains(css, `content:"↗"`) {
		t.Error("app.css 仍保留大卡右上角的 ↗ 装饰伪元素")
	}
	for _, sel := range []string{
		"body[data-card-background=hide] #main-content .feat-card{",
		"body[data-card-background=hide] #main-content .feat-card::before",
		"--feat-bg:light-dark(#fff,#232420);",
		"--feat-icon-bg:light-dark(#f4f3ec,#2e302a);",
		"body[data-multi] #main-content .feat-row>li>.pick-chk{",
		"body[data-multi] #main-content>section[data-gid]{",
		`.desk-more .multi-toggle[aria-pressed=true]::before{`,
		"border-top:1px solid var(--desk-border);",
		"border-top-color:color-mix(in oklab,var(--desk-text) 20%,transparent);",
		".desk-tabs details[open]>summary::before{",
		".desk-more[open]>summary::before",
		".pref-disclosure[open]>summary::before",
		".site-icon-field a{",
		"body:has(>.bookmark-header):not([data-profile-view=dense],[data-profile-view=wall]) #main-content{",
		".pref-disclosure[open]:has(.prefs-bg)>summary::after{margin-inline-start:auto}",
		"#lb-prefs .pref-disclosure[open]>.prefs-field:has(>.prefs-bg){display:flex}",
	} {
		if !strings.Contains(css, sel) {
			t.Errorf("app.css 缺少规则 %q", sel)
		}
	}
	if strings.Contains(css, "border-top:2px solid var(--desk-text)") {
		t.Error("app.css 仍保留过粗过亮的分组顶部横线 border-top:2px solid var(--desk-text)")
	}
	baseCSS := stripCSSComments(readWeb(t, "web/base.css"))
	if !strings.Contains(baseCSS, "summary::-webkit-details-marker{display:none}") {
		t.Error("base.css 缺少 summary::-webkit-details-marker{display:none}")
	}

	s := seeded(t)
	save(t, s, "dad", "爸爸的书签", "yt")
	p, err := s.LoadProfile("dad")
	if err != nil {
		t.Fatal(err)
	}
	p.CardBackground = "hide"
	if err := s.SaveProfile(p); err != nil {
		t.Fatal(err)
	}
	page, err := renderer(t, s).ProfilePage(PageRequest{ID: "dad"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(page.Body), `data-card-background="hide"`) {
		t.Error("关闭大卡背景后 body 未输出 data-card-background=\"hide\"")
	}
}

func TestModernWebGuidanceEnhancements(t *testing.T) {
	baseCSS := stripCSSComments(readWeb(t, "web/base.css"))
	for _, want := range []string{
		`summary::before{content:"▸";content:"▸"/""`,
		`details[open]>summary::before{content:"▾";content:"▾"/""}`,
		`#prefs-pane-out .prefs-keys a.badge::after{content:"→";content:"→"/""`,
	} {
		if !strings.Contains(baseCSS, want) {
			t.Errorf("base.css 缺少装饰性伪元素空替代文本 %q", want)
		}
	}

	appCSS := stripCSSComments(readWeb(t, "web/app.css"))
	for _, want := range []string{
		`.desk-tools button[aria-expanded]::after{content:" ▸";content:" ▸"/""`,
		`.desk-tools button[aria-expanded=true]::after{content:" ▾";content:" ▾"/""}`,
		`.desk-tools button[aria-expanded=false]::after{content:" ▾";content:" ▾"/""`,
		`.desk-tools button[aria-expanded=true]::after{content:" ▴";content:" ▴"/""}`,
		`.tag-editor .tag-choices button[aria-pressed=true]::after{content:" ×";content:" ×"/""`,
		`.art-choice[aria-pressed=true]::after{content:"✓";content:"✓"/""`,
		`[data-art=wave]{--art-bg:#214e46;--art-ink:#e8fff7}`,
		`[data-art=dots]{--art-bg:#193f65;--dot-art:#79cfff}`,
		`:where([data-theme=light]) [data-art=wave]{--art-bg:#bce9dd;--art-ink:#153b32}`,
		`[data-art=dots]{--art-bg:light-dark(#c7e7ff,#193f65);--dot-art:light-dark(#216cc5,#79cfff)}`,
	} {
		if !strings.Contains(appCSS, want) {
			t.Errorf("app.css 缺少规则 %q", want)
		}
	}
	artLightDarkIdx := strings.Index(appCSS, `[data-art=solid]{--art-bg:light-dark(#dde4ec,#304057)}`)
	cardToneIdx := strings.Index(appCSS, `[data-art][data-card-tone=dark]{--art-ink:#fff}`)
	if artLightDarkIdx < 0 || cardToneIdx < 0 || cardToneIdx < artLightDarkIdx {
		t.Error("[data-art][data-card-tone=dark|light] 必须位于大卡 --art-ink 规则之后以保留自定义色覆盖")
	}

	entries, err := webFS.ReadDir("web")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".tmpl") {
			continue
		}
		src := readWeb(t, "web/"+e.Name())
		if got, heads := strings.Count(src, `<meta name="color-scheme"`), strings.Count(src, `<head>`); got != heads {
			t.Errorf("模板 %s 的 <meta name=\"color-scheme\"> 数量(%d)与 <head> 数量(%d)不一致", e.Name(), got, heads)
		}
	}

	for _, tc := range []struct {
		theme string
		want  string
	}{
		{theme: "auto", want: `<meta name="color-scheme" content="dark light">`},
		{theme: "light", want: `<meta name="color-scheme" content="light">`},
		{theme: "dark", want: `<meta name="color-scheme" content="dark">`},
	} {
		s := seeded(t)
		p, err := s.LoadProfile("dad")
		if err != nil {
			t.Fatal(err)
		}
		p.Theme = tc.theme
		if err := s.SaveProfile(p); err != nil {
			t.Fatal(err)
		}
		page, err := renderer(t, s).ProfilePage(PageRequest{ID: "dad"})
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(page.Body), tc.want) {
			t.Errorf("theme=%q 时档案页缺少 %q", tc.theme, tc.want)
		}
	}
}

// stripStyle 摘掉内联的 `<style>…</style>`，只留标记。
//
// **为什么这一族的几条判据需要它**：整页正文里含 base.css，而样式里**提到**
// 某个 class 名是很正常的事（`[data-profile-view=dense] .card:not(.feat-card)`
// 就提到了 feat-card）。于是"数这个名字出现几次"这种数法会把样式也算进去——
// 一条卡片都没多，数出来却多了 4 次。判据是数**标记**，样式不是标记。
func stripStyle(body string) string {
	var out strings.Builder
	rest := body
	for {
		i := strings.Index(rest, "<style>")
		if i < 0 {
			out.WriteString(rest)
			return out.String()
		}
		out.WriteString(rest[:i])
		j := strings.Index(rest[i:], "</style>")
		if j < 0 {
			return out.String()
		}
		rest = rest[i+j+len("</style>"):]
	}
}

// bandOnly 在失败时只把带子附近那一段打出来：整页 HTML 太长，读不到点上。
func bandOnly(body string) string {
	i := strings.Index(body, `<main`)
	j := strings.Index(body, `</main>`)
	if i < 0 || j < 0 {
		return body
	}
	s := body[i:j]
	if len(s) > 1400 {
		return s[:1400] + "…"
	}
	return s
}
