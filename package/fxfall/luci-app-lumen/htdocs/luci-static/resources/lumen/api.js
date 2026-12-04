'use strict';
'require baseclass';
'require rpc';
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
	[ 'dnspod', 'DNSPod 国内版 (Token)' ],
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
		ok: 'background:#dcfce7;color:#166534;',
		info: 'background:#dbeafe;color:#1e40af;',
		warn: 'background:#fef3c7;color:#92400e;',
		bad: 'background:#fee2e2;color:#991b1b;'
	};
	return E('span', {
		'style': 'display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;font-weight:600;margin-right:4px;margin-bottom:3px;' +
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

function triggerBackupDownload() {
	ui.showModal(_('正在生成备份包'), [
		E('p', { 'class': 'spinning' }, _('正在打包 Lumen 配置与证书目录为 tar.gz...'))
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
			E('p', {}, _('归档已生成（包含 UCI 配置与全部 SSL 证书文件），请点击下方按钮保存到本地：')),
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
				}, _('保存 ') + fname)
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
	triggerBackupDownload: triggerBackupDownload,
	triggerBackupRestore: triggerBackupRestore
});
