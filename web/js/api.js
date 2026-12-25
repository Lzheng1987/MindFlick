// api.js - 后端 API 封装
(function (global) {
  'use strict';

  async function request(method, url, body, timeoutMs) {
    const opts = {
      method,
      headers: {
        'Content-Type': 'application/json',
      },
    };
    if (body !== undefined) opts.body = JSON.stringify(body);
    // 超时保护：默认 60 秒；AI 调用可传自定义超时（生成动画可能耗时很长）
    const controller = new AbortController();
    opts.signal = controller.signal;
    const timeout = timeoutMs || 60000;
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await fetch(url, opts);
      if (res.status === 204) return null;
      const text = await res.text();
      let data = null;
      if (text) {
        try { data = JSON.parse(text); }
        catch (e) { data = text; }
      }
      if (!res.ok) {
        const msg = (data && data.error) ? data.error : ('HTTP ' + res.status);
        const err = new Error(msg);
        err.status = res.status;
        err.data = data;
        throw err;
      }
      return data;
    } catch (e) {
      if (e.name === 'AbortError') {
        throw new Error('请求超时（' + Math.round(timeout / 1000) + '秒），请稍后重试（AI 生成可能需要较长时间）');
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  const API = {
    // ---- 脑图 ----
    listMaps: () => request('GET', '/api/mindmaps'),
    getMap: (id) => request('GET', '/api/mindmaps/' + id),
    createMap: (data) => request('POST', '/api/mindmaps', data),
    updateMap: (id, data) => request('PUT', '/api/mindmaps/' + id, data),
    deleteMap: (id) => request('DELETE', '/api/mindmaps/' + id),

    // ---- TTS 语音合成 ----
    tts: (text, voice) => request('POST', '/api/tts', { text, voice }),
    ttsTest: (data) => request('POST', '/api/tts/test', data),

    // ---- AI 助手 ----
    // AI 生成动画可能耗时很长，使用 1200 秒（20 分钟）超时
    aiChat: (prompt, mode, context) => request('POST', '/api/ai/chat', { prompt, mode, context }, 1200000),
    aiTest: (data) => request('POST', '/api/ai/test', data, 1200000),

    // ---- 配置 ----
    getConfig: () => request('GET', '/api/config'),
    updateConfig: (data) => request('PUT', '/api/config', data),

    // ---- 文件上传 ----
    uploadMusic: (file) => {
      const fd = new FormData();
      fd.append('file', file);
      return fetch('/api/upload/music', {
        method: 'POST',
        body: fd,
      }).then(async (res) => {
        const text = await res.text();
        let data = null;
        try { data = JSON.parse(text); } catch (e) { data = text; }
        if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
        return data;
      });
    },
  };

  global.API = API;
})(window);
