'use strict';
'require view';
'require dom';
'require poll';
'require uci';
'require form';
'require ui';
'require lumen.api as api';

function renderOverviewCards(st) {
	st = st || {};
	var stats = st.stats || {};
	var cardStyle = 'flex:1 1 240px;padding:12px 14px;border:1px solid var(--border-color-medium,#d1d5db);border-radius:8px;background:var(--background-color-high,#fff);';
	var labelStyle = 'font-size:12px;opacity:0.72;margin-bottom:4px;';
	var valStyle = 'font-size:13px;line-height:1.65;';

	var totalBytes = Number(stats.relay_bytes || 0) + Number(stats.proxy_bytes || 0);
	var activeConns = Number(stats.relay_tcp_active || 0) + Number(stats.relay_udp_active || 0) + Number(stats.proxy_active || 0);

	var runBadge;
	if (!st.enabled)
		runBadge = api.makeBadge('bad', _('已停用'));
	else if (st.running)
		runBadge = api.makeBadge('ok', _('守护进程在线 (PID ') + (st.pid || '-') + ')');
	else if (st.on_demand_idle)
		runBadge = api.makeBadge('info', _('按需零驻留模式 (0 KiB RAM)'));
	else
		runBadge = api.makeBadge('warn', _('待重载'));

	var rssText = st.running
		? ((st.rss_kb || 0) + ' KiB RSS（匿名堆 ' + (st.rss_anon_kb || 0) + ' KiB）')
		: _('0 KiB（无跨栈/反代规则时零常驻内存）');

	return E('div', { 'class': 'cbi-section', 'style': 'margin-bottom:12px;' }, [
		E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:12px;padding:8px 4px;' }, [
			E('div', { 'style': cardStyle }, [
				E('div', { 'style': labelStyle }, _('纯 C11 引擎与实时资源占用')),
				E('div', { 'style': 'margin-bottom:4px;' }, [
					runBadge,
					api.makeBadge(st.nft_active ? 'ok' : 'muted', st.nft_active ? _('防火墙规则已挂载') : _('无防火墙规则'))
				]),
				E('div', { 'style': valStyle }, [
					E('div', {}, _('内存占用：') + rssText),
					E('div', {}, _('活跃连接：') + activeConns + _(' 条（反代 ') + (stats.proxy_active || 0) +
						_(' / TCP 转发 ') + (stats.relay_tcp_active || 0) + _(' / UDP ') + (stats.relay_udp_active || 0) + _('）')),
					E('div', {}, _('累计流量：') + api.formatBytes(totalBytes) + _(' ｜ 黑白名单拦截：') + (stats.acl_drops || 0) + _(' 次'))
				])
			]),
			E('div', { 'style': cardStyle }, [
				E('div', { 'style': labelStyle }, _('路由器公网地址与规则概览')),
				E('div', { 'style': valStyle }, [
					E('div', { 'style': 'font-family:monospace;word-break:break-all;' },
						'IPv6: ' + (st.public_ipv6 || _('未检测到公网 IPv6'))),
					E('div', { 'style': 'font-family:monospace;' },
						'IPv4: ' + (st.wan_ipv4 || _('未获取')) + ' ｜ LAN: ' + (st.lan_cidr || '-')),
					E('div', {}, _('已启用：DDNS ') + (st.ddns_total || 0) + _(' ｜ 证书 ') + (st.cert_total || 0) +
						_(' ｜ 反代 ') + (st.proxy_total || 0) + _(' ｜ 端口转发 ') + (st.portfwd_total || 0))
				])
			])
		]),
		E('div', { 'style': 'padding:4px 6px 8px 6px;display:flex;flex-wrap:wrap;gap:8px;' }, [
			E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'click': function() {
					api.saveAndApplyReload(_('正在启动 / 重载 Lumen 服务与防火墙规则...')).then(function() {
						window.setTimeout(function() { window.location.reload(); }, 600);
					});
				}
			}, _('启动 / 重载服务')),
			E('button', {
				'class': 'btn cbi-button cbi-button-reset',
				'click': function() {
					ui.showModal(_('正在停止服务'), [ E('p', { 'class': 'spinning' }, _('正在停止 Lumen 并清理防火墙放行规则...')) ]);
					api.action('stop', '').then(function() {
						ui.hideModal();
						window.setTimeout(function() { window.location.reload(); }, 500);
					}).catch(function(err) {
						ui.hideModal();
						ui.addNotification(null, E('p', _('停止失败：') + err), 'danger');
					});
				}
			}, _('停止服务')),
			E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'click': function() { api.triggerBackupDownload(); }
			}, _('导出 tar.gz 备份')),
			E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'click': function() { api.triggerBackupRestore(); }
			}, _('恢复 tar.gz 备份'))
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
		var statusHost = E('div', {}, [ renderOverviewCards(latestSt) ]);
		var logPreEl = null;
		var autoLogRefresh = false;
		var pollBusy = false;

		poll.add(function() {
			if (pollBusy) return;
			pollBusy = true;
			var jobs = [
				api.status().then(function(st) {
					if (st) {
						latestSt = st;
						dom.content(statusHost, renderOverviewCards(st));
					}
				}).catch(function() {})
			];
			if (autoLogRefresh && logPreEl && logPreEl.offsetParent !== null) {
				jobs.push(api.logs(180).then(function(r) {
					if (r && r.logs != null)
						logPreEl.textContent = r.logs || _('暂无日志');
				}).catch(function() {}));
			}
			return Promise.all(jobs).finally(function() { pollBusy = false; });
		}, 10);

		var m = new form.Map('lumen', _('全局参数、tar.gz 备份恢复与数据面诊断'));

		var sg = m.section(form.NamedSection, 'config', 'main');
		sg.addremove = false;
		sg.anonymous = true;

		sg.tab('general', _('全局参数'));
		sg.tab('backup', _('备份与恢复 (.tar.gz)'));
		sg.tab('logs', _('运行日志与内核诊断'));

		var o;
		o = sg.taboption('general', form.Flag, 'enabled', _('启用 Lumen 总开关'),
			_('若仅启用了 DDNS 或纯 nftables 规则，lumend 自动保持 0 KiB 零常驻内存；配置反向代理或跨栈转发时自动由 procd 守护拉起。'));
		o.rmempty = false;

		o = sg.taboption('general', form.Value, 'ddns_interval', _('DDNS 定时复核间隔 (分钟)'));
		o.datatype = 'range(1,59)';
		o.default = '5';

		o = sg.taboption('general', form.Value, 'acme_renew_days', _('SSL 证书到期前自动续签天数'));
		o.datatype = 'range(7,60)';
		o.default = '30';

		o = sg.taboption('general', form.Value, 'acme_email', _('默认 ACME 通知邮箱 (可选)'));
		o.optional = true;
		o.placeholder = 'admin@example.com';

		o = sg.taboption('general', form.Value, 'tcp_idle', _('反代 / 跨栈 TCP 空闲超时 (秒)'));
		o.datatype = 'range(30,7200)';
		o.default = '300';

		o = sg.taboption('general', form.Value, 'udp_idle', _('跨栈 UDP 会话空闲超时 (秒)'));
		o.datatype = 'range(15,1800)';
		o.default = '120';

		o = sg.taboption('general', form.DynamicList, 'custom_suffix', _('多级根域名后缀识别表'),
			_('用于准确拆分二级/三级公共后缀域名（如 com.cn、eu.org、dpdns.org）。'));
		o.placeholder = 'com.cn';

		o = sg.taboption('backup', form.DummyValue, '_backup_panel', _('完整配置与证书包备份 (.tar.gz)'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			return E('div', { 'style': 'line-height:1.65;' }, [
				E('div', { 'style': 'margin-bottom:10px;font-size:13px;' },
					_('将 /etc/config/lumen（DDNS、证书配置、反代、端口转发、黑白名单）与 /etc/lumen（全部已签发 SSL 证书与 ACME 账户密钥）一键打包为标准 .tar.gz 归档；刷机或换路由后一键恢复无需重新申请证书。')),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:10px;' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { ev.preventDefault(); api.triggerBackupDownload(); }
					}, _('下载 .tar.gz 完整备份包')),
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function(ev) { ev.preventDefault(); api.triggerBackupRestore(); }
					}, _('上传并恢复 .tar.gz 备份包'))
				])
			]);
		};

		o = sg.taboption('logs', form.DummyValue, '_log_box', _('Lumen 实时日志'));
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

		o = sg.taboption('logs', form.DummyValue, '_diag_box', _('监听端口与 FW4 / nftables 防火墙自检'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			var dpre = E('pre', {
				'style': 'max-height:320px;overflow:auto;background:#0f172a;color:#cbd5e1;padding:10px;border-radius:6px;font-size:12px;line-height:1.45;white-space:pre-wrap;word-break:break-all;'
			}, _('点击下方“运行内核与防火墙自检”查看 lumend 实际监听套接字、inet fw4 放行规则及黑白名单集合...'));
			return E('div', {}, [
				E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'style': 'margin-bottom:8px;',
					'click': function(ev) {
						ev.preventDefault();
						dpre.textContent = _('正在采集进程、监听套接字与 nftables 状态...');
						api.diag().then(function(r) { dpre.textContent = (r && r.diag) || _('无输出'); });
					}
				}, _('运行内核与防火墙自检')),
				dpre
			]);
		};

		return m.render().then(function(formEl) {
			api.logs(150).then(function(r) {
				if (logPreEl) logPreEl.textContent = (r && r.logs) || _('暂无日志');
			}).catch(function() {});
			return E('div', {}, [ statusHost, formEl ]);
		});
	}
});
