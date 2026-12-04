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
						ui.showModal(_('正在同步全部 DDNS'), [
							E('p', { 'class': 'spinning' }, _('正在提交未保存更改并强制同步全部启用域名...'))
						]);
						uci.save().then(function() { return uci.apply(); }).catch(function() {}).then(function() {
							return api.ddnsSync('', true);
						}).then(function(r) {
							ui.hideModal();
							if (r && r.ok)
								ui.addTimeLimitedNotification(null, E('p', _('DDNS 同步完成：更新 ') + (r.updated || 0) + _(' 条，未变跳过 ') + (r.skipped || 0) + _(' 条。')), 3000, 'info');
							else
								ui.addNotification(null, E('p', _('DDNS 同步存在错误：') + ((r && r.error) || '请检查密钥或域名拼写')), 'danger');
							window.setTimeout(function() { window.location.reload(); }, 800);
						}).catch(function(err) {
							ui.hideModal();
							ui.addNotification(null, E('p', _('同步调用失败：') + err), 'danger');
						});
					}
				}, _('立即同步全部 DDNS'))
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

		var m = new form.Map('lumen', _('第 1 步：动态域名解析 (DDNS)'),
			_('将路由器的公网 IPv6 (AAAA) 或公网 IPv4 (A) 实时绑定到您的域名。支持 Lucky 同款全部 22 家云解析服务商与自定义 Callback；WAN 重拨时毫秒级自动更新，地址未变时零请求静默跳过。'));

		var s = m.section(form.GridSection, 'ddns', _('DDNS 任务列表'));
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;
		s.nodescriptions = true;
		s.addbtntitle = _('新增 DDNS 任务');
		s.modaltitle = function(section_id) {
			var nm = uci.get('lumen', section_id, 'name');
			return _('编辑 DDNS 任务') + (nm ? (' — ' + nm) : '');
		};

		s.tab('basic', _('服务商与域名'));
		s.tab('ipv6', _('IPv6 (AAAA) 地址源'));
		s.tab('ipv4', _('IPv4 (A) 地址源'));

		var o;

		/* Visible in both table & modal Tab 1 */
		o = s.taboption('basic', form.Flag, 'enabled', _('启用'));
		o.default = '1';
		o.editable = true;

		o = s.taboption('basic', form.Value, 'name', _('任务名称'));
		o.placeholder = '主域名-公网IPv6';
		o.rmempty = false;

		o = s.taboption('basic', form.ListValue, 'provider', _('域名服务商'),
			_('完整内置阿里云、腾讯云、Cloudflare、华为云、火山引擎、DNS.LA、Porkbun、Spaceship 等 22 家原生签名驱动与 Callback。'));
		api.DNS_PROVIDERS.forEach(function(p) { o.value(p[0], p[1]); });
		o.default = 'cloudflare';
		o.textvalue = function(section_id) {
			return api.providerLabel(uci.get('lumen', section_id, 'provider'));
		};

		o = s.taboption('basic', form.DynamicList, 'domain', _('绑定域名列表'),
			_('输入完整域名后按回车或点击 + 号添加（支持多个子域名与泛域名，如 nas.example.com、*.example.com）。'));
		o.placeholder = 'nas.example.com';
		o.rmempty = false;
		o.textvalue = function(section_id) {
			var list = api.toArrayClean(uci.get('lumen', section_id, 'domain'));
			return list.length ? E('span', { 'style': 'font-family:monospace;font-weight:600;' }, list.join(', ')) : E('em', _('未填写'));
		};

		/* Table-only summary column for IPv6/IPv4 record types */
		o = s.option(form.DummyValue, '_stack_col', _('解析记录类型'));
		o.modalonly = false;
		o.textvalue = function(section_id) {
			var v6 = uci.get('lumen', section_id, 'ipv6_enable') !== '0';
			var v4 = uci.get('lumen', section_id, 'ipv4_enable') === '1';
			var out = [];
			if (v6) out.push(api.makeBadge('ok', 'AAAA (IPv6)'));
			if (v4) out.push(api.makeBadge('info', 'A (IPv4)'));
			if (!out.length) out.push(api.makeBadge('warn', _('未勾选协议')));
			return E('div', {}, out);
		};

		/* Modal Tab 1: Credentials */
		o = s.taboption('basic', form.Value, 'api_id', _('API ID / AccessKey ID / 账户'),
			_('Cloudflare 使用 API Token 时留空；阿里云填 AccessKey ID；腾讯云填 SecretId；DNSPod 国内版填 ID；DNS.LA / Name.com / No-IP 填账户名。'));
		o.optional = true;
		o.modalonly = true;

		o = s.taboption('basic', form.Value, 'api_secret', _('API Token / SecretKey / 密钥'),
			_('填写对应服务商的 API Token、AccessKey Secret 或解析密钥。'));
		o.password = true;
		o.optional = true;
		o.modalonly = true;

		o = s.taboption('basic', form.Value, 'ext_param', _('扩展参数 / Callback URL 模板'),
			_('普通服务商通常留空（Cloudflare 可选填 Zone ID；Vercel 可选填 teamId；EdgeOne 国际站填 intl）。Callback 模式在此填写回调地址。'));
		o.optional = true;
		o.modalonly = true;

		o = s.taboption('basic', form.DummyValue, '_cb_tpl', _('Callback 常用免费模板'));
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
							inputEl.dispatchEvent(new Event('change', { bubbles: true }));
						}
					}
				}, '+ ' + tpl.label);
			});
			return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;' }, btns);
		};

		o = s.taboption('basic', form.Value, 'ttl', _('记录 TTL (秒)'));
		o.datatype = 'uinteger';
		o.default = '120';
		o.modalonly = true;

		/* Modal Tab 2: IPv6 */
		o = s.taboption('ipv6', form.Flag, 'ipv6_enable', _('同步公网 IPv6 (AAAA 记录)'),
			_('把本路由器的公网 IPv6 GUA 地址（240e / 2409 / 2408 等 2000::/3 全球单播地址）解析到域名。'));
		o.default = '1';
		o.modalonly = true;

		o = s.taboption('ipv6', form.ListValue, 'ipv6_source', _('IPv6 地址获取方式'));
		o.value('iface', _('直接读取路由器网卡公网 IPv6 GUA (推荐，最快零外网依赖)'));
		o.value('url', _('通过公网 API 接口探测'));
		o.value('cmd', _('通过自定义命令提取（如获取下级内网设备 IPv6）'));
		o.default = 'iface';
		o.modalonly = true;
		o.depends('ipv6_enable', '1');

		o = s.taboption('ipv6', form.Value, 'ipv6_iface', _('指定网卡或逻辑接口'),
			_('保持 auto 将自动扫描 pppoe-wan / wan_6 / br-lan 并优选路由器自身公网 IPv6。'));
		o.default = 'auto';
		o.placeholder = 'auto';
		o.modalonly = true;
		o.depends({ ipv6_enable: '1', ipv6_source: 'iface' });

		o = s.taboption('ipv6', form.Value, 'ipv6_url', _('自定义 IPv6 探测接口 (留空默认 6.ipw.cn)'));
		o.optional = true;
		o.placeholder = '6.ipw.cn';
		o.modalonly = true;
		o.depends({ ipv6_enable: '1', ipv6_source: 'url' });

		o = s.taboption('ipv6', form.Value, 'ipv6_cmd', _('自定义获取命令'),
			_('命令标准输出中包含有效 2000::/3 公网 IPv6 即可自动提取。'));
		o.optional = true;
		o.modalonly = true;
		o.depends({ ipv6_enable: '1', ipv6_source: 'cmd' });

		/* Modal Tab 3: IPv4 */
		o = s.taboption('ipv4', form.Flag, 'ipv4_enable', _('同步公网 IPv4 (A 记录)'),
			_('如宽带仅有大内网 IPv4 (100.64.x.x)，请保持关闭，仅开启 IPv6 解析即可避免外网误连不可达的私网 IPv4！'));
		o.default = '0';
		o.modalonly = true;

		o = s.taboption('ipv4', form.ListValue, 'ipv4_source', _('IPv4 地址获取方式'));
		o.value('iface', _('从路由器 WAN 接口读取'));
		o.value('url', _('通过公网 API 接口探测'));
		o.value('cmd', _('通过自定义命令提取'));
		o.default = 'iface';
		o.modalonly = true;
		o.depends('ipv4_enable', '1');

		o = s.taboption('ipv4', form.Value, 'ipv4_iface', _('IPv4 逻辑接口 / 网卡'));
		o.default = 'wan';
		o.placeholder = 'wan';
		o.modalonly = true;
		o.depends({ ipv4_enable: '1', ipv4_source: 'iface' });

		o = s.taboption('ipv4', form.Value, 'ipv4_url', _('自定义 IPv4 探测接口 (留空默认 4.ipw.cn)'));
		o.optional = true;
		o.placeholder = '4.ipw.cn';
		o.modalonly = true;
		o.depends({ ipv4_enable: '1', ipv4_source: 'url' });

		o = s.taboption('ipv4', form.Value, 'ipv4_cmd', _('自定义获取命令'));
		o.optional = true;
		o.modalonly = true;
		o.depends({ ipv4_enable: '1', ipv4_source: 'cmd' });

		/* Table-only live status + sync button */
		o = s.option(form.DummyValue, '_ddns_live', _('最近同步状态 / 操作'));
		o.modalonly = false;
		o.textvalue = function(section_id) {
			var st = (latestSt.ddns && latestSt.ddns[section_id]) || null;
			var badge = st
				? api.makeBadge(st.ok ? 'ok' : 'bad', st.ok ? (st.ipv6 || st.ipv4 || _('已同步')) : (st.message || _('失败')))
				: api.makeBadge('muted', _('尚未同步'));
			var btn = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'style': 'padding:1px 8px;font-size:12px;',
				'click': function(ev) {
					ev.preventDefault();
					ui.showModal(_('正在同步此域名'), [
						E('p', { 'class': 'spinning' }, _('正在保存修改并向云解析服务商推送最新 IP...'))
					]);
					uci.save().then(function() { return uci.apply(); }).catch(function() {}).then(function() {
						return api.ddnsSync(section_id, true);
					}).then(function(r) {
						ui.hideModal();
						if (r && r.ok)
							ui.addTimeLimitedNotification(null, E('p', _('同步成功！')), 2500, 'info');
						else
							ui.addNotification(null, E('p', _('同步失败：') + ((r && r.error) || 'error')), 'danger');
						window.setTimeout(function() { window.location.reload(); }, 700);
					}).catch(function(err) {
						ui.hideModal();
						ui.addNotification(null, E('p', _('调用失败：') + err), 'danger');
					});
				}
			}, _('立即同步'));
			return E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;gap:4px;' }, [ badge, btn ]);
		};

		return m.render().then(function(formEl) {
			return E('div', {}, [ topHost, formEl ]);
		});
	}
});
