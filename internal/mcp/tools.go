package mcp

import (
	"crypto/rand"

	"github.com/mark3labs/mcp-go/mcp"
)

// 工具定义：名称、描述与参数 schema 统一在这里声明，便于审查和对外文档引用。

// 导图结构规范：MCP 客户端据此生成 root_json 后调用 create_mindmap / generate_mindmap
const mindMapSpec = `导图根节点 JSON 字符串，结构如下：
{"id":"root","topic":"中心主题","theme":"classic","bg":"light","children":[{"id":"n1","topic":"子主题","direction":"right","children":[{"id":"n3","topic":"孙主题","children":[]}]},{"id":"n2","topic":"子主题","direction":"left","children":[]}]}
规则：
1. id 字符串唯一，根节点用 "root"，其余建议 "n_"+随机串；children 默认 []
2. 根节点直接子节点必须设置 direction 为 "left" 或 "right"，并左右均衡分布
3. topic 简洁明了；theme 可选 classic/vibrant/forest/elegant/business/candy/ocean；bg 可选 light/dark`

// 动画快照规范：MCP 客户端据此生成 snapshots_json 后调用 generate_animation
const animationSpec = `动画快照 JSON 数组，每个元素为：
{"name":"快照名称","delay":5000,"narration":"解说文字","state":{"selectedId":"节点id","collapsed":{},"positions":{},"view":{"scale":0.8,"tx":0,"ty":0}}}
规则：
1. state.collapsed 是映射 {节点id:true} 表示该节点折叠（其子节点隐藏）；不在其中的节点为展开；根节点永不折叠
2. 快照序列应"逐级展开+逐一解说"：快照1 总览（折叠所有一级节点的子节点, selectedId=根, scale≈0.7）；从快照2 起逐个选中一级节点并逐级展开解说；最后一个快照总结（所有节点展开 collapsed={}, selectedId=根, scale≈0.6, tx=0,ty=0, narration 为总结发言）
3. selectedId 必须为该导图真实存在的节点 id；narration 为该节点内容解说 2-4 句
4. delay 毫秒，默认 5000；positions 通常留空 {}；view.tx/ty 使选中节点大致居中（根节点居中为 0,0）`

var createMindMapTool = mcp.NewTool(
	"create_mindmap",
	mcp.WithDescription("创建一个空白的思维导图，或按导图结构规范传入完整导图 JSON（root_json）。返回新建导图的 id 与 title。"),
	mcp.WithString("title", mcp.Required(), mcp.Description("导图标题")),
	mcp.WithString("root_json", mcp.Description("导图根节点 JSON 字符串。"+mindMapSpec)),
)

var listMindMapsTool = mcp.NewTool(
	"list_mindmaps",
	mcp.WithDescription("列出当前保存的所有思维导图，返回每张导图的 id 与 title。"),
)

var getMindMapTool = mcp.NewTool(
	"get_mindmap",
	mcp.WithDescription("根据 id 获取某张思维导图的完整内容（含节点结构、主题、动画快照等）。"),
	mcp.WithNumber("id", mcp.Required(), mcp.Description("导图 id")),
)

var updateMindMapTool = mcp.NewTool(
	"update_mindmap",
	mcp.WithDescription("更新一张已有思维导图的标题或节点结构（root_json）。未提供的字段保持不变。"),
	mcp.WithNumber("id", mcp.Required(), mcp.Description("导图 id")),
	mcp.WithString("title", mcp.Description("新的标题（可选）")),
	mcp.WithString("root_json", mcp.Description("新的导图根节点 JSON（可选），覆盖原有结构。"+mindMapSpec)),
)

var deleteMindMapTool = mcp.NewTool(
	"delete_mindmap",
	mcp.WithDescription("根据 id 删除一张思维导图。"),
	mcp.WithNumber("id", mcp.Required(), mcp.Description("导图 id")),
)

var generateMindMapTool = mcp.NewTool(
	"generate_mindmap",
	mcp.WithDescription("你应按导图结构规范自行生成导图 JSON，然后通过 root_json 传入；系统校验并保存。系统不会调用任何 AI 接口，请就地完成导图设计。"),
	mcp.WithString("root_json", mcp.Required(), mcp.Description("由你生成的导图根节点 JSON 字符串。"+mindMapSpec)),
	mcp.WithString("title", mcp.Description("导图标题（可选，缺省用 root_json 的中心主题）")),
)

var generateAnimationTool = mcp.NewTool(
	"generate_animation",
	mcp.WithDescription("你应根据目标导图（先用 get_mindmap 获取其节点结构与真实 id）自行设计「逐级展开+解说」动画快照，然后通过 snapshots_json 传入；系统校验并写入该导图。系统不会调用任何 AI 接口，请就地生成快照 JSON 数组。之后可通过 export_video 导出视频。"),
	mcp.WithNumber("id", mcp.Required(), mcp.Description("目标导图 id（先用 get_mindmap 获取节点 id，selectedId 必须使用真实节点 id）")),
	mcp.WithString("snapshots_json", mcp.Required(), mcp.Description("由你生成的快照 JSON 数组字符串。"+animationSpec)),
)

var exportVideoTool = mcp.NewTool(
	"export_video",
	mcp.WithDescription("为指定 id（需已生成动画快照）的思维导图生成一个视频导出任务，返回 play_url。在浏览器打开该地址即可自动播放并把动画录制导出为 webm 视频。"),
	mcp.WithNumber("id", mcp.Required(), mcp.Description("导图 id")),
)

// randHex 返回 n 位随机十六进制字符串，用于生成节点 id
func randHex(n int) string {
	const hexChars = "0123456789abcdef"
	b := make([]byte, n)
	_, _ = rand.Read(b)
	for i, c := range b {
		b[i] = hexChars[c%16]
	}
	return string(b)
}