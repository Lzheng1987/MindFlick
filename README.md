# MindFlick · 郑同学-脑图工具

一个基于 Go 的单文件思维导图工具：内置 SQLite 存储与前端静态资源，支持脑图编辑、逐级动画解说、TTS 配音、背景音乐、视频导出、AI 辅助生成，并内置 MCP 服务供 AI 助手直接调用。

## 功能特性

- **思维导图编辑**：新建、保存、列表管理，支持左右分支自动布局与节点自由拖拽定位、节点折叠、备注、主题切换、单节点样式、画布明暗背景。
- **导入 / 导出**：支持脑图 JSON 导入导出、导出图片。
- **动画与讲解**：按快照序列逐级展开节点并播放，支持解说字幕、TTS 语音朗读、背景音乐（无 / URL / 本地上传），可在浏览器中录制导出 WebM 视频。
- **AI 助手**：接入火山引擎 Ark（OpenAI 兼容接口），可按描述生成脑图 JSON，或为已有脑图生成「逐级展开 + 逐一解说」的动画快照序列；接口配置通过页面设置面板保存，密钥在读取时自动脱敏。
- **TTS 语音合成**：支持火山引擎 TTS 与 ChatTTS 两种服务，带数据库语音缓存，避免重复合成。
- **MCP 集成**：同时提供 HTTP+SSE 与 stdio 两种传输，供 Claude Desktop、Cline、WorkBuddy 等 AI 客户端直接读写脑图与生成动画。
- **零外部依赖部署**：前端 HTML/CSS/JS 通过 `go:embed` 编入单一可执行文件；数据库使用纯 Go 实现的 SQLite（modernc.org/sqlite），首次启动自动建表并兼容旧库迁移。

## 技术栈

| 层次 | 实现 |
| --- | --- |
| 后端 | Go 1.26.1，标准库 `net/http`，自研轻量路由与中间件（日志 / 恢复 / CORS） |
| 存储 | SQLite（`modernc.org/sqlite`），默认文件 `naotu.db` |
| 前端 | 原生 HTML + CSS + JavaScript，无构建步骤，`go:embed all:web` 内嵌 |
| MCP | `github.com/mark3labs/mcp-go`（SSE / stdio 双模式） |

## 快速开始

环境要求：Go 1.26.1 及以上。

```bash
# 拉取依赖并构建
go build -o MindFlick .

# 启动服务（默认监听 :10007，数据库文件 naotu.db）
./MindFlick

# 浏览器访问
# http://localhost:10007
```

Windows 下可直接运行：

```powershell
go build -o MindFlick.exe .
.\MindFlick.exe
```

### 启动参数

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `-addr` | `:10007` | HTTP 监听地址 |
| `-db` | `naotu.db` | SQLite 数据库文件路径，不存在时自动创建 |
| `-mcp-stdio` | `false` | 以 MCP stdio 模式运行（JSON-RPC 走 stdin/stdout，不启动 HTTP 服务） |

示例：

```bash
./MindFlick -addr :8080 -db ./data/mindflick.db
```

## 配置说明

所有接口配置在页面「设置」面板中填写并保存到数据库（早期版本使用的 `config.json` 已不再读取）：

- **火山引擎 TTS**：启用开关、App ID、Access Token、发音人、Cluster。
- **ChatTTS**：启用开关、API 地址（如 `http://localhost:9880`）、发音人。
- **火山引擎大模型（Ark）**：启用开关、API Key、模型 ID（默认 `doubao-pro-32k`）、API 地址（默认 `https://ark.cn-beijing.volces.com/api/v3`，兼容 `/chat/completions` 完整端点）。
- **动画默认设置**：背景音乐类型与地址、字幕开关。

修改 TTS 配置后会自动清空历史语音缓存，避免使用旧发音人/服务商的缓存结果。密钥类字段在接口返回时以 `******` 脱敏。

## HTTP API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` / `POST` | `/api/mindmaps` | 脑图列表（按更新时间倒序）/ 新建脑图 |
| `GET` / `PUT` / `DELETE` | `/api/mindmaps/:id` | 查询 / 更新 / 删除指定脑图 |
| `GET` / `PUT` | `/api/config` | 读取（脱敏）/ 保存应用配置 |
| `POST` | `/api/tts` | 生成语音，返回 base64 音频 |
| `POST` | `/api/tts/test` | 测试 TTS 配置 |
| `POST` | `/api/ai/chat` | AI 生成脑图或动画快照（`mode`: `mindmap` / `animation`） |
| `POST` | `/api/ai/test` | 测试大模型配置 |
| `POST` | `/api/upload/music` | 上传背景音乐（mp3/wav/ogg/m4a/aac/flac，≤ 20MB） |
| `GET` | `/uploads/` | 访问已上传的音频文件 |

## MCP 接入

### 方式一：SSE（HTTP 服务启动后可用）

在 AI 客户端中配置 SSE 服务地址：

```
http://localhost:10007/mcp/sse
```

消息端点为 `http://localhost:10007/mcp/message`。

### 方式二：stdio（本地桌面客户端）

```json
{
  "mcpServers": {
    "mindflick": {
      "command": "C:/path/to/MindFlick.exe",
      "args": ["-mcp-stdio"]
    }
  }
}
```

### 可用 MCP 工具

| 工具 | 说明 |
| --- | --- |
| `create_mindmap` | 创建脑图（可传入 `root_json`） |
| `list_mindmaps` | 列出全部脑图 |
| `get_mindmap` | 按 ID 获取脑图完整数据 |
| `update_mindmap` | 更新标题或根节点结构 |
| `delete_mindmap` | 删除脑图 |
| `generate_mindmap` | 按导图 JSON 规范写入新脑图 |
| `generate_animation` | 按动画快照规范为指定脑图写入快照序列 |
| `export_video` | 返回 `/mcp/play/<id>` 播放页地址，打开后可自动播放并录制导出 WebM 视频 |

## 目录结构

```text
.
├── main.go                 # 入口：参数解析、内嵌前端、路由与中间件装配、优雅启停
├── go.mod / go.sum         # Go 模块依赖
├── internal/
│   ├── config/             # 配置结构与脱敏逻辑
│   ├── db/                 # SQLite 建表迁移与数据访问
│   ├── handler/            # 脑图、配置、TTS、AI、上传 HTTP 处理器
│   ├── mcp/                # MCP SSE / stdio 服务与工具定义
│   ├── middleware/         # CORS、日志、异常恢复
│   ├── model/              # 脑图、节点、快照等数据模型
│   └── router/             # 轻量路由树（支持 :id 路径参数）
└── web/                    # 前端页面与脚本（编译时内嵌，运行时无需外部文件）
```

> 仓库不包含运行时生成的数据库、上传音频、本地配置和编译产物；首次运行会自动创建所需的数据库与 `uploads/music` 目录。

## 许可证

本项目采用 [MIT License](LICENSE) 开源。
