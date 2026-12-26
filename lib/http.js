// HTTP 辅助：JSON 响应、请求体读取、ID 生成
'use strict';

const crypto = require('crypto');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// sendJSON 输出 JSON 响应
function sendJSON(res, status, data) {
  const body = JSON.stringify(data) + '\n';
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

// sendError 输出 {"error": "..."} 响应
function sendError(res, status, message) {
  sendJSON(res, status, { error: message });
}

// readBody 读取完整请求体（limit 为字节上限）
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (limit && size > limit) {
        settled = true;
        reject(new HttpError(413, `request body too large (limit ${limit} bytes)`));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

// readJSON 读取并解析 JSON 请求体
async function readJSON(req, limit) {
  const buf = await readBody(req, limit === undefined ? 64 * 1024 * 1024 : limit);
  if (buf.length === 0) throw new Error('EOF');
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch (e) {
    throw new Error('invalid JSON: ' + e.message);
  }
}

function randHex(n) {
  const hexChars = '0123456789abcdef';
  const b = crypto.randomBytes(n);
  let out = '';
  for (let i = 0; i < n; i++) {
    out += hexChars[b[i] % 16];
  }
  return out;
}

// newID 生成带前缀的随机节点 ID
function newID(prefix) {
  return prefix + '_' + randHex(8);
}

module.exports = { HttpError, sendJSON, sendError, readBody, readJSON, randHex, newID };
