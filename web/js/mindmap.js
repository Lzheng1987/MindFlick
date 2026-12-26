// mindmap.js - 思维导图核心：布局、渲染、交互、拖拽、右键菜单
(function (global) {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const H_GAP = 160;    // 父子横向间距
  const V_GAP = 48;     // 兄弟纵向间距
  const NODE_H = 32;    // 节点默认高度
  const NODE_PAD_X = 12;// 文本左右内边距
  const MIN_SCALE = 0.08;// 最小缩放（小屏适应大图时允许更小）
  const MAX_SCALE = 3;   // 最大缩放

  /**
   * MindMap 类：负责布局、渲染与交互
   */
  class MindMap {
    constructor(svg, viewport, editor) {
      this.svg = svg;
      this.viewport = viewport;
      this.linksLayer = viewport.querySelector('#links-layer');
      this.nodesLayer = viewport.querySelector('#nodes-layer');
      this.editor = editor;

      this.root = null;          // 数据根节点
      this.selectedId = null;    // 当前选中
      this.scale = 1;
      this.tx = 0;
      this.ty = 0;
      this.theme = 'classic';    // 当前样式主题

      this._nodeMap = new Map(); // id -> {node, x, y, width, height}
      this._editingId = null;
      this._onChange = null;

      // 拖拽状态
      this._dragState = null;

      // 右键菜单回调（由外部 app.js 注入）
      this.onContextMenu = null;
      // 选中变化 / 点击空白画布回调（供移动端操作栏与面板使用）
      this.onSelect = null;
      this.onBlankTap = null;

      // 触摸手势状态
      this._touchState = null;
      this._longPressTimer = null;
      this._lastTap = { id: null, time: 0 };
      this._suppressCtxUntil = 0;

      this._bindPanZoom();
      this._bindTouch();
      this._bindEditor();
      this._bindKeyboard();
      this._bindGlobalDrag();
    }

    onChange(fn) { this._onChange = fn; }
    _emitChange() { if (this._onChange) this._onChange(); }

    // ---------- 数据 ----------
    setData(root) {
      if (!root) {
        root = { id: 'root_' + rid(8), topic: '中心主题', children: [] };
      }
      if (!root.id) root.id = 'root_' + rid(8);
      this.root = root;
      this.selectedId = root.id;
      this.render();
    }

    getData() {
      return JSON.parse(JSON.stringify(this.root));
    }

    findNode(id, node = this.root, parent = null) {
      if (node.id === id) return { node, parent };
      if (!node.children) return null;
      for (const c of node.children) {
        const r = this.findNode(id, c, node);
        if (r) return r;
      }
      return null;
    }

    // 判断 descendant 是否 ancestor 的子孙（用于防止拖拽成环）
    isDescendant(ancestorId, descendantId) {
      const found = this.findNode(ancestorId);
      if (!found || !found.node.children) return false;
      for (const c of found.node.children) {
        if (c.id === descendantId) return true;
        if (this.isDescendant(c.id, descendantId)) return true;
      }
      return false;
    }

    // ---------- 布局 ----------
    layout() {
      this._nodeMap.clear();
      if (!this.root) return;

      if (this.root.children) {
        this.root.children.forEach((c, i) => {
          if (!c.direction) c.direction = (i % 2 === 0) ? 'right' : 'left';
        });
      }

      this._measureWidth(this.root);

      const rootW = this._textWidth(this.root.topic) + NODE_PAD_X * 2;
      const rootH = NODE_H;
      // 根节点：若有自由坐标则使用，否则默认原点
      const rootX = (this.root.fx != null) ? this.root.fx : 0;
      const rootY = (this.root.fy != null) ? this.root.fy : 0;
      this._nodeMap.set(this.root.id, { node: this.root, x: rootX, y: rootY, width: rootW, height: rootH });

      // 根节点收缩或无子节点时，仅布局根节点
      if (this.root.collapsed || !this.root.children || !this.root.children.length) return;

      const rights = (this.root.children || []).filter(c => c.direction !== 'left');
      const lefts = (this.root.children || []).filter(c => c.direction === 'left');

      let rH = 0, lH = 0;
      rights.forEach(c => rH += this._subtreeHeight(c));
      lefts.forEach(c => lH += this._subtreeHeight(c));
      rights.forEach(c => rH += V_GAP);
      lefts.forEach(c => lH += V_GAP);

      let ry = rootY - rH / 2;
      rights.forEach(c => {
        const h = this._subtreeHeight(c);
        this._layoutSubtree(c, rootX + rootW / 2 + H_GAP, ry + h / 2, 'right');
        ry += h + V_GAP;
      });
      let ly = rootY - lH / 2;
      lefts.forEach(c => {
        const h = this._subtreeHeight(c);
        this._layoutSubtree(c, rootX - rootW / 2 - H_GAP, ly + h / 2, 'left');
        ly += h + V_GAP;
      });
    }

    _layoutSubtree(node, x, centerY, dir) {
      const w = this._textWidth(node.topic) + NODE_PAD_X * 2;
      const h = NODE_H;
      // 若节点有自由坐标，使用自由坐标覆盖自动布局计算的位置
      const finalX = (node.fx != null) ? node.fx : x;
      const finalY = (node.fy != null) ? node.fy : centerY;
      let childH = 0;
      if (this._hasVisibleChildren(node)) {
        node.children.forEach(c => childH += this._subtreeHeight(c));
        childH += V_GAP * (node.children.length - 1);
      }
      let cy = centerY - childH / 2;
      if (node.children && !node.collapsed) {
        node.children.forEach(c => {
          const ch = this._subtreeHeight(c);
          const childCenterY = cy + ch / 2;
          const childX = (dir === 'right') ? x + w / 2 + H_GAP : x - w / 2 - H_GAP;
          this._layoutSubtree(c, childX, childCenterY, dir);
          cy += ch + V_GAP;
        });
      }
      this._nodeMap.set(node.id, { node, x: finalX, y: finalY, width: w, height: h });
    }

    // 是否有可见子节点（未收缩）
    _hasVisibleChildren(node) {
      return !!(node.children && node.children.length && !node.collapsed);
    }

    _subtreeHeight(node) {
      if (!node.children || node.children.length === 0 || node.collapsed) return NODE_H;
      let total = 0;
      node.children.forEach(c => total += this._subtreeHeight(c));
      total += V_GAP * (node.children.length - 1);
      return Math.max(NODE_H, total);
    }

    _measureWidth(node) {
      if (node.children) node.children.forEach(c => this._measureWidth(c));
    }

    _textWidth(text) {
      let w = 0;
      for (const ch of String(text || '')) {
        w += /[\u4e00-\u9fa5\uff00-\uffef]/.test(ch) ? 16 : 8.5;
      }
      return Math.max(40, w);
    }

    // ---------- 渲染 ----------
    render() {
      this.layout();
      this.linksLayer.innerHTML = '';
      this.nodesLayer.innerHTML = '';

      // 同步主题 class
      this.svg.setAttribute('data-theme', this.theme);

      this._renderLinks(this.root);
      this._nodeMap.forEach((info) => this._renderNode(info));

      this.applyTransform();
      if (this.onSelect) this.onSelect(this.selectedId);
    }

    _renderLinks(node) {
      if (!node || !node.children || node.collapsed) return;
      node.children.forEach(c => {
        if (!c) return;
        this._renderLink(node, c);
        this._renderLinks(c);
      });
    }

    // 渲染单条父子连线
    _renderLink(parentNode, childNode) {
      try {
        if (!parentNode || !childNode || !parentNode.id || !childNode.id) return;
        const parent = this._nodeMap.get(parentNode.id);
        const child = this._nodeMap.get(childNode.id);
        if (!parent || !child) return;
        // 根据父子节点相对位置判断方向（适配深层节点，不依赖 direction 属性）
        const dir = (child.x >= parent.x) ? 'right' : 'left';
        const x1 = parent.x + (dir === 'left' ? -parent.width / 2 : parent.width / 2);
        const y1 = parent.y;
        const x2 = child.x + (dir === 'left' ? child.width / 2 : -child.width / 2);
        const y2 = child.y;
        const mx = (x1 + x2) / 2;
        const d = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
        // 底色线（始终显示）
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', d);
        path.setAttribute('class', 'link-path');
        path.dataset.from = parentNode.id;
        path.dataset.to = childNode.id;
        this.linksLayer.appendChild(path);
        // 光球流动线（动画播放时叠加显示）
        const flow = document.createElementNS(SVG_NS, 'path');
        flow.setAttribute('d', d);
        flow.setAttribute('class', 'link-flow');
        flow.dataset.from = parentNode.id;
        flow.dataset.to = childNode.id;
        this.linksLayer.appendChild(flow);
      } catch (e) {
        console.warn('_renderLink error:', e.message, 'parent:', parentNode, 'child:', childNode);
      }
    }

    _renderNode(info) {
      const { node, x, y, width, height } = info;
      const g = document.createElementNS(SVG_NS, 'g');
      let cls = 'node-group';
      if (node === this.root) cls += ' node-root';
      if (node.id === this.selectedId) cls += ' node-selected';
      if (node.style) cls += ' node-style-' + node.style;
      g.setAttribute('class', cls);
      g.setAttribute('transform', `translate(${x - width / 2}, ${y - height / 2})`);
      g.dataset.id = node.id;

      const rect = document.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('class', 'node-rect');
      rect.setAttribute('width', width);
      rect.setAttribute('height', height);
      g.appendChild(rect);

      const text = document.createElementNS(SVG_NS, 'text');
      text.setAttribute('class', 'node-text');
      text.setAttribute('x', width / 2);
      text.setAttribute('y', height / 2 + 5);
      text.setAttribute('text-anchor', 'middle');
      text.textContent = node.topic || '空';
      g.appendChild(text);

      if (node.note) {
        const dot = document.createElementNS(SVG_NS, 'circle');
        dot.setAttribute('cx', width - 6); dot.setAttribute('cy', 6); dot.setAttribute('r', 3);
        dot.setAttribute('fill', '#f39c12');
        g.appendChild(dot);
      }

      // 展开/收缩控制按钮：仅有子节点的节点才显示
      if (node.children && node.children.length) {
        g.appendChild(this._makeToggle(node, width, height));
      }

      this._bindNodeEvents(g, node);
      this.nodesLayer.appendChild(g);
    }

    // 生成展开/收缩小圆按钮
    _makeToggle(node, width, height) {
      const tg = document.createElementNS(SVG_NS, 'g');
      tg.setAttribute('class', 'node-toggle' + (node.collapsed ? ' collapsed' : ''));
      // 位于节点右侧中部
      const cx = width + 6;
      const cy = height / 2;
      // 扩大触摸热区（视觉不可见）
      const hit = document.createElementNS(SVG_NS, 'circle');
      hit.setAttribute('cx', cx);
      hit.setAttribute('cy', cy);
      hit.setAttribute('r', 14);
      hit.setAttribute('class', 'node-toggle-hit');
      tg.appendChild(hit);
      const circle = document.createElementNS(SVG_NS, 'circle');
      circle.setAttribute('cx', cx);
      circle.setAttribute('cy', cy);
      circle.setAttribute('r', 6);
      tg.appendChild(circle);
      // 图标：未收缩显示 "−"，收缩显示 "+"
      const lineH = document.createElementNS(SVG_NS, 'line');
      lineH.setAttribute('x1', cx - 3); lineH.setAttribute('y1', cy);
      lineH.setAttribute('x2', cx + 3); lineH.setAttribute('y2', cy);
      tg.appendChild(lineH);
      if (node.collapsed) {
        const lineV = document.createElementNS(SVG_NS, 'line');
        lineV.setAttribute('x1', cx); lineV.setAttribute('y1', cy - 3);
        lineV.setAttribute('x2', cx); lineV.setAttribute('y2', cy + 3);
        tg.appendChild(lineV);
      }
      // 点击切换
      tg.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        e.preventDefault();
      });
      tg.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleCollapse(node.id);
      });
      return tg;
    }

    _bindNodeEvents(g, node) {
      // 单击选中 + 准备自由拖拽
      g.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return; // 仅左键
        // 点击展开/收缩按钮时不触发拖拽
        if (e.target.closest('.node-toggle')) return;
        e.stopPropagation();
        this.select(node.id);
        const info = this._nodeMap.get(node.id);
        this._dragState = {
          id: node.id,
          startX: e.clientX,
          startY: e.clientY,
          origX: info ? info.x : 0,
          origY: info ? info.y : 0,
          moved: false,
        };
      });
      // 双击编辑
      g.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this.startEdit(node.id);
      });
      // 右键菜单
      g.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (Date.now() < this._suppressCtxUntil) return; // 触摸长按已由手势处理
        this.select(node.id);
        if (this.onContextMenu) {
          this.onContextMenu(e.clientX, e.clientY, node.id);
        }
      });
    }

    // ---------- 选中 / 编辑 ----------
    select(id) {
      this.selectedId = id;
      this.nodesLayer.querySelectorAll('.node-group').forEach(g => {
        g.classList.toggle('node-selected', g.dataset.id === id);
      });
      if (this.onSelect) this.onSelect(id);
    }

    // 是否触屏设备（粗指针）
    _isCoarse() {
      return !!(global.matchMedia && global.matchMedia('(pointer: coarse)').matches);
    }

    startEdit(id) {
      const info = this._nodeMap.get(id);
      if (!info) return;
      this._editingId = id;
      this.select(id);
      const editor = this.editor;
      editor.value = info.node.topic || '';
      editor.classList.remove('hidden');
      const svgRect = this.svg.getBoundingClientRect();
      // 触屏设备：把编辑节点移到画布上半部，避免被软键盘遮挡
      if (this._isCoarse()) {
        this.tx = svgRect.width / 2 - info.x * this.scale;
        this.ty = svgRect.height * 0.32 - info.y * this.scale;
        this.applyTransform();
      }
      // 编辑器相对于画布容器定位
      const wrapEl = editor.offsetParent || this.svg;
      const wrapRect = wrapEl.getBoundingClientRect();
      const screenX = svgRect.left - wrapRect.left + (info.x - info.width / 2) * this.scale + this.tx;
      const screenY = svgRect.top - wrapRect.top + (info.y - info.height / 2) * this.scale + this.ty;
      editor.style.left = screenX + 'px';
      editor.style.top = screenY + 'px';
      editor.style.width = (info.width * this.scale) + 'px';
      editor.style.height = (info.height * this.scale) + 'px';
      editor.style.fontSize = (14 * this.scale) + 'px';
      editor.focus();
      editor.select();
    }

    endEdit(commit) {
      if (!this._editingId) return;
      const id = this._editingId;
      this._editingId = null;
      this.editor.classList.add('hidden');
      if (commit) {
        const found = this.findNode(id);
        if (found) {
          found.node.topic = this.editor.value.trim() || '空';
          this.render();
          this._emitChange();
        }
      }
    }

    // ---------- 节点增删 ----------
    addChild(parentId) {
      const found = this.findNode(parentId);
      if (!found) return;
      const parent = found.node;
      if (!parent.children) parent.children = [];
      const dir = parent === this.root
        ? (parent.children.length % 2 === 0 ? 'right' : 'left')
        : (parent.direction || 'right');
      const newNode = { id: 'n_' + rid(8), topic: '新节点', direction: dir, children: [] };
      parent.children.push(newNode);
      this.selectedId = newNode.id;
      this.render();
      this._emitChange();
      return newNode;
    }

    addSibling(id) {
      const found = this.findNode(id);
      if (!found || !found.parent) return;
      const parent = found.parent;
      const idx = parent.children.indexOf(found.node);
      const newNode = { id: 'n_' + rid(8), topic: '新节点', direction: found.node.direction, children: [] };
      parent.children.splice(idx + 1, 0, newNode);
      this.selectedId = newNode.id;
      this.render();
      this._emitChange();
      return newNode;
    }

    remove(id) {
      if (id === this.root.id) return false;
      const found = this.findNode(id);
      if (!found || !found.parent) return false;
      const idx = found.parent.children.indexOf(found.node);
      found.parent.children.splice(idx, 1);
      this.selectedId = found.parent.id;
      this.render();
      this._emitChange();
      return true;
    }

    // ---------- 节点移动（拖拽） ----------
    /**
     * 将 dragId 节点移到 targetId 下作为子节点
     * @param {string} dragId 被拖拽的节点
     * @param {string} targetId 目标父节点
     * @param {string} pos 'child' 作为子节点, 'before'/'after' 作为兄弟
     */
    moveNode(dragId, targetId, pos = 'child') {
      if (dragId === targetId) return false;
      if (dragId === this.root.id) return false; // 根节点不可移动
      if (this.isDescendant(dragId, targetId)) return false; // 不能拖到自己的子孙下

      const dragFound = this.findNode(dragId);
      if (!dragFound || !dragFound.parent) return false;
      const dragParent = dragFound.parent;
      const dragNode = dragFound.node;
      const dragIdx = dragParent.children.indexOf(dragNode);

      const targetFound = this.findNode(targetId);
      if (!targetFound) return false;
      const targetNode = targetFound.node;

      // 从原位置移除
      dragParent.children.splice(dragIdx, 1);

      if (pos === 'child') {
        // 作为目标节点的子节点
        if (!targetNode.children) targetNode.children = [];
        // 若目标是根节点，根据拖拽方向决定 direction
        if (targetNode === this.root) {
          // 默认放右侧
          if (!dragNode.direction) dragNode.direction = 'right';
        } else {
          // 继承目标节点方向
          dragNode.direction = targetNode.direction || 'right';
        }
        targetNode.children.push(dragNode);
      } else {
        // 作为目标节点的兄弟
        const targetParent = targetFound.parent;
        if (!targetParent) {
          // 目标是根节点，无法作为兄弟，回退为子节点
          if (!targetNode.children) targetNode.children = [];
          targetNode.children.push(dragNode);
        } else {
          const tIdx = targetParent.children.indexOf(targetNode);
          dragNode.direction = targetNode.direction;
          targetParent.children.splice(pos === 'before' ? tIdx : tIdx + 1, 0, dragNode);
        }
      }

      this.selectedId = dragNode.id;
      this.render();
      this._emitChange();
      return true;
    }

    // 切换节点方向（仅根节点的直接子级有效）
    toggleDirection(id) {
      const found = this.findNode(id);
      if (!found || !found.parent) return false;
      if (found.parent !== this.root) return false; // 仅根的直接子级
      found.node.direction = found.node.direction === 'left' ? 'right' : 'left';
      this.render();
      this._emitChange();
      return true;
    }

    // ---------- 拖拽实现（单节点自由定位） ----------
    _bindGlobalDrag() {
      window.addEventListener('mousemove', (e) => {
        if (!this._dragState) return;
        const ds = this._dragState;
        const dx = e.clientX - ds.startX;
        const dy = e.clientY - ds.startY;
        if (!ds.moved && Math.abs(dx) + Math.abs(dy) > 4) {
          ds.moved = true;
          const g = this.nodesLayer.querySelector(`[data-id="${ds.id}"]`);
          if (g) g.classList.add('dragging');
        }
        if (ds.moved) {
          try {
            const wdx = dx / this.scale;
            const wdy = dy / this.scale;
            const found = this.findNode(ds.id);
            if (found) {
              const node = found.node;
              node.fx = ds.origX + wdx;
              node.fy = ds.origY + wdy;
              this._updateNodePosition(ds.id);
            }
          } catch (err) {
            // 拖拽中出错时不中断后续事件
          }
        }
      });
      window.addEventListener('mouseup', () => {
        if (!this._dragState) return;
        const ds = this._dragState;
        const dragG = this.nodesLayer.querySelector(`[data-id="${ds.id}"]`);
        if (dragG) dragG.classList.remove('dragging');
        if (ds.moved) {
          this._emitChange();
        }
        this._dragState = null;
      });
    }

    // 拖拽时部分更新：仅刷新当前节点的 DOM 位置和它相关的连线
    _updateNodePosition(id) {
      const info = this._nodeMap.get(id);
      if (!info) return;
      const node = info.node;
      if (node.fx != null) info.x = node.fx;
      if (node.fy != null) info.y = node.fy;
      // 更新节点 g 的 transform
      const g = this.nodesLayer.querySelector(`[data-id="${id}"]`);
      if (g) {
        g.setAttribute('transform',
          `translate(${info.x - info.width / 2}, ${info.y - info.height / 2})`);
      }
      // 更新与该节点相关的连线（父→本节点、本节点→各子节点）
      this._updateLinksFor(id);
    }

    // 更新与指定节点相关的所有连线（直接修改 d 属性，不删除重建）
    _updateLinksFor(id) {
      try {
        const info = this._nodeMap.get(id);
        if (!info) return;
        const node = info.node;
        // 更新单条连线的 d 属性（同时更新底色线和光球线）
        const updatePathD = (dataTo) => {
          const paths = this.linksLayer.querySelectorAll(`path[data-to="${dataTo}"]`);
          paths.forEach(p => {
            const parentId = p.dataset.from;
            const parentInfo = parentId ? this._nodeMap.get(parentId) : null;
            const childInfo = this._nodeMap.get(dataTo);
            if (!parentInfo || !childInfo) return;
            const dir = (childInfo.x >= parentInfo.x) ? 'right' : 'left';
            const x1 = parentInfo.x + (dir === 'left' ? -parentInfo.width / 2 : parentInfo.width / 2);
            const y1 = parentInfo.y;
            const x2 = childInfo.x + (dir === 'left' ? childInfo.width / 2 : -childInfo.width / 2);
            const y2 = childInfo.y;
            const mx = (x1 + x2) / 2;
            p.setAttribute('d', `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`);
          });
        };
        // 父→本节点
        updatePathD(id);
        // 本节点→各子节点
        if (node.children && node.children.length) {
          node.children.forEach(c => {
            if (!c || !c.id) return;
            updatePathD(c.id);
          });
        }
      } catch (e) {
        console.warn('_updateLinksFor error:', e.message, 'id:', id);
      }
    }

    // 重置节点位置（清除自由坐标，回到自动布局位置）
    resetPosition(id) {
      const found = this.findNode(id);
      if (!found) return false;
      delete found.node.fx;
      delete found.node.fy;
      this.render();
      this._emitChange();
      return true;
    }

    // 重置所有节点位置
    resetAllPositions() {
      const visit = (n) => {
        delete n.fx;
        delete n.fy;
        if (n.children) n.children.forEach(visit);
      };
      if (this.root) visit(this.root);
      this.render();
      this._emitChange();
    }

    // ---------- 展开 / 收缩 ----------
    // 切换指定节点的展开/收缩状态
    toggleCollapse(id) {
      const found = this.findNode(id);
      if (!found) return false;
      const node = found.node;
      if (!node.children || node.children.length === 0) return false;
      node.collapsed = !node.collapsed;
      this.render();
      this._emitChange();
      return true;
    }

    // 全部展开
    expandAll() {
      if (!this.root) return;
      const visit = (n) => {
        n.collapsed = false;
        if (n.children) n.children.forEach(visit);
      };
      visit(this.root);
      this.render();
      this._emitChange();
    }

    // 全部收缩（根节点也收缩，仅保留根节点本身可见）
    collapseAll() {
      if (!this.root) return;
      const visit = (n) => {
        if (n.children && n.children.length) {
          n.collapsed = true;
        } else {
          n.collapsed = false;
        }
        if (n.children) n.children.forEach(visit);
      };
      visit(this.root);
      this.render();
      this._emitChange();
    }

    // ---------- 导出图片 ----------
    // 将当前脑图导出为 PNG 图片
    exportImage(filename) {
      if (!this.root) return;
      // 临时重置变换，计算完整包围盒
      const bbox = this._computeBBox();
      if (!bbox) return;
      const padding = 40;
      const w = bbox.width + padding * 2;
      const h = bbox.height + padding * 2;

      // 克隆 SVG 并设置为导出尺寸
      const clone = this.svg.cloneNode(true);
      clone.setAttribute('width', w);
      clone.setAttribute('height', h);
      clone.setAttribute('viewBox', `${bbox.minX - padding} ${bbox.minY - padding} ${w} ${h}`);
      // 重置 viewport 的 transform，使内容按原始坐标渲染
      const vp = clone.querySelector('#viewport');
      if (vp) vp.setAttribute('transform', 'translate(0, 0) scale(1)');
      // 移除动画播放状态，避免流光虚线连线 / 呼吸滤镜影响导出
      clone.classList.remove('anim-playing');
      // 移除选中节点的呼吸动画类，导出静态状态
      clone.querySelectorAll('.node-selected').forEach(el => el.classList.remove('node-selected'));
      // 移除背景透明，设为白色
      clone.style.background = '#fff';

      // 内联所需的 CSS（主题样式）
      this._inlineStyles(clone);

      const xml = new XMLSerializer().serializeToString(clone);
      const svgBlob = new Blob(['<?xml version="1.0" encoding="UTF-8"?>\n' + xml], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(svgBlob);

      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        // 2 倍像素，提升清晰度
        canvas.width = w * 2;
        canvas.height = h * 2;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.scale(2, 2);
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        canvas.toBlob((blob) => {
          if (!blob) return;
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = (filename || '脑图') + '.png';
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        }, 'image/png');
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        if (global.App && global.App.toast) global.App.toast('导出图片失败', 'error');
      };
      img.src = url;
    }

    // 计算所有节点的包围盒
    _computeBBox() {
      if (!this._nodeMap.size) return null;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      this._nodeMap.forEach(info => {
        minX = Math.min(minX, info.x - info.width / 2);
        maxX = Math.max(maxX, info.x + info.width / 2);
        minY = Math.min(minY, info.y - info.height / 2);
        maxY = Math.max(maxY, info.y + info.height / 2);
      });
      return { minX, minY, width: maxX - minX, height: maxY - minY };
    }

    // 将当前 SVG 中应用的主题/节点样式内联到克隆节点
    _inlineStyles(cloneSvg) {
      try {
        // 收集页面中相关的 CSS 规则（节点样式、主题、连线）
        const sheets = document.styleSheets;
        let cssText = '';
        for (let i = 0; i < sheets.length; i++) {
          try {
            const rules = sheets[i].cssRules;
            for (let j = 0; j < rules.length; j++) {
              const r = rules[j];
              if (r.selectorText && (
                r.selectorText.indexOf('.node-') >= 0 ||
                r.selectorText.indexOf('.link-path') >= 0 ||
                r.selectorText.indexOf('.link-flow') >= 0 ||
                r.selectorText.indexOf('svg[data-theme') >= 0
              )) {
                cssText += r.cssText + '\n';
              }
            }
          } catch (e) { /* 跨域样式表忽略 */ }
        }
        if (cssText) {
          const style = document.createElementNS(SVG_NS, 'style');
          style.textContent = cssText;
          cloneSvg.insertBefore(style, cloneSvg.firstChild);
        }
      } catch (e) {
        // 忽略样式内联错误
      }
    }

    // ---------- 样式 ----------
    setTheme(theme) {
      this.theme = theme;
      if (this.root) {
        this.root.theme = theme;
        this.render();
        this._emitChange();
      }
    }

    // 应用单个节点样式
    setNodeStyle(id, styleName) {
      const found = this.findNode(id);
      if (!found) return;
      if (styleName) found.node.style = styleName;
      else delete found.node.style;
      this.render();
      this._emitChange();
    }

    // ---------- 平移与缩放 ----------
    applyTransform() {
      this.viewport.setAttribute('transform',
        `translate(${this.tx}, ${this.ty}) scale(${this.scale})`);
    }

    fit() {
      if (!this.root || this._nodeMap.size === 0) return;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      this._nodeMap.forEach(info => {
        minX = Math.min(minX, info.x - info.width / 2);
        maxX = Math.max(maxX, info.x + info.width / 2);
        minY = Math.min(minY, info.y - info.height / 2);
        maxY = Math.max(maxY, info.y + info.height / 2);
      });
      const svgRect = this.svg.getBoundingClientRect();
      const isSmall = svgRect.width < 640 || svgRect.height < 480;
      const padding = isSmall ? 36 : 100;
      const w = maxX - minX + padding * 2;
      const h = maxY - minY + padding * 2;
      // 最大缩放 1.0，避免小型导图被过度放大导致节点拥挤
      const scale = Math.min(svgRect.width / w, svgRect.height / h, 1.0);
      this.scale = Math.max(MIN_SCALE, scale);
      this.tx = svgRect.width / 2 - (minX + maxX) / 2 * this.scale;
      this.ty = svgRect.height / 2 - (minY + maxY) / 2 * this.scale;
      this.applyTransform();
    }

    // 将指定节点居中显示，并应用给定缩放
    // nodeId 为空或不存在时不做平移，仅应用 scale
    centerOnNode(nodeId, scale) {
      const svgRect = this.svg.getBoundingClientRect();
      if (scale != null) {
        this.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));
      }
      if (nodeId) {
        const info = this._nodeMap.get(nodeId);
        if (info) {
          // 计算 tx/ty 使该节点在画布中央
          this.tx = svgRect.width / 2 - info.x * this.scale;
          this.ty = svgRect.height / 2 - info.y * this.scale;
          this.applyTransform();
          return;
        }
      }
      // 无节点信息时仅应用缩放
      this.applyTransform();
    }

    zoomBy(factor) {
      const svgRect = this.svg.getBoundingClientRect();
      const cx = svgRect.width / 2, cy = svgRect.height / 2;
      const wx = (cx - this.tx) / this.scale;
      const wy = (cy - this.ty) / this.scale;
      this.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, this.scale * factor));
      this.tx = cx - wx * this.scale;
      this.ty = cy - wy * this.scale;
      this.applyTransform();
    }

    _bindPanZoom() {
      let dragging = false, lastX = 0, lastY = 0;
      this.svg.addEventListener('mousedown', (e) => {
        if (e.target.closest('.node-group')) return;
        if (e.button !== 0) return;
        dragging = true; lastX = e.clientX; lastY = e.clientY;
        this.svg.classList.add('grabbing');
        this.endEdit(false);
        this.select(null);
      });
      window.addEventListener('mousemove', (e) => {
        if (!dragging) return;
        this.tx += e.clientX - lastX;
        this.ty += e.clientY - lastY;
        lastX = e.clientX; lastY = e.clientY;
        this.applyTransform();
      });
      window.addEventListener('mouseup', () => {
        dragging = false;
        this.svg.classList.remove('grabbing');
      });
      this.svg.addEventListener('wheel', (e) => {
        e.preventDefault();
        const delta = e.deltaY < 0 ? 1.1 : 1 / 1.1;
        const rect = this.svg.getBoundingClientRect();
        const mx = e.clientX - rect.left, my = e.clientY - rect.top;
        const wx = (mx - this.tx) / this.scale;
        const wy = (my - this.ty) / this.scale;
        this.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, this.scale * delta));
        this.tx = mx - wx * this.scale;
        this.ty = my - wy * this.scale;
        this.applyTransform();
      }, { passive: false });

      // 阻止默认右键菜单
      this.svg.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (Date.now() < this._suppressCtxUntil) return; // 触摸长按已由手势处理
        // 在空白处右键也弹出菜单（针对根节点）
        if (this.onContextMenu && this.selectedId) {
          this.onContextMenu(e.clientX, e.clientY, this.selectedId);
        }
      });
    }

    // ---------- 触摸手势：单指平移 / 双指缩放 / 节点拖拽 / 长按菜单 / 双击编辑 ----------
    _bindTouch() {
      const svg = this.svg;

      svg.addEventListener('touchstart', (e) => {
        this._suppressCtxUntil = Date.now() + 1000;
        const touches = e.touches;
        // 点击画布时先提交正在编辑的文本（preventDefault 会阻止自动失焦）
        if (this._editingId) this.endEdit(true);

        if (touches.length === 1) {
          this._clearLongPress();
          const t = touches[0];
          const target = e.target;
          const toggleEl = target.closest ? target.closest('.node-toggle') : null;
          const nodeEl = target.closest ? target.closest('.node-group') : null;

          if (toggleEl) {
            const g = toggleEl.closest('.node-group');
            this._touchState = {
              mode: 'toggle', id: g && g.dataset.id,
              startX: t.clientX, startY: t.clientY,
            };
          } else if (nodeEl) {
            const id = nodeEl.dataset.id;
            const info = this._nodeMap.get(id);
            this.select(id);
            this._touchState = {
              mode: 'node-pending', id,
              startX: t.clientX, startY: t.clientY,
              origX: info ? info.x : 0, origY: info ? info.y : 0,
              moved: false,
            };
            // 长按弹出操作菜单
            const sx = t.clientX, sy = t.clientY;
            this._longPressTimer = setTimeout(() => {
              this._longPressTimer = null;
              const ts = this._touchState;
              if (!ts || ts.mode !== 'node-pending' || ts.moved) return;
              ts.mode = 'menu';
              this.select(id);
              try { if (navigator.vibrate) navigator.vibrate(15); } catch (_) {}
              if (this.onContextMenu) this.onContextMenu(sx, sy, id);
            }, 500);
          } else {
            // 空白区域：平移画布
            this.endEdit(false);
            this.select(null);
            if (this.onBlankTap) this.onBlankTap();
            this._touchState = {
              mode: 'pan', lastX: t.clientX, lastY: t.clientY,
              startX: t.clientX, startY: t.clientY,
            };
            svg.classList.add('grabbing');
          }
        } else if (touches.length === 2) {
          this._clearLongPress();
          const ts = this._touchState;
          if (ts && ts.mode === 'node-drag') {
            const g = this.nodesLayer.querySelector(`[data-id="${ts.id}"]`);
            if (g) g.classList.remove('dragging');
            this._emitChange();
          }
          const a = touches[0], b = touches[1];
          const midX = (a.clientX + b.clientX) / 2;
          const midY = (a.clientY + b.clientY) / 2;
          const rect = svg.getBoundingClientRect();
          const mx = midX - rect.left, my = midY - rect.top;
          const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
          this._touchState = {
            mode: 'pinch',
            startDist: dist,
            startScale: this.scale,
            worldX: (mx - this.tx) / this.scale,
            worldY: (my - this.ty) / this.scale,
          };
          if (this.onBlankTap) this.onBlankTap();
        }
        e.preventDefault();
      }, { passive: false });

      svg.addEventListener('touchmove', (e) => {
        const ts = this._touchState;
        if (!ts) return;
        e.preventDefault();

        if (ts.mode === 'pinch') {
          if (e.touches.length < 2) return;
          const a = e.touches[0], b = e.touches[1];
          const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
          const midX = (a.clientX + b.clientX) / 2;
          const midY = (a.clientY + b.clientY) / 2;
          const rect = svg.getBoundingClientRect();
          const mx = midX - rect.left, my = midY - rect.top;
          const newScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, ts.startScale * (dist / ts.startDist)));
          this.scale = newScale;
          this.tx = mx - ts.worldX * newScale;
          this.ty = my - ts.worldY * newScale;
          this.applyTransform();
          return;
        }
        if (ts.mode === 'menu' || ts.mode === 'toggle') return;

        const t = e.touches[0];
        if (!t) return;
        if (ts.mode === 'pan') {
          this.tx += t.clientX - ts.lastX;
          this.ty += t.clientY - ts.lastY;
          ts.lastX = t.clientX; ts.lastY = t.clientY;
          this.applyTransform();
          return;
        }
        // 节点：待定 -> 拖拽
        const dx = t.clientX - ts.startX;
        const dy = t.clientY - ts.startY;
        if (ts.mode === 'node-pending') {
          if (Math.abs(dx) + Math.abs(dy) > 8) {
            ts.mode = 'node-drag';
            ts.moved = true;
            this._clearLongPress();
            const g = this.nodesLayer.querySelector(`[data-id="${ts.id}"]`);
            if (g) g.classList.add('dragging');
          }
        }
        if (ts.mode === 'node-drag') {
          const found = this.findNode(ts.id);
          if (found) {
            found.node.fx = ts.origX + dx / this.scale;
            found.node.fy = ts.origY + dy / this.scale;
            this._updateNodePosition(ts.id);
          }
        }
      }, { passive: false });

      const endTouch = (e) => {
        const ts = this._touchState;
        if (!ts) return;
        this._clearLongPress();

        if (e.type === 'touchcancel') {
          if (ts.mode === 'node-drag') {
            const g = this.nodesLayer.querySelector(`[data-id="${ts.id}"]`);
            if (g) g.classList.remove('dragging');
            this._emitChange();
          }
          svg.classList.remove('grabbing');
          this._touchState = null;
          return;
        }
        // 还有手指在屏：双指变单指时转为平移
        if (e.touches.length > 0) {
          if (ts.mode === 'pinch') {
            const t = e.touches[0];
            this._touchState = {
              mode: 'pan', lastX: t.clientX, lastY: t.clientY,
              startX: t.clientX, startY: t.clientY,
            };
          }
          return;
        }

        svg.classList.remove('grabbing');
        this._touchState = null;
        const t = e.changedTouches && e.changedTouches[0];

        if (ts.mode === 'toggle') {
          if (t && Math.hypot(t.clientX - ts.startX, t.clientY - ts.startY) < 12) {
            this.toggleCollapse(ts.id);
          }
          return;
        }
        if (ts.mode === 'node-drag') {
          const g = this.nodesLayer.querySelector(`[data-id="${ts.id}"]`);
          if (g) g.classList.remove('dragging');
          this._emitChange();
          return;
        }
        if (ts.mode === 'node-pending') {
          if (!t) return;
          if (Math.hypot(t.clientX - ts.startX, t.clientY - ts.startY) > 10) return;
          // 轻点：双击进入编辑
          const now = Date.now();
          if (this._lastTap.id === ts.id && now - this._lastTap.time < 350) {
            this._lastTap = { id: null, time: 0 };
            this.startEdit(ts.id);
          } else {
            this._lastTap = { id: ts.id, time: now };
          }
        }
      };
      svg.addEventListener('touchend', endTouch, { passive: false });
      svg.addEventListener('touchcancel', endTouch, { passive: false });
    }

    _clearLongPress() {
      if (this._longPressTimer) {
        clearTimeout(this._longPressTimer);
        this._longPressTimer = null;
      }
    }

    _bindEditor() {
      this.editor.addEventListener('blur', () => this.endEdit(true));
      this.editor.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter' || e.key === 'Escape') {
          this.endEdit(e.key !== 'Escape');
        }
      });
    }

    _bindKeyboard() {
      document.addEventListener('keydown', (e) => {
        if (this._editingId) return;
        // 焦点在输入框/文本域（非节点编辑器）时不拦截快捷键，避免影响输入
        const ae = document.activeElement;
        if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA') &&
            ae.id !== 'node-editor') return;

        if ((e.ctrlKey || e.metaKey) && e.key === 's') {
          e.preventDefault();
          if (global.App && global.App.save) global.App.save();
          return;
        }

        if (!this.selectedId) return;
        const id = this.selectedId;

        switch (e.key) {
          case 'Tab':
            e.preventDefault();
            this.addChild(id);
            this.startEdit(this.selectedId);
            break;
          case 'Enter':
            e.preventDefault();
            this.addSibling(id);
            this.startEdit(this.selectedId);
            break;
          case 'Delete':
          case 'Backspace':
            e.preventDefault();
            this.remove(id);
            break;
          case 'F2':
            e.preventDefault();
            this.startEdit(id);
            break;
          case ' ':
            // 空格键：切换展开/收缩
            e.preventDefault();
            this.toggleCollapse(id);
            break;
          case 'ArrowUp':
          case 'ArrowDown':
          case 'ArrowLeft':
          case 'ArrowRight':
            e.preventDefault();
            this._moveSelection(e.key);
            break;
        }
      });
    }

    _moveSelection(key) {
      const info = this._nodeMap.get(this.selectedId);
      if (!info) return;
      let best = null, bestScore = Infinity;
      this._nodeMap.forEach((other) => {
        if (other.node.id === this.selectedId) return;
        const dx = other.x - info.x;
        const dy = other.y - info.y;
        let score = Infinity;
        if (key === 'ArrowRight' && dx > 0) score = Math.abs(dy) * 2 + dx;
        else if (key === 'ArrowLeft' && dx < 0) score = Math.abs(dy) * 2 - dx;
        else if (key === 'ArrowDown' && dy > 0) score = Math.abs(dx) * 2 + dy;
        else if (key === 'ArrowUp' && dy < 0) score = Math.abs(dx) * 2 - dy;
        if (score < bestScore) { bestScore = score; best = other; }
      });
      if (best) this.select(best.node.id);
    }
  }

  // 工具函数
  function rid(n) {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let s = '';
    const arr = new Uint8Array(n);
    crypto.getRandomValues(arr);
    for (let i = 0; i < n; i++) s += chars[arr[i] % chars.length];
    return s;
  }

  global.MindMap = MindMap;
  global.rid = rid;
})(window);
