// AI 助手：调用大语言模型（OpenAI 兼容接口）生成导图/动画
'use strict';

const { sendJSON, sendError, readJSON } = require('./http');
const { loadConfig } = require('./config');

const LLM_TIMEOUT_MS = 1200 * 1000;

// buildSystemPrompt 根据模式构建系统提示词
function buildSystemPrompt(mode, context) {
  if (mode === 'mindmap') {
    return `你是一个思维导图生成助手。根据用户的描述，生成一个思维导图的 JSON 结构。
要求：
1. 只返回纯 JSON，不要包含任何解释文字或 markdown 代码块标记
2. JSON 格式如下：
{"id":"root","topic":"中心主题","theme":"classic","bg":"light","children":[{"id":"n1","topic":"子主题1","direction":"right","children":[]},{"id":"n2","topic":"子主题2","direction":"left","children":[]}]}
3. 根节点的直接子节点必须设置 direction 字段为 "left" 或 "right"，并左右均衡分布
4. 各级子节点数量根据主题内容自行决定，层级合理即可
5. topic 简洁明了
6. id 使用 "root" 或 "n_" 加随机字符串`;
  }
  if (mode === 'animation') {
    let ctxInfo = '';
    if (context && String(context).trim() !== '') {
      ctxInfo = '\n\n当前思维导图结构（生成的快照必须基于此结构的真实节点 id）：\n' + context;
    }
    return `你是一个思维导图动画快照生成助手。根据用户的描述，为思维导图生成一系列"逐级展开+逐一解说"的动画快照序列。

【核心规则：collapsed 字段】
- state.collapsed 是一个映射，键为节点 id，值为 true，表示该节点被折叠（其所有子节点隐藏不显示）
- 不在 collapsed 中的节点都是展开的（子节点可见）
- 根节点永远不要加入 collapsed

【快照序列设计要求】
1. 快照1（总览）：
   - 显示根节点和所有一级节点，其它级别节点全部隐藏
   - 实现：把所有一级节点加入 collapsed（折叠它们的子节点）
   - selectedId 设为根节点 id
   - narration 介绍整个思维导图的主题和总体结构
   - view.scale 设为 0.7（总览视角较高，能看到全貌）

2. 从快照2开始，逐级展开选中节点并解说：
   - 按逻辑顺序逐个选中一级节点，展开当前选中的一级节点（从 collapsed 中移除它，显示其二级子节点），解说该一级节点的内容
   - 接着选中刚展开的二级节点，展开它（从 collapsed 中移除，显示三级子节点），解说该二级节点
   - 如此逐级深入，选中并展开当前分支的下一级，逐一解说介绍
   - 一条分支介绍完后，回到下一个一级节点，重复逐级展开+解说的过程

3. 最后一个快照（总结，必须生成，优先级最高）：
   - 所有节点全部展开（state.collapsed 设为空 {}，显示完整导图全貌）
   - selectedId 设为根节点 id
   - view.scale 设为 0.6（高视角，能看到整体全局）
   - view.tx=0, view.ty=0（根节点居中）
   - narration 为总结性发言，概括整个思维导图的核心内容、关键要点和整体逻辑，3-5 句话
   - 重要：若 token 预算紧张，宁可精简中间节点的解说（合并同层级节点、减少解说句数），也必须保证最后生成此总结快照

4. 视角控制（view.scale 智能调整）：
   - 展开的层级越多，scale 越小（视角越高/拉远，能看到更多节点）
   - 介绍末级节点（叶子节点）时，scale 增大（视角拉低/拉近，聚焦细节）
   - 建议：根节点总览 scale=0.7，展开一级 scale=0.8，展开二级 scale=0.9，展开三级 scale=1.0，介绍末级节点 scale=1.1
   - view.tx 和 view.ty 控制平移，使当前选中的节点居中显示。根节点居中时 tx=0,ty=0；选中其它节点时，根据节点在导图中的大致位置估算 tx/ty 让其居中（右侧节点 tx 为负数，左侧节点 tx 为正数，上方节点 ty 为正数，下方节点 ty 为负数）

5. 解说要求：
   - 每个快照的 narration 必须解说当前 selectedId 对应节点的内容，简洁明了，2-4 句话
   - 解说要体现节点之间的逻辑关系和层次

【输出格式】
1. 只返回纯 JSON 数组，不要包含任何解释文字或 markdown 代码块标记
2. 每个快照格式：
{"name":"快照名称","delay":5000,"narration":"解说文字","state":{"selectedId":"节点id","collapsed":{},"positions":{},"view":{"scale":0.8,"tx":0,"ty":0}}}
3. delay 单位毫秒，默认 5000（5秒）
4. positions 留空 {} 即可
5. 快照数量根据导图层级和节点数决定，确保每个节点都被选中介绍过，最后必须包含一个总结快照` + ctxInfo;
  }
  return '你是一个智能助手，请根据用户的输入给出有帮助的回答。';
}

// 各服务商均使用 OpenAI 兼容的 chat/completions 接口
const LLM_PROVIDERS = {
  volcano: { configKey: 'volcano_llm', defaultBase: 'https://ark.cn-beijing.volces.com/api/v3', defaultModel: 'doubao-pro-32k' },
  hunyuan: { configKey: 'hunyuan_llm', defaultBase: 'https://api.hunyuan.cloud.tencent.com/v1', defaultModel: 'hunyuan-turbos-latest' },
  qwen: { configKey: 'qwen_llm', defaultBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen-plus' },
  openai: { configKey: 'openai_llm', defaultBase: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini' },
};
const LLM_ORDER = ['volcano', 'hunyuan', 'qwen', 'openai'];

// activeLLM 按优先级选取已启用且配置了 API Key 的大模型（火山引擎优先）
function activeLLM(cfg) {
  for (const provider of LLM_ORDER) {
    const meta = LLM_PROVIDERS[provider];
    const c = cfg[meta.configKey] || {};
    if (c.enabled && c.api_key) {
      return {
        provider,
        apiKey: c.api_key,
        model: c.model,
        apiURL: c.api_url,
        defaultBase: meta.defaultBase,
        defaultModel: meta.defaultModel,
      };
    }
  }
  return null;
}

// resolveChatURL 将用户填写的 API URL 规整为完整的 chat/completions 端点
function resolveChatURL(raw, defaultBase) {
  let u = raw === undefined || raw === null ? '' : String(raw).trim();
  if (!u) u = defaultBase || LLM_PROVIDERS.volcano.defaultBase;
  u = u.replace(/\/+$/, '');
  if (u.endsWith('/chat/completions')) return u;
  if (u.endsWith('/responses')) u = u.slice(0, -'/responses'.length);
  return u + '/chat/completions';
}

// cleanCodeFence 清除可能存在的 markdown 代码块标记
function cleanCodeFence(s) {
  let out = String(s || '').trim();
  if (out.startsWith('```')) {
    const idx = out.indexOf('\n');
    if (idx > 0) out = out.slice(idx + 1);
  }
  if (out.endsWith('```')) out = out.slice(0, -3);
  return out.trim();
}

function errMessage(e) {
  if (!e) return 'unknown error';
  const cause = e.cause && (e.cause.message || e.cause.code);
  return cause ? e.message + ': ' + cause : (e.message || String(e));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createAIHandlers(store, logger) {
  // doLLMRequest 执行单次 LLM 请求，返回 { content, retryable }
  async function doLLMRequest(apiURL, apiKey, body) {
    let resp;
    try {
      resp = await fetch(apiURL, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
        },
        body,
        signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      });
    } catch (e) {
      // 网络错误/超时，不重试
      return { err: new Error(errMessage(e)), retryable: false };
    }

    let respBody;
    try {
      respBody = Buffer.from(await resp.arrayBuffer()).toString('utf8');
    } catch (e) {
      return { err: new Error(errMessage(e)), retryable: false };
    }

    // 429 限流：可重试
    if (resp.status === 429) {
      return { err: new Error(`ark API returned ${resp.status}: ${respBody}`), retryable: true };
    }
    if (resp.status !== 200) {
      return { err: new Error(`ark API returned ${resp.status}: ${respBody}`), retryable: false };
    }

    let result;
    try {
      result = JSON.parse(respBody);
    } catch (e) {
      return { err: new Error('parse response: ' + e.message), retryable: false };
    }
    if (result.error) {
      return { err: new Error(`${result.error.type}: ${result.error.message}`), retryable: false };
    }
    if (!Array.isArray(result.choices) || result.choices.length === 0) {
      return { err: new Error('no choices in response'), retryable: false };
    }
    const content = result.choices[0] && result.choices[0].message && result.choices[0].message.content;
    return { content: typeof content === 'string' ? content : '', retryable: false };
  }

  // callLLM 调用大模型接口（OpenAI 兼容格式），遇 429 限流时指数退避重试（最多 3 次）
  async function callLLM(c, systemPrompt, userPrompt, maxTokens) {
    const apiURL = resolveChatURL(c.apiURL, c.defaultBase);
    const model = c.model || c.defaultModel || LLM_PROVIDERS.volcano.defaultModel;
    const payload = {
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.7,
      max_tokens: maxTokens,
      stream: false,
    };
    const body = JSON.stringify(payload);
    const maxRetries = 3;
    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        await sleep((1 << (attempt - 1)) * 1000);
      }
      const r = await doLLMRequest(apiURL, c.apiKey, body);
      if (!r.err) return r.content;
      lastErr = r.err;
      if (!r.retryable) throw r.err;
    }
    throw lastErr || new Error('AI 调用失败');
  }

  return {
    // POST /api/ai/chat
    async chat(req, res) {
      let body;
      try {
        body = await readJSON(req);
      } catch (e) {
        return sendError(res, 400, 'invalid body: ' + e.message);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendError(res, 400, 'invalid body: expected JSON object');
      }
      const prompt = typeof body.prompt === 'string' ? body.prompt : '';
      if (prompt.trim() === '') return sendError(res, 400, 'prompt is required');
      const mode = typeof body.mode === 'string' ? body.mode : '';
      const context = typeof body.context === 'string' ? body.context : '';

      const cfg = loadConfig(store);
      const llm = activeLLM(cfg);
      if (!llm) {
        return sendError(res, 400, 'AI 未启用，请在设置中配置大模型接口信息');
      }

      const systemPrompt = buildSystemPrompt(mode, context);
      const maxTokens = mode === 'animation' ? 8192 : 4096;

      try {
        let content = await callLLM(llm, systemPrompt, prompt, maxTokens);
        content = cleanCodeFence(content);
        sendJSON(res, 200, { content, mode });
      } catch (e) {
        sendError(res, 500, 'AI 调用失败: ' + errMessage(e));
      }
    },

    // POST /api/ai/test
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
      const provider = (typeof body.provider === 'string' ? body.provider.trim().toLowerCase() : '') || 'volcano';
      const meta = LLM_PROVIDERS[provider];
      if (!meta) return sendError(res, 400, '未知的大模型 provider: ' + (body.provider || ''));
      const saved = cfg[meta.configKey] || {};

      let apiKey = typeof body.api_key === 'string' ? body.api_key.trim() : '';
      if (apiKey === '' || apiKey === '******') apiKey = saved.api_key || '';
      if (!apiKey) return sendError(res, 400, 'API Key 未配置');

      let model = typeof body.model === 'string' ? body.model.trim() : '';
      if (!model) model = saved.model || '';
      if (!model) model = meta.defaultModel;

      let apiURL = typeof body.api_url === 'string' ? body.api_url.trim() : '';
      if (!apiURL) apiURL = saved.api_url || '';

      const testCfg = { provider, apiKey, model, apiURL, defaultBase: meta.defaultBase, defaultModel: meta.defaultModel };
      try {
        const content = await callLLM(testCfg, '你是配置测试助手，请直接回复：配置测试成功。', '测试', 256);
        sendJSON(res, 200, { success: true, message: '测试成功，模型响应：' + String(content || '').trim() });
      } catch (e) {
        sendJSON(res, 200, { success: false, message: '测试失败：' + errMessage(e) });
      }
    },
  };
}

module.exports = { createAIHandlers, buildSystemPrompt, resolveChatURL, cleanCodeFence, LLM_PROVIDERS, activeLLM };
