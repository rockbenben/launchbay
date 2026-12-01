package render

import (
	"os"
	"strings"
	"testing"
)

// 机器不可达时的那条添加要进待办，重放要按盘上现状对账（2026-10-24）。
//
// 之前只认 `navigator.onLine === false`：Wi-Fi 还在、NAS 不在时只报一句错，
// 关掉浮层这次输入就没了。现在网络错误也进同一个待办；重放时先看盘上是否
// 已经有这个条目/分组，避免“请求其实写进去了、只是响应丢了”被写成第二条。
func Test离线待办_网络错误也进队列且重放对账(t *testing.T) {
	js, err := os.ReadFile("web/app.js")
	if err != nil {
		t.Fatal(err)
	}
	src := string(js)
	for _, want := range []string{
		"e.network = true",
		"if (e.network) {",
		"if (!enqueue({ gid: g.gid, ops: g.ops, value })) {",
		"app.netQueued",
		"app.offline.retry",
		// 重放对账：同 id 不同 URL → 保留冲突；同 id 同 URL 或同组同 URL → 算已到；
		// 组已在就跳过建组那一条 op。
		"if (existingURL !== undefined && existingURL !== entry.value.url) {",
		"if (existingURL === entry.value.url || (items && [...items.values()].includes(entry.value.url))) {",
		"const ops = items ? [] : (entry.ops || []);",
	} {
		if !strings.Contains(src, want) {
			t.Errorf("app.js 里少了 %q：网络错误的待办/对账逻辑被拆掉了", want)
		}
	}
}

// 机器暂时连不上、但浏览器仍在线时，自动重放不会发生（那只挂在 `online` 事件上）；
// 唯一出路是待办里的「补进去」。文案不许再承诺“等它回来会自己补”，否则用户会
// 等着一个不会发生的动作，以为书签丢了。
func Test离线待办_文案不承诺机器自愈(t *testing.T) {
	src := string(AppJS())
	for _, bad := range []string{"等它回来会自己补", "网络通了会自动补"} {
		if strings.Contains(src, bad) {
			t.Errorf("app.js 仍承诺自动补：%q（机器回来不会触发 online 事件）", bad)
		}
	}
	for _, want := range []string{"等它回来点「补进去」", "浏览器重新联网时会自动补"} {
		if !strings.Contains(src, want) {
			t.Errorf("app.js 缺少 %q：待办的出路没有说清", want)
		}
	}
}
