// Package handler TTS 语音合成处理器
package handler

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"naotu/internal/config"
	"naotu/internal/db"
	"naotu/internal/router"
)

// TTSHandler 语音合成
type TTSHandler struct {
	client  *http.Client
	repo    *db.UserConfigRepo
	cache   *db.TTSCacheRepo
}

// NewTTSHandler 构造
func NewTTSHandler() *TTSHandler {
	return &TTSHandler{client: &http.Client{Timeout: 30e9}, repo: db.NewUserConfigRepo(), cache: db.NewTTSCacheRepo()}
}

// Register 注册路由
func (h *TTSHandler) Register(r *router.Router) {
	r.POST("/api/tts", h.Generate)
	r.POST("/api/tts/test", h.Test)
}

// Generate 生成语音
// POST /api/tts  body: {"text": "...", "voice": "..."}
// 返回: {"audio": "<base64>", "format": "mp3"}
func (h *TTSHandler) Generate(w http.ResponseWriter, r *http.Request, _ router.Params) {
	var req struct {
		Text  string `json:"text"`
		Voice string `json:"voice,omitempty"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return
	}
	if strings.TrimSpace(req.Text) == "" {
		writeError(w, http.StatusBadRequest, "text is required")
		return
	}

	cfg := loadConfig(h.repo)

	// 优先使用火山引擎 TTS
	if cfg.VolcanoTTS.Enabled && cfg.VolcanoTTS.AppID != "" && cfg.VolcanoTTS.AccessToken != "" {
		audio, fmt, err := h.volcanoTTS(req.Text, req.Voice, &cfg.VolcanoTTS)
		if err != nil {
			// 火山失败时尝试 ChatTTS
			if cfg.ChatTTS.Enabled {
				audio2, fmt2, err2 := h.chatTTS(req.Text, req.Voice, &cfg.ChatTTS)
				if err2 == nil {
					writeJSON(w, http.StatusOK, map[string]any{"audio": audio2, "format": fmt2})
					return
				}
			}
			writeError(w, http.StatusInternalServerError, "volcano TTS failed: "+err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"audio": audio, "format": fmt})
		return
	}

	// 其次使用 ChatTTS
	if cfg.ChatTTS.Enabled && cfg.ChatTTS.APIURL != "" {
		audio, fmt, err := h.chatTTS(req.Text, req.Voice, &cfg.ChatTTS)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "chat TTS failed: "+err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"audio": audio, "format": fmt})
		return
	}

	writeError(w, http.StatusBadRequest, "no TTS service enabled, please configure in settings")
}

// Test 测试 TTS 配置是否正确
// POST /api/tts/test  body: {"provider":"volcano|chat", "app_id":"...", "access_token":"...", "api_url":"...", "voice":"..."}
// 字段留空或为 "******" 时使用已保存配置
func (h *TTSHandler) Test(w http.ResponseWriter, r *http.Request, _ router.Params) {
	var req struct {
		Provider    string `json:"provider"`
		AppID       string `json:"app_id"`
		AccessToken string `json:"access_token"`
		APIURL      string `json:"api_url"`
		Voice       string `json:"voice"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return
	}

	cfg := loadConfig(h.repo)
	testText := "你好，这是一个语音合成测试。"

	switch req.Provider {
	case "volcano":
		appID := strings.TrimSpace(req.AppID)
		if appID == "" {
			appID = cfg.VolcanoTTS.AppID
		}
		token := strings.TrimSpace(req.AccessToken)
		if token == "" || token == "******" {
			token = cfg.VolcanoTTS.AccessToken
		}
		voice := strings.TrimSpace(req.Voice)
		if voice == "" {
			voice = cfg.VolcanoTTS.Voice
		}
		if appID == "" || token == "" {
			writeError(w, http.StatusBadRequest, "App ID 或 Access Token 未配置")
			return
		}
		testCfg := &config.VolcanoTTS{
			Enabled:     true,
			AppID:       appID,
			AccessToken: token,
			Voice:       voice,
			Cluster:     cfg.VolcanoTTS.Cluster,
		}
		audio, fmtStr, err := h.volcanoTTS(testText, "", testCfg)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"success": false,
				"message": "测试失败：" + err.Error(),
			})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"success": true,
			"message": "测试成功，已生成语音",
			"audio":   audio,
			"format":  fmtStr,
		})

	case "chat":
		apiURL := strings.TrimSpace(req.APIURL)
		if apiURL == "" {
			apiURL = cfg.ChatTTS.APIURL
		}
		voice := strings.TrimSpace(req.Voice)
		if voice == "" {
			voice = cfg.ChatTTS.Voice
		}
		if apiURL == "" {
			writeError(w, http.StatusBadRequest, "API URL 未配置")
			return
		}
		testCfg := &config.ChatTTS{
			Enabled: true,
			APIURL:  apiURL,
			Voice:   voice,
		}
		audio, fmtStr, err := h.chatTTS(testText, "", testCfg)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"success": false,
				"message": "测试失败：" + err.Error(),
			})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"success": true,
			"message": "测试成功，已生成语音",
			"audio":   audio,
			"format":  fmtStr,
		})

	default:
		writeError(w, http.StatusBadRequest, "未知的 TTS provider: "+req.Provider)
	}
}

// volcanoTTS 调用火山引擎语音合成 HTTP API
// 使用持久化缓存
func (h *TTSHandler) volcanoTTS(text, voiceOverride string, c *config.VolcanoTTS) (string, string, error) {
	voice := c.Voice
	if voiceOverride != "" {
		voice = voiceOverride
	}

	// 查缓存
	if audio, fmtStr, ok := h.cache.GetTTSCache(text, voice, "volcano"); ok {
		return audio, fmtStr, nil
	}

	cluster := c.Cluster
	if cluster == "" {
		cluster = "volcano_tts"
	}

	reqID, err := genReqID()
	if err != nil {
		return "", "", fmt.Errorf("gen reqid: %w", err)
	}

	payload := map[string]any{
		"app": map[string]any{
			"appid":   c.AppID,
			"token":   c.AccessToken,
			"cluster": cluster,
		},
		"user": map[string]any{
			"uid": "naotu",
		},
		"audio": map[string]any{
			"voice_type":  voice,
			"encoding":    "mp3",
			"speed_ratio": 1.0,
		},
		"request": map[string]any{
			"reqid":     reqID,
			"text":      text,
			"text_type": "plain",
			"operation": "query",
		},
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return "", "", err
	}

	req, err := http.NewRequest("POST", "https://openspeech.bytedance.com/api/v1/tts", bytes.NewReader(body))
	if err != nil {
		return "", "", err
	}
	// 火山引擎鉴权格式: Bearer;<token>
	req.Header.Set("Authorization", "Bearer;"+c.AccessToken)
	req.Header.Set("Content-Type", "application/json")

	resp, err := h.client.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", "", err
	}
	if resp.StatusCode != http.StatusOK {
		return "", "", fmt.Errorf("volcano API returned %d: %s", resp.StatusCode, string(respBody))
	}

	var result struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    string `json:"data"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		return "", "", err
	}
	if result.Code != 3000 || result.Data == "" {
		return "", "", fmt.Errorf("volcano TTS error: code=%d msg=%s", result.Code, result.Message)
	}
	// 写缓存
	_ = h.cache.SetTTSCache(text, voice, "volcano", result.Data, "mp3")
	return result.Data, "mp3", nil
}

// chatTTS 调用 ChatTTS 接口
// 使用持久化缓存
// 长文本自动分段合成并拼接 WAV，避免单次 infer_max_new_token 超限
func (h *TTSHandler) chatTTS(text, voiceOverride string, c *config.ChatTTS) (string, string, error) {
	voice := c.Voice
	if voiceOverride != "" {
		voice = voiceOverride
	}

	// 查缓存（按整段文本缓存）
	if audio, fmtStr, ok := h.cache.GetTTSCache(text, voice, "chat"); ok {
		return audio, fmtStr, nil
	}

	// 按句切分长文本：单段超过 MAX_SEG_CHARS 则分段合成
	// ChatTTS 单次推理 token 有限，长文本应分片合成再拼接 WAV
	const MAX_SEG_CHARS = 80
	segments := splitTextForTTS(text, MAX_SEG_CHARS)

	var audioB64, fmtStr string
	if len(segments) <= 1 {
		// 短文本：单次合成
		b, f, err := h.chatTTSSingle(text, voice, c)
		if err != nil {
			return "", "", err
		}
		audioB64, fmtStr = b, f
	} else {
		// 长文本：逐段合成后拼接 WAV
		parts := make([][]byte, 0, len(segments))
		f := "wav"
		for _, seg := range segments {
			b, ff, err := h.chatTTSSingle(seg, voice, c)
			if err != nil {
				return "", "", fmt.Errorf("合成第 %d 段失败: %w", len(parts)+1, err)
			}
			data, derr := base64.StdEncoding.DecodeString(b)
			if derr != nil {
				return "", "", fmt.Errorf("解码第 %d 段音频失败: %w", len(parts)+1, derr)
			}
			parts = append(parts, data)
			f = ff
		}
		merged, merr := concatWAV(parts)
		if merr != nil {
			// 拼接失败：回退使用第一段
			merged = parts[0]
		}
		audioB64 = base64.StdEncoding.EncodeToString(merged)
		fmtStr = f
	}

	// 写缓存
	_ = h.cache.SetTTSCache(text, voice, "chat", audioB64, fmtStr)
	return audioB64, fmtStr, nil
}

// chatTTSSingle 调用 ChatTTS 合成单段文本，返回 (audio_base64, format, err)
// 支持两种响应格式：
//  1. ChatTTS-UI: {"code":0,"msg":"ok","audio_files":[{"filename":"...","url":"http://.../xx.wav"}]}
//  2. 通用 base64: {"audio":"<base64>","format":"wav"} 或 {"data":"<base64>"}
func (h *TTSHandler) chatTTSSingle(text, voice string, c *config.ChatTTS) (string, string, error) {
	// ChatTTS-UI 使用 form-urlencoded 提交（与官方 Python 示例 data={...} 一致）
	form := url.Values{}
	form.Set("text", text)
	form.Set("prompt", "")
	if voice != "" {
		form.Set("voice", voice)
	}
	form.Set("speed", "5")
	form.Set("temperature", "0.3")
	form.Set("top_p", "0.7")
	form.Set("top_k", "20")
	form.Set("refine_max_new_token", "384")
	form.Set("infer_max_new_token", "2048")
	form.Set("text_seed", "42")
	form.Set("skip_refine", "0")
	form.Set("is_stream", "0")
	form.Set("custom_voice", "0")

	apiURL := strings.TrimRight(c.APIURL, "/") + "/tts"
	req, err := http.NewRequest("POST", apiURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	resp, err := h.client.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", "", err
	}
	if resp.StatusCode != http.StatusOK {
		return "", "", fmt.Errorf("chat TTS returned %d: %s", resp.StatusCode, string(respBody))
	}

	var audioB64, fmtStr string

	// 优先按 JSON 解析（ChatTTS-UI 返回 audio_files.url，或返回 base64 字段）
	ct := resp.Header.Get("Content-Type")
	if strings.Contains(ct, "application/json") || looksLikeJSON(respBody) {
		// ChatTTS-UI 格式: {code, msg, audio_files:[{filename, url}]}
		var uiResp struct {
			Code       int    `json:"code"`
			Msg        string `json:"msg"`
			AudioFiles []struct {
				Filename string `json:"filename"`
				URL      string `json:"url"`
			} `json:"audio_files"`
		}
		if jerr := json.Unmarshal(respBody, &uiResp); jerr == nil {
			// ChatTTS-UI 格式：校验 code 并下载 url 指向的音频
			if uiResp.Code != 0 {
				return "", "", fmt.Errorf("chat TTS error: code=%d msg=%s", uiResp.Code, uiResp.Msg)
			}
			if len(uiResp.AudioFiles) == 0 || uiResp.AudioFiles[0].URL == "" {
				return "", "", fmt.Errorf("chat TTS: audio_files 为空")
			}
			audioURL := uiResp.AudioFiles[0].URL
			audioBytes, derr := h.downloadAudio(audioURL)
			if derr != nil {
				return "", "", fmt.Errorf("下载音频失败: %w", derr)
			}
			audioB64 = base64.StdEncoding.EncodeToString(audioBytes)
			fmtStr = inferFormatFromURL(uiResp.AudioFiles[0].Filename, "wav")
		} else {
			// 兼容通用 base64 格式: {audio|data, format}
			var result struct {
				Audio  string `json:"audio"`
				Data   string `json:"data"`
				Format string `json:"format"`
			}
			if err2 := json.Unmarshal(respBody, &result); err2 == nil && (result.Audio != "" || result.Data != "") {
				fmtStr = result.Format
				if fmtStr == "" {
					fmtStr = "wav"
				}
				if result.Audio != "" {
					audioB64 = result.Audio
				} else {
					audioB64 = result.Data
				}
			}
		}
	}
	// 既非 ChatTTS-UI 也无 base64 字段：视为直接返回的音频字节
	if audioB64 == "" {
		audioB64 = base64.StdEncoding.EncodeToString(respBody)
		fmtStr = "wav"
	}
	return audioB64, fmtStr, nil
}

// splitTextForTTS 按句切分长文本，单段不超过 maxChars 字符
// 切分优先级：换行 > 中英文句号/问号/叹号 > 逗号 > 空格 > 硬切
func splitTextForTTS(text string, maxChars int) []string {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil
	}
	if maxChars <= 0 || utf8.RuneCountInString(text) <= maxChars {
		return []string{text}
	}

	runes := []rune(text)
	var segments []string

	// 按句末标点切分为句子，再聚合到 maxChars 以内
	sentenceEnd := "。！？.!?；;\n"
	var sentences []string
	start := 0
	for i, r := range runes {
		if strings.ContainsRune(sentenceEnd, r) {
			s := strings.TrimSpace(string(runes[start : i+1]))
			if s != "" {
				sentences = append(sentences, s)
			}
			start = i + 1
		}
	}
	if start < len(runes) {
		s := strings.TrimSpace(string(runes[start:]))
		if s != "" {
			sentences = append(sentences, s)
		}
	}
	if len(sentences) == 0 {
		return []string{text}
	}

	// 聚合：累加句子直到超过 maxChars，超长则切分当前句
	var buf string
	flushBuf := func() {
		if strings.TrimSpace(buf) != "" {
			segments = append(segments, strings.TrimSpace(buf))
		}
		buf = ""
	}
	for _, s := range sentences {
		sLen := utf8.RuneCountInString(s)
		bufLen := utf8.RuneCountInString(buf)
		if sLen > maxChars {
			// 单句就超长：先刷出已累积的，再对当前句按逗号/空格/硬切分
			flushBuf()
			segments = append(segments, splitLongSentence(s, maxChars)...)
			continue
		}
		if bufLen+sLen > maxChars && buf != "" {
			flushBuf()
		}
		if buf == "" {
			buf = s
		} else {
			buf += s
		}
	}
	flushBuf()

	if len(segments) == 0 {
		segments = []string{text}
	}
	return segments
}

// splitLongSentence 对单句仍超长的文本按逗号/空格/硬切分
func splitLongSentence(s string, maxChars int) []string {
	runes := []rune(s)
	if len(runes) <= maxChars {
		return []string{s}
	}

	// 优先按逗号切分
	comma := "，,、"
	var parts []string
	start := 0
	for i, r := range runes {
		if strings.ContainsRune(comma, r) {
			p := strings.TrimSpace(string(runes[start : i+1]))
			if p != "" {
				parts = append(parts, p)
			}
			start = i + 1
		}
	}
	if start < len(runes) {
		p := strings.TrimSpace(string(runes[start:]))
		if p != "" {
			parts = append(parts, p)
		}
	}

	// 聚合逗号片段到 maxChars
	var result []string
	var buf string
	for _, p := range parts {
		pLen := utf8.RuneCountInString(p)
		bufLen := utf8.RuneCountInString(buf)
		if pLen > maxChars {
			// 该逗号片段仍超长：硬切
			if buf != "" {
				result = append(result, strings.TrimSpace(buf))
				buf = ""
			}
			pr := []rune(p)
			for i := 0; i < len(pr); i += maxChars {
				end := i + maxChars
				if end > len(pr) {
					end = len(pr)
				}
				result = append(result, strings.TrimSpace(string(pr[i:end])))
			}
			continue
		}
		if bufLen+pLen > maxChars && buf != "" {
			result = append(result, strings.TrimSpace(buf))
			buf = p
		} else if buf == "" {
			buf = p
		} else {
			buf += p
		}
	}
	if strings.TrimSpace(buf) != "" {
		result = append(result, strings.TrimSpace(buf))
	}
	return result
}

// concatWAV 拼接多段 WAV 字节流
// 保留首段 WAV 头，去掉后续段头，并更新 RIFF/data 长度字段
// 仅支持标准 PCM WAV（fmt chunk 大小 16，头长 44 字节）
func concatWAV(parts [][]byte) ([]byte, error) {
	if len(parts) == 0 {
		return nil, fmt.Errorf("no parts")
	}
	if len(parts) == 1 {
		return parts[0], nil
	}

	// 校验首段是否为标准 WAV
	if !isPCMWav(parts[0]) {
		return nil, fmt.Errorf("first part is not standard PCM WAV")
	}

	// 计算拼接后的数据总长度（去掉各段 WAV 头，仅保留 PCM 数据）
	const headerLen = 44
	var totalData int
	for i, p := range parts {
		if len(p) < headerLen {
			return nil, fmt.Errorf("part %d too short", i)
		}
		if !isPCMWav(p) {
			return nil, fmt.Errorf("part %d is not standard PCM WAV", i)
		}
		totalData += len(p) - headerLen
	}

	// 复制首段头部，更新长度字段
	out := make([]byte, headerLen+totalData)
	copy(out, parts[0][:headerLen])
	// RIFF chunk size = 文件总大小 - 8
	binary.LittleEndian.PutUint32(out[4:8], uint32(headerLen+totalData-8))
	// data chunk size = PCM 数据总长度
	binary.LittleEndian.PutUint32(out[40:44], uint32(totalData))

	// 依次拷贝各段 PCM 数据（跳过头部）
	off := headerLen
	for _, p := range parts {
		copy(out[off:], p[headerLen:])
		off += len(p) - headerLen
	}
	return out, nil
}

// isPCMWav 判断字节流是否为标准 PCM WAV（RIFF/WAVE/fmt 16/格式1/44字节头）
func isPCMWav(b []byte) bool {
	if len(b) < 44 {
		return false
	}
	if string(b[0:4]) != "RIFF" || string(b[8:12]) != "WAVE" {
		return false
	}
	if string(b[12:16]) != "fmt " {
		return false
	}
	if binary.LittleEndian.Uint32(b[16:20]) != 16 {
		return false
	}
	if binary.LittleEndian.Uint16(b[20:22]) != 1 {
		return false
	}
	return true
}

// downloadAudio 下载音频文件内容
func (h *TTSHandler) downloadAudio(url string) ([]byte, error) {
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := h.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(resp.Body)
}

// looksLikeJSON 粗略判断字节流是否为 JSON（以 { 或 [ 开头，去除 BOM/空白后）
func looksLikeJSON(b []byte) bool {
	for _, c := range b {
		switch c {
		case ' ', '\t', '\r', '\n':
			continue
		case '{', '[':
			return true
		default:
			return false
		}
	}
	return false
}

// inferFormatFromURL 从文件名/URL 推断音频格式，默认 fallback
func inferFormatFromURL(name, fallback string) string {
	low := strings.ToLower(name)
	for _, ext := range []string{".wav", ".mp3", ".ogg", ".m4a", ".aac"} {
		if strings.HasSuffix(low, ext) {
			return strings.TrimPrefix(ext, ".")
		}
	}
	return fallback
}

func genReqID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}
