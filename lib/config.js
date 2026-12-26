// 用户级配置：默认值、解析合并、脱敏
'use strict';

function defaultConfig() {
  return {
    volcano_tts: { enabled: false, app_id: '', access_token: '', voice: '', cluster: '' },
    chat_tts: { enabled: false, api_url: '', voice: '' },
    tencent_tts: { enabled: false, secret_id: '', secret_key: '', region: '', voice: '' },
    aliyun_tts: { enabled: false, api_key: '', model: '', voice: '', api_url: '' },
    volcano_llm: { enabled: false, api_key: '', model: '', api_url: '' },
    hunyuan_llm: { enabled: false, api_key: '', model: '', api_url: '' },
    qwen_llm: { enabled: false, api_key: '', model: '', api_url: '' },
    openai_llm: { enabled: false, api_key: '', model: '', api_url: '' },
    anim_defaults: { bg_music: { type: 'none' }, subtitle: false, fullscreen: false },
  };
}

const SECTION_FIELDS = {
  volcano_tts: { enabled: 'boolean', app_id: 'string', access_token: 'string', voice: 'string', cluster: 'string' },
  chat_tts: { enabled: 'boolean', api_url: 'string', voice: 'string' },
  tencent_tts: { enabled: 'boolean', secret_id: 'string', secret_key: 'string', region: 'string', voice: 'string' },
  aliyun_tts: { enabled: 'boolean', api_key: 'string', model: 'string', voice: 'string', api_url: 'string' },
  volcano_llm: { enabled: 'boolean', api_key: 'string', model: 'string', api_url: 'string' },
  hunyuan_llm: { enabled: 'boolean', api_key: 'string', model: 'string', api_url: 'string' },
  qwen_llm: { enabled: 'boolean', api_key: 'string', model: 'string', api_url: 'string' },
  openai_llm: { enabled: 'boolean', api_key: 'string', model: 'string', api_url: 'string' },
};

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function pickString(target, src, key) {
  if (Object.prototype.hasOwnProperty.call(src, key)) {
    if (typeof src[key] !== 'string') return false;
    target[key] = src[key];
  }
  return true;
}

function pickBool(target, src, key) {
  if (Object.prototype.hasOwnProperty.call(src, key)) {
    if (typeof src[key] !== 'boolean') return false;
    target[key] = src[key];
  }
  return true;
}

// parseConfig 将数据库中的配置 JSON 合并到默认配置上（缺失字段保留默认值）
function parseConfig(raw) {
  const cfg = defaultConfig();
  if (!raw) return cfg;
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return cfg;
  }
  if (!isObj(data)) return cfg;

  for (const sec of Object.keys(SECTION_FIELDS)) {
    if (!Object.prototype.hasOwnProperty.call(data, sec)) continue;
    const src = data[sec];
    if (!isObj(src)) return defaultConfig();
    const dst = cfg[sec];
    const fields = SECTION_FIELDS[sec];
    for (const key of Object.keys(fields)) {
      if (!Object.prototype.hasOwnProperty.call(src, key)) continue;
      if (typeof src[key] !== fields[key]) return defaultConfig();
      dst[key] = src[key];
    }
  }

  if (Object.prototype.hasOwnProperty.call(data, 'anim_defaults')) {
    const s = data.anim_defaults;
    if (!isObj(s)) return defaultConfig();
    const ad = { bg_music: { type: 'none' }, subtitle: false, fullscreen: false };
    if (Object.prototype.hasOwnProperty.call(s, 'bg_music')) {
      const m = s.bg_music;
      if (!isObj(m)) return defaultConfig();
      if (!pickString(ad.bg_music, m, 'type') || !pickString(ad.bg_music, m, 'src')) {
        return defaultConfig();
      }
      if (!ad.bg_music.type) ad.bg_music.type = 'none';
    }
    if (!pickBool(ad, s, 'subtitle') || !pickBool(ad, s, 'fullscreen')) {
      return defaultConfig();
    }
    cfg.anim_defaults = ad;
  }
  // 背景音乐 src 为空时省略（与 Go 的 omitempty 一致）
  if (cfg.anim_defaults.bg_music && cfg.anim_defaults.bg_music.src === '') {
    delete cfg.anim_defaults.bg_music.src;
  }
  return cfg;
}

// loadConfig 读取配置（不存在或解析失败时返回默认配置）
function loadConfig(store) {
  let raw = null;
  try {
    raw = store.getConfigRaw();
  } catch (e) {
    return defaultConfig();
  }
  return parseConfig(raw);
}

// saveConfig 持久化配置
function saveConfig(store, cfg) {
  store.saveConfigRaw(JSON.stringify(cfg));
}

// maskConfig 返回脱敏副本（密钥类字段仅保留是否已设置的占位符）
function maskConfig(cfg) {
  const copy = JSON.parse(JSON.stringify(cfg || defaultConfig()));
  if (copy.volcano_tts && copy.volcano_tts.access_token) {
    copy.volcano_tts.access_token = '******';
  }
  if (copy.tencent_tts && copy.tencent_tts.secret_key) {
    copy.tencent_tts.secret_key = '******';
  }
  if (copy.aliyun_tts && copy.aliyun_tts.api_key) {
    copy.aliyun_tts.api_key = '******';
  }
  for (const key of ['volcano_llm', 'hunyuan_llm', 'qwen_llm', 'openai_llm']) {
    if (copy[key] && copy[key].api_key) {
      copy[key].api_key = '******';
    }
  }
  return copy;
}

module.exports = { defaultConfig, parseConfig, maskConfig, loadConfig, saveConfig };
