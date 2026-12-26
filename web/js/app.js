// app.js - 应用入口：连接 UI、思维导图引擎、右键菜单、样式库
(function (global) {
  'use strict';

  // SVG 图标辅助
  const ico = (p) => '<svg class="ico" viewBox="0 0 24 24">' + p + '</svg>';
  const ICON = {
    edit: ico('<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>'),
    add: ico('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>'),
    addChild: ico('<polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>'),
    addSibling: ico('<polyline points="9 10 4 15 9 20"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/>'),
    toggleDir: ico('<polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/>'),
    resetPos: ico('<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>'),
    style: ico('<circle cx="13.5" cy="6.5" r="1"/><circle cx="17.5" cy="10.5" r="1"/><circle cx="8.5" cy="7.5" r="1"/><circle cx="6.5" cy="12.5" r="1"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.44-.18-.83-.44-1.12-.29-.29-.44-.65-.44-1.13a1.64 1.64 0 0 1 1.67-1.67h2c3.05 0 5.56-2.5 5.56-5.55C21.97 6.01 17.46 2 12 2z"/>'),
    delete: ico('<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>'),
    cancel: ico('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>'),
    collapse: ico('<polyline points="6 9 12 15 18 9"/>'),
    expand: ico('<polyline points="18 15 12 9 6 15"/>'),
    expandAll: ico('<polyline points="4 9 12 15 20 9"/><line x1="12" y1="15" x2="12" y2="21"/>'),
    collapseAll: ico('<polyline points="4 14 12 8 20 14"/><line x1="12" y1="8" x2="12" y2="3"/>'),
    image: ico('<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>'),
    ai: ico('<path d="M12 2a3 3 0 0 1 3 3v1h1a3 3 0 0 1 3 3v1h1a2 2 0 0 1 2 2v3a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5v-3a2 2 0 0 1 2-2h1V9a3 3 0 0 1 3-3h1V5a3 3 0 0 1 1-3z"/><circle cx="9.5" cy="13" r="1"/><circle cx="14.5" cy="13" r="1"/>'),
  };

  const App = {
    map: null,
    currentId: null,
    dirty: false,
    _theme: 'classic',
    _initialized: false,

    async onEnter() {
      // 仅首次初始化 UI 和引擎，避免重复绑定事件
      if (!this._initialized) {
        this.initUI();
        this.map = new MindMap(
          document.getElementById('canvas'),
          document.getElementById('viewport'),
          document.getElementById('node-editor'),
        );
        this.map.onChange(() => { this.dirty = true; this.updateTitle(); });
        this.map.onContextMenu = (x, y, nodeId) => this.showNodeMenu(x, y, nodeId);
        this.map.onSelect = (id) => this.updateMobileActions(id);
        this.map.onBlankTap = () => this.closePanels();
        this._initialized = true;
      }
      // 每次进入（含切换用户）都重置状态，确保数据隔离
      this.currentId = null;
      this.dirty = false;
      const list = await this.loadList();
      // 有历史脑图时自动打开最近编辑的一个（后端按 updated_at DESC 排序）
      // 没有则新建空白脑图
      if (list && list.length > 0) {
        await this.openMap(list[0].id);
      } else {
        this.newMap();
      }
      AnimationPanel.reset(this.map);
    },

    initUI() {
      const $ = (id) => document.getElementById(id);
      $('btn-list').onclick = () => {
        const sb = $('sidebar');
        const wasHidden = sb.classList.contains('hidden');
        // 互斥：打开列表时关闭动画面板
        $('anim-panel').classList.add('hidden');
        sb.classList.toggle('hidden', !wasHidden);
        this._syncPanelBackdrop();
      };
      $('btn-new').onclick = () => this.newMap();
      $('btn-save').onclick = () => this.save();
      $('btn-export').onclick = () => this.exportJSON();
      $('btn-export-image').onclick = () => this.exportImage();
      $('btn-animation').onclick = () => {
        const ap = $('anim-panel');
        const wasHidden = ap.classList.contains('hidden');
        // 互斥：打开动画面板时关闭列表
        $('sidebar').classList.add('hidden');
        ap.classList.toggle('hidden', !wasHidden);
        if (!ap.classList.contains('hidden')) AnimationPanel.render();
        this._syncPanelBackdrop();
      };
      $('btn-import').onclick = () => $('file-input').click();
      $('file-input').onchange = (e) => this.importJSON(e.target.files[0]);
      $('btn-fit').onclick = () => this.map && this.map.fit();
      $('btn-zoom-in').onclick = () => this.map && this.map.zoomBy(1.2);
      $('btn-zoom-out').onclick = () => this.map && this.map.zoomBy(1 / 1.2);
      $('btn-style').onclick = (e) => this.showStylePanel(e.clientX, e.clientY);
      $('btn-help').onclick = () => this.showHelp();
      $('btn-help-close').onclick = () => this.hideHelp();
      $('help-modal').addEventListener('click', (e) => {
        if (e.target.id === 'help-modal') this.hideHelp();
      });
      $('btn-mcp').onclick = () => this.showMCPHelp();
      $('btn-mcp-close').onclick = () => this.hideMCPHelp();
      $('mcp-modal').addEventListener('click', (e) => {
        if (e.target.id === 'mcp-modal') this.hideMCPHelp();
      });
      $('btn-ai').onclick = () => AIAssistant.show();
      // 移动端：侧栏遮罩点击关闭
      const backdrop = $('panel-backdrop');
      if (backdrop) backdrop.onclick = () => this.closePanels();
      // 移动端：底部节点操作栏
      const actions = $('mobile-actions');
      if (actions) {
        actions.addEventListener('click', (e) => {
          const btn = e.target.closest('button[data-act]');
          if (!btn || btn.classList.contains('disabled')) return;
          this.handleNodeAction(btn.dataset.act);
        });
      }
      $('map-title').oninput = (e) => {
        if (this.map && this.map.root) {
          this.map.root.topic = e.target.value;
          this.map.render();
          this.dirty = true;
        }
      };
    },

    updateTitle() {
      const titleInput = document.getElementById('map-title');
      if (this.map && this.map.root) {
        titleInput.value = this.map.root.topic;
      }
    },

    // ===== 移动端：面板与节点操作栏 =====
    closePanels() {
      const sb = document.getElementById('sidebar');
      const ap = document.getElementById('anim-panel');
      if (sb) sb.classList.add('hidden');
      if (ap) ap.classList.add('hidden');
      this._syncPanelBackdrop();
    },

    _syncPanelBackdrop() {
      const sb = document.getElementById('sidebar');
      const ap = document.getElementById('anim-panel');
      const open = !!((sb && !sb.classList.contains('hidden')) ||
        (ap && !ap.classList.contains('hidden')));
      const pb = document.getElementById('panel-backdrop');
      if (pb) pb.classList.toggle('hidden', !open);
      const appView = document.getElementById('app-view');
      if (appView) appView.classList.toggle('panel-open', open);
    },

    updateMobileActions(id) {
      const bar = document.getElementById('mobile-actions');
      if (!bar || !this.map) return;
      const found = id ? this.map.findNode(id) : null;
      if (!found) {
        bar.classList.add('hidden');
        return;
      }
      bar.classList.remove('hidden');
      const isRoot = found.node === this.map.root;
      const sib = bar.querySelector('[data-act="addSibling"]');
      const del = bar.querySelector('[data-act="delete"]');
      if (sib) sib.classList.toggle('disabled', isRoot);
      if (del) del.classList.toggle('disabled', isRoot);
    },

    handleNodeAction(act) {
      const map = this.map;
      if (!map || !map.selectedId) return;
      const id = map.selectedId;
      switch (act) {
        case 'addChild':
          map.addChild(id);
          map.startEdit(map.selectedId);
          break;
        case 'addSibling':
          if (map.addSibling(id)) map.startEdit(map.selectedId);
          else this.toast('根节点不能添加兄弟节点', 'error');
          break;
        case 'edit':
          map.startEdit(id);
          break;
        case 'delete':
          if (!map.remove(id)) this.toast('根节点不能删除', 'error');
          break;
        case 'more':
          this.showNodeMenu(0, 0, id);
          break;
      }
    },

    // ----- 列表 -----
    async loadList() {
      try {
        const res = await API.listMaps();
        const ul = document.getElementById('map-list');
        ul.innerHTML = '';
        const list = res.data || [];
        list.forEach(m => {
          const li = document.createElement('li');
          li.dataset.id = m.id;
          if (m.id === this.currentId) li.classList.add('active');
          li.innerHTML = `
            <span class="map-name" title="${escapeHtml(m.title)}">${escapeHtml(m.title)}</span>
            <span class="map-del" title="删除">${ICON.cancel}</span>`;
          // 点击整个 li 切换脑图（删除按钮阻止冒泡）
          li.onclick = () => {
            this.openMap(m.id);
            // 小屏上选择后自动收起列表抽屉
            if (window.matchMedia && window.matchMedia('(max-width: 768px)').matches) {
              this.closePanels();
            }
          };
          li.querySelector('.map-del').onclick = async (e) => {
            e.stopPropagation();
            if (confirm('确认删除「' + m.title + '」？')) {
              try { await API.deleteMap(m.id); li.remove(); this.toast('已删除'); }
              catch (err) { this.toast(err.message, 'error'); }
            }
          };
          ul.appendChild(li);
        });
        return list;
      } catch (e) {
        this.toast(e.message, 'error');
        return [];
      }
    },

    // ----- 打开/新建/保存 -----
    async openMap(id) {
      try {
        const m = await API.getMap(id);
        this.currentId = m.id;
        this.map.setData(m.root);
        // 恢复主题
        if (m.root && m.root.theme) {
          this._theme = m.root.theme;
          this.map.theme = m.root.theme;
        } else {
          this._theme = 'classic';
          this.map.theme = 'classic';
        }
        document.getElementById('map-title').value = m.title;
        if (this.map.root) this.map.root.topic = m.title;
        this.map.render();
        // 恢复背景
        this.setBackground(m.root.bg || 'light');
        setTimeout(() => this.map.fit(), 50);
        this.dirty = false;
        AnimationPanel.reset(this.map);
        await this.loadList();
      } catch (e) {
        this.toast(e.message, 'error');
      }
    },

    newMap() {
      const title = '新建脑图';
      const root = { id: 'root_' + rid(8), topic: title, children: [], theme: this._theme, bg: 'light' };
      root.children = [
        { id: 'n_' + rid(8), topic: '分支一', direction: 'right', children: [] },
        { id: 'n_' + rid(8), topic: '分支二', direction: 'left', children: [] },
      ];
      this.currentId = null;
      this.map.setData(root);
      document.getElementById('map-title').value = title;
      this.setBackground('light');
      setTimeout(() => this.map.fit(), 50);
      this.dirty = true;
      AnimationPanel.reset(this.map);
    },

    async save() {
      if (!this.map || !this.map.root) return;
      // 防止并发保存：避免按钮连点/Ctrl+S 与按钮点击叠加导致重复创建
      if (this._saving) return;
      this._saving = true;
      const btn = document.getElementById('btn-save');
      if (btn) { btn.classList.add('disabled'); }
      try {
        const title = document.getElementById('map-title').value || '未命名';
        this.map.root.topic = title;
        this.map.root.theme = this.map.theme;
        const data = { title, root: this.map.getData() };
        let result;
        if (this.currentId) {
          result = await API.updateMap(this.currentId, data);
        } else {
          result = await API.createMap(data);
        }
        // 以服务端返回 id 为准，避免本地状态不一致
        if (result && result.id) {
          this.currentId = result.id;
        }
        this.dirty = false;
        this.toast('保存成功', 'success');
        await this.loadList();
      } catch (e) {
        this.toast(e.message, 'error');
      } finally {
        this._saving = false;
        if (btn) { btn.classList.remove('disabled'); }
      }
    },

    // ----- 导入/导出 -----
    exportJSON() {
      if (!this.map || !this.map.root) return;
      const title = document.getElementById('map-title').value || '未命名';
      const data = { title, root: this.map.getData() };
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = title + '.json'; a.click();
      URL.revokeObjectURL(url);
      this.toast('已导出', 'success');
    },

    exportImage() {
      if (!this.map || !this.map.root) return;
      const title = document.getElementById('map-title').value || '未命名';
      this.map.exportImage(title);
      this.toast('正在导出图片', 'success');
    },

    async importJSON(file) {
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        if (!data.root) throw new Error('JSON 格式错误');
        this.currentId = null;
        this.map.setData(data.root);
        if (data.root.theme) {
          this._theme = data.root.theme;
          this.map.theme = data.root.theme;
        }
        document.getElementById('map-title').value = data.title || '导入脑图';
        this.setBackground(data.root.bg || 'light');
        setTimeout(() => this.map.fit(), 50);
        this.dirty = true;
        AnimationPanel.reset(this.map);
        this.toast('导入成功，请记得保存', 'success');
      } catch (e) {
        this.toast(e.message, 'error');
      } finally {
        document.getElementById('file-input').value = '';
      }
    },

    toast(msg, type) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.className = 'toast ' + (type || '');
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => el.classList.add('hidden'), 2500);
    },

    // ===== 操作说明弹窗 =====
    showHelp() {
      document.getElementById('help-modal').classList.remove('hidden');
    },
    hideHelp() {
      document.getElementById('help-modal').classList.add('hidden');
    },

    // ===== MCP 使用说明弹窗 =====
    showMCPHelp() {
      document.getElementById('mcp-modal').classList.remove('hidden');
    },
    hideMCPHelp() {
      document.getElementById('mcp-modal').classList.add('hidden');
    },

    // ===== 右键菜单 =====
    showNodeMenu(x, y, nodeId) {
      const map = this.map;
      const found = map.findNode(nodeId);
      if (!found) return;
      const node = found.node;
      const isRoot = node === map.root;
      const isRootChild = found.parent === map.root;
      const hasChildren = !!(node.children && node.children.length);
      const isCollapsed = !!node.collapsed;

      const items = [
        { label: '编辑', icon: ICON.edit, shortcut: 'F2', action: 'edit' },
        { type: 'sep' },
        {
          label: '添加',
          icon: ICON.add,
          submenu: [
            { label: '子节点', icon: ICON.addChild, shortcut: 'Tab', action: 'addChild' },
            { label: '兄弟节点', icon: ICON.addSibling, shortcut: 'Enter', action: 'addSibling', disabled: isRoot },
          ],
        },
        { type: 'sep' },
        // 展开 / 收缩：仅有子节点的节点可用
        {
          label: isCollapsed ? '展开' : '收缩',
          icon: isCollapsed ? ICON.expand : ICON.collapse,
          shortcut: 'Space',
          action: 'toggleCollapse',
          disabled: !hasChildren,
        },
        {
          label: '全部展开',
          icon: ICON.expandAll,
          action: 'expandAll',
        },
        {
          label: '全部收缩',
          icon: ICON.collapseAll,
          action: 'collapseAll',
        },
        { type: 'sep' },
        { label: '切换方向', icon: ICON.toggleDir, action: 'toggleDir', disabled: !isRootChild },
        { label: '重置位置', icon: ICON.resetPos, action: 'resetPos' },
        { type: 'sep' },
        {
          label: '节点样式',
          icon: ICON.style,
          submenu: StyleLib.nodeStyles().map(s => ({
            label: s.name, icon: s.icon, action: 'nodeStyle', style: s.key,
          })),
        },
        { type: 'sep' },
        { label: '删除', icon: ICON.delete, shortcut: 'Del', action: 'delete', disabled: isRoot, danger: true },
      ];

      ContextMenu.show(x, y, items, (item) => {
        switch (item.action) {
          case 'edit': map.startEdit(nodeId); break;
          case 'addChild':
            map.addChild(nodeId);
            map.startEdit(map.selectedId);
            break;
          case 'addSibling':
            map.addSibling(nodeId);
            map.startEdit(map.selectedId);
            break;
          case 'toggleCollapse':
            map.toggleCollapse(nodeId);
            break;
          case 'expandAll':
            map.expandAll();
            this.toast('已全部展开');
            break;
          case 'collapseAll':
            map.collapseAll();
            this.toast('已全部收缩');
            break;
          case 'toggleDir':
            if (!map.toggleDirection(nodeId)) this.toast('仅根节点的直接子级可切换方向', 'error');
            break;
          case 'resetPos':
            if (map.resetPosition(nodeId)) this.toast('已重置位置', 'success');
            break;
          case 'delete': map.remove(nodeId); break;
          case 'nodeStyle': map.setNodeStyle(nodeId, item.style); break;
        }
      });
    },

    // ===== 样式库面板 =====
    showStylePanel(x, y) {
      const items = [];
      // 主题
      StyleLib.themes().forEach(t => {
        items.push({
          label: t.name, icon: t.icon, desc: t.desc, action: 'theme', key: t.key,
        });
      });
      items.push({ type: 'sep' });
      // 背景
      StyleLib.backgrounds().forEach(b => {
        items.push({
          label: b.name, icon: b.icon, desc: b.desc, action: 'background', key: b.key,
        });
      });
      items.push({ type: 'sep' });
      items.push({ label: '取消', icon: ICON.cancel, action: 'cancel' });

      ContextMenu.show(x, y, items, (item) => {
        if (item.action === 'theme') {
          this.map.setTheme(item.key);
          this._theme = item.key;
          if (this.map.root) this.map.root.theme = item.key;
          this.toast('已应用「' + item.label + '」主题', 'success');
        } else if (item.action === 'background') {
          this.setBackground(item.key);
          this.toast('已切换为「' + item.label + '」', 'success');
        }
      });
    },

    setBackground(bg) {
      this._bg = bg;
      const wrap = document.querySelector('.canvas-wrap');
      if (wrap) wrap.dataset.bg = bg;
      if (this.map && this.map.root) this.map.root.bg = bg;
    },
  };

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  global.App = App;
})(window);

// 单用户模式：启动即进入应用，无需登录
document.addEventListener('DOMContentLoaded', () => {
  const appView = document.getElementById('app-view');
  if (appView) appView.classList.remove('hidden');
  App.onEnter();
});
