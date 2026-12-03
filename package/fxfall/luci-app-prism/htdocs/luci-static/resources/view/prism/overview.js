'use strict';
'require view';
'require dom';
'require poll';
'require rpc';
'require uci';
'require form';
'require ui';
'require fs';
'require request';

var callStatus = rpc.declare({
	object: 'luci.prism',
	method: 'status',
	expect: { '': {} }
});

var callAction = rpc.declare({
	object: 'luci.prism',
	method: 'action',
	params: [ 'name', 'arg', 'proxy' ],
	expect: { '': {} }
});

var callGetProfile = rpc.declare({
	object: 'luci.prism',
	method: 'get_profile',
	params: [ 'path' ],
	expect: { '': {} }
});

var callSaveProfile = rpc.declare({
	object: 'luci.prism',
	method: 'save_profile',
	params: [ 'path', 'content' ],
	expect: { '': {} }
});

var callApplyStagedProfile = rpc.declare({
	object: 'luci.prism',
	method: 'apply_staged_profile',
	params: [ 'path', 'reload' ],
	expect: { '': {} }
});

var callValidateProfile = rpc.declare({
	object: 'luci.prism',
	method: 'validate_profile',
	params: [ 'path' ],
	expect: { '': {} }
});

var callCheckUpdate = rpc.declare({
	object: 'luci.prism',
	method: 'check_update',
	params: [ 'repo', 'channel', 'proxy' ],
	expect: { '': {} }
});

var callDownloadCore = rpc.declare({
	object: 'luci.prism',
	method: 'download_core',
	params: [ 'restart', 'repo', 'channel', 'proxy' ],
	expect: { '': {} }
});

var callDownloadCoreStart = rpc.declare({
	object: 'luci.prism',
	method: 'download_core_start',
	params: [ 'restart', 'repo', 'channel', 'proxy' ],
	expect: { '': {} }
});

var callDownloadCoreStatus = rpc.declare({
	object: 'luci.prism',
	method: 'download_core_status',
	expect: { '': {} }
});

var callInstallCore = rpc.declare({
	object: 'luci.prism',
	method: 'install_core',
	params: [ 'orig_name', 'restart' ],
	expect: { '': {} }
});

var callLogs = rpc.declare({
	object: 'luci.prism',
	method: 'logs',
	params: [ 'lines' ],
	expect: { '': {} }
});

var callDiag = rpc.declare({
	object: 'luci.prism',
	method: 'diag',
	expect: { '': {} }
});

function parseKvLine(raw) {
	var res = {};
	if (!raw)
		return res;
	raw.split(/\s+/).forEach(function(tok) {
		var eq = tok.indexOf('=');
		if (eq > 0)
			res[tok.substring(0, eq)] = tok.substring(eq + 1);
	});
	return res;
}

function formatBytes(bytes) {
	var n = Number(bytes || 0);
	if (!isFinite(n) || n <= 0)
		return '0 B';
	var units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
	var idx = 0;
	while (n >= 1024 && idx < units.length - 1) {
		n /= 1024;
		idx++;
	}
	return (idx === 0 ? String(n) : n.toFixed(2)) + ' ' + units[idx];
}

function makeBadge(ok, textOk, textBad) {
	return E('span', {
		'style': 'display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;font-weight:600;margin-right:4px;margin-bottom:4px;' +
			(ok ? 'background:#dcfce7;color:#166534;' : 'background:#fee2e2;color:#991b1b;')
	}, ok ? textOk : textBad);
}

function buildDashboardUrl(ctrlPort, ctrlSecret) {
	var host = window.location.hostname || '192.168.1.1';
	var hostPart = (host.indexOf(':') !== -1 && host.charAt(0) !== '[') ? ('[' + host + ']') : host;
	var port = String(ctrlPort || '9090');
	var query = '?hostname=' + encodeURIComponent(host) + '&port=' + encodeURIComponent(port) +
		(ctrlSecret ? ('&secret=' + encodeURIComponent(ctrlSecret)) : '');
	return 'http://' + hostPart + ':' + port + '/ui/' + query;
}

function loadProfileText(profilePath) {
	return callGetProfile(profilePath || '').then(function(p) {
		if (p && p.use_direct && p.path) {
			return fs.read_direct(p.path, 'text').then(function(txt) {
				return { ok: true, path: p.path, content: txt || '' };
			});
		}
		return p || { content: '' };
	}).catch(function() {
		if (!profilePath)
			return { content: '' };
		return fs.read_direct(profilePath, 'text').then(function(txt) {
			return { ok: true, path: profilePath, content: txt || '' };
		}).catch(function() {
			return { content: '' };
		});
	});
}

function stageAndSaveProfileText(targetPath, yamlContent, reloadAfter) {
	var data = new FormData();
	var blob = new Blob([ yamlContent || '' ], { type: 'text/yaml' });
	data.append('sessionid', rpc.getSessionID());
	data.append('filename', '/tmp/prism_profile_stage.yaml');
	data.append('filedata', blob, 'profile.yaml');

	return request.post(L.env.cgi_base + '/cgi-upload', data, { timeout: 0 }).then(function(res) {
		var reply = null;
		try { reply = res.json(); } catch (e) {}
		if (reply && reply.failure)
			throw new Error(reply.message || reply.failure);
		return callApplyStagedProfile(targetPath || '', !!reloadAfter);
	}).catch(function(err) {
		if ((yamlContent || '').length < 65536 && !reloadAfter)
			return callSaveProfile(targetPath || '', yamlContent || '');
		throw err;
	});
}

function formatCoreSummaryText(st) {
	st = st || {};
	if (!st.core_bin)
		return _('当前已装核心：未安装（请点击上方“上传本地核心”导入 arm64 核心二进制或 .gz 压缩包，或从 GitHub 在线下载）');
	var sizeStr = st.core_bytes ? (' ｜ ' + formatBytes(st.core_bytes)) : '';
	return _('当前已装核心：') + (st.core_version || _('已就绪')) + ' (' + st.core_bin + sizeStr + ')';
}

function formatGeodataSummaryText(st) {
	st = st || {};
	var parts = [
		'MMDB (geoip.metadb): ' + (st.geodata_mmdb ? _('已就绪') : _('缺失')),
		'GeoSite: ' + (st.geodata_geosite ? _('已就绪') : _('按需'))
	];
	if (st.geodata_geoip)
		parts.splice(1, 0, 'GeoIP.dat: ' + _('旧版冗余'));
	if (st.geodata_bytes > 0)
		parts.push(_('共 ') + formatBytes(st.geodata_bytes));
	return _('地理规则库状态：') + parts.join(' ｜ ');
}

function renderStatusPanel(st) {
	st = st || {};
	var npu = parseKvLine(st.npu_tun || '');
	var hw = st.hw || {};
	var seddr = hw.seddr || {};
	var sec = hw.sec || {};
	var fake = seddr.fake || {};
	var vault = seddr.vault || {};

	var cardStyle = 'flex:1 1 220px;padding:12px 14px;border:1px solid var(--border-color-medium,#d1d5db);border-radius:8px;background:var(--background-color-high,#fff);';
	var labelStyle = 'font-size:12px;opacity:0.72;margin-bottom:4px;';
	var valStyle = 'font-size:13px;line-height:1.55;';

	var npuEnabled = npu.enabled === '1';
	var secAvail = !!sec.available;
	var memAvail = !!seddr.available;
	var ctrlPort = st.ctrl_port || 9090;

	var children = [
		E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:12px;padding:8px 4px;' }, [
			E('div', { 'style': cardStyle }, [
				E('div', { 'style': labelStyle }, _('Prism 服务与分流平面')),
				E('div', { 'style': 'margin-bottom:4px;' }, [
					makeBadge(!!st.running, _('运行中 (PID ') + (st.pid || '-') + ')', _('未运行')),
					makeBadge(!!st.nft_active, 'FW4 nftables 已挂载', 'FW4 未激活'),
					makeBadge(!!st.ctrl_listening, ':' + ctrlPort + _(' 在线'), ':' + ctrlPort + _(' 未监听'))
				]),
				E('div', { 'style': valStyle }, [
					E('div', {}, _('核心：') + (st.core_version || _('未检测到本地核心'))),
					E('div', {}, _('TUN 接口：') + (st.tun_device || 'prism0') + (st.tun_up ? ' (UP)' : ' (DOWN)')),
					E('div', {}, _('控制面板 UI：') + (st.ui_installed ? _('本地已就绪') : _('未安装（将自动下载或使用在线面板）'))),
					E('div', {}, _('中国大陆直连集：IPv4 ') + (st.cn_v4_count || 0) + _(' 条 / IPv6 ') + (st.cn_v6_count || 0) + _(' 条'))
				])
			]),
			E('div', { 'style': cardStyle }, [
				E('div', { 'style': labelStyle }, _('NPU 通用 TUN 零拷贝直灌')),
				E('div', { 'style': 'margin-bottom:6px;' }, [
					makeBadge(npuEnabled, _('硬件直灌已就绪') + (npu.ppu_armed === '1' ? ' (PPU Armed)' : ''), _('软件标准路径'))
				]),
				E('div', { 'style': valStyle }, [
					E('div', {}, _('已绑定 TUN：') + (npu.tun_devs || npu.bound_dev || (Number(npu.devs) > 0 ? npu.devs + _(' 个已绑定') : '-'))),
					E('div', {}, _('直灌计数：') + (npu.rx_xmit_packets || '0') + ' (' + formatBytes(npu.rx_xmit_bytes || 0) + ')'),
					E('div', {}, _('FIB 路由命中：') + (npu.rx_route_hits || '0') + _(' / 端口设备旁路：') + (npu.rx_bypass_hits || '0'))
				])
			]),
			E('div', { 'style': cardStyle }, [
				E('div', { 'style': labelStyle }, _('SEC 硬件密码引擎直连')),
				E('div', { 'style': 'margin-bottom:6px;' }, [
					makeBadge(secAvail, _('SEC 队列 Q') + (sec.queue_id != null ? sec.queue_id : '-') + _(' 在线'), _('未挂载 SEC 设备'))
				]),
				E('div', { 'style': valStyle }, [
					E('div', {}, _('设备节点：') + (sec.dev || '-')),
					E('div', {}, _('DMA 零拷贝窗口：') + formatBytes(sec.arena_size || 0) + _(' (槽宽 ') + formatBytes(sec.slot_size || 0) + ')'),
					E('div', {}, _('并发会话槽上限：') + (sec.max_sessions || 0) + _(' / 队列深度：') + (sec.queue_depth || 0))
				])
			]),
			E('div', { 'style': cardStyle }, [
				E('div', { 'style': labelStyle }, _('预留物理内存持久化 (32 MiB)')),
				E('div', { 'style': 'margin-bottom:6px;' }, [
					makeBadge(memAvail, _('预留内存已映射'), _('使用常规存储'))
				]),
				E('div', { 'style': valStyle }, [
					E('div', {}, _('物理基址：') + (seddr.phys_base || '-') + ' (' + formatBytes(seddr.total_bytes || 0) + ')'),
					E('div', {}, _('Fake-IP 切片 (3 MiB)：') + formatBytes(fake.stored_bytes || 0) + (fake.crc_ok ? ' [CRC OK]' : ' [空]')),
					E('div', {}, _('配置保险箱 (7 MiB)：') + formatBytes(vault.stored_bytes || 0) + (vault.crc_ok ? ' [CRC OK]' : ' [空]'))
				])
			])
		])
	];

	if (st.last_error) {
		children.push(E('div', {
			'style': 'margin:4px 4px 0 4px;padding:8px 12px;border-radius:6px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:12px;'
		}, _('最近运行异常：') + st.last_error + _('（请切换至“运行日志与诊断”标签查看详情）')));
	}

	return E('div', { 'class': 'cbi-section', 'style': 'margin-bottom:14px;' }, children);
}

return view.extend({
	load: function() {
		return uci.load('prism').then(function() {
			return callStatus().catch(function() { return {}; });
		});
	},

	render: function(latestSt) {
		latestSt = latestSt || {};
		var activePath = uci.get('prism', 'config', 'active_profile') || '/etc/prism/profiles/default.yaml';

		var statusHost = E('div', {}, [ renderStatusPanel(latestSt) ]);
		var coreInfoBoxEl = null;
		var geodataInfoBoxEl = null;
		var dashBtnEl = null;
		var profileTaEl = null;
		var profileDirty = false;
		var logPreEl = null;
		var logsLoadedManually = false;
		var diagPreEl = null;
		var diagLoadedManually = false;
		var autoLogRefresh = false;
		var pollInFlight = false;

		var applyStatusSnapshot = function(nextSt) {
			if (!nextSt)
				return;
			latestSt = nextSt;
			dom.content(statusHost, renderStatusPanel(nextSt));
			if (coreInfoBoxEl)
				coreInfoBoxEl.textContent = formatCoreSummaryText(nextSt);
			if (geodataInfoBoxEl)
				geodataInfoBoxEl.textContent = formatGeodataSummaryText(nextSt);
			if (dashBtnEl) {
				var cPort = nextSt.ctrl_port || uci.get('prism', 'config', 'ctrl_port') || '9090';
				var cSecret = uci.get('prism', 'config', 'ctrl_secret') || '';
				dashBtnEl.href = buildDashboardUrl(cPort, cSecret);
				dashBtnEl.textContent = _('打开控制面板 (:') + cPort + ')';
			}
		};

		var refreshStatusNow = function() {
			return callStatus().then(function(nextSt) {
				applyStatusSnapshot(nextSt);
				return nextSt;
			}).catch(function() {});
		};

		poll.add(function() {
			if (pollInFlight)
				return;
			pollInFlight = true;
			var tasks = [ refreshStatusNow() ];
			if (autoLogRefresh && logPreEl && logPreEl.offsetParent !== null) {
				tasks.push(callLogs(150).then(function(r) {
					if (r && r.logs != null)
						logPreEl.textContent = r.logs || _('暂无日志');
				}).catch(function() {}));
			}
			return Promise.all(tasks).finally(function() {
				pollInFlight = false;
			});
		}, 10);

		var syncEnabledFlagDom = function(valStr) {
			var cb = document.getElementById('widget.cbid.prism.config.enabled');
			if (cb && cb.type === 'checkbox')
				cb.checked = (valStr === '1');
			uci.set('prism', 'config', 'enabled', valStr);
		};

		var runAct = function(actName, label, arg, proxy) {
			ui.showModal(_('正在执行'), [
				E('p', { 'class': 'spinning' }, label)
			]);
			return callAction(actName, arg || '', proxy || '').then(function(res) {
				ui.hideModal();
				if (res && res.ok === false) {
					ui.addNotification(null, E('p', _('操作失败：') + (res.error || actName)), 'danger');
				} else {
					if (actName === 'restart' || actName === 'start')
						syncEnabledFlagDom('1');
					else if (actName === 'stop')
						syncEnabledFlagDom('0');
					else if (actName === 'download_ui')
						ui.addNotification(null, E('p', _('精简无字体本地控制面板 UI（') + ((res && res.ui_type) || 'metacubexd') + _('）已下载并安装完成。')), 'info');
					else if (actName === 'update_chnroute')
						ui.addNotification(null, E('p', _('中国大陆 IPv4 地址库已更新（共 ') + (res.count || 0) + _(' 条）。')), 'info');
					else if (actName === 'update_geodata')
						ui.addNotification(null, E('p', _('精简地理规则库更新完成（成功 ') + (res.updated || 0) + _(' 项') + (res.failed ? _('，未成功：') + res.failed : '') + _('）。')), 'info');
				}
				return refreshStatusNow();
			}).catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', _('调用异常：') + err), 'danger');
			});
		};

		var ctrlPort = uci.get('prism', 'config', 'ctrl_port') || '9090';
		var ctrlSecret = uci.get('prism', 'config', 'ctrl_secret') || '';
		dashBtnEl = E('a', {
			'class': 'btn cbi-button cbi-button-neutral',
			'href': buildDashboardUrl(ctrlPort, ctrlSecret),
			'target': '_blank',
			'rel': 'noreferrer',
			'click': function() {
				var pInput = document.getElementById('widget.cbid.prism.config.ctrl_port');
				var sInput = document.getElementById('widget.cbid.prism.config.ctrl_secret');
				var curPort = (pInput && pInput.value) ? pInput.value.trim() : (uci.get('prism', 'config', 'ctrl_port') || '9090');
				var curSecret = (sInput && sInput.value != null) ? sInput.value : (uci.get('prism', 'config', 'ctrl_secret') || '');
				dashBtnEl.href = buildDashboardUrl(curPort, curSecret);
			}
		}, _('打开控制面板 (:') + ctrlPort + ')');

		var actionToolbar = E('div', { 'class': 'cbi-section', 'style': 'padding:10px 14px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;' }, [
			E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'click': function() { runAct('restart', _('正在启用并重启 Prism 与同步 NPU/FW4 规则...')); }
			}, _('启动 / 重启服务')),
			E('button', {
				'class': 'btn cbi-button cbi-button-reset',
				'click': function() { runAct('stop', _('正在停止服务并回收分流表...')); }
			}, _('停止服务')),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': function() { runAct('fw_reload', _('正在重新挂载 FW4 nftables 与 NPU 直灌规则...')); }
			}, _('重挂 FW4 / NPU')),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': function() { runAct('flush_mem', _('正在将 Fake-IP 与配置写入预留物理内存...')); }
			}, _('同步至预留内存')),
			E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'click': function() { runAct('wipe_fakeip', _('正在清理预留内存与缓存中的 Fake-IP 映射...')); }
			}, _('清空 Fake-IP 缓存')),
			E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'click': function() {
					var uiSel = document.getElementById('widget.cbid.prism.config.ui_type');
					var uiType = (uiSel && uiSel.value) ? uiSel.value : (uci.get('prism', 'config', 'ui_type') || 'metacubexd');
					runAct('download_ui', _('正在下载并安装精简无字体本地控制面板 UI...'), uiType);
				}
			}, _('下载面板 UI')),
			dashBtnEl
		]);

		var m = new form.Map('prism', _('Prism'),
			_('纯 JS + FW4 (nftables) 轻量级透明代理服务：支持核心配置复写、中国大陆流量零损耗直进 NPU 硬件快转表、端口/局域网设备绕过 TUN、32 MiB 预留物理内存持久化及 SEC 硬件密码引擎直连。'));

		var s = m.section(form.NamedSection, 'config', 'main');
		s.addremove = false;
		s.anonymous = true;

		s.tab('basic', _('基本与硬件加速'));
		s.tab('override', _('核心复写 (Override)'));
		s.tab('bypass', _('绕过中国与端口分流'));
		s.tab('profile', _('订阅与配置编辑'));
		s.tab('logs', _('运行日志与诊断'));
		s.tab('core', _('核心与面板管理'));

		/* --- Tab 1: Basic & Hardware Offload --- */
		var o;
		o = s.taboption('basic', form.Flag, 'enabled', _('启用 Prism'),
			_('开启后由 procd 守护 Mihomo 核心，并通过独立 inet prism 表与策略路由 2022 接管非直连流量。'));
		o.rmempty = false;

		o = s.taboption('basic', form.ListValue, 'mode', _('分流运行模式'));
		o.value('rule', _('规则分流 (Rule - 推荐)'));
		o.value('global', _('全局代理 (Global)'));
		o.value('direct', _('全局直连 (Direct)'));
		o.default = 'rule';

		o = s.taboption('basic', form.Flag, 'ipv6', _('启用 IPv6 双栈加速'),
			_('开启后同步注入 IPv6 Fake-IP (fc00::/18) 硬件位树与中国大陆 IPv6 聚合直连集。'));
		o.default = '1';

		o = s.taboption('basic', form.Flag, 'npu_offload', _('启用 NPU 直灌与 SEC 硬件加密对接'),
			_('联动通用 npu-tun 零 sk_buff 直灌快径，并允许核心直接挂载硬件 SEC 密码队列减少走软件/PD0 通道损耗。'));
		o.default = '1';

		o = s.taboption('basic', form.Flag, 'use_reserved_mem', _('对接预留物理内存持久化'),
			_('利用 32 MiB 预留物理内存保存 Fake-IP 映射库 (3 MiB) 与配置快照 (7 MiB)，零闪存磨损且热重启秒恢复。'));
		o.default = '1';

		o = s.taboption('basic', form.ListValue, 'dataplane_mode', _('数据面加速模式'),
			_('混合模式将 TCP 流量经 nftables TPROXY 直送核心并触发内核 splice(2) 零拷贝，UDP/QUIC 继续走 prism0 与 NPU 直灌，可显著降低 4K/8K 大流量场景的 CPU 占用。'));
		o.value('tun', _('纯 TUN + NPU 直灌 (默认)'));
		o.value('hybrid', _('混合零拷贝 (TCP TPROXY + UDP TUN/NPU 直灌)'));
		o.default = 'tun';

		o = s.taboption('basic', form.Value, 'tproxy_port', _('TPROXY TCP 监听端口'));
		o.datatype = 'port';
		o.default = '7893';
		o.depends('dataplane_mode', 'hybrid');

		o = s.taboption('basic', form.Value, 'tun_device', _('TUN 虚拟网卡名'));
		o.default = 'prism0';
		o.datatype = 'network';

		o = s.taboption('basic', form.ListValue, 'tun_stack', _('TUN 协议栈实现'));
		o.value('system', _('System 原生内核栈 (最高吞吐，推荐配合 NPU 直灌)'));
		o.value('mixed', _('Mixed 混合栈 (TCP System + UDP gVisor)'));
		o.value('gvisor', _('gVisor 用户态栈'));
		o.default = 'system';

		o = s.taboption('basic', form.Value, 'tun_mtu', _('TUN MTU'));
		o.datatype = 'range(1280,9000)';
		o.default = '1500';

		o = s.taboption('basic', form.Value, 'ctrl_port', _('REST 控制端口'));
		o.datatype = 'port';
		o.default = '9090';

		o = s.taboption('basic', form.Value, 'ctrl_secret', _('控制接口密钥 (Secret)'));
		o.password = true;
		o.optional = true;

		/* --- Tab 2: Overrides --- */
		o = s.taboption('override', form.Flag, 'override_enable', _('启用配置复写 (Override)'),
			_('在订阅/本地 YAML 基础上自动覆写端口、TUN、Fake-IP、DNS 分流与嗅探参数，无需手工改写订阅文件。'));
		o.default = '1';

		o = s.taboption('override', form.Value, 'mixed_port', _('本地混合代理端口 (HTTP/SOCKS5)'));
		o.datatype = 'port';
		o.default = '7890';

		o = s.taboption('override', form.Value, 'dns_port', _('核心 DNS 监听端口'));
		o.datatype = 'port';
		o.default = '1053';

		o = s.taboption('override', form.Flag, 'dns_hijack', _('FW4 局域网 53 端口透明劫持'),
			_('通过 nftables dstnat 将未绕过局域网客户端的 UDP/TCP 53 查询重定向至核心 DNS 端口。'));
		o.default = '1';

		o = s.taboption('override', form.Flag, 'sniffer_enable', _('启用 TLS/HTTP/QUIC 域名嗅探'),
			_('识别纯 IP 连接中的真实 SNI / Host 域名，解决硬编码 IP 客户端分流问题。'));
		o.default = '1';

		o = s.taboption('override', form.Value, 'fakeip_v4', _('IPv4 Fake-IP 网段'),
			_('同步编译进 NPU 微码动态位树预分类器 (PC 11800)。'));
		o.datatype = 'cidr4';
		o.default = '198.18.0.0/15';

		o = s.taboption('override', form.Value, 'fakeip_v6', _('IPv6 Fake-IP 网段'));
		o.datatype = 'cidr6';
		o.default = 'fc00::/18';

		o = s.taboption('override', form.DynamicList, 'cn_dns', _('国内直连上游 DNS'));
		o.placeholder = '223.5.5.5';

		o = s.taboption('override', form.DynamicList, 'proxy_dns', _('海外防污染上游 DNS'));
		o.placeholder = 'https://1.1.1.1/dns-query';

		o = s.taboption('override', form.DynamicList, 'fakeip_filter', _('Fake-IP 豁免域名 (返回真实 IP)'),
			_('开启“绕过中国大陆”时会自动追加 +.cn（及已安装 GeoSite 时的 geosite:cn），保证国内域名返回真实 IP 直进硬件快转表。'));
		o.placeholder = '+.lan';

		o = s.taboption('override', form.DynamicList, 'custom_rules', _('高优先级自定义前置规则'),
			_('按顺序插入 rules 顶部，例如：DOMAIN-SUFFIX,openai.com,PROXY 或 IP-CIDR,10.144.0.0/16,DIRECT,no-resolve'));
		o.placeholder = 'DOMAIN-SUFFIX,example.com,DIRECT';

		/* --- Tab 3: China & Port/Device Bypass --- */
		o = s.taboption('bypass', form.Flag, 'bypass_cn', _('绕过中国大陆 IP (直进 NPU 硬件快转)'),
			_('匹配 @cn_v4 / @cn_v6 的流量在 mangle 链直接放行保持 mark=0，走主路由表满速进入 2.5G/10G NPU 硬件流表卸载。'));
		o.default = '1';

		o = s.taboption('bypass', form.Value, 'chnroute_url', _('国内 IPv4 地址段更新源'));
		o.optional = true;

		o = s.taboption('bypass', form.DummyValue, '_upd_chn', _('在线刷新国内地址库'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			return E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': function(ev) {
					ev.preventDefault();
					runAct('update_chnroute', _('正在下载并原子刷新 @cn_v4 地址集...'));
				}
			}, _('立即更新国内 IP 库'));
		};

		o = s.taboption('bypass', form.Flag, 'bypass_quic', _('屏蔽/绕过 UDP 443 (QUIC) 进 TUN'),
			_('勾上后 UDP 443 不进入 TUN，促使浏览器自动平滑回退至 TCP TLS 1.3 走 SEC 硬件加解密。'));
		o.default = '0';

		o = s.taboption('bypass', form.DynamicList, 'bypass_ports', _('绕过 TUN 的源/目的端口或范围'),
			_('支持纯端口/区间 (如 51413、6881-6889) 或协议前缀 (如 udp:123、tcp:22)；自动同步至 nftables 全量集合与 NPU 前 16 项硬件旁路表。'));
		o.placeholder = '6881-6889';

		o = s.taboption('bypass', form.DynamicList, 'bypass_lan_ips', _('绕过 TUN 的局域网设备 IP / 网段'),
			_('例如 NAS、PT 下载机或机顶盒 IP (如 192.168.1.50/32)，自动同步至 nftables 全量集合与 NPU 前 16 项硬件旁路表。'));
		o.datatype = 'cidr4';
		o.placeholder = '192.168.1.50/32';

		o = s.taboption('bypass', form.DynamicList, 'bypass_macs', _('绕过 TUN 的局域网设备 MAC'));
		o.datatype = 'macaddr';
		o.placeholder = 'AA:BB:CC:DD:EE:FF';

		o = s.taboption('bypass', form.DynamicList, 'lan_ifaces', _('额外受管局域网接口 (默认自动识别 br-lan)'));
		o.placeholder = 'br-lan';

		/* --- Tab 4: Subscription & Profile Editor --- */
		o = s.taboption('profile', form.Value, 'active_profile', _('当前生效配置文件路径'));
		o.default = '/etc/prism/profiles/default.yaml';

		o = s.taboption('profile', form.Value, 'sub_url', _('机场/节点订阅链接 (YAML)'));
		o.optional = true;

		o = s.taboption('profile', form.Value, 'sub_ua', _('订阅拉取 User-Agent'));
		o.default = 'clash.meta';

		o = s.taboption('profile', form.Flag, 'sub_auto_update', _('每日定时自动更新订阅'),
			_('开启后按设定整点自动拉取最新订阅 YAML 并同步至预留物理内存保险箱。'));
		o.default = '0';

		o = s.taboption('profile', form.ListValue, 'sub_update_hour', _('定时更新整点 (0-23 时)'));
		for (var hr = 0; hr < 24; hr++) {
			var hpad = (hr < 10 ? '0' : '') + String(hr);
			o.value(String(hr), hpad + ':00');
		}
		o.default = '4';
		o.depends('sub_auto_update', '1');

		var getActiveProfileInputVal = function() {
			var el = document.getElementById('widget.cbid.prism.config.active_profile');
			var val = (el && el.value) ? el.value.trim() : '';
			return val || uci.get('prism', 'config', 'active_profile') || '/etc/prism/profiles/default.yaml';
		};

		o = s.taboption('profile', form.DummyValue, '_sub_pull', _('订阅与本地配置导入'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			var btnPull = E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'style': 'margin-right:8px;',
				'click': function(ev) {
					ev.preventDefault();
					ui.showModal(_('正在拉取订阅'), [ E('p', { 'class': 'spinning' }, _('正在下载并校验订阅 YAML...')) ]);
					callAction('update_sub').then(function(res) {
						ui.hideModal();
						if (!res || !res.ok) {
							ui.addNotification(null, E('p', _('订阅更新失败：') + ((res && res.error) || 'unknown')), 'danger');
							return;
						}
						var targetPath = getActiveProfileInputVal();
						return loadProfileText(targetPath).then(function(p) {
							var ta = profileTaEl || document.getElementById('prism-yaml-editor');
							if (ta && p && p.content != null) {
								profileDirty = true;
								ta.value = p.content;
								ta.placeholder = '';
							}
							ui.addNotification(null, E('p', _('订阅已更新并同步至预留内存保险箱（') + formatBytes(res.bytes || 0) + _('）。')), 'info');
							return refreshStatusNow();
						});
					}).catch(function(err) {
						ui.hideModal();
						ui.addNotification(null, E('p', _('订阅拉取异常：') + err), 'danger');
					});
				}
			}, _('立即拉取订阅'));

			var btnUploadYaml = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': function(ev) {
					ev.preventDefault();
					var targetPath = getActiveProfileInputVal();
					ui.uploadFile('/tmp/prism_profile_stage.yaml').then(function() {
						ui.showModal(_('正在导入配置'), [ E('p', { 'class': 'spinning' }, _('正在校验并写入 YAML 配置文件...')) ]);
						return callApplyStagedProfile(targetPath, true);
					}).then(function(res) {
						ui.hideModal();
						if (!res || !res.ok) {
							ui.addNotification(null, E('p', _('YAML 导入失败：') + ((res && res.error) || 'unknown')), 'danger');
							return;
						}
						return loadProfileText(targetPath).then(function(p) {
							var ta = profileTaEl || document.getElementById('prism-yaml-editor');
							if (ta && p && p.content != null) {
								profileDirty = true;
								ta.value = p.content;
								ta.placeholder = '';
							}
							ui.addNotification(null, E('p', _('本地 YAML 配置已导入至 ') + res.path + (res.reloaded ? _('，并已热重载生效。') : _('。'))), 'info');
							return refreshStatusNow();
						});
					}).catch(function(err) {
						ui.hideModal();
						if (err && String(err.message || err).indexOf('cancel') === -1)
							ui.addNotification(null, E('p', _('上传配置失败：') + (err.message || err)), 'danger');
					});
				}
			}, _('上传本地 YAML 文件'));

			return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;' }, [ btnPull, btnUploadYaml ]);
		};

		o = s.taboption('profile', form.DummyValue, '_yaml_box', _('内置 YAML 配置编辑器'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			var ta = E('textarea', {
				'id': 'prism-yaml-editor',
				'class': 'cbi-input-textarea',
				'style': 'width:100%;min-height:300px;font-family:monospace;font-size:12px;',
				'spellcheck': 'false',
				'placeholder': _('正在加载配置文件...'),
				'input': function() { profileDirty = true; }
			}, '');
			profileTaEl = ta;

			var doSaveYaml = function(reloadAfter) {
				var path = getActiveProfileInputVal();
				ui.showModal(_('正在保存配置'), [
					E('p', { 'class': 'spinning' }, reloadAfter ? _('正在保存 YAML 并重载运行服务...') : _('正在写入 YAML 并同步预留内存...'))
				]);
				return stageAndSaveProfileText(path, ta.value, reloadAfter).then(function(res) {
					ui.hideModal();
					if (res && res.ok) {
						ui.addNotification(null, E('p', _('YAML 配置已保存（') + formatBytes(res.bytes || ta.value.length) + _('）') +
							(res.reloaded ? _('，服务已重载生效。') : _('，并写入预留物理内存。'))), 'info');
						return refreshStatusNow();
					} else {
						ui.addNotification(null, E('p', _('保存失败：') + ((res && res.error) || '')), 'danger');
					}
				}).catch(function(err) {
					ui.hideModal();
					ui.addNotification(null, E('p', _('保存异常：') + (err.message || err)), 'danger');
				});
			};

			var saveBtn = E('button', {
				'class': 'btn cbi-button cbi-button-save',
				'click': function(ev) {
					ev.preventDefault();
					doSaveYaml(false);
				}
			}, _('仅保存 YAML 内容'));

			var saveReloadBtn = E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'click': function(ev) {
					ev.preventDefault();
					doSaveYaml(true);
				}
			}, _('保存并重载生效'));

			var checkYamlBtn = E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'click': function(ev) {
					ev.preventDefault();
					var path = getActiveProfileInputVal();
					ui.showModal(_('正在预检配置'), [ E('p', { 'class': 'spinning' }, _('正在合成复写配置并执行语法预检...')) ]);
					callValidateProfile(path).then(function(res) {
						ui.hideModal();
						if (res && res.ok)
							ui.addNotification(null, E('p', _('配置校验通过：') + (res.message || 'OK')), 'info');
						else
							ui.addNotification(null, E('pre', { 'style': 'white-space:pre-wrap;font-size:12px;margin:0;' },
								_('配置语法校验未通过：\n') + ((res && (res.message || res.error)) || 'unknown')), 'danger');
					}).catch(function(err) {
						ui.hideModal();
						ui.addNotification(null, E('p', _('预检调用异常：') + err), 'danger');
					});
				}
			}, _('校验已保存配置 (-t)'));

			return E('div', {}, [
				ta,
				E('div', { 'style': 'margin-top:8px;display:flex;flex-wrap:wrap;gap:8px;' }, [
					saveBtn, saveReloadBtn, checkYamlBtn
				])
			]);
		};

		/* --- Tab 5: Runtime Logs & Diagnostics --- */
		o = s.taboption('logs', form.DummyValue, '_logs_view', _('实时运行日志 (Prism / Mihomo / NPU)'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			var pre = E('pre', {
				'style': 'max-height:380px;overflow:auto;background:#111827;color:#e5e7eb;padding:10px;border-radius:6px;font-size:12px;line-height:1.45;white-space:pre-wrap;word-break:break-all;'
			}, _('正在加载运行日志...'));
			logPreEl = pre;

			var autoCb = E('input', {
				'type': 'checkbox',
				'checked': false,
				'style': 'margin-right:4px;vertical-align:middle;',
				'change': function() { autoLogRefresh = !!autoCb.checked; }
			});

			var btnRef = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': function(ev) {
					ev.preventDefault();
					logsLoadedManually = true;
					callLogs(200).then(function(r) {
						pre.textContent = (r && r.logs) || _('暂无日志');
						pre.scrollTop = pre.scrollHeight;
					});
				}
			}, _('立即刷新日志'));

			var btnClear = E('button', {
				'class': 'btn cbi-button cbi-button-reset',
				'click': function(ev) {
					ev.preventDefault();
					logsLoadedManually = true;
					callAction('clear_logs').then(function() {
						pre.textContent = _('日志已清空（系统 syslog 历史可通过刷新查看）');
						return refreshStatusNow();
					});
				}
			}, _('清空 Prism 错误与本地日志'));

			var toolbar = E('div', { 'style': 'margin-bottom:8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
				btnRef,
				btnClear,
				E('label', { 'style': 'font-size:12px;cursor:pointer;' }, [ autoCb, _('自动每 10 秒刷新') ])
			]);

			return E('div', {}, [ toolbar, pre ]);
		};

		o = s.taboption('logs', form.DummyValue, '_diag_view', _('运行链路诊断 (TUN / FW4 / 端口 / NPU)'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			var diagPre = E('pre', {
				'style': 'max-height:340px;overflow:auto;background:#0f172a;color:#cbd5e1;padding:10px;border-radius:6px;font-size:12px;line-height:1.45;white-space:pre-wrap;word-break:break-all;'
			}, _('正在加载诊断快照...'));
			diagPreEl = diagPre;

			var btnDiag = E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'style': 'margin-bottom:8px;',
				'click': function(ev) {
					ev.preventDefault();
					diagLoadedManually = true;
					diagPre.textContent = _('正在采集诊断信息...');
					callDiag().then(function(r) {
						diagPre.textContent = (r && r.diag) || _('采集失败');
					});
				}
			}, _('刷新运行诊断'));

			return E('div', {}, [ btnDiag, diagPre ]);
		};

		/* --- Tab 6: Core & Dashboard Manager --- */
		o = s.taboption('core', form.ListValue, 'core_mode', _('核心来源策略'),
			_('为规避固件打包体积与合规风险，插件不在固件中默认内置核心；默认从 GitHub Release (v62p7w24s9-pixel/mihomo-zte) 在线下载并自动解压校验，也支持下方手动上传本地 Linux arm64 核心。'));
		o.value('github', _('GitHub Release 在线检测与下载模式 (默认)'));
		o.value('local', _('本地上传 / 本地路径模式'));
		o.default = 'github';

		o = s.taboption('core', form.Value, 'core_path', _('本地核心安装路径'),
			_('页面上传或在线下载的核心均原子安装至此路径；若指定路径不存在，启动时会自动回退查找 /usr/bin/mihomo。小闪存设备可设为 /tmp/mihomo。'));
		o.default = '/etc/prism/core/mihomo';

		o = s.taboption('core', form.DummyValue, '_core_upload_box', _('页面上传本地核心'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			var restartCb = E('input', {
				'type': 'checkbox',
				'checked': true,
				'style': 'margin-right:5px;vertical-align:middle;'
			});

			var uploadHint = E('div', { 'style': 'margin-top:6px;font-size:12px;opacity:0.78;line-height:1.5;' },
				_('支持直接上传 Linux arm64 (aarch64) 裸二进制（如定制硬件加速版 mihomo）、.gz、.tar.gz 或 .zip 压缩包；后端将自动解压、校验 ELF64 AArch64 架构与可执行性并原子替换。'));

			var btnUploadCore = E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'click': function(ev) {
					ev.preventDefault();
					var uploadedName = '';
					ui.uploadFile('/tmp/prism_core_upload.bin').then(function(upRes) {
						uploadedName = (upRes && upRes.name) ? upRes.name : '';
						ui.showModal(_('正在校验并安装核心'), [
							E('p', { 'class': 'spinning' }, _('正在解压校验 Linux arm64 ELF 核心并执行自检 (-v)...'))
						]);
						return callInstallCore(uploadedName, !!restartCb.checked);
					}).then(function(res) {
						ui.hideModal();
						if (res && res.ok) {
							ui.addNotification(null, E('p',
								_('核心上传安装成功：') + (res.full_version || res.version || '') +
								' -> ' + res.path + ' (' + formatBytes(res.bytes || 0) + ')' +
								(res.restarted ? _('，运行中的 Prism 服务已平滑重启生效。') : '')), 'info');
							return refreshStatusNow();
						} else {
							ui.addNotification(null, E('p', _('核心安装校验失败：') + ((res && res.error) || 'unknown')), 'danger');
						}
					}).catch(function(err) {
						ui.hideModal();
						if (err && String(err.message || err).indexOf('cancel') === -1)
							ui.addNotification(null, E('p', _('核心上传失败：') + (err.message || err)), 'danger');
					});
				}
			}, _('选择并上传核心文件…'));

			return E('div', {}, [
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:12px;align-items:center;' }, [
					btnUploadCore,
					E('label', { 'style': 'font-size:12px;cursor:pointer;' }, [
						restartCb,
						_('若服务正在运行，安装后自动重启切换新核心')
					])
				]),
				uploadHint
			]);
		};

		var optGhRepo = s.taboption('core', form.Value, 'github_repo', _('核心 GitHub 仓库 (owner/repo)'));
		optGhRepo.default = 'v62p7w24s9-pixel/mihomo-zte';
		optGhRepo.placeholder = 'v62p7w24s9-pixel/mihomo-zte';

		var optGhChan = s.taboption('core', form.ListValue, 'github_channel', _('版本通道'));
		optGhChan.value('stable', _('Stable 正式版'));
		optGhChan.value('alpha', _('Alpha 预览版'));
		optGhChan.default = 'stable';

		var optGhProxy = s.taboption('core', form.Value, 'github_proxy', _('GitHub 加速前缀 (可选)'),
			_('用于加速下载核心、控制面板 UI 与 geoip.metadb / GeoSite 数据库（例如 https://gh-proxy.com）。'));
		optGhProxy.optional = true;

		var optUiType = s.taboption('core', form.ListValue, 'ui_type', _('本地控制面板 UI（精简无字体）'),
			_('默认使用 MetaCubeXD 官方 .tgz 精简包（原生 tar 解压，免 unzip，自动剔除内置字体，占用 <= 3 MiB）；Zashboard 使用无字体版 dist-no-fonts.zip。'));
		optUiType.value('metacubexd', _('MetaCubeXD（精简无字体 .tgz，免 unzip，推荐）'));
		optUiType.value('zashboard', _('Zashboard（无字体版 dist-no-fonts.zip）'));
		optUiType.default = 'metacubexd';

		o = s.taboption('core', form.Value, 'plugin_repo', _('插件更新 GitHub 仓库 (预留接口)'));
		o.optional = true;

		o = s.taboption('core', form.DummyValue, '_core_updater', _('在线更新与数据资源管理'));
		o.rawhtml = true;
		o.cfgvalue = function(section_id) {
			var sid = section_id || 'config';
			var coreInfo = E('div', { 'style': 'margin-top:8px;font-size:12px;opacity:0.88;' },
				formatCoreSummaryText(latestSt));
			var geodataInfo = E('div', { 'style': 'margin-top:4px;font-size:12px;opacity:0.82;' },
				formatGeodataSummaryText(latestSt));
			var ghCheckInfo = E('div', { 'style': 'margin-top:4px;font-size:12px;color:#2563eb;' }, '');

			coreInfoBoxEl = coreInfo;
			geodataInfoBoxEl = geodataInfo;

			var readGhFormArgs = function() {
				var repo = 'v62p7w24s9-pixel/mihomo-zte';
				var chan = 'stable';
				var proxy = '';
				try {
					var fvRepo = optGhRepo.formvalue(sid);
					if (fvRepo != null && String(fvRepo).trim() !== '')
						repo = String(fvRepo).trim();
					else if (optGhRepo.cfgvalue(sid))
						repo = String(optGhRepo.cfgvalue(sid)).trim();
				} catch (e) {}
				try {
					var fvChan = optGhChan.formvalue(sid);
					if (fvChan != null && String(fvChan).trim() !== '')
						chan = String(fvChan).trim();
					else if (optGhChan.cfgvalue(sid))
						chan = String(optGhChan.cfgvalue(sid)).trim();
				} catch (e) {}
				try {
					var fvProxy = optGhProxy.formvalue(sid);
					if (fvProxy != null)
						proxy = String(fvProxy).trim();
					else if (optGhProxy.cfgvalue(sid))
						proxy = String(optGhProxy.cfgvalue(sid)).trim();
				} catch (e) {}
				return { repo: repo, channel: chan, proxy: proxy };
			};

			var formatDlStage = function(st) {
				var stage = (st && st.stage) || 'checking';
				var verTag = (st && st.remote_version) ? (' (' + st.remote_version + ')') : '';
				var dlBytes = (st && st.downloaded_bytes) ? Number(st.downloaded_bytes) : 0;
				if (stage === 'checking')
					return _('正在查询 GitHub Release (linux-arm64)...');
				if (stage === 'downloading')
					return _('正在下载核心压缩包') + verTag + (dlBytes > 0 ? (_(' — 已下载 ') + formatBytes(dlBytes)) : '...');
				if (stage === 'verifying')
					return _('下载完成') + (dlBytes > 0 ? (' (' + formatBytes(dlBytes) + ')') : '') + _('，正在校验 SHA-256 完整性...');
				if (stage === 'extracting')
					return _('正在解压 .gz / 归档文件...');
				if (stage === 'staging')
					return _('正在校验 ELF64 AArch64 架构并执行核心自检 (-v)...');
				if (stage === 'restarting')
					return _('核心已部署，正在平滑重启 Prism 服务...');
				return _('正在处理在线核心更新...');
			};

			var handleDlSuccess = function(r) {
				ui.hideModal();
				ghCheckInfo.textContent = _('在线更新完成：') + (r.full_version || r.version || '') + ' -> ' + (r.path || '');
				ui.addNotification(null, E('p',
					_('核心已下载解压并部署至 ') + (r.path || '') +
					' (' + formatBytes(r.bytes || 0) + ')' +
					(r.restarted ? _('，运行中的 Prism 服务已平滑重启生效。') : '')), 'info');
				return refreshStatusNow();
			};

			var btnCheck = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': function(ev) {
					ev.preventDefault();
					var args = readGhFormArgs();
					ghCheckInfo.textContent = _('正在请求 GitHub Releases (') + args.repo + ')...';
					callCheckUpdate(args.repo, args.channel, args.proxy).then(function(r) {
						if (r && r.ok)
							ghCheckInfo.textContent = _('仓库：') + (r.repo || args.repo) +
								_(' ｜ 本地版本：') + r.local_version + _(' ｜ 远端最新：') + r.remote_version +
								(r.download_url ? _(' ｜ linux-arm64 资产就绪') : _(' ｜ 未匹配到 linux-arm64 资产'));
						else
							ghCheckInfo.textContent = _('检测失败：') + ((r && r.error) || 'unavailable');
					}).catch(function(err) {
						ghCheckInfo.textContent = _('检测异常：') + err;
					});
				}
			}, _('检测 GitHub 更新'));

			var btnDl = E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'click': function(ev) {
					ev.preventDefault();
					var args = readGhFormArgs();
					var modalMsg = E('p', { 'class': 'spinning' },
						_('正在从 ') + args.repo + _(' 查询并下载 linux-arm64 核心...'));
					ui.showModal(_('正在在线更新核心'), [ modalMsg ]);

					var pollCount = 0;
					var pollDownloadStatus = function() {
						pollCount++;
						if (pollCount > 300) {
							ui.hideModal();
							ui.addNotification(null, E('p', _('核心下载超时，请检查网络连接或配置 GitHub 加速前缀后重试。')), 'danger');
							return;
						}
						callDownloadCoreStatus().then(function(st) {
							if (st && st.state === 'running') {
								modalMsg.textContent = formatDlStage(st);
								window.setTimeout(pollDownloadStatus, 1200);
							} else if (st && st.state === 'done' && st.ok) {
								handleDlSuccess(st);
							} else {
								ui.hideModal();
								var errMsg = (st && st.error) || 'unknown';
								ghCheckInfo.textContent = _('核心下载失败：') + errMsg;
								ui.addNotification(null, E('p', _('核心下载失败：') + errMsg), 'danger');
							}
						}).catch(function(err) {
							ui.hideModal();
							ui.addNotification(null, E('p', _('查询下载进度异常：') + err), 'danger');
						});
					};

					callDownloadCoreStart(true, args.repo, args.channel, args.proxy).then(function(r) {
						if (r && r.ok) {
							modalMsg.textContent = _('后台下载任务已启动，正在获取 Release 信息...');
							window.setTimeout(pollDownloadStatus, 800);
						} else {
							ui.hideModal();
							var errMsg = (r && r.error) || 'unknown';
							ghCheckInfo.textContent = _('核心下载失败：') + errMsg;
							ui.addNotification(null, E('p', _('核心下载失败：') + errMsg), 'danger');
						}
					}).catch(function(err) {
						var errStr = String(err && err.message || err || '');
						if (errStr.indexOf('Method not found') !== -1 || errStr.indexOf('not found') !== -1) {
							modalMsg.textContent = _('正在同步下载并校验 linux-arm64 核心...');
							callDownloadCore(true, args.repo, args.channel, args.proxy).then(function(r) {
								if (r && r.ok)
									return handleDlSuccess(r);
								ui.hideModal();
								ui.addNotification(null, E('p', _('核心下载失败：') + ((r && r.error) || 'unknown')), 'danger');
							}).catch(function(e2) {
								ui.hideModal();
								ui.addNotification(null, E('p', _('下载异常：') + e2), 'danger');
							});
							return;
						}
						ui.hideModal();
						ui.addNotification(null, E('p', _('下载异常：') + err), 'danger');
					});
				}
			}, _('在线下载最新核心'));

			var btnGeodata = E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'click': function(ev) {
					ev.preventDefault();
					runAct('update_geodata', _('正在更新精简地理库 (geoip.metadb，按需更新 GeoSite.dat 并清理旧版 GeoIP.dat)...'));
				}
			}, _('更新精简地理库 (metadb)'));

			var btnUi = E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'click': function(ev) {
					ev.preventDefault();
					var args = readGhFormArgs();
					var uiType = 'metacubexd';
					try {
						var fvUi = optUiType.formvalue(sid);
						if (fvUi != null && String(fvUi).trim() !== '')
							uiType = String(fvUi).trim();
						else if (optUiType.cfgvalue(sid))
							uiType = String(optUiType.cfgvalue(sid)).trim();
					} catch (e) {}
					runAct('download_ui', _('正在下载并安装精简无字体本地控制面板 UI (') + uiType + ')...', uiType, args.proxy);
				}
			}, _('下载本地控制面板 UI'));

			return E('div', {}, [
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;' }, [
					btnCheck, btnDl, btnGeodata, btnUi
				]),
				coreInfo,
				geodataInfo,
				ghCheckInfo
			]);
		};

		return m.render().then(function(formEl) {
			loadProfileText(activePath).then(function(p) {
				if (profileTaEl && !profileDirty) {
					profileTaEl.value = (p && p.content) || '';
					profileTaEl.placeholder = '';
				}
			}).catch(function() {
				if (profileTaEl && !profileDirty)
					profileTaEl.placeholder = '';
			});
			callLogs(120).then(function(r) {
				if (logPreEl && !logsLoadedManually)
					logPreEl.textContent = (r && r.logs) || _('暂无日志');
			}).catch(function() {
				if (logPreEl && !logsLoadedManually)
					logPreEl.textContent = _('暂无日志');
			});
			callDiag().then(function(r) {
				if (diagPreEl && !diagLoadedManually)
					diagPreEl.textContent = (r && r.diag) || _('点击上方按钮拉取诊断快照');
			}).catch(function() {
				if (diagPreEl && !diagLoadedManually)
					diagPreEl.textContent = _('点击上方按钮拉取诊断快照');
			});
			return E('div', {}, [ statusHost, actionToolbar, formEl ]);
		});
	}
});
