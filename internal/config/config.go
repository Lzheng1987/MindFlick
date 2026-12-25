// Package config 定义应用级配置的结构与纯逻辑。
// 配置持久化由 db.UserConfigRepo 负责，全局单份存储在内置数据库。
package config

// VolcanoTTS 火山引擎语音合成配置
type VolcanoTTS struct {
	Enabled     bool   `json:"enabled"`          // 是否启用
	AppID       string `json:"app_id"`            // 应用 ID
	AccessToken string `json:"access_token"`      // 访问令牌
	Voice       string `json:"voice"`             // 发音人
	Cluster     string `json:"cluster"`           // 集群标识
}

// ChatTTS ChatTTS 接口配置
type ChatTTS struct {
	Enabled bool   `json:"enabled"`        // 是否启用
	APIURL  string `json:"api_url"`         // 接口地址
	Voice   string `json:"voice"`           // 发音人
}

// VolcanoLLM 火山引擎大语言模型配置（豆包/Ark）
type VolcanoLLM struct {
	Enabled bool   `json:"enabled"`     // 是否启用
	APIKey  string `json:"api_key"`      // API Key（Bearer Token）
	Model   string `json:"model"`        // 模型 ID，如 doubao-pro-32k
	APIURL  string `json:"api_url"`      // 接口地址，默认 https://ark.cn-beijing.volces.com/api/v3
}

// BGMusic 背景音乐配置（动画默认设置）
type BGMusic struct {
	Type string `json:"type"`             // none | url | file
	Src  string `json:"src,omitempty"`    // URL 或上传后的资源路径
}

// AnimDefaults 动画默认设置（用户级偏好，跨脑图复用）
type AnimDefaults struct {
	BGMusic    BGMusic `json:"bg_music"`
	Subtitle   bool    `json:"subtitle"`
	Fullscreen bool    `json:"fullscreen"` // 是否全屏播放
}

// Config 用户级配置（TTS + LLM 接口信息 + 动画默认设置）
type Config struct {
	VolcanoTTS   VolcanoTTS   `json:"volcano_tts"`
	ChatTTS      ChatTTS      `json:"chat_tts"`
	VolcanoLLM   VolcanoLLM   `json:"volcano_llm"`
	AnimDefaults AnimDefaults `json:"anim_defaults"`
}

// Default 返回默认配置
func Default() *Config {
	return &Config{
		VolcanoTTS: VolcanoTTS{
			Enabled:     false,
			AppID:       "",
			AccessToken: "",
			Voice:       "",
			Cluster:     "",
		},
		ChatTTS: ChatTTS{
			Enabled: false,
			APIURL:  "",
			Voice:   "",
		},
		VolcanoLLM: VolcanoLLM{
			Enabled: false,
			APIKey:  "",
			Model:   "",
			APIURL:  "",
		},
		AnimDefaults: AnimDefaults{
			BGMusic:  BGMusic{Type: "none"},
			Subtitle: false,
		},
	}
}

// Mask 返回脱敏副本（access_token / api_key 仅保留是否已设置的占位符）
func Mask(c *Config) *Config {
	if c == nil {
		return Default()
	}
	masked := *c
	if masked.VolcanoTTS.AccessToken != "" {
		masked.VolcanoTTS.AccessToken = "******"
	}
	if masked.VolcanoLLM.APIKey != "" {
		masked.VolcanoLLM.APIKey = "******"
	}
	return &masked
}
