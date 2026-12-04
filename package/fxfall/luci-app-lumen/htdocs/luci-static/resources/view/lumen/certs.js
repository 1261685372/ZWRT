'use strict';
'require view';
'require dom';
'require poll';
'require uci';
'require form';
'require ui';
'require lumen.api as api';

function openManualCertModal(certId) {
	var certTa = E('textarea', {
		'class': 'cbi-input-textarea',
		'style': 'width:100%;min-height:130px;font-family:monospace;font-size:12px;',
		'placeholder': _('在此粘贴 PEM 格式完整证书链 (fullchain)...')
	});
	var keyTa = E('textarea', {
		'class': 'cbi-input-textarea',
		'style': 'width:100%;min-height:130px;font-family:monospace;font-size:12px;',
		'placeholder': _('在此粘贴 PEM 格式对应私钥...')
	});

	ui.showModal(_('导入手动 PEM 证书 — ') + certId, [
		E('p', { 'style': 'font-size:12px;opacity:0.85;' },
			_('后端将通过 OpenSSL 3 校验公私钥匹配性并自动热加载至反向代理引擎。')),
		E('div', { 'style': 'margin-bottom:8px;' }, [ E('strong', {}, _('证书链 PEM：')), certTa ]),
		E('div', { 'style': 'margin-bottom:12px;' }, [ E('strong', {}, _('私钥 PEM：')), keyTa ]),
		E('div', { 'class': 'right' }, [
			E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'style': 'margin-right:8px;',
				'click': ui.hideModal
			}, _('取消')),
			E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'click': function() {
					var cval = (certTa.value || '').trim();
					var kval = (keyTa.value || '').trim();
					if (!cval || !kval) {
						ui.addNotification(null, E('p', _('证书链与私钥内容均不能为空。')), 'warning');
						return;
					}
					ui.showModal(_('正在校验并保存证书'), [
						E('p', { 'class': 'spinning' }, _('正在通过 OpenSSL 3 校验公私钥匹配性并写入证书库...'))
					]);
					api.saveManualCert(certId, cval, kval).then(function(res) {
						ui.hideModal();
						if (res && res.ok) {
							ui.addNotification(null, E('p', _('证书导入成功：') + (res.cn || certId) +
								_('（剩余有效期 ') + (res.days_left != null ? res.days_left : '-') + _(' 天）。')), 'info');
							window.setTimeout(function() { window.location.reload(); }, 700);
						} else {
							ui.addNotification(null, E('p', _('证书校验失败：') + ((res && res.error) || 'invalid PEM')), 'danger');
						}
					}).catch(function(err) {
						ui.hideModal();
						ui.addNotification(null, E('p', _('证书导入异常：') + err), 'danger');
					});
				}
			}, _('校验并保存'))
		])
	]);
}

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
					'class': 'btn cbi-button cbi-button-action',
					'click': function() {
						ui.showModal(_('正在巡检续签证书'), [
							E('p', { 'class': 'spinning' }, _('正在检查全部 ACME 证书剩余天数并按需自动续签...'))
						]);
						api.action('acme_renew_all', '').then(function(r) {
							ui.hideModal();
							ui.addTimeLimitedNotification(null, E('p', _('巡检完成（共检查 ') + ((r && r.checked) || 0) + _(' 张证书）。')),
								3000, (r && r.ok === false) ? 'warning' : 'info');
							window.setTimeout(function() { window.location.reload(); }, 800);
						}).catch(function(err) {
							ui.hideModal();
							ui.addNotification(null, E('p', _('续签巡检异常：') + err), 'danger');
						});
					}
				}, _('巡检续签全部证书'))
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
		}, 12);

		var m = new form.Map('lumen', _('第 2 步：SSL 证书管理 (ACME 自动签发与续签)'),
			_('支持免 80 端口的 DNS-01 泛域名证书（如 *.example.com）自动申请与每日凌晨无感续签，签发后反向代理自动按域名 SNI 匹配，无需在每条反代规则重复选择证书。'));

		var s = m.section(form.GridSection, 'cert', _('SSL 证书库'),
			_('在下方输入框填写英文标识（如 home_tls）后点击“新增证书标识”创建证书。'));
		s.addremove = true;
		s.anonymous = false;
		s.nodescriptions = true;
		s.addbtntitle = _('新增证书标识');
		s.modaltitle = function(section_id) {
			return _('编辑 SSL 证书 — ') + section_id;
		};

		s.tab('basic', _('证书与域名'));
		s.tab('dns', _('DNS-01 / HTTP-01 验证配置'));

		var o;

		o = s.taboption('basic', form.Flag, 'enabled', _('启用'));
		o.default = '1';
		o.editable = true;

		o = s.taboption('basic', form.Value, 'name', _('备注名称'));
		o.placeholder = '主泛域名证书';

		o = s.taboption('basic', form.ListValue, 'mode', _('证书来源'));
		o.value('acme', _('ACME 自动申请与续签'));
		o.value('manual', _('手动导入 PEM 证书'));
		o.default = 'acme';

		o = s.taboption('basic', form.DynamicList, 'domain', _('包含域名 (SAN)'),
			_('推荐同时添加 *.example.com 与 example.com，一张证书即可覆盖所有子域名反向代理。'));
		o.placeholder = '*.example.com';
		o.depends('mode', 'acme');
		o.textvalue = function(section_id) {
			var mode = uci.get('lumen', section_id, 'mode') || 'acme';
			if (mode === 'manual') {
				var info = latestSt.certs && latestSt.certs[section_id];
				var doms = (info && Array.isArray(info.domains)) ? info.domains : [];
				return doms.length ? E('span', { 'style': 'font-family:monospace;' }, doms.join(', ')) : _('手动导入 PEM');
			}
			var list = api.toArrayClean(uci.get('lumen', section_id, 'domain'));
			return list.length ? E('span', { 'style': 'font-family:monospace;font-weight:600;' }, list.join(', ')) : E('em', _('未填写'));
		};

		o = s.taboption('basic', form.ListValue, 'ca', _('签发机构 (CA)'));
		o.value('letsencrypt', 'Let\'s Encrypt (正式环境)');
		o.value('letsencrypt_staging', 'Let\'s Encrypt (Staging 调试环境)');
		o.default = 'letsencrypt';
		o.modalonly = true;
		o.depends('mode', 'acme');

		o = s.taboption('basic', form.Value, 'email', _('到期通知邮箱 (可选，留空继承全局)'));
		o.optional = true;
		o.modalonly = true;
		o.depends('mode', 'acme');

		/* Tab 2: Verification & One-click copy from DDNS */
		o = s.taboption('dns', form.ListValue, 'challenge', _('域名所有权验证方式'),
			_('家庭宽带通常封锁 80 端口，强烈建议使用 DNS-01 API 验证（支持 *.example.com 泛域名）。'));
		o.value('dns01', _('DNS-01 云解析 API 验证 (免 80 端口 / 支持泛域名)'));
		o.value('http01', _('HTTP-01 文件验证 (需公网 TCP 80 端口可达)'));
		o.default = 'dns01';
		o.modalonly = true;
		o.depends('mode', 'acme');

		o = s.taboption('dns', form.DummyValue, '_copy_from_ddns', _('快捷复用 DDNS 密钥'));
		o.rawhtml = true;
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });
		o.cfgvalue = function(section_id) {
			var ddnsSecs = uci.sections('lumen', 'ddns') || [];
			var validSecs = ddnsSecs.filter(function(ds) {
				return ds.provider && ds.provider !== 'callback';
			});
			if (!validSecs.length)
				return E('span', { 'style': 'font-size:12px;opacity:0.75;' }, _('在“动态域名 (DDNS)”页面添加规则后，可在此一键复用其 API 密钥。'));

			var btns = validSecs.map(function(ds) {
				var label = (ds.name || ds['.name']) + ' (' + api.providerLabel(ds.provider) + ')';
				return E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'style': 'padding:2px 8px;font-size:12px;',
					'click': function(ev) {
						ev.preventDefault();
						var setField = function(opt, val) {
							var node = document.getElementById('cbid.lumen.' + section_id + '.' + opt);
							var inst = node ? dom.findClassInstance(node) : null;
							if (inst && typeof inst.setValue === 'function') {
								inst.setValue(val || '');
								node.dispatchEvent(new CustomEvent('widget-change', { bubbles: true }));
							}
						};
						setField('dns_provider', ds.provider || 'cloudflare');
						setField('api_id', ds.api_id || '');
						setField('api_secret', ds.api_secret || '');
						setField('ext_param', ds.ext_param || '');
						ui.addTimeLimitedNotification(null, E('p', _('已从 DDNS 规则 [') + (ds.name || ds['.name']) + _('] 自动填入 DNS 服务商与密钥。')), 2500, 'info');
					}
				}, _('复用：') + label);
			});
			return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;' }, btns);
		};

		o = s.taboption('dns', form.ListValue, 'dns_provider', _('DNS 解析服务商'));
		api.DNS_PROVIDERS.forEach(function(p) {
			if (p[0] !== 'callback')
				o.value(p[0], p[1]);
		});
		o.default = 'cloudflare';
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		o = s.taboption('dns', form.Value, 'api_id', _('DNS API ID / 账户标识'));
		o.optional = true;
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		o = s.taboption('dns', form.Value, 'api_secret', _('DNS API Token / 密钥'));
		o.password = true;
		o.optional = true;
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		o = s.taboption('dns', form.Value, 'ext_param', _('DNS 扩展参数 (可选 Zone ID / teamId / intl)'));
		o.optional = true;
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		o = s.taboption('dns', form.Value, 'dns_wait', _('DNS TXT 生效等待时间 (秒)'));
		o.datatype = 'range(5,120)';
		o.default = '25';
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		/* Table-only live certificate status & issue/import button */
		o = s.option(form.DummyValue, '_cert_live', _('证书状态 / 签发操作'));
		o.modalonly = false;
		o.textvalue = function(section_id) {
			var mode = uci.get('lumen', section_id, 'mode') || 'acme';
			var info = (latestSt.certs && latestSt.certs[section_id]) || null;
			var badge;
			if (info && info.ok && info.days_left != null) {
				var dl = Number(info.days_left);
				badge = api.makeBadge(dl > 14 ? 'ok' : (dl > 0 ? 'warn' : 'bad'),
					(dl > 0 ? (_('有效 · 剩 ') + dl + _(' 天')) : _('已过期')) + (info.cn ? (' (' + info.cn + ')') : ''));
			} else if (info && info.last_error) {
				badge = api.makeBadge('bad', _('失败：') + info.last_error);
			} else {
				badge = api.makeBadge('muted', _('待签发 / 导入'));
			}

			var actBtn;
			if (mode === 'manual') {
				actBtn = E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'style': 'padding:1px 8px;font-size:12px;',
					'click': function(ev) {
						ev.preventDefault();
						openManualCertModal(section_id);
					}
				}, _('导入 PEM'));
			} else {
				actBtn = E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					'style': 'padding:1px 8px;font-size:12px;',
					'click': function(ev) {
						ev.preventDefault();
						ui.showModal(_('正在签发 ACME 证书 — ') + section_id, [
							E('p', { 'class': 'spinning' }, _('正在保存更改并向 CA 发起 DNS-01 / HTTP-01 验证（约需 30~50 秒，请勿关闭窗口）...'))
						]);
						uci.save().then(function() { return uci.apply(); }).catch(function() {}).then(function() {
							return api.acmeIssue(section_id, true);
						}).then(function(r) {
							ui.hideModal();
							if (r && r.ok) {
								ui.addNotification(null, E('p', _('证书 [') + section_id + _('] 签发成功（剩余 ') +
									(r.days_left != null ? r.days_left : 90) + _(' 天），反向代理已热加载生效！')), 'info');
								window.setTimeout(function() { window.location.reload(); }, 800);
							} else {
								ui.addNotification(null, E('p', _('证书签发失败：') + ((r && r.error) || 'ACME error')), 'danger');
							}
						}).catch(function(err) {
							ui.hideModal();
							ui.addNotification(null, E('p', _('ACME 调用异常：') + err), 'danger');
						});
					}
				}, _('立即申请 / 续签'));
			}

			return E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;gap:4px;' }, [ badge, actBtn ]);
		};

		return m.render().then(function(formEl) {
			return E('div', {}, [ topHost, formEl ]);
		});
	}
});
