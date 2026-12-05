'use strict';
'require view';
'require dom';
'require poll';
'require uci';
'require form';
'require prism.api as api';

function modeLabel(mode) {
	if (mode === 'global')
		return _('全局转发 (Global)');
	if (mode === 'direct')
		return _('全局直连 (Direct)');
	return _('规则路由 (Rule)');
}

function aclSummaryBadge(st) {
	var mode = (st && st.acl_mode) || uci.get('prism', 'config', 'acl_mode') || 'disabled';
	var lanCnt = Number((st && st.acl_lan_count) || 0);
	var wanCnt = Number((st && st.acl_wan_count) || 0);
	var total = lanCnt + wanCnt;
	if (mode === 'blacklist')
		return api.badge(total > 0 ? 'warning' : 'neutral', _('黑名单模式 (') + total + _(' 条)'));
	if (mode === 'whitelist')
		return api.badge(total > 0 ? 'notice' : 'warning', _('白名单模式 (') + total + _(' 条)'));
	return api.badge('neutral', _('访问控制：默认'));
}

return view.extend({
	load: function() {
		return uci.load('prism').then(function() {
			return api.status().catch(function() { return {}; });
		});
	},

	render: function(latestSt) {
		latestSt = latestSt || {};
		var pollInFlight = false;
		var statusTableWrap = E('div', {});

		var syncEnabledDom = function(valStr) {
			var cb = document.getElementById('widget.cbid.prism.config.enabled');
			if (cb && cb.type === 'checkbox')
				cb.checked = (valStr === '1');
			uci.set('prism', 'config', 'enabled', valStr);
		};

		var runServiceAction = function(act, busyText, doneTitle, doneMsg) {
			api.showBusyModal(_('服务控制'), busyText);
			return api.action(act, '', '').then(function(res) {
				return api.status().catch(function() { return latestSt; }).then(function(nextSt) {
					if (nextSt) {
						latestSt = nextSt;
						dom.content(statusTableWrap, renderStatusSection(nextSt));
					}
					if (res && res.ok === false) {
						api.showResultModal(_('服务操作失败'), false, res.error || _('请前往“运行诊断”查看详细日志。'));
						return;
					}
					if (act === 'start' || act === 'restart')
						syncEnabledDom('1');
					else if (act === 'stop')
						syncEnabledDom('0');
					api.showResultModal(doneTitle, true, doneMsg + (nextSt && nextSt.last_error ? (_('\n提示：') + nextSt.last_error) : ''));
				});
			}).catch(function(err) {
				api.showResultModal(_('请求异常'), false, String(err && err.message || err));
			});
		};

		var renderStatusSection = function(st) {
			st = st || {};
			var npu = api.parseKvLine(st.npu_tun || '');
			var hw = st.hw || {};
			var sec = hw.sec || {};
			var ctrlPort = st.ctrl_port || uci.get('prism', 'config', 'ctrl_port') || '9090';
			var ctrlSecret = uci.get('prism', 'config', 'ctrl_secret') || '';
			var activeProf = uci.get('prism', 'config', 'active_profile') || '/etc/prism/profiles/default.yaml';
			var profShort = activeProf.replace(/^.*\//, '');

			var dpBadge = (st.dataplane_mode === 'hybrid')
				? api.badge('notice', _('混合零拷贝 (TPROXY + TUN)'))
				: api.badge('notice', _('TUN 内核栈 (') + (st.tun_device || 'prism0') + ')');

			var npuBadge = (npu.enabled === '1')
				? api.badge('success', _('NPU 直通已就绪 (直灌 ') + (npu.rx_xmit_packets || '0') + _(' 包)'))
				: api.badge('neutral', _('软件标准转发'));

			var secBadge = sec.available
				? api.badge('success', _('SEC 硬件队列 Q') + (sec.queue_id != null ? sec.queue_id : '0'))
				: api.badge('neutral', _('软件密码栈'));

			var dashLink = E('a', {
				'class': 'btn cbi-button cbi-button-action',
				'href': api.buildDashboardUrl(ctrlPort, ctrlSecret),
				'target': '_blank',
				'rel': 'noreferrer'
			}, _('打开控制面板 (:') + ctrlPort + ')');

			var rows = [
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td left', 'width': '22%' }, E('strong', {}, _('运行状态'))),
					E('td', { 'class': 'td left' }, [
						st.running
							? api.badge('success', _('运行中 (PID ') + (st.pid || '-') + ')')
							: api.badge('danger', _('未运行')),
						st.nft_active
							? api.badge('success', _('FW4 规则已挂载'))
							: api.badge('neutral', _('FW4 未激活')),
						E('span', {}, _('核心：') + (st.core_version || _('未安装')) + _(' ｜ 配置：') + profShort)
					])
				]),
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td left' }, E('strong', {}, _('转发与硬件卸载'))),
					E('td', { 'class': 'td left' }, [
						api.badge('info', modeLabel(st.mode || uci.get('prism', 'config', 'mode'))),
						dpBadge,
						npuBadge,
						secBadge,
						aclSummaryBadge(st)
					])
				]),
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td left' }, E('strong', {}, _('快捷控制'))),
					E('td', { 'class': 'td left' }, E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-apply',
							'click': function(ev) {
								ev.preventDefault();
								runServiceAction('restart', _('正在启动或重启服务并同步防火墙规则…'), _('服务已启动'), _('Prism 核心与数据面规则已完成同步。'));
							}
						}, st.running ? _('重启服务') : _('启动服务')),
						E('button', {
							'class': 'btn cbi-button cbi-button-reload',
							'click': function(ev) {
								ev.preventDefault();
								runServiceAction('fw_reload', _('正在重新挂载防火墙与硬件加速规则…'), _('规则已重载'), _('FW4 规则集与 NPU 接口状态已重新同步。'));
							}
						}, _('重载防火墙')),
						E('button', {
							'class': 'btn cbi-button cbi-button-reset',
							'click': function(ev) {
								ev.preventDefault();
								runServiceAction('stop', _('正在停止服务并清理策略路由表…'), _('服务已停止'), _('Prism 服务已停止，所有流量恢复默认物理口转发。'));
							}
						}, _('停止服务')),
						dashLink
					]))
				])
			];

			if (st.last_error) {
				rows.push(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td left' }, E('strong', {}, _('最近提示'))),
					E('td', { 'class': 'td left' }, [
						api.badge('danger', _('异常')),
						E('span', {}, st.last_error)
					])
				]));
			}

			return E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('服务概览')),
				E('table', { 'class': 'table' }, rows)
			]);
		};

		dom.content(statusTableWrap, renderStatusSection(latestSt));

		poll.add(function() {
			if (pollInFlight)
				return;
			pollInFlight = true;
			return api.status().then(function(nextSt) {
				if (nextSt) {
					latestSt = nextSt;
					dom.content(statusTableWrap, renderStatusSection(nextSt));
				}
			}).catch(function() {}).finally(function() {
				pollInFlight = false;
			});
		}, 10);

		var m = new form.Map('prism', _('Prism'),
			_('基于 nftables 与硬件快转协同的轻量级路由转发服务。常规选项修改后点击页面底部“保存并应用”即可弹窗生效。'));

		var s = m.section(form.NamedSection, 'config', 'main', _('核心参数'));
		s.addremove = false;
		s.anonymous = true;

		s.tab('general', _('常规设置'));
		s.tab('advanced', _('接口与高级参数'));

		var o;

		o = s.taboption('general', form.Flag, 'enabled', _('启用服务'),
			_('开启后由系统进程守护托管运行，并按路由策略接管指定网络流量。'));
		o.rmempty = false;

		o = s.taboption('general', form.ListValue, 'mode', _('路由运行模式'));
		o.value('rule', _('规则路由 (Rule — 按策略与区域规则判定)'));
		o.value('global', _('全局转发 (Global — 全部受管流量走默认出站组)'));
		o.value('direct', _('全局直连 (Direct — 仅提供基础解析，不做出站转发)'));
		o.default = 'rule';

		o = s.taboption('general', form.Flag, 'ipv6', _('启用 IPv6 流量支持'),
			_('同时处理 IPv6 路由规则与区域 IPv6 地址直连集合。'));
		o.default = '1';

		o = s.taboption('general', form.ListValue, 'dataplane_mode', _('数据面转发模式'),
			_('混合零拷贝模式将 TCP 交由内核 TPROXY 零拷贝处理，UDP 继续走虚拟接口硬件直通，大带宽流媒体场景下 CPU 占用更低。'));
		o.value('tun', _('TUN 内核直通模式 (默认)'));
		o.value('hybrid', _('混合零拷贝模式 (TCP TPROXY + UDP TUN)'));
		o.default = 'tun';

		o = s.taboption('general', form.Flag, 'npu_offload', _('启用 NPU 与硬件密码加速'),
			_('开启虚拟接口零拷贝收发直通及硬件加密队列协同。'));
		o.default = '1';

		o = s.taboption('general', form.Value, 'ctrl_port', _('外部控制端口'));
		o.datatype = 'port';
		o.default = '9090';

		o = s.taboption('general', form.Value, 'ctrl_secret', _('控制接口访问密钥'));
		o.password = true;
		o.optional = true;

		/* Tab 2: Advanced */
		o = s.taboption('advanced', form.Value, 'tproxy_port', _('TPROXY 监听端口'));
		o.datatype = 'port';
		o.default = '7893';
		o.depends('dataplane_mode', 'hybrid');

		o = s.taboption('advanced', form.Value, 'mixed_port', _('本地混合入站端口 (HTTP / SOCKS5)'));
		o.datatype = 'port';
		o.default = '7890';

		o = s.taboption('advanced', form.Value, 'tun_device', _('虚拟网络接口名称'));
		o.datatype = 'network';
		o.default = 'prism0';

		o = s.taboption('advanced', form.ListValue, 'tun_stack', _('协议栈实现'));
		o.value('system', _('System 内核原生栈 (推荐)'));
		o.value('mixed', _('Mixed 混合协议栈'));
		o.value('gvisor', _('gVisor 用户态协议栈'));
		o.default = 'system';

		o = s.taboption('advanced', form.Value, 'tun_mtu', _('接口 MTU'));
		o.datatype = 'range(1280,9000)';
		o.default = '1500';

		o = s.taboption('advanced', form.Flag, 'use_reserved_mem', _('预留物理内存状态持久化'),
			_('使用设备保留内存自动缓存地址映射与配置快照，降低闪存写入磨损并加速重启恢复。'));
		o.default = '1';

		o = s.taboption('advanced', form.DynamicList, 'lan_ifaces', _('额外受管局域网接口'),
			_('留空默认自动识别主局域网桥接接口 (br-lan)。'));
		o.placeholder = 'br-lan';

		o = s.taboption('advanced', form.ListValue, 'log_level', _('核心日志级别'));
		o.value('silent', _('静默 (Silent)'));
		o.value('error', _('仅错误 (Error)'));
		o.value('warning', _('告警 (Warning — 默认)'));
		o.value('info', _('常规信息 (Info)'));
		o.value('debug', _('调试 (Debug)'));
		o.default = 'warning';

		return m.render().then(function(formEl) {
			return E('div', {}, [ statusTableWrap, formEl ]);
		});
	}
});
