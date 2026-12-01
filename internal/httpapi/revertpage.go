package httpapi

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/rockbenben/launchbay/internal/apierr"
	"net/http"
	"os"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/rockbenben/launchbay/internal/bookimport"
	"github.com/rockbenben/launchbay/internal/model"
	"github.com/rockbenben/launchbay/internal/render"
	"github.com/rockbenben/launchbay/internal/store"
)

// 回退到某一版的**零 JavaScript** 落点（§8.8 那套两步确认的第四张脸）。
//
// 为什么不排到 ⑤ 的 JS 后面：它是"改坏了能回来"这条承诺的**唯一入口**。
// 一条承诺了却没有按钮的信任等于没有承诺——而人点不到的东西不算数。
//
// 谁能用：**只有当前会话自己的那一份**（credSession，目标从会话推导、
// 表单里不申报）。这与 2026-10-10 的管理员边界同一条纪律——管理员管账号、
// 不碰内容，所以管理员不能回退别人的书签，哪怕他就是给那个人设的 PIN。
// 令牌一律 303 回 `/`：CLI 与机器那条走 `/api/v1/revert`，浏览器表单与机器
// 各写一半鉴权，两处迟早差一次。

// selfProfileOnly 是"只认会话、目标从会话推导、带令牌一律 303"这一族共有的准入
// （回退那两页、改动历史页，以及台面面板那四族：GET /prefs、/prefs/group、
// /prefs/tabs、/prefs/background 共七处）。返回的 id 是**服务端**从会话读出来的那一份，
// 不是任何人能填的东西。
//
// 名字里不写 revert：判据不归某一页所有。把它叫 selfProfileOnly 而历史页也调它，
// 下一个人读到的就是"历史页借了回退的门"，于是他会去猜这两页是不是共用别的什么
// ——而这里共用的只有准入这一件事。
//
// 返回 false 表示已经答完了（303 已经写出去），调用方直接 return。
func (s *Server) selfProfileOnly(w http.ResponseWriter, r *http.Request) (string, bool) {
	if bearer(r) != "" {
		redirectPicker(w)
		return "", false
	}
	id, _, ok := s.require(r, credSession, "")
	if !ok {
		redirectPicker(w)
		return "", false
	}
	return id, true
}

// redirectRevertErr 是失败那一支。**调用点一律写字面量**（Test提示键只发白名单里有的
// 那条 AST 闸按字面量收键；传变量的话键就脱离了这道闸，而未登记的键到这里没人拦）。
func redirectRevertErr(w http.ResponseWriter, code string) {
	w.Header().Set("Location", "/revert?err="+code)
	w.WriteHeader(http.StatusSeeOther)
}

// redirectProfile 是成功那一支：303 回 `/`。与 redirectPicker 同一个 Location
// ——GET / 在有会话时渲染的就是档案页（无会话才是选择页）——单独起个名字是为了
// 让"退完了回哪"在代码里读得出来，而不是让下一个人去查 redirectPicker 的注释。
func redirectProfile(w http.ResponseWriter) {
	redirectPicker(w)
}

// snapshotChoice 是页面上的一格：**认得出它的那句话**，不是一个裸版本号。
//
// 一个只有 "rev 12" 的列表没法用来做决定——人不知道哪一版是他要的。条目数与
// 分组名是"当时大概长什么样"的两个代理指标（§8.8 删档页用条目数与快照数写死
// 后果，同一条纪律）。
type snapshotChoice struct {
	// When 是那份快照落盘的时间（"上周三那版"里的那个"上周三"）。
	//
	// **存的是 RFC3339 原文**：排版交给 render.ShortTime（那一页的语言决定
	// 形状），而这一格从前在 httpapi 侧自己格式化，于是它与管理页、
	// 改动历史长得不一样（2026-10-21 修）。
	When  string
	Rev   int64
	Items int
	// Groups 是页面上**印得下**的那几个组名，Total 是那一版**实际**有几个分组。
	// 两个数必须分开：收组名时一截断，"等 N 组"拿 len(Groups) 就说成了截断后的
	// 个数，于是有八个分组的人读到的是"等 3 组"——这一页唯一要说清的就是
	// "那一版大概长什么样"，报少了就是把它没看全的事说成看全了。
	Groups []string
	// SameAsAbove 与两个 Delta* 说的是**与上面那一行**的差（batch11 U2）。
	// 实拍（2026-10-15，dad 满 50 版）：前六行「31 条书签」一字不差，整页 3.25 屏，
	// 而人要挑的是"哪一版是我想要回去的"——那一格答的是"这一版有什么"，
	// 差的那一维是"它和隔壁那版差在哪"。所以每行末尾多一段增量，
	// 数量与分组都没变的那一行直说没变（**没变也是信息**：它把"改的是内容不是数量"
	// 这一件事说出口，而不是让人以为列表坏了）。
	SameAsAbove bool
	DeltaItems  int
	// SameGroups 为真：这一版的分组集合与**上面那一行**（更新的一版）一模一样，
	// 于是这一格不列组名。
	// 实拍（2026-10-13，13 份快照）：12 行的组名一字不差地重复着，每行四成宽度
	// 花在从不变化的信息上。真正要回答的问题是"退回去会不会连分组结构一起变了"，
	// 所以只在**变了**的那些行上列组名。
	SameGroups bool
	Total      int
	Preview    string
}

// maxChoiceGroupNames 是页面上印几个分组名。三个够认出"自建服务、常用、影音"
// 这类清单了；把十几个分组名全印出来只会把这一页变成第二张书签页。
const maxChoiceGroupNames = 3

// snapshotChoices 列出可回退的版本，**按时间从新到旧**。
//
// 读不出来的快照不列出来，但**要点名报数**（返回 unreadable）——静默少列
// 几份会让人以为"只有这几个版本"，而一份读不出来的快照躺在那里不吭声才是
// 真正该被说出口的事（与导入报告"## 没能进来"逐条点名同一纪律）。
//
// 代价是这一页要把快照读一遍（最多 50 份）。这是"出事了才打开"的一页，
// 而一个只显示版本号的列表解决不了任何问题。
func (s *Server) snapshotChoices(id string, cur *model.Bookmarks, tr tr) (choices []snapshotChoice, unreadable int, err error) {
	revs, err := s.deps.Store.ListSnapshots(id)
	if err != nil {
		return nil, 0, err
	}
	// 相邻两版**分组一字不差**时，后一版不再重印组名（见 snapshotChoice.SameGroups）。
	// 判据是"和上一行一样吗"而不是"和现在一样吗"：前者只在**字面重复**时收起，
	// 后者会把整张列表压成只有版本号——而「一个只有版本号的列表回答不了退哪一版」
	// 正是这一页存在的理由（revertpage_test.go 里那条判据）。
	// 实拍（2026-10-13，13 份快照）：12 行的组名一模一样，每行四成宽度花在
	// 从不变化的信息上。收掉之后，第 1 行仍带组名（"这些是现在的分组"），
	// 中间十二行只剩「第 N 版 · M 条书签」，而分组结构真的变过的那几行照旧带名字。
	prevSig := ""
	for _, rev := range revs {
		raw, err := s.deps.Store.LoadSnapshot(id, rev)
		if err != nil {
			unreadable++
			continue
		}
		b, err := store.DecodeBookmarks(s.deps.Store.BookmarksPath(id), raw)
		if err != nil {
			unreadable++
			continue
		}
		c := snapshotChoice{Rev: rev, Items: bookimport.CountItems(b), Total: len(b.Groups), Preview: revertPreview(tr, cur, b)}
		// 与**上面那一行**（也就是更新的那一版）比一次数量。
		if len(choices) > 0 {
			prev := choices[len(choices)-1]
			c.DeltaItems = c.Items - prev.Items
			c.SameAsAbove = c.DeltaItems == 0 && c.Total == prev.Total && groupSig(b) == prevSig
		}
		// 与**上一行**一字不差时，这一格不重印组名（见 SameGroups）。
		sig := groupSig(b)
		if prevSig != "" && sig == prevSig {
			c.SameGroups = true
		}
		prevSig = sig
		if when, ok := s.deps.Store.SnapshotMTime(id, rev); ok {
			// **原文存着，排版交给渲染层那一份**（render.ShortTime）：这一格从前在
			// httpapi 侧自己格式化（`01-02 15:04`），于是同一个时刻在管理页是
			// 「10月11日 15:04」、在回退页是「10-11 15:04」——而英文页上也是那串
			// 分不清月日在前的数字。**时间的写法只有一份**（render.go 的
			// HistoryRow.At 那句注释同一句），所以这里不排版。
			c.When = when.UTC().Format(time.RFC3339)
		}
		for _, g := range b.Groups {
			if len(c.Groups) == maxChoiceGroupNames {
				break
			}
			c.Groups = append(c.Groups, clipRunes(g.Title, maxChoiceGroupNameRunes))
		}
		choices = append(choices, c)
	}
	return choices, unreadable, nil
}

// groupSig 是"这一版的分组是哪几个"。**按标题排序后拼起来**：改名也是改，
// 而回退页上那一格要回答的正是"退回去会不会连分组名一起变了"。
func groupSig(b *model.Bookmarks) string {
	names := make([]string, 0, len(b.Groups))
	for _, g := range b.Groups {
		names = append(names, g.Title)
	}
	sort.Strings(names)
	return strings.Join(names, "\x00")
}

// choiceLabel 把一格说成人话。
// 它是 **Server 的**方法而不是 snapshotChoice 的：这一格要拼给人看的短名，
// 而语言是机器级的、只有 Server 读得到 store。做成快照自己的方法就只能把
// 语言当参数传进来——那等于让每一个调用点都要记得传。
func (s *Server) choiceLabel(t tr, c snapshotChoice) string {
	label := t.t("revert.choice.label", c.Rev, c.Items)
	if c.When != "" {
		// **时间按这一页的语言排版**（render.ShortTime）：中文是「10月21日 16:33」、
		// 英文是「21 Oct, 16:33」——与管理页、改动历史同一份写法。
		label = render.ShortTime(t.cat.Lang(), c.When) + " · " + label
	}
	// 分组集合与现在**一模一样**时，这一格到此为止：13 份快照的实拍里，
	// 12 行的组名一字不差地重复，每行四成宽度花在从不变化的信息上。
	// 这一格要回答的是"退回去会不会连分组结构一起变了"，而答案在这种情况下
	// 是"不会"——所以那一截没有出现在页面上，正是它在回答。
	// 增量走在组名之前：它是"要不要看这一行"的判据，而组名是"这一行长什么样"。
	// 列表里最新那一行没有"上面那一版"，DeltaItems 为 0 且 SameAsAbove 为假，
	// 于是它什么都不加——不是漏了一句，是那一行确实没有可比的对象。
	switch {
	case c.SameAsAbove:
		label += t.t("revert.choice.same")
	case c.DeltaItems < 0:
		label += t.t("revert.choice.dropped", -c.DeltaItems)
	case c.DeltaItems > 0:
		label += t.t("revert.choice.gained", c.DeltaItems)
	}
	if c.SameGroups {
		return label
	}
	if len(c.Groups) == 0 {
		return label + t.t("revert.choice.noGroups")
	}
	// 组名只印收进来的那几个、每个按字截：一行六十八字的长句在下拉里会被裁，
	// 在电话上会占三行，而读屏的人要把整串组名念完才听到最后那句"等 N 组"。
	out := label + t.t("revert.choice.groups", strings.Join(c.Groups, t.t("revert.sep")))
	// N 用 Total 而不是 len(Groups)：后者是"页面上收下了几个名字"，
	// 拿它当总数就等于把截断说成那一版只有这么几个分组。
	if c.Total > len(c.Groups) {
		out += t.t("revert.choice.more", c.Total)
	}
	return out
}

// maxChoiceGroupNameRunes 是一个组名在页面上最多占几个字。这一格要回答的是
// "那一版大概有哪几组"，不是"每一组的全名"，而全名一长就把整条列表撑成书签页。
const maxChoiceGroupNameRunes = 12

// clipRunes 按字截（一个汉字算一个字），超出加省略号。
func clipRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

// The preview and its baseline come from the same read. The fingerprint also
// catches edits made directly on disk without a revision bump.
func (s *Server) revertPreviewBase(id string) (*model.Bookmarks, string, error) {
	if _, err := os.Stat(s.deps.Store.BookmarksPath(id)); errors.Is(err, os.ErrNotExist) {
		return nil, "missing", nil
	}
	b, err := s.deps.Store.LoadBookmarks(id)
	if err != nil && isUnreadable(err) {
		return nil, "unreadable", nil
	}
	if err != nil {
		return nil, "", err
	}
	raw, err := json.Marshal(b)
	if err != nil {
		return nil, "", err
	}
	return b, fmt.Sprintf("%x", sha256.Sum256(raw)), nil
}

func revertPreview(tr tr, cur, target *model.Bookmarks) string {
	if cur == nil {
		return tr.t("revert.preview.unreadable", bookimport.CountItems(target))
	}
	type itemRef struct {
		group string
		item  model.Item
	}
	index := func(b *model.Bookmarks) (map[[2]string]model.Item, map[string][]itemRef) {
		items := make(map[[2]string]model.Item)
		byID := make(map[string][]itemRef)
		for _, g := range b.Groups {
			for _, it := range g.Items {
				items[[2]string{g.ID, it.ID}] = it
				byID[it.ID] = append(byID[it.ID], itemRef{g.ID, it})
			}
		}
		return items, byID
	}
	before, beforeIDs := index(cur)
	after, afterIDs := index(target)
	isMove := func(id string) bool {
		a, b := beforeIDs[id], afterIDs[id]
		return len(a) == 1 && len(b) == 1 && a[0].group != b[0].group && a[0].item.URL == b[0].item.URL
	}
	var restored, removed, changed int
	var names []string
	for _, g := range cur.Groups {
		for _, it := range g.Items {
			next, ok := after[[2]string{g.ID, it.ID}]
			switch {
			case ok && !reflect.DeepEqual(it, next), isMove(it.ID):
				changed++
			case !ok:
				removed++
				if len(names) < 3 {
					names = append(names, clipRunes(it.Name, 40))
				}
			}
		}
	}
	for key := range after {
		if _, ok := before[key]; !ok && !isMove(key[1]) {
			restored++
		}
	}
	// Compare group metadata and the relative order of shared items. Compare
	// document settings separately so a settings-only revert is visible.
	groupShape := func(b *model.Bookmarks, other map[[2]string]model.Item) []model.Group {
		groups := make([]model.Group, 0, len(b.Groups))
		for _, g := range b.Groups {
			shape := g
			shape.Items = nil
			for _, it := range g.Items {
				if _, ok := other[[2]string{g.ID, it.ID}]; ok {
					shape.Items = append(shape.Items, model.Item{ID: it.ID})
				}
			}
			groups = append(groups, shape)
		}
		return groups
	}
	layoutChanged := !reflect.DeepEqual(groupShape(cur, after), groupShape(target, before))
	a, b := *cur, *target
	a.Rev, a.Groups, b.Rev, b.Groups = 0, nil, 0, nil
	settingsChanged := !reflect.DeepEqual(a, b)
	if restored+removed+changed == 0 && !layoutChanged && !settingsChanged {
		return tr.t("revert.preview.same")
	}
	parts := []string{tr.t("revert.preview.counts", restored, removed, changed)}
	if len(names) > 0 {
		parts = append(parts, tr.t("revert.preview.removed", strings.Join(names, tr.t("revert.sep"))))
		if removed > len(names) {
			parts = append(parts, tr.t("revert.preview.more", removed-len(names)))
		}
	}
	if layoutChanged || settingsChanged {
		parts = append(parts, tr.t("revert.preview.settings"))
	}
	return strings.Join(parts, " ")
}

// handleRevertPage 是第一步：把可选的版本列出来，让人**认出**要退哪一版。
func (s *Server) handleRevertPage(w http.ResponseWriter, r *http.Request) {
	id, ok := s.selfProfileOnly(w, r)
	if !ok {
		return
	}
	// 档案整个没了（会话指着一个已删的档案）→ 回选择页，那里会重新列一遍。
	// **坏档不挡**：LoadProfile 读不出 profile.json 时继续往下走，revert 只回
	// 书签（§4.6），而坏档正是最需要它的时候。
	p, err := s.deps.Store.LoadProfile(id)
	if errors.Is(err, store.ErrNotFound) {
		redirectPicker(w)
		return
	}
	if err != nil && !errors.Is(err, store.ErrCorrupt) && !errors.Is(err, store.ErrInvalid) {
		writeInternalError(w, err)
		return
	}
	name := id
	if err == nil && strings.TrimSpace(p.Title) != "" {
		name = p.Title
	}

	tr := s.trFor(r, id)
	cur, base, err := s.revertPreviewBase(id)
	if err != nil {
		writeInternalError(w, err)
		return
	}
	now := tr.t("revert.now.unreadable")
	if cur != nil {
		now = tr.t("revert.now.ok", cur.Rev, bookimport.CountItems(cur))
	}
	choices, unreadable, err := s.snapshotChoices(id, cur, tr)
	if err != nil {
		writeInternalError(w, err)
		return
	}

	// Explain 是**纯文本**，一个字都不能是 markdown：`{{.Explain}}` 走 html/template
	// 的转义，`**这样**` 在页面上就是两个星号（这一版的初稿真这么写过，实拍才发现）。
	// 强调靠句子结构，不靠符号——与导入报告那条证人同一纪律。
	explain := now + "\n\n" + tr.t("revert.explain.main")
	if unreadable > 0 {
		explain += "\n\n" + tr.t("revert.explain.unreadable", unreadable)
	}
	if len(choices) == 0 {
		explain += "\n\n" + tr.t("revert.explain.noversions")
	}

	// 这一页是**本人**在用（回退只对自己那一份开放），所以它说**这一份**的语言
	// （2026-10-20）：LangProfile 告诉渲染器用谁的语言说 chrome，这里这些句子
	// 用同一份翻译器翻——两半必须是同一种语言。
	view := render.AdminAction{
		PreviewBase: base,
		Title:       tr.t("revert.title"), Heading: tr.t("revert.heading", name),
		Explain: explain,
		Notice:  s.noticeLang(tr.cat.Lang(), r.URL.Query().Get("err")),
		Action:  "/revert",
		Submit:  tr.t("revert.submit"),
		// 回管理页对一个非管理员是死路（他根本没有那一页，点了吃一个不解释的 303）。
		NavHref:  "/",
		NavLabel: tr.t("revert.nav"),
	}
	if len(choices) > 0 {
		view.Choices = make([]render.AdminChoice, 0, len(choices))
		view.ChoiceName = "to-rev"
		view.ChoiceLegend = tr.t("revert.legend")
		// 只有**真的收起过组名**才说这句（判据：存在一行 SameGroups）。全部候选
		// 都列了组名的时候，这一句是在解释一个页面上根本没发生的现象。
		for _, c := range choices {
			if c.SameGroups {
				view.ChoiceNote = tr.t("revert.choice.note")
				break
			}
		}
		selected := choices[0].Rev
		if want, ok := parseRevertRev(r.URL.Query().Get("to-rev")); ok {
			for _, c := range choices {
				if c.Rev == want {
					selected = want
					break
				}
			}
		}
		for _, c := range choices {
			view.Choices = append(view.Choices, render.AdminChoice{
				Value: fmt.Sprintf("%d", c.Rev), Label: s.choiceLabel(tr, c),
				// 预选**最新一份快照**（列表降序，所以是 i==0）。
				//
				// 这一条推得出来是因为 WriteSnapshot 在**写之前**拍：写完 rev3 之后
				// 盘上是 rev3，而快照里最新的那一份是 rev2——**正是上一次改动之前的样子**，
				// 而人点进这一页的绝大多数原因是"刚才那次改动不对"。所以"最新"
				// 在这里不是"当前"，别把它当成会退成空操作的那一格。
				//
				// （反过来选次新那一格才是错的：那是两次改动之前，人要么不记得它，
				// 要么它已经被下一次改动改过意思了。）
				Checked: c.Rev == selected, Preview: c.Preview,
			})
		}
	} else {
		// 零份快照时**整张表单都不画**：一个只有按钮的空表单，点了只会把人送到
		// 一条没有出路的 POST（而那把键还得在页面上说人话，白白多一次往返）。
		view.NoForm = true
	}
	page, err := s.deps.Render.AdminActionPage(view, s.langOf(r, id))
	if err != nil {
		writeInternalError(w, err)
		return
	}
	s.writePage(w, r, page)
}

// handleRevertForm 是第二步：**不自写落盘判据**，走 revertLocked——与
// POST /api/v1/revert 同一个。差别只在怎么读入、怎么答出。
func (s *Server) handleRevertForm(w http.ResponseWriter, r *http.Request) {
	id, ok := s.selfProfileOnly(w, r)
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	if err := r.ParseForm(); err != nil {
		writeFieldErrors(w, http.StatusUnprocessableEntity,
			[]fieldError{{Kind: apierr.BodyUnreadable, Field: "body", Reason: "表单读不出来"}})
		return
	}
	if n := len(r.Form["to-rev"]); n > 1 {
		writeFieldErrors(w, http.StatusUnprocessableEntity,
			[]fieldError{{Kind: apierr.FieldDuplicate, Field: "to-rev", Reason: "同一个字段只能出现一次"}})
		return
	}
	rev, ok := parseRevertRev(r.FormValue("to-rev"))
	if !ok {
		redirectRevertErr(w, "badsnap")
		return
	}
	// actor 就是这一份自己：这一页不接受申报，所以历史里的 actor 只能是它。
	if len(r.Form["preview-base"]) > 1 {
		writeFieldErrors(w, http.StatusUnprocessableEntity,
			[]fieldError{{Kind: apierr.FieldDuplicate, Field: "preview-base", Reason: "同一个字段只能出现一次"}})
		return
	}
	base := r.PostForm.Get("preview-base")
	out, err := s.revertLocked(id, id, rev, "web", &base)
	if err != nil {
		// **绝不说成功**：这一支里书签有可能已经写下去了（历史追加失败之类），
		// 说失败会让人再点一次，而 revert 再点一次就是又一个新版本。
		fmt.Fprintf(os.Stderr, "revert form failed profile=%s to=%d: %v\n", id, rev, err)
		writeInternalError(w, err)
		return
	}
	switch {
	case out.PreviewStale:
		http.Redirect(w, r, "/revert?err=revertstale&to-rev="+strconv.FormatInt(rev, 10), http.StatusSeeOther)
	case out.UnreadableTarget:
		redirectRevertErr(w, "gone")
	case out.NotFound:
		// 页面上给过的那个号，到这一刻已经不在了（被别人退掉，或被裁剪掉了）。
		redirectRevertErr(w, "gone")
	case out.SnapFailed:
		// 什么都没变——这一支要说清"没变"，否则人会以为退了一半。
		redirectRevertErr(w, "nosnap")
	default:
		redirectProfile(w)
	}
}
