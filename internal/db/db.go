// Package db 封装内嵌 SQLite 数据库操作
package db

import (
	"database/sql"
	"fmt"
	"time"

	_ "modernc.org/sqlite"
)

// DB 全局数据库实例
var DB *sql.DB

// Open 打开/初始化 SQLite 数据库
func Open(dsn string) error {
	var err error
	DB, err = sql.Open("sqlite", dsn)
	if err != nil {
		return fmt.Errorf("open sqlite: %w", err)
	}
	// SQLite 并发写入较弱，单连接避免锁问题
	DB.SetMaxOpenConns(1)
	DB.SetMaxIdleConns(1)
	DB.SetConnMaxLifetime(time.Hour)

	if err := DB.Ping(); err != nil {
		return fmt.Errorf("ping sqlite: %w", err)
	}
	if err := migrate(DB); err != nil {
		return fmt.Errorf("migrate: %w", err)
	}
	return nil
}

// Close 关闭数据库
func Close() error {
	if DB != nil {
		return DB.Close()
	}
	return nil
}

// hasColumn 检查表中是否已存在指定列
func hasColumn(db *sql.DB, table, column string) (bool, error) {
	var name string
	err := db.QueryRow(
		`SELECT name FROM pragma_table_info(?) WHERE name = ?`,
		table, column,
	).Scan(&name)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// migrate 自动建表/迁移
// 注意：旧库的 mindmaps 表可能不含 user_id 列，因此先建表/补列，再建索引，
// 避免 CREATE INDEX 引用尚不存在的列而失败。
func migrate(db *sql.DB) error {
	// 1. 建表（新库路径，已含 user_id；旧库表已存在则不动）
	_, err := db.Exec(`
CREATE TABLE IF NOT EXISTS mindmaps (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL DEFAULT 0,
    title      TEXT    NOT NULL DEFAULT '新建脑图',
    content    TEXT    NOT NULL DEFAULT '{}',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    username   TEXT    NOT NULL UNIQUE,
    password   TEXT    NOT NULL,
    token      TEXT    NOT NULL DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS user_configs (
    user_id    INTEGER PRIMARY KEY,
    config     TEXT    NOT NULL DEFAULT '{}',
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS tts_cache (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    text_hash  TEXT    NOT NULL,
    voice      TEXT    NOT NULL DEFAULT '',
    provider   TEXT    NOT NULL DEFAULT '',
    audio_data TEXT    NOT NULL,
    format     TEXT    NOT NULL DEFAULT 'mp3',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`)
	if err != nil {
		return fmt.Errorf("create tables: %w", err)
	}

	// 2. 兼容旧库：若 mindmaps 表缺少 user_id 列则补上
	exists, err := hasColumn(db, "mindmaps", "user_id")
	if err != nil {
		return fmt.Errorf("check column user_id: %w", err)
	}
	if !exists {
		if _, err := db.Exec(`ALTER TABLE mindmaps ADD COLUMN user_id INTEGER NOT NULL DEFAULT 0`); err != nil {
			return fmt.Errorf("add column user_id: %w", err)
		}
	}

	// 3. 建索引（此时 user_id 列一定存在）
	_, err = db.Exec(`
CREATE INDEX IF NOT EXISTS idx_mindmaps_title ON mindmaps(title);
CREATE INDEX IF NOT EXISTS idx_mindmaps_user ON mindmaps(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tts_cache_unique ON tts_cache(user_id, text_hash, voice, provider);
`)
	if err != nil {
		return fmt.Errorf("create indexes: %w", err)
	}
	return nil
}
