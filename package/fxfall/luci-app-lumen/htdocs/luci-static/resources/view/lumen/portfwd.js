'use strict';
'require view';
'require dom';
'require poll';
'require uci';
'require form';
'require lumen.api as api';

var MODE_LABELS = {
	'v6_to_v4': _('公网 IPv6 -> 内网 IPv4 (跨栈零拷贝)'),
	'dual_to_v4': _('双栈 v6+v4 -> 内网 IPv4 (零拷贝)'),
	'nft_v4': _('纯 nftables IPv4 DNAT+回流 (0KB/硬快转)'),
	'nft_v6': _('纯 nftables IPv6 直通/后缀掩码 (0KB/硬快转)'),
	'v4_to_v6': _('IPv4 -> IPv6 跨栈转发')
};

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
						api.saveAndApplyReload(_('正在编译端口映射与 nftables / FW4 规则并立即生效...')).then(function() {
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

		var m = new form.Map('lumen', _('第 4 步：端口转发 (跨协议栈 IPv6->IPv4 零拷贝与纯 nftables 硬件加速)'),
			_('适用于非网页类 TCP / UDP 协议（SSH、远程桌面 RDP、游戏联机、WireGuard/OpenVPN、FTP 等）：将内网 IPv4 端口通过公网 IPv6 暴露可选“跨栈零拷贝 (splice)”；同协议栈端口映射可选“纯 nftables”直接命中 NPU 硬件流表卸载。'));

		var s = m.section(form.GridSection, 'portfwd', _('端口转发规则列表'));
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;
		s.nodescriptions = true;
		s.addbtntitle = _('新增端口转发规则');
		s.modaltitle = function(section_id) {
			var nm = uci.get('lumen', section_id, 'name');
			return _('编辑端口转发规则') + (nm ? (' — ' + nm) : '');
		};

		s.tab('rule', _('端口映射配置'));
		s.tab('acl', _('黑白名单访问控制'),
			_('在内核 nftables prerouting (支持重叠网段自动合并) 与用户态零拷贝引擎双重拦截，黑名单或非白名单流量直接内核级丢弃。'));

		var o;

		o = s.taboption('rule', form.Flag, 'enabled', _('启用'));
		o.default = '1';
		o.editable = true;

		o = s.taboption('rule', form.Value, 'name', _('规则名称'));
		o.placeholder = 'RDP-远程桌面';
		o.rmempty = false;

		o = s.taboption('rule', form.ListValue, 'mode', _('转发引擎模式'),
			_('跨栈模式由 lumend 通过 Linux splice(2) 管道零拷贝桥接 IPv6 与内网 IPv4；纯 nftables 模式 0 内存占用直接走内核与 NPU 流表加速。'));
		Object.keys(MODE_LABELS).forEach(function(k) {
			o.value(k, MODE_LABELS[k]);
		});
		o.default = 'v6_to_v4';
		o.textvalue = function(section_id) {
			var mval = uci.get('lumen', section_id, 'mode') || 'v6_to_v4';
			var isNft = mval.indexOf('nft_') === 0;
			return api.makeBadge(isNft ? 'info' : 'ok', MODE_LABELS[mval] || mval);
		};

		o = s.taboption('rule', form.ListValue, 'proto', _('协议'));
		o.value('tcp', 'TCP');
		o.value('udp', 'UDP');
		o.value('tcp+udp', 'TCP + UDP');
		o.default = 'tcp';
		o.modalonly = true;

		o = s.taboption('rule', form.Value, 'listen_port', _('外网监听端口'),
			_('支持单端口 (如 13389)、多端口 (8081,8082) 或连续端口段 (5000-5005)。'));
		o.placeholder = '13389';
		o.rmempty = false;
		o.modalonly = true;

		/* Table-only Listen Port + Live Status */
		o = s.option(form.DummyValue, '_lport_col', _('协议 / 外网端口'));
		o.modalonly = false;
		o.textvalue = function(section_id) {
			var pr = (uci.get('lumen', section_id, 'proto') || 'tcp').toUpperCase();
			var lp = uci.get('lumen', section_id, 'listen_port') || '-';
			var mval = uci.get('lumen', section_id, 'mode') || 'v6_to_v4';
			var nodes = [ E('span', { 'style': 'font-family:monospace;font-weight:600;margin-right:6px;' }, pr + ' :' + lp) ];
			if (mval.indexOf('nft_') !== 0 && String(lp).indexOf('-') === -1 && String(lp).indexOf(',') === -1) {
				var bi = api.findBindInfo(latestSt, 'relay', lp, null);
				if (bi && !bi.ok)
					nodes.push(api.makeBadge('bad', _('端口冲突')));
				else if (bi && bi.ok)
					nodes.push(api.makeBadge('ok', _('监听中')));
			}
			return E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;' }, nodes);
		};

		o = s.taboption('rule', form.Value, 'target_ip', _('内网目标地址'),
			_('跨栈与 IPv4 DNAT 请填内网 IPv4（如 192.168.1.20）；纯 nftables IPv6 模式可填完整 IPv6 或 EUI64/固定后缀掩码（如 ::1234:5678）。'));
		o.placeholder = '192.168.1.20';
		o.rmempty = false;
		o.modalonly = true;

		o = s.taboption('rule', form.Value, 'target_port', _('内网目标起始端口'));
		o.datatype = 'port';
		o.placeholder = '3389';
		o.rmempty = false;
		o.modalonly = true;

		/* Table-only Target Column */
		o = s.option(form.DummyValue, '_dst_col', _('内网目标'));
		o.modalonly = false;
		o.textvalue = function(section_id) {
			var tip = uci.get('lumen', section_id, 'target_ip') || '-';
			var tp = uci.get('lumen', section_id, 'target_port') || '-';
			return E('span', { 'style': 'font-family:monospace;font-weight:600;' }, tip + ':' + tp);
		};

		o = s.taboption('rule', form.Flag, 'open_fw', _('自动放行防火墙'),
			_('开启后自动放行 fw4 对应入站或转发链（纯 nftables 转发自动匹配 ct state new 保留硬件流表加速）。'));
		o.default = '1';
		o.modalonly = true;

		/* Table-only ACL Column */
		o = s.option(form.DummyValue, '_acl_col', _('黑白名单'));
		o.modalonly = false;
		o.textvalue = function(section_id) {
			return api.renderAclSummaryBadge(section_id, null);
		};

		/* Tab 2: Whitelist / Blacklist */
		o = s.taboption('acl', form.ListValue, 'acl_mode', _('IP 黑白名单模式'));
		o.value('none', _('不启用黑白名单 (允许全部来源访问)'));
		o.value('allow', _('白名单模式 — 仅允许下方网段访问，其余内核级丢弃'));
		o.value('deny', _('黑名单模式 — 丢弃下方网段访问，其余正常放行'));
		o.default = 'none';
		o.modalonly = true;

		o = s.taboption('acl', form.DummyValue, '_acl_presets', _('常用网段一键填入'));
		o.rawhtml = true;
		o.modalonly = true;
		o.depends('acl_mode', 'allow');
		o.depends('acl_mode', 'deny');
		o.cfgvalue = function(section_id) {
			return api.renderAclPresetButtons(section_id, latestSt);
		};

		o = s.taboption('acl', form.DynamicList, 'acl_cidr', _('IP / CIDR 黑白名单列表'),
			_('支持 IPv4 / IPv6 单 IP 或 CIDR 网段（重叠网段由内核 nftables auto-merge 自动合并，不会报错）。'));
		o.placeholder = '192.168.0.0/16 或 240e::/20';
		o.modalonly = true;
		o.depends('acl_mode', 'allow');
		o.depends('acl_mode', 'deny');

		return m.render().then(function(formEl) {
			return E('div', {}, [ topHost, formEl ]);
		});
	}
});
