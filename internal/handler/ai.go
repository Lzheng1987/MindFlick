// Package handler AI 助手处理器：调用火山引擎大语言模型生成导图/动画
package handler

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"naotu/internal/config"
	"naotu/internal/db"
	"naotu/internal/router"
)

// AIHandler AI 助手
type AIHandler struct {
	client *http.Client
	repo   *db.UserConfigRepo
}

// NewAIHandler 构造
func NewAIHandler() *AIHandler {
	return &AIHandler{client: &http.Client{Timeout: 1200e9}, repo: db.NewUserConfigRepo()}
}

// Register 注册路由
func (h *AIHandler) Register(r *router.Router) {
	r.POST("/api/ai/chat", h.Chat)
	r.POST("/api/ai/test", h.Test)
}

// chatRequest AI 对话请求
type chatRequest struct {
	Prompt  string `json:"prompt"`            // 用户输入
	Mode    string `json:"mode"`              // mindmap | animation
	Context string `json:"context,omitempty"` // 当前脑图 JSON（动画模式用于参考）
}

// Chat 调用大模型生成内容
// POST /api/ai/chat  body: {"prompt":"...", "mode":"mindmap|animation", "context":"..."}
// 返回: {"content": "...", "mode": "..."}
func (h *AIHandler) Chat(w http.ResponseWriter, r *http.Request, _ router.Params) {
	var req chatRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return
	}
	if strings.TrimSpace(req.Prompt) == "" {
		writeError(w, http.StatusBadRequest, "prompt is required")
		return
	}

	cfg := loadConfig(h.repo)
	llm := activeLLM(cfg)
	if llm == nil {
		writeError(w, http.StatusBadRequest, "AI 未启用，请在设置中配置大模型接口信息")
		return
	}

	// 根据模式构建系统提示词
	systemPrompt := h.buildSystemPrompt(req.Mode, req.Context)

	// 动画模式需要更多 token（快照数量多），导图模式 4096 足够
	maxTokens := 4096
	if req.Mode == "animation" {
		maxTokens = 8192
	}

	// 调用大模型接口（OpenAI 兼容格式）
	content, err := h.callLLM(llm, systemPrompt, req.Prompt, maxTokens)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "AI 调用失败: "+err.Error())
		return
	}

	// 清理可能存在的 markdown 代码块标记
	content = cleanCodeFence(content)

	writeJSON(w, http.StatusOK, map[string]any{
		"content": content,
		"mode":    req.Mode,
	})
}

// Test 测试大模型配置是否正确
// POST /api/ai/test  body: {"provider":"volcano|hunyuan|qwen|openai", "api_key":"...", "model":"...", "api_url":"..."}
// 字段留空或为 "******" 时使用已保存配置，便于在不重新输入密钥的情况下测试
func (h *AIHandler) Test(w http.ResponseWriter, r *http.Request, _ router.Params) {
	var req struct {
		Provider string `json:"provider"`
		APIKey   string `json:"api_key"`
		Model    string `json:"model"`
		APIURL   string `json:"api_url"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return
	}

	provider := strings.ToLower(strings.TrimSpace(req.Provider))
	if provider == "" {
		provider = "volcano"
	}
	if !isKnownLLMProvider(provider) {
		writeError(w, http.StatusBadRequest, "未知的大模型 provider: "+req.Provider)
		return
	}

	cfg := loadConfig(h.repo)
	savedKey, savedModel, savedURL := savedLLM(cfg, provider)

	// 解析 API Key：留空或 ****** 表示沿用已保存配置
	apiKey := strings.TrimSpace(req.APIKey)
	if apiKey == "" || apiKey == "******" {
		apiKey = savedKey
	}
	if apiKey == "" {
		writeError(w, http.StatusBadRequest, "API Key 未配置")
		return
	}

	// 解析模型 ID（留空时使用已保存配置或各服务商默认模型）
	defaultBase, defaultModel := providerDefaults(provider)
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = savedModel
	}
	if model == "" {
		model = defaultModel
	}

	// 解析 API URL
	apiURL := strings.TrimSpace(req.APIURL)
	if apiURL == "" {
		apiURL = savedURL
	}

	testCfg := &llmProviderConfig{
		Provider:     provider,
		APIKey:       apiKey,
		Model:        model,
		APIURL:       apiURL,
		DefaultBase:  defaultBase,
		DefaultModel: defaultModel,
	}

	// 发送一个简短测试请求
	content, err := h.callLLM(testCfg,
		"你是配置测试助手，请直接回复：配置测试成功。",
		"测试", 256)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"success": false,
			"message": "测试失败：" + err.Error(),
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"success": true,
		"message": "测试成功，模型响应：" + strings.TrimSpace(content),
	})
}

// buildSystemPrompt 根据模式构建系统提示词
func (h *AIHandler) buildSystemPrompt(mode, context string) string {
	switch mode {
	case "mindmap":
		return `你是一个思维导图生成助手。根据用户的描述，生成一个思维导图的 JSON 结构。
要求：
1. 只返回纯 JSON，不要包含任何解释文字或 markdown 代码块标记
2. JSON 格式如下：
{"id":"root","topic":"中心主题","theme":"classic","bg":"light","children":[{"id":"n1","topic":"子主题1","direction":"right","children":[]},{"id":"n2","topic":"子主题2","direction":"left","children":[]}]}
3. 根节点的直接子节点必须设置 direction 字段为 "left" 或 "right"，并左右均衡分布
4. 各级子节点数量根据主题内容自行决定，层级合理即可
5. topic 简洁明了
6. id 使用 "root" 或 "n_" 加随机字符串`


	case "animation":
		ctxInfo := ""
		if strings.TrimSpace(context) != "" {
			ctxInfo = "\n\n当前思维导图结构（生成的快照必须基于此结构的真实节点 id）：\n" + context
		}
		return `你是一个思维导图动画快照生成助手。根据用户的描述，为思维导图生成一系列"逐级展开+逐一解说"的动画快照序列。

【核心规则：collapsed 字段】
- state.collapsed 是一个映射，键为节点 id，值为 true，表示该节点被折叠（其所有子节点隐藏不显示）
- 不在 collapsed 中的节点都是展开的（子节点可见）
- 根节点永远不要加入 collapsed

【快照序列设计要求】
1. 快照1（总览）：
   - 显示根节点和所有一级节点，其它级别节点全部隐藏
   - 实现：把所有一级节点加入 collapsed（折叠它们的子节点）
   - selectedId 设为根节点 id
   - narration 介绍整个思维导图的主题和总体结构
   - view.scale 设为 0.7（总览视角较高，能看到全貌）

2. 从快照2开始，逐级展开选中节点并解说：
   - 按逻辑顺序逐个选中一级节点，展开当前选中的一级节点（从 collapsed 中移除它，显示其二级子节点），解说该一级节点的内容
   - 接着选中刚展开的二级节点，展开它（从 collapsed 中移除，显示三级子节点），解说该二级节点
   - 如此逐级深入，选中并展开当前分支的下一级，逐一解说介绍
   - 一条分支介绍完后，回到下一个一级节点，重复逐级展开+解说的过程

3. 最后一个快照（总结，必须生成，优先级最高）：
   - 所有节点全部展开（state.collapsed 设为空 {}，显示完整导图全貌）
   - selectedId 设为根节点 id
   - view.scale 设为 0.6（高视角，能看到整体全局）
   - view.tx=0, view.ty=0（根节点居中）
   - narration 为总结性发言，概括整个思维导图的核心内容、关键要点和整体逻辑，3-5 句话
   - 重要：若 token 预算紧张，宁可精简中间节点的解说（合并同层级节点、减少解说句数），也必须保证最后生成此总结快照

4. 视角控制（view.scale 智能调整）：
   - 展开的层级越多，scale 越小（视角越高/拉远，能看到更多节点）
   - 介绍末级节点（叶子节点）时，scale 增大（视角拉低/拉近，聚焦细节）
   - 建议：根节点总览 scale=0.7，展开一级 scale=0.8，展开二级 scale=0.9，展开三级 scale=1.0，介绍末级节点 scale=1.1
   - view.tx 和 view.ty 控制平移，使当前选中的节点居中显示。根节点居中时 tx=0,ty=0；选中其它节点时，根据节点在导图中的大致位置估算 tx/ty 让其居中（右侧节点 tx 为负数，左侧节点 tx 为正数，上方节点 ty 为正数，下方节点 ty 为负数）

5. 解说要求：
   - 每个快照的 narration 必须解说当前 selectedId 对应节点的内容，简洁明了，2-4 句话
   - 解说要体现节点之间的逻辑关系和层次

【输出格式】
1. 只返回纯 JSON 数组，不要包含任何解释文字或 markdown 代码块标记
2. 每个快照格式：
{"name":"快照名称","delay":5000,"narration":"解说文字","state":{"selectedId":"节点id","collapsed":{},"positions":{},"view":{"scale":0.8,"tx":0,"ty":0}}}
3. delay 单位毫秒，默认 5000（5秒）
4. positions 留空 {} 即可
5. 快照数量根据导图层级和节点数决定，确保每个节点都被选中介绍过，最后必须包含一个总结快照` + ctxInfo

	default:
		return "你是一个智能助手，请根据用户的输入给出有帮助的回答。"
	}
}

// llmProviderConfig 统一的大模型调用参数（各服务商均使用 OpenAI 兼容接口）
type llmProviderConfig struct {
	Provider     string // volcano / hunyuan / qwen / openai
	APIKey       string
	Model        string
	APIURL       string
	DefaultBase  string
	DefaultModel string
}

func isKnownLLMProvider(provider string) bool {
	switch provider {
	case "volcano", "hunyuan", "qwen", "openai":
		return true
	}
	return false
}

// providerDefaults 返回各服务商的默认接口地址与默认模型
func providerDefaults(provider string) (defaultBase, defaultModel string) {
	switch provider {
	case "hunyuan":
		return "https://api.hunyuan.cloud.tencent.com/v1", "hunyuan-turbos-latest"
	case "qwen":
		return "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-plus"
	case "openai":
		return "https://api.openai.com/v1", "gpt-4o-mini"
	default:
		return "https://ark.cn-beijing.volces.com/api/v3", "doubao-pro-32k"
	}
}

// activeLLM 按优先级选取已启用且配置了 API Key 的大模型（火山引擎优先）
func activeLLM(cfg *config.Config) *llmProviderConfig {
	type candidate struct {
		provider string
		enabled  bool
		apiKey   string
		model    string
		apiURL   string
	}
	candidates := []candidate{
		{"volcano", cfg.VolcanoLLM.Enabled, cfg.VolcanoLLM.APIKey, cfg.VolcanoLLM.Model, cfg.VolcanoLLM.APIURL},
		{"hunyuan", cfg.HunyuanLLM.Enabled, cfg.HunyuanLLM.APIKey, cfg.HunyuanLLM.Model, cfg.HunyuanLLM.APIURL},
		{"qwen", cfg.QwenLLM.Enabled, cfg.QwenLLM.APIKey, cfg.QwenLLM.Model, cfg.QwenLLM.APIURL},
		{"openai", cfg.OpenAILLM.Enabled, cfg.OpenAILLM.APIKey, cfg.OpenAILLM.Model, cfg.OpenAILLM.APIURL},
	}
	for _, c := range candidates {
		if c.enabled && c.apiKey != "" {
			defaultBase, defaultModel := providerDefaults(c.provider)
			return &llmProviderConfig{
				Provider:     c.provider,
				APIKey:       c.apiKey,
				Model:        c.model,
				APIURL:       c.apiURL,
				DefaultBase:  defaultBase,
				DefaultModel: defaultModel,
			}
		}
	}
	return nil
}

// savedLLM 读取指定 provider 已保存的配置
func savedLLM(cfg *config.Config, provider string) (apiKey, model, apiURL string) {
	switch provider {
	case "hunyuan":
		return cfg.HunyuanLLM.APIKey, cfg.HunyuanLLM.Model, cfg.HunyuanLLM.APIURL
	case "qwen":
		return cfg.QwenLLM.APIKey, cfg.QwenLLM.Model, cfg.QwenLLM.APIURL
	case "openai":
		return cfg.OpenAILLM.APIKey, cfg.OpenAILLM.Model, cfg.OpenAILLM.APIURL
	default:
		return cfg.VolcanoLLM.APIKey, cfg.VolcanoLLM.Model, cfg.VolcanoLLM.APIURL
	}
}

// callLLM 调用大模型（OpenAI 兼容格式）
// 遇 429 限流时自动重试（指数退避），最多重试 3 次
func (h *AIHandler) callLLM(c *llmProviderConfig, systemPrompt, userPrompt string, maxTokens int) (string, error) {
	apiURL := resolveChatURL(c.APIURL, c.DefaultBase)
	model := c.Model
	if model == "" {
		model = c.DefaultModel
	}

	payload := map[string]any{
		"model": model,
		"messages": []map[string]string{
			{"role": "system", "content": systemPrompt},
			{"role": "user", "content": userPrompt},
		},
		"temperature": 0.7,
		"max_tokens":  maxTokens,
		"stream":      false,
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}

	// 指数退避重试：1s -> 2s -> 4s，最多 3 次
	const maxRetries = 3
	var lastErr error
	for attempt := 0; attempt <= maxRetries; attempt++ {
		if attempt > 0 {
			backoff := time.Duration(1<<(attempt-1)) * time.Second
			time.Sleep(backoff)
		}
		content, retryable, err := h.doLLMRequest(apiURL, c.APIKey, body)
		if err == nil {
			return content, nil
		}
		lastErr = err
		// 仅对 429 限流重试，其他错误立即返回
		if !retryable {
			return "", err
		}
	}
	return "", lastErr
}

// doLLMRequest 执行单次 LLM 请求
// retryable=true 表示该错误可重试（如 429 限流）
func (h *AIHandler) doLLMRequest(apiURL, apiKey string, body []byte) (content string, retryable bool, err error) {
	req, err := http.NewRequest("POST", apiURL, bytes.NewReader(body))
	if err != nil {
		return "", false, err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", "application/json")

	resp, err := h.client.Do(req)
	if err != nil {
		// 网络错误/超时，不重试（超时说明 LLM 处理时间过长，重试只会叠加超时导致前端 300s 超时）
		return "", false, err
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", false, err
	}

	// 429 限流：可重试
	if resp.StatusCode == http.StatusTooManyRequests {
		return "", true, fmt.Errorf("ark API returned %d: %s", resp.StatusCode, string(respBody))
	}
	// 其他非 200 状态码：不重试
	if resp.StatusCode != http.StatusOK {
		return "", false, fmt.Errorf("ark API returned %d: %s", resp.StatusCode, string(respBody))
	}

	// 解析 OpenAI 兼容响应
	var result struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
		Error *struct {
			Message string `json:"message"`
			Type    string `json:"type"`
		} `json:"error"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		return "", false, fmt.Errorf("parse response: %w", err)
	}
	if result.Error != nil {
		return "", false, fmt.Errorf("%s: %s", result.Error.Type, result.Error.Message)
	}
	if len(result.Choices) == 0 {
		return "", false, fmt.Errorf("no choices in response")
	}
	return result.Choices[0].Message.Content, false, nil
}

// cleanCodeFence 清除可能存在的 markdown 代码块标记 ```json ... ```
func cleanCodeFence(s string) string {
	s = strings.TrimSpace(s)
	// 去除开头的 ```json 或 ```
	if strings.HasPrefix(s, "```") {
		// 找到第一个换行
		idx := strings.Index(s, "\n")
		if idx > 0 {
			s = s[idx+1:]
		}
	}
	// 去除结尾的 ```
	if strings.HasSuffix(s, "```") {
		s = s[:len(s)-3]
	}
	return strings.TrimSpace(s)
}

// resolveChatURL 将用户填写的 API URL 规整为完整的 chat/completions 端点。
// 兼容以下常见填写方式：
//   - 留空                            -> 使用各服务商默认地址
//   - .../v1                          -> 追加 /chat/completions
//   - .../v1/                         -> 去尾斜杠后追加 /chat/completions
//   - .../v1/responses                -> 去掉 /responses 后追加 /chat/completions
//   - .../v1/chat/completions         -> 直接使用（不再追加）
func resolveChatURL(raw, defaultBase string) string {
	u := strings.TrimSpace(raw)
	if u == "" {
		u = defaultBase
	}
	u = strings.TrimRight(u, "/")
	// 已是完整端点，直接返回
	if strings.HasSuffix(u, "/chat/completions") {
		return u
	}
	// 误填 /responses（Ark 的 Responses API 端点，非 OpenAI 兼容格式）
	if strings.HasSuffix(u, "/responses") {
		u = u[:len(u)-len("/responses")]
	}
	return u + "/chat/completions"
}
