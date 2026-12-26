#!/usr/bin/env node
// 入口：静态资源、中间件、内嵌存储、HTTP 服务与 MCP 服务
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { createStore } = require('./lib/store');
const { createMindMapHandlers } = require('./lib/mindmap');
const { createConfigHandlers } = require('./lib/settings');
const { createUploadHandlers } = require('./lib/upload');
const { createAIHandlers } = require('./lib/ai');
const { createTTSHandlers } = require('./lib/tts');
const { createMCP } = require('./lib/mcp');
const { sendError } = require('./lib/http');

const WEB_DIR = path.join(__dirname, 'web');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.txt': 'text/plain; charset=utf-8',
};

function contentType(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function parseArgs(argv) {
  const opts = {
    host: process.env.HOST || '0.0.0.0',
    port: process.env.PORT ? parseInt(process.env.PORT, 10) : 10007,
    db: process.env.MINDFLICK_DB || 'naotu.db',
    uploads: process.env.MINDFLICK_UPLOADS_DIR || 'uploads',
    mcpStdio: false,
  };
  if (!Number.isInteger(opts.port) || opts.port <= 0 || opts.port > 65535) opts.port = 10007;

  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inlineVal = null;
    if (arg.startsWith('--') && arg.includes('=')) {
      const idx = arg.indexOf('=');
      inlineVal = arg.slice(idx + 1);
      arg = arg.slice(0, idx);
    }
    const takeVal = () => {
      if (inlineVal !== null) return inlineVal;
      if (i + 1 < argv.length) {
        i += 1;
        return argv[i];
      }
      return '';
    };
    switch (arg) {
      case '--addr':
      case '-addr': {
        const v = String(takeVal()).trim();
        const m = v.match(/^(.*):(\d+)$/);
        if (m) {
          if (m[1]) opts.host = m[1];
          opts.port = parseInt(m[2], 10);
        } else if (/^\d+$/.test(v)) {
          opts.port = parseInt(v, 10);
        }
        break;
      }
      case '--port':
      case '-port': {
        const n = parseInt(takeVal(), 10);
        if (Number.isInteger(n) && n > 0 && n <= 65535) opts.port = n;
        break;
      }
      case '--db':
      case '-db':
        opts.db = takeVal() || opts.db;
        break;
      case '--uploads':
      case '-uploads':
        opts.uploads = takeVal() || opts.uploads;
        break;
      case '--mcp-stdio':
      case '-mcp-stdio':
        opts.mcpStdio = true;
        break;
      default:
        break;
    }
  }
  if (!opts.host || opts.host === ':') opts.host = '0.0.0.0';
  return opts;
}

// serveStaticFile 安全地提供静态文件（校验路径不越界）
function serveStaticFile(req, res, baseDir, relPath) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('method not allowed');
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(relPath);
  } catch (e) {
    sendError(res, 400, 'invalid path');
    return;
  }
  if (decoded.includes('\0')) {
    sendError(res, 400, 'invalid path');
    return;
  }
  const rootDir = path.resolve(baseDir);
  const filePath = path.resolve(rootDir, '.' + path.sep + decoded);
  if (filePath !== rootDir && !filePath.startsWith(rootDir + path.sep)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 page not found');
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 page not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType(filePath),
      'Content-Length': stat.size,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      try { res.destroy(); } catch (e) { /* ignore */ }
    });
    stream.pipe(res);
  });
}

function compileRoutes(handlers) {
  const defs = [
    ['GET', '/api/mindmaps', handlers.mindmap.list],
    ['POST', '/api/mindmaps', handlers.mindmap.create],
    ['GET', '/api/mindmaps/:id', handlers.mindmap.get],
    ['PUT', '/api/mindmaps/:id', handlers.mindmap.update],
    ['DELETE', '/api/mindmaps/:id', handlers.mindmap.remove],
    ['GET', '/api/config', handlers.config.get],
    ['PUT', '/api/config', handlers.config.update],
    ['POST', '/api/tts', handlers.tts.generate],
    ['POST', '/api/tts/test', handlers.tts.test],
    ['POST', '/api/ai/chat', handlers.ai.chat],
    ['POST', '/api/ai/test', handlers.ai.test],
    ['POST', '/api/upload/music', handlers.upload.uploadMusic],
  ];
  return defs.map(([method, pattern, handler]) => {
    const keys = [];
    const regexStr = '^' + pattern.replace(/:[A-Za-z0-9_]+/g, (m) => {
      keys.push(m.slice(1));
      return '([^/]+)';
    }) + '$';
    return { method, pattern, regex: new RegExp(regexStr), keys, handler };
  });
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const log = (...args) => console.error(...args);

  const store = createStore(opts.db, log);
  const mcp = createMCP(store, log);

  if (opts.mcpStdio) {
    mcp.serveStdio();
    return;
  }
  log(`数据库已就绪: ${opts.db}（${store.kind}）`);

  const handlers = {
    mindmap: createMindMapHandlers(store),
    config: createConfigHandlers(store),
    upload: createUploadHandlers(opts.uploads),
    ai: createAIHandlers(store, log),
    tts: createTTSHandlers(store),
  };
  const routes = compileRoutes(handlers);

  async function dispatch(req, res, url) {
    const pathname = url.pathname;

    // MCP：SSE / Streamable HTTP / 视频导出播放页
    if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
      if (pathname.startsWith('/mcp/play/') && (req.method === 'GET' || req.method === 'HEAD')) {
        serveStaticFile(req, res, WEB_DIR, 'mcp.html');
        return;
      }
      const handled = await mcp.handleHttp(req, res, url);
      if (!handled) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 page not found');
      }
      return;
    }

    // API 路由
    if (pathname.startsWith('/api/')) {
      for (const route of routes) {
        if (route.method !== req.method) continue;
        const m = pathname.match(route.regex);
        if (!m) continue;
        const params = {};
        route.keys.forEach((key, idx) => {
          try {
            params[key] = decodeURIComponent(m[idx + 1]);
          } catch (e) {
            params[key] = m[idx + 1];
          }
        });
        await route.handler(req, res, params);
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 page not found');
      return;
    }

    // 上传文件（背景音乐等）
    if (pathname.startsWith('/uploads/')) {
      serveStaticFile(req, res, opts.uploads, pathname.slice('/uploads/'.length));
      return;
    }

    // 静态资源：/static/* 对应 web/ 下文件
    if (pathname.startsWith('/static/')) {
      serveStaticFile(req, res, WEB_DIR, pathname.slice('/static/'.length));
      return;
    }

    // 根路径返回 index.html
    if (pathname === '/') {
      serveStaticFile(req, res, WEB_DIR, 'index.html');
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 page not found');
  }

  function handleRequest(req, res) {
    const start = Date.now();
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (e) {
      sendError(res, 400, 'bad request');
      return;
    }

    // 请求 ID
    const rid = req.headers['x-request-id'] || crypto.randomBytes(16).toString('hex');
    res.setHeader('X-Request-ID', rid);

    // CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Request-ID');
      res.setHeader('Access-Control-Max-Age', '600');
      res.writeHead(204);
      res.end();
      log(`[${rid}] ${req.method} ${url.pathname} 204 ${Date.now() - start}ms ${req.socket.remoteAddress || ''}`);
      return;
    }

    res.on('finish', () => {
      log(`[${rid}] ${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - start}ms ${req.socket.remoteAddress || ''}`);
    });

    Promise.resolve()
      .then(() => dispatch(req, res, url))
      .catch((e) => {
        log(`PANIC: ${e && e.stack ? e.stack : String(e)}`);
        if (!res.headersSent) {
          sendError(res, 500, 'internal server error');
        } else {
          try { res.end(); } catch (e2) { /* ignore */ }
        }
      });
  }

  const server = http.createServer(handleRequest);
  server.requestTimeout = 360 * 1000;
  server.headersTimeout = 16 * 1000;
  server.keepAliveTimeout = 120 * 1000;

  server.on('error', (err) => {
    log(`服务启动失败: ${err.message}`);
    process.exit(1);
  });

  server.listen(opts.port, opts.host, () => {
    log(`脑图服务已启动: http://localhost:${opts.port}`);
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log('正在关闭服务...');
    const timer = setTimeout(() => {
      try { store.close(); } catch (e) { /* ignore */ }
      log('服务已退出');
      process.exit(0);
    }, 5000);
    if (timer.unref) timer.unref();
    server.close(() => {
      clearTimeout(timer);
      try { store.close(); } catch (e) { /* ignore */ }
      log('服务已退出');
      process.exit(0);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
