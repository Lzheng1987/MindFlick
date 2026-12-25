// Package mcp 提供 Model Context Protocol (SSE) 服务器，
// 使 WorkBuddy、豆包、千问等 AI 助手能够通过 MCP 工具调用本应用：
// 创建/查询/管理思维导图、用大模型一键生成导图与动画快照，并生成视频导出任务 URL。
package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/mark3labs/mcp-go/mcp"
	"github.com/mark3labs/mcp-go/server"

	"naotu/internal/db"
	"naotu/internal/model"
)

const (
	serverName = "mindflick-mcp"
	version    = "1.0.0"
)

// NewSSEHandler 构建并返回一个已挂载全部工具的 HTTP+SSE 处理器。
// 建议在路由中挂载到 /mcp/ 前缀路径（如 mux.Handle("/mcp/", sseHandler)）。
// 端点：/mcp/sse（事件流）、/mcp/message（发送消息）。
func NewSSEHandler() (http.Handler, error) {
	sse := server.NewSSEServer(
		buildServer(),
		server.WithStaticBasePath("/mcp"),
		server.WithSSEDisableLocalhostProtection(true),
	)
	return sse, nil
}

// ServeStdio 以 stdio 模式运行 MCP 服务器（JSON-RPC 走 stdin/stdout）。
// 供本地客户端（如 Claude Desktop、Cline、WorkBuddy 等）以「命令方式」接入：
//   命令: MindFlick.exe   参数: -mcp-stdio
// 阻塞直到 stdin 关闭或收到终止信号。
func ServeStdio() error {
	return server.ServeStdio(buildServer())
}

// buildServer 创建并注册全部 MCP 工具，供 SSE / stdio 两种传输复用。
func buildServer() *server.MCPServer {
	mcps := server.NewMCPServer(
		serverName,
		version,
		server.WithToolCapabilities(false),
	)

	repo := db.NewMindMapRepo()

	mcps.AddTool(createMindMapTool, newCreateMindMapHandler(repo))
	mcps.AddTool(listMindMapsTool, newListMindMapsHandler(repo))
	mcps.AddTool(getMindMapTool, newGetMindMapHandler(repo))
	mcps.AddTool(updateMindMapTool, newUpdateMindMapHandler(repo))
	mcps.AddTool(deleteMindMapTool, newDeleteMindMapHandler(repo))
	mcps.AddTool(generateMindMapTool, newGenerateMindMapHandler(repo))
	mcps.AddTool(generateAnimationTool, newGenerateAnimationHandler(repo))
	mcps.AddTool(exportVideoTool, newExportVideoHandler(repo))

	return mcps
}

// ---- 参数提取辅助 ----

func str(args any, key string) string {
	if m, ok := args.(map[string]interface{}); ok {
		if v, ok := m[key].(string); ok {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func num(args any, key string) (int64, error) {
	m, ok := args.(map[string]interface{})
	if !ok {
		return 0, fmt.Errorf("参数格式错误")
	}
	v, ok := m[key]
	if !ok || v == nil {
		return 0, fmt.Errorf("缺少必填参数 %s", key)
	}
	switch n := v.(type) {
	case float64:
		return int64(n), nil
	case json.Number:
		return n.Int64()
	default:
		return 0, fmt.Errorf("参数 %s 应为数字", key)
	}
}

// parseRoot 解析 root_json 字符串为导图根节点
func parseRoot(raw string) (*model.Node, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	var root model.Node
	if err := json.Unmarshal([]byte(raw), &root); err != nil {
		return nil, fmt.Errorf("root_json 解析失败: %w", err)
	}
	return &root, nil
}

// ensureRootID 保证根节点存在且有 id
func ensureRootID(root *model.Node, title string) *model.Node {
	if root == nil {
		root = &model.Node{Topic: title}
	}
	if root.ID == "" {
		root.ID = "root_" + randHex(8)
	}
	return root
}

// ---- 工具处理器 ----

func newCreateMindMapHandler(repo *db.MindMapRepo) func(context.Context, mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return func(_ context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		args := req.Params.Arguments
		title := str(args, "title")
		if title == "" {
			title = "新建脑图"
		}
		root, err := parseRoot(str(args, "root_json"))
		if err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		m := &model.MindMap{
			Title: title,
			Root:  ensureRootID(root, title),
		}
		if err := repo.Create(m); err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		return mcp.NewToolResultJSON(map[string]any{
			"id":    m.ID,
			"title": m.Title,
		})
	}
}

func newListMindMapsHandler(repo *db.MindMapRepo) func(context.Context, mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return func(_ context.Context, _ mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		list, err := repo.List()
		if err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		items := make([]map[string]any, 0, len(list))
		for _, m := range list {
			items = append(items, map[string]any{
				"id":    m.ID,
				"title": m.Title,
			})
		}
		return mcp.NewToolResultJSON(map[string]any{"data": items})
	}
}

func newGetMindMapHandler(repo *db.MindMapRepo) func(context.Context, mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return func(_ context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		id, err := num(req.Params.Arguments, "id")
		if err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		m, err := repo.Get(id)
		if err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		return mcp.NewToolResultJSON(m)
	}
}

func newUpdateMindMapHandler(repo *db.MindMapRepo) func(context.Context, mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return func(_ context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		args := req.Params.Arguments
		id, err := num(args, "id")
		if err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		m, err := repo.Get(id)
		if err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		if t := str(args, "title"); t != "" {
			m.Title = t
		}
		if raw := str(args, "root_json"); raw != "" {
			root, perr := parseRoot(raw)
			if perr != nil {
				return mcp.NewToolResultError(perr.Error()), nil
			}
			m.Root = ensureRootID(root, m.Title)
		}
		if err := repo.Update(m); err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		return mcp.NewToolResultJSON(map[string]any{"id": m.ID, "title": m.Title})
	}
}

func newDeleteMindMapHandler(repo *db.MindMapRepo) func(context.Context, mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return func(_ context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		id, err := num(req.Params.Arguments, "id")
		if err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		if err := repo.Delete(id); err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		return mcp.NewToolResultJSON(map[string]any{"deleted": true, "id": id})
	}
}

// newGenerateMindMapHandler 由 MCP 客户端按导图结构规范（见工具 root_json 描述）
// 生成导图 JSON 后传入，系统校验并写入数据库，不调用本地大模型接口。
func newGenerateMindMapHandler(repo *db.MindMapRepo) func(context.Context, mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return func(_ context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		args := req.Params.Arguments
		raw := str(args, "root_json")
		if raw == "" {
			return mcp.NewToolResultError("缺少必填参数 root_json（请按导图结构规范生成后传入）"), nil
		}
		root, perr := parseRoot(raw)
		if perr != nil {
			return mcp.NewToolResultError("root_json 不是合法导图 JSON: " + perr.Error()), nil
		}
		title := str(args, "title")
		if title == "" {
			title = root.Topic
		}
		if title == "" {
			title = "生成的脑图"
		}
		m := &model.MindMap{Title: title, Root: ensureRootID(root, title)}
		if err := repo.Create(m); err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		return mcp.NewToolResultJSON(m)
	}
}

// newGenerateAnimationHandler 由 MCP 客户端按动画快照规范（见工具 snapshots_json 描述）
// 生成快照 JSON 数组后传入，系统校验并写入该导图，不调用本地大模型接口。
func newGenerateAnimationHandler(repo *db.MindMapRepo) func(context.Context, mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return func(_ context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		args := req.Params.Arguments
		id, err := num(args, "id")
		if err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		m, err := repo.Get(id)
		if err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		raw := str(args, "snapshots_json")
		if raw == "" {
			return mcp.NewToolResultError("缺少必填参数 snapshots_json（请按动画快照规范生成后传入）"), nil
		}
		var snaps []model.Snapshot
		if err := json.Unmarshal([]byte(raw), &snaps); err != nil {
			return mcp.NewToolResultError("snapshots_json 不是合法快照 JSON 数组: " + err.Error()), nil
		}
		if len(snaps) == 0 {
			return mcp.NewToolResultError("快照数组不能为空"), nil
		}
		if m.Root == nil {
			m.Root = &model.Node{ID: "root_" + randHex(8)}
		}
		m.Root.Snapshots = snaps
		if err := repo.Update(m); err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		return mcp.NewToolResultJSON(map[string]any{
			"id":        m.ID,
			"title":     m.Title,
			"snapshots": len(snaps),
		})
	}
}

func newExportVideoHandler(repo *db.MindMapRepo) func(context.Context, mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return func(_ context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		id, err := num(req.Params.Arguments, "id")
		if err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		m, err := repo.Get(id)
		if err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
		playURL := "/mcp/play/" + strconv.FormatInt(id, 10)
		return mcp.NewToolResultJSON(map[string]any{
			"id":       m.ID,
			"title":    m.Title,
			"play_url": playURL,
			"hint":     "请在浏览器中打开 play_url，页面会自动播放动画；点击页面上的“开始录制”即可将该动画导出为 webm 视频，录完可下载。",
		})
	}
}