// ai.js - AI 助手：生成导图 / 生成动画 / LLM 配置
(function (global) {
  'use strict';

  const AIAssistant = {
    _modal: null,
    _mode: 'mindmap',   // mindmap | animation
    _sending: false,

    show() {
      const old = document.getElementById('ai-modal');
      if (old) old.remove();

      const modal = document.createElement('div');
      modal.id = 'ai-modal';
      modal.className = 'modal';
      modal.innerHTML = `
        <div class="modal-card ai-card">
          <div class="modal-header">
            <h2><svg class="ico" viewBox="0 0 24 24"><path d="M12 2a3 3 0 0 1 3 3v1h1a3 3 0 0 1 3 3v1h1a2 2 0 0 1 2 2v3a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5v-3a2 2 0 0 1 2-2h1V9a3 3 0 0 1 3-3h1V5a3 3 0 0 1 1-3z"/><circle cx="9.5" cy="13" r="1"/><circle cx="14.5" cy="13" r="1"/></svg> AI 助手</h2>
            <button class="modal-close" id="ai-close" title="关闭"><svg class="ico" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
          </div>
          <div class="ai-body">
            <div class="ai-toolbar">
              <div class="ai-mode-group">
                <label class="ai-mode-label">生成类型</label>
                <label class="config-radio">
                  <input type="radio" name="ai-mode" value="mindmap" checked />
                  <span>生成导图</span>
                </label>
                <label class="config-radio">
                  <input type="radio" name="ai-mode" value="animation" />
                  <span>生成动画</span>
                </label>
              </div>
              <button id="ai-settings-btn" class="anim-btn-small" title="配置大模型接口">
                <svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
                <span>设置</span>
              </button>
            </div>
            <div class="ai-hint" id="ai-hint">输入主题描述，AI 将自动生成思维导图结构</div>
            <div class="ai-chat" id="ai-chat">
              <div class="ai-msg ai-msg-bot">
                <div class="ai-msg-content">你好！我是 AI 助手。选择"生成导图"可输入主题自动创建思维导图；选择"生成动画"可基于当前脑图生成动画快照序列。点击右上角"设置"配置大模型接口。</div>
              </div>
            </div>
            <div class="ai-input-area">
              <textarea id="ai-input" class="ai-input" placeholder="输入描述，如：项目管理流程的脑图..." rows="2"></textarea>
              <button id="ai-send" class="btn-primary ai-send-btn" title="发送（Enter 发送，Shift+Enter 换行）">
                <svg class="ico ico-sm" viewBox="0 0 24 24"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
              </button>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
      this._modal = modal;

      // 模式切换
      modal.querySelectorAll('input[name="ai-mode"]').forEach(r => {
        r.onchange = () => {
          this._mode = r.value;
          const hint = document.getElementById('ai-hint');
          if (this._mode === 'mindmap') {
            hint.textContent = '输入主题描述，AI 将自动生成思维导图结构';
          } else {
            hint.textContent = '输入动画需求，AI 将基于当前脑图生成动画快照序列';
          }
        };
      });

      // 设置按钮
      document.getElementById('ai-settings-btn').onclick = () => this.showSettingsDialog();

      // 关闭
      document.getElementById('ai-close').onclick = () => modal.remove();
      modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });

      // 输入框：Enter 发送，Shift+Enter 换行
      const input = document.getElementById('ai-input');
      input.onkeydown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          this.send();
        }
      };

      document.getElementById('ai-send').onclick = () => this.send();
      input.focus();
    },

    // 发送请求
    async send() {
      if (this._sending) return;
      const input = document.getElementById('ai-input');
      const prompt = input.value.trim();
      if (!prompt) return;

      this._sending = true;
      const sendBtn = document.getElementById('ai-send');
      sendBtn.classList.add('disabled');

      // 显示用户消息
      this._addMessage('user', prompt);
      input.value = '';

      // 动画模式需要传递当前脑图上下文（仅结构信息，剔除 snapshots 等无关数据以减少 token 加速生成）
      let context = '';
      if (this._mode === 'animation' && global.App && global.App.map) {
        context = JSON.stringify(this._extractStructure(global.App.map.root));
      }

      // 显示等待消息
      const loadingEl = this._addMessage('bot', '<span class="ai-loading">思考中...</span>');

      try {
        const res = await global.API.aiChat(prompt, this._mode, context);
        loadingEl.querySelector('.ai-msg-content').textContent = this._formatResponse(res.content);

        // 尝试应用生成结果
        this._applyResult(res.content, res.mode);
      } catch (e) {
        loadingEl.querySelector('.ai-msg-content').innerHTML =
          '<span class="ai-error">请求失败：' + this._escape(e.message) + '</span>';
      } finally {
        this._sending = false;
        sendBtn.classList.remove('disabled');
        // 滚动到底部
        const chat = document.getElementById('ai-chat');
        chat.scrollTop = chat.scrollHeight;
      }
    },

    // 应用 AI 生成的结果
    _applyResult(content, mode) {
      try {
        const data = JSON.parse(content);
        if (mode === 'mindmap') {
          // 应用导图
          if (global.App && global.App.map) {
            global.App.map.setData(data);
            global.App.currentId = null;
            if (data.theme) global.App.map.theme = data.theme;
            global.App.map.render();
            if (data.topic) document.getElementById('map-title').value = data.topic;
            global.App.setBackground(data.bg || 'light');
            setTimeout(() => global.App.map.fit(), 50);
            global.App.dirty = true;
            if (global.AnimationPanel) global.AnimationPanel.reset(global.App.map);
            this._addMessage('bot', '✓ 已生成思维导图并应用到画布，可点击"保存"按钮保存。');
          }
        } else if (mode === 'animation') {
          // 应用动画快照
          if (global.AnimationPanel && Array.isArray(data)) {
            // 补全快照 id
            const snaps = data.map((s, i) => Object.assign({
              id: 'snap_' + rid(8),
              name: s.name || ('快照 ' + (i + 1)),
              delay: s.delay || 5000,
              narration: s.narration || '',
              state: s.state || { selectedId: null, collapsed: {}, positions: {}, view: { scale: 1, tx: 0, ty: 0 } },
            }, s));
            // 兜底：检测最后一个快照是否为总结快照（全部展开+选中根节点），若否则自动补充
            // 防止 LLM 因 token 限制或未遵循提示词而漏掉总结快照
            const rootId = global.App.map.root && global.App.map.root.id;
            const rootTopic = (global.App.map.root && global.App.map.root.topic) || '主题';
            const isSummarySnap = (s) => {
              if (!s || !s.state) return false;
              const collapsed = s.state.collapsed || {};
              return Object.keys(collapsed).length === 0 && s.state.selectedId === rootId;
            };
            if (!snaps.length || !isSummarySnap(snaps[snaps.length - 1])) {
              snaps.push({
                id: 'snap_' + rid(8),
                name: '总结',
                delay: 6000,
                narration: '以上就是对《' + rootTopic + '》的完整介绍，涵盖了各个主要方面。通过逐级展开的方式，我们清晰地看到了整体结构与每一部分的核心内容。希望这份导图能帮助你更好地理解和把握全貌。',
                state: {
                  selectedId: rootId,
                  collapsed: {},
                  positions: {},
                  view: { scale: 0.6, tx: 0, ty: 0 },
                },
              });
            }
            global.AnimationPanel.snapshots = snaps;
            if (global.App.map.root) global.App.map.root.snapshots = snaps;
            global.AnimationPanel.render();
            this._addMessage('bot', '✓ 已生成 ' + snaps.length + ' 个动画快照，可在动画面板查看和播放。');
          }
        }
      } catch (e) {
        // JSON 解析失败，仅展示内容不应用
        this._addMessage('bot', '生成结果无法自动应用（JSON 解析失败），请检查 AI 配置或重试。');
      }
    },

    _addMessage(role, html) {
      const chat = document.getElementById('ai-chat');
      const div = document.createElement('div');
      div.className = 'ai-msg ai-msg-' + role;
      div.innerHTML = '<div class="ai-msg-content">' + html + '</div>';
      chat.appendChild(div);
      chat.scrollTop = chat.scrollHeight;
      return div;
    },

    _formatResponse(s) {
      // 如果是 JSON 则美化展示摘要
      try {
        const data = JSON.parse(s);
        if (Array.isArray(data)) {
          return '生成了 ' + data.length + ' 个动画快照';
        }
        return '生成了思维导图：' + (data.topic || '未命名');
      } catch (e) {
        return s;
      }
    },

    // 从脑图节点树中提取核心结构信息，剔除 snapshots/animSettings/collapsed/fx/fy 等无关字段
    // 以减少传给 LLM 的 context 数据量，加速生成
    _extractStructure(node) {
      if (!node) return null;
      const struct = { id: node.id, topic: node.topic };
      if (node.direction) struct.direction = node.direction;
      if (node.children && node.children.length) {
        struct.children = node.children.map(c => this._extractStructure(c));
      }
      return struct;
    },

    _escape(s) {
      return String(s || '').replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      }[c]));
    },

    // ===== 大模型配置弹窗 =====
    showSettingsDialog() {
      const old = document.getElementById('ai-settings-modal');
      if (old) old.remove();

      const modal = document.createElement('div');
      modal.id = 'ai-settings-modal';
      modal.className = 'modal';
      modal.innerHTML = `
        <div class="modal-card tts-config-card">
          <div class="modal-header">
            <h2><svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg> 大模型配置</h2>
            <button class="modal-close" id="ai-settings-close" title="关闭"><svg class="ico" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
          </div>
          <div class="modal-body">
            <div class="config-section">
              <div class="config-row tts-provider-row">
                <label class="config-radio">
                  <input type="radio" name="llm-provider" value="none" id="llm-none" />
                  <span>不启用</span>
                </label>
                <label class="config-radio">
                  <input type="radio" name="llm-provider" value="volcano" id="llm-volcano" />
                  <span>火山引擎方舟</span>
                </label>
                <label class="config-radio">
                  <input type="radio" name="llm-provider" value="hunyuan" id="llm-hunyuan" />
                  <span>腾讯云混元</span>
                </label>
                <label class="config-radio">
                  <input type="radio" name="llm-provider" value="qwen" id="llm-qwen" />
                  <span>阿里云百炼</span>
                </label>
                <label class="config-radio">
                  <input type="radio" name="llm-provider" value="openai" id="llm-openai" />
                  <span>OpenAI 通用接口</span>
                </label>
              </div>
              <div class="tts-fields llm-volcano-fields hidden">
                <div class="config-row"><label>API Key</label><input type="password" id="cfg-llm-volcano-key" placeholder="输入 API Key（留空不修改）" /></div>
                <div class="config-row"><label>模型 ID</label><input type="text" id="cfg-llm-volcano-model" placeholder="如 doubao-pro-32k" /></div>
                <div class="config-row"><label>API URL</label><input type="text" id="cfg-llm-volcano-url" placeholder="留空使用默认 https://ark.cn-beijing.volces.com/api/v3" /></div>
              </div>
              <div class="tts-fields llm-hunyuan-fields hidden">
                <div class="config-row"><label>API Key</label><input type="password" id="cfg-llm-hunyuan-key" placeholder="腾讯云混元 API Key（留空不修改）" /></div>
                <div class="config-row"><label>模型 ID</label><input type="text" id="cfg-llm-hunyuan-model" placeholder="如 hunyuan-turbos-latest" /></div>
                <div class="config-row"><label>API URL</label><input type="text" id="cfg-llm-hunyuan-url" placeholder="留空使用默认 https://api.hunyuan.cloud.tencent.com/v1" /></div>
              </div>
              <div class="tts-fields llm-qwen-fields hidden">
                <div class="config-row"><label>API Key</label><input type="password" id="cfg-llm-qwen-key" placeholder="DashScope API Key（留空不修改）" /></div>
                <div class="config-row"><label>模型 ID</label><input type="text" id="cfg-llm-qwen-model" placeholder="如 qwen-plus" /></div>
                <div class="config-row"><label>API URL</label><input type="text" id="cfg-llm-qwen-url" placeholder="留空使用默认 https://dashscope.aliyuncs.com/compatible-mode/v1" /></div>
              </div>
              <div class="tts-fields llm-openai-fields hidden">
                <div class="config-row"><label>API Key</label><input type="password" id="cfg-llm-openai-key" placeholder="API Key（留空不修改）" /></div>
                <div class="config-row"><label>模型 ID</label><input type="text" id="cfg-llm-openai-model" placeholder="如 gpt-4o-mini" /></div>
                <div class="config-row"><label>API URL</label><input type="text" id="cfg-llm-openai-url" placeholder="如 https://api.openai.com/v1" /></div>
              </div>
            </div>
            <div class="config-tip">各服务商均使用 OpenAI 兼容的 chat/completions 接口；选中的服务商作为 AI 助手当前使用的大模型。</div>
            <div class="config-test-row">
              <button id="ai-settings-test" class="anim-btn-small" title="使用当前填写的配置发送一次测试请求">
                <svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M9 12l2 2 4-4"/><circle cx="12" cy="12" r="9"/></svg>
                <span>测试配置</span>
              </button>
              <span id="ai-test-result" class="config-test-result"></span>
            </div>
          </div>
          <div class="modal-footer">
            <button id="ai-settings-save" class="btn-primary">保存配置</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);

      // 各服务商配置字段映射
      const LLM_PROVIDERS = [
        { id: 'volcano', key: 'volcano_llm' },
        { id: 'hunyuan', key: 'hunyuan_llm' },
        { id: 'qwen', key: 'qwen_llm' },
        { id: 'openai', key: 'openai_llm' },
      ];
      const llmFieldEls = (pid) => ({
        key: document.getElementById('cfg-llm-' + pid + '-key'),
        model: document.getElementById('cfg-llm-' + pid + '-model'),
        url: document.getElementById('cfg-llm-' + pid + '-url'),
      });
      const updateLLMFields = () => {
        const checked = modal.querySelector('input[name="llm-provider"]:checked');
        const val = checked ? checked.value : 'none';
        LLM_PROVIDERS.forEach(p => {
          modal.querySelector('.llm-' + p.id + '-fields').classList.toggle('hidden', val !== p.id);
        });
      };
      modal.querySelectorAll('input[name="llm-provider"]').forEach(r => { r.onchange = updateLLMFields; });

      // 加载当前配置
      global.API.getConfig().then((cfg) => {
        let active = 'none';
        LLM_PROVIDERS.forEach(p => {
          const c = (cfg && cfg[p.key]) || {};
          const els = llmFieldEls(p.id);
          if (els.key) {
            els.key.value = '';
            els.key.placeholder = c.api_key ? '已设置（******），留空不修改' : els.key.placeholder;
          }
          if (els.model) els.model.value = c.model || '';
          if (els.url) els.url.value = c.api_url || '';
          if (active === 'none' && c.enabled) active = p.id;
        });
        const radio = modal.querySelector('input[name="llm-provider"][value="' + active + '"]');
        if (radio) radio.checked = true;
        updateLLMFields();
      }).catch((e) => {
        if (global.App && global.App.toast) global.App.toast('加载配置失败: ' + e.message, 'error');
      });

      document.getElementById('ai-settings-close').onclick = () => modal.remove();
      modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });

      document.getElementById('ai-settings-save').onclick = async () => {
        try {
          // GET-merge-PUT：以后端当前配置为基准，仅覆盖 LLM 表单字段
          // 避免部分 PUT 把 TTS/AnimDefaults 等其他配置清空
          const cfg = await global.API.getConfig();
          const checked = modal.querySelector('input[name="llm-provider"]:checked');
          const provider = checked ? checked.value : 'none';
          const merged = Object.assign({}, cfg);
          LLM_PROVIDERS.forEach(p => {
            const cur = (cfg && cfg[p.key]) || {};
            const els = llmFieldEls(p.id);
            merged[p.key] = {
              enabled: provider === p.id,
              api_key: (els.key && els.key.value) || '******',
              model: (els.model && els.model.value) || cur.model || '',
              api_url: (els.url && els.url.value) || cur.api_url || '',
            };
          });
          await global.API.updateConfig(merged);
          if (global.App && global.App.toast) global.App.toast('大模型配置已保存', 'success');
          modal.remove();
        } catch (e) {
          if (global.App && global.App.toast) global.App.toast(e.message, 'error');
        }
      };

      // 测试配置：使用当前表单填写的值（不保存）发送一次测试请求
      document.getElementById('ai-settings-test').onclick = async () => {
        const resultEl = document.getElementById('ai-test-result');
        const testBtn = document.getElementById('ai-settings-test');
        const checked = modal.querySelector('input[name="llm-provider"]:checked');
        const provider = checked ? checked.value : 'none';
        if (provider === 'none') {
          resultEl.className = 'config-test-result error';
          resultEl.textContent = '请先选择一个大模型服务商';
          return;
        }
        const els = llmFieldEls(provider);
        const data = {
          provider,
          api_key: (els.key && els.key.value) || '',
          model: (els.model && els.model.value) || '',
          api_url: (els.url && els.url.value) || '',
        };
        testBtn.classList.add('disabled');
        resultEl.className = 'config-test-result testing';
        resultEl.textContent = '测试中...';
        try {
          const res = await global.API.aiTest(data);
          resultEl.className = 'config-test-result ' + (res.success ? 'success' : 'error');
          resultEl.textContent = res.message || (res.success ? '测试成功' : '测试失败');
          if (res.success && global.App && global.App.toast) {
            global.App.toast('大模型配置测试成功', 'success');
          }
        } catch (e) {
          resultEl.className = 'config-test-result error';
          resultEl.textContent = '测试失败：' + e.message;
        } finally {
          testBtn.classList.remove('disabled');
        }
      };
    },
  };

  function rid(n) {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let s = '';
    for (let i = 0; i < n; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }

  global.AIAssistant = AIAssistant;
})(window);
