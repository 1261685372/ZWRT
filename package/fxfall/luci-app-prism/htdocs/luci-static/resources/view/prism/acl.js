'use strict';
'require view';
'require dom';
'require uci';
'require ui';
'require form';
'require prism.api as api';

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('prism'),
			api.netHints().catch(function() { return { hosts: [] }; }),
			api.status().catch(function() { return {}; })
		]);
	},

	render: function(res) {
		var hints = (res && res[1]) || {};
		var st = (res && res[2]) || {};
		var hosts = Array.isArray(hints.hosts) ? hints.hosts : [];
		var lanCidr = hints.lan_cidr || '';
		var lanV6Prefix = hints.lan_v6_prefix || '';
		var summaryWrap = E('div', {});
		var formHostWrap = E('div', {});
		var m = null;

		var countConfiguredRules = function() {
			var rules = uci.sections('prism', 'acl_rule') || [];
			var lan = 0, wan = 0;
			rules.forEach(function(r) {
				if (r.enabled === '0' || !r.cidr)
					return;
				if (r.scope === 'wan')
					wan++;
				else
					lan++;
			});
			var macs = uci.get('prism', 'config', 'acl_macs');
			var macCnt = Array.isArray(macs) ? macs.length : (macs ? 1 : 0);
			return { lan: lan, wan: wan, mac: macCnt };
		};

		var hasRuleDuplicate = function(scope, cidr) {
			var norm = String(cidr || '').trim().toLowerCase();
			var rules = uci.sections('prism', 'acl_rule') || [];
			for (var i = 0; i < rules.length; i++) {
				if ((rules[i].scope || 'lan') === scope &&
				    String(rules[i].cidr || '').trim().toLowerCase() === norm)
					return true;
			}
			return false;
		};

		var rerenderMap = function() {
			dom.content(summaryWrap, renderSummaryBox());
			if (!m)
				return Promise.resolve();
			return m.render().then(function(nextEl) {
				dom.content(formHostWrap, nextEl);
				if (ui.changes && typeof ui.changes.init === 'function')
					ui.changes.init();
			});
		};

		var addQuickRules = function(entries) {
			var added = 0;
			(entries || []).forEach(function(item) {
				if (!item || !item.cidr)
					return;
				var sc = item.scope || 'lan';
				if (hasRuleDuplicate(sc, item.cidr))
					return;
				var sid = uci.add('prism', 'acl_rule');
				uci.set('prism', sid, 'enabled', '1');
				uci.set('prism', sid, 'scope', sc);
				uci.set('prism', sid, 'cidr', item.cidr);
				if (item.remark)
					uci.set('prism', sid, 'remark', item.remark);
				added++;
			});
			if (added === 0) {
				api.showResultModal(_('无需重复添加'), true, _('所选地址或网段已存在于下方规则列表中。'));
				return;
			}
			rerenderMap().then(function() {
				api.showResultModal(_('已加入规则列表'), true,
					_('已新增 ') + added + _(' 条规则草稿，请点击页面底部“保存并应用”使其正式生效。'));
			});
		};

		var openHostPickerModal = function() {
			if (!hosts.length) {
				api.showResultModal(_('未发现活动终端'), false, _('当前 DHCP 租约与邻居表中暂无可枚举的内网主机记录，您可直接在下方列表手动添加。'));
				return;
			}
			var checks = [];
			var rows = hosts.map(function(h) {
				var cb = E('input', { 'type': 'checkbox', 'checked': !hasRuleDuplicate('lan', h.ip) ? null : null });
				checks.push({ cb: cb, host: h });
				return E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td center', 'width': '8%' }, cb),
					E('td', { 'class': 'td left' }, h.name || _('未知终端')),
					E('td', { 'class': 'td left' }, E('code', {}, h.ip || '-')),
					E('td', { 'class': 'td left' }, h.mac || '-')
				]);
			});

			ui.showModal(_('从在线内网终端批量添加'), [
				E('p', {}, _('勾选需要加入规则列表的局域网设备（默认设为“内网 IP — 源地址”）：')),
				E('div', { 'style': 'max-height:300px;overflow:auto;' }, [
					E('table', { 'class': 'table' }, [
						E('tr', { 'class': 'tr table-titles' }, [
							E('th', { 'class': 'th center' }, _('选择')),
							E('th', { 'class': 'th left' }, _('主机名称')),
							E('th', { 'class': 'th left' }, _('内网 IP')),
							E('th', { 'class': 'th left' }, _('MAC 地址'))
						])
					].concat(rows))
				]),
				E('div', { 'class': 'right', 'style': 'margin-top:14px;' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-neutral',
						'style': 'margin-right:8px;',
						'click': ui.hideModal
					}, _('取消')),
					E('button', {
						'class': 'btn cbi-button cbi-button-positive',
						'click': function() {
							var picked = [];
							checks.forEach(function(entry) {
								if (entry.cb.checked && entry.host.ip) {
									picked.push({
										scope: 'lan',
										cidr: entry.host.ip,
										remark: entry.host.name || entry.host.mac || _('内网设备')
									});
								}
							});
							ui.hideModal();
							if (!picked.length)
								return;
							addQuickRules(picked);
						}
					}, _('添加所选终端'))
				])
			]);
		};

		var renderSummaryBox = function() {
			var curMode = uci.get('prism', 'config', 'acl_mode') || st.acl_mode || 'disabled';
			var cnt = countConfiguredRules();
			var total = cnt.lan + cnt.wan + cnt.mac;

			var modeBadge = api.badge('neutral', _('已关闭'));
			var descText = _('当前未启用黑白名单过滤，所有局域网流量按“路由与地理库”中的策略运行。');
			if (curMode === 'blacklist') {
				modeBadge = api.badge('warning', _('黑名单模式'));
				descText = _('命中下方“内网源 IP / MAC”或“外网目标 IP”的流量将在内核层直接走物理口放行（包括 DNS 请求同步豁免），不进入转发核心。');
			} else if (curMode === 'whitelist') {
				modeBadge = api.badge('notice', _('白名单模式'));
				descText = _('按维度精准放行：若配置了内网源规则，则仅匹配的内网设备受管；若配置了外网目标规则，则仅匹配的外网目标进入转发通道（未配置条目的维度保持默认放行，避免误锁死网络）。');
			}

			var quickBtns = [
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': function(ev) {
						ev.preventDefault();
						openHostPickerModal();
					}
				}, _('从在线内网终端选择…'))
			];

			if (lanCidr) {
				quickBtns.push(E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'click': function(ev) {
						ev.preventDefault();
						addQuickRules([ { scope: 'lan', cidr: lanCidr, remark: _('主局域网 IPv4 网段') } ]);
					}
				}, _('+ 当前内网网段 (') + lanCidr + ')'));
			}

			if (lanV6Prefix) {
				quickBtns.push(E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'click': function(ev) {
						ev.preventDefault();
						addQuickRules([ { scope: 'lan', cidr: lanV6Prefix, remark: _('局域网 IPv6 前缀') } ]);
					}
				}, _('+ 当前 IPv6 前缀 (') + lanV6Prefix + ')'));
			}

			return E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('访问控制概览')),
				E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'width': '22%' }, E('strong', {}, _('当前策略状态'))),
						E('td', { 'class': 'td left' }, [
							modeBadge,
							api.badge('info', _('内网源 IP：') + cnt.lan + _(' 条')),
							api.badge('info', _('外网目标 IP：') + cnt.wan + _(' 条')),
							cnt.mac > 0 ? api.badge('info', _('MAC 名单：') + cnt.mac + _(' 个')) : '',
							(curMode !== 'disabled' && total === 0)
								? api.badge('warning', _('提示：尚未配置有效规则条目'))
								: ''
						])
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left' }, E('strong', {}, _('生效机制说明'))),
						E('td', { 'class': 'td left' }, descText)
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left' }, E('strong', {}, _('快捷录入工具'))),
						E('td', { 'class': 'td left' }, E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' }, quickBtns))
					])
				])
			]);
		};

		var buildMap = function() {
			m = new form.Map('prism', _('访问控制（黑白名单）'),
				_('支持自由选择黑名单模式或白名单模式，并按“内网 IP（源地址）”与“外网 IP（目标地址）”分别管理 IPv4/IPv6 单地址及 CIDR 网段。'));

			var sMode = m.section(form.NamedSection, 'config', 'main', _('模式与物理地址策略'));
			sMode.addremove = false;
			sMode.anonymous = true;

			var o;

			o = sMode.option(form.ListValue, 'acl_mode', _('名单运行模式'),
				_('切换模式后点击页面底部“保存并应用”即可弹窗更新 nftables 集合与核心规则。'));
			o.value('disabled', _('关闭访问控制（默认）'));
			o.value('blacklist', _('黑名单模式（命中列表的源设备或目标地址直连豁免，不经核心转发）'));
			o.value('whitelist', _('白名单模式（仅命中列表的源设备或目标地址进入转发通道）'));
			o.default = 'disabled';

			o = sMode.option(form.DynamicList, 'acl_macs', _('内网终端 MAC 地址名单'),
				_('针对固定移动设备或智能家居终端按源 MAC 匹配，随上方黑/白名单模式同步生效（含 DNS 劫持豁免）。'));
			o.datatype = 'macaddr';
			o.placeholder = 'AA:BB:CC:DD:EE:FF';
			hosts.forEach(function(h) {
				if (h.mac)
					o.value(h.mac, h.mac + (h.name ? (' (' + h.name + (h.ip ? ' - ' + h.ip : '') + ')') : ''));
			});

			var sGrid = m.section(form.GridSection, 'acl_rule', _('内外网 IP 与网段规则列表'),
				_('每条规则可独立选择“内网 IP（匹配局域网终端源地址）”或“外网 IP（匹配远端服务器目标地址，同时兼容虚拟映射连接）”。'));
			sGrid.anonymous = true;
			sGrid.addremove = true;
			sGrid.sortable = true;
			sGrid.nodescriptions = true;

			o = sGrid.option(form.Flag, 'enabled', _('启用'));
			o.default = '1';
			o.editable = true;
			o.rmempty = false;

			o = sGrid.option(form.ListValue, 'scope', _('IP 归属类型'));
			o.value('lan', _('内网 IP（源地址）'));
			o.value('wan', _('外网 IP（目标地址）'));
			o.default = 'lan';
			o.editable = true;

			o = sGrid.option(form.Value, 'cidr', _('IP 地址 / CIDR 网段'));
			o.rmempty = false;
			o.placeholder = _('如 192.168.1.50 或 203.0.113.0/24');
			if (lanCidr)
				o.value(lanCidr, lanCidr + _('（当前内网网段）'));
			hosts.forEach(function(h) {
				if (h.ip)
					o.value(h.ip, h.ip + (h.name ? (' (' + h.name + ')') : ''));
			});
			o.validate = function(section_id, value) {
				var sc = this.section.formvalue(section_id, 'scope') ||
					uci.get('prism', section_id, 'scope') || 'lan';
				return api.validateAclCidrToken(value, sc);
			};

			o = sGrid.option(form.Value, 'remark', _('备注'));
			o.optional = true;
			o.placeholder = _('终端或远端业务名称');

			return m;
		};

		dom.content(summaryWrap, renderSummaryBox());
		buildMap();

		return m.render().then(function(formEl) {
			dom.content(formHostWrap, formEl);
			return E('div', {}, [ summaryWrap, formHostWrap ]);
		});
	}
});
