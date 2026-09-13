window.__ModuleLoader__.load({
	id: "voco-input-sh",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");

		// ======================= helpers =======================
		const log = (...args) => { try { console.log("[voco]", ...args); } catch (e) { /* ignore */ } };
		const injectStyle = (cssText) => {
			const tag = document.createElement("style");
			tag.textContent = cssText;
			document.head.appendChild(tag);
			return () => { tag.remove(); };
		};
		const api = (m, p, timeoutMs) => {
			const ctl = (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(timeoutMs || 20000) : undefined;
			return fetch("/dsh-voco-" + m + (p ? "?" + new URLSearchParams(p) : ""), ctl ? { signal: ctl } : undefined).then((r) => r.json());
		};
		// /dsh-voco-ensure mutates the machine (launch / auto-deploy), so it is a
		// POST carrying the per-process anti-CSRF token; fetch the token lazily.
		let TOKEN = '';
		let TOKEN_P = null;
		const getToken = () => {
			if (!TOKEN_P) TOKEN_P = fetch('/dsh-voco-token').then((r) => r.json()).then((d) => { if (d && d.token) TOKEN = d.token; return TOKEN; }).catch(() => '');
			return TOKEN_P;
		};
		const apiEnsure = async () => {
			const tk = await getToken();
			const ctl = (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(120000) : undefined;
			return fetch('/dsh-voco-ensure', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ token: tk }),
				signal: ctl,
			}).then((r) => r.json());
		};

		const CSS = `
			@keyframes voco-wave { 0%, 100% { transform: scaleY(0.25); } 50% { transform: scaleY(1); } }
			@keyframes voco-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
			.voco-wave-bar { animation: voco-wave 1s ease-in-out infinite; transform-origin: center; }
			.voco-dot { animation: voco-pulse 1.2s ease-in-out infinite; }
			.voco-mic-btn:hover { background: var(--dsw-alias-bg-layer-2) !important; border-color: var(--dsw-alias-brand-primary) !important; color: var(--dsw-alias-brand-primary) !important; }
		`;

		// ======================= shared panel store =======================
		let panel = { open: false, status: 'idle', text: '', error: '', justStarted: false, inserted: '', count: 0 };
		let after = -1;
		const subs = new Set();
		const setPanel = (patch) => { panel = Object.assign({}, panel, patch); subs.forEach((fn) => fn()); };
		const subPanel = (fn) => { subs.add(fn); return () => { subs.delete(fn); }; };
		const stopListening = () => setPanel({ open: false, status: 'idle', text: '', error: '', justStarted: false, inserted: '', count: 0 });

		const startVoice = async () => {
			setPanel({ open: true, status: 'ready', text: '', error: '', justStarted: false, inserted: '', count: 0 });
			try {
				let justStarted = false;
				const res = await apiEnsure();
				if (res && res.ok) {
					justStarted = res.status === 'started' || res.status === 'deployed';
				} else if (res && !res.degraded) {
					setPanel({ status: 'error', error: (res && res.error) || '无法准备语音引擎' });
					return;
				}
				const base = await api('baseline');
				if (base && base.ok) {
					after = (typeof base.baseCount === 'number') ? base.baseCount : -1;
					setPanel({ status: 'listening', justStarted });
				} else {
					setPanel({ status: 'error', error: (base && base.error) || '初始化失败' });
				}
			} catch (e) {
				setPanel({ status: 'error', error: '无法连接语音服务' });
			}
		};

		const MicIcon = react.createElement('svg', {
			width: 16, height: 16, viewBox: '0 0 24 24',
			fill: 'none', stroke: 'currentColor', strokeWidth: 2,
			strokeLinecap: 'round', strokeLinejoin: 'round',
		},
			react.createElement('path', { d: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z' }),
			react.createElement('path', { d: 'M19 10v2a7 7 0 0 1-14 0v-2' }),
			react.createElement('line', { x1: '12', y1: '19', x2: '12', y2: '22' }),
		);
		const XIcon = react.createElement('svg', {
			width: 14, height: 14, viewBox: '0 0 24 24',
			fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round',
		},
			react.createElement('line', { x1: '18', y1: '6', x2: '6', y2: '18' }),
			react.createElement('line', { x1: '6', y1: '6', x2: '18', y2: '18' }),
		);
		const bars = [0, 1, 2, 3, 4, 5, 6, 8].map((i) => react.createElement('span', {
			key: i,
			className: 'voco-wave-bar',
			style: {
				width: 3, height: 16, borderRadius: 2, display: 'inline-block',
				background: 'var(--dsw-alias-brand-primary)',
				animationDelay: (i * 0.12) + 's',
			},
		}));

		// ======================= plugin apply =======================
		function apply(ctx) {
			const slots = ctx.get('slots');
			const timerSvc = ctx.get('timer');
			if (slots === undefined) {
				// exports.inject 已声明 'slots'，cordis 会等到服务就绪再调用 apply；
				// 走到这里说明契约又变了 —— 出声，不再静默消失。
				console.error('[voco] slots service unavailable; mic button not registered');
				return;
			}
			const disposeCss = injectStyle(CSS);
			const disposers = [];

			// ---- mic button in the composer tool row ----
			disposers.push(slots.inject('conversation.input.right', () => slots.register(
				{ name: 'conversation.input.right', id: 'vocotype-paste', order: 12, label: '语音输入（VocoType）' },
				(props) => {
					const [, force] = react.useState(0);
					react.useEffect(() => subPanel(() => force((x) => x + 1)), []);
					const open = panel.open;
					return react.createElement('button', {
						className: 'voco-mic-btn',
						onClick: () => { if (open) { stopListening(); return; } startVoice(); },
						title: open ? '结束语音输入' : '语音输入（VocoType）',
						'aria-label': '语音输入',
						style: {
							width: 30, height: 30, borderRadius: 8, padding: 0,
							display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
							border: '1px solid ' + (open ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l1)'),
							background: 'var(--dsw-alias-bg-layer-1)',
							cursor: 'pointer', position: 'relative',
							color: open ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)',
						},
					},
						open ? XIcon : MicIcon,
						open
							? react.createElement('span', {
								className: 'voco-dot',
								style: { position: 'absolute', top: 4, right: 4, width: 5, height: 5, borderRadius: '50%', background: 'var(--dsw-alias-state-error-primary)' },
							})
							: null,
					);
				},
			)));

			// ---- recording panel above the composer ----
			disposers.push(slots.inject('conversation.input.dock', () => slots.register(
				{ name: 'conversation.input.dock', id: 'vocotype-panel', order: 12, label: '语音输入状态（VocoType）' },
				(props) => {
					const propsRef = react.useRef(props);
					propsRef.current = props;
					const [, force] = react.useState(0);
					react.useEffect(() => subPanel(() => force((x) => x + 1)), []);
					const { open, status, text, error, justStarted, inserted, count } = panel;

					react.useEffect(() => {
						if (!open || status !== 'listening') return;
						return timerSvc.interval(async () => {
							try {
								const res = await api('poll', { after: String(after) });
								// VocoType restart / log rotation invalidates our `after` index;
								// re-baseline to the current end so later speech keeps arriving.
								if (res && res.ok && res.rotated && typeof res.newCount === 'number' && res.newCount >= 0) after = res.newCount;
								if (res && res.ok && res.fresh && res.texts && res.texts.length) {
									after = (typeof res.newCount === 'number') ? res.newCount : after;
									const shown = res.texts.join(' ');
									const texts = res.texts.slice();
									timerSvc.timeout(() => {
										if (!panel.open || panel.status !== 'listening') return;
										const p = propsRef.current;
										const draft = (p.input && p.input.draft) || '';
										let next = draft;
										let appended = false;
										for (const t of texts) {
											if (draft.indexOf(t) !== -1 || next.indexOf(t) !== -1) continue;
											next = next ? (/\s$/.test(next) ? next + t : next + ' ' + t) : t;
											appended = true;
										}
										if (appended) p.inputActions.setDraft(next);
										setPanel({ inserted: shown, count: panel.count + texts.length });
										timerSvc.timeout(() => { if (panel.inserted === shown) setPanel({ inserted: '' }); }, 2000);
									}, 700);
								} else if (res && !res.ok) {
									setPanel({ status: 'error', text: '', error: res.error || '读取失败' });
								}
							} catch (e) { /* transient poll error, keep listening */ }
						}, 600);
					}, [open, status]);

					if (!open) return null;

					const hint = status === 'ready'
						? '正在准备语音引擎（首次需下载安装，请稍候）…'
						: status === 'listening'
							? inserted
								? '✓ 已插入 ' + count + ' 条：' + inserted
								: count > 0
									? '已插入 ' + count + ' 条，继续说话…'
									: justStarted ? '语音引擎已就绪，按住 AltRight 说话（首次启动需下载语音模型，耐心等待）' : '按住 AltRight 说话，松开后自动插入（再点按钮结束语音输入）'
							: status === 'error' ? '出错：' + error
							: '';
					const hintColor = status === 'error'
						? 'var(--dsw-alias-state-error-primary)'
						: inserted ? 'var(--dsw-alias-state-success-primary)'
						: 'var(--dsw-alias-label-primary)';

					return react.createElement('div', {
						style: {
							display: 'flex', alignItems: 'center', gap: 12,
							padding: '9px 14px', borderRadius: 12,
							background: 'var(--dsw-alias-bg-layer-1)',
							border: '1px solid var(--dsw-alias-border-l1)',
							width: 'fit-content', maxWidth: '82%', margin: '0 auto',
							fontSize: 13, boxShadow: '0 4px 16px rgba(0,0,0,0.12)',
						},
					},
						status === 'error'
							? react.createElement('span', { style: { color: 'var(--dsw-alias-state-error-primary)' } }, '✗')
							: react.createElement('span', {
								style: {
									display: 'inline-flex', gap: 3, alignItems: 'center', height: 16,
									position: 'relative',
								},
							},
								bars,
								react.createElement('span', {
									className: 'voco-dot',
									style: { position: 'absolute', top: -3, right: -7, width: 6, height: 6, borderRadius: '50%', background: 'var(--dsw-alias-state-error-primary)' },
								}),
							),
						react.createElement('span', { style: { color: hintColor, maxWidth: 480, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, hint),
						status === 'error'
							? react.createElement('button', {
								onClick: startVoice,
								title: '重试',
								style: {
									border: '1px solid var(--dsw-alias-border-l1)',
									background: 'var(--dsw-alias-bg-layer-2)',
									cursor: 'pointer', borderRadius: 6, padding: '3px 10px',
									color: 'var(--dsw-alias-label-primary)', fontSize: 12,
								},
							}, '重试')
							: null,
						react.createElement('button', {
							onClick: stopListening,
							title: '结束语音输入',
							style: {
								border: 'none', background: 'transparent', cursor: 'pointer',
								color: 'var(--dsw-alias-label-secondary)', padding: 2,
								display: 'inline-flex', alignItems: 'center',
							},
						}, XIcon),
					);
				},
			)));

			return () => {
				disposeCss();
				for (const d of disposers) {
					try { d(); } catch (e) { /* ignore */ }
				}
			};
		}

		// Declare client-side service dependencies so cordis waits for 'slots'
		// (and 'timer') before invoking apply. Without this the fiber starts
		// immediately, ctx.get('slots') can still be undefined, and the plugin
		// registers nothing at all — no mic button and no console error.
		exports.inject = ['slots', 'timer'];
		exports.apply = apply;
		return module.exports;
	}
});
