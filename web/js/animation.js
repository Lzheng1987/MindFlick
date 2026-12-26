// animation.js - 动画面板：快照管理、平滑过渡、播放控制、背景音乐、TTS解说、字幕
(function (global) {
  'use strict';

  // 过渡动画时长（位置插值）
  const TRANSITION_MS = 800;
  // 默认快照停留时间
  const DEFAULT_DELAY = 5000;

  const AnimationPanel = {
    map: null,           // MindMap 实例（由 app.js 注入）
    snapshots: [],       // 快照数组
    _playing: false,
    _paused: false,
    _currentIdx: -1,
    _transitionRAF: null,
    _holdTimer: null,
    _narrationWait: null, // 当前解说等待 Promise 的 resolve（用于取消）
    _panelEl: null,
    // 音频与字幕
    _bgAudio: null,          // 背景音乐 Audio 元素
    _narrationAudio: null,   // 解说 Audio 元素
    _subtitleEl: null,       // 字幕 DOM 元素
    _ttsCache: new Map(),    // TTS 缓存：text -> {audio, format}
    // 录制状态
    _recording: false,
    _mediaRecorder: null,
    _recordChunks: [],
    _savedToolbarDisplay: '',
    _savedSidebarDisplay: '',
    // 录制混音：把背景音乐和解说 TTS 路由到 MediaStreamDestination 供录制
    _recordAudioCtx: null,
    _recordDest: null,
    _recordedSources: [],   // 已接入的 MediaElementSource 列表（避免重复接入）
    // 全屏播放状态
    _fullscreenPlaying: false,
    _savedAnimPanelDisplay: '',
    _keyHandlerBound: false,
    // 动画默认设置（用户级偏好，从 /api/config 加载）
    _animSettings: { bgMusic: { type: 'none', src: '' }, subtitle: false },
    _animSettingsLoaded: false,

    init(map) {
      this.map = map;
      if (this.map.root && !this.map.root.snapshots) {
        this.map.root.snapshots = [];
      }
      this.snapshots = (this.map.root && this.map.root.snapshots) || [];
      this._loadAnimSettings();
      // 绑定键盘快捷键（仅绑定一次）
      if (!this._keyHandlerBound) {
        document.addEventListener('keydown', this._onKeydown);
        this._keyHandlerBound = true;
      }
    },

    // 从用户级配置加载动画默认设置；若用户配置为默认值且脑图中有旧 animSettings，则一次性迁移
    _loadAnimSettings() {
      if (!global.API || !global.API.getConfig) return;
      global.API.getConfig().then((cfg) => {
        const def = (cfg && cfg.anim_defaults) || {};
        const bg = def.bg_music || {};
        const userHas = bg.type && bg.type !== 'none';
        // 兼容老脑图：用户配置为默认值且当前脑图存有 animSettings，则迁移并回写用户配置
        const legacy = this.map.root && this.map.root.animSettings;
        if (!userHas && legacy && legacy.bgMusic && legacy.bgMusic.type && legacy.bgMusic.type !== 'none') {
          this._animSettings = { bgMusic: legacy.bgMusic, subtitle: !!legacy.subtitle, fullscreen: !!def.fullscreen };
          this._persistAnimSettings();
        } else {
          this._animSettings = {
            bgMusic: { type: bg.type || 'none', src: bg.src || '' },
            subtitle: !!def.subtitle,
            fullscreen: !!def.fullscreen,
          };
        }
        this._animSettingsLoaded = true;
      }).catch(() => { /* 加载失败保持默认值 */ });
    },

    reset(map) {
      this.stop();
      this.init(map);
      this.render();
    },

    // ===== 快照捕获 =====
    captureSnapshot() {
      if (!this.map || !this.map.root) return null;
      const map = this.map;
      const state = {
        selectedId: map.selectedId || null,
        collapsed: {},
        positions: {},
        view: { scale: map.scale, tx: map.tx, ty: map.ty },
      };
      const visit = (n) => {
        if (n.collapsed) state.collapsed[n.id] = true;
        if (n.fx != null) state.positions[n.id] = { x: n.fx, y: n.fy };
        if (n.children) n.children.forEach(visit);
      };
      visit(map.root);
      const snap = {
        id: 'snap_' + rid(8),
        name: '快照 ' + (this.snapshots.length + 1),
        delay: DEFAULT_DELAY,
        narration: '',
        state: state,
      };
      this.snapshots.push(snap);
      if (map.root) map.root.snapshots = this.snapshots;
      this.render();
      if (global.App && global.App.toast) global.App.toast('已添加快照', 'success');
      return snap;
    },

    // ===== 应用快照 =====
    applySnapshot(snap, animate) {
      if (!snap || !this.map || !this.map.root) return;
      const map = this.map;
      const state = snap.state;

      const visit = (n) => {
        n.collapsed = !!state.collapsed[n.id];
        if (n.children) n.children.forEach(visit);
      };
      visit(map.root);

      map.selectedId = state.selectedId || null;
      const selectedId = map.selectedId;
      const targetScale = (state.view && state.view.scale != null) ? state.view.scale : null;

      if (animate) {
        this._animatePositions(state.positions, state.view, selectedId, targetScale);
      } else {
        const setPos = (n) => {
          const p = state.positions[n.id];
          if (p) { n.fx = p.x; n.fy = p.y; }
          else { delete n.fx; delete n.fy; }
          if (n.children) n.children.forEach(setPos);
        };
        setPos(map.root);
        map.render();
        // 自动居中选中节点（覆盖 LLM 估算的 tx/ty，使用真实节点位置）
        map.centerOnNode(selectedId, targetScale);
      }
    },

    // 计算让指定节点居中的 tx/ty（基于当前 _nodeMap）
    _computeCenterTxTy(nodeId, scale) {
      const map = this.map;
      const svgRect = map.svg.getBoundingClientRect();
      const s = (scale != null) ? Math.max(0.2, Math.min(3, scale)) : map.scale;
      if (nodeId) {
        const info = map._nodeMap.get(nodeId);
        if (info) {
          return {
            scale: s,
            tx: svgRect.width / 2 - info.x * s,
            ty: svgRect.height / 2 - info.y * s,
          };
        }
      }
      // 无节点信息时保持当前 tx/ty 仅更新 scale
      return { scale: s, tx: map.tx, ty: map.ty };
    },

    _animatePositions(targetPositions, targetView, selectedId, targetScale) {
      const map = this.map;
      if (!map || !map.root) return;
      if (this._transitionRAF) cancelAnimationFrame(this._transitionRAF);

      const startView = { scale: map.scale, tx: map.tx, ty: map.ty };

      // 判断是否需要插值节点位置（仅当快照指定了 positions 时才插值节点）
      const hasPositions = targetPositions && Object.keys(targetPositions).length > 0;

      if (hasPositions) {
        // 手动快照场景：插值节点 fx/fy 到目标位置
        const startPositions = {};
        const collectStart = (n) => {
          const info = map._nodeMap.get(n.id);
          startPositions[n.id] = {
            fx: n.fx != null ? n.fx : (info ? info.x : 0),
            fy: n.fy != null ? n.fy : (info ? info.y : 0),
          };
          if (n.children) n.children.forEach(collectStart);
        };
        collectStart(map.root);

        const setTarget = (n) => {
          const p = targetPositions[n.id];
          if (p) { n.fx = p.x; n.fy = p.y; }
          else { delete n.fx; delete n.fy; }
          if (n.children) n.children.forEach(setTarget);
        };
        setTarget(map.root);
        map.render();

        const scaleForCalc = (targetScale != null) ? targetScale
          : (targetView && targetView.scale != null ? targetView.scale : startView.scale);
        const targetViewComputed = this._computeCenterTxTy(selectedId, scaleForCalc);

        const startTime = performance.now();
        const step = (now) => {
          const t = Math.min(1, (now - startTime) / TRANSITION_MS);
          const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
          const interp = (n) => {
            const s = startPositions[n.id];
            const tg = targetPositions[n.id];
            if (s && tg) {
              n.fx = s.fx + (tg.x - s.fx) * eased;
              n.fy = s.fy + (tg.y - s.fy) * eased;
            } else if (s && !tg) {
              const info = map._nodeMap.get(n.id);
              const tx = info ? info.x : s.fx;
              const ty = info ? info.y : s.fy;
              n.fx = s.fx + (tx - s.fx) * eased;
              n.fy = s.fy + (ty - s.fy) * eased;
            }
            if (n.children) n.children.forEach(interp);
          };
          interp(map.root);
          map.scale = startView.scale + (targetViewComputed.scale - startView.scale) * eased;
          map.tx = startView.tx + (targetViewComputed.tx - startView.tx) * eased;
          map.ty = startView.ty + (targetViewComputed.ty - startView.ty) * eased;
          map.applyTransform();
          map.render();
          if (t < 1) {
            this._transitionRAF = requestAnimationFrame(step);
          } else {
            this._transitionRAF = null;
          }
        };
        this._transitionRAF = requestAnimationFrame(step);
      } else {
        // AI 快照场景：positions 为空，不移动节点位置，
        // 仅通过 tx/ty/scale 平移视口使选中节点居中
        const setPos = (n) => {
          delete n.fx; delete n.fy;
          if (n.children) n.children.forEach(setPos);
        };
        setPos(map.root);
        map.render();

        const scaleForCalc = (targetScale != null) ? targetScale
          : (targetView && targetView.scale != null ? targetView.scale : startView.scale);
        const targetViewComputed = this._computeCenterTxTy(selectedId, scaleForCalc);

        const startTime = performance.now();
        const step = (now) => {
          const t = Math.min(1, (now - startTime) / TRANSITION_MS);
          const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
          // 仅平移视口，不触碰节点 fx/fy
          map.scale = startView.scale + (targetViewComputed.scale - startView.scale) * eased;
          map.tx = startView.tx + (targetViewComputed.tx - startView.tx) * eased;
          map.ty = startView.ty + (targetViewComputed.ty - startView.ty) * eased;
          map.applyTransform();
          if (t < 1) {
            this._transitionRAF = requestAnimationFrame(step);
          } else {
            this._transitionRAF = null;
          }
        };
        this._transitionRAF = requestAnimationFrame(step);
      }
    },

    // ===== 播放控制 =====
    play() {
      if (!this.snapshots.length) {
        if (global.App && global.App.toast) global.App.toast('请先添加快照', 'error');
        return;
      }
      this._playing = true;
      this._paused = false;
      this.setFlowEffect(true);
      this._startBgMusic();
      // 全屏播放：隐藏工具栏/边栏/动画面板并请求浏览器全屏
      if (this._animSettings.fullscreen && !this._fullscreenPlaying) {
        this._enterFullscreenPlay();
      }
      // 从第一个快照开始（或从当前位置继续）
      if (this._currentIdx < 0 || this._currentIdx >= this.snapshots.length) {
        this._currentIdx = 0;
        this._scheduleCurrent(false);
      } else {
        // 暂停后恢复：重新调度当前快照
        this._scheduleCurrent(false);
      }
      this._updatePlayState();
    },

    pause() {
      if (!this._playing) return;
      this._paused = true;
      this._clearTimers();
      if (this._bgAudio) this._bgAudio.pause();
      if (this._narrationAudio) this._narrationAudio.pause();
      this._updatePlayState();
    },

    stop() {
      this._playing = false;
      this._paused = false;
      this._currentIdx = -1;
      this._clearTimers();
      this.setFlowEffect(false);
      this._stopBgMusic();
      this._stopNarration();
      this._hideSubtitle();
      // 退出全屏播放，恢复工具栏/边栏/动画面板
      if (this._fullscreenPlaying) this._exitFullscreenPlay();
      this._updatePlayState();
      this._highlightCurrent();
    },

    _clearTimers() {
      if (this._holdTimer) { clearTimeout(this._holdTimer); this._holdTimer = null; }
      if (this._transitionRAF) { cancelAnimationFrame(this._transitionRAF); this._transitionRAF = null; }
      // 取消解说等待
      this._narrationWait = null;
    },

    // ===== 全屏播放 =====
    _enterFullscreenPlay() {
      this._fullscreenPlaying = true;
      // 隐藏工具栏、边栏、动画面板
      const toolbar = document.querySelector('.toolbar');
      const sidebar = document.getElementById('sidebar');
      const animPanel = document.getElementById('anim-panel');
      const mobileActions = document.getElementById('mobile-actions');
      if (toolbar) { this._savedToolbarDisplay = toolbar.style.display; toolbar.style.display = 'none'; }
      if (sidebar) { this._savedSidebarDisplay = sidebar.style.display; sidebar.style.display = 'none'; }
      if (animPanel) { this._savedAnimPanelDisplay = animPanel.style.display; animPanel.style.display = 'none'; }
      if (mobileActions) { this._savedMobileActionsDisplay = mobileActions.style.display; mobileActions.style.display = 'none'; }
      // 请求浏览器全屏
      const el = document.documentElement;
      const req = el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen || el.msRequestFullscreen;
      if (req) req.call(el).catch(() => {});
      // 监听全屏退出（用户按 ESC 退出全屏时同步恢复状态）
      document.addEventListener('fullscreenchange', this._fullscreenChangeHandler);
      document.addEventListener('webkitfullscreenchange', this._fullscreenChangeHandler);
    },

    _exitFullscreenPlay() {
      this._fullscreenPlaying = false;
      // 恢复工具栏、边栏、动画面板
      const toolbar = document.querySelector('.toolbar');
      const sidebar = document.getElementById('sidebar');
      const animPanel = document.getElementById('anim-panel');
      const mobileActions = document.getElementById('mobile-actions');
      if (toolbar) toolbar.style.display = this._savedToolbarDisplay || '';
      if (sidebar) sidebar.style.display = this._savedSidebarDisplay || '';
      if (animPanel) animPanel.style.display = this._savedAnimPanelDisplay || '';
      if (mobileActions) mobileActions.style.display = this._savedMobileActionsDisplay || '';
      // 退出浏览器全屏
      const exit = document.exitFullscreen || document.webkitExitFullscreen || document.mozCancelFullScreen || document.msExitFullscreen;
      if (exit) exit.call(document).catch(() => {});
      document.removeEventListener('fullscreenchange', this._fullscreenChangeHandler);
      document.removeEventListener('webkitfullscreenchange', this._fullscreenChangeHandler);
    },

    // 全屏状态变化处理：若全屏被退出但播放仍在进行，则停止播放
    _fullscreenChangeHandler() {
      const isFs = document.fullscreenElement || document.webkitFullscreenElement;
      if (!isFs && AnimationPanel._fullscreenPlaying) {
        AnimationPanel.stop();
      }
    },

    // ===== 键盘快捷键 =====
    // 动画全屏播放或动画面板可见时：上下选中快照，左隐藏字幕，右显示字幕
    _isKeyboardActive() {
      if (this._fullscreenPlaying) return true;
      const panel = document.getElementById('anim-panel');
      return panel && !panel.classList.contains('hidden');
    },

    _onKeydown(e) {
      // 排除输入框（node-editor 除外），避免影响正常文本输入
      const tag = (e.target.tagName || '').toUpperCase();
      if ((tag === 'INPUT' || tag === 'TEXTAREA') && e.target.id !== 'node-editor') return;
      if (!AnimationPanel._isKeyboardActive()) return;

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        AnimationPanel._selectSnapshot(-1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        AnimationPanel._selectSnapshot(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        AnimationPanel._hideSubtitle();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        AnimationPanel._showSubtitleForCurrent();
      }
    },

    // 选中相邻快照（方向：-1 上一个，1 下一个）
    _selectSnapshot(dir) {
      if (!this.snapshots.length) return;
      let idx = this._currentIdx;
      if (idx < 0) idx = dir > 0 ? -1 : this.snapshots.length;
      idx += dir;
      if (idx < 0) idx = 0;
      if (idx >= this.snapshots.length) idx = this.snapshots.length - 1;
      if (idx === this._currentIdx) return;
      // 播放中切换：停止自动播放
      // 全屏播放模式下按方向键 → 切换为全屏手动模式：仅停止播放，不退出全屏、不播 TTS
      if (this._playing) {
        if (this._fullscreenPlaying) this._stopPlaybackOnly();
        else this.stop();
      }
      this._currentIdx = idx;
      this.applySnapshot(this.snapshots[idx], true);
      this._highlightCurrent();
    },

    // 停止自动播放但保留全屏状态（全屏手动模式：不退出全屏、不播 TTS）
    _stopPlaybackOnly() {
      this._playing = false;
      this._paused = false;
      this._clearTimers();
      this.setFlowEffect(false);
      this._stopBgMusic();
      this._stopNarration();
      this._hideSubtitle();
      this._updatePlayState();
    },

    // 显示当前快照的字幕（右键功能）
    _showSubtitleForCurrent() {
      const snap = this.snapshots[this._currentIdx];
      if (snap && snap.narration && snap.narration.trim()) {
        this._showSubtitle(snap.narration);
      }
    },

    // 调度当前快照：应用状态 + 播放解说/字幕 + 等待后进入下一个
    _scheduleCurrent(animate) {
      const snap = this.snapshots[this._currentIdx];
      if (!snap) return;
      this.applySnapshot(snap, animate);
      this._highlightCurrent();

      const hasNarration = snap.narration && snap.narration.trim();
      const settings = this._animSettings;
      const subtitleOn = settings && settings.subtitle;

      // 字幕立即显示
      if (subtitleOn && hasNarration) {
        this._showSubtitle(snap.narration);
      } else {
        this._hideSubtitle();
      }

      if (hasNarration) {
        // 有解说：请求 TTS 并播放，等音频结束后进入下一个
        this._playNarrationAndWait(snap.narration, snap.delay).then(() => {
          if (this._playing && !this._paused) this._next();
        });
      } else {
        // 无解说：按 delay 停留
        this._holdTimer = setTimeout(() => {
          if (this._playing && !this._paused) this._next();
        }, snap.delay);
      }
    },

    _next() {
      this._currentIdx++;
      if (this._currentIdx >= this.snapshots.length) {
        this.stop();
        if (global.App && global.App.toast) global.App.toast('播放完成', 'success');
        // 录制中：延迟5秒再停止录制，让最后一个快照多停留一会儿
        if (this._recording) {
          this._recordEndTimer = setTimeout(() => {
            this._recordEndTimer = null;
            if (this._recording) this.stopRecord();
          }, 5000);
        }
        return;
      }
      // 过渡动画期间也开始请求 TTS，过渡完成后停留
      this._scheduleCurrent(true);
    },

    // 请求 TTS 并播放，返回 Promise（音频结束/出错/超时 时 resolve）
    _playNarrationAndWait(text, fallbackDelay) {
      return new Promise((resolve) => {
        let resolved = false;
        const done = () => { if (!resolved) { resolved = true; resolve(); } };
        this._narrationWait = done;

        // 超时保护：fallbackDelay + 30秒（避免 TTS 卡死）
        const timeout = setTimeout(() => { done(); }, fallbackDelay + 30000);

        this._requestTTS(text).then((res) => {
          if (!this._playing || this._paused) { clearTimeout(timeout); done(); return; }
          const audio = new Audio('data:audio/' + (res.format || 'mp3') + ';base64,' + res.audio);
          this._narrationAudio = audio;
          // 录制期间接入混音上下文，使 TTS 解说被同步录制
          if (this._recording) this._connectAudioToRecorder(audio);
          audio.onended = () => { clearTimeout(timeout); done(); };
          audio.onerror = () => { clearTimeout(timeout); done(); };
          audio.play().catch(() => { clearTimeout(timeout); done(); });
        }).catch(() => {
          // TTS 失败：按 fallbackDelay 停留后继续
          clearTimeout(timeout);
          this._holdTimer = setTimeout(() => { done(); }, fallbackDelay);
        });
      });
    },

    jumpTo(idx) {
      if (idx < 0 || idx >= this.snapshots.length) return;
      this.stop();
      this._currentIdx = idx;
      this.applySnapshot(this.snapshots[idx], true);
      this._highlightCurrent();
    },

    // ===== 背景音乐 =====
    _startBgMusic() {
      if (this._bgAudio) {
        this._bgAudio.play().catch(() => {});
        return;
      }
      const settings = this._animSettings;
      if (!settings || !settings.bgMusic || settings.bgMusic.type === 'none' || !settings.bgMusic.src) return;
      try {
        const audio = new Audio(settings.bgMusic.src);
        audio.loop = true;
        audio.volume = 0.3;
        this._bgAudio = audio;
        // 录制期间接入混音上下文，使背景音乐被同步录制
        if (this._recording) this._connectAudioToRecorder(audio);
        audio.play().catch(() => {
          if (global.App && global.App.toast) global.App.toast('背景音乐播放失败', 'error');
        });
      } catch (e) { /* 忽略 */ }
    },

    _stopBgMusic() {
      if (this._bgAudio) {
        this._bgAudio.pause();
        this._bgAudio = null;
      }
    },

    // ===== TTS =====
    _requestTTS(text) {
      if (this._ttsCache.has(text)) {
        return Promise.resolve(this._ttsCache.get(text));
      }
      return global.API.tts(text).then((res) => {
        this._ttsCache.set(text, res);
        return res;
      });
    },

    _stopNarration() {
      if (this._narrationAudio) {
        this._narrationAudio.pause();
        this._narrationAudio = null;
      }
      this._narrationWait = null;
    },

    // ===== 字幕 =====
    _showSubtitle(text) {
      let el = this._subtitleEl;
      if (!el) {
        el = document.createElement('div');
        el.className = 'anim-subtitle';
        document.body.appendChild(el);
        this._subtitleEl = el;
      }
      el.textContent = text;
      el.classList.add('visible');
    },

    _hideSubtitle() {
      if (this._subtitleEl) {
        this._subtitleEl.classList.remove('visible');
      }
    },

    // ===== 流光效果 =====
    setFlowEffect(on) {
      const svg = this.map && this.map.svg;
      if (!svg) return;
      if (on) svg.classList.add('anim-playing');
      else svg.classList.remove('anim-playing');
    },

    _highlightCurrent() {
      const items = document.querySelectorAll('.anim-item');
      items.forEach((el, i) => {
        el.classList.toggle('current', i === this._currentIdx);
      });
    },

    _updatePlayState() {
      const playBtn = document.getElementById('anim-play');
      const pauseBtn = document.getElementById('anim-pause');
      const stopBtn = document.getElementById('anim-stop');
      if (playBtn) playBtn.classList.toggle('active', this._playing && !this._paused);
      if (pauseBtn) pauseBtn.classList.toggle('active', this._paused);
      // 停止按钮不高亮，与其它按钮保持一致风格
      if (stopBtn) stopBtn.classList.remove('active');
    },

    // ===== 删除/更新快照 =====
    removeSnapshot(idx) {
      if (idx < 0 || idx >= this.snapshots.length) return;
      this.snapshots.splice(idx, 1);
      if (this._currentIdx >= idx) this._currentIdx--;
      if (this.map.root) this.map.root.snapshots = this.snapshots;
      this.render();
    },

    updateDelay(idx, delay) {
      if (idx < 0 || idx >= this.snapshots.length) return;
      this.snapshots[idx].delay = Math.max(100, parseInt(delay, 10) || DEFAULT_DELAY);
      if (this.map.root) this.map.root.snapshots = this.snapshots;
    },

    // 编辑快照解说文字
    editNarration(idx) {
      if (idx < 0 || idx >= this.snapshots.length) return;
      const snap = this.snapshots[idx];
      const old = document.getElementById('narration-modal');
      if (old) old.remove();

      const modal = document.createElement('div');
      modal.id = 'narration-modal';
      modal.className = 'modal';
      modal.innerHTML = `
        <div class="modal-card narration-card">
          <div class="modal-header">
            <h2><svg class="ico" viewBox="0 0 24 24"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg> 解说文字 - ${escapeHtml(snap.name)}</h2>
            <button class="modal-close" id="narration-close" title="关闭"><svg class="ico" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
          </div>
          <div class="modal-body">
            <textarea id="narration-text" class="narration-textarea" rows="6" placeholder="输入此快照的解说文字（播放时将通过 TTS 朗读，并按音频时长停留）...">${escapeHtml(snap.narration || '')}</textarea>
            <div class="narration-tip">有解说文字时，该快照按解说音频时长停留；无解说时按延时设置（${snap.delay}ms）停留。</div>
          </div>
          <div class="modal-footer">
            <button id="narration-save" class="btn-primary">保存</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);

      const textarea = document.getElementById('narration-text');
      textarea.focus();

      document.getElementById('narration-close').onclick = () => modal.remove();
      modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
      document.getElementById('narration-save').onclick = () => {
        snap.narration = textarea.value.trim();
        if (this.map.root) this.map.root.snapshots = this.snapshots;
        // 清除该快照的 TTS 缓存（内容已变更）
        this._ttsCache.delete(snap.narration);
        this.render();
        if (global.App && global.App.toast) global.App.toast('解说文字已保存', 'success');
        modal.remove();
      };
    },

    // ===== 动画设置（用户级偏好，持久化到 user_configs） =====
    _getSettings() {
      return this._animSettings;
    },

    _saveAnimSettings(bgMusic, subtitle) {
      this._animSettings = { bgMusic, subtitle };
      this._persistAnimSettings();
      if (global.App && global.App.toast) global.App.toast('设置已保存', 'success');
    },

    // 持久化到后端 /api/config（合并已有配置，避免覆盖 TTS/LLM 等字段）
    _persistAnimSettings() {
      if (!global.API || !global.API.updateConfig) return;
      global.API.getConfig().then((cfg) => {
        const merged = Object.assign({}, cfg, {
          anim_defaults: {
            bg_music: { type: this._animSettings.bgMusic.type, src: this._animSettings.bgMusic.src || '' },
            subtitle: !!this._animSettings.subtitle,
          },
        });
        return global.API.updateConfig(merged);
      }).catch(() => { /* 静默失败：不打断 UI */ });
    },

    // ===== 动画录制（屏幕录制为 webm 视频） =====
    async toggleRecord() {
      if (this._recording) {
        this.stopRecord();
      } else {
        await this.startRecord();
      }
    },

    async startRecord() {
      if (this._recording) return;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
        if (global.App && global.App.toast) global.App.toast('当前浏览器不支持屏幕录制', 'error');
        return;
      }
      try {
        // 先隐藏 UI，再请求屏幕共享（避免共享选择框背后露出侧边栏）
        this._hideUIForRecord();

        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: 30 },
          audio: false,
        });

        // 创建混音上下文：把背景音乐和解说 TTS 混入录制流
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          this._recordAudioCtx = new AudioCtx();
          this._recordDest = this._recordAudioCtx.createMediaStreamDestination();
          this._recordedSources = [];
        }

        // 合并屏幕视频流 + 混音流
        const mixedStream = new MediaStream();
        stream.getVideoTracks().forEach(t => mixedStream.addTrack(t));
        if (this._recordDest) {
          this._recordDest.stream.getAudioTracks().forEach(t => mixedStream.addTrack(t));
        }

        const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
          ? 'video/webm;codecs=vp9'
          : (MediaRecorder.isTypeSupported('video/webm;codecs=vp8') ? 'video/webm;codecs=vp8' : 'video/webm');
        const rec = new MediaRecorder(mixedStream, { mimeType: mime, videoBitsPerSecond: 4000000 });
        this._recordChunks = [];
        rec.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) this._recordChunks.push(e.data);
        };
        rec.onstop = () => this._onRecordStop(stream);
        stream.getVideoTracks()[0].addEventListener('ended', () => {
          if (this._recording) this.stopRecord();
        });
        rec.start(100);
        this._mediaRecorder = rec;
        this._recording = true;

        // 进入浏览器全屏
        try {
          if (document.documentElement.requestFullscreen) {
            await document.documentElement.requestFullscreen();
          }
        } catch (e) { /* 全屏失败不阻塞录制 */ }

        // 自动开始播放动画
        this.play();

        // 更新按钮状态
        this._updateRecordBtn();
        if (global.App && global.App.toast) global.App.toast('录制中…再次点击录制按钮结束', 'info');
      } catch (e) {
        // 用户取消共享或共享失败：恢复 UI
        this._restoreUIAfterRecord();
        if (global.App && global.App.toast) global.App.toast('录制启动失败：' + e.message, 'error');
      }
    },

    // 录制期间：把 audio 元素接入混音上下文，同时输出到扬声器与录制流
    _connectAudioToRecorder(audioEl) {
      if (!this._recordAudioCtx || !this._recordDest) return;
      if (audioEl._recordConnected) return;
      try {
        const src = this._recordAudioCtx.createMediaElementSource(audioEl);
        // 同时连接到扬声器（用户可听到）和录制流
        src.connect(this._recordAudioCtx.destination);
        src.connect(this._recordDest);
        audioEl._recordConnected = true;
        this._recordedSources.push(src);
      } catch (e) { /* 重复接入或失败，忽略 */ }
    },

    stopRecord() {
      if (!this._recording) return;
      // 清理录制结束延迟定时器
      if (this._recordEndTimer) { clearTimeout(this._recordEndTimer); this._recordEndTimer = null; }
      // 停止动画播放
      this.stop();
      if (this._mediaRecorder && this._mediaRecorder.state !== 'inactive') {
        this._mediaRecorder.stop();
      }
      this._recording = false;
      this._updateRecordBtn();
    },

    _onRecordStop(stream) {
      // 停止所有轨道
      if (stream) stream.getTracks().forEach(t => t.stop());
      // 退出全屏
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
      // 恢复 UI
      this._restoreUIAfterRecord();

      // 生成 webm 文件并下载
      const blob = new Blob(this._recordChunks, { type: 'video/webm' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const title = (global.App && global.App.map && global.App.map.root && global.App.map.root.topic) || '动画';
      const ts = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const fname = `${title}_${ts.getFullYear()}${pad(ts.getMonth()+1)}${pad(ts.getDate())}_${pad(ts.getHours())}${pad(ts.getMinutes())}${pad(ts.getSeconds())}.webm`;
      a.href = url;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      // 关闭混音上下文，清理 audio 元素的接入标记
      if (this._recordAudioCtx) {
        try { this._recordAudioCtx.close(); } catch (e) {}
        this._recordAudioCtx = null;
        this._recordDest = null;
      }
      this._recordedSources.forEach(src => {
        try { if (src.mediaElement) src.mediaElement._recordConnected = false; } catch (e) {}
      });
      this._recordedSources = [];

      this._mediaRecorder = null;
      this._recordChunks = [];
      if (global.App && global.App.toast) global.App.toast('录制完成，视频已下载：' + fname, 'success');
    },

    _hideUIForRecord() {
      const toolbar = document.querySelector('header.toolbar');
      const sidebar = document.getElementById('sidebar');
      const panel = this._panelEl;
      const mobileActions = document.getElementById('mobile-actions');
      if (toolbar) { this._savedToolbarDisplay = toolbar.style.display; toolbar.style.setProperty('display', 'none', 'important'); }
      if (sidebar) { this._savedSidebarDisplay = sidebar.style.display; sidebar.style.setProperty('display', 'none', 'important'); }
      if (panel) { this._savedAnimPanelDisplay = panel.style.display; panel.style.setProperty('display', 'none', 'important'); }
      if (mobileActions) { this._savedMobileActionsDisplay = mobileActions.style.display; mobileActions.style.setProperty('display', 'none', 'important'); }
    },

    _restoreUIAfterRecord() {
      const toolbar = document.querySelector('header.toolbar');
      const sidebar = document.getElementById('sidebar');
      const panel = this._panelEl;
      const mobileActions = document.getElementById('mobile-actions');
      if (toolbar) { toolbar.style.removeProperty('display'); toolbar.style.display = this._savedToolbarDisplay; }
      if (sidebar) { sidebar.style.removeProperty('display'); sidebar.style.display = this._savedSidebarDisplay; }
      if (panel) { panel.style.removeProperty('display'); panel.style.display = this._savedAnimPanelDisplay; }
      if (mobileActions) { mobileActions.style.removeProperty('display'); mobileActions.style.display = this._savedMobileActionsDisplay; }
    },

    _updateRecordBtn() {
      const btn = document.getElementById('anim-record');
      if (!btn) return;
      if (this._recording) {
        btn.classList.add('recording');
        btn.title = '停止录制并保存视频';
      } else {
        btn.classList.remove('recording');
        btn.title = '录制动画为视频';
      }
    },

    // ===== 设置弹窗（音乐配置 + 字幕开关 + TTS配置 内联） =====
    showSettingsDialog() {
      const old = document.getElementById('anim-settings-modal');
      if (old) old.remove();

      const settings = this._getSettings();
      const bgType = settings.bgMusic.type || 'none';
      const bgSrc = settings.bgMusic.src || '';
      const subtitleOn = settings.subtitle;
      const fullscreenOn = !!settings.fullscreen;

      const modal = document.createElement('div');
      modal.id = 'anim-settings-modal';
      modal.className = 'modal';
      modal.innerHTML = `
        <div class="modal-card anim-settings-card">
          <div class="modal-header">
            <h2><svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg> 动画设置</h2>
            <button class="modal-close" id="anim-settings-close" title="关闭"><svg class="ico" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
          </div>
          <div class="modal-body">
            <div class="config-section">
              <div class="config-section-title">背景音乐</div>
              <div class="config-row">
                <label>来源</label>
                <select id="set-bg-type">
                  <option value="none">无</option>
                  <option value="url">网络路径</option>
                  <option value="file">上传文件</option>
                </select>
              </div>
              <div class="config-row set-bg-url-row${bgType !== 'url' ? ' hidden' : ''}">
                <label>音频URL</label>
                <input type="text" id="set-bg-url" placeholder="输入音频URL（mp3/wav/...）" value="${escapeHtml(bgType === 'url' ? bgSrc : '')}" />
              </div>
              <div class="config-row set-bg-file-row${bgType !== 'file' ? ' hidden' : ''}">
                <label>音频文件</label>
                <input type="file" id="set-bg-file" accept="audio/*" />
                ${bgType === 'file' && bgSrc ? '<span class="set-file-name">已上传: ' + escapeHtml(bgSrc.split('/').pop()) + '</span>' : ''}
              </div>
            </div>
            <div class="config-section">
              <div class="config-section-title">字幕</div>
              <div class="config-row subtitle-row">
                <label class="config-toggle">
                  <input type="checkbox" id="set-subtitle" ${subtitleOn ? 'checked' : ''} />
                  <span>开启字幕</span>
                </label>
                <span class="subtitle-desc">播放时在底部显示解说文字</span>
              </div>
            </div>
            <div class="config-section">
              <div class="config-section-title">播放</div>
              <div class="config-row fullscreen-row">
                <label class="config-toggle">
                  <input type="checkbox" id="set-fullscreen" ${fullscreenOn ? 'checked' : ''} />
                  <span>全屏播放</span>
                </label>
                <span class="subtitle-desc">点击播放时进入浏览器全屏，隐藏工具栏与边栏</span>
              </div>
            </div>
            <div class="config-section">
              <div class="config-section-title">TTS 语音合成</div>
              <div class="config-row tts-provider-row">
                <label class="config-radio">
                  <input type="radio" name="tts-provider" value="none" id="tts-none" />
                  <span>不启用</span>
                </label>
                <label class="config-radio">
                  <input type="radio" name="tts-provider" value="volcano" id="tts-volcano" />
                  <span>火山引擎 TTS</span>
                </label>
                <label class="config-radio">
                  <input type="radio" name="tts-provider" value="tencent" id="tts-tencent" />
                  <span>腾讯云 TTS</span>
                </label>
                <label class="config-radio">
                  <input type="radio" name="tts-provider" value="aliyun" id="tts-aliyun" />
                  <span>阿里云 TTS</span>
                </label>
                <label class="config-radio">
                  <input type="radio" name="tts-provider" value="chat" id="tts-chat" />
                  <span>ChatTTS</span>
                </label>
              </div>
              <div class="tts-fields tts-volcano-fields hidden">
                <div class="config-row"><label>App ID</label><input type="text" id="cfg-volcano-appid" placeholder="火山引擎应用ID" /></div>
                <div class="config-row"><label>Access Token</label><input type="password" id="cfg-volcano-token" placeholder="访问令牌（留空不修改）" /></div>
                <div class="config-row"><label>发音人</label><input type="text" id="cfg-volcano-voice" placeholder="如 zh_female_qingxin" /></div>
                <div class="config-test-row">
                  <button id="tts-volcano-test" class="anim-btn-small" title="使用当前填写的配置发送一次测试请求">
                    <svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M9 12l2 2 4-4"/><circle cx="12" cy="12" r="9"/></svg>
                    <span>测试火山引擎 TTS</span>
                  </button>
                  <span id="tts-volcano-test-result" class="config-test-result"></span>
                </div>
              </div>
              <div class="tts-fields tts-tencent-fields hidden">
                <div class="config-row"><label>SecretId</label><input type="text" id="cfg-tencent-secretid" placeholder="腾讯云 API SecretId" /></div>
                <div class="config-row"><label>SecretKey</label><input type="password" id="cfg-tencent-secretkey" placeholder="腾讯云 API SecretKey（留空不修改）" /></div>
                <div class="config-row"><label>地域</label><input type="text" id="cfg-tencent-region" placeholder="默认 ap-guangzhou" /></div>
                <div class="config-row"><label>音色 ID</label><input type="text" id="cfg-tencent-voice" placeholder="VoiceType，默认 101001" /></div>
                <div class="config-test-row">
                  <button id="tts-tencent-test" class="anim-btn-small" title="使用当前填写的配置发送一次测试请求">
                    <svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M9 12l2 2 4-4"/><circle cx="12" cy="12" r="9"/></svg>
                    <span>测试腾讯云 TTS</span>
                  </button>
                  <span id="tts-tencent-test-result" class="config-test-result"></span>
                </div>
              </div>
              <div class="tts-fields tts-aliyun-fields hidden">
                <div class="config-row"><label>API Key</label><input type="password" id="cfg-aliyun-key" placeholder="DashScope API Key（留空不修改）" /></div>
                <div class="config-row"><label>模型</label><input type="text" id="cfg-aliyun-model" placeholder="默认 cosyvoice-v2" /></div>
                <div class="config-row"><label>音色</label><input type="text" id="cfg-aliyun-voice" placeholder="默认 longxiaochun" /></div>
                <div class="config-row"><label>API URL</label><input type="text" id="cfg-aliyun-url" placeholder="留空使用默认 DashScope 地址" /></div>
                <div class="config-test-row">
                  <button id="tts-aliyun-test" class="anim-btn-small" title="使用当前填写的配置发送一次测试请求">
                    <svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M9 12l2 2 4-4"/><circle cx="12" cy="12" r="9"/></svg>
                    <span>测试阿里云 TTS</span>
                  </button>
                  <span id="tts-aliyun-test-result" class="config-test-result"></span>
                </div>
              </div>
              <div class="tts-fields tts-chat-fields hidden">
                <div class="config-row"><label>API URL</label><input type="text" id="cfg-chat-url" placeholder="如 http://localhost:9880" /></div>
                <div class="config-row"><label>发音人</label><input type="text" id="cfg-chat-voice" placeholder="default" /></div>
                <div class="config-test-row">
                  <button id="tts-chat-test" class="anim-btn-small" title="使用当前填写的配置发送一次测试请求">
                    <svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M9 12l2 2 4-4"/><circle cx="12" cy="12" r="9"/></svg>
                    <span>测试 ChatTTS</span>
                  </button>
                  <span id="tts-chat-test-result" class="config-test-result"></span>
                </div>
              </div>
            </div>
          </div>
          <div class="modal-footer">
            <button id="anim-settings-save" class="btn-primary">保存设置</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);

      // 恢复背景音乐 select 状态
      const bgTypeSelect = document.getElementById('set-bg-type');
      if (bgTypeSelect) bgTypeSelect.value = bgType;

      // 背景音乐类型切换
      bgTypeSelect.onchange = () => {
        const val = bgTypeSelect.value;
        modal.querySelector('.set-bg-url-row').classList.toggle('hidden', val !== 'url');
        modal.querySelector('.set-bg-file-row').classList.toggle('hidden', val !== 'file');
      };

      // TTS provider 单选切换（互斥）
      const ttsRadios = modal.querySelectorAll('input[name="tts-provider"]');
      const ttsVolcanoFields = modal.querySelector('.tts-volcano-fields');
      const ttsTencentFields = modal.querySelector('.tts-tencent-fields');
      const ttsAliyunFields = modal.querySelector('.tts-aliyun-fields');
      const ttsChatFields = modal.querySelector('.tts-chat-fields');
      const updateTTSFields = () => {
        const checked = modal.querySelector('input[name="tts-provider"]:checked');
        const val = checked ? checked.value : 'none';
        ttsVolcanoFields.classList.toggle('hidden', val !== 'volcano');
        ttsTencentFields.classList.toggle('hidden', val !== 'tencent');
        ttsAliyunFields.classList.toggle('hidden', val !== 'aliyun');
        ttsChatFields.classList.toggle('hidden', val !== 'chat');
      };
      ttsRadios.forEach(radio => { radio.onchange = updateTTSFields; });

      // 异步加载 TTS 配置并填充表单
      this._loadTTSConfigIntoModal(modal);

      // 关闭
      document.getElementById('anim-settings-close').onclick = () => modal.remove();
      modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });

      // 保存设置
      document.getElementById('anim-settings-save').onclick = () => this._handleSaveSettings(modal);

      // 测试火山引擎 TTS 配置
      document.getElementById('tts-volcano-test').onclick = () => this._handleTTSTest(modal, 'volcano');
      // 测试腾讯云 TTS 配置
      document.getElementById('tts-tencent-test').onclick = () => this._handleTTSTest(modal, 'tencent');
      // 测试阿里云 TTS 配置
      document.getElementById('tts-aliyun-test').onclick = () => this._handleTTSTest(modal, 'aliyun');
      // 测试 ChatTTS 配置
      document.getElementById('tts-chat-test').onclick = () => this._handleTTSTest(modal, 'chat');
    },

    // 测试 TTS 配置：使用当前表单填写的值（不保存）发送一次测试请求
    _handleTTSTest(modal, provider) {
      const domIds = {
        volcano: ['tts-volcano-test-result', 'tts-volcano-test'],
        tencent: ['tts-tencent-test-result', 'tts-tencent-test'],
        aliyun: ['tts-aliyun-test-result', 'tts-aliyun-test'],
        chat: ['tts-chat-test-result', 'tts-chat-test'],
      };
      const [resultId, btnId] = domIds[provider] || domIds.chat;
      const resultEl = document.getElementById(resultId);
      const testBtn = document.getElementById(btnId);

      const data = { provider };
      if (provider === 'volcano') {
        data.app_id = (document.getElementById('cfg-volcano-appid') || {}).value || '';
        data.access_token = (document.getElementById('cfg-volcano-token') || {}).value || '';
        data.voice = (document.getElementById('cfg-volcano-voice') || {}).value || '';
      } else if (provider === 'tencent') {
        data.secret_id = (document.getElementById('cfg-tencent-secretid') || {}).value || '';
        data.secret_key = (document.getElementById('cfg-tencent-secretkey') || {}).value || '';
        data.region = (document.getElementById('cfg-tencent-region') || {}).value || '';
        data.voice = (document.getElementById('cfg-tencent-voice') || {}).value || '';
      } else if (provider === 'aliyun') {
        data.api_key = (document.getElementById('cfg-aliyun-key') || {}).value || '';
        data.model = (document.getElementById('cfg-aliyun-model') || {}).value || '';
        data.voice = (document.getElementById('cfg-aliyun-voice') || {}).value || '';
        data.api_url = (document.getElementById('cfg-aliyun-url') || {}).value || '';
      } else {
        data.api_url = (document.getElementById('cfg-chat-url') || {}).value || '';
        data.voice = (document.getElementById('cfg-chat-voice') || {}).value || '';
      }

      testBtn.classList.add('disabled');
      resultEl.className = 'config-test-result testing';
      resultEl.textContent = '测试中...';

      global.API.ttsTest(data).then((res) => {
        resultEl.className = 'config-test-result ' + (res.success ? 'success' : 'error');
        resultEl.textContent = res.message || (res.success ? '测试成功' : '测试失败');
        // 测试成功时自动播放生成的音频
        if (res.success && res.audio) {
          try {
            const fmt = res.format || 'mp3';
            const mime = fmt === 'wav' ? 'audio/wav' : (fmt === 'mp3' ? 'audio/mpeg' : 'audio/' + fmt);
            const audio = new Audio('data:' + mime + ';base64,' + res.audio);
            audio.play().catch(() => {});
          } catch (e) {}
          if (global.App && global.App.toast) global.App.toast('TTS 配置测试成功', 'success');
        }
      }).catch((e) => {
        resultEl.className = 'config-test-result error';
        resultEl.textContent = '测试失败：' + e.message;
      }).finally(() => {
        testBtn.classList.remove('disabled');
      });
    },

    // 将 TTS 配置 + 动画默认设置加载到设置弹窗中（不弹新窗）
    _loadTTSConfigIntoModal(modal) {
      global.API.getConfig().then((cfg) => {
        // 动画默认设置（背景音乐 + 字幕），覆盖表单初值并同步缓存
        const def = (cfg && cfg.anim_defaults) || {};
        const bg = def.bg_music || {};
        const bgType = bg.type || 'none';
        const bgSrc = bg.src || '';
        this._animSettings = {
          bgMusic: { type: bgType, src: bgSrc },
          subtitle: !!def.subtitle,
          fullscreen: !!def.fullscreen,
        };
        this._animSettingsLoaded = true;
        const bgTypeSelect = document.getElementById('set-bg-type');
        if (bgTypeSelect) {
          bgTypeSelect.value = bgType;
          modal.querySelector('.set-bg-url-row').classList.toggle('hidden', bgType !== 'url');
          modal.querySelector('.set-bg-file-row').classList.toggle('hidden', bgType !== 'file');
        }
        const bgUrlInput = document.getElementById('set-bg-url');
        if (bgUrlInput) bgUrlInput.value = bgType === 'url' ? bgSrc : '';
        const subtitleInput = document.getElementById('set-subtitle');
        if (subtitleInput) subtitleInput.checked = !!def.subtitle;
        const fullscreenInput = document.getElementById('set-fullscreen');
        if (fullscreenInput) fullscreenInput.checked = !!def.fullscreen;
        // 已上传文件名展示
        const fileRow = modal.querySelector('.set-bg-file-row');
        if (fileRow && bgType === 'file' && bgSrc) {
          const existing = fileRow.querySelector('.set-file-name');
          const nameHtml = '<span class="set-file-name">已上传: ' + escapeHtml(bgSrc.split('/').pop()) + '</span>';
          if (existing) existing.outerHTML = nameHtml;
          else fileRow.insertAdjacentHTML('beforeend', nameHtml);
        }

        // 互斥选中：火山引擎优先
        let provider = 'none';
        if (cfg.volcano_tts && cfg.volcano_tts.enabled) provider = 'volcano';
        else if (cfg.tencent_tts && cfg.tencent_tts.enabled) provider = 'tencent';
        else if (cfg.aliyun_tts && cfg.aliyun_tts.enabled) provider = 'aliyun';
        else if (cfg.chat_tts && cfg.chat_tts.enabled) provider = 'chat';
        const radio = modal.querySelector('input[name="tts-provider"][value="' + provider + '"]');
        if (radio) radio.checked = true;

        // 火山引擎字段
        const vtts = cfg.volcano_tts || {};
        const appidInput = document.getElementById('cfg-volcano-appid');
        const tokenInput = document.getElementById('cfg-volcano-token');
        const voiceInput = document.getElementById('cfg-volcano-voice');
        if (appidInput) appidInput.value = vtts.app_id || '';
        if (tokenInput) tokenInput.placeholder = vtts.access_token ? '已设置（******），留空不修改' : '输入访问令牌';
        if (voiceInput) voiceInput.value = vtts.voice || '';
        // 腾讯云字段
        const ttts = cfg.tencent_tts || {};
        const tSecretId = document.getElementById('cfg-tencent-secretid');
        const tSecretKey = document.getElementById('cfg-tencent-secretkey');
        const tRegion = document.getElementById('cfg-tencent-region');
        const tVoice = document.getElementById('cfg-tencent-voice');
        if (tSecretId) tSecretId.value = ttts.secret_id || '';
        if (tSecretKey) tSecretKey.placeholder = ttts.secret_key ? '已设置（******），留空不修改' : '腾讯云 API SecretKey';
        if (tRegion) tRegion.value = ttts.region || '';
        if (tVoice) tVoice.value = ttts.voice || '';
        // 阿里云字段
        const atts = cfg.aliyun_tts || {};
        const aKey = document.getElementById('cfg-aliyun-key');
        const aModel = document.getElementById('cfg-aliyun-model');
        const aVoice = document.getElementById('cfg-aliyun-voice');
        const aUrl = document.getElementById('cfg-aliyun-url');
        if (aKey) aKey.placeholder = atts.api_key ? '已设置（******），留空不修改' : 'DashScope API Key';
        if (aModel) aModel.value = atts.model || '';
        if (aVoice) aVoice.value = atts.voice || '';
        if (aUrl) aUrl.value = atts.api_url || '';
        // ChatTTS 字段
        const ctts = cfg.chat_tts || {};
        const urlInput = document.getElementById('cfg-chat-url');
        const chatVoiceInput = document.getElementById('cfg-chat-voice');
        if (urlInput) urlInput.value = ctts.api_url || '';
        if (chatVoiceInput) chatVoiceInput.value = ctts.voice || '';
        // 触发一次字段显隐
        const checked = modal.querySelector('input[name="tts-provider"]:checked');
        if (checked) checked.onchange();
      }).catch((e) => {
        if (global.App && global.App.toast) global.App.toast('加载配置失败: ' + e.message, 'error');
      });
    },

    async _handleSaveSettings(modal) {
      const bgType = document.getElementById('set-bg-type').value;
      const subtitle = document.getElementById('set-subtitle').checked;
      const fullscreen = document.getElementById('set-fullscreen').checked;
      let bgMusic = { type: bgType, src: '' };

      if (bgType === 'url') {
        const url = document.getElementById('set-bg-url').value.trim();
        if (!url) {
          if (global.App && global.App.toast) global.App.toast('请输入音频URL', 'error');
          return;
        }
        bgMusic.src = url;
      } else if (bgType === 'file') {
        bgMusic.src = this._animSettings.bgMusic.src || '';
        const fileInput = document.getElementById('set-bg-file');
        if (fileInput && fileInput.files && fileInput.files[0]) {
          this._uploadMusic(fileInput.files[0], (url) => {
            bgMusic.src = url;
            this._saveAllSettings(modal, bgMusic, subtitle, fullscreen);
          });
          return;
        }
        if (!bgMusic.src) {
          if (global.App && global.App.toast) global.App.toast('请选择音频文件', 'error');
          return;
        }
      }
      this._saveAllSettings(modal, bgMusic, subtitle, fullscreen);
    },

    // 统一保存动画设置 + TTS 配置（GET-merge-PUT，单次请求避免并发覆盖）
    async _saveAllSettings(modal, bgMusic, subtitle, fullscreen) {
      this._animSettings = { bgMusic, subtitle, fullscreen };
      const checked = modal.querySelector('input[name="tts-provider"]:checked');
      const provider = checked ? checked.value : 'none';

      try {
        const cfg = await global.API.getConfig();
        // 以当前后端配置为基准，仅覆盖本次表单修改的字段
        // access_token / api_key 若表单留空则用 ****** 占位，后端会跳过不修改
        const curVolcanoTTS = (cfg && cfg.volcano_tts) || {};
        const curChatTTS = (cfg && cfg.chat_tts) || {};
        const curTencentTTS = (cfg && cfg.tencent_tts) || {};
        const curAliyunTTS = (cfg && cfg.aliyun_tts) || {};
        const merged = Object.assign({}, cfg, {
          anim_defaults: {
            bg_music: { type: bgMusic.type, src: bgMusic.src || '' },
            subtitle: !!subtitle,
            fullscreen: !!fullscreen,
          },
          volcano_tts: {
            enabled: provider === 'volcano',
            app_id: (document.getElementById('cfg-volcano-appid') || {}).value || curVolcanoTTS.app_id || '',
            access_token: (document.getElementById('cfg-volcano-token') || {}).value || '******',
            voice: (document.getElementById('cfg-volcano-voice') || {}).value || curVolcanoTTS.voice || '',
            cluster: curVolcanoTTS.cluster || '',
          },
          chat_tts: {
            enabled: provider === 'chat',
            api_url: (document.getElementById('cfg-chat-url') || {}).value || curChatTTS.api_url || '',
            voice: (document.getElementById('cfg-chat-voice') || {}).value || curChatTTS.voice || '',
          },
          tencent_tts: {
            enabled: provider === 'tencent',
            secret_id: (document.getElementById('cfg-tencent-secretid') || {}).value || curTencentTTS.secret_id || '',
            secret_key: (document.getElementById('cfg-tencent-secretkey') || {}).value || '******',
            region: (document.getElementById('cfg-tencent-region') || {}).value || curTencentTTS.region || '',
            voice: (document.getElementById('cfg-tencent-voice') || {}).value || curTencentTTS.voice || '',
          },
          aliyun_tts: {
            enabled: provider === 'aliyun',
            api_key: (document.getElementById('cfg-aliyun-key') || {}).value || '******',
            model: (document.getElementById('cfg-aliyun-model') || {}).value || curAliyunTTS.model || '',
            voice: (document.getElementById('cfg-aliyun-voice') || {}).value || curAliyunTTS.voice || '',
            api_url: (document.getElementById('cfg-aliyun-url') || {}).value || curAliyunTTS.api_url || '',
          },
        });
        await global.API.updateConfig(merged);
        this._ttsCache.clear();
        if (global.App && global.App.toast) global.App.toast('设置已保存', 'success');
        modal.remove();
        this.render();
      } catch (e) {
        if (global.App && global.App.toast) global.App.toast('设置保存失败: ' + e.message, 'error');
      }
    },

    _uploadMusic(file, callback) {
      global.API.uploadMusic(file).then((res) => {
        callback(res.url);
      }).catch((e) => {
        if (global.App && global.App.toast) global.App.toast('上传失败: ' + e.message, 'error');
      });
    },

    // ===== 渲染面板 =====
    render() {
      const panel = this._panelEl || document.getElementById('anim-panel');
      if (!panel) return;
      this._panelEl = panel;

      const listHtml = this.snapshots.map((s, i) => {
        const hasNar = s.narration && s.narration.trim();
        return `
        <div class="anim-item" data-idx="${i}">
          <div class="anim-item-head">
            <span class="anim-item-name" title="点击应用此快照">${escapeHtml(s.name)}</span>
            <div class="anim-item-actions">
              <button class="anim-narration-btn ${hasNar ? 'has-narration' : ''}" title="编辑解说文字" data-idx="${i}">
                <svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>
              </button>
              <button class="anim-del" title="删除" data-idx="${i}"><svg class="ico ico-sm" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>
            </div>
          </div>
          <div class="anim-item-meta">
            <span class="anim-narration-tag ${hasNar ? '' : 'hidden'}" title="${escapeHtml(s.narration || '')}">解说: ${escapeHtml((s.narration || '').slice(0, 20))}${(s.narration || '').length > 20 ? '...' : ''}</span>
            <div class="anim-item-delay">
              <label>延时</label>
              <input type="number" class="anim-delay-input" data-idx="${i}" value="${s.delay}" min="100" step="100" /> ms
            </div>
          </div>
        </div>
      `;}).join('');

      const empty = !this.snapshots.length
        ? '<div class="anim-empty">暂无快照，点击上方"添加快照"按钮捕获当前状态</div>'
        : '';

      panel.innerHTML = `
        <div class="anim-panel-header">
          <h3><svg class="ico ico-sm" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"/></svg> 动画</h3>
        </div>
        <div class="anim-controls">
          <button id="anim-add" class="anim-btn" title="添加快照（捕获当前选中/展开/位置）"><svg class="ico ico-sm" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span>添加快照</span></button>
        </div>
        <div class="anim-play-controls">
          <button id="anim-play" class="anim-btn-circle" title="播放"><svg class="ico" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"/></svg></button>
          <button id="anim-pause" class="anim-btn-circle" title="暂停"><svg class="ico" viewBox="0 0 24 24"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg></button>
          <button id="anim-stop" class="anim-btn-circle" title="停止"><svg class="ico" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="1"/></svg></button>
          <button id="anim-settings" class="anim-btn-circle" title="设置"><svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></button>
          <button id="anim-record" class="anim-btn-circle" title="录制动画为视频"><svg class="ico" viewBox="0 0 24 24"><path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg></button>
        </div>
        <div class="anim-list">${empty}${listHtml}</div>
      `;

      this._bindPanelEvents();
      this._highlightCurrent();
      this._updatePlayState();
    },

    _bindPanelEvents() {
      const panel = this._panelEl;
      if (!panel) return;

      const add = document.getElementById('anim-add');
      if (add) add.onclick = () => this.captureSnapshot();

      const play = document.getElementById('anim-play');
      if (play) play.onclick = () => this.play();

      const pause = document.getElementById('anim-pause');
      if (pause) pause.onclick = () => this.pause();

      const stop = document.getElementById('anim-stop');
      if (stop) stop.onclick = () => this.stop();

      const settings = document.getElementById('anim-settings');
      if (settings) settings.onclick = () => this.showSettingsDialog();

      const record = document.getElementById('anim-record');
      if (record) record.onclick = () => this.toggleRecord();

      // 快照项点击应用
      panel.querySelectorAll('.anim-item-name').forEach(el => {
        el.onclick = () => {
          const idx = parseInt(el.closest('.anim-item').dataset.idx, 10);
          this.jumpTo(idx);
        };
      });

      // 解说按钮
      panel.querySelectorAll('.anim-narration-btn').forEach(el => {
        el.onclick = (e) => {
          e.stopPropagation();
          const idx = parseInt(el.dataset.idx, 10);
          this.editNarration(idx);
        };
      });

      // 删除按钮
      panel.querySelectorAll('.anim-del').forEach(el => {
        el.onclick = (e) => {
          e.stopPropagation();
          const idx = parseInt(el.dataset.idx, 10);
          this.removeSnapshot(idx);
        };
      });

      // 延迟输入
      panel.querySelectorAll('.anim-delay-input').forEach(el => {
        el.onchange = () => {
          const idx = parseInt(el.dataset.idx, 10);
          this.updateDelay(idx, el.value);
        };
        el.onclick = (e) => e.stopPropagation();
      });
    },
  };

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function rid(n) {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let s = '';
    for (let i = 0; i < n; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }

  global.AnimationPanel = AnimationPanel;
})(window);
