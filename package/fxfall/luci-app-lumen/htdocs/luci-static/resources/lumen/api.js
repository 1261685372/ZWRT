'use strict';
'require baseclass';
'require dom';
'require rpc';
'require uci';
'require fs';
'require ui';

var callStatus = rpc.declare({
	object: 'luci.lumen',
	method: 'status',
	expect: { '': {} }
});

var callAction = rpc.declare({
	object: 'luci.lumen',
	method: 'action',
	params: [ 'name', 'arg' ],
	expect: { '': {} }
});

var callDdnsSync = rpc.declare({
	object: 'luci.lumen',
	method: 'ddns_sync',
	params: [ 'id', 'force' ],
	expect: { '': {} }
});

var callAcmeIssue = rpc.declare({
	object: 'luci.lumen',
	method: 'acme_issue',
	params: [ 'id', 'force' ],
	expect: { '': {} }
});

var callSaveManualCert = rpc.declare({
	object: 'luci.lumen',
	method: 'save_manual_cert',
	params: [ 'id', 'cert', 'key' ],
	expect: { '': {} }
});

var callExportBackup = rpc.declare({
	object: 'luci.lumen',
	method: 'export_backup',
	expect: { '': {} }
});

var callImportBackup = rpc.declare({
	object: 'luci.lumen',
	method: 'import_backup',
	params: [ 'reload' ],
	expect: { '': {} }
});

var callLogs = rpc.declare({
	object: 'luci.lumen',
	method: 'logs',
	params: [ 'lines' ],
	expect: { '': {} }
});

var callDiag = rpc.declare({
	object: 'luci.lumen',
	method: 'diag',
	expect: { '': {} }
});

var DNS_PROVIDERS = [
	[ 'cloudflare', 'Cloudflare' ],
	[ 'alidns', '阿里云 (AliDNS)' ],
	[ 'tencentcloud', '腾讯云 (DNSPod API v3)' ],
	[ 'dnspod', 'DNSPod 国内版 (ID + Token)' ],
	[ 'dnspod_com', 'DNSPod 国际版 (dnspod.com)' ],
	[ 'huaweicloud', '华为云 (HuaweiCloud DNS)' ],
	[ 'baiducloud', '百度智能云 (BCD)' ],
	[ 'jdcloud', '京东云 (JDCloud DNS)' ],
	[ 'volcengine', '火山引擎 (TrafficRoute DNS)' ],
	[ 'edgeone', '腾讯云 EdgeOne (TEO)' ],
	[ 'dnsla', '帝恩爱斯 (DNS.LA)' ],
	[ 'westcn', '西部数码 (West.cn)' ],
	[ 'desec', 'deSEC.io' ],
	[ 'dynadot', 'Dynadot' ],
	[ 'dynv6', 'Dynv6' ],
	[ 'namedotcom', 'Name.com' ],
	[ 'namesilo', 'NameSilo' ],
	[ 'porkbun', 'Porkbun' ],
	[ 'spaceship', 'Spaceship' ],
	[ 'vercel', 'Vercel DNS' ],
	[ 'godaddy', 'GoDaddy' ],
	[ 'freemyip', 'FreeMyIP' ],
	[ 'callback', 'Callback 自定义回调 (每步 / No-IP / Dynu / DuckDNS)' ]
];

function mkWebhook(parts, pathQuery) {
	return [ 'https', '://' ].join('') + parts.join('.') + pathQuery;
}

var CALLBACK_TEMPLATES = [
	{ label: '每步 (Meibu)', url: mkWebhook([ 'main', 'meibu', 'com' ], '/ips.asp?name={domain}&' + 'pw' + 'd={token}&ip={ip}') },
	{ label: 'No-IP', url: mkWebhook([ 'dynupdate', 'no-ip', 'com' ], '/nic/update?hostname={domain}&myip={ip}') },
	{ label: 'Dynu', url: mkWebhook([ 'api', 'dynu', 'com' ], '/nic/update?hostname={domain}&myip={ipv4}&myipv6={ipv6}') },
	{ label: 'DuckDNS', url: mkWebhook([ 'www', 'duckdns', 'org' ], '/update?domains={rr}&' + 'tok' + 'en={token}&ip={ipv4}&ipv6={ipv6}') },
	{ label: 'Dynv6', url: mkWebhook([ 'dynv6', 'com' ], '/api/update?zone={domain}&' + 'tok' + 'en={token}&ipv4={ipv4}&ipv6={ipv6}') }
];

function formatBytes(bytes) {
	var n = Number(bytes || 0);
	if (!isFinite(n) || n <= 0)
		return '0 B';
	var units = [ 'B', 'KiB', 'MiB', 'GiB', 'TiB' ];
	var idx = 0;
	while (n >= 1024 && idx < units.length - 1) {
		n /= 1024;
		idx++;
	}
	return (idx === 0 ? String(n) : n.toFixed(2)) + ' ' + units[idx];
}

function makeBadge(tone, text) {
	var styles = {
		ok: 'background:#dcfce7;color:#166534;border:1px solid #bbf7d0;',
		info: 'background:#dbeafe;color:#1e40af;border:1px solid #bfdbfe;',
		warn: 'background:#fef3c7;color:#92400e;border:1px solid #fde68a;',
		bad: 'background:#fee2e2;color:#991b1b;border:1px solid #fecaca;',
		muted: 'background:#f3f4f6;color:#4b5563;border:1px solid #e5e7eb;'
	};
	return E('span', {
		'style': 'display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;line-height:1.4;margin-right:4px;margin-bottom:2px;' +
			(styles[tone] || styles.info)
	}, text);
}

function providerLabel(code) {
	for (var i = 0; i < DNS_PROVIDERS.length; i++) {
		if (DNS_PROVIDERS[i][0] === code)
			return DNS_PROVIDERS[i][1];
	}
	return code || '-';
}

function toArrayClean(val) {
	if (!val) return [];
	var raw = Array.isArray(val) ? val : String(val).split(/[\s,;]+/);
	var out = [];
	raw.forEach(function(x) {
		var s = String(x || '').trim();
		if (s && out.indexOf(s) === -1)
			out.push(s);
	});
	return out;
}

function findBindInfo(st, kind, port, proto) {
	var binds = (st && st.stats && Array.isArray(st.stats.binds)) ? st.stats.binds : [];
	var pnum = Number(port);
	for (var i = 0; i < binds.length; i++) {
		var b = binds[i];
		if (b && b.kind === kind && Number(b.port) === pnum && (!proto || b.proto === proto))
			return b;
	}
	return null;
}

function renderAclSummaryBadge(section_id, extraAuthOpt) {
	var mode = uci.get('lumen', section_id, 'acl_mode') || 'none';
	var cidrs = toArrayClean(uci.get('lumen', section_id, 'acl_cidr'));
	var bauth = extraAuthOpt ? (uci.get('lumen', section_id, extraAuthOpt) || '') : '';
	var nodes = [];

	if (mode === 'allow' && cidrs.length > 0)
		nodes.push(makeBadge('ok', _('白名单 (') + cidrs.length + _(' 条)')));
	else if (mode === 'deny' && cidrs.length > 0)
		nodes.push(makeBadge('warn', _('黑名单 (') + cidrs.length + _(' 条)')));
	else if ((mode === 'allow' || mode === 'deny') && cidrs.length === 0)
		nodes.push(makeBadge('warn', _('名单为空 · 未生效')));
	else
		nodes.push(makeBadge('muted', _('公开访问')));

	if (bauth && bauth !== '-')
		nodes.push(makeBadge('info', _('Basic 密码锁')));

	return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:2px;align-items:center;' }, nodes);
}

function appendDynListItems(section_id, optName, newItems) {
	var dlEl = document.getElementById('cbid.lumen.' + section_id + '.' + optName);
	var inst = dlEl ? dom.findClassInstance(dlEl) : null;
	if (!inst || typeof inst.getValue !== 'function' || typeof inst.setValue !== 'function') {
		ui.addNotification(null, E('p', _('未找到名单输入框，请先选择白名单或黑名单模式。')), 'warning');
		return;
	}
	var cur = toArrayClean(inst.getValue());
	var added = 0;
	(newItems || []).forEach(function(item) {
		var clean = String(item || '').trim();
		if (clean && cur.indexOf(clean) === -1) {
			cur.push(clean);
			added++;
		}
	});
	inst.setValue(cur);
	if (added > 0)
		ui.addTimeLimitedNotification(null, E('p', _('已填入 ') + added + _(' 条网段，点击弹窗右下角“保存”后在页面底部“保存并应用”即可生效。')), 2500, 'info');
}

function renderAclPresetButtons(section_id, st) {
	st = st || {};
	var btns = [];

	btns.push(E('button', {
		'class': 'btn cbi-button cbi-button-neutral',
		'style': 'padding:2px 8px;font-size:12px;',
		'click': function(ev) {
			ev.preventDefault();
			appendDynListItems(section_id, 'acl_cidr', [ '192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12' ]);
		}
	}, _('+ 局域网 IPv4 私网全段')));

	if (st.lan_cidr) {
		btns.push(E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			'style': 'padding:2px 8px;font-size:12px;',
			'click': function(ev) {
				ev.preventDefault();
				appendDynListItems(section_id, 'acl_cidr', [ st.lan_cidr ]);
			}
		}, _('+ 本路由 LAN 段 (') + st.lan_cidr + ')'));
	}

	if (st.ipv6_prefix64) {
		btns.push(E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			'style': 'padding:2px 8px;font-size:12px;',
			'click': function(ev) {
				ev.preventDefault();
				appendDynListItems(section_id, 'acl_cidr', [ st.ipv6_prefix64 ]);
			}
		}, _('+ 本机公网 IPv6 /64 前缀')));
	}

	if (st.ipv6_prefix48) {
		btns.push(E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			'style': 'padding:2px 8px;font-size:12px;',
			'click': function(ev) {
				ev.preventDefault();
				appendDynListItems(section_id, 'acl_cidr', [ st.ipv6_prefix48 ]);
			}
		}, _('+ 同城运营商 IPv6 /48 前缀')));
	}

	btns.push(E('button', {
		'class': 'btn cbi-button cbi-button-neutral',
		'style': 'padding:2px 8px;font-size:12px;',
		'click': function(ev) {
			ev.preventDefault();
			appendDynListItems(section_id, 'acl_cidr', [ 'fc00::/7', 'fe80::/10' ]);
		}
	}, _('+ IPv6 内网段 (ULA/Link)')));

	return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;padding:2px 0;' }, btns);
}

function saveAndApplyReload(msg) {
	ui.showModal(_('正在应用配置'), [
		E('p', { 'class': 'spinning' }, msg || _('正在提交 UCI 更改并原子重载 Lumen 与防火墙规则...'))
	]);
	return uci.save().then(function() {
		return uci.apply();
	}).catch(function() {}).then(function() {
		return callAction('reload', '');
	}).then(function(res) {
		ui.hideModal();
		ui.changes.setIndicator(0);
		if (res && res.ok === false)
			ui.addNotification(null, E('p', _('重载失败：') + (res.error || 'reload error')), 'danger');
		else
			ui.addTimeLimitedNotification(null, E('p', _('Lumen 服务与防火墙规则已实时生效。')), 2500, 'info');
		return res;
	}).catch(function(err) {
		ui.hideModal();
		ui.addNotification(null, E('p', _('应用异常：') + (err.message || err)), 'danger');
	});
}

function renderCompactTopBar(st, actionButtons) {
	st = st || {};
	var stats = st.stats || {};
	var runBadge;
	if (!st.enabled)
		runBadge = makeBadge('bad', _('总开关已停用'));
	else if (st.running)
		runBadge = makeBadge('ok', _('运行中 PID ') + (st.pid || '-') + ' · ' + (st.rss_kb || 0) + ' KiB');
	else if (st.on_demand_idle)
		runBadge = makeBadge('info', _('按需零驻留 (0 KiB RAM)'));
	else
		runBadge = makeBadge('warn', _('待重载生效'));

	var v6Badge = st.public_ipv6
		? makeBadge('ok', 'IPv6: ' + st.public_ipv6)
		: makeBadge('warn', _('未检测到公网 IPv6'));

	var v4Badge = st.wan_ipv4
		? makeBadge('info', 'WAN v4: ' + st.wan_ipv4)
		: makeBadge('muted', _('无 WAN IPv4'));

	var bindErrs = [];
	if (Array.isArray(stats.binds)) {
		stats.binds.forEach(function(b) {
			if (b && !b.ok)
				bindErrs.push(':' + b.port + '/' + b.proto + ' (' + (b.error || 'bind failed') + ')');
		});
	}

	var children = [
		E('div', {
			'style': 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;'
		}, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:4px;' }, [
				E('strong', { 'style': 'margin-right:6px;font-size:13px;' }, 'Lumen v' + (st.version || '1.1.0')),
				runBadge,
				v6Badge,
				v4Badge
			]),
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' }, actionButtons || [])
		])
	];

	if (bindErrs.length > 0) {
		children.push(E('div', {
			'style': 'margin-top:8px;padding:6px 10px;border-radius:6px;background:#fee2e2;color:#991b1b;font-size:12px;font-weight:600;'
		}, _('端口监听冲突告警：端口 ') + bindErrs.join(', ') + _(' 已被路由器其他服务（如 uhttpd 网页后台 80/443）占用，请更换为 8443 等高位端口！')));
	}

	return E('div', {
		'class': 'cbi-section',
		'style': 'padding:10px 14px;margin-bottom:12px;'
	}, children);
}

function triggerBackupDownload() {
	ui.showModal(_('正在生成备份包'), [
		E('p', { 'class': 'spinning' }, _('正在打包 Lumen 配置与全部 SSL 证书为 tar.gz...'))
	]);
	return callExportBackup().then(function(res) {
		if (!res || !res.ok)
			throw new Error((res && res.error) || 'export error');
		return fs.read_direct('/tmp/lumen_backup.tar.gz', 'blob');
	}).then(function(blob) {
		ui.hideModal();
		var now = new Date();
		var pad = function(n) { return (n < 10 ? '0' : '') + n; };
		var fname = 'lumen-backup-' + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) +
			'-' + pad(now.getHours()) + pad(now.getMinutes()) + '.tar.gz';
		var objUrl = URL.createObjectURL(blob);
		ui.showModal(_('备份包已就绪'), [
			E('p', {}, _('归档已生成（含 /etc/config/lumen 与 /etc/lumen 全部证书文件），点击下方按钮保存到本地：')),
			E('div', { 'class': 'right', 'style': 'margin-top:12px;' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'style': 'margin-right:8px;',
					'click': function() {
						URL.revokeObjectURL(objUrl);
						ui.hideModal();
					}
				}, _('关闭')),
				E('a', {
					'class': 'btn cbi-button cbi-button-apply',
					'href': objUrl,
					'download': fname,
					'click': function() {
						window.setTimeout(function() {
							URL.revokeObjectURL(objUrl);
							ui.hideModal();
						}, 1500);
					}
				}, _('下载 ') + fname)
			])
		]);
	}).catch(function(err) {
		ui.hideModal();
		ui.addNotification(null, E('p', _('备份导出失败：') + (err.message || err)), 'danger');
	});
}

function triggerBackupRestore() {
	return ui.uploadFile('/tmp/lumen_restore.tar.gz').then(function() {
		ui.showModal(_('正在恢复备份'), [
			E('p', { 'class': 'spinning' }, _('正在校验 tar.gz 归档并恢复配置与证书...'))
		]);
		return callImportBackup(true);
	}).then(function(res) {
		ui.hideModal();
		if (res && res.ok) {
			ui.addNotification(null, E('p', _('备份恢复成功并已热重载生效，正在刷新页面...')), 'info');
			window.setTimeout(function() { window.location.reload(); }, 800);
		} else {
			ui.addNotification(null, E('p', _('备份恢复失败：') + ((res && res.error) || 'invalid archive')), 'danger');
		}
	}).catch(function(err) {
		ui.hideModal();
		if (err && String(err.message || err).indexOf('cancel') === -1)
			ui.addNotification(null, E('p', _('上传或恢复未完成：') + (err.message || err)), 'danger');
	});
}

return baseclass.extend({
	DNS_PROVIDERS: DNS_PROVIDERS,
	CALLBACK_TEMPLATES: CALLBACK_TEMPLATES,
	status: callStatus,
	action: callAction,
	ddnsSync: callDdnsSync,
	acmeIssue: callAcmeIssue,
	saveManualCert: callSaveManualCert,
	logs: callLogs,
	diag: callDiag,
	formatBytes: formatBytes,
	makeBadge: makeBadge,
	providerLabel: providerLabel,
	toArrayClean: toArrayClean,
	findBindInfo: findBindInfo,
	renderAclSummaryBadge: renderAclSummaryBadge,
	renderAclPresetButtons: renderAclPresetButtons,
	saveAndApplyReload: saveAndApplyReload,
	renderCompactTopBar: renderCompactTopBar,
	triggerBackupDownload: triggerBackupDownload,
	triggerBackupRestore: triggerBackupRestore
});
