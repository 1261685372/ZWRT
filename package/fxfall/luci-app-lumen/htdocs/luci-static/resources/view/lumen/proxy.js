'use strict';
'require view';
'require dom';
'require poll';
'require uci';
'require form';
'require ui';
'require lumen.api as api';

return view.extend({
	load: function() {
		return uci.load('lumen').then(function() {
			return api.status().catch(function() { return {}; });
		});
	},

	render: function(latestSt) {
		latestSt = latestSt || {};

		var makeTopBar = function(st) {
			return api.renderCompactTopBar(st, [
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					'click': function() {
						api.saveAndApplyReload(_('正在保存反向代理规则并实时重载监听端口与 FW4 防火墙...')).then(function() {
							window.setTimeout(function() { window.location.reload(); }, 600);
						});
					}
				}, _('保存并立即生效'))
			]);
		};

		var topHost = E('div', {}, [ makeTopBar(latestSt) ]);
		poll.add(function() {
			return api.status().then(function(st) {
				if (st) {
					latestSt = st;
					dom.content(topHost, makeTopBar(st));
				}
			}).catch(function() {});
		}, 10);

		var m = new form.Map('lumen', _('第 3 步：反向代理 (内网 IPv4 Web 服务转公网 IPv6 HTTPS)'),
			_('把内网仅支持 IPv4 的网页服务（群晖/飞牛 NAS、HomeAssistant、PVE、路由器后台、Alist、Jellyfin 等）安全暴露在路由器公网 IPv6 上。支持多域名共用同一外网端口 (SNI 分流)、WebSocket、HTTP 自动跳 HTTPS、IP/网段黑白名单与网页访问校验。'));

		var s = m.section(form.GridSection, 'proxy', _('反向代理规则列表'));
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;
		s.nodescriptions = true;
		s.addbtntitle = _('新增反向代理规则');
		s.modaltitle = function(section_id) {
			var nm = uci.get('lumen', section_id, 'name');
			return _('编辑反向代理规则') + (nm ? (' — ' + nm) : '');
		};

		s.tab('route', _('转发规则'));
		s.tab('acl', _('黑白名单与访问控制'),
			_('支持按来源 IPv4 / IPv6 地址或 CIDR 网段（如家庭/公司固定 IP、同省运营商 IPv6 前缀）精确放行或封禁，并可叠加网页账号保护。'));
		s.tab('advanced', _('高级回源设置'));

		var o;

		/* 1. Enabled (Table + Modal Tab 1) */
		o = s.taboption('route', form.Flag, 'enabled', _('启用'));
		o.default = '1';
		o.editable = true;

		/* 2. Name (Table + Modal Tab 1) */
		o = s.taboption('route', form.Value, 'name', _('服务名称'));
		o.placeholder = 'Home-NAS';
		o.rmempty = false;

		/* 3. Table-only Frontend Listener & Live Bind Status */
		o = s.option(form.DummyValue, '_listen_col', _('外网监听 / 端口状态'));
		o.modalonly = false;
		o.textvalue = function(section_id) {
			var port = uci.get('lumen', section_id, 'listen_port') || '-';
			var tls = uci.get('lumen', section_id, 'tls') !== '0';
			var fam = uci.get('lumen', section_id, 'listen_family') || 'dual';
			var en = uci.get('lumen', section_id, 'enabled') !== '0';
			var famTxt = fam === 'ipv6' ? '[::]' : (fam === 'ipv4' ? '0.0.0.0' : '[::]+v4');
			var protoBadge = api.makeBadge(tls ? 'ok' : 'info', (tls ? 'HTTPS ' : 'HTTP ') + famTxt + ':' + port);

			var stateBadge;
			if (!en) {
				stateBadge = api.makeBadge('muted', _('已停用'));
			} else {
				var bi = api.findBindInfo(latestSt, 'proxy', port, 'tcp');
				if (bi && bi.ok) {
					stateBadge = bi.v6_only_fallback
						? api.makeBadge('ok', _('公网 IPv6 监听正常'))
						: api.makeBadge('ok', _('监听正常'));
				} else if (bi && !bi.ok) {
					stateBadge = api.makeBadge('bad', _('端口冲突: ') + (bi.error || 'in use'));
				} else if (latestSt.running) {
					stateBadge = api.makeBadge('warn', _('待保存应用'));
				} else {
					stateBadge = api.makeBadge('warn', _('待启动'));
				}
			}
			return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:2px;align-items:center;' }, [ protoBadge, stateBadge ]);
		};

		/* Modal Tab 1: Listen Port, Stack, TLS */
		o = s.taboption('route', form.Value, 'listen_port', _('外网监听端口'),
			_('家庭宽带运营商普遍封禁 80 / 443 / 8080 入站，建议使用 8443、9443、16666 等高位端口（避免与本路由器 LuCI 自身已占用的 80/443 冲突；多条不同域名的反代规则可共用同一个高位端口）。'));
		o.datatype = 'port';
		o.placeholder = '8443';
		o.rmempty = false;
		o.modalonly = true;

		o = s.taboption('route', form.ListValue, 'listen_family', _('监听网络栈'));
		o.value('dual', _('双栈监听 (公网 IPv6 + IPv4，推荐)'));
		o.value('ipv6', _('仅监听公网 IPv6 ([::])'));
		o.value('ipv4', _('仅监听 IPv4 (0.0.0.0)'));
		o.default = 'dual';
		o.modalonly = true;

		o = s.taboption('route', form.Flag, 'tls', _('开启外网 HTTPS (TLS 加密)'),
			_('开启后自动匹配“SSL 证书”页签中的证书；外网浏览器若漏写协议前缀直接用 HTTP 访问同一端口，也会自动 302 跳转至 HTTPS。若暂未申请证书想先纯 HTTP 测试可取消勾选。'));
		o.default = '1';
		o.modalonly = true;

		o = s.taboption('route', form.ListValue, 'cert_id', _('选用 TLS 证书'),
			_('默认按客户端访问的域名 (SNI) 自动匹配证书库；如尚未签发证书，将临时使用内置 X509v3 自签证书供测试。'));
		o.value('-', _('自动按访问域名 SNI 匹配证书 (推荐)'));
		uci.sections('lumen', 'cert', function(cs) {
			if (cs['.name'])
				o.value(cs['.name'], (cs.name ? (cs.name + ' (' + cs['.name'] + ')') : cs['.name']));
		});
		o.default = '-';
		o.modalonly = true;
		o.depends('tls', '1');

		/* 4. Frontend Domains (Table + Modal Tab 1) */
		o = s.taboption('route', form.DynamicList, 'domain', _('绑定前端域名'),
			_('填写外网访问所用的域名（如 nas.example.com 或 *.example.com），输入后按回车或点 + 号；若留空则代表通配符 *（允许任意域名及直接用 [公网IPv6]:端口 访问）。'));
		o.placeholder = 'nas.example.com';
		o.optional = true;
		o.textvalue = function(section_id) {
			var list = api.toArrayClean(uci.get('lumen', section_id, 'domain'));
			if (!list.length || (list.length === 1 && list[0] === '*'))
				return api.makeBadge('info', _('* (全部域名 / 公网IP直连)'));
			return E('span', { 'style': 'font-family:monospace;font-weight:600;' }, list.join(', '));
		};

		/* 5. Mode & Backend Target */
		o = s.taboption('route', form.ListValue, 'mode', _('转发动作'));
		o.value('proxy', _('反向代理至内网服务'));
		o.value('redirect', _('301 / 302 URL 重定向'));
		o.default = 'proxy';
		o.modalonly = true;

		o = s.taboption('route', form.Value, 'backend_url', _('内网目标地址 (IP:端口)'),
			_('填写内网 IPv4（或 IPv6）服务地址，如 192.168.1.10:5000、192.168.1.1:80（若内网服务本身是加密端口，可在前面加 https 前缀）。'));
		o.placeholder = '192.168.1.10:5000';
		o.modalonly = true;
		o.depends('mode', 'proxy');

		o = s.taboption('route', form.Value, 'redirect_target', _('重定向目标模板'),
			_('支持变量 {host}、{uri}、{scheme}。'));
		o.placeholder = '{scheme}://{host}:8443{uri}';
		o.modalonly = true;
		o.depends('mode', 'redirect');

		o = s.taboption('route', form.ListValue, 'redirect_code', _('重定向状态码'));
		o.value('301', '301 永久重定向');
		o.value('302', '302 临时重定向');
		o.default = '301';
		o.modalonly = true;
		o.depends('mode', 'redirect');

		o = s.taboption('route', form.Flag, 'open_fw', _('自动放行 WAN 防火墙'),
			_('开启后自动在 fw4 input 链原子放行此监听端口（兼容 PPPoE / 动态 wan_6 / 桥接等全部拨号拓扑）。'));
		o.default = '1';
		o.modalonly = true;

		/* Table-only Backend Target Column */
		o = s.option(form.DummyValue, '_target_col', _('内网回源目标'));
		o.modalonly = false;
		o.textvalue = function(section_id) {
			var mode = uci.get('lumen', section_id, 'mode') || 'proxy';
			if (mode === 'redirect') {
				var rt = uci.get('lumen', section_id, 'redirect_target') || '-';
				var rc = uci.get('lumen', section_id, 'redirect_code') || '301';
				return E('span', { 'style': 'font-family:monospace;' }, rc + ' -> ' + rt);
			}
			var burl = uci.get('lumen', section_id, 'backend_url') || '-';
			return E('span', { 'style': 'font-family:monospace;font-weight:600;' }, burl);
		};

		/* 6. Table-only Visible Whitelist/Blacklist & Auth Summary Badge! */
		o = s.option(form.DummyValue, '_acl_col', _('黑白名单 / 访问控制'));
		o.modalonly = false;
		o.textvalue = function(section_id) {
			return api.renderAclSummaryBadge(section_id, 'basic_auth');
		};

		/* ==================== Modal Tab 2: Whitelist / Blacklist & Basic Auth ==================== */
		o = s.taboption('acl', form.ListValue, 'acl_mode', _('IP 黑白名单模式'),
			_('白名单适合仅允许自己手机运营商网段、公司固定 IP 与局域网访问；黑名单适合拉黑恶意扫描网段。'));
		o.value('none', _('不启用黑白名单 (允许全部来源访问)'));
		o.value('allow', _('白名单模式 — 仅允许下方列表中的 IP / 网段访问'));
		o.value('deny', _('黑名单模式 — 拒绝下方列表中的 IP / 网段访问'));
		o.default = 'none';
		o.modalonly = true;

		o = s.taboption('acl', form.ListValue, 'acl_action', _('名单拦截响应方式'));
		o.value('403', _('返回 HTTP 403 Forbidden 拒绝提示页 (便于调试确认)'));
		o.value('close', _('直接静默断开 TCP/TLS 连接 (防端口扫描器探测)'));
		o.default = '403';
		o.modalonly = true;
		o.depends('acl_mode', 'allow');
		o.depends('acl_mode', 'deny');

		o = s.taboption('acl', form.DummyValue, '_acl_presets', _('常用网段一键填入'));
		o.rawhtml = true;
		o.modalonly = true;
		o.depends('acl_mode', 'allow');
		o.depends('acl_mode', 'deny');
		o.cfgvalue = function(section_id) {
			return api.renderAclPresetButtons(section_id, latestSt);
		};

		o = s.taboption('acl', form.DynamicList, 'acl_cidr', _('IP / CIDR 黑白名单列表'),
			_('支持单个 IPv4 (如 223.5.5.5)、IPv4 网段 (如 192.168.1.0/24)、单个 IPv6 或运营商 IPv6 前缀 (如电信 240e::/20、移动 2409:8000::/20、联通 2408:8000::/20)。输入后按回车或点击 + 号添加。'));
		o.placeholder = '192.168.0.0/16 或 240e::/20';
		o.modalonly = true;
		o.depends('acl_mode', 'allow');
		o.depends('acl_mode', 'deny');

		o = s.taboption('acl', form.Value, 'basic_auth', _('HTTP Basic 访问保护 (可选)'),
			_('为内网网页增加一层基础校验（填写格式：账号名冒号口令），可与黑白名单同时生效。'));
		o.optional = true;
		o.modalonly = true;

		/* ==================== Modal Tab 3: Advanced Backend Options ==================== */
		o = s.taboption('advanced', form.Value, 'host_override', _('回源 Host 请求头策略'),
			_('默认留空透传外网域名与端口（适配群晖、飞牛、HomeAssistant、Alist）；若反代光猫后台、路由器 LuCI、qBittorrent 等严格校验 Host/Origin 的内网设备报 400/403 错误，请选择 $backend！'));
		o.value('', _('透传前端访问 Host 头 (默认，推荐 NAS / HA / Alist)'));
		o.value('$backend', _('$backend — 自动改写为内网目标 IP:端口 并同步修正 Origin (适配路由器/光猫/qB)'));
		o.optional = true;
		o.modalonly = true;
		o.depends('mode', 'proxy');

		o = s.taboption('advanced', form.Flag, 'tls_insecure', _('忽略内网后端自签证书校验'),
			_('当内网后端使用自签 TLS 证书（如 PVE 8006、ESXi）时请保持勾选。'));
		o.default = '1';
		o.modalonly = true;
		o.depends('mode', 'proxy');

		o = s.taboption('advanced', form.Value, 'path_prefix', _('URL 路径前缀匹配'),
			_('默认 / 匹配整站所有路径；如需同一域名按子路径分流到不同内网设备可填如 /api/。'));
		o.default = '/';
		o.placeholder = '/';
		o.modalonly = true;

		return m.render().then(function(formEl) {
			return E('div', {}, [ topHost, formEl ]);
		});
	}
});
