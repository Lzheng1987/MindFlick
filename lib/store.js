// 数据存储：优先使用 node:sqlite（与 Go 版本共用同一 naotu.db），
// 运行环境不支持 node:sqlite（如 Node.js 20）时自动降级为 JSON 文件存储。
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class NotFoundError extends Error {
  constructor(message) {
    super(message || 'not found');
    this.code = 'NOT_FOUND';
  }
}

function hashText(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

// formatTs SQLite CURRENT_TIMESTAMP 风格的 UTC 时间字符串
function formatTs(d) {
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()) + ' ' +
    pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) + ':' + pad2(d.getUTCSeconds());
}

// parseTs 兼容 Go 写入的时间格式与 SQLite 默认格式，统一输出 ISO 字符串
function parseTs(value) {
  if (value === null || value === undefined) return new Date(0).toISOString();
  const s = String(value).trim();
  if (!s) return new Date(0).toISOString();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(?:\s*([+-]\d{2}:?\d{2}))?/);
  if (!m) {
    const d = new Date(s);
    return isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
  }
  const ms = m[3] ? Math.round(Number('0.' + m[3]) * 1000) : 0;
  let iso = m[1] + 'T' + m[2] + '.' + String(ms).padStart(3, '0');
  if (m[4]) {
    iso += m[4].includes(':') ? m[4] : m[4].slice(0, 3) + ':' + m[4].slice(3);
  } else {
    iso += 'Z';
  }
  const d = new Date(iso);
  return isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

function parseRootContent(content) {
  try {
    const root = JSON.parse(content || '{}');
    return root && typeof root === 'object' ? root : {};
  } catch (e) {
    return {};
  }
}

// ---------- SQLite 后端（node:sqlite，Node.js 22.5+） ----------

function migrateSqlite(db) {
  db.exec(`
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
`);
  // 兼容旧库：mindmaps 缺少 user_id 列则补上
  const cols = db.prepare('PRAGMA table_info(mindmaps)').all();
  const hasUserId = cols.some((c) => c.name === 'user_id');
  if (!hasUserId) {
    db.exec('ALTER TABLE mindmaps ADD COLUMN user_id INTEGER NOT NULL DEFAULT 0');
  }
  db.exec(`
CREATE INDEX IF NOT EXISTS idx_mindmaps_title ON mindmaps(title);
CREATE INDEX IF NOT EXISTS idx_mindmaps_user ON mindmaps(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tts_cache_unique ON tts_cache(user_id, text_hash, voice, provider);
`);
}

function createSqliteStore(dbPath) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
  migrateSqlite(db);

  return {
    kind: 'sqlite',
    listMindMaps() {
      const rows = db.prepare('SELECT id, title, created_at, updated_at FROM mindmaps ORDER BY updated_at DESC').all();
      return rows.map((r) => ({
        id: Number(r.id),
        title: r.title,
        root: null,
        created_at: parseTs(r.created_at),
        updated_at: parseTs(r.updated_at),
      }));
    },
    getMindMap(id) {
      const r = db.prepare('SELECT id, title, content, created_at, updated_at FROM mindmaps WHERE id = ?').get(id);
      if (!r) throw new NotFoundError('not found');
      return {
        id: Number(r.id),
        title: r.title,
        root: parseRootContent(r.content),
        created_at: parseTs(r.created_at),
        updated_at: parseTs(r.updated_at),
      };
    },
    createMindMap(title, root) {
      const content = JSON.stringify(root);
      const now = formatTs(new Date());
      const info = db.prepare('INSERT INTO mindmaps (title, content, created_at, updated_at) VALUES (?, ?, ?, ?)')
        .run(title, content, now, now);
      return {
        id: Number(info.lastInsertRowid),
        title,
        root,
        created_at: parseTs(now),
        updated_at: parseTs(now),
      };
    },
    updateMindMap(id, title, root) {
      const content = JSON.stringify(root);
      const now = formatTs(new Date());
      const info = db.prepare('UPDATE mindmaps SET title = ?, content = ?, updated_at = ? WHERE id = ?')
        .run(title, content, now, id);
      if (Number(info.changes) === 0) throw new NotFoundError('not found');
      return { id, title, root, updated_at: parseTs(now) };
    },
    deleteMindMap(id) {
      const info = db.prepare('DELETE FROM mindmaps WHERE id = ?').run(id);
      if (Number(info.changes) === 0) throw new NotFoundError('not found');
    },
    getConfigRaw() {
      const r = db.prepare('SELECT config FROM user_configs LIMIT 1').get();
      return r ? r.config : null;
    },
    saveConfigRaw(cfgJSON) {
      db.prepare(`INSERT INTO user_configs (user_id, config, updated_at) VALUES (0, ?, CURRENT_TIMESTAMP)
 ON CONFLICT(user_id) DO UPDATE SET config = excluded.config, updated_at = CURRENT_TIMESTAMP`).run(cfgJSON);
    },
    getTTSCache(text, voice, provider) {
      const r = db.prepare('SELECT audio_data, format FROM tts_cache WHERE text_hash = ? AND voice = ? AND provider = ?')
        .get(hashText(text), voice, provider);
      if (!r) return null;
      return { audio: r.audio_data, format: r.format };
    },
    setTTSCache(text, voice, provider, audio, format) {
      db.prepare(`INSERT INTO tts_cache (user_id, text_hash, voice, provider, audio_data, format, created_at)
 VALUES (0, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
 ON CONFLICT(user_id, text_hash, voice, provider) DO UPDATE SET audio_data = excluded.audio_data, format = excluded.format, created_at = CURRENT_TIMESTAMP`)
        .run(hashText(text), voice, provider, audio, format);
    },
    clearTTSCache() {
      db.exec('DELETE FROM tts_cache');
    },
    close() {
      try { db.close(); } catch (e) { /* ignore */ }
    },
  };
}

// ---------- JSON 文件 / 内存后端（Node.js 20 降级方案） ----------

function createJsonStore(dbPath, logger) {
  const file = dbPath.endsWith('.json') ? dbPath : dbPath + '.json';
  let persistent = true;
  let state = { seq: 0, mindmaps: [], config: null, tts_cache: [] };

  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      state = {
        seq: Number(parsed.seq) || 0,
        mindmaps: Array.isArray(parsed.mindmaps) ? parsed.mindmaps : [],
        config: typeof parsed.config === 'string' ? parsed.config : null,
        tts_cache: Array.isArray(parsed.tts_cache) ? parsed.tts_cache : [],
      };
      for (const m of state.mindmaps) {
        if (Number(m.id) > state.seq) state.seq = Number(m.id);
      }
    }
  } catch (e) {
    // 文件不存在或损坏时从空数据开始
  }

  function save() {
    if (!persistent) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, file);
    } catch (e) {
      persistent = false;
      logger('数据持久化失败，已切换为内存存储: ' + e.message);
    }
  }

  return {
    kind: 'json',
    listMindMaps() {
      const list = state.mindmaps.slice().sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
      return list.map((m) => ({
        id: Number(m.id),
        title: m.title,
        root: null,
        created_at: parseTs(m.created_at),
        updated_at: parseTs(m.updated_at),
      }));
    },
    getMindMap(id) {
      const m = state.mindmaps.find((item) => Number(item.id) === Number(id));
      if (!m) throw new NotFoundError('not found');
      return {
        id: Number(m.id),
        title: m.title,
        root: m.root && typeof m.root === 'object' ? m.root : {},
        created_at: parseTs(m.created_at),
        updated_at: parseTs(m.updated_at),
      };
    },
    createMindMap(title, root) {
      state.seq += 1;
      const now = formatTs(new Date());
      const m = { id: state.seq, title, root, created_at: now, updated_at: now };
      state.mindmaps.push(m);
      save();
      return {
        id: m.id,
        title: m.title,
        root: m.root,
        created_at: parseTs(now),
        updated_at: parseTs(now),
      };
    },
    updateMindMap(id, title, root) {
      const m = state.mindmaps.find((item) => Number(item.id) === Number(id));
      if (!m) throw new NotFoundError('not found');
      const now = formatTs(new Date());
      m.title = title;
      m.root = root;
      m.updated_at = now;
      save();
      return { id: Number(m.id), title, root, updated_at: parseTs(now) };
    },
    deleteMindMap(id) {
      const idx = state.mindmaps.findIndex((item) => Number(item.id) === Number(id));
      if (idx < 0) throw new NotFoundError('not found');
      state.mindmaps.splice(idx, 1);
      save();
    },
    getConfigRaw() {
      return state.config;
    },
    saveConfigRaw(cfgJSON) {
      state.config = cfgJSON;
      save();
    },
    getTTSCache(text, voice, provider) {
      const h = hashText(text);
      const item = state.tts_cache.find((c) => c.text_hash === h && c.voice === voice && c.provider === provider);
      return item ? { audio: item.audio_data, format: item.format } : null;
    },
    setTTSCache(text, voice, provider, audio, format) {
      const h = hashText(text);
      const item = state.tts_cache.find((c) => c.text_hash === h && c.voice === voice && c.provider === provider);
      if (item) {
        item.audio_data = audio;
        item.format = format;
      } else {
        state.tts_cache.push({ text_hash: h, voice, provider, audio_data: audio, format });
      }
      save();
    },
    clearTTSCache() {
      state.tts_cache = [];
      save();
    },
    close() {},
  };
}

// createStore 根据运行环境自动选择存储后端
function createStore(dbPath, logger) {
  const log = logger || (() => {});
  try {
    return createSqliteStore(dbPath);
  } catch (e) {
    const code = e && e.code;
    if (code === 'ERR_UNKNOWN_BUILTIN_MODULE' || code === 'MODULE_NOT_FOUND' || /sqlite/i.test(String(e && e.message))) {
      log('当前 Node.js 运行环境不支持 node:sqlite，改用 JSON 存储: ' + (e && e.message));
    } else {
      log('SQLite 初始化失败，改用 JSON 存储: ' + (e && e.message));
    }
    return createJsonStore(dbPath, log);
  }
}

module.exports = { createStore, NotFoundError, hashText };
