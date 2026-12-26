// 配置读写接口
'use strict';

const { sendJSON, sendError, readJSON } = require('./http');
const { loadConfig, saveConfig, maskConfig, defaultConfig } = require('./config');

function trimStr(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function obj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

// applyLLM 按与 Go 版本一致的规则更新单个大模型配置段
function applyLLM(cur, req) {
  cur.enabled = !!req.enabled;
  if (req.api_key && req.api_key !== '******') cur.api_key = trimStr(req.api_key);
  if (req.model) cur.model = trimStr(req.model);
  if (req.api_url) cur.api_url = trimStr(req.api_url);
}

function createConfigHandlers(store) {
  return {
    // GET /api/config
    async get(req, res) {
      const cfg = loadConfig(store);
      sendJSON(res, 200, maskConfig(cfg));
    },

    // PUT /api/config
    async update(req, res) {
      let reqBody;
      try {
        reqBody = await readJSON(req);
      } catch (e) {
        return sendError(res, 400, 'invalid body: ' + e.message);
      }
      if (!reqBody || typeof reqBody !== 'object' || Array.isArray(reqBody)) {
        return sendError(res, 400, 'invalid body: expected JSON object');
      }

      const cur = loadConfig(store);
      const r = reqBody;

      const vt = obj(r.volcano_tts);
      cur.volcano_tts.enabled = !!vt.enabled;
      if (vt.app_id) cur.volcano_tts.app_id = trimStr(vt.app_id);
      // ****** 表示不修改原有 token
      if (vt.access_token && vt.access_token !== '******') cur.volcano_tts.access_token = String(vt.access_token);
      if (vt.voice) cur.volcano_tts.voice = String(vt.voice);
      if (vt.cluster) cur.volcano_tts.cluster = String(vt.cluster);

      const ct = obj(r.chat_tts);
      cur.chat_tts.enabled = !!ct.enabled;
      if (ct.api_url) cur.chat_tts.api_url = trimStr(ct.api_url);
      if (ct.voice) cur.chat_tts.voice = String(ct.voice);

      // 腾讯云 TTS
      const tt = obj(r.tencent_tts);
      cur.tencent_tts.enabled = !!tt.enabled;
      if (tt.secret_id) cur.tencent_tts.secret_id = trimStr(tt.secret_id);
      if (tt.secret_key && tt.secret_key !== '******') cur.tencent_tts.secret_key = trimStr(tt.secret_key);
      if (tt.region) cur.tencent_tts.region = trimStr(tt.region);
      if (tt.voice) cur.tencent_tts.voice = trimStr(tt.voice);

      // 阿里云 TTS
      const at = obj(r.aliyun_tts);
      cur.aliyun_tts.enabled = !!at.enabled;
      if (at.api_key && at.api_key !== '******') cur.aliyun_tts.api_key = trimStr(at.api_key);
      if (at.model) cur.aliyun_tts.model = trimStr(at.model);
      if (at.voice) cur.aliyun_tts.voice = trimStr(at.voice);
      if (at.api_url) cur.aliyun_tts.api_url = trimStr(at.api_url);

      // 各服务商大模型
      applyLLM(cur.volcano_llm, obj(r.volcano_llm));
      applyLLM(cur.hunyuan_llm, obj(r.hunyuan_llm));
      applyLLM(cur.qwen_llm, obj(r.qwen_llm));
      applyLLM(cur.openai_llm, obj(r.openai_llm));

      // 动画默认设置整体覆盖
      const ad = obj(r.anim_defaults);
      const music = obj(ad.bg_music);
      cur.anim_defaults = {
        bg_music: { type: typeof music.type === 'string' && music.type ? music.type : 'none' },
        subtitle: !!ad.subtitle,
        fullscreen: !!ad.fullscreen,
      };
      if (typeof music.src === 'string' && music.src) {
        cur.anim_defaults.bg_music.src = music.src;
      }

      try {
        saveConfig(store, cur);
      } catch (e) {
        return sendError(res, 500, e.message);
      }
      // TTS 配置变更后清除旧语音缓存，避免命中无效缓存
      try { store.clearTTSCache(); } catch (e) { /* ignore */ }
      sendJSON(res, 200, maskConfig(cur));
    },
  };
}

module.exports = { createConfigHandlers, defaultConfig };
