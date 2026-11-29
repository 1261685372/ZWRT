'use strict';
'require view';
'require dom';
'require poll';
'require rpc';
'require uci';
'require ui';
'require zte-pon.api as api';

var callNetIfaces = rpc.declare({
	object: 'network.interface',
	method: 'dump',
	expect: { 'interface': [] }
});

function renderKvRow(label, value) {
	return E('div', { 'class': 'zpon-kv-row' }, [
		E('span', { 'class': 'zpon-kv-k' }, label),
		E('span', { 'class': 'zpon-kv-v' }, (value !== null && value !== undefined && value !== '') ? String(value) : '-')
	]);
}

function renderSignalCell(label, ok, okText, badText, warnWhenBad) {
	var tone = ok ? 'ok' : (warnWhenBad ? 'warn' : 'err');
	return E('div', { 'class': 'zpon-signal-cell' }, [
		E('span', {}, label),
		api.pill(tone, ok ? okText : badText)
	]);
}

function formatAuthStatus(drv, pond) {
	var code = (pond && pond.authentication_status !== null && pond.authentication_status !== undefined)
		? Number(pond.authentication_status)
		: (drv && drv.loid_auth_status !== '' && drv.loid_auth_status !== undefined ? Number(drv.loid_auth_status) : NaN);

	var map = {
		0: _('Initial'),
		1: _('Success'),
		2: _('LOID Not Found'),
		3: _('Password Mismatch'),
		4: _('Duplicate LOID')
	};
	if (isFinite(code) && map[code])
		return map[code];
	if (pond && pond.authentication_meaning && pond.authentication_meaning !== 'unreported')
		return pond.authentication_meaning;
	return _('Unreported');
}

function formatEnhSecurity(pond) {
	if (!pond)
		return '-';
	if (!pond.enhanced_security)
		return _('Disabled');
	var st = Number(pond.enhanced_security_state || 0);
	var mode = pond.enhanced_security_mode ? String(pond.enhanced_security_mode).toUpperCase() : 'AUTO';
	var msk = pond.msk_active ? ' · MSK' : '';
	return _('State %s').format(st) + ' (' + mode + msk + ')';
}

function formatPbitMask(mask) {
	var m = Number(mask);
	if (!isFinite(m) || m <= 0)
		return '-';
	if ((m & 0xff) === 0xff)
		return _('Any');
	var bits = [];
	for (var i = 0; i < 8; i++) {
		if (m & (1 << i))
			bits.push(i);
	}
	return 'P' + bits.join(',');
}

function formatVid(v) {
	var n = Number(v);
	if (!isFinite(n) || n === 0 || n === 4096 || n === 65535)
		return _('Any');
	if (n === 65534)
		return 'Untagged';
	return String(n);
}

return view.extend({
	statusData: null,
	wanIfaces: null,
	loadError: null,
	autoPoll: true,
	busy: false,
	rootEl: null,

	fetchAll: function() {
		var self = this;
		return Promise.all([
			api.execMgrJson('status-json').then(function(st) {
				self.loadError = null;
				return st || {};
			}).catch(function(err) {
				self.loadError = err && err.message ? err.message : String(err);
				return self.statusData || {};
			}),
			L.resolveDefault(callNetIfaces(), [])
		]);
	},

	load: function() {
		api.ensureCss();
		return Promise.all([
			this.fetchAll(),
			uci.load('pon').catch(function() { return null; })
		]);
	},

	runAction: function(cmd, label, confirmText) {
		var self = this;
		var execute = function() {
			self.busy = true;
			return api.execMgr(cmd).then(function() {
				api.notify('info', _('%s completed successfully.').format(label));
				return self.refreshView();
			}).catch(function(err) {
				api.notify('error', _('%s failed: %s').format(label, err && err.message ? err.message : String(err)));
			}).then(function() {
				self.busy = false;
			});
		};

		if (!confirmText)
			return execute();

		ui.showModal(_('Confirm Action'), [
			E('p', {}, confirmText),
			E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'zpon-btn',
					'click': ui.hideModal
				}, _('Cancel')),
				' ',
				E('button', {
					'class': 'zpon-btn zpon-btn-danger',
					'style': 'margin-left:8px;',
					'click': function() {
						ui.hideModal();
						execute();
					}
				}, label)
			])
		]);
	},

	refreshView: function() {
		var self = this;
		if (!this.rootEl || this.busy)
			return Promise.resolve();
		return this.fetchAll().then(function(pair) {
			self.statusData = pair[0] || {};
			self.wanIfaces = Array.isArray(pair[1]) ? pair[1] : [];
			if (self.rootEl)
				dom.content(self.rootEl, self.buildDashboard());
		});
	},

	buildHeroCard: function(st) {
		var self = this;
		var drv = st.driver || {};
		var fac = st.factory || {};
		var pond = st.pond || null;

		var tone = api.stateTone(drv);
		var headline = drv.present
			? (drv.onu_state || _('Stopped'))
			: _('Driver Unavailable');
		var modeText = api.modeLabel(drv.mode || uci.get('pon', 'main', 'mode') || 'xgpon');
		var srvReady = api.flagOn(drv.service_ready) || (pond && pond.backend_state === 'ready');
		var rxLos = api.flagOn(drv.rx_los);
		var txOn = api.flagOn(drv.tx_enabled);

		var oltParts = pond
			? [pond.olt_vendor_id, pond.olt_equipment_id, pond.olt_version].filter(function(x) { return !!x; })
			: [];
		var oltLabel = oltParts.length ? oltParts.join(' / ') : '-';

		var allocGem = (pond && (pond.active_alloc_id !== null || pond.active_gem_id !== null))
			? ((pond.active_alloc_id !== null ? pond.active_alloc_id : '-') + ' / ' +
			   (pond.active_gem_id !== null ? pond.active_gem_id : '-'))
			: '-';

		var loidLabel = (drv.loid ? (drv.loid + ' · ') : '') + formatAuthStatus(drv, pond);
		var ctrlPlane = pond
			? ((pond.protocol || 'omci').toUpperCase() + ' · ' + (pond.backend_state || 'idle'))
			: _('Stopped');

		var modelBadge = (fac.model || '') + (fac.hw_ver ? ' (' + fac.hw_ver + ')' : '');

		return E('section', { 'class': 'zpon-hero' }, [
			this.loadError ? E('div', { 'class': 'zpon-pill zpon-pill-err' }, this.loadError) : '',
			E('div', { 'class': 'zpon-hero-top' }, [
				E('div', { 'class': 'zpon-hero-state' }, [
					E('span', { 'class': 'zpon-beacon is-' + tone }),
					E('div', {}, [
						E('div', { 'class': 'zpon-hero-headline' }, headline),
						E('div', { 'class': 'zpon-hero-meta' }, [
							api.pill('info', modeText),
							api.pill(srvReady ? 'ok' : 'warn', srvReady ? _('Datapath Ready') : _('Provisioning')),
							api.pill(rxLos ? 'err' : 'ok', rxLos ? _('Optical LOS') : _('Signal Present')),
							api.pill(txOn ? 'ok' : 'muted', txOn ? _('TX Laser ON') : _('TX Laser OFF')),
							modelBadge ? api.pill('muted', modelBadge) : '',
							(drv.sn || fac.sn) ? E('span', { 'class': 'zpon-mono' }, 'SN: ' + (drv.sn || fac.sn)) : ''
						])
					])
				]),
				E('div', { 'class': 'zpon-actions' }, [
					E('button', {
						'class': 'zpon-btn zpon-btn-primary',
						'click': function() { self.runAction('apply', _('Apply Settings')); }
					}, _('Apply')),
					E('button', {
						'class': 'zpon-btn',
						'click': function() { self.runAction('register', _('Re-register ONU')); }
					}, _('Re-register')),
					E('button', {
						'class': 'zpon-btn',
						'click': function() { self.runAction('calibrate', _('BOSA Calibration')); }
					}, _('Calibrate BOSA')),
					E('button', {
						'class': 'zpon-btn',
						'click': function() {
							self.runAction('reinit', _('Re-init PON'),
								_('Re-initializing the PON MAC & SerDes will temporarily drop the optical link and PPPoE sessions. Continue?'));
						}
					}, _('Re-init')),
					E('button', {
						'class': 'zpon-btn zpon-btn-danger',
						'click': function() {
							self.runAction('stop', _('Stop Laser'),
								_('This will shut down the PON daemon and disable the TX optical laser until re-applied. Continue?'));
						}
					}, _('Stop Laser')),
					E('button', {
						'class': 'zpon-btn',
						'click': function(ev) {
							self.autoPoll = !self.autoPoll;
							ev.currentTarget.textContent = self.autoPoll ? _('Auto: 5s') : _('Auto: Paused');
						}
					}, this.autoPoll ? _('Auto: 5s') : _('Auto: Paused')),
					E('button', {
						'class': 'zpon-btn',
						'click': function() { self.refreshView(); }
					}, _('Refresh'))
				])
			]),
			E('div', { 'class': 'zpon-hero-stats' }, [
				E('div', { 'class': 'zpon-stat-tile' }, [
					E('div', { 'class': 'zpon-stat-label' }, _('OLT Vendor / Ver')),
					E('div', { 'class': 'zpon-stat-val' }, oltLabel)
				]),
				E('div', { 'class': 'zpon-stat-tile' }, [
					E('div', { 'class': 'zpon-stat-label' }, _('ONU-ID')),
					E('div', { 'class': 'zpon-stat-val' }, drv.onu_id || '-')
				]),
				E('div', { 'class': 'zpon-stat-tile' }, [
					E('div', { 'class': 'zpon-stat-label' }, _('EqD')),
					E('div', { 'class': 'zpon-stat-val' }, drv.eqd !== undefined ? String(drv.eqd) : '-')
				]),
				E('div', { 'class': 'zpon-stat-tile' }, [
					E('div', { 'class': 'zpon-stat-label' }, _('Alloc / GEM')),
					E('div', { 'class': 'zpon-stat-val' }, allocGem)
				]),
				E('div', { 'class': 'zpon-stat-tile' }, [
					E('div', { 'class': 'zpon-stat-label' }, _('LOID / Auth')),
					E('div', { 'class': 'zpon-stat-val' }, loidLabel)
				]),
				E('div', { 'class': 'zpon-stat-tile' }, [
					E('div', { 'class': 'zpon-stat-label' }, _('Control Plane')),
					E('div', { 'class': 'zpon-stat-val' }, ctrlPlane)
				])
			])
		]);
	},

	buildOpticalCard: function(st) {
		var opt = st.optical || {};
		var calibStatus = opt.calib_busy ? 'busy' : (opt.calib_status || _('unknown'));
		var calibTone = (opt.calib_status === 'applied' || opt.calib_status === 'already_calibrated')
			? 'ok'
			: (opt.calib_status === 'partition_present' || opt.calib_busy ? 'warn' : 'err');

		return E('section', { 'class': 'zpon-card' }, [
			E('div', { 'class': 'zpon-card-header' }, [
				E('div', {}, [
					E('h3', { 'class': 'zpon-card-title' }, _('Optical Transceiver Telemetry (SFF-8472 DDM)')),
					E('div', { 'class': 'zpon-card-sub' }, _('Real-time BOSA optical power, bias, temperature, and calibration status'))
				]),
				api.pill(calibTone, _('Calibration: %s').format(calibStatus))
			]),
			E('div', { 'class': 'zpon-ddm-grid' }, [
				api.renderDdmGauge('rx', opt.rx_power_dbm),
				api.renderDdmGauge('tx', opt.tx_power_dbm),
				api.renderDdmGauge('bias', opt.tx_bias_ma),
				api.renderDdmGauge('temp', opt.temp_c),
				api.renderDdmGauge('vcc', opt.vcc_v)
			]),
			E('div', { 'class': 'zpon-bosa-strip' }, [
				E('span', {}, [_('Chip: '), E('strong', {}, opt.chip || 'GN28L97')]),
				E('span', {}, [_('I2C Bus: '), E('strong', {}, opt.i2c_bus !== undefined ? String(opt.i2c_bus) : '-')]),
				E('span', {}, [_('Partition: '), E('strong', {}, opt.calib_partition || '-')]),
				E('span', {}, [_('Calib Bytes: '), E('strong', {}, opt.calib_bytes !== undefined ? String(opt.calib_bytes) : '-')]),
				E('span', {}, [_('A2 Status: '), E('strong', {}, (opt.a2_status || '-') + (opt.a2_page ? ' (' + opt.a2_page + ')' : ''))]),
				E('span', {}, [_('APD LUT: '), E('strong', {}, opt.apd_lut_head || '-')])
			])
		]);
	},

	buildTelemetryGrid: function(st) {
		var drv = st.driver || {};
		var pond = st.pond || null;

		var rxLos = api.flagOn(drv.rx_los);
		var opsd = api.flagOn(drv.bosa_opsd);
		var txOn = api.flagOn(drv.tx_enabled);
		var pll = api.flagOn(drv.pll_locked);
		var cdr = api.flagOn(drv.cdr_locked);
		var dsSync = api.flagOn(drv.ds_synced);
		var micOk = api.flagOn(drv.omci_mic_verified);
		var keysOk = api.flagOn(drv.keys_derived);

		var omccHex = (pond && isFinite(Number(pond.omcc_version)))
			? ('0x' + Number(pond.omcc_version).toString(16))
			: '-';

		var physCard = E('section', { 'class': 'zpon-card' }, [
			E('div', { 'class': 'zpon-card-header' }, [
				E('h3', { 'class': 'zpon-card-title' }, _('Physical Layer & Security'))
			]),
			E('div', { 'class': 'zpon-signal-grid' }, [
				renderSignalCell('LOS', !rxLos, _('OK'), _('ALARM'), false),
				renderSignalCell('OPSD', opsd, _('ON'), _('OFF'), true),
				renderSignalCell('TX', txOn, _('ON'), _('OFF'), true),
				renderSignalCell('PLL', pll, _('LOCKED'), _('UNLOCKED'), false),
				renderSignalCell('CDR', cdr, _('LOCKED'), _('UNLOCKED'), true),
				renderSignalCell('SYNC', dsSync, _('LOCKED'), _('UNLOCKED'), true),
				renderSignalCell('KEYS', keysOk, _('OK'), _('PENDING'), true),
				renderSignalCell('MIC', micOk, _('VERIFIED'), _('PENDING'), true)
			]),
			E('div', { 'class': 'zpon-kv' }, [
				renderKvRow(_('SerDes Sequence'), drv.serdes_sequence),
				renderKvRow(_('Init Stage'), drv.init_stage),
				renderKvRow(_('PON Tag'), drv.pon_tag),
				renderKvRow(_('Enhanced Security'), formatEnhSecurity(pond)),
				renderKvRow(_('OMCI TX / IK Mode'),
					(drv.omci_tx_mode !== undefined ? drv.omci_tx_mode : '-') + ' / ' +
					(drv.omci_ik_mode !== undefined ? drv.omci_ik_mode : '-')),
				renderKvRow(_('OMCC Version'), omccHex)
			])
		]);

		var tcontGemVlan = pond
			? [pond.tcont_count || 0, pond.gem_port_count || 0, pond.vlan_rule_count || 0].join(' / ')
			: '-';

		var protoCard = E('section', { 'class': 'zpon-card' }, [
			E('div', { 'class': 'zpon-card-header' }, [
				E('h3', { 'class': 'zpon-card-title' }, _('Protocol & Reliability Counters'))
			]),
			E('div', { 'class': 'zpon-kv' }, [
				renderKvRow(_('PLOAM RX / TX'), api.fmtNum(drv.ploam_rx_cnt) + ' / ' + api.fmtNum(drv.ploam_tx_cnt)),
				renderKvRow(_('Last PLOAM ID'), drv.last_ploam_id),
				renderKvRow(_('OMCI RX / TX'), api.fmtNum(drv.omci_rx_cnt) + ' / ' + api.fmtNum(drv.omci_tx_cnt)),
				renderKvRow(_('UGEM OMCC TX'), api.fmtNum(drv.ugem_omcc_tx_pkts)),
				renderKvRow(_('Hardware IRQs'), api.fmtNum(drv.irq_cnt)),
				renderKvRow(_('Key Ctrl / Reports'), api.fmtNum(drv.key_ctrl_rx) + ' / ' + api.fmtNum(drv.key_report_tx)),
				renderKvRow(_('Deactivate / Disable-SN'), api.fmtNum(drv.deactivate_cnt) + ' / ' + api.fmtNum(drv.disable_sn_cnt)),
				renderKvRow(_('FIFO / O5 Recoveries'), api.fmtNum(drv.fifo_recoveries) + ' / ' + api.fmtNum(drv.o5_stall_recoveries)),
				renderKvRow(_('T-CONT / GEM / VLAN Rules'), tcontGemVlan),
				renderKvRow(_('OMCI Parse Errors'), pond ? api.fmtNum(pond.parse_errors) : '0')
			])
		]);

		return E('div', { 'class': 'zpon-grid-2' }, [physCard, protoCard]);
	},

	buildNetdevsCard: function(st) {
		var nets = st.netdevs || {};
		var baseName = (nets.pon && nets.pon.name) || uci.get('pon', 'main', 'device') || 'pon';
		var rows = [];

		if (nets.pon && nets.pon.present)
			rows.push({ role: _('PON Base'), data: nets.pon });
		if (Array.isArray(nets.vlans)) {
			nets.vlans.forEach(function(v) {
				rows.push({ role: _('VLAN Subif'), data: v });
			});
		}

		var wanMap = {};
		(this.wanIfaces || []).forEach(function(ifc) {
			var dev = String(ifc.device || '');
			var l3 = String(ifc.l3_device || '');
			if (dev)
				wanMap[dev] = ifc;
			if (l3)
				wanMap[l3] = ifc;
		});

		var tableNode = rows.length ? E('div', { 'class': 'zpon-table-wrap' }, [
			E('table', { 'class': 'zpon-table' }, [
				E('thead', {}, [
					E('tr', {}, [
						E('th', {}, _('Interface')),
						E('th', {}, _('Role')),
						E('th', {}, _('Link State')),
						E('th', {}, _('Carrier')),
						E('th', {}, _('RX Packets / Bytes')),
						E('th', {}, _('TX Packets / Bytes'))
					])
				]),
				E('tbody', {}, rows.map(function(item) {
					var nd = item.data;
					var up = nd.operstate === 'up' || nd.carrier === 1;
					var w = wanMap[nd.name];
					var roleLabel = item.role + (w && w.interface ? ' (' + w.interface + ')' : '');
					return E('tr', {}, [
						E('td', { 'class': 'zpon-mono' }, E('strong', {}, nd.name)),
						E('td', {}, roleLabel),
						E('td', {}, api.pill(up ? 'ok' : 'muted', String(nd.operstate || 'down').toUpperCase())),
						E('td', {}, api.pill(nd.carrier === 1 ? 'ok' : 'warn', nd.carrier === 1 ? _('UP') : _('NO CARRIER'))),
						E('td', { 'class': 'zpon-mono' }, api.fmtNum(nd.rx_packets) + ' / ' + api.fmtBytes(nd.rx_bytes)),
						E('td', { 'class': 'zpon-mono' }, api.fmtNum(nd.tx_packets) + ' / ' + api.fmtBytes(nd.tx_bytes))
					]);
				}))
			])
		]) : E('div', { 'class': 'zpon-empty' }, _('No active PON network interfaces detected.'));

		return E('section', { 'class': 'zpon-card' }, [
			E('div', { 'class': 'zpon-card-header' }, [
				E('div', {}, [
					E('h3', { 'class': 'zpon-card-title' }, _('PON Network Interfaces & VLAN Offload')),
					E('div', { 'class': 'zpon-card-sub' }, _('Hardware NPU WAN offload automatically attaches to any %s.<VID> interface').format(baseName))
				])
			]),
			tableNode,
			E('div', { 'class': 'zpon-hint' },
				_('Tip: In Network → Interfaces, you can bind WAN (PPPoE/DHCP) to %s.<VLAN_ID> with any VLAN ID (1–4094), or swap WAN/LAN freely across Ethernet and PON ports with hardware flow offloading enabled.').format(baseName))
		]);
	},

	buildFlowsCard: function(st) {
		var dp = st.datapath || {};
		var pond = st.pond || null;
		var flows = Array.isArray(dp.candidates) ? dp.candidates : [];
		var oltVlans = (pond && Array.isArray(pond.vlan_ids) && pond.vlan_ids.length)
			? pond.vlan_ids.join(', ')
			: '';

		var bodyNode = flows.length ? E('div', { 'class': 'zpon-table-wrap' }, [
			E('table', { 'class': 'zpon-table' }, [
				E('thead', {}, [
					E('tr', {}, [
						E('th', {}, _('Type')),
						E('th', {}, _('Alloc-ID')),
						E('th', {}, _('GEM-ID')),
						E('th', {}, _('UNI VID')),
						E('th', {}, _('ANI VID')),
						E('th', {}, _('Action')),
						E('th', {}, _('P-Bit Mask')),
						E('th', {}, _('Encryption'))
					])
				]),
				E('tbody', {}, flows.map(function(f) {
					var isMc = api.flagOn(f.multicast);
					var actStr = f.vlan_act_str ? String(f.vlan_act_str).toUpperCase() : 'PASS';
					return E('tr', {}, [
						E('td', {}, api.pill(isMc ? 'info' : 'ok', isMc ? _('Multicast') : _('Unicast'))),
						E('td', { 'class': 'zpon-mono' }, isMc ? '-' : String(f.alloc_id)),
						E('td', { 'class': 'zpon-mono' }, String(f.gem_id) + ' (0x' + Number(f.gem_id || 0).toString(16) + ')'),
						E('td', { 'class': 'zpon-mono' }, formatVid(f.uni_vid !== undefined ? f.uni_vid : f.vlan_id)),
						E('td', { 'class': 'zpon-mono' }, formatVid(f.ani_vid !== undefined ? f.ani_vid : f.vlan_id)),
						E('td', { 'class': 'zpon-mono' }, actStr),
						E('td', { 'class': 'zpon-mono' }, formatPbitMask(f.pbit_mask)),
						E('td', {}, api.pill(api.flagOn(f.aes_enable) ? 'ok' : 'muted', api.flagOn(f.aes_enable) ? _('AES-128') : _('Plain')))
					]);
				}))
			])
		]) : E('div', { 'class': 'zpon-empty' }, _('Waiting for OLT OMCI/OAM provisioning to push GEM/VLAN flows...'));

		return E('section', { 'class': 'zpon-card' }, [
			E('div', { 'class': 'zpon-card-header' }, [
				E('div', {}, [
					E('h3', { 'class': 'zpon-card-title' }, _('Provisioned XGEM / T-CONT / VLAN Flows')),
					E('div', { 'class': 'zpon-card-sub' }, _('Active OLT-pushed datapath mappings (%d entries)').format(flows.length))
				]),
				oltVlans ? api.pill('info', _('OLT VLANs: %s').format(oltVlans)) : ''
			]),
			bodyNode
		]);
	},

	buildL2BridgeCard: function(st) {
		var l2 = st.l2br;
		if (!l2 || !l2.supported)
			return '';
		var slots = Array.isArray(l2.slots) ? l2.slots : [];
		if (!slots.length && !api.flagOn(l2.ppu_armed))
			return '';

		var armed = api.flagOn(l2.ppu_armed);
		var fdbBadge = _('HW FDB: %d / %d').format(
			Number(l2.fdb_hw_programmed || 0),
			Number(l2.fdb_cache_used || 0)
		);

		var bodyNode = slots.length ? E('div', { 'class': 'zpon-table-wrap' }, [
			E('table', { 'class': 'zpon-table' }, [
				E('thead', {}, [
					E('tr', {}, [
						E('th', {}, _('Bridge')),
						E('th', {}, _('PON Port')),
						E('th', {}, _('LAN Trunk / Ports')),
						E('th', {}, _('UNI → ANI VLAN')),
						E('th', {}, _('GEM / USCH QID')),
						E('th', {}, _('HW FDB')),
						E('th', {}, _('HW GEM RX / TX'))
					])
				]),
				E('tbody', {}, slots.map(function(s) {
					var ponLabel = s.pon_ifname || '-';
					if (s.mcast_ifname)
						ponLabel += ' + ' + s.mcast_ifname;
					var uniStr = s.uni_vid ? String(s.uni_vid) : 'Untagged';
					var actUpper = String(s.vlan_act || 'pass').toUpperCase();
					var vlanLabel = uniStr + ' → ' + String(s.wire_vid || '-') +
						' (' + actUpper + ', P' + Number(s.pon_pcp || 0) + ')';
					var gemLabel = String(s.gem_id || 0) + ' / Q' + String(s.usch_qid || 0);
					var hwCnt = (Number(s.tx_mon_slot) >= 0 || Number(s.rx_mon_slot) >= 0)
						? (api.fmtNum(s.drsmt_rx_pkts) + ' (' + api.fmtBytes(s.drsmt_rx_bytes) + ') / ' +
						   api.fmtNum(s.ugem_tx_pkts) + ' (' + api.fmtBytes(s.ugem_tx_bytes) + ')')
						: (api.fmtNum(l2.pon_sta_rx_pkts) + ' / ' + api.fmtNum(l2.pon_sta_tx_pkts));
					return E('tr', {}, [
						E('td', { 'class': 'zpon-mono' }, E('strong', {}, s.bridge || '-')),
						E('td', { 'class': 'zpon-mono' }, ponLabel),
						E('td', { 'class': 'zpon-mono' }, s.lan_ports || '-'),
						E('td', { 'class': 'zpon-mono' }, vlanLabel),
						E('td', { 'class': 'zpon-mono' }, gemLabel),
						E('td', { 'class': 'zpon-mono' }, String(s.fdb_hw_active || 0) + ' / ' + String(s.fdb_learned || 0)),
						E('td', { 'class': 'zpon-mono' }, hwCnt)
					]);
				}))
			])
		]) : E('div', { 'class': 'zpon-empty' }, _('No pure-L2 optical bridge active.'));

		return E('section', { 'class': 'zpon-card' }, [
			E('div', { 'class': 'zpon-card-header' }, [
				E('div', {}, [
					E('h3', { 'class': 'zpon-card-title' }, _('Optical L2 Bridge Hardware Offload (D-13)')),
					E('div', { 'class': 'zpon-card-sub' }, _('Zero-CPU PPU wire-speed bridging for PPPoE, IPv4, IPv6, IPTV & VLAN trunks'))
				]),
				E('div', { 'class': 'zpon-hero-meta' }, [
					api.pill(armed ? 'ok' : 'warn', armed ? _('PPU Armed') : _('Standby')),
					api.pill('info', fdbBadge)
				])
			]),
			bodyNode
		]);
	},

	buildDashboard: function() {
		var st = this.statusData || {};
		return [
			this.buildHeroCard(st),
			this.buildOpticalCard(st),
			this.buildTelemetryGrid(st),
			this.buildL2BridgeCard(st),
			this.buildNetdevsCard(st),
			this.buildFlowsCard(st)
		];
	},

	render: function(res) {
		var self = this;
		var pair = (res && res[0]) || [{}, []];
		this.statusData = pair[0] || {};
		this.wanIfaces = Array.isArray(pair[1]) ? pair[1] : [];

		this.rootEl = E('div', { 'class': 'zpon-root' }, this.buildDashboard());

		poll.add(function() {
			if (!self.autoPoll)
				return Promise.resolve();
			return self.refreshView();
		}, 5);

		return this.rootEl;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
