// SPDX-License-Identifier: GPL-2.0-only
/*
 * zte-mtwifi-info - Lightweight JSON status & station query tool for
 * MediaTek mt_wifi 7.6.7.3 (MT7916 DBDC) on ZTE ZX279133 / ZX279132.
 *
 * Uses standard Linux WEXT ioctls (SIOCGIWESSID, SIOCGIWFREQ, SIOCGIWTXPOW,
 * SIOCGIWRATE) and mt_wifi RTPRIV_IOCTL_GET_MAC_TABLE_STRUCT (0x8BFF) with
 * the exact RT_802_11_MAC_ENTRY_FIX ABI patched by zte-mt7916-mtwifi.
 */

#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <net/if.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <unistd.h>

#define SIOCGIWFREQ               0x8B05
#define SIOCGIWESSID              0x8B1B
#define SIOCGIWRATE               0x8B21
#define SIOCGIWTXPOW              0x8B27
#define SIOCIWFIRSTPRIV           0x8BE0
#define RTPRIV_IOCTL_MAC_TAB_FIX  (SIOCIWFIRSTPRIV + 0x1F)

#define MT_MAC_BUF_SIZE           65536
#define MAX_VIFS                  32

struct wext_param {
	int32_t value;
	uint8_t fixed;
	uint8_t disabled;
	uint16_t flags;
};

struct wext_point {
	void *pointer;
	uint16_t length;
	uint16_t flags;
};

struct wext_freq {
	int32_t m;
	int16_t e;
	uint8_t i;
	uint8_t flags;
};

struct wext_req {
	char name[IFNAMSIZ];
	union {
		struct wext_point essid;
		struct wext_point data;
		struct wext_freq freq;
		struct wext_param bitrate;
		struct wext_param txpower;
		char pad[32];
	} u;
};

/* Exact bitfield ABI matching mt_wifi patches 006 + 008 + 009 */
typedef union {
	struct {
		uint16_t MCS:6;
		uint16_t ldpc:1;
		uint16_t BW:2;
		uint16_t ShortGI:2;
		uint16_t STBC:1;
		uint16_t eTxBF:1;
		uint16_t iTxBF:1;
		uint16_t MODE:4;
	} field;
	uint32_t word;
} mt_ht_setting_t;

typedef struct {
	uint8_t ApIdx;
	uint8_t Addr[6];
	uint16_t Aid;
	uint8_t Psm;
	uint8_t MimoPs;
	int8_t AvgRssi0;
	int8_t AvgRssi1;
	int8_t AvgRssi2;
	int8_t AvgRssi3;
	uint32_t ConnectedTime;
	mt_ht_setting_t TxRate;
	mt_ht_setting_t LastRxRate;
	int16_t StreamSnr[3];
	int16_t SoundingRespSnr[3];
	uint32_t EncryMode;
	uint32_t AuthMode;
} mt_mac_entry_t;

typedef struct {
	unsigned long Num;
	mt_mac_entry_t Entry[];
} mt_mac_table_t;

static void json_print_str(const char *s)
{
	putchar('"');
	for (; s && *s; s++) {
		unsigned char c = (unsigned char)*s;
		switch (c) {
		case '"':  fputs("\\\"", stdout); break;
		case '\\': fputs("\\\\", stdout); break;
		case '\b': fputs("\\b", stdout); break;
		case '\f': fputs("\\f", stdout); break;
		case '\n': fputs("\\n", stdout); break;
		case '\r': fputs("\\r", stdout); break;
		case '\t': fputs("\\t", stdout); break;
		default:
			if (c < 0x20)
				printf("\\u%04x", c);
			else
				putchar(c);
			break;
		}
	}
	putchar('"');
}

static int read_sys_str(const char *path, char *buf, size_t sz)
{
	FILE *fp = fopen(path, "r");
	if (!fp)
		return -1;
	if (!fgets(buf, (int)sz, fp)) {
		fclose(fp);
		return -1;
	}
	fclose(fp);
	buf[strcspn(buf, "\r\n")] = '\0';
	return 0;
}

static uint64_t read_sys_u64(const char *path)
{
	char buf[64];
	if (read_sys_str(path, buf, sizeof(buf)) != 0)
		return 0;
	return strtoull(buf, NULL, 10);
}

static int freq_to_channel(int mhz)
{
	if (mhz == 2484)
		return 14;
	if (mhz >= 2412 && mhz <= 2472)
		return (mhz - 2407) / 5;
	if (mhz >= 5180 && mhz <= 5885)
		return (mhz - 5000) / 5;
	return 0;
}

static int channel_to_freq(int ch, int is_5g)
{
	if (ch <= 0)
		return 0;
	if (!is_5g) {
		if (ch == 14)
			return 2484;
		if (ch >= 1 && ch <= 13)
			return 2407 + ch * 5;
	} else {
		if (ch >= 36 && ch <= 177)
			return 5000 + ch * 5;
	}
	return 0;
}

static const char *phy_mode_name(uint16_t mode)
{
	switch (mode) {
	case 0:  return "CCK";
	case 1:  return "OFDM";
	case 2:
	case 3:  return "HT";
	case 4:  return "VHT";
	case 8:
	case 9:
	case 10:
	case 11: return "HE";
	default: return "UNKNOWN";
	}
}

static int bw_mhz(uint16_t bw)
{
	switch (bw) {
	case 0: return 20;
	case 1: return 40;
	case 2: return 80;
	case 3: return 160;
	default: return 20;
	}
}

/* Estimate physical link rate in 0.1 Mbps units (returned as double Mbps). */
static double estimate_rate_mbps(mt_ht_setting_t r, int *out_mcs, int *out_nss)
{
	static const double cck_rates[4] = { 1.0, 2.0, 5.5, 11.0 };
	static const double ofdm_rates[8] = { 6.0, 9.0, 12.0, 18.0, 24.0, 36.0, 48.0, 54.0 };
	/* Base 1-SS 20 MHz 0.8us GI rates for HE MCS 0..11 */
	static const double he20_gi08[12] = {
		8.6, 17.2, 25.8, 34.4, 51.6, 68.8, 77.4, 86.0,
		103.2, 114.7, 129.0, 143.4
	};
	/* Base 1-SS 20 MHz 0.8us GI (LGI) rates for HT/VHT MCS 0..9 */
	static const double vht20_lgi[10] = {
		6.5, 13.0, 19.5, 26.0, 39.0, 52.0, 58.5, 65.0, 78.0, 86.7
	};

	uint16_t mode = r.field.MODE;
	uint16_t bw = r.field.BW;
	uint16_t gi = r.field.ShortGI;
	int mcs = r.field.MCS;
	int nss = 1;

	if (mode == 0) {
		*out_mcs = mcs & 3;
		*out_nss = 1;
		return cck_rates[mcs & 3];
	}
	if (mode == 1) {
		*out_mcs = mcs & 7;
		*out_nss = 1;
		return ofdm_rates[mcs & 7];
	}
	if (mode == 2 || mode == 3) {
		nss = (mcs / 8) + 1;
		if (nss < 1) nss = 1;
		if (nss > 4) nss = 4;
		int idx = mcs % 8;
		double scale = (bw == 1) ? 2.077 : 1.0;
		double giscale = (gi ? 1.111 : 1.0);
		*out_mcs = mcs;
		*out_nss = nss;
		return vht20_lgi[idx] * nss * scale * giscale;
	}
	if (mode == 4) {
		nss = ((mcs >> 4) & 3) + 1;
		int idx = mcs & 0xf;
		if (idx > 9) idx = 9;
		double bwscale = 1.0;
		if (bw == 1) bwscale = 2.077;
		else if (bw == 2) bwscale = 4.50;
		else if (bw == 3) bwscale = 9.00;
		double giscale = (gi ? 1.111 : 1.0);
		*out_mcs = idx;
		*out_nss = nss;
		return vht20_lgi[idx] * nss * bwscale * giscale;
	}
	if (mode >= 8 && mode <= 11) {
		nss = ((mcs >> 4) & 3) + 1;
		int idx = mcs & 0xf;
		if (idx > 11) idx = 11;
		double bwscale = 1.0;
		if (bw == 1) bwscale = 2.0;
		else if (bw == 2) bwscale = 4.186;
		else if (bw == 3) bwscale = 8.372;
		double giscale = 1.0;
		if (gi == 1) giscale = 0.944;
		else if (gi >= 2) giscale = 0.850;
		*out_mcs = idx;
		*out_nss = nss;
		return he20_gi08[idx] * nss * bwscale * giscale;
	}

	*out_mcs = mcs;
	*out_nss = 1;
	return 0.0;
}

static int best_rssi(const mt_mac_entry_t *e)
{
	int vals[4] = { e->AvgRssi0, e->AvgRssi1, e->AvgRssi2, e->AvgRssi3 };
	int best = -127;
	int found = 0;

	for (int i = 0; i < 4; i++) {
		if (vals[i] < 0 && vals[i] > -120) {
			if (!found || vals[i] > best) {
				best = vals[i];
				found = 1;
			}
		}
	}
	return found ? best : 0;
}

static int is_mtwifi_ifname(const char *name)
{
	const char *p;
	if (strncmp(name, "rax", 3) == 0)
		p = name + 3;
	else if (strncmp(name, "ra", 2) == 0)
		p = name + 2;
	else
		return 0;

	if (!*p)
		return 0;
	for (; *p; p++) {
		if (!isdigit((unsigned char)*p))
			return 0;
	}
	return 1;
}

static int cmp_ifname(const void *a, const void *b)
{
	const char *sa = *(const char * const *)a;
	const char *sb = *(const char * const *)b;
	int ax = (strncmp(sa, "rax", 3) == 0);
	int bx = (strncmp(sb, "rax", 3) == 0);
	if (ax != bx)
		return ax - bx;
	int ia = atoi(sa + (ax ? 3 : 2));
	int ib = atoi(sb + (bx ? 3 : 2));
	return ia - ib;
}

static void read_woe_debugfs(int *active, int *offloaded_stas)
{
	FILE *fp;
	char line[256];

	*active = 0;
	*offloaded_stas = 0;
	fp = fopen("/sys/kernel/debug/zx279133_wifi", "r");
	if (!fp)
		return;

	while (fgets(line, sizeof(line), fp)) {
		const char *p;

		if (strstr(line, "woe_enabled=1") ||
		    strstr(line, "mode=woe-hw-") ||
		    strstr(line, "woe_hw_active=1") ||
		    strstr(line, "hw_active=1") ||
		    strstr(line, "woe_active=1") ||
		    strstr(line, "state=ACTIVE"))
			*active = 1;
		p = strstr(line, "stas=");
		if (p) {
			int n = atoi(p + 5);
			if (n > *offloaded_stas)
				*offloaded_stas = n;
		} else if (strstr(line, "wcid=") && strstr(line, "mac=")) {
			(*offloaded_stas)++;
		}
	}
	fclose(fp);
}

static void fill_from_dat_fallback(const char *ifn, int is_5g,
				   char *ssid, size_t ssid_sz,
				   int *channel, int *freq_mhz)
{
	const char *dat_path = is_5g
		? "/etc/wireless/mt7916/mt7916.dbdc.b1.dat"
		: "/etc/wireless/mt7916/mt7916.dbdc.b0.dat";
	const char *p = is_5g ? ifn + 3 : ifn + 2;
	int idx = atoi(p);
	char ssid_key[24];
	FILE *fp;
	char line[256];

	if (idx < 0 || idx > 15)
		idx = 0;
	snprintf(ssid_key, sizeof(ssid_key), "SSID%d=", idx + 1);

	fp = fopen(dat_path, "r");
	if (!fp)
		return;

	while (fgets(line, sizeof(line), fp)) {
		size_t n = strlen(line);
		while (n > 0 && (line[n - 1] == '\n' || line[n - 1] == '\r'))
			line[--n] = '\0';

		if (ssid[0] == '\0' && strncmp(line, ssid_key, strlen(ssid_key)) == 0) {
			snprintf(ssid, ssid_sz, "%s", line + strlen(ssid_key));
		} else if (*channel == 0 && strncmp(line, "Channel=", 8) == 0) {
			int ch = atoi(line + 8);
			if (ch > 0) {
				*channel = ch;
				if (*freq_mhz == 0)
					*freq_mhz = channel_to_freq(ch, is_5g);
			}
		}
	}
	fclose(fp);
}

int main(void)
{
	DIR *dir;
	struct dirent *de;
	char *ifnames[MAX_VIFS];
	int nif = 0;
	int sock;
	int driver_loaded = (access("/sys/module/mt_wifi", F_OK) == 0);
	int woe_active = 0, woe_stas = 0;

	dir = opendir("/sys/class/net");
	if (dir) {
		while ((de = readdir(dir)) != NULL && nif < MAX_VIFS) {
			if (is_mtwifi_ifname(de->d_name)) {
				ifnames[nif] = strdup(de->d_name);
				if (ifnames[nif])
					nif++;
			}
		}
		closedir(dir);
	}
	if (nif > 1)
		qsort(ifnames, (size_t)nif, sizeof(ifnames[0]), cmp_ifname);
	if (nif > 0)
		driver_loaded = 1;

	read_woe_debugfs(&woe_active, &woe_stas);
	sock = socket(AF_INET, SOCK_DGRAM, 0);

	printf("{\"driver_loaded\":%s,\"woe\":{\"active\":%s,\"offloaded_stas\":%d},\"interfaces\":[",
	       driver_loaded ? "true" : "false",
	       woe_active ? "true" : "false",
	       woe_stas);

	int up_flags[MAX_VIFS];
	memset(up_flags, 0, sizeof(up_flags));

	for (int i = 0; i < nif; i++) {
		const char *ifn = ifnames[i];
		int is_5g = (strncmp(ifn, "rax", 3) == 0);
		char path[160], mac[64] = "", oper[32] = "down", bridge[64] = "";
		char ssid[65] = "";
		int is_up = 0, channel = 0, freq_mhz = 0, txpower_dbm = 0;
		uint64_t rx_bytes = 0, tx_bytes = 0, rx_pkts = 0, tx_pkts = 0;

		if (sock >= 0) {
			struct ifreq ifr;
			memset(&ifr, 0, sizeof(ifr));
			snprintf(ifr.ifr_name, sizeof(ifr.ifr_name), "%s", ifn);
			if (ioctl(sock, SIOCGIFFLAGS, &ifr) == 0)
				is_up = (ifr.ifr_flags & IFF_UP) ? 1 : 0;
		}
		up_flags[i] = is_up;

		snprintf(path, sizeof(path), "/sys/class/net/%s/address", ifn);
		read_sys_str(path, mac, sizeof(mac));
		snprintf(path, sizeof(path), "/sys/class/net/%s/operstate", ifn);
		read_sys_str(path, oper, sizeof(oper));
		snprintf(path, sizeof(path), "/sys/class/net/%s/master", ifn);
		{
			char linkbuf[160];
			ssize_t n = readlink(path, linkbuf, sizeof(linkbuf) - 1);
			if (n > 0) {
				linkbuf[n] = '\0';
				const char *base = strrchr(linkbuf, '/');
				snprintf(bridge, sizeof(bridge), "%s", base ? base + 1 : linkbuf);
			}
		}

		snprintf(path, sizeof(path), "/sys/class/net/%s/statistics/rx_bytes", ifn);
		rx_bytes = read_sys_u64(path);
		snprintf(path, sizeof(path), "/sys/class/net/%s/statistics/tx_bytes", ifn);
		tx_bytes = read_sys_u64(path);
		snprintf(path, sizeof(path), "/sys/class/net/%s/statistics/rx_packets", ifn);
		rx_pkts = read_sys_u64(path);
		snprintf(path, sizeof(path), "/sys/class/net/%s/statistics/tx_packets", ifn);
		tx_pkts = read_sys_u64(path);

		if (sock >= 0 && is_up) {
			struct wext_req wrq;

			memset(&wrq, 0, sizeof(wrq));
			snprintf(wrq.name, sizeof(wrq.name), "%s", ifn);
			wrq.u.essid.pointer = ssid;
			wrq.u.essid.length = sizeof(ssid) - 1;
			if (ioctl(sock, SIOCGIWESSID, &wrq) == 0) {
				size_t len = wrq.u.essid.length;
				if (len >= sizeof(ssid))
					len = sizeof(ssid) - 1;
				ssid[len] = '\0';
			}

			memset(&wrq, 0, sizeof(wrq));
			snprintf(wrq.name, sizeof(wrq.name), "%s", ifn);
			if (ioctl(sock, SIOCGIWFREQ, &wrq) == 0) {
				double val = (double)wrq.u.freq.m;
				int exp = wrq.u.freq.e;
				while (exp > 0 && exp <= 12) { val *= 10.0; exp--; }
				while (exp < 0 && exp >= -12) { val /= 10.0; exp++; }
				if (val > 1000000.0) {
					freq_mhz = (int)(val / 1000000.0 + 0.5);
					channel = freq_to_channel(freq_mhz);
				} else if (val > 0.0 && val < 250.0) {
					channel = (int)(val + 0.5);
					freq_mhz = channel_to_freq(channel, is_5g);
				}
			}

			memset(&wrq, 0, sizeof(wrq));
			snprintf(wrq.name, sizeof(wrq.name), "%s", ifn);
			if (ioctl(sock, SIOCGIWTXPOW, &wrq) == 0)
				txpower_dbm = wrq.u.txpower.value;
		}

		if (is_up && (ssid[0] == '\0' || channel == 0))
			fill_from_dat_fallback(ifn, is_5g, ssid, sizeof(ssid),
					       &channel, &freq_mhz);

		if (i > 0)
			putchar(',');
		printf("{\"ifname\":");
		json_print_str(ifn);
		printf(",\"band\":%s,\"up\":%s,\"operstate\":",
		       is_5g ? "\"5g\"" : "\"2g\"",
		       is_up ? "true" : "false");
		json_print_str(oper);
		printf(",\"bssid\":");
		json_print_str(mac);
		printf(",\"ssid\":");
		json_print_str(ssid);
		printf(",\"bridge\":");
		json_print_str(bridge);
		printf(",\"channel\":%d,\"freq_mhz\":%d,\"txpower_dbm\":%d,"
		       "\"rx_bytes\":%llu,\"tx_bytes\":%llu,\"rx_packets\":%llu,\"tx_packets\":%llu}",
		       channel, freq_mhz, txpower_dbm,
		       (unsigned long long)rx_bytes, (unsigned long long)tx_bytes,
		       (unsigned long long)rx_pkts, (unsigned long long)tx_pkts);
	}

	fputs("],\"stations\":[", stdout);

	uint8_t *buf = calloc(1, MT_MAC_BUF_SIZE);
	int sta_out = 0;

	if (sock >= 0 && buf) {
		for (int i = 0; i < nif; i++) {
			if (!up_flags[i])
				continue;

			struct wext_req wrq;
			memset(buf, 0, MT_MAC_BUF_SIZE);
			memset(&wrq, 0, sizeof(wrq));
			snprintf(wrq.name, sizeof(wrq.name), "%s", ifnames[i]);
			wrq.u.data.pointer = buf;
			wrq.u.data.length = 65535;

			if (ioctl(sock, RTPRIV_IOCTL_MAC_TAB_FIX, &wrq) != 0)
				continue;

			mt_mac_table_t *tab = (mt_mac_table_t *)buf;
			size_t max_entries = (MT_MAC_BUF_SIZE - sizeof(unsigned long)) / sizeof(mt_mac_entry_t);
			size_t count = tab->Num;
			if (count > max_entries)
				count = max_entries;

			for (size_t j = 0; j < count; j++) {
				const mt_mac_entry_t *e = &tab->Entry[j];
				char macstr[24];
				int tx_mcs = 0, tx_nss = 1, rx_mcs = 0, rx_nss = 1;
				double tx_mbps = estimate_rate_mbps(e->TxRate, &tx_mcs, &tx_nss);
				double rx_mbps = estimate_rate_mbps(e->LastRxRate, &rx_mcs, &rx_nss);

				snprintf(macstr, sizeof(macstr), "%02X:%02X:%02X:%02X:%02X:%02X",
					 e->Addr[0], e->Addr[1], e->Addr[2],
					 e->Addr[3], e->Addr[4], e->Addr[5]);

				if (sta_out++ > 0)
					putchar(',');
				printf("{\"ifname\":");
				json_print_str(ifnames[i]);
				printf(",\"band\":%s,\"mac\":",
				       (strncmp(ifnames[i], "rax", 3) == 0) ? "\"5g\"" : "\"2g\"");
				json_print_str(macstr);
				printf(",\"rssi\":%d,\"connected_time\":%u,"
				       "\"tx_mode\":",
				       best_rssi(e), e->ConnectedTime);
				json_print_str(phy_mode_name(e->TxRate.field.MODE));
				printf(",\"tx_bw\":%d,\"tx_mcs\":%d,\"tx_nss\":%d,\"tx_mbps\":%.1f,"
				       "\"rx_mode\":",
				       bw_mhz(e->TxRate.field.BW), tx_mcs, tx_nss, tx_mbps);
				json_print_str(phy_mode_name(e->LastRxRate.field.MODE));
				printf(",\"rx_bw\":%d,\"rx_mcs\":%d,\"rx_nss\":%d,\"rx_mbps\":%.1f}",
				       bw_mhz(e->LastRxRate.field.BW), rx_mcs, rx_nss, rx_mbps);
			}
		}
	}

	fputs("]}\n", stdout);

	free(buf);
	if (sock >= 0)
		close(sock);
	for (int i = 0; i < nif; i++)
		free(ifnames[i]);
	return 0;
}
