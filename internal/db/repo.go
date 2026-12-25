package db

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"naotu/internal/model"
)

// ErrNotFound 未找到
var ErrNotFound = errors.New("not found")

// MindMapRepo 思维导图数据访问
type MindMapRepo struct {
	db *sql.DB
}

// NewMindMapRepo 构造仓储
func NewMindMapRepo() *MindMapRepo {
	return &MindMapRepo{db: DB}
}

// Create 创建脑图
func (r *MindMapRepo) Create(m *model.MindMap) error {
	content, err := json.Marshal(m.Root)
	if err != nil {
		return err
	}
	now := time.Now()
	res, err := r.db.Exec(
		`INSERT INTO mindmaps (title, content, created_at, updated_at) VALUES (?, ?, ?, ?)`,
		m.Title, string(content), now, now,
	)
	if err != nil {
		return fmt.Errorf("insert mindmap: %w", err)
	}
	m.ID, _ = res.LastInsertId()
	m.CreatedAt = now
	m.UpdatedAt = now
	return nil
}

// Get 获取单个脑图
func (r *MindMapRepo) Get(id int64) (*model.MindMap, error) {
	m := &model.MindMap{Root: &model.Node{}}
	var content, createdAt, updatedAt string
	err := r.db.QueryRow(
		`SELECT id, title, content, created_at, updated_at FROM mindmaps WHERE id = ?`, id,
	).Scan(&m.ID, &m.Title, &content, &createdAt, &updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal([]byte(content), m.Root)
	m.CreatedAt, _ = time.Parse("2006-01-02 15:04:05", createdAt)
	m.UpdatedAt, _ = time.Parse("2006-01-02 15:04:05", updatedAt)
	return m, nil
}

// List 列表（按最近更新排序）
func (r *MindMapRepo) List() ([]*model.MindMap, error) {
	rows, err := r.db.Query(
		`SELECT id, title, created_at, updated_at FROM mindmaps ORDER BY updated_at DESC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var list []*model.MindMap
	for rows.Next() {
		m := &model.MindMap{}
		var createdAt, updatedAt string
		if err := rows.Scan(&m.ID, &m.Title, &createdAt, &updatedAt); err != nil {
			return nil, err
		}
		m.CreatedAt, _ = time.Parse("2006-01-02 15:04:05", createdAt)
		m.UpdatedAt, _ = time.Parse("2006-01-02 15:04:05", updatedAt)
		list = append(list, m)
	}
	return list, nil
}

// Update 更新脑图
func (r *MindMapRepo) Update(m *model.MindMap) error {
	content, err := json.Marshal(m.Root)
	if err != nil {
		return err
	}
	now := time.Now()
	res, err := r.db.Exec(
		`UPDATE mindmaps SET title = ?, content = ?, updated_at = ? WHERE id = ?`,
		m.Title, string(content), now, m.ID,
	)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	m.UpdatedAt = now
	return nil
}

// Delete 删除脑图
func (r *MindMapRepo) Delete(id int64) error {
	res, err := r.db.Exec(`DELETE FROM mindmaps WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// UserConfigRepo 配置数据访问（全局单份）
type UserConfigRepo struct {
	db *sql.DB
}

// NewUserConfigRepo 构造
func NewUserConfigRepo() *UserConfigRepo {
	return &UserConfigRepo{db: DB}
}

// GetConfig 获取配置 JSON（不存在则返回空串 + ErrNotFound）
func (r *UserConfigRepo) GetConfig() (string, error) {
	var cfg string
	err := r.db.QueryRow(`SELECT config FROM user_configs LIMIT 1`).Scan(&cfg)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	return cfg, nil
}

// SaveConfig 保存（upsert）配置 JSON
func (r *UserConfigRepo) SaveConfig(cfgJSON string) error {
	_, err := r.db.Exec(
		`INSERT INTO user_configs (user_id, config, updated_at) VALUES (0, ?, CURRENT_TIMESTAMP)
		 ON CONFLICT(user_id) DO UPDATE SET config = excluded.config, updated_at = CURRENT_TIMESTAMP`,
		cfgJSON,
	)
	return err
}

// TTSCacheRepo TTS 语音缓存数据访问
type TTSCacheRepo struct {
	db *sql.DB
}

// NewTTSCacheRepo 构造
func NewTTSCacheRepo() *TTSCacheRepo {
	return &TTSCacheRepo{db: DB}
}

// GetTTSCache 查询缓存，命中返回 (audio_base64, format, true)
func (r *TTSCacheRepo) GetTTSCache(text, voice, provider string) (string, string, bool) {
	textHash := hashText(text)
	var audio, format string
	err := r.db.QueryRow(
		`SELECT audio_data, format FROM tts_cache WHERE text_hash = ? AND voice = ? AND provider = ?`,
		textHash, voice, provider,
	).Scan(&audio, &format)
	if err != nil {
		return "", "", false
	}
	return audio, format, true
}

// SetTTSCache 写入缓存（upsert）
func (r *TTSCacheRepo) SetTTSCache(text, voice, provider, audio, format string) error {
	textHash := hashText(text)
	_, err := r.db.Exec(
		`INSERT INTO tts_cache (user_id, text_hash, voice, provider, audio_data, format, created_at)
		 VALUES (0, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
		 ON CONFLICT(user_id, text_hash, voice, provider) DO UPDATE SET audio_data = excluded.audio_data, format = excluded.format, created_at = CURRENT_TIMESTAMP`,
		textHash, voice, provider, audio, format,
	)
	return err
}

// ClearTTSCache 清除全部 TTS 缓存（配置变更后调用，避免旧 voice/provider 的缓存命中）
func (r *TTSCacheRepo) ClearTTSCache() error {
	_, err := r.db.Exec(`DELETE FROM tts_cache`)
	return err
}

// hashText 计算 text 的 SHA256 哈希（用于缓存键，避免长文本索引问题）
func hashText(text string) string {
	h := sha256.Sum256([]byte(text))
	return hex.EncodeToString(h[:])
}
