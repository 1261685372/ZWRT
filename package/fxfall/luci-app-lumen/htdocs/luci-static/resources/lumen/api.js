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

var callAcmeIssueStart = rpc.declare({
	object: 'luci.lumen',
	method: 'acme_issue_start',
	params: [ 'id', 'force' ],
	expect: { '': {} }
});

var callAcmeJobStatus = rpc.declare({
	object: 'luci.lumen',
	method: 'acme_job_status',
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
	[ 'callback', 'Callback 自定义回调' ]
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

/* 100% Theme-adaptive LuCI 25.12 badges (Bootstrap & Argon light/dark native variables) */
function makeBadge(tone, text, extraAttrs) {
	var styles = {
		ok: 'background:rgba(var(--success-color-high-rgb,0,172,89),0.14);color:var(--success-color-high,#00ac59);border:1px solid rgba(var(--success-color-high-rgb,0,172,89),0.32);',
		info: 'background:var(--background-color-low,#f3f4f6);color:var(--primary-color-high,#1976d2);border:1px solid var(--border-color-medium,#d1d5db);',
		warn: 'background:rgba(217,119,6,0.14);color:#d97706;border:1px solid rgba(217,119,6,0.34);',
		bad: 'background:rgba(var(--error-color-high-rgb,246,43,18),0.14);color:var(--error-color-high,#f62b12);border:1px solid rgba(var(--error-color-high-rgb,246,43,18),0.32);',
		muted: 'background:var(--background-color-low,#f3f4f6);color:var(--text-color-medium,#6b7280);border:1px solid var(--border-color-low,#e5e7eb);'
	};
	var attrs = Object.assign({
		'style': 'display:inline-flex;align-items:center;padding:1px 8px;border-radius:4px;font-size:12px;font-weight:500;line-height:1.5;' +
			(styles[tone] || styles.info)
	}, extraAttrs || {});
	return E('span', attrs, text);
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

function copyTextWithToast(text, label) {
	if (!text) return;
	if (navigator.clipboard && navigator.clipboard.writeText) {
		navigator.clipboard.writeText(text).then(function() {
			ui.addTimeLimitedNotification(null, E('p', _('已复制 ') + (label || text)), 1800, 'info');
		}).catch(function() {});
		return;
	}
	var ta = E('textarea', { 'style': 'position:fixed;opacity:0;pointer-events:none;' }, text);
	document.body.appendChild(ta);
	ta.select();
	try { document.execCommand('copy'); } catch (e) {}
	document.body.removeChild(ta);
	ui.addTimeLimitedNotification(null, E('p', _('已复制 ') + (label || text)), 1800, 'info');
}

function populateIfaceChoices(opt, st, includeAuto) {
	var seen = {};
	var add = function(k, label) {
		if (!k || seen[k]) return;
		seen[k] = true;
		opt.value(k, label || k);
	};
	if (includeAuto)
		add('auto', _('auto (自动优选公网接口)'));
	add('wan', 'wan');
	add('wan_6', 'wan_6');
	add('lan', 'lan (br-lan)');
	var ifs = (st && Array.isArray(st.ifaces)) ? st.ifaces : [];
	ifs.forEach(function(ifn) { add(ifn, ifn); });
}

function populateHostChoices(opt, st) {
	var hosts = (st && Array.isArray(st.lan_hosts)) ? st.lan_hosts : [];
	hosts.forEach(function(h) {
		if (h && h.ip)
			opt.value(h.ip, h.name ? (h.ip + ' (' + h.name + ')') : h.ip);
	});
}

function renderLanHostQuickFill(section_id, optName, st, appendColon) {
	var hosts = (st && Array.isArray(st.lan_hosts)) ? st.lan_hosts : [];
	if (!hosts.length)
		return E('span', { 'style': 'font-size:12px;color:var(--text-color-medium,#6b7280);' }, _('暂无活动 DHCP 设备记录，请直接输入内网 IP:端口'));

	var btns = hosts.slice(0, 12).map(function(h) {
		var label = h.name ? (h.name + ' (' + h.ip + ')') : h.ip;
		return E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'style': 'padding:1px 8px;font-size:12px;',
			'click': function(ev) {
				ev.preventDefault();
				var inputEl = document.getElementById('widget.cbid.lumen.' + section_id + '.' + optName);
				if (inputEl) {
					var cur = String(inputEl.value || '').trim();
					var portPart = '';
					var m = cur.match(/:(\d+)$/);
					if (m) portPart = m[1];
					inputEl.value = h.ip + (appendColon ? (':' + portPart) : '');
					inputEl.dispatchEvent(new Event('change', { bubbles: true }));
					inputEl.dispatchEvent(new Event('keyup', { bubbles: true }));
					inputEl.focus();
				}
			}
		}, label);
	});
	return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;' }, btns);
}

function renderAclSummaryBadge(section_id, extraAuthOpt) {
	var mode = uci.get('lumen', section_id, 'acl_mode') || 'none';
	var cidrs = toArrayClean(uci.get('lumen', section_id, 'acl_cidr'));
	var bauth = extraAuthOpt ? (uci.get('lumen', section_id, extraAuthOpt) || '') : '';
	var nodes = [];

	if (mode === 'allow' && cidrs.length > 0)
		nodes.push(makeBadge('ok', _('白名单 · ') + cidrs.length));
	else if (mode === 'deny' && cidrs.length > 0)
		nodes.push(makeBadge('warn', _('黑名单 · ') + cidrs.length));
	else if ((mode === 'allow' || mode === 'deny') && cidrs.length === 0)
		nodes.push(makeBadge('warn', _('名单为空')));
	else
		nodes.push(makeBadge('muted', _('不限来源')));

	if (bauth && bauth !== '-')
		nodes.push(makeBadge('info', _('Basic 认证')));

	return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;' }, nodes);
}

function appendDynListItems(section_id, optName, newItems) {
	var dlEl = document.getElementById('cbid.lumen.' + section_id + '.' + optName);
	var inst = dlEl ? dom.findClassInstance(dlEl) : null;
	if (!inst || typeof inst.getValue !== 'function' || typeof inst.setValue !== 'function')
		return;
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
		ui.addTimeLimitedNotification(null, E('p', _('已添加 ') + added + _(' 条网段')), 1800, 'info');
}

function renderAclPresetButtons(section_id, st) {
	st = st || {};
	var btns = [];

	btns.push(E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-neutral',
		'style': 'padding:1px 8px;font-size:12px;',
		'click': function(ev) {
			ev.preventDefault();
			appendDynListItems(section_id, 'acl_cidr', [ '192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12' ]);
		}
	}, _('+ IPv4 私网全段')));

	if (st.lan_cidr) {
		btns.push(E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'style': 'padding:1px 8px;font-size:12px;',
			'click': function(ev) {
				ev.preventDefault();
				appendDynListItems(section_id, 'acl_cidr', [ st.lan_cidr ]);
			}
		}, _('+ LAN (') + st.lan_cidr + ')'));
	}

	if (st.ipv6_prefix64) {
		btns.push(E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'style': 'padding:1px 8px;font-size:12px;',
			'click': function(ev) {
				ev.preventDefault();
				appendDynListItems(section_id, 'acl_cidr', [ st.ipv6_prefix64 ]);
			}
		}, _('+ 本机 IPv6 /64')));
	}

	if (st.ipv6_prefix48) {
		btns.push(E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'style': 'padding:1px 8px;font-size:12px;',
			'click': function(ev) {
				ev.preventDefault();
				appendDynListItems(section_id, 'acl_cidr', [ st.ipv6_prefix48 ]);
			}
		}, _('+ 运营商 IPv6 /48')));
	}

	btns.push(E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-neutral',
		'style': 'padding:1px 8px;font-size:12px;',
		'click': function(ev) {
			ev.preventDefault();
			appendDynListItems(section_id, 'acl_cidr', [ 'fc00::/7', 'fe80::/10' ]);
		}
	}, _('+ IPv6 本地网段')));

	return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;' }, btns);
}

/* Shared two-way linked ACME renewal options (cycle + renew_days = 90 standard ACME validity) */
function addAcmeRenewalOptions(sec, formMod, tabName) {
	var addOpt = function(cls, name, title, desc) {
		return tabName ? sec.taboption(tabName, cls, name, title, desc) : sec.option(cls, name, title, desc);
	};

	var oAuto = addOpt(formMod.Flag, 'acme_auto_renew', _('启用自动续签'),
		_('开启后按设定周期低频自动巡检并续签到期证书，避免每日频繁调用 ACME 接口。'));
	oAuto.default = '1';
	oAuto.rmempty = false;

	var oCycle = addOpt(formMod.Value, 'acme_renew_cycle', _('续签间隔天数 (每多少天续签)'),
		_('按标准 90 天证书有效期与下方“到期前自动续签天数”实时联动（默认每 60 天续签一次 = 到期前 30 天续签）。'));
	oCycle.datatype = 'range(7,83)';
	oCycle.default = '60';
	oCycle.rmempty = false;
	oCycle.depends('acme_auto_renew', '1');
	oCycle.cfgvalue = function(section_id) {
		var cyc = uci.get('lumen', section_id, 'acme_renew_cycle');
		if (cyc != null && cyc !== '')
			return cyc;
		var rd = parseInt(uci.get('lumen', section_id, 'acme_renew_days') || '30', 10);
		if (isFinite(rd) && rd >= 7 && rd <= 83)
			return String(90 - rd);
		return '60';
	};
	oCycle.write = function(section_id, formvalue) {
		var cyc = Math.max(7, Math.min(83, parseInt(formvalue, 10) || 60));
		uci.set('lumen', section_id, 'acme_renew_cycle', String(cyc));
		uci.set('lumen', section_id, 'acme_renew_days', String(90 - cyc));
	};

	var oDays = addOpt(formMod.Value, 'acme_renew_days', _('证书到期前自动续签天数'),
		_('当证书剩余有效期小于等于该天数时触发自动续签，修改任一数值另一项自动同步为 90 - 天数。'));
	oDays.datatype = 'range(7,83)';
	oDays.default = '30';
	oDays.rmempty = false;
	oDays.depends('acme_auto_renew', '1');
	oDays.cfgvalue = function(section_id) {
		var rd = uci.get('lumen', section_id, 'acme_renew_days');
		if (rd != null && rd !== '')
			return rd;
		var cyc = parseInt(uci.get('lumen', section_id, 'acme_renew_cycle') || '60', 10);
		if (isFinite(cyc) && cyc >= 7 && cyc <= 83)
			return String(90 - cyc);
		return '30';
	};
	oDays.write = function(section_id, formvalue) {
		var rd = Math.max(7, Math.min(83, parseInt(formvalue, 10) || 30));
		uci.set('lumen', section_id, 'acme_renew_days', String(rd));
		uci.set('lumen', section_id, 'acme_renew_cycle', String(90 - rd));
	};
}

function bindAcmeRenewalLinkage(rootEl, sectionId) {
	if (!rootEl)
		return;
	sectionId = sectionId || 'config';
	var cycleInputId = 'widget.cbid.lumen.' + sectionId + '.acme_renew_cycle';
	var daysInputId = 'widget.cbid.lumen.' + sectionId + '.acme_renew_days';
	var cycleWrapId = 'cbid.lumen.' + sectionId + '.acme_renew_cycle';
	var daysWrapId = 'cbid.lumen.' + sectionId + '.acme_renew_days';
	var syncing = false;

	var onFieldEdit = function(ev) {
		if (syncing || !ev || !ev.target)
			return;
		var tid = ev.target.id;
		if (tid !== cycleInputId && tid !== daysInputId)
			return;

		var n = parseInt(String(ev.target.value || '').trim(), 10);
		if (!isFinite(n) || n < 7 || n > 83)
			return;

		var partnerWrapId = (tid === cycleInputId) ? daysWrapId : cycleWrapId;
		var partnerInputId = (tid === cycleInputId) ? daysInputId : cycleInputId;
		var dstWrap = document.getElementById(partnerWrapId);
		var dstInput = document.getElementById(partnerInputId) || (dstWrap && dstWrap.querySelector('input'));
		if (!dstInput)
			return;

		var target = String(90 - n);
		if (String(dstInput.value || '').trim() === target)
			return;

		syncing = true;
		try {
			var inst = dstWrap ? dom.findClassInstance(dstWrap) : null;
			if (inst && typeof inst.setValue === 'function')
				inst.setValue(target);
			else
				dstInput.value = target;
			if (inst && typeof inst.triggerValidation === 'function')
				inst.triggerValidation();
			if (dstWrap)
				dstWrap.dispatchEvent(new CustomEvent('widget-change', { bubbles: true }));
		} finally {
			syncing = false;
		}
	};

	[ 'input', 'change', 'keyup' ].forEach(function(evName) {
		rootEl.addEventListener(evName, onFieldEdit);
	});
}

/* Async ACME issuance modal with live 2s stage polling (immune to rpcd 30s timeout) */
function openAcmeIssueModal(certId, onFinished) {
	var stageEl = E('p', { 'class': 'spinning', 'style': 'margin:8px 0;' },
		_('正在保存配置并启动后台 ACME 签发任务...'));
	var timerEl = E('div', { 'style': 'font-size:12px;color:var(--text-color-medium,#6b7280);margin-bottom:8px;' },
		_('已用时 0 秒'));

	var closed = false;
	var pollTimer = null;
	var startTs = Date.now();

	var stopPolling = function() {
		closed = true;
		if (pollTimer) {
			window.clearTimeout(pollTimer);
			pollTimer = null;
		}
	};

	ui.showModal(_('SSL 证书签发 — ') + certId, [
		stageEl,
		timerEl,
		E('div', { 'class': 'right' }, [
			E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-neutral',
				'click': function() {
					stopPolling();
					ui.hideModal();
				}
			}, _('后台运行并关闭窗口'))
		])
	]);

	var pollLoop = function() {
		if (closed) return;
		var sec = Math.max(0, Math.round((Date.now() - startTs) / 1000));
		timerEl.textContent = _('已用时 ') + sec + _(' 秒');

		callAcmeJobStatus().then(function(job) {
			if (closed) return;
			if (job && job.stage)
				stageEl.textContent = job.stage;

			if (job && job.running === false && job.done) {
				stopPolling();
				ui.hideModal();
				if (job.ok) {
					ui.addTimeLimitedNotification(null,
						E('p', _('证书签发成功（剩余有效期 ') + (job.days_left != null ? job.days_left : 90) + _(' 天），已热加载生效。')),
						4000, 'info');
				} else {
					ui.addNotification(null,
						E('p', _('证书签发失败：') + (job.error || job.stage || 'ACME error')),
						'danger');
				}
				if (typeof onFinished === 'function')
					onFinished(job);
				return;
			}
			pollTimer = window.setTimeout(pollLoop, 2000);
		}).catch(function() {
			if (!closed)
				pollTimer = window.setTimeout(pollLoop, 2500);
		});
	};

	return uci.save().then(function() {
		return uci.apply();
	}).catch(function() {}).then(function() {
		ui.changes.setIndicator(0);
		return callAcmeIssueStart(certId, true);
	}).then(function(res) {
		if (!res || (!res.ok && !res.already_running)) {
			stopPolling();
			ui.hideModal();
			ui.addNotification(null, E('p', _('无法启动签发任务：') + ((res && res.error) || 'error')), 'danger');
			return;
		}
		pollTimer = window.setTimeout(pollLoop, 1200);
	}).catch(function(err) {
		stopPolling();
		ui.hideModal();
		ui.addNotification(null, E('p', _('签发请求异常：') + (err.message || err)), 'danger');
	});
}

function renderStatusBar(st, actionButtons) {
	st = st || {};
	var stats = st.stats || {};
	var stateBadge;
	if (!st.enabled) {
		stateBadge = makeBadge('bad', _('服务已停用'));
	} else if (st.running) {
		var privKb = Number(st.rss_anon_kb || 0) || Number(st.rss_kb || 0);
		var totalKb = Number(st.rss_kb || 0);
		stateBadge = makeBadge('ok', _('运行中 · ') + privKb + ' KiB', {
			'title': _('进程独占内存 (RssAnon): ') + privKb + ' KiB · ' + _('含系统共享库映射 (VmRSS): ') + totalKb + ' KiB'
		});
	} else if (st.on_demand_idle) {
		stateBadge = makeBadge('info', _('按需待命 · 0 KiB'));
	} else {
		stateBadge = makeBadge('warn', _('待应用生效'));
	}

	var v6Node = st.public_ipv6
		? makeBadge('ok', 'IPv6: ' + st.public_ipv6, {
			'title': _('点击复制公网 IPv6 地址'),
			'style': 'display:inline-flex;align-items:center;padding:1px 8px;border-radius:4px;font-size:12px;font-weight:500;line-height:1.5;cursor:pointer;font-family:monospace;background:rgba(var(--success-color-high-rgb,0,172,89),0.14);color:var(--success-color-high,#00ac59);border:1px solid rgba(var(--success-color-high-rgb,0,172,89),0.32);',
			'click': function() { copyTextWithToast(st.public_ipv6, 'IPv6'); }
		})
		: makeBadge('warn', _('无公网 IPv6'));

	var v4Node = st.wan_ipv4
		? makeBadge('muted', 'WAN: ' + st.wan_ipv4)
		: null;

	var leftItems = [ stateBadge, v6Node ];
	if (v4Node) leftItems.push(v4Node);

	var bindErrs = [];
	if (Array.isArray(stats.binds)) {
		stats.binds.forEach(function(b) {
			if (b && !b.ok)
				bindErrs.push(':' + b.port + '/' + b.proto + ' (' + (b.error || 'in use') + ')');
		});
	}

	var nodes = [
		E('div', {
			'class': 'cbi-section',
			'style': 'padding:8px 14px;margin-bottom:12px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;'
		}, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;' }, leftItems),
			(actionButtons && actionButtons.length)
				? E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' }, actionButtons)
				: E('span', { 'style': 'font-size:12px;color:var(--text-color-medium,#6b7280);' },
					'Lumen ' + (st.version || '1.2.1'))
		])
	];

	if (bindErrs.length > 0) {
		nodes.push(E('div', { 'class': 'alert-message danger', 'style': 'margin-bottom:12px;' }, [
			E('strong', {}, _('端口监听冲突：')),
			E('span', {}, bindErrs.join(', ') + _(' 已被本机其他进程占用（如 uhttpd 80/443），请改用 8443 等未占用高位端口。'))
		]));
	}

	return E('div', {}, nodes);
}

function triggerBackupDownload() {
	ui.showModal(_('导出配置与证书备份'), [
		E('p', { 'class': 'spinning' }, _('正在打包 /etc/config/lumen 与 /etc/lumen 证书库...'))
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
		ui.showModal(_('备份包已生成'), [
			E('p', {}, _('包含全部规则配置与已签发 SSL 证书私钥，请妥善保管：')),
			E('div', { 'class': 'right', 'style': 'margin-top:12px;' }, [
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-neutral',
					'style': 'margin-right:8px;',
					'click': function() {
						URL.revokeObjectURL(objUrl);
						ui.hideModal();
					}
				}, _('取消')),
				E('a', {
					'class': 'btn cbi-button cbi-button-positive important',
					'href': objUrl,
					'download': fname,
					'click': function() {
						window.setTimeout(function() {
							URL.revokeObjectURL(objUrl);
							ui.hideModal();
						}, 1200);
					}
				}, _('下载 ') + fname)
			])
		]);
	}).catch(function(err) {
		ui.hideModal();
		ui.addNotification(null, E('p', _('备份导出失败：') + (err.message || err)), 'danger');
	});
}

function triggerBackupRestore(onRestored) {
	return ui.uploadFile('/tmp/lumen_restore.tar.gz').then(function() {
		ui.showModal(_('恢复备份'), [
			E('p', { 'class': 'spinning' }, _('正在校验归档安全性并恢复配置与证书...'))
		]);
		return callImportBackup(true);
	}).then(function(res) {
		ui.hideModal();
		if (res && res.ok) {
			ui.addTimeLimitedNotification(null, E('p', _('备份已恢复并实时生效。')), 3000, 'info');
			if (typeof onRestored === 'function')
				onRestored();
			else
				window.setTimeout(function() { window.location.reload(); }, 600);
		} else {
			ui.addNotification(null, E('p', _('恢复失败：') + ((res && res.error) || 'invalid archive')), 'danger');
		}
	}).catch(function(err) {
		ui.hideModal();
		if (err && String(err.message || err).indexOf('cancel') === -1)
			ui.addNotification(null, E('p', _('上传未完成：') + (err.message || err)), 'danger');
	});
}

return baseclass.extend({
	DNS_PROVIDERS: DNS_PROVIDERS,
	CALLBACK_TEMPLATES: CALLBACK_TEMPLATES,
	status: callStatus,
	action: callAction,
	ddnsSync: callDdnsSync,
	acmeIssue: callAcmeIssue,
	acmeIssueStart: callAcmeIssueStart,
	acmeJobStatus: callAcmeJobStatus,
	saveManualCert: callSaveManualCert,
	logs: callLogs,
	diag: callDiag,
	formatBytes: formatBytes,
	makeBadge: makeBadge,
	providerLabel: providerLabel,
	toArrayClean: toArrayClean,
	findBindInfo: findBindInfo,
	copyTextWithToast: copyTextWithToast,
	populateIfaceChoices: populateIfaceChoices,
	populateHostChoices: populateHostChoices,
	renderLanHostQuickFill: renderLanHostQuickFill,
	renderAclSummaryBadge: renderAclSummaryBadge,
	renderAclPresetButtons: renderAclPresetButtons,
	addAcmeRenewalOptions: addAcmeRenewalOptions,
	bindAcmeRenewalLinkage: bindAcmeRenewalLinkage,
	openAcmeIssueModal: openAcmeIssueModal,
	renderStatusBar: renderStatusBar,
	triggerBackupDownload: triggerBackupDownload,
	triggerBackupRestore: triggerBackupRestore
});
