package model

import "time"

// MindMap 思维导图实体
type MindMap struct {
	ID        int64     `json:"id"`
	Title     string    `json:"title"`
	Root      *Node     `json:"root"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// Node 思维导图节点
type Node struct {
	ID        string   `json:"id"`
	Topic     string   `json:"topic"`
	Direction string   `json:"direction,omitempty"` // left / right，仅根节点子级使用
	Children  []*Node  `json:"children,omitempty"`
	Note      string   `json:"note,omitempty"`
	Style     string   `json:"style,omitempty"` // 单节点样式：primary/success/warning/danger/info/highlight/muted
	Theme     string   `json:"theme,omitempty"` // 仅根节点：整图主题
	Fx        *float64 `json:"fx,omitempty"` // 自由布局横坐标（设置后覆盖自动布局）
	Fy        *float64 `json:"fy,omitempty"` // 自由布局纵坐标
	Collapsed    bool           `json:"collapsed,omitempty"`    // 节点是否折叠
	Bg           string         `json:"bg,omitempty"`           // 仅根节点：画布背景 light/dark
	Snapshots    []Snapshot     `json:"snapshots,omitempty"`    // 仅根节点：动画快照列表
	AnimSettings *AnimSettings  `json:"animSettings,omitempty"` // 仅根节点：动画全局设置
}

// AnimSettings 动画全局设置（仅根节点）
type AnimSettings struct {
	BgMusic  BgMusicConfig `json:"bgMusic"`  // 背景音乐
	Subtitle bool          `json:"subtitle"` // 是否开启字幕
}

// BgMusicConfig 背景音乐配置
type BgMusicConfig struct {
	Type string `json:"type"` // none / url / file
	Src  string `json:"src"`  // URL 或上传文件路径
}

// Snapshot 动画快照
type Snapshot struct {
	ID        string        `json:"id"`
	Name      string        `json:"name"`
	Delay     int64         `json:"delay"`     // 无解说时的停留时长（毫秒）
	Narration string        `json:"narration,omitempty"` // 解说文字（播放时TTS朗读，有时按音频时长停留）
	State     SnapshotState `json:"state"`
}

// SnapshotState 快照状态
type SnapshotState struct {
	SelectedId string             `json:"selectedId"`
	Collapsed  map[string]bool    `json:"collapsed"`
	Positions  map[string]Position `json:"positions"`
	View       ViewState          `json:"view"`
}

// Position 自由布局坐标
type Position struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// ViewState 视图状态
type ViewState struct {
	Scale float64 `json:"scale"`
	Tx    float64 `json:"tx"`
	Ty    float64 `json:"ty"`
}
