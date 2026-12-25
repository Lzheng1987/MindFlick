// mcp-play.js - MCP 视频导出播放页脚本：
// 加载指定 id 的思维导图与动画快照，自动播放预览，支持一键录制导出 webm 视频。
(function (global) {
  'use strict';

  const $ = (id) => document.getElementById(id);

  // 从 URL 路径中解析导图 id：/mcp/play/<id>
  function parseId() {
    const m = (location.pathname || '').match(/\/mcp\/play\/(\d+)/);
    return m ? parseInt(m[1], 10) : null;
  }

  function toast(msg, type) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.className = 'toast ' + (type || '');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => { el.className = 'toast hidden'; }, 2600);
  }

  function setBackground(bg) {
    const wrap = document.querySelector('.canvas-wrap');
    if (wrap) wrap.dataset.bg = bg;
  }

  function syncRecordBtn(btn) {
    const recording = !!AnimationPanel._recording;
    const shown = btn.dataset.rec === '1';
    if (recording === shown) return;
    btn.dataset.rec = recording ? '1' : '0';
    btn.classList.toggle('recording', recording);
    const span = btn.querySelector('span');
    if (span) span.textContent = recording ? '停止录制' : '开始录制';
    btn.title = recording ? '停止录制并保存视频' : '选择窗口/屏幕，自动播放动画并录制为视频';
  }

  async function init() {
    const id = parseId();
    if (!id) {
      toast('无效的导图 id', 'error');
      return;
    }

    const map = new MindMap(
      $('canvas'),
      $('viewport'),
      $('node-editor'),
    );
    map.onContextMenu = null; // 导出页不启用右键菜单

    const m = await API.getMap(id);
    $('map-title').textContent = m.title + '（动画导出）';
    map.setData(m.root);

    // 恢复主题与背景
    map.theme = (m.root && m.root.theme) || 'classic';
    map.render();
    setBackground((m.root && m.root.bg) || 'light');

    // 初始化动画引擎（读取快照）
    AnimationPanel.reset(map);
    AnimationPanel._panelEl = $('anim-panel');
    AnimationPanel.render();

    const snaps = AnimationPanel.snapshots || [];
    if (!snaps.length) {
      toast('该导图还没有动画快照，请先在应用中用 AI 生成动画', 'error');
      return;
    }
    toast('动画加载成功，可点击“开始录制”导出视频', 'success');

    // 页面加载后自动播放动画预览（解说音频需用户交互后才可发声）
    setTimeout(() => { AnimationPanel.play(); }, 300);
  }

  // 启动
  document.addEventListener('DOMContentLoaded', () => {
    const recordBtn = $('btn-record');
    if (recordBtn) {
      recordBtn.onclick = async () => {
        if (AnimationPanel._recording) {
          AnimationPanel.stopRecord();
          syncRecordBtn(recordBtn);
          return;
        }
        // 重新从第一个快照开始播放并录制
        AnimationPanel.stop();
        await AnimationPanel.startRecord();
        syncRecordBtn(recordBtn);
      };
      // 录制由播放结束自动停止等场景触发时，轮询同步按钮状态
      setInterval(() => syncRecordBtn(recordBtn), 1000);
    }
    $('btn-preview').onclick = () => {
      if (AnimationPanel._recording) { toast('录制中，请先停止录制', 'error'); return; }
      AnimationPanel.stop();
      AnimationPanel.play();
    };
    $('btn-stop').onclick = () => {
      AnimationPanel.stop();
      toast('已停止', 'info');
    };

    init().catch((e) => toast(e.message || '加载失败', 'error'));
  });
})(window);
