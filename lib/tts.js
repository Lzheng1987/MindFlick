// TTS 语音合成接口（支持火山引擎 TTS 与 ChatTTS，带持久化缓存）
'use strict';

const crypto = require('crypto');
const { sendJSON, sendError, readJSON } = require('./http');
const { loadConfig } = require('./config');

const TTS_TIMEOUT_MS = 30 * 1000;

function errMessage(e) {
  if (!e) return 'unknown error';
  const cause = e.cause && (e.cause.message || e.cause.code);
  return cause ? e.message + ': ' + cause : (e.message || String(e));
}

function genReqID() {
  return crypto.randomBytes(16).toString('hex');
}

// splitTextForTTS 按句切分长文本，单段不超过 maxChars 字符
function splitTextForTTS(text, maxChars) {
  text = String(text || '').trim();
  if (!text) return [];
  const runes = Array.from(text);
  if (maxChars <= 0 || runes.length <= maxChars) return [text];

  const sentenceEnd = '。！？.!?；;\n';
  const sentences = [];
  let start = 0;
  for (let i = 0; i < runes.length; i++) {
    if (sentenceEnd.includes(runes[i])) {
      const s = runes.slice(start, i + 1).join('').trim();
      if (s) sentences.push(s);
      start = i + 1;
    }
  }
  if (start < runes.length) {
    const s = runes.slice(start).join('').trim();
    if (s) sentences.push(s);
  }
  if (sentences.length === 0) return [text];

  const segments = [];
  let buf = '';
  const flushBuf = () => {
    if (buf.trim()) segments.push(buf.trim());
    buf = '';
  };
  for (const s of sentences) {
    const sLen = Array.from(s).length;
    const bufLen = Array.from(buf).length;
    if (sLen > maxChars) {
      flushBuf();
      for (const part of splitLongSentence(s, maxChars)) segments.push(part);
      continue;
    }
    if (bufLen + sLen > maxChars && buf !== '') flushBuf();
    buf = buf === '' ? s : buf + s;
  }
  flushBuf();
  if (segments.length === 0) return [text];
  return segments;
}

// splitLongSentence 对单句仍超长的文本按逗号/空格/硬切分
function splitLongSentence(s, maxChars) {
  const runes = Array.from(s);
  if (runes.length <= maxChars) return [s];

  const comma = '，,、';
  const parts = [];
  let start = 0;
  for (let i = 0; i < runes.length; i++) {
    if (comma.includes(runes[i])) {
      const p = runes.slice(start, i + 1).join('').trim();
      if (p) parts.push(p);
      start = i + 1;
    }
  }
  if (start < runes.length) {
    const p = runes.slice(start).join('').trim();
    if (p) parts.push(p);
  }

  const result = [];
  let buf = '';
  for (const p of parts) {
    const pLen = Array.from(p).length;
    const bufLen = Array.from(buf).length;
    if (pLen > maxChars) {
      if (buf !== '') {
        result.push(buf.trim());
        buf = '';
      }
      const pr = Array.from(p);
      for (let i = 0; i < pr.length; i += maxChars) {
        result.push(pr.slice(i, i + maxChars).join('').trim());
      }
      continue;
    }
    if (bufLen + pLen > maxChars && buf !== '') {
      result.push(buf.trim());
      buf = p;
    } else if (buf === '') {
      buf = p;
    } else {
      buf += p;
    }
  }
  if (buf.trim() !== '') result.push(buf.trim());
  return result;
}

// isPCMWav 判断字节流是否为标准 PCM WAV（RIFF/WAVE/fmt 16/格式1/44字节头）
function isPCMWav(b) {
  if (!b || b.length < 44) return false;
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') return false;
  if (b.toString('ascii', 12, 16) !== 'fmt ') return false;
  if (b.readUInt32LE(16) !== 16) return false;
  if (b.readUInt16LE(20) !== 1) return false;
  return true;
}

// concatWAV 拼接多段 WAV 字节流（保留首段 44 字节头，更新长度字段）
function concatWAV(parts) {
  if (!parts || parts.length === 0) throw new Error('no parts');
  if (parts.length === 1) return parts[0];
  if (!isPCMWav(parts[0])) throw new Error('first part is not standard PCM WAV');
  const headerLen = 44;
  let totalData = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < headerLen) throw new Error(`part ${i} too short`);
    if (!isPCMWav(p)) throw new Error(`part ${i} is not standard PCM WAV`);
    totalData += p.length - headerLen;
  }
  const out = Buffer.alloc(headerLen + totalData);
  parts[0].copy(out, 0, 0, headerLen);
  out.writeUInt32LE((headerLen + totalData - 8) >>> 0, 4);
  out.writeUInt32LE(totalData >>> 0, 40);
  let off = headerLen;
  for (const p of parts) {
    p.copy(out, off, headerLen);
    off += p.length - headerLen;
  }
  return out;
}

// looksLikeJSON 粗略判断字节流是否为 JSON
function looksLikeJSON(b) {
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c === 0x20 || c === 0x09 || c === 0x0d || c === 0x0a) continue;
    return c === 0x7b || c === 0x5b;
  }
  return false;
}

// inferFormatFromURL 从文件名/URL 推断音频格式
function inferFormatFromURL(name, fallback) {
  let low = String(name || '').toLowerCase();
  const cut = low.search(/[?#]/);
  if (cut >= 0) low = low.slice(0, cut);
  for (const ext of ['.wav', '.mp3', '.ogg', '.m4a', '.aac']) {
    if (low.endsWith(ext)) return ext.slice(1);
  }
  return fallback;
}

// parseTencentVoiceType 解析腾讯云 TTS 音色 ID（数字），留空使用默认音色 101001
function parseTencentVoiceType(voice) {
  const v = String(voice || '').trim();
  if (!v) return 101001;
  if (!/^\d+$/.test(v) || Number(v) <= 0) {
    throw new Error('tencent TTS voice_type 应为数字: ' + voice);
  }
  return Number(v);
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSHA256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

// tencentCloudRequest 使用 TC3-HMAC-SHA256 签名调用腾讯云 API（POST JSON）
async function tencentCloudRequest(service, host, region, action, version, payloadBuf, secretID, secretKey) {
  const now = new Date();
  const timestamp = Math.floor(now.getTime() / 1000);
  const date = now.toISOString().slice(0, 10);
  const contentType = 'application/json; charset=utf-8';
  const canonicalHeaders = 'content-type:' + contentType + '\nhost:' + host + '\n';
  const signedHeaders = 'content-type;host';
  const canonicalRequest = 'POST\n/\n\n' + canonicalHeaders + '\n' + signedHeaders + '\n' + sha256Hex(payloadBuf);

  const scope = date + '/' + service + '/tc3_request';
  const stringToSign = 'TC3-HMAC-SHA256\n' + timestamp + '\n' + scope + '\n' + sha256Hex(Buffer.from(canonicalRequest, 'utf8'));
  const secretDate = hmacSHA256('TC3' + secretKey, date);
  const secretService = hmacSHA256(secretDate, service);
  const secretSigning = hmacSHA256(secretService, 'tc3_request');
  const signature = crypto.createHmac('sha256', secretSigning).update(stringToSign).digest('hex');
  const authorization = 'TC3-HMAC-SHA256 Credential=' + secretID + '/' + scope +
    ', SignedHeaders=' + signedHeaders + ', Signature=' + signature;

  const headers = {
    'Content-Type': contentType,
    'X-TC-Action': action,
    'X-TC-Timestamp': String(timestamp),
    'X-TC-Version': version,
    Authorization: authorization,
  };
  if (region) headers['X-TC-Region'] = region;

  let resp;
  try {
    resp = await fetch('https://' + host + '/', {
      method: 'POST',
      headers,
      body: payloadBuf,
      signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
    });
  } catch (e) {
    throw new Error(errMessage(e));
  }
  const respBody = Buffer.from(await resp.arrayBuffer());
  if (resp.status !== 200) {
    throw new Error(`tencent API returned ${resp.status}: ${respBody.toString('utf8')}`);
  }
  return respBody;
}

const DEFAULT_ALIYUN_TTS_URL = 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation';

function createTTSHandlers(store) {
  async function downloadAudio(audioURL) {
    let resp;
    try {
      resp = await fetch(audioURL, { method: 'GET', signal: AbortSignal.timeout(TTS_TIMEOUT_MS) });
    } catch (e) {
      throw new Error(errMessage(e));
    }
    if (resp.status !== 200) throw new Error('HTTP ' + resp.status);
    return Buffer.from(await resp.arrayBuffer());
  }

  // volcanoTTS 调用火山引擎语音合成 HTTP API（使用持久化缓存）
  async function volcanoTTS(text, voiceOverride, c) {
    let voice = c.voice || '';
    if (voiceOverride) voice = voiceOverride;

    try {
      const cached = store.getTTSCache(text, voice, 'volcano');
      if (cached) return cached;
    } catch (e) { /* 缓存读取失败时忽略 */ }

    const cluster = c.cluster || 'volcano_tts';
    const reqID = genReqID();
    const payload = {
      app: { appid: c.app_id, token: c.access_token, cluster },
      user: { uid: 'naotu' },
      audio: { voice_type: voice, encoding: 'mp3', speed_ratio: 1.0 },
      request: { reqid: reqID, text, text_type: 'plain', operation: 'query' },
    };

    let resp;
    try {
      resp = await fetch('https://openspeech.bytedance.com/api/v1/tts', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer;' + c.access_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
      });
    } catch (e) {
      throw new Error(errMessage(e));
    }

    const respBody = Buffer.from(await resp.arrayBuffer());
    if (resp.status !== 200) {
      throw new Error(`volcano API returned ${resp.status}: ${respBody.toString('utf8')}`);
    }
    let result;
    try {
      result = JSON.parse(respBody.toString('utf8'));
    } catch (e) {
      throw new Error(errMessage(e));
    }
    if (result.code !== 3000 || !result.data) {
      throw new Error(`volcano TTS error: code=${result.code} msg=${result.message}`);
    }
    try { store.setTTSCache(text, voice, 'volcano', result.data, 'mp3'); } catch (e) { /* ignore */ }
    return { audio: result.data, format: 'mp3' };
  }

  // chatTTSSingle 调用 ChatTTS 合成单段文本
  async function chatTTSSingle(text, voice, c) {
    const form = new URLSearchParams();
    form.set('text', text);
    form.set('prompt', '');
    if (voice) form.set('voice', voice);
    form.set('speed', '5');
    form.set('temperature', '0.3');
    form.set('top_p', '0.7');
    form.set('top_k', '20');
    form.set('refine_max_new_token', '384');
    form.set('infer_max_new_token', '2048');
    form.set('text_seed', '42');
    form.set('skip_refine', '0');
    form.set('is_stream', '0');
    form.set('custom_voice', '0');

    const apiURL = String(c.api_url || '').replace(/\/+$/, '') + '/tts';
    let resp;
    try {
      resp = await fetch(apiURL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
      });
    } catch (e) {
      throw new Error(errMessage(e));
    }
    const respBody = Buffer.from(await resp.arrayBuffer());
    if (resp.status !== 200) {
      throw new Error(`chat TTS returned ${resp.status}: ${respBody.toString('utf8')}`);
    }

    let audioB64 = '';
    let fmtStr = '';
    const ct = resp.headers.get('content-type') || '';
    let parsed = null;
    if (ct.includes('application/json') || looksLikeJSON(respBody)) {
      try { parsed = JSON.parse(respBody.toString('utf8')); } catch (e) { parsed = null; }
    }

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (Array.isArray(parsed.audio_files)) {
        // ChatTTS-UI 格式: {code, msg, audio_files:[{filename, url}]}
        const code = parsed.code === undefined ? 0 : parsed.code;
        if (code !== 0) throw new Error(`chat TTS error: code=${code} msg=${parsed.msg}`);
        const first = parsed.audio_files[0];
        if (!first || !first.url) throw new Error('chat TTS: audio_files 为空');
        let audioBytes;
        try {
          audioBytes = await downloadAudio(first.url);
        } catch (e) {
          throw new Error('下载音频失败: ' + errMessage(e));
        }
        audioB64 = audioBytes.toString('base64');
        fmtStr = inferFormatFromURL(first.filename, 'wav');
      } else if (parsed.audio || parsed.data) {
        // 通用 base64 格式: {audio|data, format}
        fmtStr = parsed.format || 'wav';
        audioB64 = parsed.audio || parsed.data;
      } else if (parsed.code !== undefined && parsed.code !== 0) {
        throw new Error(`chat TTS error: code=${parsed.code} msg=${parsed.msg}`);
      } else {
        throw new Error('chat TTS: 响应中没有音频数据');
      }
    } else if (parsed !== null && (ct.includes('application/json') || looksLikeJSON(respBody))) {
      // JSON 解析失败时按原始字节处理
      audioB64 = respBody.toString('base64');
      fmtStr = 'wav';
    } else {
      // 直接返回的音频字节
      audioB64 = respBody.toString('base64');
      fmtStr = 'wav';
    }
    return { audio: audioB64, format: fmtStr };
  }

  // chatTTS 调用 ChatTTS 接口，长文本自动分段合成并拼接 WAV
  async function chatTTS(text, voiceOverride, c) {
    let voice = c.voice || '';
    if (voiceOverride) voice = voiceOverride;

    try {
      const cached = store.getTTSCache(text, voice, 'chat');
      if (cached) return cached;
    } catch (e) { /* ignore */ }

    const MAX_SEG_CHARS = 80;
    const segments = splitTextForTTS(text, MAX_SEG_CHARS);
    let audioB64 = '';
    let fmtStr = 'wav';
    if (segments.length <= 1) {
      const single = await chatTTSSingle(text, voice, c);
      audioB64 = single.audio;
      fmtStr = single.format;
    } else {
      const parts = [];
      for (const seg of segments) {
        let single;
        try {
          single = await chatTTSSingle(seg, voice, c);
        } catch (e) {
          throw new Error(`合成第 ${parts.length + 1} 段失败: ` + errMessage(e));
        }
        let data;
        try {
          data = Buffer.from(single.audio, 'base64');
        } catch (e) {
          throw new Error(`解码第 ${parts.length + 1} 段音频失败: ` + errMessage(e));
        }
        parts.push(data);
        fmtStr = single.format;
      }
      let merged;
      try {
        merged = concatWAV(parts);
      } catch (e) {
        merged = parts[0];
      }
      audioB64 = merged.toString('base64');
    }
    try { store.setTTSCache(text, voice, 'chat', audioB64, fmtStr); } catch (e) { /* ignore */ }
    return { audio: audioB64, format: fmtStr };
  }

  // tencentTTSSingle 调用腾讯云 TextToVoice 合成单段文本
  async function tencentTTSSingle(text, voiceType, c) {
    const region = String(c.region || '').trim() || 'ap-guangzhou';
    const payload = {
      Text: text,
      SessionId: genReqID(),
      VoiceType: voiceType,
      Codec: 'wav',
      SampleRate: 16000,
      Speed: 0,
      Volume: 0,
      PrimaryLanguage: 1,
      ModelType: 1,
    };
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const respBody = await tencentCloudRequest('tts', 'tts.tencentcloudapi.com', region, 'TextToVoice', '2019-08-23', body, c.secret_id, c.secret_key);
    let result;
    try {
      result = JSON.parse(respBody.toString('utf8'));
    } catch (e) {
      throw new Error(errMessage(e));
    }
    const r = result.Response || {};
    if (r.Error) throw new Error(`tencent TTS error: code=${r.Error.Code} msg=${r.Error.Message}`);
    if (!r.Audio) throw new Error('tencent TTS: empty audio');
    return { audio: r.Audio, format: 'wav' };
  }

  // tencentTTS 调用腾讯云语音合成接口，长文本自动分段合成并拼接 WAV
  async function tencentTTS(text, voiceOverride, c) {
    const voice = voiceOverride || c.voice || '';
    const voiceType = parseTencentVoiceType(voice);

    try {
      const cached = store.getTTSCache(text, voice, 'tencent');
      if (cached) return cached;
    } catch (e) { /* ignore */ }

    const MAX_SEG_CHARS = 80;
    const segments = splitTextForTTS(text, MAX_SEG_CHARS);
    const list = segments.length ? segments : [text];
    let audioB64 = '';
    let fmtStr = 'wav';
    if (list.length <= 1) {
      const single = await tencentTTSSingle(text, voiceType, c);
      audioB64 = single.audio;
      fmtStr = single.format;
    } else {
      const parts = [];
      for (let i = 0; i < list.length; i++) {
        let single;
        try {
          single = await tencentTTSSingle(list[i], voiceType, c);
        } catch (e) {
          throw new Error(`合成第 ${i + 1} 段失败: ` + errMessage(e));
        }
        let data;
        try {
          data = Buffer.from(single.audio, 'base64');
        } catch (e) {
          throw new Error(`解码第 ${i + 1} 段音频失败: ` + errMessage(e));
        }
        parts.push(data);
        fmtStr = single.format;
      }
      let merged;
      try {
        merged = concatWAV(parts);
      } catch (e) {
        merged = parts[0];
      }
      audioB64 = merged.toString('base64');
    }
    try { store.setTTSCache(text, voice, 'tencent', audioB64, fmtStr); } catch (e) { /* ignore */ }
    return { audio: audioB64, format: fmtStr };
  }

  // aliyunTTSSingle 调用阿里云 DashScope 合成单段文本
  async function aliyunTTSSingle(text, voice, model, apiURL, apiKey) {
    const payload = {
      model,
      input: { text, voice },
    };
    let resp;
    try {
      resp = await fetch(apiURL, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
      });
    } catch (e) {
      throw new Error(errMessage(e));
    }
    const respBody = Buffer.from(await resp.arrayBuffer());
    if (resp.status !== 200) {
      throw new Error(`aliyun API returned ${resp.status}: ${respBody.toString('utf8')}`);
    }
    let result;
    try {
      result = JSON.parse(respBody.toString('utf8'));
    } catch (e) {
      throw new Error(errMessage(e));
    }
    // DashScope 失败时 HTTP 状态码可能仍为 200，通过 code/message 返回错误
    if (result.code && String(result.code) !== '200') {
      throw new Error(`aliyun TTS error: code=${result.code} msg=${result.message}`);
    }
    const audio = (result.output && result.output.audio) || {};
    const fmtStr = inferFormatFromURL(audio.url, 'wav');
    if (audio.data) {
      return { audio: audio.data, format: fmtStr };
    }
    if (audio.url) {
      let audioBytes;
      try {
        audioBytes = await downloadAudio(audio.url);
      } catch (e) {
        throw new Error('下载音频失败: ' + errMessage(e));
      }
      return { audio: audioBytes.toString('base64'), format: fmtStr };
    }
    throw new Error('aliyun TTS: empty audio');
  }

  // aliyunTTS 调用阿里云 DashScope 语音合成接口，长文本自动分段合成并拼接 WAV
  async function aliyunTTS(text, voiceOverride, c) {
    let voice = String(c.voice || '').trim();
    if (voiceOverride) voice = String(voiceOverride).trim();
    if (!voice) voice = 'longxiaochun';
    const model = String(c.model || '').trim() || 'cosyvoice-v2';
    const apiURL = String(c.api_url || '').trim() || DEFAULT_ALIYUN_TTS_URL;

    try {
      const cached = store.getTTSCache(text, voice, 'aliyun');
      if (cached) return cached;
    } catch (e) { /* ignore */ }

    const MAX_SEG_CHARS = 80;
    const segments = splitTextForTTS(text, MAX_SEG_CHARS);
    const list = segments.length ? segments : [text];
    let audioB64 = '';
    let fmtStr = 'wav';
    if (list.length <= 1) {
      const single = await aliyunTTSSingle(text, voice, model, apiURL, c.api_key);
      audioB64 = single.audio;
      fmtStr = single.format;
    } else {
      const parts = [];
      for (let i = 0; i < list.length; i++) {
        let single;
        try {
          single = await aliyunTTSSingle(list[i], voice, model, apiURL, c.api_key);
        } catch (e) {
          throw new Error(`合成第 ${i + 1} 段失败: ` + errMessage(e));
        }
        let data;
        try {
          data = Buffer.from(single.audio, 'base64');
        } catch (e) {
          throw new Error(`解码第 ${i + 1} 段音频失败: ` + errMessage(e));
        }
        parts.push(data);
        fmtStr = single.format;
      }
      let merged;
      try {
        merged = concatWAV(parts);
      } catch (e) {
        merged = parts[0];
      }
      audioB64 = merged.toString('base64');
    }
    try { store.setTTSCache(text, voice, 'aliyun', audioB64, fmtStr); } catch (e) { /* ignore */ }
    return { audio: audioB64, format: fmtStr };
  }

  return {
    // POST /api/tts
    async generate(req, res) {
      let body;
      try {
        body = await readJSON(req);
      } catch (e) {
        return sendError(res, 400, 'invalid body: ' + e.message);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendError(res, 400, 'invalid body: expected JSON object');
      }
      const text = typeof body.text === 'string' ? body.text : '';
      const voice = typeof body.voice === 'string' ? body.voice : '';
      if (text.trim() === '') return sendError(res, 400, 'text is required');

      const cfg = loadConfig(store);

      // 按优先级收集已启用的 TTS 服务，失败时自动尝试下一个
      const candidates = [];
      if (cfg.volcano_tts.enabled && cfg.volcano_tts.app_id !== '' && cfg.volcano_tts.access_token !== '') {
        candidates.push({ name: 'volcano', run: () => volcanoTTS(text, voice, cfg.volcano_tts) });
      }
      if (cfg.tencent_tts.enabled && cfg.tencent_tts.secret_id !== '' && cfg.tencent_tts.secret_key !== '') {
        candidates.push({ name: 'tencent', run: () => tencentTTS(text, voice, cfg.tencent_tts) });
      }
      if (cfg.aliyun_tts.enabled && cfg.aliyun_tts.api_key !== '') {
        candidates.push({ name: 'aliyun', run: () => aliyunTTS(text, voice, cfg.aliyun_tts) });
      }
      if (cfg.chat_tts.enabled && cfg.chat_tts.api_url !== '') {
        candidates.push({ name: 'chat', run: () => chatTTS(text, voice, cfg.chat_tts) });
      }
      if (candidates.length === 0) {
        return sendError(res, 400, 'no TTS service enabled, please configure in settings');
      }

      let lastErrName = '';
      let lastErr = null;
      for (const cand of candidates) {
        try {
          const r = await cand.run();
          return sendJSON(res, 200, { audio: r.audio, format: r.format });
        } catch (e) {
          lastErrName = cand.name;
          lastErr = e;
        }
      }
      return sendError(res, 500, lastErrName + ' TTS failed: ' + errMessage(lastErr));
    },

    // POST /api/tts/test
    async test(req, res) {
      let body;
      try {
        body = await readJSON(req);
      } catch (e) {
        return sendError(res, 400, 'invalid body: ' + e.message);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendError(res, 400, 'invalid body: expected JSON object');
      }
      const cfg = loadConfig(store);
      const testText = '你好，这是一个语音合成测试。';
      const provider = typeof body.provider === 'string' ? body.provider : '';

      if (provider === 'volcano') {
        let appID = typeof body.app_id === 'string' ? body.app_id.trim() : '';
        if (!appID) appID = cfg.volcano_tts.app_id;
        let token = typeof body.access_token === 'string' ? body.access_token.trim() : '';
        if (token === '' || token === '******') token = cfg.volcano_tts.access_token;
        let voice = typeof body.voice === 'string' ? body.voice.trim() : '';
        if (!voice) voice = cfg.volcano_tts.voice;
        if (!appID || !token) return sendError(res, 400, 'App ID 或 Access Token 未配置');
        const testCfg = { enabled: true, app_id: appID, access_token: token, voice, cluster: cfg.volcano_tts.cluster };
        try {
          const r = await volcanoTTS(testText, '', testCfg);
          return sendJSON(res, 200, { success: true, message: '测试成功，已生成语音', audio: r.audio, format: r.format });
        } catch (e) {
          return sendJSON(res, 200, { success: false, message: '测试失败：' + errMessage(e) });
        }
      }

      if (provider === 'chat') {
        let apiURL = typeof body.api_url === 'string' ? body.api_url.trim() : '';
        if (!apiURL) apiURL = cfg.chat_tts.api_url;
        let voice = typeof body.voice === 'string' ? body.voice.trim() : '';
        if (!voice) voice = cfg.chat_tts.voice;
        if (!apiURL) return sendError(res, 400, 'API URL 未配置');
        const testCfg = { enabled: true, api_url: apiURL, voice };
        try {
          const r = await chatTTS(testText, '', testCfg);
          return sendJSON(res, 200, { success: true, message: '测试成功，已生成语音', audio: r.audio, format: r.format });
        } catch (e) {
          return sendJSON(res, 200, { success: false, message: '测试失败：' + errMessage(e) });
        }
      }

      if (provider === 'tencent') {
        let secretID = typeof body.secret_id === 'string' ? body.secret_id.trim() : '';
        if (!secretID) secretID = cfg.tencent_tts.secret_id;
        let secretKey = typeof body.secret_key === 'string' ? body.secret_key.trim() : '';
        if (secretKey === '' || secretKey === '******') secretKey = cfg.tencent_tts.secret_key;
        let region = typeof body.region === 'string' ? body.region.trim() : '';
        if (!region) region = cfg.tencent_tts.region;
        let voice = typeof body.voice === 'string' ? body.voice.trim() : '';
        if (!voice) voice = cfg.tencent_tts.voice;
        if (!secretID || !secretKey) return sendError(res, 400, 'SecretId 或 SecretKey 未配置');
        const testCfg = { enabled: true, secret_id: secretID, secret_key: secretKey, region, voice };
        try {
          const r = await tencentTTS(testText, '', testCfg);
          return sendJSON(res, 200, { success: true, message: '测试成功，已生成语音', audio: r.audio, format: r.format });
        } catch (e) {
          return sendJSON(res, 200, { success: false, message: '测试失败：' + errMessage(e) });
        }
      }

      if (provider === 'aliyun') {
        let apiKey = typeof body.api_key === 'string' ? body.api_key.trim() : '';
        if (apiKey === '' || apiKey === '******') apiKey = cfg.aliyun_tts.api_key;
        if (!apiKey) return sendError(res, 400, 'API Key 未配置');
        let model = typeof body.model === 'string' ? body.model.trim() : '';
        if (!model) model = cfg.aliyun_tts.model;
        let voice = typeof body.voice === 'string' ? body.voice.trim() : '';
        if (!voice) voice = cfg.aliyun_tts.voice;
        let apiURL = typeof body.api_url === 'string' ? body.api_url.trim() : '';
        if (!apiURL) apiURL = cfg.aliyun_tts.api_url;
        const testCfg = { enabled: true, api_key: apiKey, model, voice, api_url: apiURL };
        try {
          const r = await aliyunTTS(testText, '', testCfg);
          return sendJSON(res, 200, { success: true, message: '测试成功，已生成语音', audio: r.audio, format: r.format });
        } catch (e) {
          return sendJSON(res, 200, { success: false, message: '测试失败：' + errMessage(e) });
        }
      }

      sendError(res, 400, '未知的 TTS provider: ' + provider);
    },
  };
}

module.exports = { createTTSHandlers, splitTextForTTS, splitLongSentence, concatWAV, isPCMWav, inferFormatFromURL, parseTencentVoiceType };
