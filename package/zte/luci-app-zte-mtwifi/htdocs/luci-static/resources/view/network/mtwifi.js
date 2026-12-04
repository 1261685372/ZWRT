'use strict';
'require view';
'require dom';
'require form';
'require uci';
'require fs';
'require rpc';
'require poll';
'require ui';
'require tools.widgets as widgets';

const callHostHints = rpc.declare({
	object: 'luci-rpc',
	method: 'getHostHints',
	expect: { '': {} }
});

const ENC_LABELS = {
	'none': _('No Encryption'),
	'psk2': _('WPA2-PSK (CCMP)'),
	'sae-mixed': _('WPA2-PSK/WPA3-SAE Mixed'),
	'sae': _('WPA3-SAE (CCMP)'),
	'psk-mixed': _('WPA-PSK/WPA2-PSK Mixed'),
	'owe': _('OWE')
};

const CHANNELS_2G = [
	['auto', _('auto')],
	['1', '1 (2412 MHz)'], ['2', '2 (2417 MHz)'], ['3', '3 (2422 MHz)'],
	['4', '4 (2427 MHz)'], ['5', '5 (2432 MHz)'], ['6', '6 (2437 MHz)'],
	['7', '7 (2442 MHz)'], ['8', '8 (2447 MHz)'], ['9', '9 (2452 MHz)'],
	['10', '10 (2457 MHz)'], ['11', '11 (2462 MHz)'],
	['12', '12 (2467 MHz)'], ['13', '13 (2472 MHz)']
];

const CHANNELS_5G = [
	['auto', _('auto')],
	['36', '36 (5180 MHz)'], ['40', '40 (5200 MHz)'],
	['44', '44 (5220 MHz)'], ['48', '48 (5240 MHz)'],
	['52', '52 (5260 MHz, DFS)'], ['56', '56 (5280 MHz, DFS)'],
	['60', '60 (5300 MHz, DFS)'], ['64', '64 (5320 MHz, DFS)'],
	['100', '100 (5500 MHz, DFS)'], ['104', '104 (5520 MHz, DFS)'],
	['108', '108 (5540 MHz, DFS)'], ['112', '112 (5560 MHz, DFS)'],
	['116', '116 (5580 MHz, DFS)'], ['120', '120 (5600 MHz, DFS)'],
	['124', '124 (5620 MHz, DFS)'], ['128', '128 (5640 MHz, DFS)'],
	['132', '132 (5660 MHz, DFS)'], ['136', '136 (5680 MHz, DFS)'],
	['140', '140 (5700 MHz, DFS)'], ['144', '144 (5720 MHz, DFS)'],
	['149', '149 (5745 MHz)'], ['153', '153 (5765 MHz)'],
	['157', '157 (5785 MHz)'], ['161', '161 (5805 MHz)'],
	['165', '165 (5825 MHz)']
];

const HTMODES_2G = [
	['HE40', 'AX / 40 MHz (HE40)'],
	['HE20', 'AX / 20 MHz (HE20)'],
	['HT40', 'N / 40 MHz (HT40)'],
	['HT20', 'N / 20 MHz (HT20)'],
	['NOHT', 'Legacy / 20 MHz (NOHT)']
];

const HTMODES_5G = [
	['HE160', 'AX / 160 MHz (HE160)'],
	['HE80', 'AX / 80 MHz (HE80)'],
	['HE40', 'AX / 40 MHz (HE40)'],
	['HE20', 'AX / 20 MHz (HE20)'],
	['VHT160', 'AC / 160 MHz (VHT160)'],
	['VHT80', 'AC / 80 MHz (VHT80)'],
	['VHT40', 'AC / 40 MHz (VHT40)'],
	['VHT20', 'AC / 20 MHz (VHT20)'],
	['HT40', 'N / 40 MHz (HT40)'],
	['HT20', 'N / 20 MHz (HT20)']
];

const COUNTRIES = [
	['CN', 'CN - China'],
	['US', 'US - United States'],
	['JP', 'JP - Japan'],
	['DE', 'DE - Germany / EU'],
	['GB', 'GB - United Kingdom'],
	['TW', 'TW - Taiwan'],
	['HK', 'HK - Hong Kong'],
	['SG', 'SG - Singapore'],
	['AU', 'AU - Australia'],
	['00', '00 - World']
];

function fetchMtwifiInfo() {
	return fs.exec('/usr/sbin/zte-mtwifi-info').then(function(res) {
		if (res && res.code === 0 && res.stdout) {
			try {
				return JSON.parse(res.stdout);
			} catch (e) {}
		}
		return { driver_loaded: false, woe: { active: false, offloaded_stas: 0 }, interfaces: [], stations: [] };
	}).catch(function() {
		return { driver_loaded: false, woe: { active: false, offloaded_stas: 0 }, interfaces: [], stations: [] };
	});
}

function fmtDuration(sec) {
	sec = Number(sec) || 0;
	const h = Math.floor(sec / 3600);
	const m = Math.floor((sec % 3600) / 60);
	const s = sec % 60;
	if (h > 0) return '%dh %dm %ds'.format(h, m, s);
	if (m > 0) return '%dm %ds'.format(m, s);
	return '%ds'.format(s);
}

function fmtRate(mode, bw, nss, mcs, mbps) {
	if (!mbps || mbps <= 0) return '-';
	const nssStr = (mode === 'HE' || mode === 'VHT') ? '%dx%d '.format(nss, nss) : '';
	return '%s Mbit/s (%s %dMHz %sMCS %d)'.format(
		Number(mbps).toFixed(1), mode || '?', bw || 20, nssStr, mcs || 0
	);
}

function getDeviceBand(sec) {
	const b = uci.get('wireless', sec, 'band');
	if (b === '2g' || b === '5g') return b;
	return /1|5g/i.test(sec) ? '5g' : '2g';
}

function computeVifMap() {
	const map = {};
	const counters = {};
	const devs = uci.sections('wireless', 'wifi-device').filter(d => d.type === 'mtwifi');
	const bandByDev = {};

	devs.forEach(d => {
		bandByDev[d['.name']] = getDeviceBand(d['.name']);
		counters[d['.name']] = 0;
	});

	uci.sections('wireless', 'wifi-iface').forEach(vif => {
		const dev = vif.device;
		if (!bandByDev[dev]) return;
		if ((vif.mode || 'ap') !== 'ap') return;
		if (vif.disabled === '1') {
			map[vif['.name']] = '-';
			return;
		}
		const idx = counters[dev]++;
		if (idx < 4) {
			map[vif['.name']] = (bandByDev[dev] === '5g' ? 'rax' : 'ra') + idx;
		} else {
			map[vif['.name']] = '-';
		}
	});
	return map;
}

function renderOverviewRows(info) {
	const devs = uci.sections('wireless', 'wifi-device').filter(d => d.type === 'mtwifi');
	const ifaces = info.interfaces || [];
	const rows = [];

	devs.forEach(d => {
		const sid = d['.name'];
		const band = getDeviceBand(sid);
		const prefix = band === '5g' ? 'rax' : 'ra';
		const bandIfs = ifaces.filter(x => x.ifname.startsWith(prefix) && (prefix === 'rax' || !x.ifname.startsWith('rax')));
		const upIf = bandIfs.find(x => x.up);
		const disabled = d.disabled === '1';

		let stateEl;
		if (disabled) {
			stateEl = E('span', { 'class': 'ifacebadge' }, _('Disabled'));
		} else if (upIf) {
			stateEl = E('span', { 'class': 'ifacebadge', 'style': 'color:#2e7d32;font-weight:600' }, _('Up'));
		} else {
			stateEl = E('span', { 'class': 'ifacebadge', 'style': 'color:#b26a00' }, _('Down'));
		}

		const chText = upIf && upIf.channel > 0
			? '%d (%d MHz)'.format(upIf.channel, upIf.freq_mhz)
			: (d.channel || 'auto');

		const pwrText = upIf && upIf.txpower_dbm > 0
			? '%s%% (%d dBm)'.format(d.txpower || '100', upIf.txpower_dbm)
			: '%s%%'.format(d.txpower || '100');

		const activeIfs = bandIfs.filter(x => x.up).map(x => x.ifname).join(', ') || '-';
		const bssidText = upIf && upIf.bssid ? upIf.bssid.toUpperCase() : '-';

		rows.push(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td' }, [
				E('strong', {}, sid),
				E('br'),
				E('small', {}, band === '5g' ? 'MT7916 · 5 GHz (AX)' : 'MT7916 · 2.4 GHz (AX)')
			]),
			E('td', { 'class': 'td' }, stateEl),
			E('td', { 'class': 'td' }, chText),
			E('td', { 'class': 'td' }, d.htmode || (band === '5g' ? 'HE160' : 'HE40')),
			E('td', { 'class': 'td' }, pwrText),
			E('td', { 'class': 'td' }, [activeIfs, E('br'), E('small', {}, bssidText)])
		]));
	});

	if (!rows.length) {
		rows.push(E('tr', { 'class': 'tr placeholder' }, [
			E('td', { 'class': 'td', 'colspan': '6' },
				info.driver_loaded
					? _('No mtwifi radio configured yet. Click "Detect Radios" to initialize radio0 / radio1.')
					: _('mt_wifi kernel module is not loaded on this device.'))
		]));
	}
	return rows;
}

function renderStationRows(info, hostHints) {
	const stas = info.stations || [];
	if (!stas.length) {
		return [E('tr', { 'class': 'tr placeholder' }, [
			E('td', { 'class': 'td', 'colspan': '6' }, _('No associated clients'))
		])];
	}

	return stas.map(sta => {
		const mac = (sta.mac || '').toUpperCase();
		const hint = hostHints[mac] || hostHints[mac.toLowerCase()] || {};
		const ips = []
			.concat(hint.ipaddrs || [])
			.concat(hint.ip6addrs || []);
		const hostLabel = hint.name
			? (ips.length ? '%s (%s)'.format(hint.name, ips[0]) : hint.name)
			: (ips.length ? ips[0] : '-');

		const rssi = sta.rssi ? '%d dBm'.format(sta.rssi) : '-';

		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td' }, [
				E('span', { 'class': 'ifacebadge' }, sta.ifname || '-'),
				' ',
				E('small', {}, sta.band === '5g' ? '5G' : '2.4G')
			]),
			E('td', { 'class': 'td' }, E('code', {}, mac)),
			E('td', { 'class': 'td' }, hostLabel),
			E('td', { 'class': 'td' }, rssi),
			E('td', { 'class': 'td' }, [
				E('div', {}, 'TX: ' + fmtRate(sta.tx_mode, sta.tx_bw, sta.tx_nss, sta.tx_mcs, sta.tx_mbps)),
				E('div', {}, 'RX: ' + fmtRate(sta.rx_mode, sta.rx_bw, sta.rx_nss, sta.rx_mcs, sta.rx_mbps))
			]),
			E('td', { 'class': 'td' }, fmtDuration(sta.connected_time))
		]);
	});
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('wireless'),
			fetchMtwifiInfo(),
			callHostHints().catch(() => ({}))
		]);
	},

	render: function(data) {
		const info = data[1];
		const hostHints = data[2] || {};
		const mtwifiDevs = uci.sections('wireless', 'wifi-device').filter(d => d.type === 'mtwifi');
		const mtwifiDevNames = mtwifiDevs.map(d => d['.name']);
		const mtwifiDevSet = new Set(mtwifiDevNames);
		const vifMap = computeVifMap();

		/* ---- Top Wireless Overview Table (matching standard OpenWrt UX) ---- */
		const overviewTbody = E('tbody', {}, renderOverviewRows(info));
		const woeBadge = E('span', { 'class': 'ifacebadge', 'style': 'margin-left:8px' },
			info.woe && info.woe.active
				? _('NPU WOE Offload: Active (%d STA)').format(info.woe.offloaded_stas || 0)
				: _('NPU WOE Offload: Standby'));

		const handleRestart = function(ev) {
			ev.target.disabled = true;
			ui.showModal(_('Restarting Wireless'), [
				E('p', { 'class': 'spinning' }, _('Applying MT7916 DBDC profiles and restarting wireless interfaces...'))
			]);
			return fs.exec('/usr/sbin/zte-mtwifi-dat', ['reload']).then(function() {
				return fetchMtwifiInfo();
			}).then(function(newInfo) {
				dom.content(overviewTbody, renderOverviewRows(newInfo));
				ui.hideModal();
				ui.addNotification(null, E('p', _('MTK wireless reloaded.')), 'info');
			}).catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', _('Reload failed: %s').format(err.message || err)), 'danger');
			}).finally(function() {
				ev.target.disabled = false;
			});
		};

		const handleDetect = function(ev) {
			ev.target.disabled = true;
			return fs.exec('/usr/sbin/zte-mtwifi-dat', ['detect']).then(function() {
				window.location.reload();
			}).catch(function(err) {
				ui.addNotification(null, E('p', _('Detect failed: %s').format(err.message || err)), 'danger');
				ev.target.disabled = false;
			});
		};

		const actionButtons = [
			E('button', { 'class': 'btn cbi-button cbi-button-apply', 'click': handleRestart }, _('Restart Wireless'))
		];
		if (!mtwifiDevs.length && info.driver_loaded) {
			actionButtons.unshift(E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'style': 'margin-right:8px',
				'click': handleDetect
			}, _('Detect Radios')));
		}

		const overviewSection = E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px' }, [
				E('div', {}, [
					E('h3', { 'style': 'display:inline;margin:0' }, _('Wireless Overview')),
					woeBadge
				]),
				E('div', {}, actionButtons)
			]),
			E('table', { 'class': 'table cbi-section-table' }, [
				E('thead', {}, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, _('Radio')),
						E('th', { 'class': 'th' }, _('Status')),
						E('th', { 'class': 'th' }, _('Channel')),
						E('th', { 'class': 'th' }, _('Mode / Width')),
						E('th', { 'class': 'th' }, _('TX Power')),
						E('th', { 'class': 'th' }, _('Interfaces / BSSID'))
					])
				]),
				overviewTbody
			])
		]);

		/* ---- Standard LuCI UCI Form ('wireless', aligned with mt76) ---- */
		const m = new form.Map('wireless', _('Wireless (MTK)'),
			_('Configure MediaTek MT7916 DBDC radios and SSIDs using the unified OpenWrt wireless configuration (/etc/config/wireless).'));

		/* Section 1: Radio Configuration (wifi-device) */
		let s = m.section(form.GridSection, 'wifi-device', _('Radios'));
		s.addremove = false;
		s.anonymous = false;
		s.nodescriptions = true;
		s.modaltitle = function(sid) {
			return _('Radio Configuration: %s').format(sid);
		};
		s.filter = function(sid) {
			return uci.get('wireless', sid, 'type') === 'mtwifi';
		};

		s.tab('general', _('General Setup'));
		s.tab('advanced', _('Advanced Settings'));

		let o = s.taboption('general', form.Flag, 'disabled', _('Disable Radio'));
		o.rmempty = false;
		o.default = '0';

		o = s.taboption('general', form.ListValue, 'band', _('Band'));
		o.value('2g', '2.4 GHz');
		o.value('5g', '5 GHz');
		o.readonly = true;

		/* Separate per-band channel & htmode lists mapped to the same UCI keys */
		o = s.taboption('general', form.ListValue, '_htmode_2g', _('Operating Mode / Width'));
		o.ucioption = 'htmode';
		o.depends('band', '2g');
		HTMODES_2G.forEach(p => o.value(p[0], p[1]));
		o.default = 'HE40';
		o.rmempty = false;
		o.modalonly = true;
		o.remove = function() {};

		o = s.taboption('general', form.ListValue, '_htmode_5g', _('Operating Mode / Width'));
		o.ucioption = 'htmode';
		o.depends('band', '5g');
		HTMODES_5G.forEach(p => o.value(p[0], p[1]));
		o.default = 'HE160';
		o.rmempty = false;
		o.modalonly = true;
		o.remove = function() {};

		o = s.taboption('general', form.DummyValue, '_htmode_disp', _('Width'));
		o.modalonly = false;
		o.textvalue = function(sid) {
			return uci.get('wireless', sid, 'htmode') || (getDeviceBand(sid) === '5g' ? 'HE160' : 'HE40');
		};

		o = s.taboption('general', form.ListValue, '_channel_2g', _('Channel'));
		o.ucioption = 'channel';
		o.depends('band', '2g');
		CHANNELS_2G.forEach(p => o.value(p[0], p[1]));
		o.default = 'auto';
		o.rmempty = false;
		o.modalonly = true;
		o.remove = function() {};

		o = s.taboption('general', form.ListValue, '_channel_5g', _('Channel'));
		o.ucioption = 'channel';
		o.depends('band', '5g');
		CHANNELS_5G.forEach(p => o.value(p[0], p[1]));
		o.default = 'auto';
		o.rmempty = false;
		o.modalonly = true;
		o.remove = function() {};

		o = s.taboption('general', form.DummyValue, '_channel_disp', _('Channel'));
		o.modalonly = false;
		o.textvalue = function(sid) {
			return uci.get('wireless', sid, 'channel') || 'auto';
		};

		o = s.taboption('general', form.ListValue, 'country', _('Country Code'));
		COUNTRIES.forEach(p => o.value(p[0], p[1]));
		o.default = 'CN';
		o.rmempty = false;

		o = s.taboption('general', form.ListValue, 'txpower', _('Transmit Power'));
		o.value('100', '100% (' + _('Maximum') + ')');
		o.value('75', '75%');
		o.value('50', '50%');
		o.value('25', '25%');
		o.value('10', '10%');
		o.default = '100';
		o.rmempty = false;

		o = s.taboption('advanced', form.Flag, 'txbf', _('TX Beamforming'));
		o.default = '1';
		o.modalonly = true;

		o = s.taboption('advanced', form.Flag, 'mu_mimo', _('MU-MIMO / DL OFDMA'));
		o.default = '1';
		o.modalonly = true;

		o = s.taboption('advanced', form.Flag, 'twt', _('Target Wake Time (802.11ax TWT)'));
		o.default = '1';
		o.modalonly = true;

		o = s.taboption('advanced', form.Flag, 'dfs', _('DFS / 802.11h'));
		o.depends('band', '5g');
		o.default = '1';
		o.modalonly = true;

		o = s.taboption('advanced', form.Flag, 'noscan', _('Force 40 MHz mode'),
			_('Disable 20/40 MHz BSS coexistence fallback on 2.4 GHz.'));
		o.depends('band', '2g');
		o.default = '1';
		o.modalonly = true;

		/* Section 2: Wireless Networks / SSIDs (wifi-iface) */
		let s2 = m.section(form.GridSection, 'wifi-iface', _('Wireless Networks'));
		s2.addremove = mtwifiDevs.length > 0;
		s2.anonymous = true;
		s2.nodescriptions = true;
		s2.addbtntitle = _('Add SSID');
		s2.modaltitle = function(sid) {
			const ssid = uci.get('wireless', sid, 'ssid');
			return ssid ? _('Interface Configuration: %s').format(ssid) : _('New Wireless Network');
		};
		s2.filter = function(sid) {
			return mtwifiDevSet.has(uci.get('wireless', sid, 'device'));
		};
		s2.handleAdd = function(ev) {
			const sid = uci.add('wireless', 'wifi-iface');
			const defDev = mtwifiDevNames[0] || 'radio0';
			uci.set('wireless', sid, 'device', defDev);
			uci.set('wireless', sid, 'mode', 'ap');
			uci.set('wireless', sid, 'network', 'lan');
			uci.set('wireless', sid, 'ssid', 'ImmortalWrt');
			uci.set('wireless', sid, 'encryption', 'psk2');
			uci.set('wireless', sid, 'wmm', '1');
			uci.set('wireless', sid, 'disabled', '0');
			this.map.addedSection = sid;
			return this.renderMoreOptionsModal(sid);
		};

		s2.tab('general', _('General Setup'));
		s2.tab('security', _('Wireless Security'));
		s2.tab('advanced', _('Advanced Settings'));

		o = s2.taboption('general', form.ListValue, 'device', _('Radio'));
		mtwifiDevs.forEach(d => {
			const band = getDeviceBand(d['.name']);
			o.value(d['.name'], '%s (%s)'.format(d['.name'], band === '5g' ? '5 GHz' : '2.4 GHz'));
		});
		o.rmempty = false;

		o = s2.taboption('general', form.DummyValue, '_ifname', _('Interface'));
		o.modalonly = false;
		o.textvalue = function(sid) {
			return vifMap[sid] || '-';
		};

		o = s2.taboption('general', form.ListValue, 'mode', _('Mode'));
		o.value('ap', _('Access Point'));
		o.default = 'ap';
		o.modalonly = true;
		o.rmempty = false;

		o = s2.taboption('general', form.Value, 'ssid', _('ESSID'));
		o.datatype = 'maxlength(32)';
		o.rmempty = false;

		o = s2.taboption('general', widgets.NetworkSelect, 'network', _('Network'),
			_('Choose the network interface (bridge) to attach this wireless network to.'));
		o.rmempty = false;
		o.default = 'lan';

		o = s2.taboption('general', form.Flag, 'hidden', _('Hide ESSID'));
		o.default = '0';
		o.modalonly = true;

		o = s2.taboption('general', form.Flag, 'disabled', _('Disable'));
		o.default = '0';
		o.rmempty = false;

		o = s2.taboption('security', form.ListValue, 'encryption', _('Encryption'));
		Object.keys(ENC_LABELS).forEach(k => o.value(k, ENC_LABELS[k]));
		o.default = 'psk2';
		o.rmempty = false;
		o.textvalue = function(sid) {
			const v = uci.get('wireless', sid, 'encryption') || 'none';
			return ENC_LABELS[v] || v;
		};

		o = s2.taboption('security', form.Value, 'key', _('Key'));
		o.depends('encryption', 'psk2');
		o.depends('encryption', 'sae-mixed');
		o.depends('encryption', 'sae');
		o.depends('encryption', 'psk-mixed');
		o.datatype = 'wpakey';
		o.password = true;
		o.rmempty = true;
		o.modalonly = true;

		o = s2.taboption('security', form.ListValue, 'ieee80211w', _('802.11w Management Frame Protection'));
		o.depends('encryption', 'psk2');
		o.depends('encryption', 'sae-mixed');
		o.value('0', _('Disabled'));
		o.value('1', _('Optional'));
		o.value('2', _('Required'));
		o.default = '0';
		o.modalonly = true;

		o = s2.taboption('advanced', form.Flag, 'isolate', _('Isolate Clients'),
			_('Prevents client-to-client communication on this SSID (also enables ZTE NPU D-17a hardware isolation).'));
		o.default = '0';
		o.modalonly = true;

		o = s2.taboption('advanced', form.Flag, 'wmm', _('WMM Mode'));
		o.default = '1';
		o.modalonly = true;

		o = s2.taboption('advanced', form.Flag, 'ieee80211r', _('802.11r Fast Transition'));
		o.default = '0';
		o.modalonly = true;

		o = s2.taboption('advanced', form.Flag, 'ieee80211k', _('802.11k Radio Resource Management'));
		o.default = '0';
		o.modalonly = true;

		o = s2.taboption('advanced', form.Flag, 'multicast_to_unicast', _('Multicast to Unicast'),
			_('Convert multicast frames to unicast on this bridge port (syncs with ZTE NPU D-17c).'));
		o.default = '0';
		o.modalonly = true;

		o = s2.taboption('advanced', form.Value, 'maxassoc', _('Maximum Associated Clients'));
		o.datatype = 'range(0,128)';
		o.placeholder = '0 (' + _('Unlimited') + ')';
		o.modalonly = true;

		/* ---- Bottom Associated Stations Table (matching standard OpenWrt UX) ---- */
		const staTbody = E('tbody', {}, renderStationRows(info, hostHints));
		const staSection = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Associated Stations')),
			E('table', { 'class': 'table cbi-section-table' }, [
				E('thead', {}, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, _('Interface')),
						E('th', { 'class': 'th' }, _('MAC Address')),
						E('th', { 'class': 'th' }, _('Host')),
						E('th', { 'class': 'th' }, _('Signal')),
						E('th', { 'class': 'th' }, _('TX / RX Rate')),
						E('th', { 'class': 'th' }, _('Connected'))
					])
				]),
				staTbody
			])
		]);

		poll.add(function() {
			return Promise.all([
				fetchMtwifiInfo(),
				callHostHints().catch(() => ({}))
			]).then(function(res) {
				const liveInfo = res[0];
				const liveHints = res[1] || {};
				dom.content(overviewTbody, renderOverviewRows(liveInfo));
				dom.content(staTbody, renderStationRows(liveInfo, liveHints));
				woeBadge.textContent = liveInfo.woe && liveInfo.woe.active
					? _('NPU WOE Offload: Active (%d STA)').format(liveInfo.woe.offloaded_stas || 0)
					: _('NPU WOE Offload: Standby');
			});
		}, 5);

		return m.render().then(function(mapEl) {
			return E('div', {}, [
				overviewSection,
				mapEl,
				staSection
			]);
		});
	}
});
