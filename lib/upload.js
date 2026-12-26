// 文件上传：背景音乐
'use strict';

const fs = require('fs');
const path = require('path');
const { sendJSON, sendError, readBody, newID } = require('./http');

const ALLOWED_EXT = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac']);
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

function createUploadHandlers(uploadsDir) {
  return {
    // POST /api/upload/music  multipart form: file=...
    async uploadMusic(req, res) {
      let body;
      try {
        body = await readBody(req, MAX_UPLOAD_BYTES);
      } catch (e) {
        return sendError(res, 400, 'file too large or invalid: ' + e.message);
      }

      let file = null;
      try {
        const form = await new Response(body, {
          headers: { 'content-type': req.headers['content-type'] || '' },
        }).formData();
        file = form.get('file');
      } catch (e) {
        return sendError(res, 400, 'file too large or invalid: ' + e.message);
      }
      if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') {
        return sendError(res, 400, 'file field is required');
      }

      const originalName = file.name || '';
      const ext = path.extname(originalName);
      if (!ALLOWED_EXT.has(ext)) {
        return sendError(res, 400, 'unsupported audio format: ' + ext);
      }

      const musicDir = path.join(uploadsDir, 'music');
      try {
        fs.mkdirSync(musicDir, { recursive: true });
      } catch (e) {
        return sendError(res, 500, 'create dir failed: ' + e.message);
      }

      const safeName = newID('music') + ext;
      const dstPath = path.join(musicDir, safeName);
      try {
        const buf = Buffer.from(await file.arrayBuffer());
        fs.writeFileSync(dstPath, buf);
      } catch (e) {
        return sendError(res, 500, 'save file failed: ' + e.message);
      }

      sendJSON(res, 200, {
        url: '/uploads/music/' + safeName,
        name: originalName,
      });
    },
  };
}

module.exports = { createUploadHandlers };
