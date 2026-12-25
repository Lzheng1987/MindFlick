// style-lib.js - 样式库：脑图整体主题与单节点样式
(function (global) {
  'use strict';

  // SVG 辅助：实心圆点（主题色预览）— 不用 .ico 类以避免 fill:none 覆盖
  const dot = (color, stroke) =>
    '<svg width="16" height="16" viewBox="0 0 24 24" style="flex-shrink:0"><circle cx="12" cy="12" r="9" fill="' + color + '" stroke="' + (stroke || 'none') + '" stroke-width="' + (stroke ? 1.5 : 0) + '"/></svg>';

  // SVG 辅助：圆角方块（节点样式预览）
  const sq = (fill, stroke) =>
    '<svg width="16" height="16" viewBox="0 0 24 24" style="flex-shrink:0"><rect x="4" y="4" width="16" height="16" rx="3" fill="' + fill + '" stroke="' + stroke + '" stroke-width="2"/></svg>';

  // 整图主题（应用到 svg data-theme 属性，由 CSS 选择器控制）
  const THEMES = [
    { key: 'classic',  name: '经典蓝',   icon: dot('#667eea'), desc: '清新蓝紫配色' },
    { key: 'vibrant',  name: '活力橙',   icon: dot('#ff7043'), desc: '温暖橙色系' },
    { key: 'forest',   name: '自然绿',   icon: dot('#43a047'), desc: '森林绿色系' },
    { key: 'elegant',  name: '优雅紫',   icon: dot('#8e44ad'), desc: '紫罗兰优雅系' },
    { key: 'business', name: '商务深',   icon: dot('#2c3e50'), desc: '深色商务系' },
    { key: 'candy',    name: '糖果粉',   icon: dot('#ec407a'), desc: '粉色甜美系' },
    { key: 'ocean',    name: '海洋蓝',   icon: dot('#0277bd'), desc: '深邃海洋蓝' },
  ];

  // 单节点样式（应用到节点 g.node-style-xxx，覆盖主题）
  const NODE_STYLES = [
    { key: '',         name: '默认',     icon: sq('#fff', '#d0d4d9') },
    { key: 'primary',  name: '主色',     icon: sq('#e3f2fd', '#2196f3') },
    { key: 'success',  name: '成功',     icon: sq('#e8f5e9', '#4caf50') },
    { key: 'warning',  name: '警告',     icon: sq('#fff8e1', '#ff9800') },
    { key: 'danger',   name: '危险',     icon: sq('#ffebee', '#f44336') },
    { key: 'info',     name: '信息',     icon: sq('#e0f7fa', '#00acc1') },
    { key: 'highlight',name: '高亮',     icon: sq('#fff59d', '#fbc02d') },
    { key: 'muted',    name: '弱化',     icon: sq('#f5f5f5', '#bbb') },
  ];

  // 画布背景模式（应用到 .canvas-wrap data-bg 属性）
  const BACKGROUNDS = [
    { key: 'light', name: '亮色背景', icon: sq('#fafbfc', '#e8eaed'), desc: '默认浅色画布' },
    { key: 'dark',  name: '暗色背景', icon: sq('#1e2433', '#3a4055'), desc: '深色画布，适合夜间' },
  ];

  global.StyleLib = {
    themes: () => THEMES.slice(),
    nodeStyles: () => NODE_STYLES.slice(),
    backgrounds: () => BACKGROUNDS.slice(),
    getTheme: (key) => THEMES.find(t => t.key === key),
    getBackground: (key) => BACKGROUNDS.find(b => b.key === key),
  };
})(window);
