// MCP 服务：提供 SSE / Streamable HTTP / stdio 三种接入方式，
// 工具与 Go 版本保持一致：创建/查询/管理思维导图、写入导图与动画快照、生成视频导出地址。
'use strict';

const readline = require('readline');
const { randHex, readBody, sendJSON, sendError, HttpError } = require('./http');

const SERVER_NAME = 'mindflick-mcp';
const VERSION = '1.0.0';

// 导图结构规范：MCP 客户端据此生成 root_json 后调用 create_mindmap / generate_mindmap
const mindMapSpec = `导图根节点 JSON 字符串，结构如下：
{"id":"root","topic":"中心主题","theme":"classic","bg":"light","children":[{"id":"n1","topic":"子主题","direction":"right","children":[{"id":"n3","topic":"孙主题","children":[]}]},{"id":"n2","topic":"子主题","direction":"left","children":[]}]}
规则：
1. id 字符串唯一，根节点用 "root"，其余建议 "n_"+随机串；children 默认 []
2. 根节点直接子节点必须设置 direction 为 "left" 或 "right"，并左右均衡分布
3. topic 简洁明了；theme 可选 classic/vibrant/forest/elegant/business/candy/ocean；bg 可选 light/dark`;

// 动画快照规范：MCP 客户端据此生成 snapshots_json 后调用 generate_animation
const animationSpec = `动画快照 JSON 数组，每个元素为：
{"name":"快照名称","delay":5000,"narration":"解说文字","state":{"selectedId":"节点id","collapsed":{},"positions":{},"view":{"scale":0.8,"tx":0,"ty":0}}}
规则：
1. state.collapsed 是映射 {节点id:true} 表示该节点折叠（其子节点隐藏）；不在其中的节点为展开；根节点永不折叠
2. 快照序列应"逐级展开+逐一解说"：快照1 总览（折叠所有一级节点的子节点, selectedId=根, scale≈0.7）；从快照2 起逐个选中一级节点并逐级展开解说；最后一个快照总结（所有节点展开 collapsed={}, selectedId=根, scale≈0.6, tx=0,ty=0, narration 为总结发言）
3. selectedId 必须为该导图真实存在的节点 id；narration 为该节点内容解说 2-4 句
4. delay 毫秒，默认 5000；positions 通常留空 {}；view.tx/ty 使选中节点大致居中（根节点居中为 0,0）`;

function numProp(description) {
  return { type: 'number', description };
}

function strProp(description) {
  return { type: 'string', description };
}

const TOOL_DEFS = [
  {
    name: 'create_mindmap',
    description: '创建一个空白的思维导图，或按导图结构规范传入完整导图 JSON（root_json）。返回新建导图的 id 与 title。',
    inputSchema: {
      type: 'object',
      properties: {
        title: strProp('导图标题'),
        root_json: strProp('导图根节点 JSON 字符串。' + mindMapSpec),
      },
      required: ['title'],
    },
  },
  {
    name: 'list_mindmaps',
    description: '列出当前保存的所有思维导图，返回每张导图的 id 与 title。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_mindmap',
    description: '根据 id 获取某张思维导图的完整内容（含节点结构、主题、动画快照等）。',
    inputSchema: {
      type: 'object',
      properties: { id: numProp('导图 id') },
      required: ['id'],
    },
  },
  {
    name: 'update_mindmap',
    description: '更新一张已有思维导图的标题或节点结构（root_json）。未提供的字段保持不变。',
    inputSchema: {
      type: 'object',
      properties: {
        id: numProp('导图 id'),
        title: strProp('新的标题（可选）'),
        root_json: strProp('新的导图根节点 JSON（可选），覆盖原有结构。' + mindMapSpec),
      },
      required: ['id'],
    },
  },
  {
    name: 'delete_mindmap',
    description: '根据 id 删除一张思维导图。',
    inputSchema: {
      type: 'object',
      properties: { id: numProp('导图 id') },
      required: ['id'],
    },
  },
  {
    name: 'generate_mindmap',
    description: '你应按导图结构规范自行生成导图 JSON，然后通过 root_json 传入；系统校验并保存。系统不会调用任何 AI 接口，请就地完成导图设计。',
    inputSchema: {
      type: 'object',
      properties: {
        root_json: strProp('由你生成的导图根节点 JSON 字符串。' + mindMapSpec),
        title: strProp('导图标题（可选，缺省用 root_json 的中心主题）'),
      },
      required: ['root_json'],
    },
  },
  {
    name: 'generate_animation',
    description: '你应根据目标导图（先用 get_mindmap 获取其节点结构与真实 id）自行设计「逐级展开+解说」动画快照，然后通过 snapshots_json 传入；系统校验并写入该导图。系统不会调用任何 AI 接口，请就地生成快照 JSON 数组。之后可通过 export_video 导出视频。',
    inputSchema: {
      type: 'object',
      properties: {
        id: numProp('目标导图 id（先用 get_mindmap 获取节点 id，selectedId 必须使用真实节点 id）'),
        snapshots_json: strProp('由你生成的快照 JSON 数组字符串。' + animationSpec),
      },
      required: ['id', 'snapshots_json'],
    },
  },
  {
    name: 'export_video',
    description: '为指定 id（需已生成动画快照）的思维导图生成一个视频导出任务，返回 play_url。在浏览器打开该地址即可自动播放并把动画录制导出为 webm 视频。',
    inputSchema: {
      type: 'object',
      properties: { id: numProp('导图 id') },
      required: ['id'],
    },
  },
];

// ---- 参数提取辅助 ----

function str(args, key) {
  if (args && typeof args === 'object' && typeof args[key] === 'string') {
    return args[key].trim();
  }
  return '';
}

function num(args, key) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('参数格式错误');
  }
  const v = args[key];
  if (v === undefined || v === null) throw new Error(`缺少必填参数 ${key}`);
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  throw new Error(`参数 ${key} 应为数字`);
}

function parseRoot(raw) {
  raw = String(raw || '').trim();
  if (!raw) return null;
  let root;
  try {
    root = JSON.parse(raw);
  } catch (e) {
    throw new Error('root_json 解析失败: ' + e.message);
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    throw new Error('root_json 解析失败: 应为 JSON 对象');
  }
  return root;
}

function ensureRootID(root, title) {
  if (!root) root = { topic: title };
  if (!root.id) root.id = 'root_' + randHex(8);
  return root;
}

function createMCP(store, logger) {
  const log = logger || (() => {});
  const sessions = new Map();

  function errorResult(msg) {
    return { error: msg };
  }

  // ---- 工具实现 ----
  const toolRunners = {
    async create_mindmap(args) {
      let title = str(args, 'title');
      if (!title) title = '新建脑图';
      let root;
      try {
        root = parseRoot(str(args, 'root_json'));
      } catch (e) {
        return errorResult(e.message);
      }
      try {
        const m = store.createMindMap(title, ensureRootID(root, title));
        return { data: { id: m.id, title: m.title } };
      } catch (e) {
        return errorResult(e.message);
      }
    },
    async list_mindmaps() {
      try {
        const list = store.listMindMaps();
        return { data: { data: list.map((m) => ({ id: m.id, title: m.title })) } };
      } catch (e) {
        return errorResult(e.message);
      }
    },
    async get_mindmap(args) {
      let id;
      try {
        id = num(args, 'id');
      } catch (e) {
        return errorResult(e.message);
      }
      try {
        const m = store.getMindMap(id);
        return { data: m };
      } catch (e) {
        return errorResult(e.code === 'NOT_FOUND' ? 'not found' : e.message);
      }
    },
    async update_mindmap(args) {
      let id;
      try {
        id = num(args, 'id');
      } catch (e) {
        return errorResult(e.message);
      }
      let m;
      try {
        m = store.getMindMap(id);
      } catch (e) {
        return errorResult(e.code === 'NOT_FOUND' ? 'not found' : e.message);
      }
      const t = str(args, 'title');
      if (t) m.title = t;
      const raw = str(args, 'root_json');
      if (raw) {
        let root;
        try {
          root = parseRoot(raw);
        } catch (e) {
          return errorResult(e.message);
        }
        m.root = ensureRootID(root, m.title);
      }
      try {
        store.updateMindMap(m.id, m.title, m.root);
        return { data: { id: m.id, title: m.title } };
      } catch (e) {
        return errorResult(e.code === 'NOT_FOUND' ? 'not found' : e.message);
      }
    },
    async delete_mindmap(args) {
      let id;
      try {
        id = num(args, 'id');
      } catch (e) {
        return errorResult(e.message);
      }
      try {
        store.deleteMindMap(id);
        return { data: { deleted: true, id } };
      } catch (e) {
        return errorResult(e.code === 'NOT_FOUND' ? 'not found' : e.message);
      }
    },
    async generate_mindmap(args) {
      const raw = str(args, 'root_json');
      if (!raw) return errorResult('缺少必填参数 root_json（请按导图结构规范生成后传入）');
      let root;
      try {
        root = parseRoot(raw);
      } catch (e) {
        return errorResult('root_json 不是合法导图 JSON: ' + e.message);
      }
      let title = str(args, 'title');
      if (!title) title = (root && typeof root.topic === 'string') ? root.topic.trim() : '';
      if (!title) title = '生成的脑图';
      try {
        const m = store.createMindMap(title, ensureRootID(root, title));
        return { data: m };
      } catch (e) {
        return errorResult(e.message);
      }
    },
    async generate_animation(args) {
      let id;
      try {
        id = num(args, 'id');
      } catch (e) {
        return errorResult(e.message);
      }
      let m;
      try {
        m = store.getMindMap(id);
      } catch (e) {
        return errorResult(e.code === 'NOT_FOUND' ? 'not found' : e.message);
      }
      const raw = str(args, 'snapshots_json');
      if (!raw) return errorResult('缺少必填参数 snapshots_json（请按动画快照规范生成后传入）');
      let snaps;
      try {
        snaps = JSON.parse(raw);
      } catch (e) {
        return errorResult('snapshots_json 不是合法快照 JSON 数组: ' + e.message);
      }
      if (!Array.isArray(snaps)) {
        return errorResult('snapshots_json 不是合法快照 JSON 数组: 应为数组');
      }
      if (snaps.length === 0) return errorResult('快照数组不能为空');
      if (!m.root || typeof m.root !== 'object') {
        m.root = { id: 'root_' + randHex(8) };
      }
      m.root.snapshots = snaps;
      try {
        store.updateMindMap(m.id, m.title, m.root);
        return { data: { id: m.id, title: m.title, snapshots: snaps.length } };
      } catch (e) {
        return errorResult(e.code === 'NOT_FOUND' ? 'not found' : e.message);
      }
    },
    async export_video(args) {
      let id;
      try {
        id = num(args, 'id');
      } catch (e) {
        return errorResult(e.message);
      }
      let m;
      try {
        m = store.getMindMap(id);
      } catch (e) {
        return errorResult(e.code === 'NOT_FOUND' ? 'not found' : e.message);
      }
      return {
        data: {
          id: m.id,
          title: m.title,
          play_url: '/mcp/play/' + String(id),
          hint: '请在浏览器中打开 play_url，页面会自动播放动画；点击页面上的“开始录制”即可将该动画导出为 webm 视频，录完可下载。',
        },
      };
    },
  };

  const toolMap = {};
  for (const def of TOOL_DEFS) {
    toolMap[def.name] = { def, run: toolRunners[def.name] };
  }

  // ---- JSON-RPC 处理 ----

  async function handleRPC(msg) {
    if (Array.isArray(msg)) {
      const out = [];
      for (const item of msg) {
        const r = await handleRPC(item);
        if (r) out.push(r);
      }
      return out.length ? out : null;
    }
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      if (msg && typeof msg === 'object' && msg.id !== undefined) {
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Invalid Request' } };
      }
      return null;
    }
    const hasId = msg.id !== undefined && msg.id !== null;
    const reply = (result) => (hasId ? { jsonrpc: '2.0', id: msg.id, result } : null);
    const fail = (code, message) => (hasId ? { jsonrpc: '2.0', id: msg.id, error: { code, message } } : null);

    try {
      switch (msg.method) {
        case 'initialize': {
          const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
          const pv = typeof params.protocolVersion === 'string' && params.protocolVersion
            ? params.protocolVersion : '2024-11-05';
          return reply({
            protocolVersion: pv,
            capabilities: { tools: {} },
            serverInfo: { name: SERVER_NAME, version: VERSION },
          });
        }
        case 'notifications/initialized':
        case 'notifications/cancelled':
          return null;
        case 'ping':
          return reply({});
        case 'tools/list':
          return reply({ tools: TOOL_DEFS });
        case 'tools/call': {
          const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
          const tool = toolMap[params.name];
          if (!tool) return fail(-32602, 'Tool not found: ' + params.name);
          const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
          const r = await tool.run(args);
          if (r.error) {
            return reply({ content: [{ type: 'text', text: r.error }], isError: true });
          }
          return reply({ content: [{ type: 'text', text: JSON.stringify(r.data) }] });
        }
        case 'resources/list':
          return reply({ resources: [] });
        case 'prompts/list':
          return reply({ prompts: [] });
        default:
          if (!hasId) return null;
          return fail(-32601, 'Method not found: ' + msg.method);
      }
    } catch (e) {
      return fail(-32603, 'Internal error: ' + (e && e.message ? e.message : String(e)));
    }
  }

  // ---- SSE 传输 ----

  function handleSSE(req, res) {
    const sessionId = randHex(16);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    let endpoint = '/mcp/message?sessionId=' + sessionId;
    const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const proto = fwdProto || (req.socket && req.socket.encrypted ? 'https' : 'http');
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (host) endpoint = `${proto}://${host}${endpoint}`;

    res.write('event: endpoint\ndata: ' + endpoint + '\n\n');

    const session = { id: sessionId, res, closed: false };
    sessions.set(sessionId, session);
    const heartbeat = setInterval(() => {
      if (session.closed) return;
      try { res.write(': ping\n\n'); } catch (e) { /* ignore */ }
    }, 30000);
    if (heartbeat.unref) heartbeat.unref();

    const cleanup = () => {
      if (session.closed) return;
      session.closed = true;
      clearInterval(heartbeat);
      sessions.delete(sessionId);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  function writeSSE(session, payload) {
    if (session.closed) return;
    try {
      session.res.write('event: message\ndata: ' + JSON.stringify(payload) + '\n\n');
    } catch (e) { /* ignore */ }
  }

  async function handleMessage(req, res, url) {
    const sessionId = url.searchParams.get('sessionId') || '';
    const session = sessions.get(sessionId);
    if (!session) {
      return sendError(res, 400, 'session not found');
    }
    let body;
    try {
      body = await readBody(req, 8 * 1024 * 1024);
    } catch (e) {
      return sendError(res, e instanceof HttpError ? e.status : 400, e.message);
    }
    let msg;
    try {
      msg = JSON.parse(body.toString('utf8') || 'null');
    } catch (e) {
      return sendError(res, 400, 'invalid JSON: ' + e.message);
    }
    res.writeHead(202);
    res.end();
    if (!msg) return;
    const items = Array.isArray(msg) ? msg : [msg];
    for (const item of items) {
      const response = await handleRPC(item);
      if (response) {
        if (Array.isArray(response)) {
          for (const r of response) writeSSE(session, r);
        } else {
          writeSSE(session, response);
        }
      }
    }
  }

  // ---- Streamable HTTP 传输（无状态 JSON 响应） ----

  async function handleStreamable(req, res) {
    let body;
    try {
      body = await readBody(req, 8 * 1024 * 1024);
    } catch (e) {
      return sendError(res, e instanceof HttpError ? e.status : 400, e.message);
    }
    let msg;
    try {
      msg = JSON.parse(body.toString('utf8') || 'null');
    } catch (e) {
      return sendError(res, 400, 'invalid JSON: ' + e.message);
    }
    if (!msg) return sendError(res, 400, 'invalid request');

    const isBatch = Array.isArray(msg);
    const items = isBatch ? msg : [msg];
    const responses = [];
    for (const item of items) {
      const response = await handleRPC(item);
      if (response) {
        if (Array.isArray(response)) responses.push(...response);
        else responses.push(response);
      }
    }
    if (responses.length === 0) {
      res.writeHead(202);
      res.end();
      return;
    }
    sendJSON(res, 200, isBatch ? responses : responses[0]);
  }

  // ---- 统一 HTTP 入口：返回 true 表示已处理 ----

  async function handleHttp(req, res, url) {
    const p = url.pathname;
    if (p === '/mcp/sse' && req.method === 'GET') {
      handleSSE(req, res);
      return true;
    }
    if (p === '/mcp/message' && req.method === 'POST') {
      await handleMessage(req, res, url);
      return true;
    }
    if (p === '/mcp' && req.method === 'POST') {
      await handleStreamable(req, res);
      return true;
    }
    if (p === '/mcp' && req.method === 'GET') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', Allow: 'POST' });
      res.end(JSON.stringify({ error: 'method not allowed' }) + '\n');
      return true;
    }
    return false;
  }

  // ---- stdio 传输 ----

  function serveStdio() {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    let chain = Promise.resolve();
    rl.on('line', (line) => {
      chain = chain.then(async () => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg;
        try {
          msg = JSON.parse(trimmed);
        } catch (e) {
          return;
        }
        const response = await handleRPC(msg);
        if (response) {
          process.stdout.write(JSON.stringify(response) + '\n');
        }
      }).catch((e) => {
        log('MCP stdio 处理失败: ' + (e && e.message ? e.message : String(e)));
      });
    });
    rl.on('close', () => {
      chain.finally(() => {
        if (process.stdin.destroy) process.stdin.destroy();
      });
    });
    log('MCP stdio 模式已启动，等待客户端连接...');
  }

  return { handleHttp, serveStdio, handleRPC };
}

module.exports = { createMCP, TOOL_DEFS };
