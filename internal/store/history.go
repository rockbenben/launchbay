package store

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
)

// ByValues 是 spec §4.6 的渠道枚举。它是调用方自报的口径，只用于历史
// 筛选与界面展示，**不参与任何权限判定**——所以校验它是为了数据整洁，
// 不是为了安全；别在这条路上长出"未知 by 拒绝启动"之类的东西。
//
// "cli" 是本案补的缺口：§4.6 原枚举没覆盖"人在终端跑 CLI"这一渠道，
// revert 的自报头 X-LB-By 就要用它（Task 13 把它写回 spec；openapi.json
// 的 by 枚举照六个值写）。
var ByValues = []string{"ai", "bookmarklet", "extension", "web", "import", "cli"}

func ValidBy(by string) bool {
	for _, v := range ByValues {
		if v == by {
			return true
		}
	}
	return false
}

// HistoryOp 只记"做了什么、对哪个路径"。没有 value 字段是刻意的：
// 一旦有了它，日志就变成第二份书签数据（还会带出 URL 与备注）。
type HistoryOp struct {
	Op   string `json:"op"`
	Path string `json:"path"`
}

// HistoryEntry 的字段顺序就是 jsonl 的键顺序（同 §4.3 的写出契约）。
type HistoryEntry struct {
	At      string      `json:"at"`
	Profile string      `json:"profile"`
	Actor   string      `json:"actor"`
	By      string      `json:"by"`
	Rev     int64       `json:"rev"`
	Ops     []HistoryOp `json:"ops"`
}

// AppendHistory 用 O_APPEND 追加一行。它不是原子写：jsonl 是只增的审计线，
// 整档重写反而会在写坏时丢掉全部历史。半行的最坏后果是丢最后一条，
// ReadHistory 会跳过它。
func (s *Store) AppendHistory(e HistoryEntry) error {
	if e.Ops == nil {
		e.Ops = []HistoryOp{}
	}
	line, err := EncodeJSONL(e)
	if err != nil {
		return fmt.Errorf("编码历史行: %w", err)
	}
	f, err := os.OpenFile(s.HistoryPath(), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return fmt.Errorf("开 %s: %w", s.HistoryPath(), err)
	}
	if _, err := f.Write(line); err != nil {
		_ = f.Close()
		return fmt.Errorf("写历史: %w", err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("关历史文件: %w", err)
	}
	return nil
}

// ReadHistory 返回**最新在前**的列表，"最新"按文件顺序倒过来算。
//
// 不按 rev 排：rev 是每个档案自己的计数器，dad 的 rev 5 与 mom 的 rev 9
// 之间没有先后关系，跨档案按 rev 排会把审计线搅乱。
// profile 为空 = 全部；limit<=0 = 不限。坏行跳过，整文件读不了才报错。
func (s *Store) ReadHistory(profile string, limit int) ([]HistoryEntry, error) {
	entries, _, err := s.ReadHistoryWithTotal(profile, limit)
	return entries, err
}

// ReadHistoryWithTotal 同一次扫描中统计匹配的有效行数，只保留 limit 指定的最近记录。
func (s *Store) ReadHistoryWithTotal(profile string, limit int) ([]HistoryEntry, int, error) {
	f, err := os.Open(s.HistoryPath())
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, 0, nil
		}
		return nil, 0, fmt.Errorf("读 %s: %w", s.HistoryPath(), err)
	}
	defer f.Close()

	var out []HistoryEntry
	oldest, total := 0, 0
	// 用 bufio.Reader 而不是 Scanner：Scanner 有行长上限，超限是
	// ErrTooLong **且不可恢复**——一条超长行就让整档历史读不出来，
	// 正是"坏一行不许坏全家"反着来的方向（评审 Important #2）。
	// ReadBytes 没有上限，行长多少就吃多少，坏行只剩"解不开"一种。
	br := bufio.NewReader(f)
	for {
		line, readErr := br.ReadBytes('\n')
		if trimmed := bytes.TrimSpace(line); len(trimmed) != 0 {
			var e HistoryEntry
			// 解不开就丢这一行，继续读后面的。
			if json.Unmarshal(trimmed, &e) == nil && (profile == "" || e.Profile == profile) {
				total++
				// 环形缓冲区仅保留最新的 limit 条记录（2026-11-09 优化）：
				// 审计线日积月累会长达数万行，即便只查最近 100 条，也避免把全部匹配记录
				// 保留在内存中到最后才截取，将内存占用严格限定在请求条数。
				if limit > 0 && len(out) == limit {
					out[oldest] = e
					oldest = (oldest + 1) % limit
				} else {
					out = append(out, e)
				}
			}
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				break
			}
			return nil, 0, fmt.Errorf("扫历史: %w", readErr)
		}
	}
	// 环形缓冲区中最新的条目位于 oldest 之前，原地翻转两段切片使输出保持“最新在前”。
	slices.Reverse(out[:oldest])
	slices.Reverse(out[oldest:])
	return out, total, nil
}
