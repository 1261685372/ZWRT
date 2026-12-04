/* SPDX-License-Identifier: MIT */
/*
 * cfg_compile.c - UCI -> lumend.conf & pure-nftables compiler, WAN IPv4/IPv6 GUA detector & status
 */
#include "ctl_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <ctype.h>
#include <unistd.h>
#include <errno.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <arpa/inet.h>
#include <sys/stat.h>

struct json_object *lumen_load_json_file_obj(const char *path)
{
	struct json_object *obj = json_object_from_file(path);
	if (!obj || !json_object_is_type(obj, json_type_object)) {
		if (obj) json_object_put(obj);
		return json_object_new_object();
	}
	return obj;
}

int lumen_save_json_file_obj(const char *path, struct json_object *obj)
{
	char tmp[320];
	snprintf(tmp, sizeof(tmp), "%s.tmp.%d", path, (int)getpid());
	umask(0077);
	if (json_object_to_file_ext(tmp, obj, JSON_C_TO_STRING_PRETTY) != 0) {
		unlink(tmp);
		return -1;
	}
	chmod(tmp, 0600);
	return rename(tmp, path);
}

static const char *uci_opt_str(struct uci_context *ctx, struct uci_section *s, const char *name, const char *def)
{
	const char *v = uci_lookup_option_string(ctx, s, name);
	return (v && v[0]) ? v : def;
}

static bool uci_opt_bool(struct uci_context *ctx, struct uci_section *s, const char *name, bool def)
{
	const char *v = uci_lookup_option_string(ctx, s, name);
	if (!v || !v[0]) return def;
	return (strcmp(v, "1") == 0 || strcasecmp(v, "true") == 0 || strcasecmp(v, "yes") == 0 || strcasecmp(v, "on") == 0);
}

static void uci_opt_csv(struct uci_context *ctx, struct uci_section *s, const char *name, char *out, size_t out_sz)
{
	out[0] = '\0';
	struct uci_option *o = uci_lookup_option(ctx, s, name);
	if (!o) return;
	size_t off = 0;
	if (o->type == UCI_TYPE_STRING && o->v.string) {
		for (const char *p = o->v.string; *p && off + 1 < out_sz; p++) {
			char c = (*p == ' ' || *p == ';') ? ',' : *p;
			out[off++] = c;
		}
		out[off] = '\0';
	} else if (o->type == UCI_TYPE_LIST) {
		struct uci_element *e;
		uci_foreach_element(&o->v.list, e) {
			if (!e->name || !e->name[0]) continue;
			int w = snprintf(out + off, out_sz - off, "%s%s", off ? "," : "", e->name);
			if (w > 0 && off + (size_t)w < out_sz)
				off += (size_t)w;
		}
	}
}

void lumen_split_fqdn(struct uci_package *pkg, const char *fqdn_in,
                      char *rr_out, size_t rr_sz, char *root_out, size_t root_sz)
{
	char fqdn[256];
	snprintf(fqdn, sizeof(fqdn), "%s", fqdn_in ? fqdn_in : "");
	size_t flen = strlen(fqdn);
	while (flen > 0 && fqdn[flen - 1] == '.')
		fqdn[--flen] = '\0';
	for (size_t i = 0; i < flen; i++)
		fqdn[i] = (char)tolower((unsigned char)fqdn[i]);

	static const char * const builtin_sfx[] = {
		"com.cn", "net.cn", "org.cn", "gov.cn", "ac.cn",
		"co.uk", "org.uk", "co.jp", "or.jp", "com.hk", "com.tw",
		"eu.org", "dpdns.org", "us.kg", "nyc.mn", "pp.ua", NULL
	};

	const char *matched_sfx = NULL;
	size_t matched_len = 0;

	/* Check user custom_suffix list first */
	if (pkg) {
		struct uci_element *se;
		uci_foreach_element(&pkg->sections, se) {
			struct uci_section *s = uci_to_section(se);
			if (strcmp(s->type, "main") != 0) continue;
			struct uci_option *o = uci_lookup_option(pkg->ctx, s, "custom_suffix");
			if (o && o->type == UCI_TYPE_LIST) {
				struct uci_element *le;
				uci_foreach_element(&o->v.list, le) {
					if (!le->name || !le->name[0]) continue;
					size_t sl = strlen(le->name);
					if (flen > sl && strcasecmp(fqdn + flen - sl, le->name) == 0 &&
					    fqdn[flen - sl - 1] == '.' && sl > matched_len) {
						matched_sfx = fqdn + flen - sl;
						matched_len = sl;
					}
				}
			}
		}
	}

	for (int i = 0; builtin_sfx[i]; i++) {
		size_t sl = strlen(builtin_sfx[i]);
		if (flen > sl && strcmp(fqdn + flen - sl, builtin_sfx[i]) == 0 &&
		    fqdn[flen - sl - 1] == '.' && sl > matched_len) {
			matched_sfx = fqdn + flen - sl;
			matched_len = sl;
		}
	}

	const char *root_start = NULL;
	if (matched_sfx) {
		const char *p = matched_sfx - 1; /* '.' before suffix */
		while (p > fqdn && *(p - 1) != '.')
			p--;
		root_start = p;
	} else {
		const char *last_dot = strrchr(fqdn, '.');
		if (!last_dot) {
			snprintf(rr_out, rr_sz, "@");
			snprintf(root_out, root_sz, "%s", fqdn);
			return;
		}
		const char *p = last_dot;
		while (p > fqdn && *(p - 1) != '.')
			p--;
		root_start = p;
	}

	snprintf(root_out, root_sz, "%s", root_start);
	if (root_start <= fqdn) {
		snprintf(rr_out, rr_sz, "@");
	} else {
		size_t rlen = (size_t)(root_start - fqdn - 1);
		if (rlen == 0) {
			snprintf(rr_out, rr_sz, "@");
		} else {
			if (rlen >= rr_sz) rlen = rr_sz - 1;
			memcpy(rr_out, fqdn, rlen);
			rr_out[rlen] = '\0';
		}
	}
}

/* Resolve logical OpenWrt interface (e.g. wan, wan_6, lan) to L3 netdev via ubus/uci fallback */
static void resolve_openwrt_l3_dev(const char *logical, char *dev_out, size_t dev_sz)
{
	dev_out[0] = '\0';
	if (!logical || !logical[0] || strcmp(logical, "auto") == 0)
		return;

	/* Safe alphanumeric/underscore/dash check before shell/uci lookup */
	for (const char *p = logical; *p; p++) {
		if (!isalnum((unsigned char)*p) && *p != '_' && *p != '-' && *p != '.')
			return;
	}

	if (if_nametoindex(logical) > 0) {
		snprintf(dev_out, dev_sz, "%s", logical);
		return;
	}

	char cmd[192];
	snprintf(cmd, sizeof(cmd), "ubus call network.interface.%s status 2>/dev/null", logical);
	FILE *fp = popen(cmd, "r");
	if (fp) {
		char jbuf[4096] = {0};
		size_t n = fread(jbuf, 1, sizeof(jbuf) - 1, fp);
		pclose(fp);
		if (n > 0) {
			struct json_object *j = json_tokener_parse(jbuf), *v = NULL;
			if (j) {
				if (json_object_object_get_ex(j, "l3_device", &v) && v && json_object_get_string(v))
					snprintf(dev_out, dev_sz, "%s", json_object_get_string(v));
				else if (json_object_object_get_ex(j, "device", &v) && v && json_object_get_string(v))
					snprintf(dev_out, dev_sz, "%s", json_object_get_string(v));
				json_object_put(j);
			}
		}
	}
	if (!dev_out[0] && strcmp(logical, "lan") == 0)
		snprintf(dev_out, dev_sz, "br-lan");
}

static bool is_public_v4(const struct in_addr *a)
{
	uint32_t h = ntohl(a->s_addr);
	if ((h >> 24) == 0 || (h >> 24) == 127 || (h >> 24) >= 224) return false;
	if ((h >> 24) == 10) return false;
	if ((h >> 20) == ((172u << 4) | 1u)) return false;
	if ((h >> 16) == ((192u << 8) | 168u)) return false;
	if ((h >> 16) == ((169u << 8) | 254u)) return false;
	return true;
}

static bool is_gua_v6(const struct in6_addr *a6)
{
	/* Global Unicast Address 2000::/3 -> top 3 bits 001 */
	return (a6->s6_addr[0] & 0xe0) == 0x20;
}

static bool extract_first_ip(const char *raw, int family, char *out, size_t out_sz)
{
	if (!raw) return false;
	char buf[512];
	snprintf(buf, sizeof(buf), "%s", raw);
	for (char *p = buf; *p; p++) {
		if (*p == '\r' || *p == '\n' || *p == '"' || *p == '\'' || *p == ' ' || *p == '\t' || *p == ',')
			*p = ' ';
	}
	char *save = NULL;
	for (char *tok = strtok_r(buf, " ", &save); tok; tok = strtok_r(NULL, " ", &save)) {
		if (family == 4) {
			struct in_addr a4;
			if (inet_pton(AF_INET, tok, &a4) == 1) {
				inet_ntop(AF_INET, &a4, out, (socklen_t)out_sz);
				return true;
			}
		} else {
			struct in6_addr a6;
			if (inet_pton(AF_INET6, tok, &a6) == 1 && is_gua_v6(&a6)) {
				inet_ntop(AF_INET6, &a6, out, (socklen_t)out_sz);
				return true;
			}
		}
	}
	return false;
}

int lumen_detect_ip(int family, const char *src_mode, const char *src_val,
                    char *ip_out, size_t ip_sz, char *err_out, size_t err_sz)
{
	ip_out[0] = '\0';
	if (err_out && err_sz > 0) err_out[0] = '\0';
	const char *mode = (src_mode && src_mode[0]) ? src_mode : "iface";

	if (strcmp(mode, "url") == 0) {
		char u1[192], u2[192];
		if (family == 4) {
			snprintf(u1, sizeof(u1), "%s%s%s", "https", "://", (src_val && src_val[0]) ? src_val : "4.ipw.cn");
			snprintf(u2, sizeof(u2), "%s%s%s", "https", "://", "api4.ipify.org");
		} else {
			snprintf(u1, sizeof(u1), "%s%s%s", "https", "://", (src_val && src_val[0]) ? src_val : "6.ipw.cn");
			snprintf(u2, sizeof(u2), "%s%s%s", "https", "://", "api6.ipify.org");
		}
		const char *try_url = (src_val && strncmp(src_val, "http", 4) == 0) ? src_val : u1;
		for (int attempt = 0; attempt < 2; attempt++) {
			const char *u = (attempt == 0) ? try_url : u2;
			if (attempt == 1 && src_val && src_val[0]) break;
			lumen_http_req_t req = { .method = "GET", .url = u, .ip_family = family, .direct_noproxy = true, .timeout_sec = 8 };
			lumen_http_resp_t resp;
			if (lumen_http_perform(&req, &resp) == 0 && resp.ok && extract_first_ip(resp.body, family, ip_out, ip_sz)) {
				lumen_http_resp_free(&resp);
				return 0;
			}
			lumen_http_resp_free(&resp);
		}
		if (err_out) snprintf(err_out, err_sz, "failed to query IPv%d via URL", family);
		return -1;
	}

	if (strcmp(mode, "cmd") == 0) {
		if (!src_val || !src_val[0]) {
			if (err_out) snprintf(err_out, err_sz, "custom IP command is empty");
			return -1;
		}
		FILE *fp = popen(src_val, "r");
		if (!fp) {
			if (err_out) snprintf(err_out, err_sz, "popen failed");
			return -1;
		}
		char out[512] = {0};
		if (fread(out, 1, sizeof(out) - 1, fp) == 0)
			out[0] = '\0';
		pclose(fp);
		if (extract_first_ip(out, family, ip_out, ip_sz))
			return 0;
		if (err_out) snprintf(err_out, err_sz, "command did not output valid IPv%d", family);
		return -1;
	}

	/* Default: interface scan via getifaddrs() */
	char target_dev[64] = {0};
	bool is_auto = (!src_val || !src_val[0] || strcmp(src_val, "auto") == 0);
	if (!is_auto)
		resolve_openwrt_l3_dev(src_val, target_dev, sizeof(target_dev));

	struct ifaddrs *ifa = NULL;
	if (getifaddrs(&ifa) != 0 || !ifa) {
		if (err_out) snprintf(err_out, err_sz, "getifaddrs failed");
		return -1;
	}

	char fallback_v4[64] = {0};
	char best_v6[64] = {0};
	int best_v6_score = -1;

	for (struct ifaddrs *p = ifa; p; p = p->ifa_next) {
		if (!p->ifa_addr || !(p->ifa_flags & IFF_UP) || (p->ifa_flags & IFF_LOOPBACK))
			continue;
		if (!is_auto) {
			const char *want = target_dev[0] ? target_dev : src_val;
			if (strcmp(p->ifa_name, want) != 0)
				continue;
		}
		if (family == 4 && p->ifa_addr->sa_family == AF_INET) {
			const struct sockaddr_in *s4 = (const struct sockaddr_in *)p->ifa_addr;
			uint32_t h = ntohl(s4->sin_addr.s_addr);
			if ((h >> 24) == 127 || (h >> 16) == ((169u << 8) | 254u))
				continue;
			if (is_public_v4(&s4->sin_addr)) {
				inet_ntop(AF_INET, &s4->sin_addr, ip_out, (socklen_t)ip_sz);
				freeifaddrs(ifa);
				return 0;
			}
			if (!fallback_v4[0])
				inet_ntop(AF_INET, &s4->sin_addr, fallback_v4, sizeof(fallback_v4));
		} else if (family == 6 && p->ifa_addr->sa_family == AF_INET6) {
			const struct sockaddr_in6 *s6 = (const struct sockaddr_in6 *)p->ifa_addr;
			if (!is_gua_v6(&s6->sin6_addr))
				continue;
			/* Prefer wan/pppoe-wan first, then br-lan / global router interfaces */
			int score = 10;
			if (strncmp(p->ifa_name, "pppoe", 5) == 0 || strncmp(p->ifa_name, "wan", 3) == 0)
				score = 30;
			else if (strcmp(p->ifa_name, "br-lan") == 0)
				score = 25;
			/* Prefer /128 or EUI64/stable router ::1 host suffix when on br-lan */
			if (s6->sin6_addr.s6_addr[14] == 0 && s6->sin6_addr.s6_addr[15] == 1)
				score += 3;
			if (score > best_v6_score) {
				best_v6_score = score;
				inet_ntop(AF_INET6, &s6->sin6_addr, best_v6, sizeof(best_v6));
			}
		}
	}
	freeifaddrs(ifa);

	if (family == 4 && fallback_v4[0]) {
		snprintf(ip_out, ip_sz, "%s", fallback_v4);
		return 0;
	}
	if (family == 6 && best_v6[0]) {
		snprintf(ip_out, ip_sz, "%s", best_v6);
		return 0;
	}
	if (err_out) snprintf(err_out, err_sz, "no active IPv%d address on %s", family, is_auto ? "auto" : src_val);
	return -1;
}

static bool parse_backend_url(const char *url, bool *is_tls, char *host, size_t host_sz, uint16_t *port)
{
	if (!url || !url[0]) return false;
	const char *p = url;
	*is_tls = false;
	uint16_t def_port = 80;
	if (strncasecmp(p, "https://", 8) == 0) {
		*is_tls = true;
		def_port = 443;
		p += 8;
	} else if (strncasecmp(p, "http://", 7) == 0) {
		p += 7;
	}
	const char *slash = strchr(p, '/');
	size_t hplen = slash ? (size_t)(slash - p) : strlen(p);
	char hp[192];
	if (hplen == 0 || hplen >= sizeof(hp)) return false;
	memcpy(hp, p, hplen);
	hp[hplen] = '\0';

	if (hp[0] == '[') {
		char *rb = strchr(hp, ']');
		if (!rb) return false;
		*rb = '\0';
		snprintf(host, host_sz, "%.*s", (int)(host_sz - 1), hp + 1);
		*port = (rb[1] == ':') ? (uint16_t)atoi(rb + 2) : def_port;
	} else {
		char *col = strrchr(hp, ':');
		if (col && strchr(hp, ':') == col) {
			*col = '\0';
			snprintf(host, host_sz, "%.*s", (int)(host_sz - 1), hp);
			*port = (uint16_t)atoi(col + 1);
		} else {
			snprintf(host, host_sz, "%.*s", (int)(host_sz - 1), hp);
			*port = def_port;
		}
	}
	if (*port == 0) *port = def_port;
	return host[0] != '\0';
}

static void append_nft_acl_guard(FILE *fp, const char *acl_mode, const char *acl_csv, int nfproto)
{
	if (!acl_mode || !acl_csv || !acl_csv[0]) return;
	bool is_allow = (strcmp(acl_mode, "allow") == 0);
	bool is_deny = (strcmp(acl_mode, "deny") == 0);
	if (!is_allow && !is_deny) return;

	char v4_set[768] = {0}, v6_set[768] = {0};
	size_t o4 = 0, o6 = 0;
	char buf[1024];
	snprintf(buf, sizeof(buf), "%s", acl_csv);
	char *save = NULL;
	for (char *tok = strtok_r(buf, ",", &save); tok; tok = strtok_r(NULL, ",", &save)) {
		lumen_cidr_t c;
		if (!lumen_parse_cidr(tok, &c)) continue;
		if (c.family == AF_INET && (nfproto == 0 || nfproto == 4))
			o4 += (size_t)snprintf(v4_set + o4, sizeof(v4_set) - o4, "%s%s", o4 ? ", " : "", tok);
		else if (c.family == AF_INET6 && (nfproto == 0 || nfproto == 6))
			o6 += (size_t)snprintf(v6_set + o6, sizeof(v6_set) - o6, "%s%s", o6 ? ", " : "", tok);
	}
	if (nfproto == 4 && v4_set[0])
		fprintf(fp, "ip saddr %s{ %s } ", is_allow ? "" : "!= ", v4_set);
	else if (nfproto == 6 && v6_set[0])
		fprintf(fp, "ip6 saddr %s{ %s } ", is_allow ? "" : "!= ", v6_set);
}

static bool safe_nft_token(const char *s)
{
	if (!s || !s[0]) return false;
	for (const char *p = s; *p; p++) {
		if (!isalnum((unsigned char)*p) && *p != '.' && *p != ':' && *p != '-' && *p != ',' && *p != '/')
			return false;
	}
	return true;
}

static void detect_lan_subnet_v4(char *lan_cidr, size_t cidr_sz, char *lan_dev, size_t dev_sz)
{
	snprintf(lan_cidr, cidr_sz, "192.168.0.0/16");
	snprintf(lan_dev, dev_sz, "br-lan");
	struct uci_context *ctx = uci_alloc_context();
	if (!ctx) return;
	struct uci_package *npkg = NULL;
	if (uci_load(ctx, "network", &npkg) == UCI_OK && npkg) {
		struct uci_section *lan = uci_lookup_section(ctx, npkg, "lan");
		if (lan) {
			const char *dev = uci_lookup_option_string(ctx, lan, "device");
			const char *ip = uci_lookup_option_string(ctx, lan, "ipaddr");
			if (dev && dev[0]) snprintf(lan_dev, dev_sz, "%s", dev);
			if (ip && ip[0]) {
				struct in_addr a;
				if (inet_pton(AF_INET, ip, &a) == 1) {
					uint8_t *b = (uint8_t *)&a.s_addr;
					snprintf(lan_cidr, cidr_sz, "%u.%u.%u.0/24", b[0], b[1], b[2]);
				}
			}
		}
	}
	uci_free_context(ctx);
}

int lumen_cmd_compile(void)
{
	mkdir(LUMEN_RUNTIME_DIR, 0755);
	mkdir(LUMEN_ACME_HTTP01_DIR, 0755);
	mkdir(LUMEN_ETC_DIR, 0700);
	mkdir(LUMEN_ETC_DIR "/certs", 0700);
	mkdir(LUMEN_ETC_DIR "/accounts", 0700);
	mkdir(LUMEN_ETC_DIR "/state", 0700);

	struct uci_context *ctx = uci_alloc_context();
	struct uci_package *pkg = NULL;
	if (!ctx || uci_load(ctx, "lumen", &pkg) != UCI_OK || !pkg) {
		if (ctx) uci_free_context(ctx);
		puts("{\"ok\":false,\"error\":\"cannot load /etc/config/lumen\"}");
		return 1;
	}

	bool global_enabled = false;
	int tcp_idle = 300, udp_idle = 120;
	struct uci_section *main_s = uci_lookup_section(ctx, pkg, "config");
	if (main_s) {
		global_enabled = uci_opt_bool(ctx, main_s, "enabled", false);
		tcp_idle = atoi(uci_opt_str(ctx, main_s, "tcp_idle", "300"));
		udp_idle = atoi(uci_opt_str(ctx, main_s, "udp_idle", "120"));
	}

	if (!global_enabled) {
		unlink(LUMEN_NFT_MAIN);
		unlink(LUMEN_NFT_FW4_IN);
		unlink(LUMEN_NFT_FW4_FWD);
		uci_free_context(ctx);
		puts("{\"ok\":true,\"need_daemon\":false,\"relay_count\":0,\"proxy_count\":0,\"nft_count\":0}");
		return 0;
	}

	char conf_tmp[280], nft_tmp[280], fwin_tmp[280], fwfwd_tmp[280];
	snprintf(conf_tmp, sizeof(conf_tmp), "%s.tmp", LUMEN_DEFAULT_CONF);
	snprintf(nft_tmp, sizeof(nft_tmp), "%s.tmp", LUMEN_NFT_MAIN);
	snprintf(fwin_tmp, sizeof(fwin_tmp), "%s.tmp", LUMEN_NFT_FW4_IN);
	snprintf(fwfwd_tmp, sizeof(fwfwd_tmp), "%s.tmp", LUMEN_NFT_FW4_FWD);

	FILE *fconf = fopen(conf_tmp, "w");
	FILE *fnft_in = fopen(fwin_tmp, "w");
	FILE *fnft_fwd = fopen(fwfwd_tmp, "w");
	if (!fconf || !fnft_in || !fnft_fwd) {
		if (fconf) fclose(fconf);
		if (fnft_in) fclose(fnft_in);
		if (fnft_fwd) fclose(fnft_fwd);
		uci_free_context(ctx);
		puts("{\"ok\":false,\"error\":\"cannot write runtime files\"}");
		return 1;
	}

	fprintf(fconf, "global\t%s\t%s\t%s\t%d\t%d\n",
		LUMEN_DEFAULT_LOG, LUMEN_DEFAULT_STATS, LUMEN_ACME_HTTP01_DIR, tcp_idle, udp_idle);

	int cert_cnt = 0, relay_cnt = 0, proxy_cnt = 0, nft_cnt = 0;
	bool need_http01_port80 = false, has_proxy_port80 = false;

	/* 1. Certificates */
	struct uci_element *e;
	uci_foreach_element(&pkg->sections, e) {
		struct uci_section *s = uci_to_section(e);
		if (strcmp(s->type, "cert") != 0 || !uci_opt_bool(ctx, s, "enabled", true))
			continue;
		const char *cid = s->e.name;
		const char *chal = uci_opt_str(ctx, s, "challenge", "dns01");
		const char *mode = uci_opt_str(ctx, s, "mode", "acme");
		if (strcmp(mode, "acme") == 0 && strcmp(chal, "http01") == 0)
			need_http01_port80 = true;

		char cpath[256], kpath[256];
		snprintf(cpath, sizeof(cpath), "%s/certs/%s/fullchain.pem", LUMEN_ETC_DIR, cid);
		snprintf(kpath, sizeof(kpath), "%s/certs/%s/privkey.pem", LUMEN_ETC_DIR, cid);
		if (access(cpath, R_OK) == 0 && access(kpath, R_OK) == 0) {
			fprintf(fconf, "cert\t%s\t%s\t%s\n", cid, cpath, kpath);
			cert_cnt++;
		}
	}

	/* Collect pure-nftables buffers */
	char *dnat_buf = calloc(1, 32768);
	char *snat_buf = calloc(1, 16384);
	size_t dnat_off = 0, snat_off = 0;
	char wan_v4[64] = {0}, lan_cidr[64] = {0}, lan_dev[64] = {0};
	lumen_detect_ip(4, "iface", "wan", wan_v4, sizeof(wan_v4), NULL, 0);
	detect_lan_subnet_v4(lan_cidr, sizeof(lan_cidr), lan_dev, sizeof(lan_dev));

	/* 2. Port Forwarding (Cross-stack splice relay + Pure nftables) */
	uci_foreach_element(&pkg->sections, e) {
		struct uci_section *s = uci_to_section(e);
		if (strcmp(s->type, "portfwd") != 0 || !uci_opt_bool(ctx, s, "enabled", true))
			continue;

		const char *rname = uci_opt_str(ctx, s, "name", s->e.name);
		const char *mode = uci_opt_str(ctx, s, "mode", "v6_to_v4");
		const char *proto = uci_opt_str(ctx, s, "proto", "tcp");
		const char *lports = uci_opt_str(ctx, s, "listen_port", "");
		const char *tip = uci_opt_str(ctx, s, "target_ip", "");
		int base_tport = atoi(uci_opt_str(ctx, s, "target_port", "0"));
		bool open_fw = uci_opt_bool(ctx, s, "open_fw", true);
		const char *acl_mode = uci_opt_str(ctx, s, "acl_mode", "none");
		char acl_csv[768];
		uci_opt_csv(ctx, s, "acl_cidr", acl_csv, sizeof(acl_csv));

		if (!lports[0] || !tip[0] || base_tport <= 0 || base_tport > 65535)
			continue;

		bool do_tcp = (strstr(proto, "tcp") != NULL || strcmp(proto, "both") == 0);
		bool do_udp = (strstr(proto, "udp") != NULL || strcmp(proto, "both") == 0);

		if (strcmp(mode, "nft_v4") == 0 && safe_nft_token(lports) && safe_nft_token(tip)) {
			struct in_addr a4;
			if (inet_pton(AF_INET, tip, &a4) != 1) continue;
			const char *protos[2] = { do_tcp ? "tcp" : NULL, do_udp ? "udp" : NULL };
			for (int pi = 0; pi < 2; pi++) {
				if (!protos[pi]) continue;
				const char *lp = protos[pi];
				bool is_single = (strchr(lports, ',') == NULL && strchr(lports, '-') == NULL);
				if (is_single) {
					dnat_off += (size_t)snprintf(dnat_buf + dnat_off, 32768 - dnat_off,
						"\t\tiifname != \"%s\" fib daddr type local %s dport %s dnat ip to %s:%d comment \"lumen_%s\"\n",
						lan_dev, lp, lports, tip, base_tport, s->e.name);
					if (wan_v4[0]) {
						dnat_off += (size_t)snprintf(dnat_buf + dnat_off, 32768 - dnat_off,
							"\t\tiifname \"%s\" ip daddr %s %s dport %s dnat ip to %s:%d comment \"lumen_hp_%s\"\n",
							lan_dev, wan_v4, lp, lports, tip, base_tport, s->e.name);
						snat_off += (size_t)snprintf(snat_buf + snat_off, 16384 - snat_off,
							"\t\tip saddr %s ip daddr %s %s dport %d masquerade comment \"lumen_snat_%s\"\n",
							lan_cidr, tip, lp, base_tport, s->e.name);
					}
					if (open_fw) {
						append_nft_acl_guard(fnft_fwd, acl_mode, acl_csv, 4);
						fprintf(fnft_fwd, "ip daddr %s %s dport %d ct status dnat accept comment \"lumen_fw_%s\"\n",
							tip, lp, base_tport, s->e.name);
					}
				} else {
					dnat_off += (size_t)snprintf(dnat_buf + dnat_off, 32768 - dnat_off,
						"\t\tiifname != \"%s\" fib daddr type local %s dport { %s } dnat ip to %s comment \"lumen_%s\"\n",
						lan_dev, lp, lports, tip, s->e.name);
					if (open_fw) {
						append_nft_acl_guard(fnft_fwd, acl_mode, acl_csv, 4);
						fprintf(fnft_fwd, "ip daddr %s %s dport { %s } ct status dnat accept comment \"lumen_fw_%s\"\n",
							tip, lp, lports, s->e.name);
					}
				}
				nft_cnt++;
			}
			continue;
		}

		if (strcmp(mode, "nft_v6") == 0 && safe_nft_token(lports) && safe_nft_token(tip)) {
			const char *protos[2] = { do_tcp ? "tcp" : NULL, do_udp ? "udp" : NULL };
			bool is_suffix = (strncmp(tip, "::", 2) == 0 && strlen(tip) > 2);
			for (int pi = 0; pi < 2; pi++) {
				if (!protos[pi]) continue;
				const char *lp = protos[pi];
				if (is_suffix) {
					if (open_fw) {
						append_nft_acl_guard(fnft_fwd, acl_mode, acl_csv, 6);
						fprintf(fnft_fwd, "ip6 daddr & ::ffff:ffff:ffff:ffff == %s %s dport { %s } accept comment \"lumen_v6sfx_%s\"\n",
							tip, lp, lports, s->e.name);
						nft_cnt++;
					}
				} else {
					struct in6_addr a6;
					if (inet_pton(AF_INET6, tip, &a6) != 1) continue;
					bool is_single = (strchr(lports, ',') == NULL && strchr(lports, '-') == NULL);
					if (is_single && atoi(lports) != base_tport) {
						dnat_off += (size_t)snprintf(dnat_buf + dnat_off, 32768 - dnat_off,
							"\t\tfib daddr type local %s dport %s dnat ip6 to [%s]:%d comment \"lumen_v6dnat_%s\"\n",
							lp, lports, tip, base_tport, s->e.name);
					}
					if (open_fw) {
						append_nft_acl_guard(fnft_fwd, acl_mode, acl_csv, 6);
						if (is_single)
							fprintf(fnft_fwd, "ip6 daddr %s %s dport %d accept comment \"lumen_v6fw_%s\"\n",
								tip, lp, base_tport, s->e.name);
						else
							fprintf(fnft_fwd, "ip6 daddr %s %s dport { %s } accept comment \"lumen_v6fw_%s\"\n",
								tip, lp, lports, s->e.name);
					}
					nft_cnt++;
				}
			}
			continue;
		}

		/* Userspace zero-copy splice(2) / UDP cross-stack relay */
		const char *fam_str = "ipv6";
		int fw_nfproto = 6;
		if (strcmp(mode, "dual_to_v4") == 0) { fam_str = "dual"; fw_nfproto = 0; }
		else if (strcmp(mode, "v4_to_v6") == 0) { fam_str = "ipv4"; fw_nfproto = 4; }

		char pbuf[256];
		snprintf(pbuf, sizeof(pbuf), "%s", lports);
		char *save = NULL;
		for (char *tok = strtok_r(pbuf, ", ", &save); tok; tok = strtok_r(NULL, ", ", &save)) {
			int p_start = 0, p_end = 0;
			char *dash = strchr(tok, '-');
			if (dash) {
				p_start = atoi(tok);
				p_end = atoi(dash + 1);
			} else {
				p_start = p_end = atoi(tok);
			}
			if (p_start <= 0 || p_end < p_start || p_end > 65535 || (p_end - p_start) > 64)
				continue;
			for (int p = p_start; p <= p_end; p++) {
				int tp = base_tport + (p - p_start);
				if (tp <= 0 || tp > 65535) continue;
				fprintf(fconf, "relay\t%s\t%s\t%d\t%s\t%s\t%d\t%s\t%s\n",
					rname, fam_str, p, proto, tip, tp,
					acl_csv[0] ? acl_mode : "none", acl_csv[0] ? acl_csv : "-");
				relay_cnt++;
			}
		}

		if (open_fw && safe_nft_token(lports)) {
			const char *nf_match = (fw_nfproto == 6) ? "meta nfproto ipv6 " : (fw_nfproto == 4 ? "meta nfproto ipv4 " : "");
			if (do_tcp) {
				append_nft_acl_guard(fnft_in, acl_mode, acl_csv, fw_nfproto);
				fprintf(fnft_in, "%stcp dport { %s } accept comment \"lumen_rly_%s\"\n", nf_match, lports, s->e.name);
			}
			if (do_udp) {
				append_nft_acl_guard(fnft_in, acl_mode, acl_csv, fw_nfproto);
				fprintf(fnft_in, "%sudp dport { %s } accept comment \"lumen_rly_%s\"\n", nf_match, lports, s->e.name);
			}
		}
	}

	/* 3. Reverse Proxy Rules */
	int opened_proxy_ports[64];
	int opened_proxy_cnt = 0;
	uci_foreach_element(&pkg->sections, e) {
		struct uci_section *s = uci_to_section(e);
		if (strcmp(s->type, "proxy") != 0 || !uci_opt_bool(ctx, s, "enabled", true))
			continue;

		const char *pname = uci_opt_str(ctx, s, "name", s->e.name);
		const char *lfam = uci_opt_str(ctx, s, "listen_family", "dual");
		int lport = atoi(uci_opt_str(ctx, s, "listen_port", "0"));
		bool tls = uci_opt_bool(ctx, s, "tls", true);
		const char *cid = uci_opt_str(ctx, s, "cert_id", "-");
		const char *path_pfx = uci_opt_str(ctx, s, "path_prefix", "/");
		const char *pmode = uci_opt_str(ctx, s, "mode", "proxy");
		const char *burl = uci_opt_str(ctx, s, "backend_url", "");
		bool tls_insec = uci_opt_bool(ctx, s, "tls_insecure", true);
		const char *rtarget = uci_opt_str(ctx, s, "redirect_target", "-");
		int rcode = atoi(uci_opt_str(ctx, s, "redirect_code", "301"));
		const char *hover = uci_opt_str(ctx, s, "host_override", "-");
		const char *bauth = uci_opt_str(ctx, s, "basic_auth", "-");
		bool open_fw = uci_opt_bool(ctx, s, "open_fw", true);
		const char *acl_mode = uci_opt_str(ctx, s, "acl_mode", "none");
		char acl_csv[768], dom_csv[768];
		uci_opt_csv(ctx, s, "acl_cidr", acl_csv, sizeof(acl_csv));
		uci_opt_csv(ctx, s, "domain", dom_csv, sizeof(dom_csv));

		if (lport <= 0 || lport > 65535) continue;
		if (lport == 80) has_proxy_port80 = true;

		bool btls = uci_opt_bool(ctx, s, "backend_tls", false);
		char bhost[128] = "-";
		uint16_t bport = (uint16_t)atoi(uci_opt_str(ctx, s, "backend_port", "80"));
		const char *bh_opt = uci_opt_str(ctx, s, "backend_host", "");
		if (burl[0]) {
			if (!parse_backend_url(burl, &btls, bhost, sizeof(bhost), &bport) && strcmp(pmode, "proxy") == 0)
				continue;
		} else if (bh_opt[0]) {
			snprintf(bhost, sizeof(bhost), "%s", bh_opt);
		} else if (strcmp(pmode, "proxy") == 0) {
			continue;
		}

		if (!dom_csv[0]) snprintf(dom_csv, sizeof(dom_csv), "*");
		char *save = NULL;
		for (char *dtok = strtok_r(dom_csv, ",", &save); dtok; dtok = strtok_r(NULL, ",", &save)) {
			if (!dtok[0]) continue;
			fprintf(fconf, "proxy\t%s\t%s\t%d\t%d\t%s\t%s\t%s\t%s\t%d\t%d\t%s\t%u\t%s\t%d\t%s\t%s\t%s\t%s\n",
				pname, lfam, lport, tls ? 1 : 0,
				cid[0] ? cid : "-", dtok, path_pfx[0] ? path_pfx : "/",
				pmode, btls ? 1 : 0, tls_insec ? 1 : 0,
				bhost, (unsigned)bport,
				rtarget[0] ? rtarget : "-", rcode == 302 ? 302 : 301,
				hover[0] ? hover : "-", bauth[0] ? bauth : "-",
				acl_csv[0] ? acl_mode : "none", acl_csv[0] ? acl_csv : "-");
			proxy_cnt++;
		}

		if (open_fw) {
			bool seen = false;
			for (int k = 0; k < opened_proxy_cnt; k++)
				if (opened_proxy_ports[k] == lport) seen = true;
			if (!seen && opened_proxy_cnt < 64) {
				opened_proxy_ports[opened_proxy_cnt++] = lport;
				int nfp = (strcmp(lfam, "ipv6") == 0) ? 6 : (strcmp(lfam, "ipv4") == 0 ? 4 : 0);
				const char *nfm = (nfp == 6) ? "meta nfproto ipv6 " : (nfp == 4 ? "meta nfproto ipv4 " : "");
				append_nft_acl_guard(fnft_in, acl_mode, acl_csv, nfp);
				fprintf(fnft_in, "%stcp dport %d accept comment \"lumen_pxy_%d\"\n", nfm, lport, lport);
			}
		}
	}

	/* Auto HTTP-01 listener on port 80 if ACME http01 cert is enabled without a port-80 proxy */
	if (need_http01_port80 && !has_proxy_port80) {
		fprintf(fconf, "proxy\tacme_http01\tdual\t80\t0\t-\t*\t/\tredirect\t0\t0\t-\t80\thttps://{host}{uri}\t301\t-\t-\tnone\t-\n");
		fprintf(fnft_in, "tcp dport 80 accept comment \"lumen_acme_http01\"\n");
		proxy_cnt++;
	}

	fclose(fconf);
	fclose(fnft_in);
	fclose(fnft_fwd);
	rename(conf_tmp, LUMEN_DEFAULT_CONF);
	rename(fwin_tmp, LUMEN_NFT_FW4_IN);
	rename(fwfwd_tmp, LUMEN_NFT_FW4_FWD);

	/* Write pure-nftables table inet lumen if any DNAT/Hairpin rules exist */
	if (dnat_off > 0 || snat_off > 0) {
		FILE *fnft = fopen(nft_tmp, "w");
		if (fnft) {
			fprintf(fnft, "table inet lumen {\n");
			if (dnat_off > 0) {
				fprintf(fnft, "\tchain dstnat {\n\t\ttype nat hook prerouting priority dstnat - 5; policy accept;\n%s\t}\n", dnat_buf);
			}
			if (snat_off > 0) {
				fprintf(fnft, "\tchain srcnat {\n\t\ttype nat hook postrouting priority srcnat; policy accept;\n%s\t}\n", snat_buf);
			}
			fprintf(fnft, "}\n");
			fclose(fnft);
			rename(nft_tmp, LUMEN_NFT_MAIN);
		}
	} else {
		unlink(LUMEN_NFT_MAIN);
	}

	free(dnat_buf);
	free(snat_buf);
	uci_free_context(ctx);

	bool need_daemon = (relay_cnt > 0 || proxy_cnt > 0);
	printf("{\"ok\":true,\"need_daemon\":%s,\"relay_count\":%d,\"proxy_count\":%d,\"cert_count\":%d,\"nft_count\":%d}\n",
		need_daemon ? "true" : "false", relay_cnt, proxy_cnt, cert_cnt, nft_cnt);
	return 0;
}

int lumen_cmd_save_manual_cert(const char *id, const char *cert_tmp, const char *key_tmp)
{
	if (!id || !id[0] || !cert_tmp || !key_tmp) {
		puts("{\"ok\":false,\"error\":\"invalid arguments\"}");
		return 1;
	}
	char domains[16][128];
	int dcnt = 0;
	SSL_CTX *tctx = lumen_create_cert_ssl_ctx(cert_tmp, key_tmp, domains, &dcnt, 16);
	if (!tctx) {
		unlink(cert_tmp);
		unlink(key_tmp);
		puts("{\"ok\":false,\"error\":\"certificate and private key do not match or invalid PEM\"}");
		return 1;
	}
	SSL_CTX_free(tctx);

	char cdir[256], cpath[280], kpath[280];
	snprintf(cdir, sizeof(cdir), "%s/certs/%s", LUMEN_ETC_DIR, id);
	mkdir(LUMEN_ETC_DIR, 0700);
	mkdir(LUMEN_ETC_DIR "/certs", 0700);
	mkdir(LUMEN_ETC_DIR "/state", 0700);
	mkdir(cdir, 0700);
	snprintf(cpath, sizeof(cpath), "%s/fullchain.pem", cdir);
	snprintf(kpath, sizeof(kpath), "%s/privkey.pem", cdir);

	/* Copy verified files into /etc/lumen/certs/<id>/ */
	const char *srcs[2] = { cert_tmp, key_tmp };
	const char *dsts[2] = { cpath, kpath };
	for (int i = 0; i < 2; i++) {
		FILE *in = fopen(srcs[i], "rb");
		FILE *out = fopen(dsts[i], "wb");
		if (!in || !out) {
			if (in) fclose(in);
			if (out) fclose(out);
			unlink(cert_tmp);
			unlink(key_tmp);
			puts("{\"ok\":false,\"error\":\"failed to write certificate files\"}");
			return 1;
		}
		char buf[4096];
		size_t n;
		while ((n = fread(buf, 1, sizeof(buf), in)) > 0)
			fwrite(buf, 1, n, out);
		fclose(in);
		fclose(out);
		chmod(dsts[i], 0600);
		unlink(srcs[i]);
	}

	struct json_object *cinfo = lumen_cert_info_json(cpath);
	struct json_object *cstate = lumen_load_json_file_obj(LUMEN_CERT_STATE);
	struct json_object *entry = json_object_get(cinfo);
	json_object_object_add(entry, "mode", json_object_new_string("manual"));
	json_object_object_add(entry, "updated_at", json_object_new_int64((int64_t)time(NULL)));
	json_object_object_add(cstate, id, entry);
	lumen_save_json_file_obj(LUMEN_CERT_STATE, cstate);
	json_object_put(cstate);

	puts(json_object_to_json_string_ext(cinfo, JSON_C_TO_STRING_PLAIN));
	json_object_put(cinfo);
	return 0;
}

int lumen_cmd_status(void)
{
	struct json_object *root = json_object_new_object();
	bool enabled = false;
	int pf_total = 0, pf_nft = 0, pf_relay = 0, pxy_total = 0, ddns_total = 0, cert_total = 0;

	struct uci_context *ctx = uci_alloc_context();
	struct uci_package *pkg = NULL;
	struct json_object *cert_map = lumen_load_json_file_obj(LUMEN_CERT_STATE);

	if (ctx && uci_load(ctx, "lumen", &pkg) == UCI_OK && pkg) {
		struct uci_section *ms = uci_lookup_section(ctx, pkg, "config");
		if (ms) enabled = uci_opt_bool(ctx, ms, "enabled", false);

		struct uci_element *e;
		uci_foreach_element(&pkg->sections, e) {
			struct uci_section *s = uci_to_section(e);
			if (!uci_opt_bool(ctx, s, "enabled", true)) continue;
			if (strcmp(s->type, "portfwd") == 0) {
				pf_total++;
				const char *m = uci_opt_str(ctx, s, "mode", "v6_to_v4");
				if (strncmp(m, "nft_", 4) == 0) pf_nft++;
				else pf_relay++;
			} else if (strcmp(s->type, "proxy") == 0) {
				pxy_total++;
			} else if (strcmp(s->type, "ddns") == 0) {
				ddns_total++;
			} else if (strcmp(s->type, "cert") == 0) {
				cert_total++;
				char cpath[256];
				snprintf(cpath, sizeof(cpath), "%s/certs/%s/fullchain.pem", LUMEN_ETC_DIR, s->e.name);
				if (access(cpath, R_OK) == 0) {
					struct json_object *live = lumen_cert_info_json(cpath);
					struct json_object *prev = NULL;
					if (json_object_object_get_ex(cert_map, s->e.name, &prev) && prev) {
						struct json_object *le = NULL;
						if (json_object_object_get_ex(prev, "last_error", &le) && le)
							json_object_object_add(live, "last_error", json_object_get(le));
					}
					json_object_object_add(cert_map, s->e.name, live);
				}
			}
		}
	}
	if (ctx) uci_free_context(ctx);

	/* Check daemon PID & live memory */
	int pid = 0;
	bool running = false;
	long rss_kb = 0, anon_kb = 0;
	FILE *pf = fopen(LUMEN_DEFAULT_PID, "r");
	if (pf) {
		if (fscanf(pf, "%d", &pid) == 1 && pid > 0) {
			char pstat[64];
			snprintf(pstat, sizeof(pstat), "/proc/%d/status", pid);
			FILE *sf = fopen(pstat, "r");
			if (sf) {
				running = true;
				char line[256];
				while (fgets(line, sizeof(line), sf)) {
					if (strncmp(line, "VmRSS:", 6) == 0) rss_kb = atol(line + 6);
					else if (strncmp(line, "RssAnon:", 8) == 0) anon_kb = atol(line + 8);
				}
				fclose(sf);
			}
		}
		fclose(pf);
	}

	char wan4[64] = {0}, pub6[64] = {0};
	lumen_detect_ip(4, "iface", "wan", wan4, sizeof(wan4), NULL, 0);
	lumen_detect_ip(6, "iface", "auto", pub6, sizeof(pub6), NULL, 0);

	bool nft_active = (system("nft list table inet lumen >/dev/null 2>&1") == 0) ||
	                  (access(LUMEN_NFT_FW4_IN, R_OK) == 0 && pf_nft > 0);

	json_object_object_add(root, "ok", json_object_new_boolean(1));
	json_object_object_add(root, "version", json_object_new_string(LUMEN_VERSION));
	json_object_object_add(root, "enabled", json_object_new_boolean(enabled));
	json_object_object_add(root, "running", json_object_new_boolean(running));
	json_object_object_add(root, "on_demand_idle", json_object_new_boolean(enabled && !running && pf_relay == 0 && pxy_total == 0));
	json_object_object_add(root, "pid", json_object_new_int(running ? pid : 0));
	json_object_object_add(root, "rss_kb", json_object_new_int64(rss_kb));
	json_object_object_add(root, "rss_anon_kb", json_object_new_int64(anon_kb));
	json_object_object_add(root, "wan_ipv4", json_object_new_string(wan4));
	json_object_object_add(root, "public_ipv6", json_object_new_string(pub6));
	json_object_object_add(root, "nft_active", json_object_new_boolean(nft_active));
	json_object_object_add(root, "portfwd_total", json_object_new_int(pf_total));
	json_object_object_add(root, "portfwd_nft", json_object_new_int(pf_nft));
	json_object_object_add(root, "portfwd_relay", json_object_new_int(pf_relay));
	json_object_object_add(root, "proxy_total", json_object_new_int(pxy_total));
	json_object_object_add(root, "ddns_total", json_object_new_int(ddns_total));
	json_object_object_add(root, "cert_total", json_object_new_int(cert_total));

	json_object_object_add(root, "stats", lumen_load_json_file_obj(LUMEN_DEFAULT_STATS));
	json_object_object_add(root, "ddns", lumen_load_json_file_obj(LUMEN_DDNS_STATE));
	json_object_object_add(root, "certs", cert_map);

	puts(json_object_to_json_string_ext(root, JSON_C_TO_STRING_PLAIN));
	json_object_put(root);
	return 0;
}
