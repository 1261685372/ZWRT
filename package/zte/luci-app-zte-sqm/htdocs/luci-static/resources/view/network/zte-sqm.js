'use strict';
'require view';
'require dom';
'require poll';
'require fs';
'require ui';
'require uci';
'require rpc';
'require form';
'require network';
'require tools.widgets as widgets';

var CUSTOM_OAF_PATH = '/etc/sqm-npu/custom_oaf.cfg';

var callUciCommit = rpc.declare({
	object: 'uci',
	method: 'commit',
	params: [ 'config' ],
	reject: true
});

var QUEUE_META = [
	{ q: 0, name: 'Q0 · 控制与实时通话', short: '控制/通话', color: '#ef4444' },
	{ q: 1, name: 'Q1 · 游戏对战与会议', short: '游戏/会议', color: '#f97316' },
	{ q: 2, name: 'Q2 · 即时社交通讯',   short: '社交通讯', color: '#eab308' },
	{ q: 3, name: 'Q3 · 直播与优先网页', short: '直播/网页', color: '#10b981' },
	{ q: 4, name: 'Q4 · 影音流媒与常规', short: '影音流媒', color: '#06b6d4' },
	{ q: 5, name: 'Q5 · 长视频缓冲流',   short: '视频缓冲', color: '#3b82f6' },
	{ q: 6, name: 'Q6 · 云盘与高速下载', short: '高速下载', color: '#6366f1' },
	{ q: 7, name: 'Q7 · BT/P2P 后台让路', short: 'P2P后台', color: '#94a3b8' }
];

var PIE_PALETTE = [
	'#2563eb', '#f97316', '#10b981', '#8b5cf6', '#06b6d4',
	'#ec4899', '#eab308', '#14b8a6', '#6366f1', '#ef4444',
	'#84cc16', '#64748b'
];

var WEIGHT_PRESETS = [
	{ id: 'smart',   label: '智能均衡推荐', weights: [245760, 65536, 65536, 16384, 16384, 16384, 4096, 1536] },
	{ id: 'esports', label: '电竞超低延迟', weights: [262143, 131072, 65536, 16384, 16384, 8192, 3072, 1536] },
	{ id: 'stream',  label: '直播影音优先', weights: [196608, 65536, 49152, 32768, 32768, 24576, 4096, 1536] },
	{ id: 'equal',   label: '八队列均分',   weights: [16384,  16384, 16384, 16384, 16384, 16384, 16384, 16384] }
];

function matchWeightPreset(weightsArr, ignoreQ0) {
	if (!Array.isArray(weightsArr) || weightsArr.length < 8)
		return null;
	var startIdx = ignoreQ0 ? 1 : 0;
	for (var i = 0; i < WEIGHT_PRESETS.length; i++) {
		var pr = WEIGHT_PRESETS[i];
		var ok = true;
		for (var q = startIdx; q < 8; q++) {
			if (Number(weightsArr[q]) !== Number(pr.weights[q])) {
				ok = false;
				break;
			}
		}
		if (ok)
			return pr.id;
	}
	return null;
}

var WEEKDAY_ITEMS = [
	{ bit: 1, val: '1', label: '周一' },
	{ bit: 2, val: '2', label: '周二' },
	{ bit: 3, val: '3', label: '周三' },
	{ bit: 4, val: '4', label: '周四' },
	{ bit: 5, val: '5', label: '周五' },
	{ bit: 6, val: '6', label: '周六' },
	{ bit: 0, val: '0', label: '周日' }
];

function fmtBytes(b) {
	var n = Number(b) || 0;
	if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
	if (n >= 1048576)    return (n / 1048576).toFixed(1) + ' MB';
	if (n >= 1024)       return (n / 1024).toFixed(1) + ' KB';
	return n + ' B';
}

function fmtKbps(kbps) {
	var k = Number(kbps) || 0;
	if (k <= 0) return _('Unlimited');
	if (k >= 1000000) return (k / 1000000).toFixed(2) + ' Gbps';
	if (k >= 1000)    return (k / 1000).toFixed(k % 1000 === 0 ? 0 : 1) + ' Mbps';
	return Math.round(k) + ' kbps';
}

function fmtLiveRateKbps(kbps) {
	var k = Number(kbps) || 0;
	if (k <= 0) return '0 kbps';
	if (k >= 1000000) return (k / 1000000).toFixed(2) + ' Gbps';
	if (k >= 1000)    return (k / 1000).toFixed(1) + ' Mbps';
	return Math.round(k) + ' kbps';
}

function fmtCompactNum(n) {
	var v = Number(n) || 0;
	if (v >= 1000000) return (v / 1000000).toFixed(1) + 'M';
	if (v >= 1000)    return (v / 1000).toFixed(1) + 'K';
	return String(v);
}

function localTodayYmd() {
	var d = new Date();
	var pad = function(x) { return (x < 10 ? '0' : '') + x; };
	return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function resolveSafeTodayYmd(hist) {
	var raw = String((hist && hist.today) || '').trim();
	if (/^\d{4}-\d{2}-\d{2}$/.test(raw) && raw >= '2024-01-01' && raw <= '2099-12-31')
		return raw;
	return localTodayYmd();
}

function shiftYmd(ymdStr, deltaDays) {
	var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymdStr || ''));
	if (!m) return ymdStr || '';
	var dt = new Date(Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10) + (Number(deltaDays) || 0)));
	var pad = function(x) { return (x < 10 ? '0' : '') + x; };
	return dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(dt.getUTCDate());
}

function fmtHistTs(tsSec) {
	var t = Number(tsSec) || 0;
	if (t <= 0) return '尚未落盘';
	var d = new Date(t * 1000);
	var pad = function(x) { return (x < 10 ? '0' : '') + x; };
	return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function fmtFlushInterval(min) {
	var m = Number(min);
	if (!m || m <= 0) return '仅跨日/关机';
	if (m % 60 === 0) return '每 ' + (m / 60) + 'h';
	return '每 ' + m + 'm';
}

function cleanAppLabel(raw) {
	var s = String(raw == null ? '' : raw).trim();
	s = s.replace(/^(?:自定义|扩展)\s*[·\-_/]\s*/, '');
	s = s.replace(/[_-]app\d+$/i, '').trim();
	s = s.replace(/\s*·\s*([^·]+?)[_-]app\d+$/i, ' · $1');
	return s || '网络应用';
}

function fmtDuration(sec) {
	var s = Math.max(0, Math.floor(Number(sec) || 0));
	if (s <= 0) return '< 1秒';
	if (s < 60) return s + '秒';
	var m = Math.floor(s / 60), rs = s % 60;
	if (m < 60) return m + '分' + (rs > 0 ? (rs + '秒') : '');
	var h = Math.floor(m / 60), rm = m % 60;
	return h + '小时' + (rm > 0 ? (rm + '分') : '');
}

var ALL_CAT_DEFS = [
	{ id: 1, name: '游戏对战', color: '#ef4444' },
	{ id: 2, name: '实时通话', color: '#f97316' },
	{ id: 3, name: '直播互动', color: '#eab308' },
	{ id: 4, name: '影音流媒', color: '#10b981' },
	{ id: 5, name: '社交通讯', color: '#06b6d4' },
	{ id: 6, name: '网页资讯', color: '#2563eb' },
	{ id: 7, name: '办公协作', color: '#8b5cf6' },
	{ id: 8, name: '云盘同步', color: '#ec4899' },
	{ id: 9, name: '高速下载', color: '#6366f1' },
	{ id: 10, name: '代理隧道', color: '#14b8a6' },
	{ id: 11, name: 'P2P雷区', color: '#94a3b8' },
	{ id: 12, name: '系统控制', color: '#64748b' }
];

function slotToTimeRange(slot) {
	var s = Math.max(0, Math.min(47, Number(slot) || 0));
	var sh = Math.floor(s / 2), sm = (s % 2) * 30;
	var eh = Math.floor((s + 1) / 2), em = ((s + 1) % 2) * 30;
	var pad = function(x) { return (x < 10 ? '0' : '') + x; };
	return pad(sh) + ':' + pad(sm) + '–' + (eh === 24 ? '24:00' : pad(eh) + ':' + pad(em));
}

function daysMaskText(mask) {
	var m = (Number(mask) || 0) & 0x7f;
	if (m === 0x7f) return '每天';
	if (m === 0x3e) return '工作日 (周一至周五)';
	if (m === 0x41) return '周末 (周六/周日)';
	var out = [];
	WEEKDAY_ITEMS.forEach(function(w) {
		if (m & (1 << w.bit)) out.push(w.label);
	});
	return out.length ? out.join(' ') : '未选星期';
}

function weekdaysStrText(raw) {
	var s = String(raw || 'all').trim().toLowerCase();
	if (!s || s === 'all' || s === '*') return '每天';
	if (s === 'weekdays' || s === 'workdays' || s === '1,2,3,4,5') return '工作日';
	if (s === 'weekend' || s === 'weekends' || s === '0,6' || s === '6,0' || s === '6,7') return '周末';
	var mask = 0;
	s.split(/[\s,]+/).forEach(function(tok) {
		var d = parseInt(tok, 10);
		if (!isNaN(d)) {
			if (d === 7) d = 0;
			if (d >= 0 && d <= 6) mask |= (1 << d);
		}
	});
	return daysMaskText(mask);
}

function svgEl(tag, attrs, children) {
	var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
	if (attrs) {
		Object.keys(attrs).forEach(function(k) {
			if (attrs[k] !== null && attrs[k] !== undefined)
				el.setAttribute(k, String(attrs[k]));
		});
	}
	if (Array.isArray(children)) {
		children.forEach(function(c) {
			if (c) el.appendChild(c);
		});
	} else if (typeof children === 'string') {
		el.textContent = children;
	}
	return el;
}

var STYLESHEET = (function() {
	var lightTokens = [
		'color-scheme:light;',
		'--zsqm-surface:#ffffff;',
		'--zsqm-surface-alt:#f8fafc;',
		'--zsqm-surface-subtle:#f1f5f9;',
		'--zsqm-surface-hover:#eff6ff;',
		'--zsqm-surface-active:#eff6ff;',
		'--zsqm-input-bg:#ffffff;',
		'--zsqm-text:#0f172a;',
		'--zsqm-text-sec:#334155;',
		'--zsqm-text-muted:#475569;',
		'--zsqm-border:#cbd5e1;',
		'--zsqm-border-soft:#e2e8f0;',
		'--zsqm-bar-track:#e2e8f0;',
		'--zsqm-accent:#2563eb;',
		'--zsqm-accent-text:#1d4ed8;',
		'--zsqm-accent-border:#3b82f6;',
		'--zsqm-teal:#0f766e;',
		'--zsqm-teal-bg:#ccfbf1;',
		'--zsqm-teal-border:#5eead4;',
		'--zsqm-teal-fg:#0f766e;',
		'--zsqm-ok-bg:#dcfce7;',
		'--zsqm-ok-border:#86efac;',
		'--zsqm-ok-fg:#166534;',
		'--zsqm-warn-bg:#fef3c7;',
		'--zsqm-warn-border:#fcd34d;',
		'--zsqm-warn-fg:#92400e;',
		'--zsqm-err-bg:#fee2e2;',
		'--zsqm-err-border:#fca5a5;',
		'--zsqm-err-fg:#991b1b;',
		'--zsqm-info-bg:#dbeafe;',
		'--zsqm-info-border:#93c5fd;',
		'--zsqm-info-fg:#1e40af;',
		'--zsqm-purple-bg:#ede9fe;',
		'--zsqm-purple-border:#c4b5fd;',
		'--zsqm-purple-fg:#5b21b6;',
		'--zsqm-neutral-bg:#f1f5f9;',
		'--zsqm-neutral-border:#cbd5e1;',
		'--zsqm-neutral-fg:#334155;',
		'--zsqm-btn-pri-bg:#1d4ed8;',
		'--zsqm-btn-ok-bg:#0f766e;',
		'--zsqm-btn-err-bg:#b91c1c;',
		'--zsqm-btn-on-solid:#ffffff;',
		'--zsqm-qbar-ok:#10b981;',
		'--zsqm-qbar-err:#ef4444;'
	].join('');

	var darkTokens = [
		'color-scheme:dark;',
		'--zsqm-surface:#1e2430;',
		'--zsqm-surface-alt:#252d3b;',
		'--zsqm-surface-subtle:#2b3445;',
		'--zsqm-surface-hover:#283548;',
		'--zsqm-surface-active:#1d3254;',
		'--zsqm-input-bg:#151b26;',
		'--zsqm-text:#f1f5f9;',
		'--zsqm-text-sec:#cbd5e1;',
		'--zsqm-text-muted:#94a3b8;',
		'--zsqm-border:#3b475c;',
		'--zsqm-border-soft:#2e384b;',
		'--zsqm-bar-track:#334155;',
		'--zsqm-accent:#60a5fa;',
		'--zsqm-accent-text:#93c5fd;',
		'--zsqm-accent-border:#60a5fa;',
		'--zsqm-teal:#5eead4;',
		'--zsqm-teal-bg:#11383b;',
		'--zsqm-teal-border:#1f6f75;',
		'--zsqm-teal-fg:#5eead4;',
		'--zsqm-ok-bg:#133629;',
		'--zsqm-ok-border:#226349;',
		'--zsqm-ok-fg:#86efac;',
		'--zsqm-warn-bg:#3b2a12;',
		'--zsqm-warn-border:#78531a;',
		'--zsqm-warn-fg:#fcd34d;',
		'--zsqm-err-bg:#3f1a22;',
		'--zsqm-err-border:#7f2d3c;',
		'--zsqm-err-fg:#fca5a5;',
		'--zsqm-info-bg:#172e54;',
		'--zsqm-info-border:#2b528f;',
		'--zsqm-info-fg:#93c5fd;',
		'--zsqm-purple-bg:#2b1f4a;',
		'--zsqm-purple-border:#523b8a;',
		'--zsqm-purple-fg:#d8b4fe;',
		'--zsqm-neutral-bg:#2b3445;',
		'--zsqm-neutral-border:#475569;',
		'--zsqm-neutral-fg:#e2e8f0;',
		'--zsqm-btn-pri-bg:#1d4ed8;',
		'--zsqm-btn-ok-bg:#0f766e;',
		'--zsqm-btn-err-bg:#b91c1c;',
		'--zsqm-btn-on-solid:#ffffff;',
		'--zsqm-qbar-ok:#34d399;',
		'--zsqm-qbar-err:#f87171;'
	].join('');

	return [
		'.zsqm-wrap, .zsqm-modal { ' + lightTokens + ' color-scheme: light; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }',
		'@media (prefers-color-scheme: dark) { :root:not([data-darkmode="false"]):not([data-argon-mode="light"]) .zsqm-wrap, :root:not([data-darkmode="false"]):not([data-argon-mode="light"]) .zsqm-modal { ' + darkTokens + ' color-scheme: dark; } }',
		':root[data-darkmode="true"] .zsqm-wrap, :root[data-darkmode="true"] .zsqm-modal, :root[data-argon-mode="dark"] .zsqm-wrap, :root[data-argon-mode="dark"] .zsqm-modal, body.dark .zsqm-wrap, body.dark .zsqm-modal, .dark-mode .zsqm-wrap, .dark-mode .zsqm-modal { ' + darkTokens + ' color-scheme: dark; }',
		'.zsqm-wrap { background:transparent; color:var(--zsqm-text); margin-bottom:18px; }',
		'.zsqm-wrap a, .zsqm-modal a { color:var(--zsqm-accent-text); text-decoration:none; }',
		'.zsqm-wrap a:hover, .zsqm-modal a:hover { text-decoration:underline; }',
		'.zsqm-wrap label, .zsqm-modal label { color:inherit; }',
		'.zsqm-hero { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding:12px 16px; border-radius:12px; background:var(--zsqm-surface); color:var(--zsqm-text); border:1px solid var(--zsqm-border); margin-bottom:14px; box-shadow:0 1px 3px rgba(15,23,42,0.06); }',
		'.zsqm-hero-title { font-size:17px; font-weight:700; letter-spacing:0.2px; display:flex; flex-wrap:wrap; align-items:center; gap:10px; color:var(--zsqm-text); }',
		'.zsqm-pill { display:inline-flex; align-items:center; gap:5px; padding:3px 10px; border-radius:999px; font-size:12px; font-weight:600; }',
		'.zsqm-pill-ok { background:var(--zsqm-ok-bg); color:var(--zsqm-ok-fg); border:1px solid var(--zsqm-ok-border); }',
		'.zsqm-pill-warn { background:var(--zsqm-warn-bg); color:var(--zsqm-warn-fg); border:1px solid var(--zsqm-warn-border); }',
		'.zsqm-pill-off { background:var(--zsqm-neutral-bg); color:var(--zsqm-neutral-fg); border:1px solid var(--zsqm-neutral-border); }',
		'.zsqm-nav { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(165px,100%),1fr)); gap:10px; margin-bottom:16px; }',
		'.zsqm-tab { cursor:pointer; padding:12px 14px; border-radius:12px; background:var(--zsqm-surface); color:var(--zsqm-text); border:1.5px solid var(--zsqm-border); transition:all 0.16s ease; display:flex; flex-direction:column; gap:4px; }',
		'.zsqm-tab:hover { background:var(--zsqm-surface-hover); color:var(--zsqm-text); border-color:var(--zsqm-accent-border); transform:translateY(-1px); }',
		'.zsqm-tab.is-active { background:var(--zsqm-surface-active); color:var(--zsqm-text); border-color:var(--zsqm-accent); box-shadow:0 4px 12px rgba(37,99,235,0.12); }',
		'.zsqm-tab-head { font-size:13.5px; font-weight:700; color:var(--zsqm-text); display:flex; justify-content:space-between; align-items:center; gap:6px; }',
		'.zsqm-tab-meta { font-size:11.5px; color:var(--zsqm-text-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
		'.zsqm-kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(215px,100%),1fr)); gap:12px; margin-bottom:14px; }',
		'.zsqm-card { background:var(--zsqm-surface); color:var(--zsqm-text); border:1px solid var(--zsqm-border); border-radius:12px; padding:15px 16px; box-shadow:0 1px 3px rgba(15,23,42,0.06); }',
		'.zsqm-kpi-lbl { font-size:12px; color:var(--zsqm-text-muted); font-weight:600; margin-bottom:6px; }',
		'.zsqm-kpi-val { font-size:19px; font-weight:700; color:var(--zsqm-text); line-height:1.25; }',
		'.zsqm-kpi-foot { font-size:11.5px; color:var(--zsqm-text-muted); margin-top:6px; }',
		'.zsqm-sec-hd { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; margin-bottom:12px; }',
		'.zsqm-sec-title { font-size:14.5px; font-weight:700; color:var(--zsqm-text); }',
		'.zsqm-qrow { display:grid; grid-template-columns:172px 1fr 100px 92px; align-items:center; gap:10px; padding:7px 6px; border-radius:6px; background:var(--zsqm-surface); color:var(--zsqm-text); border-bottom:1px dashed var(--zsqm-border-soft); font-size:12.5px; }',
		'.zsqm-qrow:last-child { border-bottom:none; }',
		'.zsqm-bar-bg { height:9px; border-radius:999px; background:var(--zsqm-bar-track); overflow:hidden; }',
		'.zsqm-bar-fill { height:100%; border-radius:999px; transition:width 0.25s ease; }',
		'.zsqm-chips { display:flex; flex-wrap:wrap; gap:8px; }',
		'.zsqm-chip { display:inline-flex; align-items:center; gap:6px; padding:5px 10px; border-radius:8px; font-size:12px; background:var(--zsqm-surface-subtle); color:var(--zsqm-text); border:1px solid var(--zsqm-border); }',
		'.zsqm-chip-cust { background:var(--zsqm-warn-bg); color:var(--zsqm-warn-fg); border-color:var(--zsqm-warn-border); }',
		'.zsqm-chip-cat { display:inline-flex; align-items:center; gap:5px; padding:4px 9px; border-radius:6px; background:var(--zsqm-surface); color:var(--zsqm-text); border:1px solid var(--zsqm-border); font-size:12px; cursor:pointer; }',
		'.zsqm-chip-app { display:inline-flex; align-items:center; gap:5px; padding:4px 9px; border-radius:6px; background:var(--zsqm-info-bg); color:var(--zsqm-info-fg); border:1px solid var(--zsqm-info-border); font-size:12px; cursor:pointer; }',
		'.zsqm-mac-layout { display:grid; grid-template-columns:300px 1fr; gap:14px; align-items:start; }',
		'@media (max-width: 920px) { .zsqm-mac-layout { grid-template-columns:1fr; } .zsqm-qrow { grid-template-columns:135px 1fr 84px; } .zsqm-qrow > :nth-child(4) { display:none; } }',
		'.zsqm-dev-list { display:flex; flex-direction:column; gap:8px; max-height:540px; overflow-y:auto; padding-right:2px; }',
		'.zsqm-dev-item { cursor:pointer; padding:10px 12px; border-radius:10px; border:1.5px solid var(--zsqm-border); background:var(--zsqm-surface); color:var(--zsqm-text); transition:all 0.14s ease; }',
		'.zsqm-dev-item:hover { background:var(--zsqm-surface-hover); color:var(--zsqm-text); border-color:var(--zsqm-accent-border); }',
		'.zsqm-dev-item.is-selected { background:var(--zsqm-surface-active); color:var(--zsqm-text); border-color:var(--zsqm-accent); }',
		'.zsqm-pie-grid { display:grid; grid-template-columns:220px 1fr; gap:18px; align-items:center; }',
		'@media (max-width: 680px) { .zsqm-pie-grid { grid-template-columns:1fr; justify-items:center; } }',
		'.zsqm-legend-row { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 8px; border-radius:8px; font-size:12.5px; background:var(--zsqm-surface); color:var(--zsqm-text); }',
		'.zsqm-legend-row:nth-child(odd) { background:var(--zsqm-surface-alt); color:var(--zsqm-text); }',
		'.zsqm-legend-click { cursor:pointer; transition:background .15s ease, transform .12s ease; border-radius:8px; padding:6px 8px; }',
		'.zsqm-legend-click:hover { background:var(--zsqm-surface-hover); color:var(--zsqm-text); }',
		'.zsqm-badge { display:inline-flex; align-items:center; gap:4px; padding:2px 7px; border-radius:6px; font-size:11px; font-weight:600; }',
		'.zsqm-b-vip { background:var(--zsqm-ok-bg); color:var(--zsqm-ok-fg); border:1px solid var(--zsqm-ok-border); }',
		'.zsqm-b-low { background:var(--zsqm-warn-bg); color:var(--zsqm-warn-fg); border:1px solid var(--zsqm-warn-border); }',
		'.zsqm-b-blk { background:var(--zsqm-err-bg); color:var(--zsqm-err-fg); border:1px solid var(--zsqm-err-border); }',
		'.zsqm-b-p2p { background:var(--zsqm-purple-bg); color:var(--zsqm-purple-fg); border:1px solid var(--zsqm-purple-border); }',
		'.zsqm-tag { display:inline-flex; align-items:center; gap:4px; padding:2px 7px; border-radius:5px; font-size:11.5px; font-weight:600; }',
		'.zsqm-tag-ok { background:var(--zsqm-ok-bg); color:var(--zsqm-ok-fg); border:1px solid var(--zsqm-ok-border); }',
		'.zsqm-tag-warn { background:var(--zsqm-warn-bg); color:var(--zsqm-warn-fg); border:1px solid var(--zsqm-warn-border); }',
		'.zsqm-tag-err { background:var(--zsqm-err-bg); color:var(--zsqm-err-fg); border:1px solid var(--zsqm-err-border); }',
		'.zsqm-tag-info { background:var(--zsqm-info-bg); color:var(--zsqm-info-fg); border:1px solid var(--zsqm-info-border); }',
		'.zsqm-tag-purple { background:var(--zsqm-purple-bg); color:var(--zsqm-purple-fg); border:1px solid var(--zsqm-purple-border); }',
		'.zsqm-tag-teal { background:var(--zsqm-teal-bg); color:var(--zsqm-teal-fg); border:1px solid var(--zsqm-teal-border); }',
		'.zsqm-tag-neutral { background:var(--zsqm-neutral-bg); color:var(--zsqm-neutral-fg); border:1px solid var(--zsqm-neutral-border); }',
		'.zsqm-subpanel { padding:10px 12px; border-radius:10px; background:var(--zsqm-surface-alt); color:var(--zsqm-text); border:1px solid var(--zsqm-border-soft); }',
		'.zsqm-callout-warn { display:flex; flex-wrap:wrap; gap:12px; padding:9px 12px; border-radius:8px; background:var(--zsqm-warn-bg); color:var(--zsqm-warn-fg); border:1px solid var(--zsqm-warn-border); font-size:12px; }',
		'.zsqm-unmanaged { padding:9px 12px; border-radius:10px; background:var(--zsqm-surface-alt); color:var(--zsqm-text-sec); border:1px dashed var(--zsqm-border); margin-bottom:10px; display:flex; align-items:center; gap:8px; flex-wrap:wrap; }',
		'.zsqm-svg-lbl { fill:var(--zsqm-text-muted); }',
		'.zsqm-svg-val { fill:var(--zsqm-text); }',
		'.zsqm-text-accent { color:var(--zsqm-accent-text); }',
		'.zsqm-text-teal { color:var(--zsqm-teal); }',
		'.zsqm-text-ok { color:var(--zsqm-ok-fg); }',
		'.zsqm-text-err { color:var(--zsqm-err-fg); }',
		'.zsqm-text-sec { color:var(--zsqm-text-sec); }',
		'.zsqm-textarea { width:100%; min-height:240px; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:12.5px; line-height:1.55; padding:12px; border-radius:10px; background:var(--zsqm-input-bg); color:var(--zsqm-text); border:1px solid var(--zsqm-border); box-sizing:border-box; }',
		'.zsqm-btn-row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }',
		'.zsqm-table-wrap { width:100%; overflow-x:auto; -webkit-overflow-scrolling:touch; }',
		'.zsqm-table { width:100%; border-collapse:collapse; font-size:12.5px; color:var(--zsqm-text); }',
		'.zsqm-table th { text-align:left; padding:8px 10px; background:var(--zsqm-surface); color:var(--zsqm-text-muted); border-bottom:1.5px solid var(--zsqm-border); font-weight:600; white-space:normal; }',
		'.zsqm-table td { padding:8px 10px; background:transparent; color:var(--zsqm-text); border-bottom:1px solid var(--zsqm-border-soft); vertical-align:middle; white-space:normal; }',
		'.zsqm-flow-ep-col { min-width:160px; max-width:320px; }',
		'.zsqm-flow-ep { font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:12px; line-height:1.4; white-space:normal; word-break:break-all; overflow-wrap:anywhere; }',
		'.zsqm-hist-bar { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; margin-bottom:14px; }',
		'.zsqm-date-in { padding:4px 8px; border-radius:6px; border:1px solid var(--zsqm-border); font-size:12.5px; background-color:var(--zsqm-input-bg); color:var(--zsqm-text); height:auto; min-height:30px; line-height:1.4; margin:0; max-width:100%; min-width:0; box-sizing:border-box; }',
		'.zsqm-day-strip { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; }',
		'.zsqm-day-pill { cursor:pointer; padding:4px 8px; border-radius:8px; border:1px solid var(--zsqm-border); background:var(--zsqm-surface-subtle); color:var(--zsqm-text); font-size:11.5px; display:inline-flex; gap:6px; align-items:center; }',
		'.zsqm-day-pill:hover { border-color:var(--zsqm-accent); background:var(--zsqm-surface-hover); color:var(--zsqm-text); }',
		'.zsqm-cat-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(175px,100%),1fr)); gap:8px; margin-top:12px; }',
		'.zsqm-cat-tile { padding:9px 11px; border-radius:10px; border:1px solid var(--zsqm-border-soft); background:var(--zsqm-surface-alt); color:var(--zsqm-text); cursor:pointer; transition:border-color .15s ease, box-shadow .15s ease, background .15s ease; }',
		'.zsqm-cat-tile:hover { border-color:var(--zsqm-accent); background:var(--zsqm-surface-hover); color:var(--zsqm-text); box-shadow:0 2px 8px rgba(37,99,235,0.10); }',
		'.zsqm-ctl-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr)); gap:12px; margin-top:12px; }',
		'.zsqm-ctl-card { padding:13px 14px; border-radius:12px; border:1px solid var(--zsqm-border); background:var(--zsqm-surface); color:var(--zsqm-text); display:flex; flex-direction:column; gap:8px; }',
		'.zsqm-qbar { height:6px; border-radius:999px; background:var(--zsqm-bar-track); overflow:hidden; margin-top:4px; }',
		'.zsqm-qbar-fill { height:100%; border-radius:999px; transition:width .25s ease; }',
		'.zsqm-muted { color:var(--zsqm-text-muted); font-size:12px; }',
		'.zsqm-wrap .cbi-button, .zsqm-modal .cbi-button { background:var(--zsqm-surface-subtle) !important; color:var(--zsqm-text) !important; border:1px solid var(--zsqm-border) !important; border-radius:7px; padding:5px 12px; height:auto; min-height:30px; line-height:1.35; font-size:12.5px; font-weight:600; text-transform:none; box-shadow:none; }',
		'.zsqm-wrap .cbi-button:not(.cbi-button-action):not(.cbi-button-add):not(.cbi-button-apply):not(.cbi-button-save):not(.cbi-button-positive):not(.cbi-button-remove):not(.cbi-button-negative):hover, .zsqm-modal .cbi-button:not(.cbi-button-action):not(.cbi-button-add):not(.cbi-button-apply):not(.cbi-button-save):not(.cbi-button-positive):not(.cbi-button-remove):not(.cbi-button-negative):hover { background:var(--zsqm-surface-hover) !important; color:var(--zsqm-text) !important; border-color:var(--zsqm-accent-border) !important; }',
		'.zsqm-wrap .cbi-button.cbi-button-action, .zsqm-modal .cbi-button.cbi-button-action, .zsqm-wrap .cbi-button.cbi-button-add, .zsqm-modal .cbi-button.cbi-button-add { background:var(--zsqm-btn-pri-bg) !important; color:var(--zsqm-btn-on-solid) !important; border-color:var(--zsqm-btn-pri-bg) !important; }',
		'.zsqm-wrap .cbi-button.cbi-button-apply, .zsqm-modal .cbi-button.cbi-button-apply, .zsqm-wrap .cbi-button.cbi-button-save, .zsqm-modal .cbi-button.cbi-button-save, .zsqm-wrap .cbi-button.cbi-button-positive, .zsqm-modal .cbi-button.cbi-button-positive { background:var(--zsqm-btn-ok-bg) !important; color:var(--zsqm-btn-on-solid) !important; border-color:var(--zsqm-btn-ok-bg) !important; }',
		'.zsqm-wrap .cbi-button.cbi-button-remove, .zsqm-modal .cbi-button.cbi-button-remove, .zsqm-wrap .cbi-button.cbi-button-negative, .zsqm-modal .cbi-button.cbi-button-negative { background:var(--zsqm-btn-err-bg) !important; color:var(--zsqm-btn-on-solid) !important; border-color:var(--zsqm-btn-err-bg) !important; }',
		'.zsqm-wrap .cbi-button.cbi-button-action:hover, .zsqm-modal .cbi-button.cbi-button-action:hover, .zsqm-wrap .cbi-button.cbi-button-add:hover, .zsqm-modal .cbi-button.cbi-button-add:hover, .zsqm-wrap .cbi-button.cbi-button-apply:hover, .zsqm-modal .cbi-button.cbi-button-apply:hover, .zsqm-wrap .cbi-button.cbi-button-save:hover, .zsqm-modal .cbi-button.cbi-button-save:hover, .zsqm-wrap .cbi-button.cbi-button-positive:hover, .zsqm-modal .cbi-button.cbi-button-positive:hover, .zsqm-wrap .cbi-button.cbi-button-remove:hover, .zsqm-modal .cbi-button.cbi-button-remove:hover, .zsqm-wrap .cbi-button.cbi-button-negative:hover, .zsqm-modal .cbi-button.cbi-button-negative:hover { filter:brightness(0.92); color:var(--zsqm-btn-on-solid) !important; }',
		'.zsqm-wrap .zsqm-btn-sm, .zsqm-modal .zsqm-btn-sm { min-width:auto !important; width:auto !important; height:auto !important; min-height:0 !important; line-height:1.35 !important; padding:4px 10px !important; font-size:12px !important; white-space:nowrap; }',
		'.zsqm-wrap input.cbi-input-text, .zsqm-wrap select.cbi-input-select, .zsqm-modal input:not([type="checkbox"]):not([type="radio"]):not(.cbi-button), .zsqm-modal select, .zsqm-modal textarea { background-color:var(--zsqm-input-bg); color:var(--zsqm-text); border:1px solid var(--zsqm-border); border-radius:6px; padding:5px 8px; height:auto; min-height:32px; line-height:1.4; max-width:100%; min-width:0; box-sizing:border-box; }',
		'.zsqm-wrap select.cbi-input-select, .zsqm-modal select, .zsqm-field select { background-color:var(--zsqm-input-bg) !important; background-image:url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'12\' height=\'12\' viewBox=\'0 0 12 12\'%3E%3Cpath fill=\'%2364748b\' d=\'M2.5 4.5 6 8l3.5-3.5z\'/%3E%3C/svg%3E") !important; background-repeat:no-repeat !important; background-position:right 8px center !important; background-size:12px 12px !important; padding:5px 28px 5px 8px !important; min-height:32px; height:auto !important; line-height:1.4 !important; appearance:none; -webkit-appearance:none; }',
		'.zsqm-wrap select option, .zsqm-modal select option { background-color:var(--zsqm-surface); color:var(--zsqm-text); }',
		'.zsqm-wrap input[type="checkbox"], .zsqm-modal input[type="checkbox"], .zsqm-wrap input[type="radio"], .zsqm-modal input[type="radio"] { width:15px !important; height:15px !important; min-width:15px !important; min-height:15px !important; padding:0 !important; margin:0 !important; flex:0 0 auto; }',
		'#modal_overlay > .modal.zsqm-modal { display:flex; flex-direction:column; align-items:stretch; flex-wrap:nowrap; width:min(680px, calc(100% - 1rem)); max-width:calc(100% - 1rem); max-height:calc(100vh - 5.5rem); max-height:calc(100dvh - 5.5rem); margin:0.75rem auto; padding:14px 16px; background:var(--zsqm-surface); color:var(--zsqm-text); border:1px solid var(--zsqm-border); border-radius:10px; overflow:hidden; box-sizing:border-box; }',
		'#modal_overlay > .modal.zsqm-modal-wide { width:min(880px, calc(100% - 1rem)); max-width:calc(100% - 1rem); }',
		'.zsqm-modal > h4 { flex:0 0 auto; margin:0 0 10px 0; color:var(--zsqm-text); font-size:15px; font-weight:700; line-height:1.35; }',
		'.zsqm-modal > .zsqm-modal-body, .zsqm-modal-body { flex:1 1 auto; min-height:0; min-width:0; overflow-y:auto; overflow-x:hidden; padding-right:2px; margin-bottom:0; display:flex; flex-direction:column; gap:10px; color:var(--zsqm-text); }',
		'.zsqm-modal > .zsqm-modal-foot, .zsqm-modal-foot { flex:0 0 auto; float:none; display:flex; flex-wrap:wrap; justify-content:flex-end; align-items:center; gap:8px; margin:10px 0 0 0; padding-top:10px; border-top:1px solid var(--zsqm-border-soft); }',
		'.zsqm-form-grid-2 { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; }',
		'.zsqm-field { display:flex; flex-direction:column; gap:4px; min-width:0; font-size:12.5px; color:var(--zsqm-text-sec); }',
		'.zsqm-field input:not([type="checkbox"]):not([type="radio"]):not(.cbi-button), .zsqm-field select, .zsqm-field textarea { width:100%; max-width:100%; min-width:0; box-sizing:border-box; background-color:var(--zsqm-input-bg); color:var(--zsqm-text); border:1px solid var(--zsqm-border); }',
		'.zsqm-modal .zsqm-table th, .zsqm-modal .zsqm-table td { padding:7px 8px; }',
		'@media (max-width: 640px) { .zsqm-form-grid-2 { grid-template-columns:1fr; } #modal_overlay > .modal.zsqm-modal { padding:12px; max-height:calc(100vh - 5rem); max-height:calc(100dvh - 5rem); margin:0.5rem auto; } .zsqm-modal .zsqm-table, .zsqm-modal .zsqm-table tbody { display:block; width:100%; } .zsqm-modal .zsqm-table thead { display:none; } .zsqm-modal .zsqm-table tr { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:6px 10px; padding:8px 0; border-bottom:1px solid var(--zsqm-border-soft); } .zsqm-modal .zsqm-table td { display:block; padding:0; border-bottom:none; white-space:normal !important; } }'
	].join('\n');
})();

return view.extend({
	activePanel: 'overview',
	selectedMac: 'ALL',
	pieDimension: 'app',
	histRangeMode: 'today',
	histStart: '',
	histEnd: '',
	connFilter: '',
	pollPaused: false,
	weightDraft: null,
	lastStatus: null,
	lastMacSnap: null,
	lastConns: null,
	mapWrap: null,
	devListScrollTop: 0,
	devListHovered: false,
	devListHoldUntil: 0,
	clientOrderKeys: null,
	panelReqSeq: 0,
	netAliasMap: {},

	execJson: function(args, fallback) {
		return fs.exec_direct('/usr/sbin/sqm-npu-ctl', args, 'json').then(function(res) {
			return (res && typeof res === 'object') ? res : (fallback || {});
		}).catch(function() {
			return fallback || {};
		});
	},

	commitSqmUci: function() {
		return uci.save().then(function() {
			return uci.changes();
		}).then(function(changes) {
			if (!changes || !changes['sqm-npu'] || !changes['sqm-npu'].length)
				return;
			return callUciCommit('sqm-npu').then(function() {
				return ui.changes && typeof ui.changes.init === 'function'
					? ui.changes.init() : null;
			});
		});
	},

	syncFormMapField: function(optName, val, isFlag, skipUci) {
		if (!skipUci)
			uci.set('sqm-npu', 'wan', optName, String(val));
		if (typeof document === 'undefined') return;
		var cbid = 'cbid.sqm-npu.wan.' + optName;
		var wid = 'widget.' + cbid;
		var el = document.getElementById(wid) ||
		         document.querySelector('[name="' + cbid + '"]') ||
		         document.querySelector('[data-field="' + cbid + '"] input');
		if (!el) return;
		if (isFlag || el.type === 'checkbox') {
			el.checked = (String(val) === '1' || val === true);
		} else {
			el.value = String(val);
		}
	},

	buildNetAliasMap: function(nets) {
		var map = {};
		(Array.isArray(nets) ? nets : []).forEach(function(net) {
			if (!net || typeof net.getName !== 'function')
				return;
			var name = String(net.getName() || '').trim();
			if (!name) return;
			var dev = (typeof net.getL3Device === 'function' && net.getL3Device()) ||
			          (typeof net.getDevice === 'function' && net.getDevice());
			var devName = dev && typeof dev.getName === 'function' ? String(dev.getName() || '').trim() : '';
			if (devName && devName.charAt(0) !== '@')
				map['@' + name] = devName;
		});
		return map;
	},

	resolveWanAlias: function(val) {
		var s = String(val || '').trim();
		if (!s) return '';
		if (s.charAt(0) === '@')
			return (this.netAliasMap && this.netAliasMap[s]) || '';
		return s;
	},

	load: function() {
		var self = this;
		return Promise.all([
			uci.load('sqm-npu'),
			self.execJson(['status'], {}),
			self.execJson(['mac-snap'], { available: false, clients: [], rules: [] }),
			L.resolveDefault(fs.read_direct(CUSTOM_OAF_PATH), ''),
			L.resolveDefault(network.getNetworks(), [])
		]);
	},

	resolveShaperRates: function(st) {
		var cfg = (st && st.config) || {};
		var active = !!(st && (st.experimental_sqm === 'Y' || Number(cfg.enabled) > 0));
		if (!active)
			return { ul: 0, dl: 0, active: false };
		var ar = (st && st.autorate) || {};
		if (ar.running && (Number(ar.ul_kbps) > 0 || Number(ar.dl_kbps) > 0))
			return { ul: Number(ar.ul_kbps) || 0, dl: Number(ar.dl_kbps) || 0, active: true };
		var shapers = (st && Array.isArray(st.shapers)) ? st.shapers : [];
		var portShapers = shapers.filter(function(sh) {
			return sh && (sh.queue === 'port' || Number(sh.queue) === 8) && String(sh.iface || '').trim();
		});
		var hasPon = portShapers.some(function(sh) { return String(sh.iface || '').trim() === 'pon'; });
		var wanPhys = String(cfg.wan_phys || '').trim();
		var rawWan = String(cfg.wan_dev || '').trim();
		if (!wanPhys && rawWan && rawWan !== 'auto' &&
		    rawWan.indexOf('pppoe-') !== 0 && rawWan.charAt(0) !== '@')
			wanPhys = rawWan.split('.')[0];
		if (!wanPhys && hasPon)
			wanPhys = 'pon';
		var ul = 0, dl = 0, eth0Fallback = 0;
		portShapers.forEach(function(sh) {
			var ifn = String(sh.iface || '').trim();
			var rate = Number(sh.rate_kbps) || 0;
			if (!ifn) return;
			if (wanPhys && ifn === wanPhys) {
				ul = rate;
			} else if (ifn.indexOf('lan') === 0) {
				dl = rate;
			} else if (ifn === 'eth0' && (hasPon || (wanPhys && wanPhys !== 'eth0'))) {
				eth0Fallback = rate;
			} else if (!wanPhys && !ul) {
				ul = rate;
			}
		});
		if (!dl && eth0Fallback > 0)
			dl = eth0Fallback;
		return { ul: ul, dl: dl, active: true };
	},

	buildAggregatedClient: function(clients) {
		var agg = {
			mac: 'ALL',
			hostname: '全网活跃终端汇总',
			ip: (clients.length || 0) + ' 台在线设备',
			policy: 'none',
			is_p2p: false,
			rx_bytes: 0,
			tx_bytes: 0,
			rx_pkts: 0,
			tx_pkts: 0,
			slots: new Array(48).fill(0),
			apps: [],
			cat_summary: []
		};
		var appMap = {};
		var catMap = {};
		(clients || []).forEach(function(c) {
			agg.rx_bytes += Number(c.rx_bytes) || 0;
			agg.tx_bytes += Number(c.tx_bytes) || 0;
			agg.rx_pkts += Number(c.rx_pkts) || 0;
			agg.tx_pkts += Number(c.tx_pkts) || 0;
			if (Array.isArray(c.slots)) {
				for (var i = 0; i < 48; i++)
					agg.slots[i] += Number(c.slots[i]) || 0;
			}
			(c.apps || []).forEach(function(a) {
				var cleanApp = cleanAppLabel(a.app_name || a.label);
				var cleanLbl = (a.cat_name || '其他流量') + ' · ' + cleanApp;
				var key = String(a.cat_id || 0) + ':' + String(a.app_id || 0) + ':' + cleanApp;
				if (!appMap[key]) {
					appMap[key] = {
						app_id: Number(a.app_id) || 0,
						cat_id: Number(a.cat_id) || 0,
						cat_name: a.cat_name || '其他流量',
						app_name: cleanApp,
						label: cleanLbl,
						custom: false,
						queue: a.queue,
						hits: 0,
						active_sec: 0,
						bytes: 0
					};
				}
				appMap[key].hits += Number(a.hits) || 0;
				appMap[key].active_sec = Math.max(appMap[key].active_sec, Number(a.active_sec) || 0);
				appMap[key].bytes += Number(a.bytes) || 0;
			});
			(c.cat_summary || []).forEach(function(cs) {
				var cid = Number(cs.cat_id) || 0;
				var ck = String(cid) + ':' + String(cs.name || '其他流量');
				if (!catMap[ck]) {
					catMap[ck] = { cat_id: cid, name: cs.name || '其他流量', active_sec: 0, app_count: 0, bytes: 0 };
				}
				catMap[ck].bytes += Number(cs.bytes) || 0;
				catMap[ck].active_sec = Math.max(catMap[ck].active_sec, Number(cs.active_sec) || 0);
				catMap[ck].app_count = Math.max(catMap[ck].app_count, Number(cs.app_count) || 0);
			});
		});
		agg.apps = Object.keys(appMap).map(function(k) { return appMap[k]; })
			.sort(function(a, b) { return b.bytes - a.bytes; });
		agg.cat_summary = Object.keys(catMap).map(function(k) { return catMap[k]; })
			.sort(function(a, b) { return b.bytes - a.bytes; });
		return agg;
	},

	renderDonutSvg: function(slices, totalBytes, centerTitle, onSliceClick) {
		var size = 204, cx = 102, cy = 102, r = 72;
		var circum = 2 * Math.PI * r;
		var svg = svgEl('svg', { width: size, height: size, viewBox: '0 0 ' + size + ' ' + size });

		svg.appendChild(svgEl('circle', {
			cx: cx, cy: cy, r: r,
			fill: 'none',
			stroke: 'var(--zsqm-bar-track)',
			'stroke-width': 24
		}));

		if (totalBytes > 0 && slices.length > 0) {
			var accOffset = 0;
			slices.forEach(function(sl) {
				var frac = Math.max(0, (Number(sl.bytes) || 0) / totalBytes);
				var dash = frac * circum;
				if (dash > 0.4) {
					var seg = svgEl('circle', {
						cx: cx, cy: cy, r: r,
						fill: 'none',
						stroke: sl.color,
						'stroke-width': 24,
						style: onSliceClick ? 'cursor:pointer;' : '',
						'stroke-dasharray': (Number(dash) || 0).toFixed(2) + ' ' + Math.max(0, (Number(circum) || 0) - (Number(dash) || 0)).toFixed(2),
						'stroke-dashoffset': (-(Number(accOffset) || 0)).toFixed(2),
						transform: 'rotate(-90 ' + cx + ' ' + cy + ')'
					}, [
						svgEl('title', {}, sl.label + '：' + fmtBytes(sl.bytes) +
							(sl.active_sec ? (' · 时长 ' + fmtDuration(sl.active_sec)) : '') +
							' (' + (Number(frac) * 100 || 0).toFixed(1) + '%，点击查看分类应用明细)')
					]);
					if (onSliceClick) {
						seg.addEventListener('click', function() { onSliceClick(sl); });
					}
					svg.appendChild(seg);
					accOffset += dash;
				}
			});
		}

		svg.appendChild(svgEl('text', {
			x: cx, y: cy - 6,
			'text-anchor': 'middle',
			'font-size': '11.5',
			'class': 'zsqm-svg-lbl'
		}, centerTitle || '已识别流量'));
		svg.appendChild(svgEl('text', {
			x: cx, y: cy + 15,
			'text-anchor': 'middle',
			'font-size': '15',
			'font-weight': '700',
			'class': 'zsqm-svg-val'
		}, fmtBytes(totalBytes)));

		return svg;
	},

	renderSlotBarsSvg: function(slots, curSlot) {
		var arr = Array.isArray(slots) && slots.length === 48 ? slots : new Array(48).fill(0);
		var maxVal = 0, peakSlot = -1;
		for (var i = 0; i < 48; i++) {
			var v = Number(arr[i]) || 0;
			if (v > maxVal) { maxVal = v; peakSlot = i; }
		}

		var W = 680, H = 148, padL = 8, padR = 8, padT = 14, padB = 26;
		var plotW = W - padL - padR, plotH = H - padT - padB;
		var step = plotW / 48;
		var barW = Math.max(4, step - 3);
		var svg = svgEl('svg', {
			viewBox: '0 0 ' + W + ' ' + H,
			style: 'width:100%;height:auto;display:block;'
		});

		svg.appendChild(svgEl('line', {
			x1: padL, y1: padT + plotH, x2: W - padR, y2: padT + plotH,
			stroke: 'var(--zsqm-border)', 'stroke-width': 1
		}));

		for (var s = 0; s < 48; s++) {
			var bytes = Number(arr[s]) || 0;
			var h = maxVal > 0 ? Math.max(bytes > 0 ? 3 : 1, Math.round((bytes / maxVal) * plotH)) : 1;
			var x = padL + s * step + 1.5;
			var y = padT + plotH - h;
			var isNow = (s === curSlot);
			var fill = isNow ? '#f97316' : (bytes > 0 ? '#3b82f6' : 'var(--zsqm-bar-track)');
			svg.appendChild(svgEl('rect', {
				x: (Number(x) || 0).toFixed(1), y: (Number(y) || 0).toFixed(1),
				width: (Number(barW) || 0).toFixed(1), height: h,
				rx: 2.5, fill: fill
			}, [
				svgEl('title', {}, slotToTimeRange(s) + (isNow ? '（当前时段）' : '') + '：' + fmtBytes(bytes))
			]));

			if (s % 8 === 0 || s === 47) {
				var hh = Math.floor(s / 2);
				var lbl = s === 47 ? '23:30' : ((hh < 10 ? '0' : '') + hh + ':00');
				svg.appendChild(svgEl('text', {
					x: ((Number(x) || 0) + (Number(barW) || 0) / 2).toFixed(1),
					y: H - 7,
					'text-anchor': 'middle',
					'font-size': '10.5',
					'class': 'zsqm-svg-lbl'
				}, lbl));
			}
		}

		return E('div', {}, [
			svg,
			E('div', { 'class': 'zsqm-muted', 'style': 'display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:4px;font-size:11.5px;' }, [
				E('span', {}, '当前本地时段：' + slotToTimeRange(curSlot || 0) + '（橙色高亮，30 分钟/格，实时内存统计 · 低磨损按天可选归档）'),
				E('span', {}, peakSlot >= 0 ? ('峰值时段：' + slotToTimeRange(peakSlot) + ' · ' + fmtBytes(maxVal)) : '暂无时段流量数据')
			])
		]);
	},

	renderHeroAndTabs: function() {
		var self = this;
		var st = self.lastStatus || {};
		var cfg = st.config || {};
		var ar = st.autorate || {};
		var ms = self.lastMacSnap || {};
		var hwSqm = (st.experimental_sqm === 'Y');
		var enabled = hwSqm || !!cfg.enabled;
		var uciEn = uci.get('sqm-npu', 'wan', 'enabled') === '1';

		var hiMap = [
			{ text: '闲时全队列 100% 满速', cls: 'zsqm-pill-ok' },
			{ text: '轻度前台 · Q5/Q6 满速仅压 Q7', cls: 'zsqm-pill-ok' },
			{ text: '重度前台 · Q6/Q7 智能让路护航', cls: 'zsqm-pill-warn' }
		];
		var hiInfo = hiMap[Number(cfg.hi_prio_level) || 0] || hiMap[0];
		var activeRules = (ms.rules || []).filter(function(r) { return !!r.active; }).length;

		var tabs = [
			{
				id: 'overview',
				title: '1 · 流控总览',
				badge: enabled ? '运行中' : '已停用',
				meta: enabled ? ('硬件 DPI · ' + hiInfo.text) : '在下方开启 NPU 硬件流控'
			},
			{
				id: 'behavior',
				title: '2 · 终端行为画像',
				badge: ((ms.clients || []).length) + ' 台',
				meta: '中文分类饼图 · 24h 时段统计'
			},
			{
				id: 'schedule',
				title: '3 · 时段管控策略',
				badge: activeRules ? (activeRules + ' 生效') : '精准管控',
				meta: '应用/分类管控 · 配额 · 防逃逸'
			},
			{
				id: 'rules',
				title: '4 · 应用规则中心',
				badge: (Number(cfg.custom_oaf_lines) || 0) + ' 扩展项',
				meta: '特征优先匹配 · 导入/粘贴 .cfg'
			},
			{
				id: 'flows',
				title: '5 · 实时硬件流表',
				badge: (Number(cfg.cap_buckets) || 0) + '/' + (cfg.cap_buckets_max || 2028),
				meta: 'ZCAM/DDR 连接 · 单流/MAC 限速'
			}
		];

		return E('div', {}, [
			E('div', { 'class': 'zsqm-hero' }, [
				E('div', { 'class': 'zsqm-hero-title' }, [
					E('span', {}, 'ZTE NPU 智能流控引擎'),
					E('span', { 'class': 'zsqm-pill ' + (enabled ? 'zsqm-pill-ok' : (uciEn ? 'zsqm-pill-warn' : 'zsqm-pill-off')) },
						enabled ? ('NPU 硬件加速运行中 · ' + (cfg.wan_dev || 'auto')) : (uciEn ? _('Pending Apply / Rolled Back') : _('Disabled'))),
					enabled ? E('span', { 'class': 'zsqm-pill ' + hiInfo.cls }, hiInfo.text) : ''
				]),
				E('div', { 'class': 'zsqm-btn-row' }, [
					ar && ar.running ? E('span', { 'class': 'zsqm-pill zsqm-pill-ok' },
						'Autorate ' + (Number(ar.rtt_ms) || 0).toFixed(1) + ' ms (Δ+' + (Number(ar.delta_ms) || 0).toFixed(1) + ' ms)') : '',
					E('button', {
						'class': 'cbi-button',
						'click': function() {
							self.pollPaused = !self.pollPaused;
							self.refreshActiveView();
						}
					}, self.pollPaused ? _('Resume') : _('Pause'))
				])
			]),
			E('div', { 'class': 'zsqm-nav' }, tabs.map(function(t) {
				var active = (self.activePanel === t.id);
				return E('div', {
					'class': 'zsqm-tab' + (active ? ' is-active' : ''),
					'click': function() {
						self.activePanel = t.id;
						self.refreshActiveView();
						if ((t.id === 'flows' && !self.lastConns) ||
						    (t.id === 'behavior' && self.histRangeMode !== 'today') ||
						    (t.id !== 'behavior' && self.histRangeMode !== 'today'))
							self.fetchPanelData();
					}
				}, [
					E('div', { 'class': 'zsqm-tab-head' }, [
						E('span', {}, t.title),
						E('span', { 'class': 'zsqm-text-accent', 'style': 'font-size:11px;font-weight:600;' }, t.badge)
					]),
					E('div', { 'class': 'zsqm-tab-meta' }, t.meta)
				]);
			}))
		]);
	},

	renderOverviewPanel: function() {
		var self = this;
		var st = self.lastStatus || {};
		var cfg = st.config || {};
		var cnt = st.counters || {};
		var ar = st.autorate || {};
		var qs = Array.isArray(st.queues) ? st.queues : [];
		var ms = self.lastMacSnap || {};
		var rates = self.resolveShaperRates(st);

		var hiDesc = [
			'前排 Q0–Q4 空闲：Q5/Q6/Q7 全部放开 100% 满速借用带宽',
			'轻度前台交互：Q5/Q6（Steam/网盘/HTTP）保持满速，仅压制 Q7 P2P',
			'重度前台游戏/会议：Q6 与 Q7 同时启用硬件 PLCR 护航零卡顿'
		][Number(cfg.hi_prio_level) || 0];

		var totalBytes = 0;
		qs.forEach(function(q) { totalBytes += Number(q.bytes) || 0; });

		var weightsStr = uci.get('sqm-npu', 'wan', 'wan_weights') || '245760 65536 65536 16384 16384 16384 4096 1536';
		var uciWeights = weightsStr.trim().split(/\s+/).map(function(x) { return parseInt(x, 10) || 16384; });
		while (uciWeights.length < 8) uciWeights.push(16384);
		var curWeights = [];
		for (var wi = 0; wi < 8; wi++) {
			var draftW = self.weightDraft ? parseInt(self.weightDraft[wi], 10) : 0;
			var liveW = (qs[wi] && Number(qs[wi].weight) > 0) ? Number(qs[wi].weight) : 0;
			curWeights.push(draftW > 0 ? draftW : (liveW > 0 ? liveW : uciWeights[wi]));
		}
		var activePresetId = matchWeightPreset(curWeights, Boolean(cfg.strict_q0));

		var appHits = Array.isArray(st.app_hits) ? st.app_hits : [];
		var btHits = (Number(cnt.dpi_bt_handshake) || 0) + (Number(cnt.dpi_bt_dht) || 0) +
			     (Number(cnt.dpi_bt_tracker) || 0) + (Number(cnt.dpi_utp) || 0);

		return E('div', {}, [
			E('div', { 'class': 'zsqm-kpis' }, [
				E('div', { 'class': 'zsqm-card' }, [
					E('div', { 'class': 'zsqm-kpi-lbl' }, 'NPU 硬件 DPI 引擎'),
					E('div', { 'class': 'zsqm-kpi-val' }, fmtCompactNum(cfg.port_hw_hits || cnt.hw_port_hints || 0) + ' 次硬件预分类'),
					E('div', { 'class': 'zsqm-kpi-foot' },
						'硬件流控预分类 · PLCR 桶 ' + (cfg.cap_buckets || 0) + '/' + (cfg.cap_buckets_max || 2028))
				]),
				E('div', { 'class': 'zsqm-card' }, [
					E('div', { 'class': 'zsqm-kpi-lbl' }, 'Q5–Q7 三阶智能竞速让路'),
					E('div', { 'class': 'zsqm-kpi-val' },
						['闲时满速借用', '轻载仅压 Q7', '重载双向护航'][Number(cfg.hi_prio_level) || 0]),
					E('div', { 'class': 'zsqm-kpi-foot' }, hiDesc)
				]),
				E('div', { 'class': 'zsqm-card' }, [
					E('div', { 'class': 'zsqm-kpi-lbl' }, '上下行硬件整形带宽'),
					E('div', { 'class': 'zsqm-kpi-val' },
						rates.active ? ('↑ ' + fmtKbps(rates.ul) + ' · ↓ ' + fmtKbps(rates.dl)) : '未启用 (硬件直通)'),
					E('div', { 'class': 'zsqm-kpi-foot' },
						ar && ar.running
							? ('Autorate [' + (ar.state || 'hold') + '] · RTT ' + (Number(ar.rtt_ms) || 0).toFixed(1) + ' ms')
							: ('接口 ' + (cfg.wan_phys ? (cfg.wan_dev + ' (' + cfg.wan_phys + ')') : (cfg.wan_dev || '自动探测')) +
							   ' · 纯 ACK 降级 ' + fmtCompactNum(cnt.demotions_ack || 0)))
				]),
				E('div', { 'class': 'zsqm-card' }, [
					E('div', { 'class': 'zsqm-kpi-lbl' }, '规则引擎与终端管控'),
					E('div', { 'class': 'zsqm-kpi-val' },
						((Number(cfg.domain_rules) || 0) + (Number(cfg.sig_rules) || 0)) + ' 条特征规则'),
					E('div', { 'class': 'zsqm-kpi-foot' },
						'扩展特征 ' + (cfg.custom_oaf_lines || 0) + ' 行 · 应用限速 ' + ((st.app_limits || []).length) + ' 条 · 在线终端 ' + ((ms.clients || []).length) + ' 台')
				])
			]),

			E('div', { 'class': 'zsqm-card', 'style': 'margin-bottom:14px;' }, [
				E('div', { 'class': 'zsqm-sec-hd' }, [
					E('div', { 'class': 'zsqm-sec-title' }, 'Q0–Q7 硬件队列实时负载与无损权重热调'),
					E('div', { 'class': 'zsqm-btn-row' }, WEIGHT_PRESETS.map(function(pr) {
						var isActive = (activePresetId === pr.id);
						return E('button', {
							'type': 'button',
							'class': 'cbi-button zsqm-btn-sm' + (isActive ? ' cbi-button-action' : ''),
							'aria-pressed': isActive ? 'true' : 'false',
							'click': function() {
								self.weightDraft = pr.weights.slice();
								self.refreshActiveView(true);
								return self.applyWeightsHot(self.weightDraft);
							}
						}, pr.label);
					}).concat([
						E('button', {
							'type': 'button',
							'class': 'cbi-button cbi-button-reset zsqm-btn-sm',
							'click': function() {
								return self.runCtlAndRefresh(['reset-stats'], _('SQM telemetry counters reset.'));
							}
						}, _('Reset Counters'))
					]))
				]),
				E('div', {}, QUEUE_META.map(function(qm, idx) {
					var qd = qs[idx] || { flows: 0, pkts: 0, bytes: 0, weight: curWeights[idx] };
					var b = Number(qd.bytes) || 0;
					var pct = totalBytes > 0 ? Math.min(100, (b * 100) / totalBytes) : 0;
					var isSp = (idx === 0 && cfg.strict_q0);
					return E('div', { 'class': 'zsqm-qrow' }, [
						E('div', { 'style': 'display:flex;align-items:center;gap:7px;font-weight:600;' }, [
							E('span', { 'style': 'width:9px;height:9px;border-radius:50%;background:' + qm.color + ';display:inline-block;' }),
							E('span', {}, qm.name)
						]),
						E('div', {}, [
							E('div', { 'class': 'zsqm-bar-bg' }, [
								E('div', {
									'class': 'zsqm-bar-fill',
									'style': 'width:' + (Number(pct) || 0).toFixed(1) + '%;background:' + qm.color + ';'
								})
							])
						]),
						E('div', { 'style': 'text-align:right;font-variant-numeric:tabular-nums;' },
							fmtBytes(b) + ' (' + (Number(pct) || 0).toFixed(0) + '%)'),
						E('div', { 'class': 'zsqm-muted', 'style': 'text-align:right;font-size:11.5px;' },
							isSp ? 'SP 绝对优先' : ('量子 ' + (curWeights[idx] || 16384)))
					]);
				}))
			]),

			E('div', { 'class': 'zsqm-card' }, [
				E('div', { 'class': 'zsqm-sec-hd' }, [
					E('div', { 'class': 'zsqm-sec-title' }, '实时识别命中排行（分类 · 中文应用名称）'),
					E('span', { 'class': 'zsqm-muted' },
						'SNI 域名 ' + (cnt.dpi_sni || 0) + ' · 七层特征 ' + (cnt.dpi_sig || 0) +
						' · 防 BT 识别 ' + btHits + ' · 包率熔断 ' + (cnt.demotions_pps || 0))
				]),
				appHits.length ? E('div', { 'class': 'zsqm-chips' }, appHits.slice(0, 24).map(function(ah) {
					var cleanNm = cleanAppLabel(ah.name || '其他流量 · 未归类流量');
					return E('span', {
						'class': 'zsqm-chip',
						'style': ah.app_id > 0 ? 'cursor:pointer;' : '',
						'title': ah.app_id > 0 ? '点击对该识别应用设置 NPU PLCR-4K 硬件限速' : '',
						'click': ah.app_id > 0 ? function() {
							self.openAppLimitModal({ app_id: ah.app_id, cat_id: ah.cat_id || 0, name: cleanNm, mac: 'any' });
						} : null
					}, [
						E('strong', {}, [cleanNm]),
						E('span', { 'class': 'zsqm-text-accent', 'style': 'font-weight:600;' }, 'Q' + (ah.queue || 0)),
						E('span', { 'class': 'zsqm-muted' }, fmtCompactNum(ah.hits || 0) + ' 流')
					]);
				})) : E('div', { 'class': 'zsqm-muted' }, '当前暂无应用命中记录，产生业务流量后将在此实时显示中文应用分类（点击任意应用芯片可直接设置硬件限速）。')
			])
		]);
	},

	renderBehaviorPanel: function() {
		var self = this;
		var ms = self.lastMacSnap || { clients: [], cur_slot: 0 };
		var clients = Array.isArray(ms.clients) ? ms.clients : [];
		var hist = (ms.history && typeof ms.history === 'object') ? ms.history : {};
		var clockSynced = !!(hist.today && hist.today.indexOf('0000-') !== 0 && hist.today >= '2024-01-01');
		var today = resolveSafeTodayYmd(hist);
		var dates = Array.isArray(hist.dates) ? hist.dates : [];
		var daily = Array.isArray(hist.daily) ? hist.daily : [];
		var histEnabled = hist.enabled !== false;
		var flushMin = (hist.flush_min !== undefined) ? Number(hist.flush_min) : 360;
		var retainDays = Number(hist.retain_days) || 30;
		var rangeLabel = (hist.range_start && hist.range_end)
			? (hist.range_start === hist.range_end ? hist.range_start : (hist.range_start + ' ~ ' + hist.range_end))
			: today;
		var isMultiDay = daily.length > 1;
		var allEntry = self.buildAggregatedClient(clients);
		allEntry.ip = (clients.length || 0) + ' 台终端';

		var activeClient = allEntry;
		if (self.selectedMac !== 'ALL') {
			var found = clients.find(function(c) { return c.mac === self.selectedMac; });
			if (found) activeClient = found;
			else self.selectedMac = 'ALL';
		}

		var selectPreset = function(mode) {
			self.histRangeMode = mode;
			if (mode === 'today') {
				self.histStart = today;
				self.histEnd = today;
			} else if (mode === '7d') {
				self.histStart = shiftYmd(today, -6);
				self.histEnd = today;
			} else if (mode === '30d') {
				self.histStart = shiftYmd(today, -29);
				self.histEnd = today;
			} else {
				if (!self.histStart) self.histStart = dates.length ? dates[0] : shiftYmd(today, -6);
				if (!self.histEnd) self.histEnd = today;
				self.refreshActiveView();
				return;
			}
			self.fetchPanelData();
		};

		var customStartIn = E('input', {
			'class': 'zsqm-date-in',
			'type': 'date',
			'value': self.histStart || (dates.length ? dates[0] : today),
			'change': function(ev) { self.histStart = ev.target.value; }
		});
		var customEndIn = E('input', {
			'class': 'zsqm-date-in',
			'type': 'date',
			'value': self.histEnd || today,
			'change': function(ev) { self.histEnd = ev.target.value; }
		});

		var histStatusText = histEnabled
			? ('UBIFS 低磨损归档：已存 ' + (Number(hist.days_count) || dates.length) + ' 天 · ' +
			   fmtBytes(hist.storage_bytes || 0) + ' · ' + fmtFlushInterval(flushMin) +
			   ' / 关机落盘（保留 ' + retainDays + ' 天 · 最近 ' + fmtHistTs(hist.last_flush_ts) +
			   (clockSynced ? '' : ' · 待 NTP 同步后激活归档清理') + '）')
			: 'UBIFS 历史归档已关闭（仅保存当前开机周期内存记录，可在下方“高级参数”开启）';

		var histBar = E('div', { 'class': 'zsqm-card', 'style': 'margin-bottom:14px;' }, [
			E('div', { 'class': 'zsqm-hist-bar', 'style': 'margin-bottom:0;' }, [
				E('div', { 'class': 'zsqm-btn-row' }, [
					E('span', { 'class': 'zsqm-text-sec', 'style': 'font-size:12.5px;font-weight:700;' }, '查询日期：'),
					E('button', {
						'class': 'cbi-button zsqm-btn-sm' + (self.histRangeMode === 'today' ? ' cbi-button-action' : ''),
						'click': function() { selectPreset('today'); }
					}, '今天'),
					E('button', {
						'class': 'cbi-button zsqm-btn-sm' + (self.histRangeMode === '7d' ? ' cbi-button-action' : ''),
						'click': function() { selectPreset('7d'); }
					}, '近 7 天'),
					E('button', {
						'class': 'cbi-button zsqm-btn-sm' + (self.histRangeMode === '30d' ? ' cbi-button-action' : ''),
						'click': function() { selectPreset('30d'); }
					}, '近 30 天'),
					E('button', {
						'class': 'cbi-button zsqm-btn-sm' + (self.histRangeMode === 'custom' ? ' cbi-button-action' : ''),
						'click': function() { selectPreset('custom'); }
					}, '指定日期段'),
					self.histRangeMode === 'custom' ? E('span', { 'class': 'zsqm-btn-row', 'style': 'gap:6px;' }, [
						customStartIn,
						E('span', { 'class': 'zsqm-muted' }, '至'),
						customEndIn,
						E('button', {
							'class': 'cbi-button cbi-button-apply zsqm-btn-sm',
							'click': function() {
								var sv = String(customStartIn.value || '').trim();
								var ev = String(customEndIn.value || '').trim();
								if (!/^\d{4}-\d{2}-\d{2}$/.test(sv) || !/^\d{4}-\d{2}-\d{2}$/.test(ev) || sv > ev) {
									ui.addNotification(null, E('p', {}, '请选择有效的起止日期（开始日期不能晚于结束日期）。'), 'warning');
									return;
								}
								self.histStart = sv;
								self.histEnd = ev;
								self.fetchPanelData();
							}
						}, '查询')
					]) : ''
				]),
				E('div', { 'class': 'zsqm-btn-row' }, [
					E('button', {
						'class': 'cbi-button zsqm-btn-sm',
						'click': function() {
							return fs.exec('/usr/sbin/sqm-npu-ctl', ['hist-flush', '--force']).then(function(res) {
								if (res && res.code !== 0)
									throw new Error((res.stderr || res.stdout || '').trim() || ('exit ' + res.code));
								var info = {};
								try { info = JSON.parse(res.stdout || '{}'); } catch (e) {}
								ui.addNotification(null, E('p', {},
									info.flushed
										? '已将当前未落盘行为统计安全写入 NAND（UBIFS 稀疏压缩）。'
										: '当前无新增未落盘流量或历史归档未开启，已跳过写入以保护闪存。'), 'info');
								return self.fetchPanelData();
							}).catch(function(err) {
								ui.addNotification(null, E('p', {}, ['落盘失败：' + (err && err.message ? err.message : String(err))]), 'danger');
							});
						}
					}, '立即落盘'),
					E('button', {
						'class': 'cbi-button cbi-button-remove zsqm-btn-sm',
						'click': function() { self.openHistClearModal(); }
					}, '按日期清理')
				])
			]),
			E('div', { 'class': 'zsqm-muted', 'style': 'margin-top:8px;' },
				'当前统计区间：' + rangeLabel + ' · ' + histStatusText),
			isMultiDay ? E('div', { 'class': 'zsqm-day-strip' }, daily.map(function(d) {
				var tot = (Number(d.rx_bytes) || 0) + (Number(d.tx_bytes) || 0);
				return E('span', {
					'class': 'zsqm-day-pill',
					'title': '点击单独查看 ' + d.date + ' 的终端行为画像',
					'click': function() {
						self.histRangeMode = 'custom';
						self.histStart = d.date;
						self.histEnd = d.date;
						self.fetchPanelData();
					}
				}, [
					E('strong', {}, String(d.date || '').slice(5)),
					E('span', { 'class': 'zsqm-muted' }, fmtBytes(tot))
				]);
			})) : ''
		]);

		/* Maintain stable client ordering so rows never jump under user cursor during 3s polls */
		var clientByMac = {};
		clients.forEach(function(c) { if (c && c.mac) clientByMac[c.mac] = c; });
		if (!Array.isArray(self.clientOrderKeys) || !self.clientOrderKeys.length) {
			self.clientOrderKeys = clients.slice().sort(function(a, b) {
				var tb = ((Number(b.rx_bytes) || 0) + (Number(b.tx_bytes) || 0)) -
				         ((Number(a.rx_bytes) || 0) + (Number(a.tx_bytes) || 0));
				return tb !== 0 ? tb : String(a.mac || '').localeCompare(String(b.mac || ''));
			}).map(function(c) { return c.mac; });
		} else {
			var kept = self.clientOrderKeys.filter(function(m) { return !!clientByMac[m]; });
			clients.forEach(function(c) {
				if (c && c.mac && kept.indexOf(c.mac) < 0)
					kept.push(c.mac);
			});
			self.clientOrderKeys = kept;
		}
		var orderedClients = self.clientOrderKeys.map(function(m) { return clientByMac[m]; }).filter(Boolean);

		var rawItems = (self.pieDimension === 'cat')
			? (activeClient.cat_summary || []).map(function(cs) {
				return {
					cat_id: Number(cs.cat_id) || 0,
					cat_name: cs.name || '其他流量',
					label: cs.name || '其他流量',
					active_sec: Number(cs.active_sec) || 0,
					app_count: Number(cs.app_count) || 0,
					bytes: Number(cs.bytes) || 0
				};
			})
			: (activeClient.apps || []).map(function(ap) {
				var cleanApp = cleanAppLabel(ap.app_name || ap.label);
				return {
					app_id: Number(ap.app_id) || 0,
					cat_id: Number(ap.cat_id) || 0,
					cat_name: ap.cat_name || '其他流量',
					app_name: cleanApp,
					label: (ap.cat_name || '其他流量') + ' · ' + cleanApp,
					active_sec: Number(ap.active_sec) || 0,
					bytes: Number(ap.bytes) || 0,
					queue: ap.queue,
					hits: ap.hits
				};
			});

		var totalRecognized = 0;
		rawItems.forEach(function(it) { totalRecognized += it.bytes; });
		var slices = rawItems.filter(function(it) { return it.bytes > 0; }).slice(0, 12).map(function(it, i) {
			return Object.assign({}, it, { color: PIE_PALETTE[i % PIE_PALETTE.length] });
		});

		var catSumById = {};
		(activeClient.cat_summary || []).forEach(function(cs) {
			catSumById[Number(cs.cat_id) || 0] = cs;
		});

		var renderPolicyBadge = function(c) {
			if (c.policy === 'block') return E('span', { 'class': 'zsqm-badge zsqm-b-blk' }, '阻断管控中');
			if (c.policy === 'low')   return E('span', { 'class': 'zsqm-badge zsqm-b-low' }, '硬件限速中');
			if (c.policy === 'vip')   return E('span', { 'class': 'zsqm-badge zsqm-b-vip' }, 'VIP 优先');
			if (c.policy === 'queue') return E('span', { 'class': 'zsqm-badge zsqm-b-vip' }, '队列锁定');
			if (c.quota_hit)          return E('span', { 'class': 'zsqm-badge zsqm-b-low' }, '配额已触发');
			if (c.is_pcdn)            return E('span', { 'class': 'zsqm-badge zsqm-b-blk' }, 'PCDN 高上传');
			if (c.is_p2p)             return E('span', { 'class': 'zsqm-badge zsqm-b-p2p' }, 'P2P 活跃');
			return '';
		};

		var devCards = [allEntry].concat(orderedClients).map(function(c) {
			var isSel = (c.mac === self.selectedMac);
			var tot = (Number(c.rx_bytes) || 0) + (Number(c.tx_bytes) || 0);
			return E('div', {
				'class': 'zsqm-dev-item' + (isSel ? ' is-selected' : ''),
				'data-mac': c.mac,
				'click': function() {
					self.selectedMac = c.mac;
					self.refreshActiveView();
				}
			}, [
				E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:6px;' }, [
					E('strong', { 'style': 'font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' },
						[c.hostname || c.ip || c.mac]),
					renderPolicyBadge(c)
				]),
				E('div', { 'class': 'zsqm-muted', 'style': 'font-size:11.5px;margin-top:3px;display:flex;justify-content:space-between;gap:6px;' }, [
					E('span', { 'style': 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, c.mac === 'ALL' ? c.ip : ((c.ip || 'IPv6/二层') + ' · ' + c.mac)),
					E('strong', { 'class': 'zsqm-dev-tot', 'style': 'color:var(--zsqm-text);flex-shrink:0;' }, fmtBytes(tot))
				]),
				c.mac !== 'ALL' ? E('div', { 'class': 'zsqm-dev-rxtx zsqm-muted', 'style': 'font-size:11px;margin-top:2px;' },
					'↓ ' + fmtBytes(c.rx_bytes) + ' · ↑ ' + fmtBytes(c.tx_bytes)) : ''
			]);
		});

		var devListEl = E('div', { 'class': 'zsqm-dev-list' }, devCards);
		devListEl.addEventListener('scroll', function(ev) {
			self.devListScrollTop = ev.target.scrollTop;
			self.devListHoldUntil = Date.now() + 2500;
		}, { passive: true });
		devListEl.addEventListener('mouseenter', function() {
			self.devListHovered = true;
		});
		devListEl.addEventListener('mouseleave', function() {
			self.devListHovered = false;
			self.devListHoldUntil = Date.now() + 800;
		});
		devListEl.addEventListener('pointerdown', function() {
			self.devListHoldUntil = Date.now() + 2500;
		});
		devListEl.addEventListener('pointercancel', function() {
			self.devListHovered = false;
		});
		devListEl.addEventListener('touchstart', function() {
			self.devListHoldUntil = Date.now() + 3000;
		}, { passive: true });

		var handleCategoryOrAppClick = function(sl) {
			self.openCategoryAppsModal(sl.cat_id || 0, sl.cat_name || sl.label, activeClient);
		};

		return E('div', {}, [
			histBar,
			E('div', { 'class': 'zsqm-mac-layout' }, [
				E('div', { 'class': 'zsqm-card' }, [
					E('div', { 'class': 'zsqm-sec-hd' }, [
						E('div', { 'class': 'zsqm-sec-title' }, '内网终端列表'),
						E('div', { 'style': 'display:flex;gap:4px;' }, [
							E('button', {
								'class': 'cbi-button zsqm-btn-sm',
								'title': '按当前累计流量重新排序列表',
								'click': function() {
									self.clientOrderKeys = null;
									self.refreshActiveView();
								}
							}, '重排'),
							E('button', {
								'class': 'cbi-button cbi-button-reset zsqm-btn-sm',
								'click': function() {
									return self.runCtlAndRefresh(['mac-clear', 'all'], '已清空今日全部终端行为统计（历史归档不受影响）。');
								}
							}, '清空今日')
						])
					]),
					devListEl
				]),

				E('div', { 'class': 'zsqm-behavior-right', 'style': 'display:flex;flex-direction:column;gap:14px;' }, [
					E('div', { 'class': 'zsqm-card' }, [
						E('div', { 'class': 'zsqm-sec-hd' }, [
							E('div', {}, [
								E('div', { 'class': 'zsqm-sec-title' },
									[(activeClient.hostname || activeClient.ip || activeClient.mac) + ' — 应用流量与活跃时长画像']),
								E('div', { 'class': 'zsqm-muted' },
									activeClient.mac === 'ALL'
										? ('区间 ' + rangeLabel + ' · 点击任意大类或饼图扇区可查看该类下各应用使用时长、流量与一键限速/管控')
										: ('MAC: ' + activeClient.mac + ' · IP: ' + (activeClient.ip || '-') + ' · 总流量 ' + fmtBytes((Number(activeClient.rx_bytes) || 0) + (Number(activeClient.tx_bytes) || 0)) + '（点击任意分类查看细分应用时长）'))
							]),
							E('div', { 'class': 'zsqm-btn-row' }, [
								E('button', {
									'class': 'cbi-button zsqm-btn-sm' + (self.pieDimension === 'app' ? ' cbi-button-action' : ''),
									'click': function() { self.pieDimension = 'app'; self.refreshActiveView(); }
								}, '按分类·应用'),
								E('button', {
									'class': 'cbi-button zsqm-btn-sm' + (self.pieDimension === 'cat' ? ' cbi-button-action' : ''),
									'click': function() { self.pieDimension = 'cat'; self.refreshActiveView(); }
								}, '按分类汇总'),
								activeClient.mac !== 'ALL' ? E('button', {
									'class': 'cbi-button cbi-button-apply zsqm-btn-sm',
									'click': function() {
										self.openMacPolicyModal(activeClient.mac, activeClient.hostname || activeClient.ip);
									}
								}, '配置精准管控/配额') : '',
								activeClient.mac !== 'ALL' ? E('button', {
									'class': 'cbi-button zsqm-btn-sm',
									'click': function() {
										return self.runCtlAndRefresh(['mac-clear', activeClient.mac], '已清空该终端今日行为统计。');
									}
								}, '清空今日该机') : ''
							])
						]),

						E('div', { 'class': 'zsqm-pie-grid' }, [
							self.renderDonutSvg(slices, totalRecognized,
								self.pieDimension === 'cat' ? '大类总流量' : '应用总流量',
								handleCategoryOrAppClick),
							slices.length ? E('div', {}, slices.map(function(sl) {
								var pct = totalRecognized > 0 ? (((Number(sl.bytes) || 0) * 100) / (Number(totalRecognized) || 1)).toFixed(1) : '0.0';
								return E('div', {
									'class': 'zsqm-legend-row zsqm-legend-click',
									'title': '点击查看「' + (sl.cat_name || sl.label) + '」分类下全部应用的活跃时长、流量与限速操作',
									'click': function() { handleCategoryOrAppClick(sl); }
								}, [
									E('div', { 'style': 'display:flex;align-items:center;gap:8px;min-width:0;' }, [
										E('span', { 'style': 'width:10px;height:10px;border-radius:3px;flex-shrink:0;background:' + sl.color + ';' }),
										E('span', { 'style': 'font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, [sl.label]),
										sl.queue !== undefined ? E('span', { 'class': 'zsqm-text-accent', 'style': 'font-size:11px;font-weight:600;' }, 'Q' + sl.queue) : '',
										sl.active_sec > 0 ? E('span', { 'class': 'zsqm-text-teal', 'style': 'font-size:11px;font-weight:600;' }, fmtDuration(sl.active_sec)) : ''
									]),
									E('div', { 'style': 'display:flex;align-items:center;gap:6px;white-space:nowrap;font-variant-numeric:tabular-nums;' }, [
										E('span', {}, fmtBytes(sl.bytes) + ' · ' + pct + '%'),
										sl.app_id > 0 ? E('button', {
											'type': 'button',
											'class': 'cbi-button zsqm-btn-sm',
											'click': function(ev) {
												ev.stopPropagation();
												self.openAppLimitModal({
													app_id: sl.app_id,
													cat_id: sl.cat_id || 0,
													name: sl.app_name || sl.label,
													mac: activeClient.mac !== 'ALL' ? activeClient.mac : 'any',
													hostname: activeClient.mac !== 'ALL' ? activeClient.hostname : ''
												});
											}
										}, '限速') : ''
									])
								]);
							})) : E('div', { 'class': 'zsqm-muted' },
								'该区间内暂无已分类应用流量。产生游戏、影音、社交或下载流量后将自动展示分类与时长画像。')
						]),

						/* 12-Category Clickable Overview Tiles (click any category to inspect per-app active duration & traffic) */
						E('div', { 'style': 'margin-top:14px;padding-top:12px;border-top:1px solid var(--zsqm-border-soft);' }, [
							E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:4px;' }, [
								E('span', { 'class': 'zsqm-text-sec', 'style': 'font-size:12.5px;font-weight:700;' }, '12 大类应用时长与流量明细（点击任意大类弹窗查看各应用使用时长与限速）'),
								E('span', { 'class': 'zsqm-muted' }, '支持单应用 / 整类硬件限速与配额管控')
							]),
							E('div', { 'class': 'zsqm-cat-grid' }, ALL_CAT_DEFS.map(function(cd) {
								var cs = catSumById[cd.id] || { bytes: 0, active_sec: 0, app_count: 0 };
								var hasData = (Number(cs.bytes) || 0) > 0;
								return E('div', {
									'class': 'zsqm-cat-tile',
									'click': function() { self.openCategoryAppsModal(cd.id, cd.name, activeClient); }
								}, [
									E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:4px;' }, [
										E('span', { 'style': 'display:inline-flex;align-items:center;gap:6px;font-weight:700;font-size:12.5px;color:var(--zsqm-text);' }, [
											E('span', { 'style': 'width:8px;height:8px;border-radius:50%;background:' + cd.color + ';' }),
											cd.name
										]),
										E('span', { 'class': hasData ? 'zsqm-text-accent' : 'zsqm-muted', 'style': 'font-size:11px;font-weight:600;' },
											(cs.app_count || 0) + ' 款应用 ›')
									]),
									E('div', { 'style': 'display:flex;justify-content:space-between;align-items:baseline;margin-top:5px;font-size:11.5px;' }, [
										E('span', { 'class': hasData ? 'zsqm-text-teal' : 'zsqm-muted', 'style': 'font-weight:600;' },
											hasData ? fmtDuration(cs.active_sec || 0) : '0秒'),
										E('strong', { 'class': hasData ? '' : 'zsqm-muted', 'style': (hasData ? 'color:var(--zsqm-text);' : '') + 'font-variant-numeric:tabular-nums;' },
											fmtBytes(cs.bytes || 0))
									])
								]);
							}))
						])
					]),

					E('div', { 'class': 'zsqm-card' }, [
						E('div', { 'class': 'zsqm-sec-hd' }, [
							E('div', { 'class': 'zsqm-sec-title' },
								isMultiDay
									? '所选多日 24 小时活跃时段累加分布（48 段半小时粒度）'
									: '24 小时活跃时段流量分布（48 段半小时粒度）')
						]),
						self.renderSlotBarsSvg(activeClient.slots, ms.cur_slot || 0)
					])
				])
			])
		]);
	},

	openHistClearModal: function() {
		var self = this;
		var hist = (self.lastMacSnap && self.lastMacSnap.history) || {};
		var today = resolveSafeTodayYmd(hist);
		var dates = Array.isArray(hist.dates) ? hist.dates : [];
		var earliest = dates.length ? dates[0] : today;
		var latest = dates.length ? dates[dates.length - 1] : today;

		var startIn = E('input', {
			'class': 'cbi-input-text zsqm-date-in',
			'type': 'date',
			'value': (self.histRangeMode !== 'today' && self.histStart) ? self.histStart : earliest
		});
		var endIn = E('input', {
			'class': 'cbi-input-text zsqm-date-in',
			'type': 'date',
			'value': (self.histRangeMode !== 'today' && self.histEnd) ? self.histEnd : latest
		});

		var doPurge = function(args) {
			return fs.exec('/usr/sbin/sqm-npu-ctl', args).then(function(res) {
				if (res && res.code !== 0)
					throw new Error((res.stderr || res.stdout || '').trim() || ('exit ' + res.code));
				var info = {};
				try { info = JSON.parse(res.stdout || '{}'); } catch (e) {}
				ui.hideModal();
				ui.addNotification(null, E('p', {},
					'已清理 ' + (Number(info.deleted_files) || 0) + ' 天历史归档，释放 ' +
					fmtBytes(info.freed_bytes || 0) +
					(info.cleared_live ? '，并同步清空今日内存统计。' : '。')), 'info');
				return self.fetchPanelData();
			}).catch(function(err) {
				ui.addNotification(null, E('p', {}, ['按日期清理失败：' + (err && err.message ? err.message : String(err))]), 'danger');
			});
		};

		ui.showModal('手动按日期清理终端行为历史', [
			E('div', { 'class': 'zsqm-modal-body' }, [
				E('div', { 'class': 'zsqm-muted' },
					dates.length
						? ('当前闪存已有归档：' + earliest + ' 至 ' + latest + '（共 ' + dates.length + ' 天，占用 ' + fmtBytes(hist.storage_bytes || 0) + '）。')
						: '当前闪存暂无历史归档文件；若选择包含今天，将清空今日内存实时统计。'),
				E('div', { 'class': 'zsqm-btn-row' }, [
					E('span', { 'class': 'zsqm-text-sec', 'style': 'font-size:12.5px;font-weight:600;' }, '快捷填充：'),
					E('button', {
						'type': 'button',
						'class': 'cbi-button zsqm-btn-sm',
						'click': function() {
							var cut = shiftYmd(today, -7);
							startIn.value = (earliest < cut) ? earliest : '2000-01-01';
							endIn.value = cut;
						}
					}, '7 天前'),
					E('button', {
						'type': 'button',
						'class': 'cbi-button zsqm-btn-sm',
						'click': function() {
							var cut = shiftYmd(today, -30);
							startIn.value = (earliest < cut) ? earliest : '2000-01-01';
							endIn.value = cut;
						}
					}, '30 天前'),
					E('button', {
						'type': 'button',
						'class': 'cbi-button zsqm-btn-sm',
						'click': function() {
							startIn.value = today;
							endIn.value = today;
						}
					}, '仅今天'),
					E('button', {
						'type': 'button',
						'class': 'cbi-button zsqm-btn-sm',
						'click': function() {
							startIn.value = earliest;
							endIn.value = latest;
						}
					}, '全部已有日期')
				]),
				E('div', { 'class': 'zsqm-form-grid-2' }, [
					E('label', { 'class': 'zsqm-field' }, [E('span', {}, '开始日期：'), startIn]),
					E('label', { 'class': 'zsqm-field' }, [E('span', {}, '结束日期：'), endIn])
				]),
				E('div', { 'class': 'zsqm-muted' },
					'提示：仅删除所选起止日期（含两端）对应的按天归档文件；若日期段覆盖今天，将同时清空今日内存统计。区间外的历史记录不受影响。')
			]),
			E('div', { 'class': 'zsqm-modal-foot right' }, [
				E('button', { 'class': 'cbi-button', 'click': ui.hideModal }, _('Cancel')),
				E('button', {
					'class': 'cbi-button cbi-button-reset',
					'click': function() { return doPurge(['hist-clear', 'all']); }
				}, '清空全部历史'),
				E('button', {
					'class': 'cbi-button',
					'click': function() {
						var sv = String(startIn.value || '').trim();
						if (!/^\d{4}-\d{2}-\d{2}$/.test(sv)) {
							ui.addNotification(null, E('p', {}, '请输入有效的开始日期（将清理严格早于该日期的旧归档）。'), 'warning');
							return;
						}
						return doPurge(['hist-clear', 'before', sv]);
					}
				}, '清理早于开始日期'),
				E('button', {
					'class': 'cbi-button cbi-button-remove',
					'click': function() {
						var sv = String(startIn.value || '').trim();
						var ev = String(endIn.value || '').trim();
						if (!/^\d{4}-\d{2}-\d{2}$/.test(sv) || !/^\d{4}-\d{2}-\d{2}$/.test(ev) || sv > ev) {
							ui.addNotification(null, E('p', {}, '请输入有效的起止日期（开始日期不能晚于结束日期）。'), 'warning');
							return;
						}
						return doPurge(['hist-clear', sv, ev]);
					}
				}, '清理所选日期段')
			])
		], 'zsqm-modal');
	},

	openAppLimitModal: function(opts) {
		var self = this;
		opts = opts || {};
		var ms = self.lastMacSnap || {};
		var st = self.lastStatus || {};
		var clients = Array.isArray(ms.clients) ? ms.clients : [];
		var alims = Array.isArray(ms.app_limits) ? ms.app_limits : (Array.isArray(st.app_limits) ? st.app_limits : []);

		/* Collect known apps from behavior portrait + app_hits so user can also pick from dropdown when adding manually */
		var knownApps = {};
		clients.forEach(function(cl) {
			(cl.apps || []).forEach(function(ap) {
				if (Number(ap.app_id) > 0) {
					knownApps[ap.app_id] = {
						app_id: Number(ap.app_id),
						cat_id: Number(ap.cat_id) || 0,
						name: cleanAppLabel(ap.app_name || ap.label)
					};
				}
			});
		});
		(st.app_hits || []).forEach(function(ah) {
			if (Number(ah.app_id) > 0 && !knownApps[ah.app_id]) {
				knownApps[ah.app_id] = {
					app_id: Number(ah.app_id),
					cat_id: Number(ah.cat_id) || 0,
					name: cleanAppLabel(ah.name)
				};
			}
		});
		if (Number(opts.app_id) > 0 && !knownApps[opts.app_id]) {
			knownApps[opts.app_id] = {
				app_id: Number(opts.app_id),
				cat_id: Number(opts.cat_id) || 0,
				name: cleanAppLabel(opts.name || ('应用#' + opts.app_id))
			};
		}

		var initTargetVal = Number(opts.app_id) > 0
			? ('app:' + opts.app_id)
			: (Number(opts.cat_id) > 0 ? ('cat:' + opts.cat_id) : '');

		var targetSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': '' }, '— 请选择要限速的识别应用或大类 —')
		]);
		var catGroup = E('optgroup', { 'label': '按 12 大类整类限速' });
		ALL_CAT_DEFS.forEach(function(cd) {
			var v = 'cat:' + cd.id;
			catGroup.appendChild(E('option', { 'value': v, 'selected': initTargetVal === v ? '' : null },
				['分类 · ' + cd.name + '（整类共享硬件限速桶）']));
		});
		targetSel.appendChild(catGroup);

		var appArr = Object.keys(knownApps).map(function(k) { return knownApps[k]; })
			.sort(function(a, b) { return a.cat_id - b.cat_id || a.app_id - b.app_id; });
		if (appArr.length) {
			var appGroup = E('optgroup', { 'label': '按已识别细分应用精准限速' });
			appArr.forEach(function(ap) {
				var v = 'app:' + ap.app_id;
				appGroup.appendChild(E('option', { 'value': v, 'selected': initTargetVal === v ? '' : null },
					[ap.name + ' (ID:' + ap.app_id + ')']));
			});
			targetSel.appendChild(appGroup);
		}

		var initMac = (opts.mac && opts.mac !== 'all' && opts.mac !== 'ALL') ? String(opts.mac).toLowerCase() : 'any';
		var scopeSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': 'any', 'selected': initMac === 'any' ? '' : null }, '全网生效（所有内网终端共享该应用硬件限速桶）')
		]);
		var seenMac = {};
		if (initMac !== 'any') {
			seenMac[initMac] = true;
			scopeSel.appendChild(E('option', { 'value': initMac, 'selected': '' },
				['仅限指定终端：' + (opts.hostname ? (opts.hostname + ' · ') : '') + initMac]));
		}
		clients.forEach(function(cl) {
			var m = String(cl.mac || '').toLowerCase();
			if (!m || seenMac[m]) return;
			seenMac[m] = true;
			scopeSel.appendChild(E('option', { 'value': m },
				['仅限终端：' + (cl.hostname || cl.ip || m) + ' (' + m + ')']));
		});

		var findExistingLim = function(tVal, mVal) {
			for (var i = 0; i < alims.length; i++) {
				var al = alims[i];
				var alMac = al.mac ? String(al.mac).toLowerCase() : 'any';
				var alTgt = Number(al.app_id) > 0 ? ('app:' + al.app_id) : ('cat:' + al.cat_id);
				if (alTgt === tVal && alMac === mVal)
					return al;
			}
			return null;
		};

		var curLim = findExistingLim(initTargetVal, initMac);
		var upIn = E('input', {
			'class': 'cbi-input-text', 'type': 'number', 'min': '0', 'max': '2500000',
			'value': String(curLim ? (curLim.up_kbps || 0) : (opts.up_kbps || 1024))
		});
		var dnIn = E('input', {
			'class': 'cbi-input-text', 'type': 'number', 'min': '0', 'max': '2500000',
			'value': String(curLim ? (curLim.down_kbps || 0) : (opts.down_kbps || 4096))
		});

		var presetRow = E('div', { 'class': 'zsqm-btn-row', 'style': 'margin-top:6px;' }, [
			['512K / 2M', 512, 2048],
			['1M / 4M', 1024, 4096],
			['2M / 10M', 2048, 10240],
			['5M / 20M', 5120, 20480],
			['10M / 50M', 10240, 51200]
		].map(function(p) {
			return E('button', {
				'type': 'button', 'class': 'cbi-button zsqm-btn-sm',
				'click': function() { upIn.value = String(p[1]); dnIn.value = String(p[2]); }
			}, p[0]);
		}));

		var footerBtns = [
			E('button', { 'class': 'cbi-button', 'click': ui.hideModal }, _('Cancel'))
		];
		if (curLim) {
			footerBtns.push(E('button', {
				'class': 'cbi-button cbi-button-remove',
				'click': function() {
					var tv = targetSel.value || initTargetVal;
					var mv = scopeSel.value || 'any';
					ui.hideModal();
					return self.runCtlAndRefresh(['app-limit', 'del', tv, mv], '已解除该应用/分类的 NPU 硬件限速。');
				}
			}, '解除限速'));
		}
		footerBtns.push(E('button', {
			'class': 'cbi-button cbi-button-save',
			'click': function() {
				var tv = String(targetSel.value || '').trim();
				if (!tv) {
					ui.addNotification(null, E('p', {}, '请先选择需要限速的应用或分类。'), 'warning');
					return;
				}
				var mv = scopeSel.value || 'any';
				var uk = Math.max(0, parseInt(upIn.value, 10) || 0);
				var dk = Math.max(0, parseInt(dnIn.value, 10) || 0);
				var labelText = opts.name ? cleanAppLabel(opts.name) : '';
				if (!labelText && tv.indexOf('app:') === 0) {
					var ka = knownApps[parseInt(tv.slice(4), 10)];
					if (ka) labelText = ka.name;
				} else if (!labelText && tv.indexOf('cat:') === 0) {
					var cid = parseInt(tv.slice(4), 10);
					var cd = ALL_CAT_DEFS.find(function(x) { return x.id === cid; });
					if (cd) labelText = cd.name;
				}
				ui.hideModal();
				if (uk === 0 && dk === 0)
					return self.runCtlAndRefresh(['app-limit', 'del', tv, mv], '已解除「' + (labelText || tv) + '」的硬件限速。');
				var args = ['app-limit', 'set', tv, mv, String(uk), String(dk)];
				if (labelText) args.push(labelText);
				return self.runCtlAndRefresh(args, '已对「' + (labelText || tv) + '」启用 NPU PLCR-4K 硬件限速（↑' + uk + ' / ↓' + dk + ' kbps）。');
			}
		}, '保存并下发硬件限速'));

		ui.showModal('NPU L7 应用 / 分类硬件限速（PLCR-4K）', [
			E('div', { 'class': 'zsqm-modal-body' }, [
				E('div', { 'class': 'zsqm-muted' },
					'直接将识别命中的应用或大类流绑定至 ZX279133 PLCR-4K 硬件双桶限速器，在 ZCAM/DDR 硬件快径内完成限速，零 CPU 负担且不影响同机其他正常业务满速运行（填 0 表示该方向不限速）。'),
				E('label', { 'class': 'zsqm-field' }, [E('span', {}, '限速目标（应用或大类）：'), targetSel]),
				E('label', { 'class': 'zsqm-field' }, [E('span', {}, '作用终端范围：'), scopeSel]),
				E('div', { 'class': 'zsqm-form-grid-2' }, [
					E('label', { 'class': 'zsqm-field' }, [E('span', {}, '上行限速 (kbit/s)：'), upIn]),
					E('label', { 'class': 'zsqm-field' }, [E('span', {}, '下行限速 (kbit/s)：'), dnIn])
				]),
				E('div', {}, [E('span', { 'class': 'zsqm-muted' }, '常用带宽档位：'), presetRow])
			]),
			E('div', { 'class': 'zsqm-modal-foot right' }, footerBtns)
		], 'zsqm-modal');
	},

	openCategoryAppsModal: function(catId, catName, activeClient) {
		var self = this;
		var ms = self.lastMacSnap || {};
		var alims = Array.isArray(ms.app_limits) ? ms.app_limits : [];
		var cid = Number(catId) || 0;
		var cname = cleanAppLabel(catName || (cid === 0 ? '其他流量' : ('分类 #' + cid)));
		var isSingleMac = activeClient && activeClient.mac && activeClient.mac !== 'ALL';
		var srcList = isSingleMac ? [activeClient] : (Array.isArray(ms.clients) ? ms.clients : []);

		var appAgg = {};
		var totalCatBytes = 0;
		srcList.forEach(function(cl) {
			(cl.apps || []).forEach(function(ap) {
				if (Number(ap.cat_id || 0) !== cid) return;
				var anm = cleanAppLabel(ap.app_name || ap.label);
				var key = String(ap.app_id || 0) + ':' + anm;
				if (!appAgg[key]) {
					appAgg[key] = {
						app_id: Number(ap.app_id) || 0,
						cat_id: cid,
						name: anm,
						queue: ap.queue !== undefined ? Number(ap.queue) : 4,
						active_sec: 0,
						bytes: 0,
						hits: 0
					};
				}
				appAgg[key].bytes += Number(ap.bytes) || 0;
				appAgg[key].active_sec = Math.max(appAgg[key].active_sec, Number(ap.active_sec) || 0);
				appAgg[key].hits += Number(ap.hits) || 0;
				totalCatBytes += Number(ap.bytes) || 0;
			});
		});

		var apps = Object.keys(appAgg).map(function(k) { return appAgg[k]; })
			.sort(function(a, b) { return b.bytes - a.bytes; });
		var totalCatSec = 0;
		apps.forEach(function(a) { totalCatSec += a.active_sec; });

		var findAppLim = function(aid) {
			for (var i = 0; i < alims.length; i++) {
				var al = alims[i];
				if (Number(al.app_id) !== Number(aid)) continue;
				if (!al.mac) return al;
				if (isSingleMac && String(al.mac).toLowerCase() === String(activeClient.mac).toLowerCase())
					return al;
			}
			return null;
		};

		var scopeTitle = isSingleMac
			? ((activeClient.hostname || activeClient.ip || activeClient.mac) + ' (' + activeClient.mac + ')')
			: '全网活跃终端汇总';

		var rows = apps.length ? apps.map(function(it) {
			var pct = totalCatBytes > 0 ? ((it.bytes * 100) / totalCatBytes).toFixed(1) + '%' : '0.0%';
			var lim = it.app_id > 0 ? findAppLim(it.app_id) : null;
			return E('tr', {}, [
				E('td', { 'style': 'word-break:break-word;' }, [
					E('strong', {}, [it.name]),
					' ',
					E('span', { 'class': 'zsqm-tag zsqm-tag-info' }, 'Q' + it.queue),
					lim ? E('span', { 'class': 'zsqm-tag zsqm-tag-warn', 'style': 'margin-left:4px;' },
						'已限速 ↓' + lim.down_kbps + 'k') : ''
				]),
				E('td', { 'class': 'zsqm-text-teal', 'style': 'font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;' }, fmtDuration(it.active_sec)),
				E('td', { 'style': 'font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;' }, fmtBytes(it.bytes)),
				E('td', { 'class': 'zsqm-muted', 'style': 'font-variant-numeric:tabular-nums;white-space:nowrap;' }, pct + ' · ' + fmtCompactNum(it.hits) + ' 流'),
				E('td', { 'style': 'text-align:right;' }, it.app_id > 0 ? E('div', { 'style': 'display:flex;flex-wrap:wrap;justify-content:flex-end;gap:4px;' }, [
					E('button', {
						'type': 'button',
						'class': 'cbi-button cbi-button-action zsqm-btn-sm',
						'click': function() {
							ui.hideModal();
							self.openAppLimitModal({
								app_id: it.app_id,
								cat_id: cid,
								name: it.name,
								mac: isSingleMac ? activeClient.mac : 'any',
								hostname: isSingleMac ? (activeClient.hostname || activeClient.ip) : ''
							});
						}
					}, lim ? '调整限速' : '应用限速'),
					E('button', {
						'type': 'button',
						'class': 'cbi-button zsqm-btn-sm',
						'click': function() {
							ui.hideModal();
							self.openMacPolicyModal(
								isSingleMac ? activeClient.mac : '',
								isSingleMac ? (activeClient.hostname || activeClient.ip) : '',
								null,
								{ app_id: it.app_id, app_name: it.name, cat_id: cid }
							);
						}
					}, '加入时段/配额管控')
				]) : E('span', { 'class': 'zsqm-muted' }, '未细分'))
			]);
		}) : [
			E('tr', {}, [
				E('td', { 'colspan': '5', 'class': 'zsqm-muted', 'style': 'text-align:center;padding:18px;' },
					['当前统计区间内「' + cname + '」分类下暂无已识别的应用流量记录。'])
			])
		];

		ui.showModal([cname + ' — 分类下各应用使用时长与流量明细'], [
			E('div', { 'class': 'zsqm-modal-body' }, [
				E('div', { 'class': 'zsqm-subpanel', 'style': 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;' }, [
					E('div', { 'class': 'zsqm-text-sec', 'style': 'font-size:12.5px;' }, [
						E('strong', { 'style': 'color:var(--zsqm-text);' }, [scopeTitle]),
						' · 识别应用 ', E('strong', { 'style': 'color:var(--zsqm-text);' }, String(apps.length)), ' 款',
						' · 累计使用时长 ', E('strong', { 'class': 'zsqm-text-teal' }, fmtDuration(totalCatSec)),
						' · 累计流量 ', E('strong', { 'style': 'color:var(--zsqm-text);' }, fmtBytes(totalCatBytes))
					]),
					(cid >= 1 && cid <= 12) ? E('div', { 'class': 'zsqm-btn-row' }, [
						E('button', {
							'type': 'button', 'class': 'cbi-button cbi-button-action zsqm-btn-sm',
							'click': function() {
								ui.hideModal();
								self.openAppLimitModal({
									cat_id: cid,
									name: cname,
									mac: isSingleMac ? activeClient.mac : 'any',
									hostname: isSingleMac ? (activeClient.hostname || activeClient.ip) : ''
								});
							}
						}, '整类硬件限速'),
						E('button', {
							'type': 'button', 'class': 'cbi-button cbi-button-apply zsqm-btn-sm',
							'click': function() {
								ui.hideModal();
								self.openMacPolicyModal(
									isSingleMac ? activeClient.mac : '',
									isSingleMac ? (activeClient.hostname || activeClient.ip) : '',
									null,
									{ cat_id: cid }
								);
							}
						}, '整类时段/配额管控')
					]) : ''
				]),
				E('div', { 'class': 'zsqm-table-wrap' }, [
					E('table', { 'class': 'zsqm-table' }, [
						E('thead', {}, E('tr', {}, [
							E('th', {}, '应用名称 / 硬件队列'),
							E('th', {}, '累计使用时长'),
							E('th', {}, '累计使用流量'),
							E('th', {}, '类内占比 / 命中'),
							E('th', { 'style': 'text-align:right;' }, '精准管控操作')
						])),
						E('tbody', {}, rows)
					])
				])
			]),
			E('div', { 'class': 'zsqm-modal-foot right' }, [
				E('button', { 'class': 'cbi-button', 'click': ui.hideModal }, '关闭')
			])
		], 'zsqm-modal', 'zsqm-modal-wide');
	},

	openMacPolicyModal: function(prefillMac, prefillName, existingSid, prefillL7) {
		var self = this;
		prefillL7 = prefillL7 || {};
		var ms = self.lastMacSnap || { clients: [] };
		var clients = Array.isArray(ms.clients) ? ms.clients : [];

		var readUciTokenStr = function(sid, key) {
			var v = uci.get('sqm-npu', sid, key);
			if (Array.isArray(v)) return v.join(',');
			return v ? String(v) : '';
		};

		var rawTq = existingSid ? uci.get('sqm-npu', existingSid, 'target_queue') : null;
		var cur = existingSid ? {
			name: uci.get('sqm-npu', existingSid, 'name') || '',
			mac: uci.get('sqm-npu', existingSid, 'mac') || '',
			mode: uci.get('sqm-npu', existingSid, 'mode') || 'block',
			target_queue: (rawTq != null && rawTq !== '') ? String(rawTq) : '1',
			weekdays: uci.get('sqm-npu', existingSid, 'weekdays') || 'all',
			start_time: uci.get('sqm-npu', existingSid, 'start_time') || '00:00',
			end_time: uci.get('sqm-npu', existingSid, 'end_time') || '24:00',
			up_kbps: uci.get('sqm-npu', existingSid, 'up_kbps') || '512',
			down_kbps: uci.get('sqm-npu', existingSid, 'down_kbps') || '2048',
			cats: readUciTokenStr(existingSid, 'cats'),
			apps: readUciTokenStr(existingSid, 'apps'),
			quota_min: uci.get('sqm-npu', existingSid, 'quota_min') || '0',
			quota_mb: uci.get('sqm-npu', existingSid, 'quota_mb') || '0',
			quic_fallback: uci.get('sqm-npu', existingSid, 'quic_fallback'),
			block_doh: uci.get('sqm-npu', existingSid, 'block_doh') === '1',
			enabled: uci.get('sqm-npu', existingSid, 'enabled') !== '0'
		} : {
			name: prefillName || '',
			mac: prefillMac || (clients[0] ? clients[0].mac : ''),
			mode: prefillL7.mode || 'block',
			target_queue: '1',
			weekdays: 'all',
			start_time: (prefillL7.app_id || prefillL7.cat_id) ? '00:00' : '23:00',
			end_time: (prefillL7.app_id || prefillL7.cat_id) ? '24:00' : '07:00',
			up_kbps: '512',
			down_kbps: '2048',
			cats: (prefillL7.cat_id && !prefillL7.app_id) ? String(prefillL7.cat_id) : '',
			apps: prefillL7.app_id ? String(prefillL7.app_id) : '',
			quota_min: '0',
			quota_mb: '0',
			quic_fallback: null,
			block_doh: false,
			enabled: true
		};

		/* Build candidate app dictionary from portrait clients + live rules + app_hits + app_limits + prefill */
		var appDict = {};
		clients.forEach(function(cl) {
			(cl.apps || []).forEach(function(ap) {
				if (Number(ap.app_id) > 0) {
					var aid = Number(ap.app_id);
					if (!appDict[aid]) {
						appDict[aid] = {
							id: aid,
							cat_id: Number(ap.cat_id) || 0,
							name: cleanAppLabel(ap.app_name || ap.label),
							bytes: 0
						};
					}
					appDict[aid].bytes += Number(ap.bytes) || 0;
				}
			});
		});
		(ms.rules || []).forEach(function(r) {
			(r.apps || []).forEach(function(a) {
				if (Number(a.id) > 0 && !appDict[a.id])
					appDict[a.id] = { id: Number(a.id), cat_id: Number(a.cat_id) || 0, name: cleanAppLabel(a.name), bytes: 0 };
			});
		});
		((self.lastStatus && self.lastStatus.app_hits) || []).forEach(function(ah) {
			var aid = Number(ah.app_id);
			if (aid > 0 && !appDict[aid])
				appDict[aid] = { id: aid, cat_id: Number(ah.cat_id) || 0, name: cleanAppLabel(ah.name || ah.app_name || ('应用#' + aid)), bytes: 0 };
		});
		(ms.app_limits || (self.lastStatus && self.lastStatus.app_limits) || []).forEach(function(al) {
			var aid = Number(al.app_id);
			if (aid > 0 && !appDict[aid])
				appDict[aid] = { id: aid, cat_id: Number(al.cat_id) || 0, name: cleanAppLabel(al.app_name || al.label || ('应用#' + aid)), bytes: 0 };
		});
		if (Number(prefillL7.app_id) > 0 && !appDict[prefillL7.app_id]) {
			appDict[prefillL7.app_id] = {
				id: Number(prefillL7.app_id),
				cat_id: Number(prefillL7.cat_id) || 0,
				name: cleanAppLabel(prefillL7.app_name || ('应用#' + prefillL7.app_id)),
				bytes: 1
			};
		}

		var nameIn = E('input', { 'class': 'cbi-input-text', 'type': 'text', 'value': cur.name, 'placeholder': '例如：儿童平板 / 客厅电视 / 办公主机' });
		var macIn = E('input', { 'class': 'cbi-input-text', 'type': 'text', 'value': cur.mac, 'placeholder': 'aa:bb:cc:dd:ee:ff' });
		var devPick = E('select', {
			'class': 'cbi-input-select',
			'change': function(ev) {
				var v = ev.target.value;
				if (!v) return;
				var found = clients.find(function(c) { return c.mac === v; });
				macIn.value = v;
				if (found && !nameIn.value.trim())
					nameIn.value = found.hostname || found.ip || v;
			}
		}, [E('option', { 'value': '' }, '— 从行为画像在线终端快捷选择 —')].concat(clients.map(function(c) {
			return E('option', {
				'value': c.mac,
				'selected': (cur.mac && String(cur.mac).toLowerCase() === String(c.mac).toLowerCase()) ? '' : null
			}, [(c.hostname || c.ip || '终端') + ' (' + c.mac + ')']);
		})));

		var parsedTq = parseInt(cur.target_queue, 10);
		if (isNaN(parsedTq) || parsedTq < 0 || parsedTq > 7) parsedTq = 1;
		var initModeVal = String(cur.mode || 'block').toLowerCase();
		if (initModeVal === 'drop') initModeVal = 'block';
		else if (initModeVal === 'throttle') initModeVal = 'low';
		else if (initModeVal === 'priority') initModeVal = 'vip';
		else if (initModeVal === 'queue') initModeVal = 'q' + parsedTq;

		var lowWrap = E('div', { 'class': 'zsqm-form-grid-2', 'style': 'display:' + (initModeVal === 'low' ? 'grid' : 'none') + ';margin-top:8px;' });
		var upIn = E('input', { 'class': 'cbi-input-text', 'type': 'number', 'min': '64', 'value': cur.up_kbps });
		var downIn = E('input', { 'class': 'cbi-input-text', 'type': 'number', 'min': '64', 'value': cur.down_kbps });
		lowWrap.appendChild(E('label', { 'class': 'zsqm-field' }, [E('span', {}, '上行限速配额 (kbit/s，≥64)：'), upIn]));
		lowWrap.appendChild(E('label', { 'class': 'zsqm-field' }, [E('span', {}, '下行限速配额 (kbit/s，≥64)：'), downIn]));

		var modeSel = E('select', {
			'class': 'cbi-input-select',
			'change': function(ev) {
				lowWrap.style.display = (ev.target.value === 'low') ? 'grid' : 'none';
			}
		}, [
			E('option', { 'value': 'block', 'selected': initModeVal === 'block' ? '' : null }, '精准阻断（TCP RST 快速阻断 + 自动踢除已卸载 NPU 硬件流）'),
			E('option', { 'value': 'low',   'selected': initModeVal === 'low'   ? '' : null }, 'NPU 硬件限速（对所选应用/分类或整机绑定 PLCR-4K 令牌桶）'),
			E('option', { 'value': 'vip',   'selected': initModeVal === 'vip'   ? '' : null }, 'VIP 高优保障（优先进入 Q1 低时延高权队列 + 豁免 P2P 惩罚）'),
			E('option', { 'value': 'q0',    'selected': initModeVal === 'q0'    ? '' : null }, '锁定硬件队列 Q0（最高优控制 / VoIP 专线）'),
			E('option', { 'value': 'q1',    'selected': initModeVal === 'q1'    ? '' : null }, '锁定硬件队列 Q1（电竞对战 / 视频会议）'),
			E('option', { 'value': 'q2',    'selected': initModeVal === 'q2'    ? '' : null }, '锁定硬件队列 Q2（社交通讯 / 互动直播）'),
			E('option', { 'value': 'q3',    'selected': initModeVal === 'q3'    ? '' : null }, '锁定硬件队列 Q3（直播与优先网页）'),
			E('option', { 'value': 'q4',    'selected': initModeVal === 'q4'    ? '' : null }, '锁定硬件队列 Q4（影音流媒与常规）'),
			E('option', { 'value': 'q5',    'selected': initModeVal === 'q5'    ? '' : null }, '锁定硬件队列 Q5（视频缓冲流降权）'),
			E('option', { 'value': 'q6',    'selected': initModeVal === 'q6'    ? '' : null }, '锁定硬件队列 Q6（后台大文件下载）'),
			E('option', { 'value': 'q7',    'selected': initModeVal === 'q7'    ? '' : null }, '锁定硬件队列 Q7（最低优背景流压制）')
		]);

		var selCats = {};
		cur.cats.split(/[\s,]+/).forEach(function(x) { var n = parseInt(x, 10); if (n >= 1 && n <= 12) selCats[n] = true; });
		var selApps = {};
		cur.apps.split(/[\s,]+/).forEach(function(x) {
			var n = parseInt(x, 10);
			if (n > 0) {
				selApps[n] = true;
				if (!appDict[n])
					appDict[n] = { id: n, cat_id: 0, name: '应用#' + n, bytes: 0 };
			}
		});

		var hasInitScope = Object.keys(selCats).length > 0 || Object.keys(selApps).length > 0;
		var defaultQuic = cur.quic_fallback != null ? (cur.quic_fallback !== '0') : hasInitScope;
		var quicTouched = (cur.quic_fallback != null);
		var catChecks = {};
		var appChecks = {};
		var quicCb = E('input', {
			'type': 'checkbox',
			'checked': defaultQuic ? 'checked' : null,
			'change': function() { quicTouched = true; }
		});
		var syncDefaultQuic = function() {
			if (quicTouched) return;
			var hasScope = Object.keys(catChecks).some(function(k) { return catChecks[k].checked; }) ||
			               Object.keys(appChecks).some(function(k) { return appChecks[k].checked; });
			quicCb.checked = hasScope;
		};

		var catGrid = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;' }, ALL_CAT_DEFS.map(function(cd) {
			var cb = E('input', { 'type': 'checkbox', 'checked': selCats[cd.id] ? 'checked' : null, 'change': syncDefaultQuic });
			catChecks[cd.id] = cb;
			return E('label', { 'class': 'zsqm-chip-cat' }, [
				cb,
				E('span', { 'style': 'width:7px;height:7px;border-radius:50%;flex-shrink:0;background:' + cd.color + ';' }),
				cd.name
			]);
		}));

		var appList = Object.keys(appDict).map(function(k) { return appDict[k]; })
			.sort(function(a, b) {
				var sa = selApps[a.id] ? 1 : 0, sb = selApps[b.id] ? 1 : 0;
				return (sb - sa) || (b.bytes - a.bytes) || (a.id - b.id);
			});
		var appGrid = appList.length ? E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;' }, appList.map(function(ap) {
			var cb = E('input', { 'type': 'checkbox', 'checked': selApps[ap.id] ? 'checked' : null, 'change': syncDefaultQuic });
			appChecks[ap.id] = cb;
			return E('label', { 'class': 'zsqm-chip-app' }, [
				cb, ap.name
			]);
		})) : E('div', { 'class': 'zsqm-muted', 'style': 'margin-top:4px;' },
			'当前暂无细分应用记录，可先勾选上方 12 大类，或在终端产生流量后从「终端行为画像」分类弹窗一键带入。');

		var qMinIn = E('input', { 'class': 'cbi-input-text', 'type': 'number', 'min': '0', 'value': cur.quota_min, 'placeholder': '0 = 时段内立即生效' });
		var qMbIn = E('input', { 'class': 'cbi-input-text', 'type': 'number', 'min': '0', 'value': cur.quota_mb, 'placeholder': '0 = 不限流量' });

		var dohCb = E('input', { 'type': 'checkbox', 'checked': cur.block_doh ? 'checked' : null });

		var isAllDay = (cur.start_time === '00:00' && (cur.end_time === '24:00' || cur.end_time === '00:00'));
		var initStart = isAllDay ? '00:00' : (cur.start_time === '24:00' ? '00:00' : cur.start_time);
		var initEnd = isAllDay ? '23:59' : (cur.end_time === '24:00' ? '23:59' : cur.end_time);
		var startIn = E('input', { 'class': 'cbi-input-text', 'type': 'time', 'value': initStart, 'disabled': isAllDay ? 'disabled' : null, 'style': 'width:128px;max-width:100%;' });
		var endIn = E('input', { 'class': 'cbi-input-text', 'type': 'time', 'value': initEnd, 'disabled': isAllDay ? 'disabled' : null, 'style': 'width:128px;max-width:100%;' });
		var allDayCb = E('input', {
			'type': 'checkbox',
			'checked': isAllDay ? 'checked' : null,
			'change': function(ev) {
				var on = !!ev.target.checked;
				startIn.disabled = on;
				endIn.disabled = on;
			}
		});

		var initDays = {};
		var wRaw = String(cur.weekdays || 'all').trim().toLowerCase();
		if (wRaw === 'all' || wRaw === '*') {
			WEEKDAY_ITEMS.forEach(function(w) { initDays[w.val] = true; });
		} else if (wRaw === 'weekdays') {
			['1', '2', '3', '4', '5'].forEach(function(k) { initDays[k] = true; });
		} else if (wRaw === 'weekend') {
			['0', '6'].forEach(function(k) { initDays[k] = true; });
		} else {
			wRaw.split(/[\s,]+/).forEach(function(k) {
				if (k === '7') k = '0';
				initDays[k] = true;
			});
		}

		var dayChecks = {};
		var dayRow = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:10px;margin-top:6px;' }, WEEKDAY_ITEMS.map(function(w) {
			var cb = E('input', { 'type': 'checkbox', 'checked': initDays[w.val] ? 'checked' : null });
			dayChecks[w.val] = cb;
			return E('label', { 'style': 'display:inline-flex;align-items:center;gap:4px;font-size:12.5px;' }, [cb, w.label]);
		}));

		ui.showModal(existingSid ? '编辑企业级 L7 精准管控策略' : '新增企业级 L7 精准时段 / 配额管控策略', [
			E('div', { 'class': 'zsqm-modal-body' }, [
				E('label', { 'class': 'zsqm-field' }, [E('span', {}, '从行为画像快捷选择终端：'), devPick]),
				E('div', { 'class': 'zsqm-form-grid-2' }, [
					E('label', { 'class': 'zsqm-field' }, [E('span', {}, '终端备注名称：'), nameIn]),
					E('label', { 'class': 'zsqm-field' }, [E('span', {}, '终端 MAC 地址：'), macIn])
				]),
				E('div', {}, [
					E('label', { 'class': 'zsqm-field' }, [E('span', {}, '管控动作（联动 NPU 硬件流表与 PLCR-4K）：'), modeSel]),
					lowWrap
				]),
				E('div', { 'class': 'zsqm-subpanel' }, [
					E('div', { 'style': 'font-weight:700;font-size:12.5px;color:var(--zsqm-text);margin-bottom:4px;' },
						'精准受控业务范围（全部留空 = 管控该终端整机；勾选分类或应用 = 仅精准管控所选业务，不影响该机其他网络使用）'),
					E('div', { 'class': 'zsqm-muted' }, '按 12 大类勾选：'),
					catGrid,
					E('div', { 'class': 'zsqm-muted', 'style': 'margin-top:8px;' }, '按已识别具体应用勾选（最多同时选 8 款）：'),
					appGrid
				]),
				E('div', { 'class': 'zsqm-form-grid-2' }, [
					E('label', { 'class': 'zsqm-field' }, [E('span', {}, '每日可用时长配额（分钟，0=进入时段即生效）：'), qMinIn]),
					E('label', { 'class': 'zsqm-field' }, [E('span', {}, '每日可用流量配额（MB，0=进入时段即生效）：'), qMbIn])
				]),
				E('div', {}, [
					E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;' }, [
						E('span', { 'class': 'zsqm-text-sec', 'style': 'font-size:12.5px;' }, '生效星期：'),
						E('span', { 'style': 'display:flex;gap:8px;font-size:12px;' }, [
							E('a', { 'href': '#', 'click': function(e) { e.preventDefault(); WEEKDAY_ITEMS.forEach(function(w) { dayChecks[w.val].checked = true; }); } }, '每天'),
							E('a', { 'href': '#', 'click': function(e) { e.preventDefault(); WEEKDAY_ITEMS.forEach(function(w) { dayChecks[w.val].checked = ['1','2','3','4','5'].indexOf(w.val) >= 0; }); } }, '工作日'),
							E('a', { 'href': '#', 'click': function(e) { e.preventDefault(); WEEKDAY_ITEMS.forEach(function(w) { dayChecks[w.val].checked = ['0','6'].indexOf(w.val) >= 0; }); } }, '周末')
						])
					]),
					dayRow
				]),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:12.5px;' }, [
					E('span', { 'class': 'zsqm-text-sec' }, '生效时间段（支持跨午夜，如 23:00 至 07:00）：'),
					startIn, E('span', {}, '至'), endIn,
					E('label', { 'style': 'display:inline-flex;align-items:center;gap:4px;font-size:12.5px;' }, [
						allDayCb, '全天生效 (00:00–24:00)'
					])
				]),
				E('div', { 'class': 'zsqm-callout-warn' }, [
					E('label', { 'style': 'display:inline-flex;align-items:center;gap:5px;cursor:pointer;' }, [
						quicCb, '防 QUIC 加密绕行（阻断 UDP:443 强制回退 TCP TLS SNI 精准识别）'
					]),
					E('label', { 'style': 'display:inline-flex;align-items:center;gap:5px;cursor:pointer;' }, [
						dohCb, '防 DoH/DoT 与代理逃逸（拦截加密 DNS :853 与代理隧道绕行）'
					])
				])
			]),
			E('div', { 'class': 'zsqm-modal-foot right' }, [
				E('button', { 'class': 'cbi-button', 'click': ui.hideModal }, _('Cancel')),
				E('button', {
					'class': 'cbi-button cbi-button-save',
					'click': function() {
						var mac = String(macIn.value || '').trim().toLowerCase();
						if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac) ||
						    mac === '00:00:00:00:00:00' ||
						    (parseInt(mac.slice(0, 2), 16) & 1) !== 0) {
							ui.addNotification(null, E('p', {}, '请输入合法的单播终端 MAC 地址（格式如 aa:bb:cc:dd:ee:ff）。'), 'warning');
							return;
						}
						var picked = [];
						WEEKDAY_ITEMS.forEach(function(w) {
							if (dayChecks[w.val].checked) picked.push(w.val);
						});
						if (!picked.length) {
							ui.addNotification(null, E('p', {}, '请至少勾选一天生效星期。'), 'warning');
							return;
						}
						var pickedCats = [];
						Object.keys(catChecks).forEach(function(cid) {
							if (catChecks[cid].checked) pickedCats.push(cid);
						});
						var pickedApps = [];
						appList.forEach(function(ap) {
							if (appChecks[ap.id] && appChecks[ap.id].checked && pickedApps.length < 8)
								pickedApps.push(String(ap.id));
						});

						var mv = modeSel.value;
						var uciMode = mv, uciTq = '1';
						if (/^q[0-7]$/.test(mv)) {
							uciMode = 'queue';
							uciTq = mv.slice(1);
						}

						var wVal = (picked.length === 7) ? 'all' : picked.join(',');
						var stVal = allDayCb.checked ? '00:00' : (startIn.value || '00:00');
						var enVal = allDayCb.checked ? '24:00' : (endIn.value || '23:59');
						var sid = existingSid || uci.add('sqm-npu', 'mac_policy');
						uci.set('sqm-npu', sid, 'enabled', cur.enabled ? '1' : '0');
						uci.set('sqm-npu', sid, 'name', String(nameIn.value || '').trim() || mac);
						uci.set('sqm-npu', sid, 'mac', mac);
						uci.set('sqm-npu', sid, 'mode', uciMode);
						uci.set('sqm-npu', sid, 'target_queue', uciTq);
						uci.set('sqm-npu', sid, 'weekdays', wVal);
						uci.set('sqm-npu', sid, 'start_time', stVal);
						uci.set('sqm-npu', sid, 'end_time', enVal);
						if (uciMode === 'low') {
							uci.set('sqm-npu', sid, 'up_kbps', String(Math.max(64, parseInt(upIn.value, 10) || 512)));
							uci.set('sqm-npu', sid, 'down_kbps', String(Math.max(64, parseInt(downIn.value, 10) || 2048)));
						}
						if (pickedCats.length) uci.set('sqm-npu', sid, 'cats', pickedCats.join(','));
						else uci.unset('sqm-npu', sid, 'cats');
						if (pickedApps.length) uci.set('sqm-npu', sid, 'apps', pickedApps.join(','));
						else uci.unset('sqm-npu', sid, 'apps');

						var qMin = Math.max(0, parseInt(qMinIn.value, 10) || 0);
						var qMb = Math.max(0, parseInt(qMbIn.value, 10) || 0);
						if (qMin > 0) uci.set('sqm-npu', sid, 'quota_min', String(qMin));
						else uci.unset('sqm-npu', sid, 'quota_min');
						if (qMb > 0) uci.set('sqm-npu', sid, 'quota_mb', String(qMb));
						else uci.unset('sqm-npu', sid, 'quota_mb');

						uci.set('sqm-npu', sid, 'quic_fallback', quicCb.checked ? '1' : '0');
						uci.set('sqm-npu', sid, 'block_doh', dohCb.checked ? '1' : '0');

						ui.hideModal();
						return self.commitSqmUci().then(function() {
							return self.runCtlAndRefresh(['apply'], '已保存并立即同步 NPU L7 精准管控策略与防火墙集合。');
						}).catch(function(err) {
							ui.addNotification(null, E('p', {}, ['保存管控策略失败：' + (err && err.message ? err.message : String(err))]), 'danger');
						});
					}
				}, '保存并立即生效')
			])
		], 'zsqm-modal', 'zsqm-modal-wide');
	},

	renderSchedulePanel: function() {
		var self = this;
		var ms = self.lastMacSnap || { clients: [], rules: [], app_limits: [], audit: [] };
		var st = self.lastStatus || {};
		var clients = Array.isArray(ms.clients) ? ms.clients : [];
		var liveRules = Array.isArray(ms.rules) ? ms.rules : [];
		var appLimits = Array.isArray(ms.app_limits) ? ms.app_limits : (Array.isArray(st.app_limits) ? st.app_limits : []);
		var audits = Array.isArray(ms.audit) ? ms.audit : [];
		var sections = uci.sections('sqm-npu', 'mac_policy') || [];

		var clientByMac = {};
		clients.forEach(function(c) {
			if (c && c.mac) clientByMac[String(c.mac).toLowerCase()] = c;
		});

		/* Build app name resolver from portrait + live rules */
		var appNameMap = {};
		clients.forEach(function(c) {
			(c.apps || []).forEach(function(a) {
				if (Number(a.app_id) > 0)
					appNameMap[a.app_id] = cleanAppLabel(a.app_name || a.label);
			});
		});
		liveRules.forEach(function(r) {
			(r.apps || []).forEach(function(a) {
				if (Number(a.id) > 0)
					appNameMap[a.id] = cleanAppLabel(a.name);
			});
		});
		var catNameMap = {};
		ALL_CAT_DEFS.forEach(function(cd) { catNameMap[cd.id] = cd.name; });

		/* Match UCI sections with live kernel rule telemetry (quota usage, active status, resolved app names) */
		var findLiveRule = function(sec) {
			var sid = sec['.name'];
			var byId = liveRules.find(function(r) { return r.uci_id && r.uci_id === sid; });
			if (byId) return byId;
			var m = String(sec.mac || '').toLowerCase();
			return liveRules.find(function(r) {
				return String(r.mac || '').toLowerCase() === m &&
				       (r.start || '00:00') === (sec.start_time || '00:00');
			}) || null;
		};

		/* Group policies + per-MAC app_limits by client MAC */
		var macMap = {};
		var ensureGroup = function(macRaw, fallbackName) {
			var m = String(macRaw || '').toLowerCase();
			if (!m) return null;
			if (!macMap[m]) {
				var cl = clientByMac[m] || null;
				macMap[m] = {
					mac: m,
					client: cl,
					title: (cl && (cl.hostname || cl.ip)) || fallbackName || m,
					ip: cl ? (cl.ip || '') : '',
					secs: [],
					limits: []
				};
			}
			return macMap[m];
		};

		sections.forEach(function(sec) {
			var g = ensureGroup(sec.mac, sec.name);
			if (g) g.secs.push(sec);
		});
		appLimits.forEach(function(al) {
			if (al.mac) {
				var g = ensureGroup(al.mac, '');
				if (g) g.limits.push(al);
			}
		});

		var renderModeBadge = function(sec) {
			var m = sec.mode || 'block';
			var tq = (sec.target_queue != null && sec.target_queue !== '') ? sec.target_queue : 1;
			if (m === 'block')
				return E('span', { 'class': 'zsqm-badge zsqm-b-blk' }, '精准阻断');
			if (m === 'low')
				return E('span', { 'class': 'zsqm-badge zsqm-b-low' }, ['硬件限速 ↑' + (sec.up_kbps || 512) + '/↓' + (sec.down_kbps || 2048) + 'k']);
			if (m === 'queue')
				return E('span', { 'class': 'zsqm-badge zsqm-b-vip' }, ['锁定队列 Q' + tq]);
			return E('span', { 'class': 'zsqm-badge zsqm-b-vip' }, 'VIP 优先保障');
		};

		var parseScopeTags = function(sec, lr) {
			var tags = [];
			var catIds = [];
			var rawCats = Array.isArray(sec.cats) ? sec.cats.join(',') : String(sec.cats || '');
			rawCats.split(/[\s,]+/).forEach(function(x) {
				var n = parseInt(x, 10);
				if (n >= 1 && n <= 12 && catIds.indexOf(n) < 0) catIds.push(n);
			});
			catIds.forEach(function(cid) {
				tags.push(E('span', { 'class': 'zsqm-tag zsqm-tag-purple' },
					['分类 · ' + (catNameMap[cid] || ('#' + cid))]));
			});

			var appIds = [];
			var rawApps = Array.isArray(sec.apps) ? sec.apps.join(',') : String(sec.apps || '');
			rawApps.split(/[\s,]+/).forEach(function(x) {
				var n = parseInt(x, 10);
				if (n > 0 && appIds.indexOf(n) < 0) appIds.push(n);
			});
			appIds.forEach(function(aid) {
				var anm = appNameMap[aid];
				if (!anm && lr && Array.isArray(lr.apps)) {
					var fa = lr.apps.find(function(x) { return Number(x.id) === aid; });
					if (fa) anm = cleanAppLabel(fa.name);
				}
				tags.push(E('span', { 'class': 'zsqm-tag zsqm-tag-info' },
					['应用 · ' + (anm || ('#' + aid))]));
			});

			if (!tags.length) {
				tags.push(E('span', { 'class': 'zsqm-tag zsqm-tag-neutral' }, '整机全部业务'));
			}
			if (sec.quic_fallback !== '0' && (catIds.length || appIds.length || sec.quic_fallback === '1')) {
				tags.push(E('span', { 'class': 'zsqm-tag zsqm-tag-warn' }, 'QUIC降级'));
			}
			if (sec.block_doh === '1') {
				tags.push(E('span', { 'class': 'zsqm-tag zsqm-tag-err' }, '防DoH/代理'));
			}
			return tags;
		};

		var macKeys = Object.keys(macMap);
		var unmanagedClients = clients.filter(function(c) {
			return c && c.mac && !macMap[String(c.mac).toLowerCase()];
		});

		var auditEventMeta = {
			app_block:  { text: 'L7 应用精准阻断', cls: 'zsqm-tag-err' },
			app_limit:  { text: 'L7 应用硬件限速', cls: 'zsqm-tag-info' },
			quota_hit:  { text: '每日配额超限触发', cls: 'zsqm-tag-warn' },
			doh_guard:  { text: '防逃逸拦截 (DoH/代理)', cls: 'zsqm-tag-purple' },
			pcdn_alert: { text: 'PCDN 高比例上传告警', cls: 'zsqm-tag-warn' }
		};

		return E('div', { 'style': 'display:flex;flex-direction:column;gap:14px;' }, [
			/* Main Client-Centric L7 Policy Card */
			E('div', { 'class': 'zsqm-card' }, [
				E('div', { 'class': 'zsqm-sec-hd' }, [
					E('div', {}, [
						E('div', { 'class': 'zsqm-sec-title' }, '客户端 L7 应用 / 分类精准时段与配额管控（联动行为画像）'),
						E('div', { 'class': 'zsqm-muted' },
							'支持按 MAC 精准阻断、硬件限速或锁定队列至指定应用/12 大类，内置每日时长/流量配额、QUIC 回退 TLS SNI 及防 DoH/代理逃逸控制。')
					]),
					E('div', { 'class': 'zsqm-btn-row' }, [
						E('button', {
							'class': 'cbi-button cbi-button-add',
							'click': function() { self.openMacPolicyModal('', ''); }
						}, '+ 新增精准管控策略'),
						E('button', {
							'class': 'cbi-button cbi-button-action',
							'click': function() { self.openAppLimitModal({}); }
						}, '+ 新增应用硬件限速'),
						E('button', {
							'class': 'cbi-button cbi-button-apply',
							'click': function() {
								return self.runCtlAndRefresh(['sync-mac-policy', '--force'], '已立即校准全部客户端 L7 时段、配额与防逃逸策略。');
							}
						}, '立即校准状态')
					])
				]),

				/* Quick jump chips from Behavior Portrait online clients */
				unmanagedClients.length ? E('div', { 'class': 'zsqm-unmanaged' }, [
					E('span', { 'class': 'zsqm-text-sec', 'style': 'font-size:12px;font-weight:600;' }, '在线未受控终端一键配置：')
				].concat(unmanagedClients.slice(0, 10).map(function(cl) {
					var topApp = (cl.apps && cl.apps[0] && cl.apps[0].app_id > 0) ? cleanAppLabel(cl.apps[0].app_name) : '';
					return E('button', {
						'type': 'button',
						'class': 'cbi-button zsqm-btn-sm',
						'click': function() {
							self.openMacPolicyModal(cl.mac, cl.hostname || cl.ip);
						}
					}, [(cl.hostname || cl.ip || cl.mac) + (topApp ? (' · 活跃:' + topApp) : '')]);
				}))) : '',

				macKeys.length ? E('div', { 'class': 'zsqm-ctl-grid' }, macKeys.map(function(m) {
					var grp = macMap[m];
					var cl = grp.client;
					return E('div', { 'class': 'zsqm-ctl-card' }, [
						E('div', { 'style': 'display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;' }, [
							E('div', { 'style': 'min-width:0;' }, [
								E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
									E('strong', { 'style': 'font-size:14px;color:var(--zsqm-text);' }, [grp.title]),
									cl ? E('span', { 'class': 'zsqm-tag zsqm-tag-ok' }, '在线') : E('span', { 'class': 'zsqm-tag zsqm-tag-neutral' }, '离线/待命'),
									(cl && cl.is_pcdn) ? E('span', { 'class': 'zsqm-badge zsqm-b-blk' }, 'PCDN 异常高上传') : '',
									(cl && cl.quota_hit) ? E('span', { 'class': 'zsqm-badge zsqm-b-low' }, '配额已触发') : ''
								]),
								E('div', { 'class': 'zsqm-muted', 'style': 'margin-top:2px;' },
									grp.mac + (grp.ip ? (' · IP ' + grp.ip) : '') +
									(cl ? (' · 今日流量 ' + fmtBytes((Number(cl.rx_bytes) || 0) + (Number(cl.tx_bytes) || 0))) : ''))
							]),
							E('div', { 'style': 'display:flex;gap:4px;flex-wrap:wrap;' }, [
								cl ? E('button', {
									'type': 'button', 'class': 'cbi-button zsqm-btn-sm',
									'click': function() {
										self.selectedMac = cl.mac;
										self.activePanel = 'behavior';
										self.refreshActiveView();
									}
								}, '行为画像') : '',
								E('button', {
									'type': 'button', 'class': 'cbi-button cbi-button-action zsqm-btn-sm',
									'click': function() { self.openMacPolicyModal(grp.mac, grp.title); }
								}, '+ 加规则')
							])
						]),

						/* Per-MAC independent L7 PLCR rate limits */
						grp.limits.length ? E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;' }, grp.limits.map(function(al) {
							return E('span', {
								'class': 'zsqm-tag zsqm-tag-teal',
								'style': 'cursor:pointer;',
								'title': '点击调整或解除该单机应用硬件限速',
								'click': function() {
									self.openAppLimitModal({ app_id: al.app_id, cat_id: al.cat_id, name: al.app_name, mac: al.mac });
								}
							}, ['单机限速 · ' + cleanAppLabel(al.app_name || al.label) + ' ↑' + al.up_kbps + '/↓' + al.down_kbps + 'k (' + (al.flows || 0) + '流)']);
						})) : '',

						/* Scheduled / Quota L7 rules for this MAC */
						E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;' }, grp.secs.map(function(sec) {
							var sid = sec['.name'];
							var en = sec.enabled !== '0';
							var lr = findLiveRule(sec);
							var activeNow = en && lr && !!lr.active;
							var qMin = Number(sec.quota_min || (lr && lr.quota_min) || 0);
							var qMb = Number(sec.quota_mb || (lr && lr.quota_mb) || 0);
							var usedSec = lr ? (Number(lr.used_sec) || 0) : 0;
							var usedMb = lr ? (Number(lr.used_mb) || 0) : 0;
							var qPct = 0;
							if (qMin > 0) qPct = Math.max(qPct, Math.min(100, (usedSec * 100) / (qMin * 60)));
							if (qMb > 0)  qPct = Math.max(qPct, Math.min(100, (usedMb * 100) / qMb));

							return E('div', { 'class': 'zsqm-subpanel', 'style': 'padding:9px 10px;border-radius:9px;' }, [
								E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;' }, [
									E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
										E('input', {
											'type': 'checkbox',
											'checked': en ? 'checked' : null,
											'title': '启用/停用此条管控策略',
											'change': function(ev) {
												uci.set('sqm-npu', sid, 'enabled', ev.target.checked ? '1' : '0');
												self.commitSqmUci().then(function() {
													return self.runCtlAndRefresh(['apply'], '已更新管控策略开关并同步内核与防火墙。');
												}).catch(function(err) {
													ui.addNotification(null, E('p', {}, ['更新管控策略开关失败：' + (err && err.message ? err.message : String(err))]), 'danger');
												});
											}
										}),
										renderModeBadge(sec),
										E('span', { 'class': 'zsqm-text-sec', 'style': 'font-size:12px;' },
											[weekdaysStrText(sec.weekdays) + ' ' + (sec.start_time || '00:00') + '–' + (sec.end_time || '24:00')]),
										!en
											? E('span', { 'class': 'zsqm-muted' }, '已停用')
											: (activeNow
												? E('span', { 'class': 'zsqm-text-ok', 'style': 'font-size:11.5px;font-weight:700;' }, '● 生效中')
												: ((qMin > 0 || qMb > 0)
													? E('span', { 'class': 'zsqm-text-teal', 'style': 'font-size:11.5px;font-weight:600;' }, '● 配额监测中')
													: E('span', { 'class': 'zsqm-muted' }, '○ 待进入时段')))
									]),
									E('div', { 'style': 'display:flex;gap:4px;' }, [
										E('button', {
											'type': 'button', 'class': 'cbi-button zsqm-btn-sm',
											'click': function() { self.openMacPolicyModal(sec.mac, sec.name, sid); }
										}, '编辑'),
										E('button', {
											'type': 'button', 'class': 'cbi-button cbi-button-remove zsqm-btn-sm',
											'click': function() {
												uci.remove('sqm-npu', sid);
												self.commitSqmUci().then(function() {
													return self.runCtlAndRefresh(['apply'], '已删除该管控策略。');
												}).catch(function(err) {
													ui.addNotification(null, E('p', {}, ['删除管控策略失败：' + (err && err.message ? err.message : String(err))]), 'danger');
												});
											}
										}, '删除')
									])
								]),
								E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:5px;margin-top:6px;' }, parseScopeTags(sec, lr)),
								(qMin > 0 || qMb > 0) ? E('div', { 'style': 'margin-top:6px;' }, [
									E('div', { 'class': 'zsqm-muted', 'style': 'display:flex;justify-content:space-between;gap:6px;font-size:11.5px;' }, [
										E('span', {},
											'今日配额进度：' +
											(qMin > 0 ? ('已用时长 ' + fmtDuration(usedSec) + ' / ' + qMin + '分') : '') +
											(qMin > 0 && qMb > 0 ? ' · ' : '') +
											(qMb > 0 ? ('已用流量 ' + usedMb + ' MB / ' + qMb + ' MB') : '')),
										E('strong', { 'class': (lr && lr.quota_hit) ? 'zsqm-text-err' : 'zsqm-text-teal' },
											(lr && lr.quota_hit) ? '已超额触发管控' : (qPct.toFixed(0) + '%'))
									]),
									E('div', { 'class': 'zsqm-qbar' }, [
										E('div', {
											'class': 'zsqm-qbar-fill',
											'style': 'width:' + qPct.toFixed(1) + '%;background:' + ((lr && lr.quota_hit) ? 'var(--zsqm-qbar-err)' : 'var(--zsqm-qbar-ok)') + ';'
										})
									])
								]) : ''
							]);
						}))
					]);
				})) : E('div', { 'class': 'zsqm-muted', 'style': 'padding:12px 0;' },
					'当前尚未配置客户端管控规则。点击右上角「+ 新增精准管控策略」或从「终端行为画像」点击任意分类/应用，即可针对单台终端的应用、大类、时长配额设置精准管控。')
			]),

			/* Global & Per-MAC L7 App/Category Rate-Limits Card */
			E('div', { 'class': 'zsqm-card' }, [
				E('div', { 'class': 'zsqm-sec-hd' }, [
					E('div', {}, [
						E('div', { 'class': 'zsqm-sec-title' }, 'L7 识别应用 / 大类硬件限速桶总览（PLCR-4K）'),
						E('div', { 'class': 'zsqm-muted' }, '独立于时段策略，全天候对识别命中的应用或大类执行 NPU 硬件双桶限速，重启自动恢复。')
					]),
					appLimits.length ? E('button', {
						'class': 'cbi-button cbi-button-remove zsqm-btn-sm',
						'click': function() {
							return self.runCtlAndRefresh(['app-limit', 'clear'], '已清空全部 L7 应用与分类硬件限速规则。');
						}
					}, '清空全部应用限速') : ''
				]),
				appLimits.length ? E('table', { 'class': 'zsqm-table' }, [
					E('thead', {}, E('tr', {}, [
						E('th', {}, '受控应用 / 大类'),
						E('th', {}, '作用终端范围'),
						E('th', {}, '上下行硬件限速配额'),
						E('th', {}, '当前关联硬件流'),
						E('th', { 'style': 'text-align:right;' }, _('Actions'))
					])),
					E('tbody', {}, appLimits.map(function(al) {
						var cl = al.mac ? clientByMac[String(al.mac).toLowerCase()] : null;
						var tgtArg = Number(al.app_id) > 0 ? ('app:' + al.app_id) : ('cat:' + al.cat_id);
						return E('tr', {}, [
							E('td', {}, E('strong', {}, [cleanAppLabel(al.label || al.app_name)])),
							E('td', {}, al.mac
								? [((cl && cl.hostname ? (cl.hostname + ' · ') : '') + al.mac)]
								: E('span', { 'class': 'zsqm-badge zsqm-b-vip' }, '全网终端共享')),
							E('td', {}, '↑ ' + fmtKbps(al.up_kbps) + ' · ↓ ' + fmtKbps(al.down_kbps)),
							E('td', { 'class': 'zsqm-muted' }, (al.flows || 0) + ' 条 ZCAM/DDR 流'),
							E('td', { 'style': 'text-align:right;white-space:nowrap;' }, [
								E('button', {
									'class': 'cbi-button zsqm-btn-sm', 'style': 'margin-right:6px;',
									'click': function() {
										self.openAppLimitModal({
											app_id: al.app_id,
											cat_id: al.cat_id,
											name: al.app_name,
											mac: al.mac || 'any',
											up_kbps: al.up_kbps,
											down_kbps: al.down_kbps
										});
									}
								}, '编辑'),
								E('button', {
									'class': 'cbi-button cbi-button-remove zsqm-btn-sm',
									'click': function() {
										return self.runCtlAndRefresh(['app-limit', 'del', tgtArg, al.mac || 'any'], '已解除该应用硬件限速。');
									}
								}, '解除')
							])
						]);
					}))
				]) : E('div', { 'class': 'zsqm-muted' }, '当前未配置应用级硬件限速。可在「终端行为画像」点击任意分类弹窗一键对单个应用或整类限速。')
			]),

			/* Enterprise L7 DPI Hit & Anti-Evasion Audit Log Card */
			E('div', { 'class': 'zsqm-card' }, [
				E('div', { 'class': 'zsqm-sec-hd' }, [
					E('div', {}, [
						E('div', { 'class': 'zsqm-sec-title' }, '企业级 L7 DPI 管控与防逃逸实时审计日志'),
						E('div', { 'class': 'zsqm-muted' }, '记录内核最近 64 条 L7 应用阻断、限速挂载、配额超限、DoH/代理逃逸拦截与 PCDN 异常上传事件。')
					])
				]),
				audits.length ? E('table', { 'class': 'zsqm-table' }, [
					E('thead', {}, E('tr', {}, [
						E('th', {}, '触发时间'),
						E('th', {}, '事件类型'),
						E('th', {}, '终端名称 / MAC'),
						E('th', {}, '命中分类 / 应用'),
						E('th', {}, '处置详情')
					])),
					E('tbody', {}, audits.slice(0, 32).map(function(a) {
						var meta = auditEventMeta[a.event] || { text: a.event || '策略命中', cls: 'zsqm-tag-neutral' };
						var detail = '';
						if (a.event === 'app_limit') detail = '挂载 PLCR 限速 ↓' + fmtKbps(a.value || 0);
						else if (a.event === 'pcdn_alert') detail = '累计上传 ' + (a.value || 0) + ' MB (>3x 下行)';
						else if (a.event === 'quota_hit') {
							var qAct = Number(a.action_val);
							if (qAct === 7 || qAct === 2)
								detail = '超配额自动转限速' + (Number(a.value) > 0 ? (' ↓' + fmtKbps(a.value)) : '');
							else
								detail = '超配额自动阻断';
						}
						else if (a.event === 'doh_guard') detail = '拦截加密 DNS / 代理绕行连接';
						else detail = 'TCP RST 阻断并踢除硬件流';
						return E('tr', {}, [
							E('td', { 'class': 'zsqm-muted', 'style': 'white-space:nowrap;' }, fmtDuration(a.age_sec || 0) + '前'),
							E('td', {}, E('span', { 'class': 'zsqm-tag ' + meta.cls }, [meta.text])),
							E('td', {}, [(a.hostname ? (a.hostname + ' ') : '') + '(' + (a.mac || '-') + ')']),
							E('td', {}, [cleanAppLabel((a.cat_name || '其他') + (a.app_name ? (' · ' + a.app_name) : ''))]),
							E('td', { 'class': 'zsqm-muted' }, [detail])
						]);
					}))
				]) : E('div', { 'class': 'zsqm-muted' }, '当前暂无阻断、超配额或异常逃逸审计告警记录。')
			])
		]);
	},

	renderRulesPanel: function(customTextRef) {
		var self = this;
		var st = self.lastStatus || {};
		var cfg = st.config || {};

		var ta = E('textarea', {
			'class': 'zsqm-textarea',
			'spellcheck': 'false',
			'placeholder': '# 示例：\n#class 游戏对战 @game\n5001 自建联机服:[udp;;8211;;;] @game\ndomain bilivideo.com q2 影音流媒·哔哩高速专线'
		});
		ta.value = customTextRef.value || '';

		ta.addEventListener('input', function() {
			customTextRef.value = ta.value;
		});

		var fileInput = E('input', {
			'type': 'file',
			'accept': '.cfg,.conf,.txt',
			'style': 'display:none;'
		});
		var importMode = 'replace';
		fileInput.addEventListener('change', function(ev) {
			var file = ev.target.files && ev.target.files[0];
			if (!file) return;
			var reader = new FileReader();
			reader.onload = function(loadEv) {
				var content = String(loadEv.target.result || '');
				if (importMode === 'append' && ta.value.trim())
					ta.value = ta.value.replace(/\s*$/, '\n\n') + content;
				else
					ta.value = content;
				customTextRef.value = ta.value;
				ui.addNotification(null, E('p', {},
					['已从文件「' + file.name + '」载入规则（' + (importMode === 'append' ? '追加合并' : '覆盖替换') + '），请点击「保存并热重载规则」立即生效。']), 'info');
				fileInput.value = '';
			};
			reader.readAsText(file, 'UTF-8');
		});

		var insertSnippet = function(snippet) {
			ta.value = (ta.value.trim() ? (ta.value.replace(/\s*$/, '\n') + snippet + '\n') : (snippet + '\n'));
			customTextRef.value = ta.value;
		};

		return E('div', { 'class': 'zsqm-card' }, [
			fileInput,
			E('div', { 'class': 'zsqm-sec-hd' }, [
				E('div', {}, [
					E('div', { 'class': 'zsqm-sec-title' }, '扩展 OAF 应用特征规则库（优先匹配并覆盖默认规则与硬件端口预识别）'),
					E('div', { 'class': 'zsqm-muted' },
						'优先级：扩展特征规则 > 内置 ZOAF v2 中文库 > NPU 硬件预分类。匹配结果按「分类 · 中文应用名称」展示，当前已载入 ' +
						(cfg.domain_rules || 0) + ' 条域名 + ' + (cfg.sig_rules || 0) + ' 条七层特征。')
				]),
				E('div', { 'class': 'zsqm-btn-row' }, [
					E('button', {
						'class': 'cbi-button',
						'click': function() { importMode = 'replace'; fileInput.click(); }
					}, '导入 .cfg 覆盖'),
					E('button', {
						'class': 'cbi-button',
						'click': function() { importMode = 'append'; fileInput.click(); }
					}, '导入 .cfg 追加'),
					E('button', {
						'class': 'cbi-button',
						'click': function() {
							var blob = new Blob([ta.value || ''], { type: 'text/plain;charset=utf-8' });
							var url = URL.createObjectURL(blob);
							var a = E('a', { 'href': url, 'download': 'custom_oaf.cfg' });
							document.body.appendChild(a);
							a.click();
							document.body.removeChild(a);
							URL.revokeObjectURL(url);
						}
					}, '导出备份 .cfg'),
					E('button', {
						'class': 'cbi-button cbi-button-save',
						'click': function() {
							var body = (ta.value || '').replace(/\r\n/g, '\n');
							if (body && !body.endsWith('\n')) body += '\n';
							return fs.write(CUSTOM_OAF_PATH, body).then(function() {
								if (uci.get('sqm-npu', 'wan', 'enable_custom_oaf') !== '1') {
									self.syncFormMapField('enable_custom_oaf', '1', true);
									return self.commitSqmUci();
								}
							}).then(function() {
								return self.runCtlAndRefresh(['oaf-reload'], '已保存 custom_oaf.cfg 并完成内核与 dnsmasq 无损热重载。');
							}).catch(function(err) {
								ui.addNotification(null, E('p', {}, ['保存或热重载规则失败：' + (err && err.message ? err.message : String(err))]), 'danger');
							});
						}
					}, _('Save & Hot-Reload OAF Rules'))
				])
			]),
			E('div', { 'class': 'zsqm-btn-row', 'style': 'margin-bottom:8px;' }, [
				E('span', { 'class': 'zsqm-muted' }, '快捷插入中文规则模板：'),
				E('button', {
					'class': 'cbi-button zsqm-btn-sm',
					'click': function() { insertSnippet('#class 游戏对战 @game\n5010 私服联机对战:[udp;;27015-27030;;;] @game'); }
				}, '+ 游戏对战模板'),
				E('button', {
					'class': 'cbi-button zsqm-btn-sm',
					'click': function() { insertSnippet('#class 影音流媒 @q3\ndomain emby.local q3 影音流媒·家庭影院专线'); }
				}, '+ 影音覆盖模板'),
				E('button', {
					'class': 'cbi-button zsqm-btn-sm',
					'click': function() { insertSnippet('#class P2P雷区 @bt\n5030 私有PCDN节点:[tcp_udp;;58000-58500;;;] @bt'); }
				}, '+ P2P 压制模板')
			]),
			ta
		]);
	},

	openFlowLimitModal: function(conn) {
		var self = this;
		var initScope = (conn.cap_scope === 'group') ? 'group' : 'flow';
		var scopeSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': 'flow', 'selected': initScope === 'flow' ? '' : null }, _('Single Flow (5-Tuple Dedicated PLCR Bucket)')),
			E('option', { 'value': 'group', 'selected': initScope === 'group' ? '' : null }, _('Same-Port Service Group (Multi-Thread Shared PLCR Bucket)')),
			conn.lan_ip ? E('option', { 'value': 'mac' }, _('Whole LAN Device (Hardware MAC Policer 0x414/0x814)')) : ''
		]);
		var initUp = Number(conn.cap_up_kbps) || 0;
		var initDn = conn.cap_id ? (Number(conn.cap_down_kbps) || 0) : (Number(conn.cap_down_kbps) || 20000);
		var upIn = E('input', { 'class': 'cbi-input-text', 'type': 'number', 'min': '0', 'value': String(initUp) });
		var downIn = E('input', { 'class': 'cbi-input-text', 'type': 'number', 'min': '0', 'value': String(initDn) });

		var flowPresetRow = E('div', { 'class': 'zsqm-btn-row', 'style': 'margin-top:4px;' }, [
			['不限 / 10M', 0, 10000],
			['2M / 20M', 2000, 20000],
			['5M / 50M', 5000, 50000],
			['10M / 100M', 10000, 100000]
		].map(function(p) {
			return E('button', {
				'type': 'button', 'class': 'cbi-button zsqm-btn-sm',
				'click': function() { upIn.value = String(p[1]); downIn.value = String(p[2]); }
			}, p[0]);
		}));

		ui.showModal(_('NPU Hardware Rate Limit (Zero CPU Steady-State)'), [
			E('div', { 'class': 'zsqm-modal-body' }, [
				E('div', { 'class': 'zsqm-muted', 'style': 'word-break:break-all;' },
					String(conn.proto || '').toUpperCase() + ' · ' + conn.lan_ip + ':' + conn.lan_port + ' → ' + conn.peer_ip + ':' + conn.peer_port),
				E('label', { 'class': 'zsqm-field' }, [E('span', {}, _('Hardware Policer Scope') + '：'), scopeSel]),
				E('div', { 'class': 'zsqm-form-grid-2' }, [
					E('label', { 'class': 'zsqm-field' }, [E('span', {}, _('Upload Cap:') + ' (kbit/s，0 不限)'), upIn]),
					E('label', { 'class': 'zsqm-field' }, [E('span', {}, _('Download Cap:') + ' (kbit/s，0 不限)'), downIn])
				]),
				E('div', {}, [E('span', { 'class': 'zsqm-muted' }, '常用限速档位：'), flowPresetRow])
			]),
			E('div', { 'class': 'zsqm-modal-foot right' }, [
				E('button', { 'class': 'cbi-button', 'click': ui.hideModal }, _('Cancel')),
				E('button', {
					'class': 'cbi-button cbi-button-apply',
					'click': function() {
						var up = Math.max(0, parseInt(upIn.value, 10) || 0);
						var dn = Math.max(0, parseInt(downIn.value, 10) || 0);
						ui.hideModal();
						if (scopeSel.value === 'mac' && conn.lan_ip) {
							return self.runCtlAndRefresh(['host-limit', 'set', conn.lan_ip, String(up), String(dn)], '已下发整机硬件 MAC 限速。');
						}
						var args = ['flow-limit', 'set', scopeSel.value, conn.proto,
							conn.lan_ip,
							scopeSel.value === 'flow' ? String(conn.lan_port) : '0',
							scopeSel.value === 'flow' ? conn.peer_ip : 'any',
							String(conn.peer_port), String(up), String(dn), '1800'];
						return self.runCtlAndRefresh(args, '已下发 NPU 硬件 PLCR 令牌桶限速。');
					}
				}, _('Apply Hardware Limit'))
			])
		], 'zsqm-modal');
	},

	openHostLimitModal: function(prefillTarget, prefillUp, prefillDown) {
		var self = this;
		var ms = self.lastMacSnap || { clients: [] };
		var targetIn = E('input', {
			'class': 'cbi-input-text',
			'type': 'text',
			'value': prefillTarget || '',
			'placeholder': 'aa:bb:cc:dd:ee:ff 或 192.168.x.x'
		});
		var devPick = E('select', {
			'class': 'cbi-input-select',
			'change': function(ev) {
				if (ev.target.value) targetIn.value = ev.target.value;
			}
		}, [E('option', { 'value': '' }, '— 从当前在线终端快捷选择 —')].concat((ms.clients || []).map(function(c) {
			return E('option', { 'value': c.mac }, [(c.hostname || c.ip || '终端') + ' (' + c.mac + ')']);
		})));
		var upIn = E('input', { 'class': 'cbi-input-text', 'type': 'number', 'min': '0', 'value': String(prefillUp !== undefined ? prefillUp : 0) });
		var downIn = E('input', { 'class': 'cbi-input-text', 'type': 'number', 'min': '0', 'value': String(prefillDown !== undefined ? prefillDown : 50000) });
		var hostPresetRow = E('div', { 'class': 'zsqm-btn-row', 'style': 'margin-top:4px;' }, [
			['不限 / 20M', 0, 20000],
			['5M / 50M', 5000, 50000],
			['10M / 100M', 10000, 100000],
			['30M / 300M', 30000, 300000]
		].map(function(p) {
			return E('button', {
				'type': 'button', 'class': 'cbi-button zsqm-btn-sm',
				'click': function() { upIn.value = String(p[1]); downIn.value = String(p[2]); }
			}, p[0]);
		}));

		ui.showModal('整机硬件 MAC 令牌桶限速 (0x414/0x814)', [
			E('div', { 'class': 'zsqm-modal-body' }, [
				E('label', { 'class': 'zsqm-field' }, [E('span', {}, '快捷选择在线设备：'), devPick]),
				E('label', { 'class': 'zsqm-field' }, [E('span', {}, '目标终端 MAC 或内网 IP：'), targetIn]),
				E('div', { 'class': 'zsqm-form-grid-2' }, [
					E('label', { 'class': 'zsqm-field' }, [E('span', {}, '上行上限 (kbit/s，0 不限)：'), upIn]),
					E('label', { 'class': 'zsqm-field' }, [E('span', {}, '下行上限 (kbit/s，0 不限)：'), downIn])
				]),
				E('div', {}, [E('span', { 'class': 'zsqm-muted' }, '常用带宽档位：'), hostPresetRow])
			]),
			E('div', { 'class': 'zsqm-modal-foot right' }, [
				E('button', { 'class': 'cbi-button', 'click': ui.hideModal }, _('Cancel')),
				E('button', {
					'class': 'cbi-button cbi-button-apply',
					'click': function() {
						var tgt = String(targetIn.value || '').trim();
						if (!tgt) {
							ui.addNotification(null, E('p', {}, '请输入有效的终端 MAC 或内网 IP 地址。'), 'warning');
							return;
						}
						var up = Math.max(0, parseInt(upIn.value, 10) || 0);
						var dn = Math.max(0, parseInt(downIn.value, 10) || 0);
						ui.hideModal();
						return self.runCtlAndRefresh(['host-limit', 'set', tgt, String(up), String(dn)], '已保存并下发整机硬件 MAC 限速。');
					}
				}, '保存限速')
			])
		], 'zsqm-modal');
	},

	buildCapsSummaryTable: function(cd) {
		var self = this;
		var hls = Array.isArray(cd && cd.host_limits) ? cd.host_limits.filter(function(h) {
			return (Number(h.up_kbps) || 0) > 0 || (Number(h.down_kbps) || 0) > 0;
		}) : [];
		var fcs = Array.isArray(cd && cd.flow_caps) ? cd.flow_caps : [];
		if (!hls.length && !fcs.length)
			return '';

		var fmtCapPair = function(u, d) {
			var uk = Number(u) || 0, dk = Number(d) || 0;
			if (uk > 0 && dk > 0) return '↑ ' + fmtKbps(uk) + ' · ↓ ' + fmtKbps(dk);
			if (uk > 0) return '↑ ' + fmtKbps(uk) + ' (仅限上行)';
			if (dk > 0) return '↓ ' + fmtKbps(dk) + ' (仅限下行)';
			return _('Unlimited');
		};

		var rows = [];
		hls.forEach(function(hl) {
			var targetKey = hl.mac || hl.ip || '';
			rows.push(E('tr', {}, [
				E('td', {}, E('span', { 'class': 'zsqm-badge zsqm-b-low' }, '整机 MAC 桶 #' + (hl.slot !== undefined ? hl.slot : 0))),
				E('td', { 'style': 'font-family:monospace;font-size:12px;' },
					[(hl.mac || '-') + (hl.ip ? (' (' + hl.ip + ')') : '')]),
				E('td', {}, fmtCapPair(hl.up_kbps, hl.down_kbps)),
				E('td', { 'class': 'zsqm-muted' }, hl.programmed ? '硬件生效中 (持久化)' : '待同步'),
				E('td', { 'style': 'text-align:right;white-space:nowrap;' }, [
					E('button', {
						'class': 'cbi-button zsqm-btn-sm',
						'style': 'margin-right:4px;',
						'click': function() { self.openHostLimitModal(targetKey, hl.up_kbps || 0, hl.down_kbps || 0); }
					}, '编辑'),
					E('button', {
						'class': 'cbi-button cbi-button-remove zsqm-btn-sm',
						'click': function() {
							return self.runCtlAndRefresh(['host-limit', 'del', targetKey], '已解除整机硬件 MAC 限速。');
						}
					}, '解除')
				])
			]));
		});

		fcs.forEach(function(fc) {
			var isL7 = (Number(fc.app_id) > 0 || Number(fc.cat_id) > 0);
			var lportStr = fc.lport ? (':' + fc.lport) : ':*';
			var pportStr = fc.pport ? (':' + fc.pport) : ':*';
			var matchDesc = isL7
				? (cleanAppLabel(fc.app_name || ('应用#' + fc.app_id)) + ' · ' + (fc.mac ? ('终端 ' + fc.mac) : '全网共享'))
				: (String(fc.proto || 'any').toUpperCase() + ' · ' + (fc.lan || '-') + lportStr + ' → ' + (fc.peer || 'any') + pportStr);
			rows.push(E('tr', {}, [
				E('td', {}, E('span', { 'class': 'zsqm-badge ' + (isL7 ? 'zsqm-b-vip' : 'zsqm-b-p2p') },
					(isL7 ? 'L7 应用桶 #' : (fc.scope === 'group' ? '同端口组 #' : '单流 PLCR #')) + fc.id)),
				E('td', { 'style': isL7 ? 'font-weight:600;font-size:12.5px;' : 'font-family:monospace;font-size:12px;' }, [matchDesc]),
				E('td', {}, fmtCapPair(fc.up_kbps, fc.down_kbps)),
				E('td', { 'class': 'zsqm-muted' }, '关联 ' + (fc.flows || 0) + ' 流' + (fc.ttl_s ? (' · 剩余 ' + fc.ttl_s + 's') : ' · 常驻生效')),
				E('td', { 'style': 'text-align:right;white-space:nowrap;' }, [
					E('button', {
						'class': 'cbi-button cbi-button-remove zsqm-btn-sm',
						'click': function() {
							if (isL7) {
								var tgt = Number(fc.app_id) > 0 ? ('app:' + fc.app_id) : ('cat:' + fc.cat_id);
								return self.runCtlAndRefresh(['app-limit', 'del', tgt, fc.mac || 'any'], '已解除 L7 硬件限速桶 #' + fc.id + '。');
							}
							return self.runCtlAndRefresh(['flow-limit', 'del', String(fc.id)], '已解除硬件 PLCR 限速规则 #' + fc.id + '。');
						}
					}, '解除')
				])
			]));
		});

		return E('div', { 'style': 'margin-bottom:14px;overflow-x:auto;' }, [
			E('div', { 'class': 'zsqm-text-sec', 'style': 'font-size:13px;font-weight:700;margin-bottom:6px;' },
				'当前生效的硬件限速规则（整机 MAC 桶 ' + hls.length + ' 条 · 单流/端口组 PLCR ' + fcs.length + ' 条）'),
			E('table', { 'class': 'zsqm-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, '限速类型'),
					E('th', {}, '匹配对象（MAC / 五元组）'),
					E('th', {}, '硬件令牌桶配额'),
					E('th', {}, '状态 / TTL'),
					E('th', { 'style': 'text-align:right;' }, _('Actions'))
				])),
				E('tbody', {}, rows)
			])
		]);
	},

	buildFlowsTable: function(cd) {
		var self = this;
		var conns = Array.isArray(cd && cd.connections) ? cd.connections : [];
		var kw = String(self.connFilter || '').trim().toLowerCase();
		if (kw) {
			conns = conns.filter(function(c) {
				var s = [c.proto, c.src, c.dst, c.sport, c.dport, c.lan_ip, c.peer_ip, 'q' + c.queue, c.hw, c.origin, c.cap_id ? 'cap' : ''].join(' ').toLowerCase();
				return s.indexOf(kw) >= 0;
			});
		}

		var fmtDirLiveRate = function(c) {
			var uk = Number(c.up_kbps) || 0;
			var dk = Number(c.down_kbps) || 0;
			if (uk > 0 && dk > 0)
				return '↑ ' + fmtLiveRateKbps(uk) + ' · ↓ ' + fmtLiveRateKbps(dk);
			if (uk > 0)
				return '↑ ' + fmtLiveRateKbps(uk);
			if (dk > 0)
				return '↓ ' + fmtLiveRateKbps(dk);
			return fmtLiveRateKbps(c.kbps || 0);
		};

		var fmtCapBadge = function(c) {
			if (!c.cap_id) return '';
			var cu = Number(c.cap_up_kbps) || 0;
			var cd = Number(c.cap_down_kbps) || 0;
			if (cu > 0 && cd > 0) return ' (限 ↑' + fmtKbps(cu) + ' / ↓' + fmtKbps(cd) + ')';
			if (cu > 0) return ' (限 ↑' + fmtKbps(cu) + ')';
			if (cd > 0) return ' (限 ↓' + fmtKbps(cd) + ')';
			return '';
		};

		return conns.length ? E('div', { 'style': 'overflow-x:auto;' }, [
			E('table', { 'class': 'zsqm-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, _('Proto')),
					E('th', {}, _('Connection (Source → Destination)')),
					E('th', {}, _('Queue')),
					E('th', {}, _('HW Offload')),
					E('th', {}, _('Live Rate / Cap')),
					E('th', { 'style': 'text-align:right;' }, _('Limit'))
				])),
				E('tbody', {}, conns.slice(0, 80).map(function(c) {
					var qm = QUEUE_META[c.queue] || QUEUE_META[4];
					var isHw = (c.hw === 'zcam' || c.hw === 'ddr' || c.hw === 'npu');
					return E('tr', {}, [
						E('td', {}, E('strong', {}, [String(c.proto || '').toUpperCase()])),
						E('td', { 'class': 'zsqm-flow-ep-col' }, [
							E('div', { 'class': 'zsqm-flow-ep' },
								[c.src + ':' + c.sport + ' → ' + c.dst + ':' + c.dport]),
							E('div', { 'class': 'zsqm-muted' }, ['来源识别：' + (c.origin || 'default')])
						]),
						E('td', {}, E('span', {
							'class': 'zsqm-badge zsqm-tag-neutral'
						}, [
							E('span', { 'style': 'width:7px;height:7px;border-radius:50%;flex-shrink:0;background:' + qm.color + ';' }),
							'Q' + c.queue + ' ' + qm.short
						])),
						E('td', {}, isHw
							? E('span', { 'class': 'zsqm-badge zsqm-b-vip' }, [String(c.hw).toUpperCase()])
							: E('span', { 'class': 'zsqm-muted' }, c.hw === 'ft' ? '软件快转' : '慢速观察')),
						E('td', { 'style': 'font-variant-numeric:tabular-nums;' }, [
							E('div', {}, fmtDirLiveRate(c) + fmtCapBadge(c)),
							E('div', { 'class': 'zsqm-muted' }, fmtBytes(c.bytes || 0) + ' · ' + (c.pps || 0) + ' pps')
						]),
						E('td', { 'style': 'text-align:right;white-space:nowrap;' }, [
							E('button', {
								'class': 'cbi-button zsqm-btn-sm',
								'click': function() { self.openFlowLimitModal(c); }
							}, _('Limit')),
							c.cap_id ? E('button', {
								'class': 'cbi-button cbi-button-remove zsqm-btn-sm',
								'style': 'margin-left:4px;',
								'click': function() {
									return self.runCtlAndRefresh(['flow-limit', 'del', String(c.cap_id)], '已解除该流硬件限速。');
								}
							}, '解除') : ''
						])
					]);
				}))
			])
		]) : E('div', { 'class': 'zsqm-muted', 'style': 'padding:12px 0;' }, _('No active connections match the current filter.'));
	},

	renderFlowsPanel: function() {
		var self = this;
		var cd = self.lastConns || { connections: [], flow_caps: [], host_limits: [] };
		var capsWrap = E('div', {}, [self.buildCapsSummaryTable(cd)]);
		var tableWrap = E('div', {}, [self.buildFlowsTable(cd)]);

		var filterIn = E('input', {
			'class': 'cbi-input-text',
			'type': 'text',
			'value': self.connFilter,
			'placeholder': _('Filter: udp 192.168 q1 zcam cap ...'),
			'style': 'width:min(240px,100%);',
			'input': function(ev) {
				self.connFilter = ev.target.value || '';
				dom.content(tableWrap, self.buildFlowsTable(self.lastConns || {}));
			}
		});

		var hasCaps = ((cd.flow_caps || []).length > 0) ||
			((cd.host_limits || []).some(function(h) { return (Number(h.up_kbps) || 0) > 0 || (Number(h.down_kbps) || 0) > 0; }));

		return E('div', { 'class': 'zsqm-card' }, [
			E('div', { 'class': 'zsqm-sec-hd' }, [
				E('div', {}, [
					E('div', { 'class': 'zsqm-sec-title' }, _('Live NPU & Conntrack Connections')),
					E('div', { 'class': 'zsqm-muted' },
						'总连接 ' + (cd.total || 0) + ' · ZCAM ' + (cd.hw_zcam || 0) + ' · SE-DDR ' + (cd.hw_ddr || 0) +
						' · 硬件 PLCR 桶 ' + (cd.cap_buckets || 0) + '/' + (cd.cap_buckets_max || 2028))
				]),
				E('div', { 'class': 'zsqm-btn-row' }, [
					filterIn,
					E('button', {
						'class': 'cbi-button cbi-button-add',
						'click': function() { self.openHostLimitModal('', 0, 50000); }
					}, '新增整机限速'),
					E('button', {
						'class': 'cbi-button',
						'click': function() {
							return self.runCtlAndRefresh(['unlearn', 'all'], _('Cleared all learned P2P states.'));
						}
					}, _('Unlearn All')),
					hasCaps ? E('button', {
						'class': 'cbi-button cbi-button-reset',
						'click': function() {
							return fs.exec('/usr/sbin/sqm-npu-ctl', ['flow-limit', 'clear']).then(function() {
								return fs.exec('/usr/sbin/sqm-npu-ctl', ['app-limit', 'clear']);
							}).then(function() {
								return self.runCtlAndRefresh(['host-limit', 'clear'], _('Cleared all per-flow, group, and MAC hardware rate limits.'));
							});
						}
					}, _('Clear All Caps')) : ''
				])
			]),
			capsWrap,
			tableWrap
		]);
	},

	applyWeightsHot: function(weightsArr) {
		var self = this;
		var draft = weightsArr.map(function(w) { return parseInt(w, 10) || 16384; });
		var joined = draft.map(String).join(' ');
		self.weightDraft = draft;
		self.syncFormMapField('wan_weights', joined, false, true);
		var strictEl = (typeof document !== 'undefined')
			? (document.getElementById('widget.cbid.sqm-npu.wan.strict_q0') ||
			   document.querySelector('[name="cbid.sqm-npu.wan.strict_q0"]'))
			: null;
		var strict = strictEl
			? (strictEl.checked ? '1' : '0')
			: (uci.get('sqm-npu', 'wan', 'strict_q0') === '1' ? '1' : '0');
		return self.runCtlAndRefresh(
			['set-weights'].concat(joined.split(' ')).concat([strict]),
			_('Updated NPU Q0–Q7 scheduler weights without flushing hardware flows.')
		).then(function() {
			uci.unload('sqm-npu');
			return uci.load('sqm-npu');
		}).then(function() {
			if (self.weightDraft === draft)
				self.weightDraft = null;
			self.refreshActiveView(true);
		}, function() {
			if (self.weightDraft === draft)
				self.weightDraft = null;
			self.refreshActiveView(true);
		});
	},

	runCtlAndRefresh: function(args, okMsg) {
		var self = this;
		return fs.exec('/usr/sbin/sqm-npu-ctl', args).then(function(res) {
			if (res && res.code !== 0)
				throw new Error((res.stderr || res.stdout || '').trim() || ('exit ' + res.code));
			if (okMsg) ui.addNotification(null, E('p', {}, [okMsg]), 'info');
			return self.fetchPanelData();
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, ['执行操作失败：' + (err && err.message ? err.message : String(err))]), 'danger');
		});
	},

	buildMacSnapArgs: function() {
		if (this.activePanel === 'behavior' && this.histRangeMode !== 'today') {
			var hist = (this.lastMacSnap && this.lastMacSnap.history) || {};
			var today = resolveSafeTodayYmd(hist);
			if (this.histRangeMode === '7d')
				return ['mac-snap', shiftYmd(today, -6), today];
			if (this.histRangeMode === '30d')
				return ['mac-snap', shiftYmd(today, -29), today];
			if (this.histStart && this.histEnd)
				return ['mac-snap', this.histStart, this.histEnd];
		}
		return ['mac-snap'];
	},

	fetchPanelData: function() {
		var self = this;
		var seq = ++self.panelReqSeq;
		var reqPanel = self.activePanel;
		var wantMac = (reqPanel === 'overview' || reqPanel === 'behavior' || reqPanel === 'schedule');
		var wantFlows = (reqPanel === 'flows');
		var tasks = [self.execJson(['status'], {})];
		if (wantMac)
			tasks.push(self.execJson(self.buildMacSnapArgs(), self.lastMacSnap || { clients: [], rules: [] }));
		else
			tasks.push(Promise.resolve(null));

		if (wantFlows)
			tasks.push(self.execJson(['connections'], self.lastConns || {}));
		else
			tasks.push(Promise.resolve(null));

		return Promise.all(tasks).then(function(res) {
			if (seq !== self.panelReqSeq)
				return;
			if (res[0]) self.lastStatus = res[0];
			if (wantMac && res[1]) self.lastMacSnap = res[1];
			if (wantFlows && res[2]) self.lastConns = res[2];
			self.refreshActiveView(true);
		});
	},

	syncMapVisibility: function() {
		var showMap = (this.activePanel === 'overview');
		if (this.mapWrap)
			this.mapWrap.style.display = showMap ? '' : 'none';
		if (typeof document !== 'undefined') {
			var actions = document.querySelector('.cbi-page-actions');
			if (actions)
				actions.style.display = showMap ? '' : 'none';
		}
	},

	refreshActiveView: function(fromPoll) {
		if (!this.dashRoot || !this.customTextRef) return;

		/* Self-heal stale hover flag if the previous .zsqm-dev-list lost hover or was detached */
		var existList = this.dashRoot.querySelector ? this.dashRoot.querySelector('.zsqm-dev-list') : null;
		if (this.devListHovered &&
		    (!existList || (typeof existList.matches === 'function' && !existList.matches(':hover'))))
			this.devListHovered = false;

		/* If user is actively hovering/scrolling the client list during a background poll,
		 * update client traffic labels in-place and only swap the right-hand detail column
		 * so the scrollable client list NEVER jumps or loses click targets! */
		if (fromPoll && this.activePanel === 'behavior' &&
		    (this.devListHovered || Date.now() < this.devListHoldUntil)) {
			var existRight = this.dashRoot.querySelector('.zsqm-behavior-right');
			if (existList && existRight) {
				var ms = this.lastMacSnap || { clients: [] };
				var clients = Array.isArray(ms.clients) ? ms.clients : [];
				var allAgg = this.buildAggregatedClient(clients);
				var byMac = { ALL: allAgg };
				clients.forEach(function(c) { if (c && c.mac) byMac[c.mac] = c; });
				var items = existList.querySelectorAll('.zsqm-dev-item[data-mac]');
				for (var i = 0; i < items.length; i++) {
					var mc = byMac[items[i].getAttribute('data-mac')];
					if (!mc) continue;
					var totEl = items[i].querySelector('.zsqm-dev-tot');
					if (totEl) totEl.textContent = fmtBytes((Number(mc.rx_bytes) || 0) + (Number(mc.tx_bytes) || 0));
					var rxtxEl = items[i].querySelector('.zsqm-dev-rxtx');
					if (rxtxEl) rxtxEl.textContent = '↓ ' + fmtBytes(mc.rx_bytes) + ' · ↑ ' + fmtBytes(mc.tx_bytes);
				}
				var freshBehavior = this.renderBehaviorPanel();
				var freshRight = freshBehavior.querySelector ? freshBehavior.querySelector('.zsqm-behavior-right') : null;
				if (freshRight && existRight.parentNode)
					existRight.parentNode.replaceChild(freshRight, existRight);
				this.syncMapVisibility();
				return;
			}
		}

		if (existList)
			this.devListScrollTop = existList.scrollTop;
		/* Full DOM replacement detaches old devListEl so mouseleave will never fire */
		this.devListHovered = false;

		var panelNode;
		if (this.activePanel === 'behavior')
			panelNode = this.renderBehaviorPanel();
		else if (this.activePanel === 'schedule')
			panelNode = this.renderSchedulePanel();
		else if (this.activePanel === 'rules')
			panelNode = this.renderRulesPanel(this.customTextRef);
		else if (this.activePanel === 'flows')
			panelNode = this.renderFlowsPanel();
		else
			panelNode = this.renderOverviewPanel();

		dom.content(this.dashRoot, [
			this.renderHeroAndTabs(),
			panelNode
		]);

		if (this.activePanel === 'behavior' && this.devListScrollTop > 0) {
			var newDevList = this.dashRoot.querySelector ? this.dashRoot.querySelector('.zsqm-dev-list') : null;
			if (newDevList)
				newDevList.scrollTop = this.devListScrollTop;
		}
		this.syncMapVisibility();
	},

	render: function(data) {
		var self = this;
		self.lastStatus = data[1] || {};
		self.lastMacSnap = data[2] || { clients: [], rules: [] };
		self.customTextRef = { value: data[3] || '' };
		self.netAliasMap = self.buildNetAliasMap(data[4]);

		var styleEl = E('style', {}, STYLESHEET);
		self.dashRoot = E('div', { 'class': 'zsqm-wrap' });
		self.refreshActiveView();

		poll.add(function() {
			if (self.pollPaused) return Promise.resolve();
			/* Never clobber textarea editing on Rules tab, historical date views, or active inputs inside dashboard */
			if (self.activePanel === 'rules') return Promise.resolve();
			if (self.activePanel === 'behavior' && self.histRangeMode !== 'today') return Promise.resolve();
			var ae = (typeof document !== 'undefined') ? document.activeElement : null;
			if (ae && self.dashRoot && typeof self.dashRoot.contains === 'function' &&
			    self.dashRoot.contains(ae) &&
			    (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT'))
				return Promise.resolve();
			return self.fetchPanelData();
		}, 3);

		var m = new form.Map('sqm-npu', '', '');
		var s = m.section(form.NamedSection, 'wan', 'wan', '核心流控与高级参数配置');
		s.addremove = false;
		s.anonymous = true;

		s.tab('basic', '基础设置');
		s.tab('autorate', '动态调速 (Autorate)');
		s.tab('advanced', '高级参数');

		var o;

		/* --- Tab 1: Clean Basic Setup (6 core options) --- */
		o = s.taboption('basic', form.Flag, 'enabled', _('Enable SQM'),
			'开启后激活 NPU 硬件 DPI 引擎、Q0–Q7 双向硬件调度与低磨损按天归档终端行为画像。');
		o.rmempty = false;

		o = s.taboption('basic', widgets.DeviceSelect, 'wan_ifname', _('WAN interface'),
			'留空自动探测当前活动 WAN（支持电口 eth1、光口业务 pon.<VLAN>、pppoe-wan 或 @wan 逻辑别名；光口自动保护 T-CONT 0 OMCI 通道）。');
		o.noaliases = false;
		o.optional = true;
		o.rmempty = true;
		o.cfgvalue = function(section_id) {
			var raw = uci.get('sqm-npu', section_id, 'wan_ifname');
			if (!raw) return '';
			var resolved = self.resolveWanAlias(raw);
			return resolved || String(raw);
		};
		o.write = function(section_id, formvalue) {
			var raw = String(formvalue || '').trim();
			var resolved = self.resolveWanAlias(raw);
			if (!resolved || resolved === 'auto') {
				uci.unset('sqm-npu', section_id, 'wan_ifname');
				return;
			}
			uci.set('sqm-npu', section_id, 'wan_ifname', resolved);
		};

		o = s.taboption('basic', form.Value, 'upload', _('Upload limit (kbit/s)'),
			'建议填写运营商实测上行带宽的 90%–95%（例如 100Mbps 上行填 95000；填 0 不限总上行）。');
		o.datatype = 'range(0,2500000)';
		o.default = '0';

		o = s.taboption('basic', form.Value, 'download', _('Download limit (kbit/s)'),
			'建议填写运营商实测下行带宽的 92%–96%（例如 1000Mbps 下行填 940000；启用下行竞速让路或 Autorate 时需配置）。');
		o.datatype = 'range(0,2500000)';
		o.default = '0';

		o = s.taboption('basic', form.ListValue, 'profile', _('Traffic priority mode'));
		o.value('smart', 'OAF 中文应用识别 + PPU 硬件 DPI + 智能竞速防 BT（推荐）');
		o.value('balanced', '纯五元组哈希均衡模式（队列 Q1–Q7 均分）');
		o.default = 'smart';

		o = s.taboption('basic', form.ListValue, 'ds_bt_mode', _('Downstream BT suppression mode'),
			'三阶动态借用：前排 Q0–Q4 空闲时 Q5/Q6/Q7 100% 满速；轻度前台流量时仅压 Q7 保持 Steam/HTTP 满速；重度游戏/会议时同时约束 Q6 与 Q7。');
		o.value('auto', '三阶智能动态竞速让路（推荐：闲时完全不抑制 Q5–Q7 下载速度）');
		o.value('police', '全天候静态硬件令牌桶限速（闲时亦按比例限制 BT/大包）');
		o.value('software', '仅剥离 BT 下行硬件快转回退软转发');
		o.value('off', '关闭下行 PLCR 压制（仅依靠上下行队列权重调度）');
		o.default = 'auto';

		/* --- Tab 2: Autorate --- */
		o = s.taboption('autorate', form.Flag, 'autorate', _('Enable Load-Aware NPU Autorate'),
			'读取 32M SE-DDR 队列水位与 ICMP 延迟增量动态伸缩硬件整形器；空闲时自动进入 5 秒零开销休眠。');
		o.default = '0';

		o = s.taboption('autorate', form.Value, 'autorate_reflectors', _('Autorate ping reflectors'));
		o.default = '223.5.5.5 119.29.29.29 1.1.1.1';
		o.depends('autorate', '1');

		o = s.taboption('autorate', form.Value, 'autorate_inc_ms', _('Safe latency delta ceiling (ms)'));
		o.datatype = 'range(1,100)';
		o.default = '5';
		o.depends('autorate', '1');

		o = s.taboption('autorate', form.Value, 'autorate_dec_ms', _('Congestion latency delta floor (ms)'));
		o.datatype = 'range(3,250)';
		o.default = '12';
		o.depends('autorate', '1');

		o = s.taboption('autorate', form.Value, 'autorate_min_pct', _('Minimum shaper bound (% of base rate)'));
		o.datatype = 'range(15,95)';
		o.default = '35';
		o.depends('autorate', '1');

		o = s.taboption('autorate', form.Value, 'autorate_max_pct', _('Maximum shaper bound (% of base rate)'));
		o.datatype = 'range(80,120)';
		o.default = '105';
		o.depends('autorate', '1');

		/* --- Tab 3: Advanced Parameters (Isolated Cleanly) --- */
		o = s.taboption('advanced', form.Flag, 'strict_q0', _('Enable Q0 Strict Priority (SP) scheduler'));
		o.default = '0';

		o = s.taboption('advanced', form.Value, 'q0_cap_percent', _('Q0 control queue safety cap (%)'),
			'防止异常高频控制流饿死 Q1–Q7 队列。');
		o.datatype = 'range(5,80)';
		o.default = '25';

		o = s.taboption('advanced', form.Value, 'wan_weights', _('WAN Q0–Q7 DWRR weights'),
			'8 个空格分隔整数（范围 1–262143，建议 ≥1536 以保证单轮完整发送 MTU 包）。');
		o.default = '245760 65536 65536 16384 16384 16384 4096 1536';

		o = s.taboption('advanced', form.Value, 'ds_bt_percent', _('Downstream Q7 BT shared cap (%)'));
		o.datatype = 'range(5,100)';
		o.default = '65';

		o = s.taboption('advanced', form.Value, 'ds_bulk_percent', _('Downstream Q6 Bulk CDN shared cap (%)'),
			'在三阶动态竞速模式下，仅在重度前台（游戏/视频会议高并发）时对 Q6 生效；轻度网页浏览时 Q6 仍可跑满。');
		o.datatype = 'range(10,100)';
		o.default = '85';

		o = s.taboption('advanced', form.ListValue, 'oaf_mode', 'OAF 特征库加载模式',
			'单库模式（custom_only）将完全禁用内置 ZOAF v2 应用库，仅加载 /etc/sqm-npu/custom_oaf.cfg；ID 32–63 已开放给用户自定义行为层规则，ID 1–31 为 NPU 硬件/内核保留段。');
		o.value('merged', '合并模式（内置 ZOAF v2 库 + 自定义扩展库）');
		o.value('custom_only', '单库模式（仅 custom_oaf.cfg，禁用内置应用库）');
		o.value('builtin_only', '仅内置 ZOAF v2 库（忽略 custom_oaf.cfg）');
		o.default = 'merged';

		o = s.taboption('advanced', form.Flag, 'enable_oaf_sigs', _('Enable OAF TLS SNI & L7 dictionary signatures'),
			'合并模式下控制是否加载内置 ZOAF v2 应用库；单库模式下自动禁用内置库。');
		o.depends('oaf_mode', 'merged');
		o.default = '1';

		o = s.taboption('advanced', form.Flag, 'enable_custom_oaf', '启用扩展 OAF 特征库文件');
		o.depends('oaf_mode', 'merged');
		o.default = '1';

		o = s.taboption('advanced', form.Flag, 'enable_dns_sets', _('Enable dynamic dnsmasq nftset acceleration'));
		o.default = '1';

		o = s.taboption('advanced', form.Flag, 'preset_wifi_calling', _('Prioritize WiFi Calling (IPSec UDP 500/4500 → Q0)'));
		o.default = '1';

		o = s.taboption('advanced', form.Flag, 'preset_cloud_gaming', _('Prioritize Cloud Gaming (Moonlight / Parsec / GeForce NOW → Q1)'));
		o.default = '1';

		o = s.taboption('advanced', form.ListValue, 'sensitivity', _('P2P / BT learning sensitivity'),
			'已内置单流云盘上传防误伤（单目标大上传自动归入 Q6 云盘，不会误判为 BT 种子客户端）。');
		o.value('conservative', '保守防误判（高端口对端扇出 ≥ 60，大象流 ≥ 32 MiB）');
		o.value('medium',       '均衡推荐（高端口对端扇出 ≥ 36，大象流 ≥ 24 MiB）');
		o.value('high',         '高灵敏压制（高端口对端扇出 ≥ 20，大象流 ≥ 12 MiB）');
		o.default = 'medium';

		o = s.taboption('advanced', form.Value, 'obs_pkts', _('Slow-path observation window (packets)'),
			'NPU 硬件已预分类连接仅需 3 包即转入 ZCAM 线速转发。');
		o.datatype = 'range(3,64)';
		o.default = '12';

		o = s.taboption('advanced', form.Value, 'udp_game_max_pps', _('UDP gaming PPS ceiling (packets/s)'));
		o.datatype = 'range(0,5000)';
		o.default = '450';

		o = s.taboption('advanced', form.Value, 'ack_demote_ratio', _('Asymmetric download pure-ACK demotion ratio'));
		o.datatype = 'range(0,64)';
		o.default = '20';

		o = s.taboption('advanced', form.Value, 'elephant_mb', _('Unclassified elephant threshold (MiB)'));
		o.datatype = 'range(0,2048)';
		o.default = '24';

		o = s.taboption('advanced', form.Value, 'port_ttl', _('Learned BT port memory TTL (seconds)'));
		o.datatype = 'range(30,7200)';
		o.default = '300';

		o = s.taboption('advanced', form.Value, 'p2p_ttl', _('Client P2P swarm penalty TTL (seconds)'));
		o.datatype = 'range(30,7200)';
		o.default = '180';

		o = s.taboption('advanced', form.ListValue, 'trust_dscp', _('LAN DSCP trust policy'));
		o.value('1', _('Whitelist Only (prevent unprivileged LAN apps from spoofing EF)'));
		o.value('2', _('Trust LAN DSCP (EF/CS5 → Q0/Q1, CS1/LE → Q7)'));
		o.value('0', _('Ignore all incoming DSCP markings'));
		o.default = '1';

		o = s.taboption('advanced', form.Flag, 'wash_dscp_up', _('Hardware Egress DSCP Wash (WAN Upload → CS0)'));
		o.default = '1';

		o = s.taboption('advanced', form.Flag, 'wash_dscp_down', _('Hardware Ingress DSCP Wash (WAN Download → CS0)'));
		o.default = '0';

		o = s.taboption('advanced', form.DynamicList, 'whitelist_ip', _('Whitelisted LAN IP / CIDR'));
		o.datatype = 'or(ip4addr,cidr4,ip6addr,cidr6)';
		o.optional = true;

		o = s.taboption('advanced', form.Flag, 'history_enabled', _('Enable low-wear daily behavior history'),
			'开启后按天以稀疏二进制格式（.zbh，约 2–5 KB/天）归档终端行为，重启不丢失；默认仅每 6 小时（增量 ≥64 KB）、23:59 跨日及关机时落盘，大幅减少 NAND 闪存磨损。');
		o.default = '1';

		o = s.taboption('advanced', form.ListValue, 'history_flush_min', _('Behavior history NAND flush interval'),
			'定时落盘仅在新增流量达到 64 KB 以上时触发；路由空闲不写闪存。');
		o.value('0',    '仅跨日 23:59 与关机落盘（最低闪存磨损）');
		o.value('60',   '每 1 小时（仅增量 ≥64 KB 写入）');
		o.value('180',  '每 3 小时（仅增量 ≥64 KB 写入）');
		o.value('360',  '每 6 小时（推荐，年磨损约 0.15 次擦写）');
		o.value('720',  '每 12 小时（仅增量 ≥64 KB 写入）');
		o.value('1440', '每 24 小时');
		o.default = '360';
		o.depends('history_enabled', '1');

		o = s.taboption('advanced', form.Value, 'history_retain_days', _('Behavior history retention (days)'),
			'超过保留天数的旧归档将自动清理，亦可在“终端行为画像”页手动清理任意日期段。');
		o.datatype = 'range(1,365)';
		o.default = '30';
		o.depends('history_enabled', '1');

		return m.render().then(function(mapNode) {
			self.mapWrap = E('div', {
				'class': 'zsqm-overview-map-wrap',
				'style': self.activePanel === 'overview' ? '' : 'display:none;'
			}, [mapNode]);
			if (typeof requestAnimationFrame === 'function')
				requestAnimationFrame(function() { self.syncMapVisibility(); });
			return E('div', {}, [styleEl, self.dashRoot, self.mapWrap]);
		});
	},

	handleSaveApply: function(ev, mode) {
		var self = this;
		self.weightDraft = null;
		return this.handleSave(ev).then(function() {
			return self.commitSqmUci();
		}).then(function() {
			return fs.exec('/usr/sbin/sqm-npu-ctl', ['apply']);
		}).then(function(res) {
			if (res && res.code !== 0) {
				ui.addNotification(null, E('p', {},
					['配置已保存，但应用硬件流控策略返回异常：' + ((res.stderr || res.stdout || '').trim() || ('code ' + res.code))]), 'warning');
			} else {
				ui.addNotification(null, E('p', {}, ['已保存并应用 NPU 硬件流控配置。']), 'info');
			}
			return self.fetchPanelData();
		}).catch(function(err) {
			ui.addNotification(null, E('p', {},
				['保存或应用配置失败：' + (err && err.message ? err.message : String(err))]), 'danger');
		});
	}
});
