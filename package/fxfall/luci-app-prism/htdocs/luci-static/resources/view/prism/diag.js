'use strict';
'require view';
'require dom';
'require poll';
'require uci';
'require ui';
'require form';
'require request';
'require rpc';
'require prism.api as api';

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('prism'),
			api.status().catch(function() { return {}; }),
			api.logs(120).catch(function() { return { logs: '' }; }),
			api.diag().catch(function() { return { diag: '' }; })
		]);
	},

	render: function(res) {
		var latestSt = (res && res[1]) || {};
		var initialLogs = (res && res[2] && res[2].logs) || '';
		var initialDiag = (res && res[3] && (res[3].diag || res[3].report)) || '';
		var maintWrap = E('div', {});
		var autoLogEnabled = false;
		var logPollBusy = false;
		var m = null;

		var coreFileInput = E('input', {
			'type': 'file',
			'accept': '.gz,.tgz,.zip,.bin,*',
			'style': 'display:none;'
		});

		var logArea = E('textarea', {
			'class': 'cbi-input-textarea',
			'readonly': 'readonly',
			'rows': '15',
			'style': 'width:100%;font-family:monospace;font-size:12px;line-height:1.45;'
		}, initialLogs || _('暂无运行日志记录。'));

		var diagArea = E('textarea', {
			'class': 'cbi-input-textarea',
			'readonly': 'readonly',
			'rows': '18',
			'style': 'width:100%;font-family:monospace;font-size:12px;line-height:1.45;'
		}, initialDiag || _('点击上方“重新采集诊断快照”以获取当前运行链路详情。'));

		var refreshMaintStatus = function() {
			return api.status().then(function(nextSt) {
				if (nextSt) {
					latestSt = nextSt;
					dom.content(maintWrap, renderMaintTable(nextSt));
				}
				return nextSt;
			}).catch(function() { return latestSt; });
		};

		var pollCoreDownloadModal = function() {
			var statusLine = E('p', { 'class': 'spinning', 'style': 'line-height:1.6;' },
				_('正在查询版本清单并建立下载连接…'));
			ui.showModal(_('在线下载核心组件'), [ statusLine ]);

			var stageLabels = {
				checking: _('正在查询远端构建版本清单…'),
				downloading: _('正在下载核心压缩包…'),
				verifying: _('正在执行 SHA-256 完整性校验…'),
				extracting: _('正在解压归档文件…'),
				staging: _('正在校验架构并原子替换二进制…'),
				restarting: _('正在平滑重启服务以加载新核心…')
			};

			var tick = function() {
				api.downloadCoreStatus().then(function(ds) {
					ds = ds || {};
					if (ds.state === 'running') {
						var baseText = stageLabels[ds.stage] || (_('当前阶段：') + (ds.stage || 'running'));
						if (ds.stage === 'downloading' && ds.downloaded_bytes > 0)
							baseText += _('（已接收 ') + api.formatBytes(ds.downloaded_bytes) + _('）');
						statusLine.textContent = baseText;
						window.setTimeout(tick, 1500);
						return;
					}
					refreshMaintStatus().then(function(stNow) {
						var ok = (ds.state === 'done' && ds.ok !== false);
						api.showResultModal(
							ok ? _('核心更新完成') : _('核心下载失败'),
							ok,
							ok
								? (_('已安装版本：') + (ds.version || ds.remote_version || (stNow && stNow.core_version) || 'latest'))
								: (ds.error || _('下载或解压校验未通过，请检查网络加速前缀或改用本地上传。'))
						);
					});
				}).catch(function(err) {
					api.showResultModal(_('状态查询异常'), false, String(err && err.message || err));
				});
			};

			window.setTimeout(tick, 1000);
		};

		coreFileInput.addEventListener('change', function(ev) {
			var file = ev.target.files && ev.target.files[0];
			if (!file)
				return;
			api.showBusyModal(_('正在上传核心组件'), _('正在上传 ') + file.name + _(' 并执行架构与可执行自检…'));
			var data = new FormData();
			data.append('sessionid', rpc.getSessionID());
			data.append('filename', '/tmp/prism_core_upload.bin');
			data.append('filedata', file, file.name);

			request.post(L.env.cgi_base + '/cgi-upload', data, { timeout: 0 }).then(function(upRes) {
				var reply = null;
				try { reply = upRes.json(); } catch (e) {}
				if (reply && reply.failure)
					throw new Error(reply.message || reply.failure);
				return api.installCore(file.name, true);
			}).then(function(inst) {
				return refreshMaintStatus().then(function(stNow) {
					var ok = !!(inst && inst.ok);
					api.showResultModal(
						ok ? _('本地核心安装成功') : _('本地核心安装失败'),
						ok,
						ok
							? (_('当前核心版本：') + (inst.full_version || inst.version || (stNow && stNow.core_version) || _('已就绪')))
							: ((inst && inst.error) || _('请确认上传了匹配 arm64 (aarch64) 架构的二进制或压缩包。'))
					);
				});
			}).catch(function(err) {
				api.showResultModal(_('上传安装异常'), false, String(err && err.message || err));
			});
		});

		var renderMaintTable = function(st) {
			st = st || {};
			var hw = st.hw || {};
			var seddr = hw.seddr || {};
			var fakeSlot = seddr.fake || {};
			var vaultSlot = seddr.vault || {};

			return E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('组件与硬件存储状态')),
				coreFileInput,
				E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'width': '22%' }, E('strong', {}, _('转发核心二进制'))),
						E('td', { 'class': 'td left' }, [
							st.core_version
								? api.badge('success', st.core_version)
								: api.badge('warning', _('尚未安装核心')),
							E('span', {}, (st.core_bin || '/etc/prism/core/mihomo') +
								(st.core_bytes ? (_('（') + api.formatBytes(st.core_bytes) + _('）')) : ''))
						])
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left' }, E('strong', {}, _('外部控制面板 UI'))),
						E('td', { 'class': 'td left' }, [
							st.ui_installed
								? api.badge('success', _('已安装 (') + (st.ui_type || 'metacubexd') + ')')
								: api.badge('neutral', _('未安装静态面板')),
							E('span', {}, _('目录：/etc/prism/ui'))
						])
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left' }, E('strong', {}, _('预留内存持久化 (SE-DDR)'))),
						E('td', { 'class': 'td left' }, seddr.available ? [
							api.badge('success', seddr.phys_base || '0x91000000'),
							api.badge(fakeSlot.crc_ok ? 'info' : 'neutral',
								_('映射缓存：') + api.formatBytes(fakeSlot.stored_bytes || 0)),
							api.badge(vaultSlot.crc_ok ? 'info' : 'neutral',
								_('核心与配置归档：') + api.formatBytes(vaultSlot.stored_bytes || 0))
						] : [
							api.badge('neutral', _('当前机型未启用独立预留内存段'))
						])
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left' }, E('strong', {}, _('维护与更新动作'))),
						E('td', { 'class': 'td left' }, E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' }, [
							E('button', {
								'class': 'btn cbi-button cbi-button-neutral',
								'click': function(ev) {
									ev.preventDefault();
									api.showBusyModal(_('检测核心版本'), _('正在保存源配置并查询远端最新发布信息…'));
									api.savePendingFormToUci(m).then(function() {
										return api.checkUpdate(
											uci.get('prism', 'config', 'github_repo') || 'v62p7w24s9-pixel/mihomo-zte',
											uci.get('prism', 'config', 'github_channel') || 'stable',
											uci.get('prism', 'config', 'github_proxy') || ''
										);
									}).then(function(r) {
										var ok = !!(r && r.ok !== false && r.remote_version);
										var hasUp = ok && r.local_version !== r.remote_version;
										api.showResultModal(
											ok ? _('版本检查结果') : _('版本检查失败'),
											ok,
											ok
												? (_('本地版本：') + (r.local_version || _('未安装')) +
												   _(' ｜ 远端最新版本：') + r.remote_version +
												   (hasUp ? _('（可在线更新）') : _('（已是最新）')))
												: ((r && r.error) || _('无法连接远端发布接口，请检查网络或配置加速前缀。'))
										);
									}).catch(function(err) {
										api.showResultModal(_('检查异常'), false, String(err && err.message || err));
									});
								}
							}, _('检测核心更新')),
							E('button', {
								'class': 'btn cbi-button cbi-button-action',
								'click': function(ev) {
									ev.preventDefault();
									api.showBusyModal(_('准备下载核心'), _('正在提交后台下载任务…'));
									api.savePendingFormToUci(m).then(function() {
										return api.downloadCoreStart(
											true,
											uci.get('prism', 'config', 'github_repo') || 'v62p7w24s9-pixel/mihomo-zte',
											uci.get('prism', 'config', 'github_channel') || 'stable',
											uci.get('prism', 'config', 'github_proxy') || ''
										);
									}).then(function(r) {
										if (r && r.ok === false) {
											api.showResultModal(_('无法启动核心下载'), false, r.error || _('已有任务正在运行。'));
											return;
										}
										pollCoreDownloadModal();
									}).catch(function(err) {
										api.showResultModal(_('启动下载异常'), false, String(err && err.message || err));
									});
								}
							}, _('在线下载核心')),
							E('button', {
								'class': 'btn cbi-button cbi-button-neutral',
								'click': function(ev) {
									ev.preventDefault();
									coreFileInput.value = '';
									coreFileInput.click();
								}
							}, _('上传本地核心')),
							E('button', {
								'class': 'btn cbi-button cbi-button-neutral',
								'click': function(ev) {
									ev.preventDefault();
									api.showBusyModal(_('正在更新控制面板 UI'), _('正在下载并部署静态管理面板资源…'));
									api.savePendingFormToUci(m).then(function() {
										var uiType = uci.get('prism', 'config', 'ui_type') || 'metacubexd';
										var proxy = uci.get('prism', 'config', 'github_proxy') || '';
										return api.action('download_ui', uiType, proxy);
									}).then(function(r) {
										return refreshMaintStatus().then(function() {
											var ok = !!(r && r.ok !== false);
											api.showResultModal(
												ok ? _('控制面板 UI 已就绪') : _('控制面板更新失败'),
												ok,
												ok
													? (_('已部署面板类型：') + ((r && r.ui_type) || uci.get('prism', 'config', 'ui_type') || 'metacubexd'))
													: ((r && r.error) || _('面板压缩包下载或解压失败。'))
											);
										});
									}).catch(function(err) {
										api.showResultModal(_('更新面板异常'), false, String(err && err.message || err));
									});
								}
							}, _('更新控制面板 UI')),
							E('button', {
								'class': 'btn cbi-button cbi-button-neutral',
								'click': function(ev) {
									ev.preventDefault();
									api.showBusyModal(_('同步预留内存'), _('正在将当前配置与映射状态写入保留内存段…'));
									api.action('flush_mem', '', '').then(function(r) {
										return refreshMaintStatus().then(function() {
											var ok = !!(r && r.ok !== false);
											api.showResultModal(
												ok ? _('内存快照已同步') : _('内存同步失败'),
												ok,
												ok ? _('保留物理内存中的映射缓存与配置归档已完成刷新。') : ((r && r.error) || _('写入保留内存未成功。'))
											);
										});
									}).catch(function(err) {
										api.showResultModal(_('同步异常'), false, String(err && err.message || err));
									});
								}
							}, _('同步预留内存')),
							E('button', {
								'class': 'btn cbi-button cbi-button-negative',
								'click': function(ev) {
									ev.preventDefault();
									api.showConfirmModal(
										_('清空虚拟映射缓存'),
										_('确认清空全部 Fake-IP 域名映射缓存并擦除对应预留内存槽位吗？'),
										_('确认清空'),
										function() {
											api.showBusyModal(_('正在清理缓存'), _('正在清理域名映射表并重置预留内存槽…'));
											api.action('wipe_fakeip', '', '').then(function(r) {
												return refreshMaintStatus().then(function() {
													var ok = !!(r && r.ok !== false);
													api.showResultModal(
														ok ? _('缓存已清空') : _('清理失败'),
														ok,
														ok ? _('虚拟地址映射表已清理完毕。') : ((r && r.error) || _('清理操作未完成。'))
													);
												});
											}).catch(function(err) {
												api.showResultModal(_('清理异常'), false, String(err && err.message || err));
											});
										}
									);
								}
							}, _('清空映射缓存'))
						]))
					])
				])
			]);
		};

		dom.content(maintWrap, renderMaintTable(latestSt));

		poll.add(function() {
			if (!autoLogEnabled || logPollBusy)
				return;
			logPollBusy = true;
			return api.logs(120).then(function(r) {
				if (r && typeof r.logs === 'string')
					logArea.value = r.logs || _('暂无运行日志记录。');
			}).catch(function() {}).finally(function() {
				logPollBusy = false;
			});
		}, 10);

		m = new form.Map('prism', _('运行诊断与组件维护'),
			_('提供核心与面板生命周期维护、实时运行日志检索及内核数据面完整链路自检报告。'));

		var s = m.section(form.NamedSection, 'config', 'main', _('组件路径与下载源参数'));
		s.addremove = false;
		s.anonymous = true;

		var o;

		o = s.option(form.ListValue, 'core_mode', _('核心管理模式'));
		o.value('github', _('远端仓库托管 (/etc/prism/core/mihomo)'));
		o.value('custom', _('自定义外部二进制路径'));
		o.default = 'github';

		o = s.option(form.Value, 'core_path', _('自定义核心路径'));
		o.default = '/etc/prism/core/mihomo';
		o.depends('core_mode', 'custom');

		o = s.option(form.ListValue, 'ui_type', _('外部控制面板样式'));
		o.value('metacubexd', 'MetaCubeXD (现代轻量默认，免 unzip)');
		o.value('zashboard', 'Zashboard (高密度监控视图)');
		o.default = 'metacubexd';

		o = s.option(form.Value, 'github_repo', _('核心上游仓库标识'),
			_('支持选择硬件加密适配构建源或上游标准源，也可输入自定义 owner/repo。'));
		o.default = 'v62p7w24s9-pixel/mihomo-zte';
		o.value('v62p7w24s9-pixel/mihomo-zte', 'v62p7w24s9-pixel/mihomo-zte（硬件加速适配源，默认）');
		o.value('MetaCubeX/mihomo', 'MetaCubeX/mihomo（官方标准源）');

		o = s.option(form.ListValue, 'github_channel', _('核心发布通道'));
		o.value('stable', _('稳定正式版 (Stable)'));
		o.value('alpha', _('预览测试版 (Alpha)'));
		o.default = 'stable';

		o = s.option(form.Value, 'github_proxy', _('GitHub 资源加速前缀'),
			_('仅对 GitHub 官方代码与发布源生效，不会影响自定义 CDN 或内网地理库地址。'));
		o.optional = true;
		o.placeholder = _('可选：填写 HTTP 或 HTTPS 下载加速网关前缀');
		o.validate = api.validateHttpUrlOpt;

		var autoCheck = E('input', {
			'type': 'checkbox',
			'style': 'margin-right:6px;vertical-align:middle;'
		});
		autoCheck.addEventListener('change', function() {
			autoLogEnabled = !!autoCheck.checked;
		});

		var logSection = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('运行日志')),
			E('div', {
				'style': 'display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px;'
			}, [
				E('label', { 'style': 'cursor:pointer;user-select:none;' }, [
					autoCheck,
					E('span', {}, _('开启每 10 秒自动刷新日志'))
				]),
				E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap;' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-neutral',
						'click': function(ev) {
							ev.preventDefault();
							api.showBusyModal(_('刷新日志'), _('正在读取最新运行日志…'));
							api.logs(150).then(function(r) {
								logArea.value = (r && r.logs) || _('暂无运行日志记录。');
								ui.hideModal();
							}).catch(function(err) {
								api.showResultModal(_('读取日志失败'), false, String(err && err.message || err));
							});
						}
					}, _('刷新日志')),
					E('button', {
						'class': 'btn cbi-button cbi-button-negative',
						'click': function(ev) {
							ev.preventDefault();
							api.showConfirmModal(_('清空运行日志'), _('确认清空当前持久化的 Prism 运行日志文件吗？'), _('确认清空'), function() {
								api.action('clear_logs', '', '').then(function() {
									logArea.value = _('日志已清空。');
									api.showResultModal(_('日志已清空'), true, _('运行日志文件已重置。'));
								}).catch(function(err) {
									api.showResultModal(_('清空失败'), false, String(err && err.message || err));
								});
							});
						}
					}, _('清空日志'))
				])
			]),
			logArea
		]);

		var diagSection = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('运行链路自检报告')),
			E('div', {
				'style': 'display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px;'
			}, [
				E('span', {}, _('汇总进程、策略路由表、nftables 集合、黑白名单计数及 NPU / SEC 硬件加速状态。')),
				E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap;' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function(ev) {
							ev.preventDefault();
							api.showBusyModal(_('正在采集诊断报告'), _('正在读取内核路由表、nftables 规则集与硬件队列计数…'));
							api.diag().then(function(r) {
								diagArea.value = (r && (r.diag || r.report)) || _('诊断输出为空。');
								api.showResultModal(_('诊断快照已更新'), true, _('最新运行链路状态已加载至下方报告区域。'));
							}).catch(function(err) {
								api.showResultModal(_('诊断采集失败'), false, String(err && err.message || err));
							});
						}
					}, _('重新采集诊断快照')),
					E('button', {
						'class': 'btn cbi-button cbi-button-neutral',
						'click': function(ev) {
							ev.preventDefault();
							var content = diagArea.value || '';
							var blob = new Blob([ content ], { type: 'text/plain;charset=utf-8' });
							var url = URL.createObjectURL(blob);
							var a = E('a', {
								'href': url,
								'download': 'prism-diag-' + new Date().toISOString().replace(/[:.]/g, '-') + '.txt'
							});
							document.body.appendChild(a);
							a.click();
							document.body.removeChild(a);
							window.setTimeout(function() { URL.revokeObjectURL(url); }, 1500);
						}
					}, _('导出诊断报告 (.txt)'))
				])
			]),
			diagArea
		]);

		return m.render().then(function(formEl) {
			return E('div', {}, [ maintWrap, formEl, logSection, diagSection ]);
		});
	}
});
