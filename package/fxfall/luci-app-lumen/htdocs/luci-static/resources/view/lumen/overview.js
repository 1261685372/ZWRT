'use strict';
'require view';
'require dom';
'require poll';
'require uci';
'require form';
'require ui';
'require lumen.api as api';

function renderStatusPanel(st) {
	st = st || {};
	var stats = st.stats || {};
	var cardStyle = 'flex:1 1 250px;padding:12px 14px;border:1px solid var(--border-color-medium,#d1d5db);border-radius:8px;background:var(--background-color-high,#fff);';
	var labelStyle = 'font-size:12px;opacity:0.72;margin-bottom:5px;';
	var valStyle = 'font-size:13px;line-height:1.6;';

	var runBadge;
	if (st.running)
		runBadge = api.makeBadge('ok', _('守护进程在线 (PID ') + (st.pid || '-') + ')');
	else if (st.on_demand_idle)
		runBadge = api.makeBadge('info', _('按需零驻留模式 (0 KiB 常驻内存)'));
	else if (st.enabled)
		runBadge = api.makeBadge('warn', _('已启用 · 待命'));
	else
		runBadge = api.makeBadge('bad', _('未运行'));

	var rssText = st.running
		? ((st.rss_kb || 0) + ' KiB RSS（匿名堆 ' + (st.rss_anon_kb || 0) + ' KiB）')
		: _('0 KiB（纯 nftables / 定时任务按需唤醒）');

	var totalBytes = Number(stats.relay_bytes || 0) + Number(stats.proxy_bytes || 0);
	var activeConns = Number(stats.relay_tcp_active || 0) + Number(stats.relay_udp_active || 0) + Number(stats.proxy_active || 0);

	var ddnsMap = st.ddns || {};
	var ddnsOkCnt = 0, ddnsErrCnt = 0;
	Object.keys(ddnsMap).forEach(function(k) {
		if (ddnsMap[k] && ddnsMap[k].ok) ddnsOkCnt++;
		else if (ddnsMap[k]) ddnsErrCnt++;
	});

	var certMap = st.certs || {};
	var certReadyCnt = 0;
	Object.keys(certMap).forEach(function(k) {
		if (certMap[k] && certMap[k].ok && Number(certMap[k].days_left) > 0)
			certReadyCnt++;
	});

	return E('div', { 'class': 'cbi-section', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:12px;padding:8px 4px;' }, [
			E('div', { 'style': cardStyle }, [
				E('div', { 'style': labelStyle }, _('Lumen 纯 C11 引擎与资源占用')),
				E('div', { 'style': 'margin-bottom:5px;' }, [
					runBadge,
					api.makeBadge(st.nft_active ? 'ok' : 'info', st.nft_active ? _('nftables / FW4 已挂载') : _('无纯 nft 规则'))
				]),
				E('div', { 'style': valStyle }, [
					E('div', {}, _('内存占用：') + rssText),
					E('div', {}, _('活跃会话：') + activeConns + _(' 条（TCP 转发 ') + (stats.relay_tcp_active || 0) +
						_(' / UDP ') + (stats.relay_udp_active || 0) + _(' / 反代 ') + (stats.proxy_active || 0) + _('）')),
					E('div', {}, _('累计转发流量：') + api.formatBytes(totalBytes) + _(' ｜ ACL 拦截：') + (stats.acl_drops || 0))
				])
			]),
			E('div', { 'style': cardStyle }, [
				E('div', { 'style': labelStyle }, _('公网地址实时探测 (v6 公网暴露就绪度)')),
				E('div', { 'style': 'margin-bottom:5px;' }, [
					st.public_ipv6 ? api.makeBadge('ok', _('IPv6 GUA 公网就绪')) : api.makeBadge('warn', _('未检测到公网 IPv6')),
					st.wan_ipv4 ? api.makeBadge('info', _('WAN IPv4 在线')) : api.makeBadge('warn', _('无 WAN IPv4'))
				]),
				E('div', { 'style': valStyle }, [
					E('div', { 'style': 'font-family:monospace;word-break:break-all;' },
						'IPv6: ' + (st.public_ipv6 || _('未获取'))),
					E('div', { 'style': 'font-family:monospace;' },
						'IPv4: ' + (st.wan_ipv4 || _('未获取'))),
					E('div', {}, _('启用规则：端口转发 ') + (st.portfwd_total || 0) + _(' 条（跨栈 ') +
						(st.portfwd_relay || 0) + _(' / 纯 nft ') + (st.portfwd_nft || 0) +
						_('）｜ 反向代理 ') + (st.proxy_total || 0) + _(' 条'))
				])
			]),
			E('div', { 'style': cardStyle }, [
				E('div', { 'style': labelStyle }, _('动态域名 (DDNS) 与 SSL 证书状态')),
				E('div', { 'style': 'margin-bottom:5px;' }, [
					api.makeBadge(ddnsErrCnt === 0 ? 'ok' : 'warn', _('DDNS 正常 ') + ddnsOkCnt + (ddnsErrCnt ? (_(' / 异常 ') + ddnsErrCnt) : '')),
					api.makeBadge(certReadyCnt > 0 || !st.cert_total ? 'ok' : 'warn', _('有效证书 ') + certReadyCnt + ' / ' + (st.cert_total || 0))
				]),
				E('div', { 'style': valStyle }, [
					E('div', {}, _('支持服务商：22 家原生云解析 + Callback 自定义回调')),
					E('div', {}, _('证书引擎：RFC 8555 ACME v2 (EC P-256 / DNS-01 泛域名 / HTTP-01)')),
					E('div', {}, _('管理方式：原生 LuCI 零额外端口 + tar.gz 完整备份恢复'))
				])
			])
		])
	]);
}

function openManualCertModal(certId, refreshFn) {
	var certTa = E('textarea', {
		'class': 'cbi-input-textarea',
		'style': 'width:100%;min-height:130px;font-family:monospace;font-size:12px;',
		'placeholder': _('在此粘贴 PEM 格式完整证书链...')
	});
	var keyTa = E('textarea', {
		'class': 'cbi-input-textarea',
		'style': 'width:100%;min-height:130px;font-family:monospace;font-size:12px;',
		'placeholder': _('在此粘贴 PEM 格式对应私钥...')
	});

	ui.showModal(_('导入手动证书 — ') + certId, [
		E('p', { 'style': 'font-size:12px;opacity:0.82;' },
			_('后端将通过 OpenSSL 3 校验公私钥匹配性并热加载生效。')),
		E('div', { 'style': 'margin-bottom:8px;' }, [ E('strong', {}, _('证书链 PEM：')), certTa ]),
		E('div', { 'style': 'margin-bottom:12px;' }, [ E('strong', {}, _('私钥 PEM：')), keyTa ]),
		E('div', { 'class': 'right' }, [
			E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'style': 'margin-right:8px;',
				'click': ui.hideModal
			}, _('取消')),
			E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'click': function() {
					var cval = (certTa.value || '').trim();
					var kval = (keyTa.value || '').trim();
					if (!cval || !kval) {
						ui.addNotification(null, E('p', _('证书链与私钥内容均不能为空。')), 'warning');
						return;
					}
					ui.showModal(_('正在校验并保存证书'), [
						E('p', { 'class': 'spinning' }, _('正在通过 OpenSSL 3 校验公私钥匹配并写入证书库...'))
					]);
					api.saveManualCert(certId, cval, kval).then(function(res) {
						ui.hideModal();
						if (res && res.ok) {
							ui.addNotification(null, E('p', _('证书导入成功：') + (res.cn || certId) +
								_('（有效期剩余 ') + (res.days_left != null ? res.days_left : '-') + _(' 天）。')), 'info');
							if (refreshFn) refreshFn();
						} else {
							ui.addNotification(null, E('p', _('证书校验失败：') + ((res && res.error) || 'invalid PEM')), 'danger');
						}
					}).catch(function(err) {
						ui.hideModal();
						ui.addNotification(null, E('p', _('证书导入异常：') + err), 'danger');
					});
				}
			}, _('校验并保存'))
		])
	]);
}

return view.extend({
	load: function() {
		return uci.load('lumen').then(function() {
			return api.status().catch(function() { return {}; });
		});
	},

	render: function(latestSt) {
		latestSt = latestSt || {};
		var statusHost = E('div', {}, [ renderStatusPanel(latestSt) ]);
		var logPreEl = null;
		var autoLogRefresh = false;
		var pollBusy = false;

		var refreshStatusNow = function() {
			return api.status().then(function(nextSt) {
				if (nextSt) {
					latestSt = nextSt;
					dom.content(statusHost, renderStatusPanel(nextSt));
				}
				return nextSt;
			}).catch(function() {});
		};

		poll.add(function() {
			if (pollBusy) return;
			pollBusy = true;
			var jobs = [ refreshStatusNow() ];
			if (autoLogRefresh && logPreEl && logPreEl.offsetParent !== null) {
				jobs.push(api.logs(150).then(function(r) {
					if (r && r.logs != null)
						logPreEl.textContent = r.logs || _('暂无日志');
				}).catch(function() {}));
			}
			return Promise.all(jobs).finally(function() { pollBusy = false; });
		}, 10);

		var runServiceAction = function(act, msg) {
			ui.showModal(_('正在执行'), [ E('p', { 'class': 'spinning' }, msg) ]);
			return uci.save().then(function() {
				return uci.apply();
			}).catch(function() {}).then(function() {
				return api.action(act, '');
			}).then(function(res) {
				ui.hideModal();
				if (res && res.ok === false)
					ui.addNotification(null, E('p', _('操作失败：') + (res.error || act)), 'danger');
				return refreshStatusNow();
			}).catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', _('执行异常：') + err), 'danger');
			});
		};

		var toolbar = E('div', {
			'class': 'cbi-section',
			'style': 'padding:10px 14px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;'
		}, [
			E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'click': function() { runServiceAction('restart', _('正在编译 nftables / 转发规则并重启 Lumen...')); }
			}, _('启动 / 重载服务')),
			E('button', {
				'class': 'btn cbi-button cbi-button-reset',
				'click': function() { runServiceAction('stop', _('正在停止服务并卸载数据面规则...')); }
			}, _('停止服务')),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': function() {
					ui.showModal(_('正在同步 DDNS'), [ E('p', { 'class': 'spinning' }, _('正在探测最新公网 IP 并同步全部启用域名...')) ]);
					api.ddnsSync('', true).then(function(r) {
						ui.hideModal();
						if (r && r.ok)
							ui.addNotification(null, E('p', _('DDNS 同步完成（更新 ') + (r.updated || 0) + _(' 条，未变跳过 ') + (r.skipped || 0) + _(' 条）。')), 'info');
						else
							ui.addNotification(null, E('p', _('部分 DDNS 同步失败：') + ((r && r.error) || '请检查凭证或网络')), 'danger');
						window.setTimeout(function() { window.location.reload(); }, 900);
					}).catch(function(err) {
						ui.hideModal();
						ui.addNotification(null, E('p', _('DDNS 调用异常：') + err), 'danger');
					});
				}
			}, _('立即同步 DDNS')),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': function() {
					ui.showModal(_('正在检查证书续签'), [ E('p', { 'class': 'spinning' }, _('正在检查所有 ACME 证书有效期并按需续签...')) ]);
					api.action('acme_renew_all', '').then(function(r) {
						ui.hideModal();
						ui.addNotification(null, E('p', _('证书续签巡检完成（检查 ') + ((r && r.checked) || 0) + _(' 张）。')),
							(r && r.ok === false) ? 'warning' : 'info');
						return refreshStatusNow();
					}).catch(function(err) {
						ui.hideModal();
						ui.addNotification(null, E('p', _('续签巡检异常：') + err), 'danger');
					});
				}
			}, _('巡检续签证书')),
			E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'click': function() { api.triggerBackupDownload(); }
			}, _('导出 tar.gz 备份')),
			E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'click': function() { api.triggerBackupRestore(); }
			}, _('恢复 tar.gz 备份'))
		]);

		var m = new form.Map('lumen', _('Lumen 轻量网关套件'),
			_('纯 C11 编写的超轻量公网 IPv6 暴露与边缘网关工具：支持内网 IPv4 -> 公网 IPv6 零拷贝端口转发、纯 nftables 硬件加速转发、OpenSSL 3 SNI/WebSocket 反向代理、22 家域名服务商 DDNS 与 ACME 自动证书续签。'));

		/* ==================== 1. Global Settings, Backup & Logs ==================== */
		var sg = m.section(form.NamedSection, 'config', 'main', _('全局控制、备份恢复与诊断'));
		sg.addremove = false;
		sg.anonymous = true;

		sg.tab('general', _('基本参数'));
		sg.tab('backup', _('备份与恢复 (.tar.gz)'));
		sg.tab('logs', _('实时日志与诊断'));

		var o;
		o = sg.taboption('general', form.Flag, 'enabled', _('启用 Lumen 服务'),
			_('若仅启用 DDNS 与纯 nftables 规则，lumend 自动进入 0 KiB 按需零驻留模式；存在跨栈 v6↔v4 转发或反向代理规则时才常驻守护。'));
		o.rmempty = false;

		o = sg.taboption('general', form.Value, 'ddns_interval', _('DDNS 周期巡检间隔 (分钟)'),
			_('除 WAN 接口上下线 hotplug 实时触发外，cron 定时复核公网地址变更的分钟间隔 (1-59)。'));
		o.datatype = 'range(1,59)';
		o.default = '5';

		o = sg.taboption('general', form.Value, 'acme_renew_days', _('证书到期前自动续签天数'));
		o.datatype = 'range(7,60)';
		o.default = '30';

		o = sg.taboption('general', form.Value, 'acme_email', _('默认 ACME 账户通知邮箱 (可选)'));
		o.optional = true;
		o.placeholder = 'admin@example.com';

		o = sg.taboption('general', form.Value, 'tcp_idle', _('跨栈转发 / 反代 TCP 空闲超时 (秒)'));
		o.datatype = 'range(30,7200)';
		o.default = '300';

		o = sg.taboption('general', form.Value, 'udp_idle', _('跨栈转发 UDP 会话超时 (秒)'));
		o.datatype = 'range(15,1800)';
		o.default = '120';

		o = sg.taboption('general', form.DynamicList, 'custom_suffix', _('多级根域名后缀识别表'),
			_('用于准确拆分多级后缀域名（如 nas.home.example.com.cn -> 主机记录 nas.home + 根域名 example.com.cn）。'));
		o.placeholder = 'com.cn';

		o = sg.taboption('backup', form.DummyValue, '_backup_panel', _('完整配置与证书归档备份 (.tar.gz)'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			return E('div', { 'style': 'line-height:1.65;' }, [
				E('div', { 'style': 'margin-bottom:8px;font-size:13px;' },
					_('一键打包导出或上传恢复全部转发、反代、DDNS 配置与已签发 SSL 证书文件，换机或重置后无需重复申请证书避免触发 Let\'s Encrypt 速率限制；固件不丢配置升级时也会自动保留。')),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:10px;' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { ev.preventDefault(); api.triggerBackupDownload(); }
					}, _('下载 .tar.gz 备份包')),
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function(ev) { ev.preventDefault(); api.triggerBackupRestore(); }
					}, _('上传并恢复 .tar.gz 备份包'))
				])
			]);
		};

		o = sg.taboption('logs', form.DummyValue, '_log_box', _('Lumen 运行日志'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			var pre = E('pre', {
				'style': 'max-height:320px;overflow:auto;background:#111827;color:#e5e7eb;padding:10px;border-radius:6px;font-size:12px;line-height:1.45;white-space:pre-wrap;word-break:break-all;'
			}, _('正在加载日志...'));
			logPreEl = pre;

			var autoCb = E('input', {
				'type': 'checkbox',
				'style': 'margin-right:4px;vertical-align:middle;',
				'change': function() { autoLogRefresh = !!autoCb.checked; }
			});

			return E('div', {}, [
				E('div', { 'style': 'margin-bottom:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function(ev) {
							ev.preventDefault();
							api.logs(200).then(function(r) { pre.textContent = (r && r.logs) || _('暂无日志'); });
						}
					}, _('刷新日志')),
					E('button', {
						'class': 'btn cbi-button cbi-button-reset',
						'click': function(ev) {
							ev.preventDefault();
							api.action('clear_logs', '').then(function() { pre.textContent = _('日志已清空'); });
						}
					}, _('清空日志')),
					E('label', { 'style': 'font-size:12px;cursor:pointer;' }, [ autoCb, _('每 10 秒自动刷新') ])
				]),
				pre
			]);
		};

		o = sg.taboption('logs', form.DummyValue, '_diag_box', _('进程内存、监听套接字与 nftables 规则诊断'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			var dpre = E('pre', {
				'style': 'max-height:300px;overflow:auto;background:#0f172a;color:#cbd5e1;padding:10px;border-radius:6px;font-size:12px;line-height:1.45;white-space:pre-wrap;word-break:break-all;'
			}, _('点击下方按钮采集实时诊断快照...'));
			return E('div', {}, [
				E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'style': 'margin-bottom:8px;',
					'click': function(ev) {
						ev.preventDefault();
						dpre.textContent = _('正在读取内核与 nftables 状态...');
						api.diag().then(function(r) { dpre.textContent = (r && r.diag) || _('无输出'); });
					}
				}, _('刷新数据面诊断')),
				dpre
			]);
		};

		/* ==================== 2. Port Forwarding (v6->v4 & Pure nftables) ==================== */
		var sp = m.section(form.GridSection, 'portfwd', _('端口转发（内网 IPv4 映射公网 IPv6 / 纯 nftables 加速）'),
			_('需要把内网仅支持 IPv4 的设备（NAS、远程桌面、游戏服等）通过路由器公网 IPv6 暴露到外网时，请选择“公网 IPv6 -> 内网 IPv4 (跨栈零拷贝)”；同协议栈转发可选“纯 nftables”直接命中 NPU 硬件流表卸载。'));
		sp.addremove = true;
		sp.anonymous = true;
		sp.sortable = true;
		sp.nodescriptions = true;

		o = sp.option(form.Flag, 'enabled', _('启用'));
		o.default = '1';
		o.editable = true;

		o = sp.option(form.Value, 'name', _('备注名称'));
		o.placeholder = 'NAS-v6';
		o.rmempty = false;

		o = sp.option(form.ListValue, 'mode', _('转发模式'));
		o.value('v6_to_v4', _('公网 IPv6 -> 内网 IPv4 (跨栈零拷贝)'));
		o.value('dual_to_v4', _('双栈 IPv6+v4 -> 内网 IPv4 (零拷贝)'));
		o.value('nft_v4', _('纯 nftables IPv4 DNAT+回流 (0KB/硬快转)'));
		o.value('nft_v6', _('纯 nftables IPv6 直通/后缀掩码 (0KB/硬快转)'));
		o.value('v4_to_v6', _('IPv4 -> IPv6 跨栈转发'));
		o.default = 'v6_to_v4';

		o = sp.option(form.ListValue, 'proto', _('协议'));
		o.value('tcp', 'TCP');
		o.value('udp', 'UDP');
		o.value('tcp+udp', 'TCP + UDP');
		o.default = 'tcp';

		o = sp.option(form.Value, 'listen_port', _('外网端口'),
			_('支持单端口 (如 8443)、多端口 (8080,8443) 或端口段 (5000-5005)。'));
		o.placeholder = '8443';
		o.rmempty = false;

		o = sp.option(form.Value, 'target_ip', _('内网目标地址'),
			_('跨栈与 IPv4 DNAT 填内网 IPv4（如 192.168.1.10）；纯 nftables IPv6 可填完整 IPv6 或动态前缀后缀掩码（如 ::1234:5678）。'));
		o.placeholder = '192.168.1.10';
		o.rmempty = false;

		o = sp.option(form.Value, 'target_port', _('内网端口'));
		o.datatype = 'port';
		o.placeholder = '5000';
		o.rmempty = false;

		o = sp.option(form.Flag, 'open_fw', _('自动开防火墙'));
		o.default = '1';
		o.editable = true;

		o = sp.option(form.ListValue, 'acl_mode', _('来源访问控制 (ACL)'));
		o.value('none', _('不限制'));
		o.value('allow', _('仅允许白名单网段'));
		o.value('deny', _('拒绝黑名单网段'));
		o.default = 'none';
		o.modalonly = true;

		o = sp.option(form.DynamicList, 'acl_cidr', _('ACL IPv4 / IPv6 网段 (CIDR)'));
		o.placeholder = '240e::/20';
		o.modalonly = true;
		o.depends('acl_mode', 'allow');
		o.depends('acl_mode', 'deny');

		/* ==================== 3. Reverse Proxy (IPv6 HTTPS / SNI / WebSocket -> LAN IPv4) ==================== */
		var sr = m.section(form.GridSection, 'proxy', _('反向代理（内网 IPv4 Web 服务转公网 IPv6 HTTPS / WebSocket）'),
			_('多个内网 IPv4 网页服务（NAS、HomeAssistant、PVE、路由器后台、Alist 等）可共用同一个公网 IPv6 HTTPS 端口，按访问域名 (SNI / Host) 自动分流并完整支持 WebSocket 与同端口 HTTP 自动跳 HTTPS。'));
		sr.addremove = true;
		sr.anonymous = true;
		sr.sortable = true;
		sr.nodescriptions = true;

		o = sr.option(form.Flag, 'enabled', _('启用'));
		o.default = '1';
		o.editable = true;

		o = sr.option(form.Value, 'name', _('服务名称'));
		o.placeholder = 'Home-NAS';
		o.rmempty = false;

		o = sr.option(form.ListValue, 'listen_family', _('监听栈'));
		o.value('dual', _('双栈 (IPv6 公网 + IPv4)'));
		o.value('ipv6', _('仅公网 IPv6 ([::])'));
		o.value('ipv4', _('仅 IPv4 (0.0.0.0)'));
		o.default = 'dual';

		o = sr.option(form.Value, 'listen_port', _('外网端口'),
			_('开启 TLS 后，浏览器误用 http 访问同一端口也会通过首字节嗅探自动 308 跳转至 https。'));
		o.datatype = 'port';
		o.placeholder = '8443';
		o.rmempty = false;

		o = sr.option(form.Flag, 'tls', _('HTTPS'));
		o.default = '1';
		o.editable = true;

		o = sr.option(form.ListValue, 'cert_id', _('TLS 证书'),
			_('默认按客户端 SNI 域名自动匹配下方证书库（支持泛域名 *.example.com），也可强制指定某张证书。'));
		o.value('-', _('自动按域名 SNI 匹配证书 (推荐)'));
		uci.sections('lumen', 'cert', function(cs) {
			if (cs['.name'])
				o.value(cs['.name'], (cs.name ? (cs.name + ' (' + cs['.name'] + ')') : cs['.name']));
		});
		o.default = '-';
		o.modalonly = true;
		o.depends('tls', '1');

		o = sr.option(form.DynamicList, 'domain', _('绑定前端域名'),
			_('支持精确域名 (nas.example.com)、泛域名 (*.example.com) 或通配符 (*)。'));
		o.placeholder = 'nas.example.com';

		o = sr.option(form.ListValue, 'mode', _('动作类型'));
		o.value('proxy', _('反向代理至内网后端'));
		o.value('redirect', _('301 / 302 URL 重定向'));
		o.default = 'proxy';

		o = sr.option(form.Value, 'backend_url', _('内网后端地址'),
			_('填写内网 IPv4 或 IPv6 地址，如 192.168.1.10:5000（支持 http 或 https 前缀）。'));
		o.placeholder = '192.168.1.10:5000';
		o.depends('mode', 'proxy');

		o = sr.option(form.Value, 'path_prefix', _('URL 路径前缀'));
		o.default = '/';
		o.placeholder = '/';
		o.modalonly = true;

		o = sr.option(form.Flag, 'tls_insecure', _('忽略内网 HTTPS 自签证书校验'),
			_('后端为自签证书（如 PVE 8006、ESXi）时建议开启。'));
		o.default = '1';
		o.modalonly = true;
		o.depends('mode', 'proxy');

		o = sr.option(form.Value, 'host_override', _('自定义回源 Host 头 (可选)'));
		o.optional = true;
		o.modalonly = true;
		o.depends('mode', 'proxy');

		o = sr.option(form.Value, 'basic_auth', _('HTTP Basic 访问保护 (可选)'),
			_('为内网服务增加外网基础访问校验。'));
		o.optional = true;
		o.modalonly = true;

		o = sr.option(form.Value, 'redirect_target', _('重定向目标模板'),
			_('支持变量 {host}、{uri}、{scheme}。'));
		o.placeholder = '{scheme}://{host}:8443{uri}';
		o.modalonly = true;
		o.depends('mode', 'redirect');

		o = sr.option(form.ListValue, 'redirect_code', _('重定向状态码'));
		o.value('301', '301 Moved Permanently');
		o.value('302', '302 Found');
		o.default = '301';
		o.modalonly = true;
		o.depends('mode', 'redirect');

		o = sr.option(form.Flag, 'open_fw', _('自动开防火墙'));
		o.default = '1';
		o.editable = true;

		o = sr.option(form.ListValue, 'acl_mode', _('来源访问控制 (ACL)'));
		o.value('none', _('不限制'));
		o.value('allow', _('仅允许白名单网段'));
		o.value('deny', _('拒绝黑名单网段'));
		o.default = 'none';
		o.modalonly = true;

		o = sr.option(form.DynamicList, 'acl_cidr', _('ACL IPv4 / IPv6 网段 (CIDR)'));
		o.placeholder = '240e::/20';
		o.modalonly = true;
		o.depends('acl_mode', 'allow');
		o.depends('acl_mode', 'deny');

		/* ==================== 4. Dynamic DNS (22 Lucky Providers + Callback) ==================== */
		var sd = m.section(form.GridSection, 'ddns', _('动态域名 DDNS（完整支持 Lucky 22 家服务商 + Callback）'),
			_('单条规则可同时同步 IPv6 (AAAA) 与 IPv4 (A) 记录；地址未变化时零 API 请求跳过，拨号重连时通过 hotplug 秒级自动更新。'));
		sd.addremove = true;
		sd.anonymous = true;
		sd.sortable = true;
		sd.nodescriptions = true;

		o = sd.option(form.Flag, 'enabled', _('启用'));
		o.default = '1';
		o.editable = true;

		o = sd.option(form.Value, 'name', _('任务名称'));
		o.placeholder = '主域名公网v6';
		o.rmempty = false;

		o = sd.option(form.ListValue, 'provider', _('域名服务商'));
		api.DNS_PROVIDERS.forEach(function(p) { o.value(p[0], p[1]); });
		o.default = 'cloudflare';
		o.textvalue = function(section_id) {
			return api.providerLabel(uci.get('lumen', section_id, 'provider'));
		};

		o = sd.option(form.DynamicList, 'domain', _('绑定域名列表'),
			_('可填多个子域名或泛域名（如 router.example.com、*.home.example.com）。'));
		o.placeholder = 'router.example.com';

		o = sd.option(form.Flag, 'ipv6_enable', _('同步 IPv6'));
		o.default = '1';
		o.editable = true;

		o = sd.option(form.ListValue, 'ipv6_source', _('IPv6 获取方式'));
		o.value('iface', _('从路由器网卡读取公网 GUA (推荐)'));
		o.value('url', _('通过公网接口探测'));
		o.value('cmd', _('自定义 Shell 命令输出'));
		o.default = 'iface';
		o.modalonly = true;
		o.depends('ipv6_enable', '1');

		o = sd.option(form.Value, 'ipv6_iface', _('IPv6 网卡 / 逻辑接口'),
			_('填 auto 自动优选路由器全局公网 IPv6 (2000::/3)，也可指定 br-lan、wan_6 或 pppoe-wan。'));
		o.default = 'auto';
		o.placeholder = 'auto';
		o.modalonly = true;
		o.depends({ ipv6_enable: '1', ipv6_source: 'iface' });

		o = sd.option(form.Value, 'ipv6_url', _('IPv6 探测地址 (留空默认 6.ipw.cn)'));
		o.optional = true;
		o.placeholder = '6.ipw.cn';
		o.modalonly = true;
		o.depends({ ipv6_enable: '1', ipv6_source: 'url' });

		o = sd.option(form.Value, 'ipv6_cmd', _('IPv6 自定义获取命令'));
		o.optional = true;
		o.modalonly = true;
		o.depends({ ipv6_enable: '1', ipv6_source: 'cmd' });

		o = sd.option(form.Flag, 'ipv4_enable', _('同步 IPv4'));
		o.default = '0';
		o.editable = true;

		o = sd.option(form.ListValue, 'ipv4_source', _('IPv4 获取方式'));
		o.value('iface', _('从路由器 WAN 接口读取'));
		o.value('url', _('通过公网接口探测'));
		o.value('cmd', _('自定义 Shell 命令输出'));
		o.default = 'iface';
		o.modalonly = true;
		o.depends('ipv4_enable', '1');

		o = sd.option(form.Value, 'ipv4_iface', _('IPv4 网卡 / 逻辑接口'));
		o.default = 'wan';
		o.placeholder = 'wan';
		o.modalonly = true;
		o.depends({ ipv4_enable: '1', ipv4_source: 'iface' });

		o = sd.option(form.Value, 'ipv4_url', _('IPv4 探测地址 (留空默认 4.ipw.cn)'));
		o.optional = true;
		o.placeholder = '4.ipw.cn';
		o.modalonly = true;
		o.depends({ ipv4_enable: '1', ipv4_source: 'url' });

		o = sd.option(form.Value, 'ipv4_cmd', _('IPv4 自定义获取命令'));
		o.optional = true;
		o.modalonly = true;
		o.depends({ ipv4_enable: '1', ipv4_source: 'cmd' });

		o = sd.option(form.Value, 'api_id', _('API ID / 账户标识'),
			_('Cloudflare 使用 Token 时可留空；DNSPod 填 ID；Name.com / DNS.LA / No-IP 填用户名。'));
		o.optional = true;
		o.modalonly = true;

		o = sd.option(form.Value, 'api_secret', _('API 令牌 / 密钥'));
		o.password = true;
		o.optional = true;
		o.modalonly = true;

		var optDdnsExt = sd.option(form.Value, 'ext_param', _('扩展参数 / Callback 模板'),
			_('Callback 模式填写请求模板（支持变量 {ip} {ipv4} {ipv6} {domain} {rr} {root} {id} {token}）；Cloudflare 可选填 Zone ID；Vercel 可选填 teamId；EdgeOne 国际站填 intl。'));
		optDdnsExt.optional = true;
		optDdnsExt.modalonly = true;

		o = sd.option(form.DummyValue, '_cb_tpl', _('Callback 常用免费模板一键填入'));
		o.rawhtml = true;
		o.modalonly = true;
		o.depends('provider', 'callback');
		o.cfgvalue = function(section_id) {
			var btns = api.CALLBACK_TEMPLATES.map(function(tpl) {
				return E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'style': 'padding:2px 8px;font-size:12px;',
					'click': function(ev) {
						ev.preventDefault();
						var inputEl = document.getElementById('widget.cbid.lumen.' + section_id + '.ext_param');
						if (inputEl) {
							inputEl.value = tpl.url;
							inputEl.dispatchEvent(new Event('change'));
						}
					}
				}, tpl.label);
			});
			return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;' }, btns);
		};

		o = sd.option(form.Value, 'ttl', _('DNS 记录 TTL (秒)'));
		o.datatype = 'uinteger';
		o.default = '120';
		o.modalonly = true;

		o = sd.option(form.DummyValue, '_ddns_live', _('最近同步状态 / 操作'));
		o.rawhtml = true;
		o.textvalue = function(section_id) {
			var st = (latestSt.ddns && latestSt.ddns[section_id]) || null;
			var badge = st
				? api.makeBadge(st.ok ? 'ok' : 'bad', st.ok ? ((st.ipv6 || st.ipv4 || 'OK')) : (st.message || _('失败')))
				: api.makeBadge('info', _('待同步'));
			var btn = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'style': 'padding:1px 8px;font-size:12px;margin-left:4px;',
				'click': function(ev) {
					ev.preventDefault();
					ui.showModal(_('正在同步此规则'), [ E('p', { 'class': 'spinning' }, _('正在保存未提交更改并执行强制 DDNS 同步...')) ]);
					uci.save().then(function() { return uci.apply(); }).catch(function() {}).then(function() {
						return api.ddnsSync(section_id, true);
					}).then(function(r) {
						ui.hideModal();
						if (r && r.ok)
							ui.addNotification(null, E('p', _('规则 [') + section_id + _('] 同步成功。')), 'info');
						else
							ui.addNotification(null, E('p', _('同步失败：') + ((r && r.error) || 'error')), 'danger');
						window.setTimeout(function() { window.location.reload(); }, 800);
					}).catch(function(err) {
						ui.hideModal();
						ui.addNotification(null, E('p', _('调用失败：') + err), 'danger');
					});
				}
			}, _('立即同步'));
			return E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;gap:4px;' }, [ badge, btn ]);
		};

		/* ==================== 5. SSL Certificates (ACME v2 DNS-01 / HTTP-01 & Manual PEM) ==================== */
		var sc = m.section(form.GridSection, 'cert', _('SSL 证书管理（ACME 自动续签 / 泛域名 DNS-01 / 手动导入）'),
			_('新增证书时请输入简洁英文标识（如 home_tls），签发后的证书会自动供上方反向代理按域名 SNI 零停机加载，并通过每日定时任务自动续签。'));
		sc.addremove = true;
		sc.anonymous = false;
		sc.addbtntitle = _('新增证书标识 (如 home_tls)');
		sc.nodescriptions = true;

		o = sc.option(form.Flag, 'enabled', _('启用'));
		o.default = '1';
		o.editable = true;

		o = sc.option(form.Value, 'name', _('备注名称'));
		o.placeholder = '家庭泛域名证书';

		o = sc.option(form.ListValue, 'mode', _('签发模式'));
		o.value('acme', _('ACME 自动申请与续签'));
		o.value('manual', _('手动粘贴 / 导入 PEM'));
		o.default = 'acme';

		o = sc.option(form.ListValue, 'ca', _('CA 机构'));
		o.value('letsencrypt', 'Let\'s Encrypt (正式环境)');
		o.value('letsencrypt_staging', 'Let\'s Encrypt (Staging 测试环境)');
		o.default = 'letsencrypt';
		o.modalonly = true;
		o.depends('mode', 'acme');

		o = sc.option(form.ListValue, 'challenge', _('验证方式'),
			_('家用宽带封锁 80 端口或需要 *.example.com 泛域名证书时，请选择 DNS-01 域名验证。'));
		o.value('dns01', _('DNS-01 API 验证 (支持泛域名 / 免 80 端口)'));
		o.value('http01', _('HTTP-01 验证 (需公网 80 端口可达)'));
		o.default = 'dns01';
		o.depends('mode', 'acme');

		o = sc.option(form.ListValue, 'dns_provider', _('DNS 验证服务商'));
		api.DNS_PROVIDERS.forEach(function(p) {
			if (p[0] !== 'callback')
				o.value(p[0], p[1]);
		});
		o.default = 'cloudflare';
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		o = sc.option(form.Value, 'api_id', _('DNS API ID / 账户标识'));
		o.optional = true;
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		o = sc.option(form.Value, 'api_secret', _('DNS API 令牌 / 密钥'));
		o.password = true;
		o.optional = true;
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		o = sc.option(form.Value, 'ext_param', _('DNS 扩展参数 (可选 Zone ID / teamId / intl)'));
		o.optional = true;
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		o = sc.option(form.Value, 'dns_wait', _('DNS TXT 传播等待秒数'));
		o.datatype = 'range(5,120)';
		o.default = '25';
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		o = sc.option(form.DynamicList, 'domain', _('证书包含域名 (SAN)'),
			_('例如填写 *.example.com 与 example.com 即可一张证书通配所有二级子域名。'));
		o.placeholder = '*.example.com';
		o.depends('mode', 'acme');

		o = sc.option(form.Value, 'email', _('证书通知邮箱 (留空继承全局)'));
		o.optional = true;
		o.modalonly = true;
		o.depends('mode', 'acme');

		o = sc.option(form.DummyValue, '_cert_live', _('证书有效期 / 操作'));
		o.rawhtml = true;
		o.textvalue = function(section_id) {
			var mode = uci.get('lumen', section_id, 'mode') || 'acme';
			var info = (latestSt.certs && latestSt.certs[section_id]) || null;
			var badge;
			if (info && info.ok && info.days_left != null) {
				var dl = Number(info.days_left);
				badge = api.makeBadge(dl > 14 ? 'ok' : (dl > 0 ? 'warn' : 'bad'),
					(dl > 0 ? (_('有效 · 剩 ') + dl + _(' 天')) : _('已过期')) + (info.cn ? (' (' + info.cn + ')') : ''));
			} else if (info && info.last_error) {
				badge = api.makeBadge('bad', _('上次失败：') + info.last_error);
			} else {
				badge = api.makeBadge('info', _('尚未签发/导入'));
			}

			var actBtn;
			if (mode === 'manual') {
				actBtn = E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'style': 'padding:1px 8px;font-size:12px;margin-left:4px;',
					'click': function(ev) {
						ev.preventDefault();
						openManualCertModal(section_id, function() {
							window.location.reload();
						});
					}
				}, _('导入 PEM'));
			} else {
				actBtn = E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					'style': 'padding:1px 8px;font-size:12px;margin-left:4px;',
					'click': function(ev) {
						ev.preventDefault();
						ui.showModal(_('正在签发 ACME 证书 — ') + section_id, [
							E('p', { 'class': 'spinning' }, _('正在保存配置并向 CA 发起 DNS-01 / HTTP-01 验证（通常耗时 30~50 秒，请勿关闭窗口）...'))
						]);
						uci.save().then(function() { return uci.apply(); }).catch(function() {}).then(function() {
							return api.acmeIssue(section_id, true);
						}).then(function(r) {
							ui.hideModal();
							if (r && r.ok) {
								ui.addNotification(null, E('p', _('证书 [') + section_id + _('] 签发成功（有效期剩余 ') +
									(r.days_left != null ? r.days_left : 90) + _(' 天），反向代理已自动热加载。')), 'info');
								window.setTimeout(function() { window.location.reload(); }, 900);
							} else {
								ui.addNotification(null, E('p', _('证书签发失败：') + ((r && r.error) || 'ACME error')), 'danger');
							}
						}).catch(function(err) {
							ui.hideModal();
							ui.addNotification(null, E('p', _('ACME 调用异常：') + err), 'danger');
						});
					}
				}, _('立即申请 / 续签'));
			}

			return E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;gap:4px;' }, [ badge, actBtn ]);
		};

		return m.render().then(function(formEl) {
			api.logs(120).then(function(r) {
				if (logPreEl) logPreEl.textContent = (r && r.logs) || _('暂无日志');
			}).catch(function() {});
			return E('div', {}, [ statusHost, toolbar, formEl ]);
		});
	}
});
