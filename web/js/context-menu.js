// context-menu.js - 右键菜单组件
// 用法：ContextMenu.show(clientX, clientY, items, onClick)
(function (global) {
  'use strict';

  let menuEl = null;

  function ensureEl() {
    if (menuEl) return menuEl;
    menuEl = document.createElement('div');
    menuEl.className = 'context-menu hidden';
    document.body.appendChild(menuEl);
    // 点击外部关闭
    document.addEventListener('mousedown', (e) => {
      if (menuEl && !menuEl.contains(e.target)) hide();
    });
    document.addEventListener('contextmenu', (e) => {
      // 在菜单上右键不重复触发
      if (menuEl && menuEl.contains(e.target)) e.preventDefault();
    });
    return menuEl;
  }

  /**
   * 显示右键菜单
   * @param {number} x 屏幕坐标 x
   * @param {number} y 屏幕坐标 y
   * @param {Array} items 菜单项 [{type:'item'|'sep', label, icon, action, disabled, submenu}]
   * @param {Function} onClick 选中回调 (item) => void
   */
  function show(x, y, items, onClick) {
    const el = ensureEl();
    el.innerHTML = '';
    items.forEach(item => {
      if (item.type === 'sep') {
        const sep = document.createElement('div');
        sep.className = 'cm-sep';
        el.appendChild(sep);
        return;
      }
      const row = document.createElement('div');
      row.className = 'cm-item' + (item.disabled ? ' disabled' : '') +
        (item.danger ? ' danger' : '') + (item.submenu ? ' has-submenu' : '');
      const label = document.createElement('span');
      label.className = 'cm-label';
      label.innerHTML = (item.icon ? `<span class="cm-icon">${item.icon}</span>` : '') +
        '<span class="cm-text">' + escapeHtml(item.label || '') + '</span>';
      row.appendChild(label);
      if (item.shortcut) {
        const sc = document.createElement('span');
        sc.className = 'cm-shortcut';
        sc.textContent = item.shortcut;
        row.appendChild(sc);
      }
      if (item.submenu) {
        const sub = document.createElement('div');
        sub.className = 'cm-submenu';
        item.submenu.forEach(subItem => {
          if (subItem.type === 'sep') {
            const s = document.createElement('div'); s.className = 'cm-sep';
            sub.appendChild(s); return;
          }
          const r = document.createElement('div');
          r.className = 'cm-item' + (subItem.disabled ? ' disabled' : '');
          r.innerHTML = (subItem.icon ? `<span class="cm-icon">${subItem.icon}</span>` : '') +
            '<span class="cm-text">' + escapeHtml(subItem.label || '') + '</span>';
          if (!subItem.disabled) {
            r.addEventListener('click', (e) => {
              e.stopPropagation();
              hide();
              onClick(subItem);
            });
          }
          sub.appendChild(r);
        });
        row.appendChild(sub);
      } else if (!item.disabled) {
        row.addEventListener('click', () => {
          hide();
          onClick(item);
        });
      }
      el.appendChild(row);
    });
    el.classList.remove('hidden');
    // 边界处理
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    let px = x, py = y;
    if (px + rect.width > vw - 8) px = vw - rect.width - 8;
    if (py + rect.height > vh - 8) py = vh - rect.height - 8;
    el.style.left = Math.max(8, px) + 'px';
    el.style.top = Math.max(8, py) + 'px';
  }

  function hide() {
    if (menuEl) menuEl.classList.add('hidden');
  }

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  global.ContextMenu = { show, hide };
})(window);
