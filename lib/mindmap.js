// 脑图 CRUD 接口
'use strict';

const { sendJSON, sendError, readJSON, newID } = require('./http');

function parseID(raw) {
  const s = String(raw === undefined || raw === null ? '' : raw);
  if (!/^-?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function createMindMapHandlers(store) {
  return {
    // GET /api/mindmaps
    async list(req, res) {
      try {
        const list = store.listMindMaps();
        sendJSON(res, 200, { data: list });
      } catch (e) {
        sendError(res, 500, e.message);
      }
    },

    // POST /api/mindmaps
    async create(req, res) {
      let body;
      try {
        body = await readJSON(req);
      } catch (e) {
        return sendError(res, 400, 'invalid body: ' + e.message);
      }
      if (!isObj(body)) return sendError(res, 400, 'invalid body: expected JSON object');

      const title = typeof body.title === 'string' && body.title !== '' ? body.title : '新建脑图';
      let root = body.root;
      if (!isObj(root)) {
        root = { id: newID('root'), topic: title };
      } else {
        root = JSON.parse(JSON.stringify(root));
        if (!root.id) root.id = newID('root');
      }
      try {
        const created = store.createMindMap(title, root);
        sendJSON(res, 201, created);
      } catch (e) {
        sendError(res, 500, e.message);
      }
    },

    // GET /api/mindmaps/:id
    async get(req, res, params) {
      const id = parseID(params.id);
      if (id === null) return sendError(res, 400, 'invalid id');
      try {
        const m = store.getMindMap(id);
        sendJSON(res, 200, m);
      } catch (e) {
        if (e.code === 'NOT_FOUND') return sendError(res, 404, 'mindmap not found');
        sendError(res, 500, e.message);
      }
    },

    // PUT /api/mindmaps/:id
    async update(req, res, params) {
      const id = parseID(params.id);
      if (id === null) return sendError(res, 400, 'invalid id');
      let body;
      try {
        body = await readJSON(req);
      } catch (e) {
        return sendError(res, 400, 'invalid body: ' + e.message);
      }
      if (!isObj(body)) return sendError(res, 400, 'invalid body: expected JSON object');

      const title = typeof body.title === 'string' ? body.title : '';
      let root = body.root;
      if (!isObj(root)) {
        root = { id: newID('root'), topic: title };
      } else {
        root = JSON.parse(JSON.stringify(root));
      }
      try {
        const updated = store.updateMindMap(id, title, root);
        sendJSON(res, 200, {
          id: updated.id,
          title: updated.title,
          root: updated.root,
          created_at: new Date(0).toISOString(),
          updated_at: updated.updated_at,
        });
      } catch (e) {
        if (e.code === 'NOT_FOUND') return sendError(res, 404, 'mindmap not found');
        sendError(res, 500, e.message);
      }
    },

    // DELETE /api/mindmaps/:id
    async remove(req, res, params) {
      const id = parseID(params.id);
      if (id === null) return sendError(res, 400, 'invalid id');
      try {
        store.deleteMindMap(id);
        res.writeHead(204);
        res.end();
      } catch (e) {
        if (e.code === 'NOT_FOUND') return sendError(res, 404, 'mindmap not found');
        sendError(res, 500, e.message);
      }
    },
  };
}

module.exports = { createMindMapHandlers };
