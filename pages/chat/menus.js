        // 载入本地存储配置
        // 切换人格弹窗 Tab 页
        function switchPersonaTab(tabName) {
            const btnPrompt = document.getElementById('tab-btn-prompt');
            const btnParams = document.getElementById('tab-btn-params');
            const tabPrompt = document.getElementById('persona-tab-prompt');
            const tabParams = document.getElementById('persona-tab-params');

            if (tabName === 'prompt') {
                btnPrompt.className = "flex-1 pb-2 border-b-2 border-stone-800 text-stone-800 text-center transition-all";
                btnParams.className = "flex-1 pb-2 border-b-2 border-transparent text-stone-400 hover:text-stone-600 text-center transition-all";
                tabPrompt.classList.remove('hidden');
                tabParams.classList.add('hidden');
            } else {
                btnPrompt.className = "flex-1 pb-2 border-b-2 border-transparent text-stone-400 hover:text-stone-600 text-center transition-all";
                btnParams.className = "flex-1 pb-2 border-b-2 border-stone-800 text-stone-800 text-center transition-all";
                tabPrompt.classList.add('hidden');
                tabParams.classList.remove('hidden');
            }
        }

        // 人格参数数值实时更新
        function updateParamDisplay(type, val) {
            if (type === 'temp') {
                document.getElementById('val-temp').textContent = parseFloat(val).toFixed(1);
            } else if (type === 'topp') {
                document.getElementById('val-topp').textContent = parseFloat(val).toFixed(2);
            }
        }

        // 同步人格弹窗中的模型输入
        function syncPersonaModelToConfig(val) {
            currentConfig.model = val.trim();
            updateModelDisplay();
        }

        // 同步人格弹窗中的模型下拉框选择
        function syncPersonaModelSelectToConfig(val) {
            if (!val) return;
            const inp = document.getElementById('persona-input-model');
            if (inp) {
                inp.value = val;
                inp.setAttribute('value', val);
            }
            currentConfig.model = val;
            updateModelDisplay();
        }

        function loadSettings() {
            const saved = localStorage.getItem('phone_config');
            if (saved) {
                try {
                    currentConfig = JSON.parse(saved);
                } catch (e) {
                    console.error('加载配置失败', e);
                }
            }
            // 初始化新增生成参数默认值
            if (currentConfig.temperature === undefined) currentConfig.temperature = 0.7;
            if (currentConfig.topP === undefined) currentConfig.topP = 0.9;
            if (currentConfig.maxTokens === undefined) currentConfig.maxTokens = '';
            if (currentConfig.reasoningBudget === undefined) currentConfig.reasoningBudget = '';
            if (currentConfig.streamMode === undefined) currentConfig.streamMode = true;
            if (currentConfig.autoSummaryThreshold === undefined) currentConfig.autoSummaryThreshold = 0;
            if (currentConfig.autoSummaryType === undefined) currentConfig.autoSummaryType = 'new_session';

            document.getElementById('input-api-key').value = currentConfig.apiKey || '';
            const savedModel = (currentConfig.model || '').trim();
            const modelEl = document.getElementById('input-model');
            if (modelEl) modelEl.removeAttribute('data-polaris-persist-bound');
            document.getElementById('input-model').value = savedModel;
            updateGatewaySessionDisplay();

            // 同步加载到人格设置面板 UI
            document.getElementById('input-temp').value = currentConfig.temperature;
            document.getElementById('val-temp').textContent = currentConfig.temperature;
            document.getElementById('input-topp').value = currentConfig.topP;
            document.getElementById('val-topp').textContent = currentConfig.topP;
            document.getElementById('input-msg-threshold').value = currentConfig.autoSummaryThreshold || '';
            document.getElementById('select-summary-type').value = currentConfig.autoSummaryType;
            document.getElementById('input-max-tokens').value = currentConfig.maxTokens;
            document.getElementById('input-thinking-budget').value = currentConfig.reasoningBudget;
            document.getElementById('input-stream-mode').checked = currentConfig.streamMode !== false;
            
            const personaInpModel = document.getElementById('persona-input-model');
            if (personaInpModel) {
                personaInpModel.value = savedModel;
            }
            // 载入表情包库：先摆本地有的，服务端那份（为准）异步拉回来再换
            initStickerLibrary();
            updateModelDisplay();
            updateDebugInfo('loadSettings');
        }

        // 保存配置
        function saveSettings() {
            updateDebugInfo('saveSettings前');
            currentConfig.apiKey = document.getElementById('input-api-key').value.trim();
            // 模型优先取下拉框的值（输入框可能被预览环境重置为空）
            const selModel = document.getElementById('select-model');
            const inpModel = document.getElementById('input-model');
            currentConfig.model = (selModel && selModel.value) ? selModel.value : (inpModel ? inpModel.value.trim() : '');

            try {
                localStorage.setItem('phone_config', JSON.stringify(currentConfig));
            } catch (e) {
                console.error('保存配置到本地存储失败(环境可能限制):', e);
            }
            alert('配置已成功保存！');
            switchView('more');
        }

        // 更新模型显示条（用普通文本显示，不受输入框渲染机制影响）
        function updateModelDisplay() {
            const display = document.getElementById('model-display');
            if (!display) return;
            const select = document.getElementById('select-model');
            const input = document.getElementById('input-model');
            const model = (select && select.value) ? select.value : (input && input.value ? input.value : '');
            display.textContent = model ? `当前模型：${model}` : '当前模型：（未选择）';
        }

        // 调试辅助（保留空实现，兼容历史调用点）
        function debugDumpInputs() {}
        function updateDebugInfo(tag) {}

        // 下拉选择模型时的同步与保存逻辑
        function selectModelChanged(val) {
            if (!val) return;
            let el = null;
            try {
                el = document.getElementById('input-model');
                // 解除预览环境的持久化绑定，防止它重置 value
                if (el) el.removeAttribute('data-polaris-persist-bound');
                el.value = val;
                el.setAttribute('value', val); // 双写 attribute，防止渲染层回退
                currentConfig.model = val;
                localStorage.setItem('phone_config', JSON.stringify(currentConfig));
            } catch (e) {
                console.error('同步模型配置失败(可能本地存储不可用):', e);
                if (el) {
                    el.removeAttribute('data-polaris-persist-bound');
                    el.value = val;
                    el.setAttribute('value', val);
                }
                currentConfig.model = val;
            }
            updateModelDisplay();
        }

        // 拉取模型列表后，同步模型输入框：
        // 若当前填写的模型不在列表里（例如默认模型不在该 API 的列表里），自动替换为列表第一个有效模型
        function syncModelInput(models) {
            if (!Array.isArray(models) || models.length === 0) return;
            const input = document.getElementById('input-model');
            const current = (input.value || '').trim();
            updateDebugInfo('syncModelInput');
            if (current && models.includes(current)) return; // 当前模型有效，保持不变
            // 找第一个非空字符串作为兜底模型，防止列表里混入空项
            const fallback = models.find(m => typeof m === 'string' && m.trim());
            if (!fallback) return;
            console.log('[助手] 同步模型:', JSON.stringify(current), '->', JSON.stringify(fallback));
            input.removeAttribute('data-polaris-persist-bound'); // 解除预览环境的持久化绑定
            input.value = fallback;
            input.setAttribute('value', fallback); // 双写 attribute，防止渲染层回退
            currentConfig.model = fallback;
            try {
                localStorage.setItem('phone_config', JSON.stringify(currentConfig));
            } catch (e) { /* 本地存储不可用时忽略 */ }
            updateModelDisplay();
        }

        // 发请求前，把设置页输入框里的最新值同步进 currentConfig（无需先点“保存并应用”）
        function syncConfigFromInputs() {
            const keyInput = document.getElementById('input-api-key');
            const modelInput = document.getElementById('input-model');
            const select = document.getElementById('select-model');
            if (keyInput && keyInput.value.trim()) currentConfig.apiKey = keyInput.value.trim();
            // 模型优先取下拉框的值（下拉框的值不受预览环境输入框渲染问题影响）
            if (select && select.value) currentConfig.model = select.value;
            else if (modelInput && modelInput.value.trim()) currentConfig.model = modelInput.value.trim();
        }

        // 任务 3：saveChatTree / loadSessionMessages 都删了。
        // 历史只从 GET /api/sessions/{id}/messages 拉；浏览器里原来那几份
        // （chat_messages_* / chat_tree_* / chat_leaf_*）不再读也不再写，原地留着不删——
        // 保留浏览器本地历史键，不主动清理用户数据。

        // 「重置当前会话」：网关上没有「清空这一条」的接口（只有删整条），
        // 所以这里改成「另开一条新的」——旧的原样留在网关上，不再假装清空。
        async function resetChatTree() {
            if (!confirm("网关上没有清空单条会话的接口。要另开一条新的吗？\n（旧的对话原样留在网关上，不会丢）")) return;
            await openNewGatewaySession('');
        }

        // 应用人格快捷预设
        function applyPersonaPreset(type) {
            const input = document.getElementById('system-prompt-input');
            if (type === 'default') {
                input.value = "你是一位温和、沉稳、乐于倾听的 AI 助手。先理解对方的想法，再清晰、克制地给出回应与建议。";
            }
        }

        // 保存人格系统提示词
        function savePersonaPrompt() {
            // 任务 8：提示词框已停用，不再写 systemPrompt / system_prompt_v1。
            // val 只留给下面顶部标题的兜底判断用。
            const val = document.getElementById('system-prompt-input').value.trim();
            
            // 保存生成参数与模型设置
            currentConfig.temperature = parseFloat(document.getElementById('input-temp').value);
            currentConfig.topP = parseFloat(document.getElementById('input-topp').value);
            currentConfig.autoSummaryThreshold = parseInt(document.getElementById('input-msg-threshold').value) || 0;
            currentConfig.autoSummaryType = document.getElementById('select-summary-type').value;
            currentConfig.maxTokens = document.getElementById('input-max-tokens').value.trim() ? parseInt(document.getElementById('input-max-tokens').value) : '';
            currentConfig.reasoningBudget = document.getElementById('input-thinking-budget').value.trim() ? parseInt(document.getElementById('input-thinking-budget').value) : '';
            currentConfig.streamMode = document.getElementById('input-stream-mode').checked;

            // 同步模型设置
            const personaInpModel = document.getElementById('persona-input-model');
            const personaSelModel = document.getElementById('persona-select-model');
            const selectedModel = (personaSelModel && !personaSelModel.classList.contains('hidden') && personaSelModel.value) 
                ? personaSelModel.value 
                : (personaInpModel ? personaInpModel.value.trim() : '');
            
            if (selectedModel) {
                currentConfig.model = selectedModel;
                // 同步至系统设置输入框
                const sysInpModel = document.getElementById('input-model');
                if (sysInpModel) {
                    sysInpModel.removeAttribute('data-polaris-persist-bound');
                    sysInpModel.value = selectedModel;
                    sysInpModel.setAttribute('value', selectedModel);
                }
                const sysSelModel = document.getElementById('select-model');
                if (sysSelModel) sysSelModel.value = selectedModel;
            }

            try {
                localStorage.setItem('phone_config', JSON.stringify(currentConfig));
            } catch (e) {
                console.error('保存人格生成参数失败:', e);
            }
            
            // 顶栏标题跟着当前会话走（任务 9 第一半），别在这儿写死成「助手」
            updateChatTitle();

            alert('人格设置与生成参数已成功保存！');
            closeMenuModal();
        }

        // ╔══ 块：R3 · 主房间 · 右上角菜单与会话管理 ═════════════════════════════════════════
        // ║ 管什么：顶栏 ⋮ 菜单、「人格与提示词」「历史与会话」两个弹窗、会话列表（显示名 / 改名 / 删）、
        // ║         「这条会话网关上没有」那张卡片。
        // ║ 入口：顶栏 ⋮ → toggleTopMenu / openMenuModal('persona'|'history')。
        // ║ 依赖：公共件 P0 图标；R4 网关（会话列表 / 切会话）。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        // --- 右上角菜单、提示词设定与多会话管理逻辑 ---
        
        // 切换下拉菜单显示
        function toggleTopMenu(event) {
            if (event) event.stopPropagation();
            const menu = document.getElementById('top-dropdown-menu');
            menu.classList.toggle('hidden');
        }

        // 关闭下拉菜单
        function closeTopMenu() {
            const menu = document.getElementById('top-dropdown-menu');
            if (menu) menu.classList.add('hidden');
        }

        // 点击页面其他地方关闭下拉菜单
        document.addEventListener('click', function(e) {
            const menu = document.getElementById('top-dropdown-menu');
            if (menu && !menu.contains(e.target)) {
                menu.classList.add('hidden');
            }
        });

        // 打开 Modal
        function openMenuModal(type) {
            closeTopMenu();
            const backdrop = document.getElementById('menu-modal-backdrop');
            const modalPersona = document.getElementById('modal-persona');
            const modalHistory = document.getElementById('modal-history');

            backdrop.classList.remove('hidden');
            // 触发渐入动画
            setTimeout(() => {
                backdrop.classList.add('opacity-100');
            }, 10);

            if (type === 'persona') {
                modalPersona.classList.remove('hidden');
                setTimeout(() => {
                    modalPersona.classList.remove('scale-95', 'opacity-0');
                    modalPersona.classList.add('scale-100', 'opacity-100');
                }, 10);
                // 提示词框不再灌值：前端不读 system_prompt_v1 了（任务 8），框里只留占位提示
                
                // 初始化参数设置 UI 数值
                document.getElementById('input-temp').value = currentConfig.temperature !== undefined ? currentConfig.temperature : 0.7;
                document.getElementById('val-temp').textContent = document.getElementById('input-temp').value;
                
                document.getElementById('input-topp').value = currentConfig.topP !== undefined ? currentConfig.topP : 0.9;
                document.getElementById('val-topp').textContent = document.getElementById('input-topp').value;
                
                document.getElementById('input-msg-threshold').value = currentConfig.autoSummaryThreshold || '';
                document.getElementById('select-summary-type').value = currentConfig.autoSummaryType || 'new_session';
                
                document.getElementById('input-max-tokens').value = currentConfig.maxTokens || '';
                document.getElementById('input-thinking-budget').value = currentConfig.reasoningBudget || '';
                document.getElementById('input-stream-mode').checked = currentConfig.streamMode !== false;
                
                // 模型同步显示
                const personaInpModel = document.getElementById('persona-input-model');
                if (personaInpModel) {
                    personaInpModel.value = currentConfig.model || 'hermes-agent';
                }
                
                // 默认落在「生成参数」Tab：那里有唯一活的模型选择；
                // 「提示词设定」整页已标灰，Tab 标题上也写了（暂不可用）。
                switchPersonaTab('params');
            } else if (type === 'history') {
                modalHistory.classList.remove('hidden');
                setTimeout(() => {
                    modalHistory.classList.remove('scale-95', 'opacity-0');
                    modalHistory.classList.add('scale-100', 'opacity-100');
                }, 10);
                renderSessions();
                // 先把列表按手头这份画出来（快），同时去网关要一份「现在还有哪些会话」，
                // 回来再画一遍，把「已在网关删除」的那几条标上（第五轮做 1c）。
                refreshGatewaySessionIds().then(() => {
                    if (!modalHistory.classList.contains('hidden')) renderSessions();
                });
            }
        }

        // 关闭 Modal
        function closeMenuModal() {
            const backdrop = document.getElementById('menu-modal-backdrop');
            const modalPersona = document.getElementById('modal-persona');
            const modalHistory = document.getElementById('modal-history');

            [modalPersona, modalHistory].forEach(modal => {
                modal.classList.add('scale-95', 'opacity-0');
                modal.classList.remove('scale-100', 'opacity-100');
                setTimeout(() => {
                    modal.classList.add('hidden');
                }, 200);
            });

            backdrop.classList.remove('opacity-100');
            setTimeout(() => {
                backdrop.classList.add('hidden');
            }, 200);
        }

        // ╔══ 块：R9 · 主房间 · ＋菜单与表情柜 ═══════════════════════════════════════════════
        // ║ 管什么：输入栏左边 ＋ 弹出的那一格菜单（图 / 文件 / 表情包库）、表情包面板、设置页拉模型列表；
        // ║         表情柜（服务端 /stickers/ 增删改）在后面「块：R9（续）」。
        // ║ 入口：＋ → togglePlusMenu；表情包库 → toggleStickerPanel；点一格 → sendSticker。
        // ║ 依赖：公共件 P0 图标、P5 表情包图稿；R12 附件（图 / 文件那两格）。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        // --- 微信风格 "＋" 展开菜单与表情包逻辑 ---
        // --- 从 Hermes 网关拉取模型列表（GET /v1/models） ---
        async function fetchModelsList() {
            const btn = document.getElementById('btn-fetch-models');
            const input = document.getElementById('input-model');
            if (btn) {
                btn.disabled = true;
                btn.textContent = '正在从网关拉取...';
            }
            try {
                const models = await loadHermesModels();
                if (!models.length) throw new Error('网关没有返回模型');
                const current = (input && input.value.trim()) || currentConfig.model || '';
                const model = models.includes(current) ? current : models[0];
                setModelEverywhere(model);
                populateModelSelect(models, model);
                if (btn) btn.textContent = '拉取成功 ✓';
            } catch (err) {
                console.error(err);
                alert(`拉取模型列表失败：${err.message}`);
                if (btn) btn.textContent = '拉取失败 ✕';
            }
            setTimeout(() => {
                if (btn) {
                    btn.textContent = '一键拉取模型';
                    btn.disabled = false;
                }
            }, 2000);
        }

        // 游戏清单：以后加新游戏只往这儿加一行，不用动界面代码。
        const GAME_LIST = [
            { id: 'oldmaid', name: '抽鬼牌', desc: '两人对抽，谁手里剩鬼牌谁输', start: () => window.OldMaid && window.OldMaid.start() },
            { id: 'gomoku', name: '五子棋', desc: '15×15，你执白，我先手', start: () => window.Gomoku && window.Gomoku.start() },
            { id: 'blackjack', name: '二十一点', desc: '我坐庄，你要牌或者停牌', start: () => window.Blackjack && window.Blackjack.start() },
            // 以后：五子棋 / 斗地主 / 海龟汤 / 二十一点 ……
        ];

        function renderGameMenu() {
            const list = document.getElementById('game-menu-list');
            if (!list) return;
            list.replaceChildren();
            GAME_LIST.forEach(game => {
                const row = document.createElement('button');
                row.type = 'button';
                row.setAttribute('role', 'menuitem');
                row.className = 'w-full flex items-center gap-3 rounded-xl px-3 py-3 text-left hover:bg-stone-50 active:scale-[0.99] transition';

                const icon = document.createElement('span');
                icon.className = 'w-10 h-10 shrink-0 rounded-xl bg-stone-50 border border-stone-200/60 flex items-center justify-center text-stone-600';
                icon.innerHTML = iconSvg(game.icon || 'Gamepad', 21);

                const copy = document.createElement('span');
                copy.className = 'min-w-0 flex-1';
                const name = document.createElement('span');
                name.className = 'block text-sm font-medium text-stone-700';
                name.textContent = game.name || game.id;
                const desc = document.createElement('span');
                desc.className = 'mt-0.5 block text-tiny leading-relaxed text-stone-400';
                desc.textContent = game.desc || '';
                copy.append(name, desc);
                row.append(icon, copy);

                row.addEventListener('click', event => {
                    event.stopPropagation();
                    closePlusMenus();
                    if (typeof game.start === 'function') game.start();
                });
                list.appendChild(row);
            });
        }

        function closeGameMenu() {
            const menu = document.getElementById('game-menu');
            if (menu) menu.classList.add('hidden');
        }

        function toggleGameMenu(event) {
            if (event) event.stopPropagation();
            const menu = document.getElementById('game-menu');
            if (!menu) return;
            if (menu.classList.contains('hidden')) {
                renderGameMenu();
                menu.classList.remove('hidden');
            } else {
                menu.classList.add('hidden');
            }
        }

        function togglePlusMenu(show) {
            const menu = document.getElementById('plus-menu');
            const panel = document.getElementById('sticker-panel');
            
            panel.classList.add('hidden');

            closeGameMenu();
            if (show === false) {
                menu.classList.add('hidden');
            } else if (show === true || menu.classList.contains('hidden')) {
                menu.classList.remove('hidden');
            } else {
                menu.classList.add('hidden');
            }
        }

        function toggleStickerPanel(show) {
            const panel = document.getElementById('sticker-panel');
            const menu = document.getElementById('plus-menu');
            
            menu.classList.add('hidden');
            closeGameMenu();

            if (show) {
                panel.classList.remove('hidden');
                // 每次打开都跟服务端对一下（别的设备上改过名 / 删过 / 加过，这儿跟着变）
                refreshStickersFromServer();
            } else {
                panel.classList.add('hidden');
            }
        }

        function closePlusMenus() {
            document.getElementById('plus-menu').classList.add('hidden');
            document.getElementById('sticker-panel').classList.add('hidden');
            closeGameMenu();
        }

        // 点游戏子菜单外面就收起，仍留在加号菜单里时不算外面。
        document.addEventListener('click', function(event) {
            const gameMenu = document.getElementById('game-menu');
            const plusMenu = document.getElementById('plus-menu');
            if (!gameMenu || gameMenu.classList.contains('hidden')) return;
            if (plusMenu && plusMenu.contains(event.target)) return;
            gameMenu.classList.add('hidden');
        });

        function triggerPlusAction(type) {
            if (type === 'image') {
                document.getElementById('plus-image-input').click();
            } else if (type === 'file') {
                document.getElementById('plus-file-input').click();
            }
        }
