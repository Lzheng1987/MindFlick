package handler

import (
	"encoding/json"
	"net/http"
	"strings"

	"naotu/internal/config"
	"naotu/internal/db"
	"naotu/internal/router"
)

// ConfigHandler 配置读写
type ConfigHandler struct {
	repo  *db.UserConfigRepo
	cache *db.TTSCacheRepo
}

// NewConfigHandler 构造
func NewConfigHandler() *ConfigHandler {
	return &ConfigHandler{repo: db.NewUserConfigRepo(), cache: db.NewTTSCacheRepo()}
}

// Register 注册路由
func (h *ConfigHandler) Register(r *router.Router) {
	r.GET("/api/config", h.Get)
	r.PUT("/api/config", h.Update)
}

// Get 返回配置（敏感字段脱敏）
func (h *ConfigHandler) Get(w http.ResponseWriter, r *http.Request, _ router.Params) {
	cfg := loadConfig(h.repo)
	writeJSON(w, http.StatusOK, config.Mask(cfg))
}

// Update 更新配置
func (h *ConfigHandler) Update(w http.ResponseWriter, r *http.Request, _ router.Params) {
	var req config.Config
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return
	}

	// 读取已有配置作为基准（保留未传字段，如 ****** 表示不修改 token）
	cur := loadConfig(h.repo)

	cur.VolcanoTTS.Enabled = req.VolcanoTTS.Enabled
	if req.VolcanoTTS.AppID != "" {
		cur.VolcanoTTS.AppID = strings.TrimSpace(req.VolcanoTTS.AppID)
	}
	// ****** 表示不修改原有 token
	if req.VolcanoTTS.AccessToken != "" && req.VolcanoTTS.AccessToken != "******" {
		cur.VolcanoTTS.AccessToken = req.VolcanoTTS.AccessToken
	}
	if req.VolcanoTTS.Voice != "" {
		cur.VolcanoTTS.Voice = req.VolcanoTTS.Voice
	}
	if req.VolcanoTTS.Cluster != "" {
		cur.VolcanoTTS.Cluster = req.VolcanoTTS.Cluster
	}

	cur.ChatTTS.Enabled = req.ChatTTS.Enabled
	if req.ChatTTS.APIURL != "" {
		cur.ChatTTS.APIURL = strings.TrimSpace(req.ChatTTS.APIURL)
	}
	if req.ChatTTS.Voice != "" {
		cur.ChatTTS.Voice = req.ChatTTS.Voice
	}

	cur.VolcanoLLM.Enabled = req.VolcanoLLM.Enabled
	if req.VolcanoLLM.APIKey != "" && req.VolcanoLLM.APIKey != "******" {
		cur.VolcanoLLM.APIKey = strings.TrimSpace(req.VolcanoLLM.APIKey)
	}
	if req.VolcanoLLM.Model != "" {
		cur.VolcanoLLM.Model = strings.TrimSpace(req.VolcanoLLM.Model)
	}
	if req.VolcanoLLM.APIURL != "" {
		cur.VolcanoLLM.APIURL = strings.TrimSpace(req.VolcanoLLM.APIURL)
	}

	// 腾讯云混元大模型
	cur.HunyuanLLM.Enabled = req.HunyuanLLM.Enabled
	if req.HunyuanLLM.APIKey != "" && req.HunyuanLLM.APIKey != "******" {
		cur.HunyuanLLM.APIKey = strings.TrimSpace(req.HunyuanLLM.APIKey)
	}
	if req.HunyuanLLM.Model != "" {
		cur.HunyuanLLM.Model = strings.TrimSpace(req.HunyuanLLM.Model)
	}
	if req.HunyuanLLM.APIURL != "" {
		cur.HunyuanLLM.APIURL = strings.TrimSpace(req.HunyuanLLM.APIURL)
	}

	// 阿里云百炼大模型
	cur.QwenLLM.Enabled = req.QwenLLM.Enabled
	if req.QwenLLM.APIKey != "" && req.QwenLLM.APIKey != "******" {
		cur.QwenLLM.APIKey = strings.TrimSpace(req.QwenLLM.APIKey)
	}
	if req.QwenLLM.Model != "" {
		cur.QwenLLM.Model = strings.TrimSpace(req.QwenLLM.Model)
	}
	if req.QwenLLM.APIURL != "" {
		cur.QwenLLM.APIURL = strings.TrimSpace(req.QwenLLM.APIURL)
	}

	// OpenAI 通用接口
	cur.OpenAILLM.Enabled = req.OpenAILLM.Enabled
	if req.OpenAILLM.APIKey != "" && req.OpenAILLM.APIKey != "******" {
		cur.OpenAILLM.APIKey = strings.TrimSpace(req.OpenAILLM.APIKey)
	}
	if req.OpenAILLM.Model != "" {
		cur.OpenAILLM.Model = strings.TrimSpace(req.OpenAILLM.Model)
	}
	if req.OpenAILLM.APIURL != "" {
		cur.OpenAILLM.APIURL = strings.TrimSpace(req.OpenAILLM.APIURL)
	}

	// 腾讯云 TTS
	cur.TencentTTS.Enabled = req.TencentTTS.Enabled
	if req.TencentTTS.SecretID != "" {
		cur.TencentTTS.SecretID = strings.TrimSpace(req.TencentTTS.SecretID)
	}
	if req.TencentTTS.SecretKey != "" && req.TencentTTS.SecretKey != "******" {
		cur.TencentTTS.SecretKey = strings.TrimSpace(req.TencentTTS.SecretKey)
	}
	if req.TencentTTS.Region != "" {
		cur.TencentTTS.Region = strings.TrimSpace(req.TencentTTS.Region)
	}
	if req.TencentTTS.Voice != "" {
		cur.TencentTTS.Voice = strings.TrimSpace(req.TencentTTS.Voice)
	}

	// 阿里云 TTS
	cur.AliyunTTS.Enabled = req.AliyunTTS.Enabled
	if req.AliyunTTS.APIKey != "" && req.AliyunTTS.APIKey != "******" {
		cur.AliyunTTS.APIKey = strings.TrimSpace(req.AliyunTTS.APIKey)
	}
	if req.AliyunTTS.Model != "" {
		cur.AliyunTTS.Model = strings.TrimSpace(req.AliyunTTS.Model)
	}
	if req.AliyunTTS.Voice != "" {
		cur.AliyunTTS.Voice = strings.TrimSpace(req.AliyunTTS.Voice)
	}
	if req.AliyunTTS.APIURL != "" {
		cur.AliyunTTS.APIURL = strings.TrimSpace(req.AliyunTTS.APIURL)
	}

	// 动画默认设置（背景音乐 + 字幕开关）整体覆盖
	cur.AnimDefaults = req.AnimDefaults
	if cur.AnimDefaults.BGMusic.Type == "" {
		cur.AnimDefaults.BGMusic.Type = "none"
	}

	if err := saveConfig(h.repo, cur); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	// TTS 配置变更后清除旧语音缓存（voice/provider 可能已变化，避免命中无效缓存）
	_ = h.cache.ClearTTSCache()
	writeJSON(w, http.StatusOK, config.Mask(cur))
}

// loadConfig 读取配置（不存在则返回默认值），供 config/tts/ai 共用
func loadConfig(repo *db.UserConfigRepo) *config.Config {
	raw, err := repo.GetConfig()
	if err != nil {
		return config.Default()
	}
	cfg := config.Default()
	if jsonErr := json.Unmarshal([]byte(raw), cfg); jsonErr != nil {
		return config.Default()
	}
	return cfg
}

// saveConfig 持久化配置
func saveConfig(repo *db.UserConfigRepo, cfg *config.Config) error {
	data, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	return repo.SaveConfig(string(data))
}
