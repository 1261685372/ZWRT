/* SPDX-License-Identifier: GPL-2.0-only */
#include "zte_pond.h"

#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>

#ifdef __linux__
#include <arpa/inet.h>
#include <fcntl.h>
#include <linux/if_ether.h>
#include <linux/if_packet.h>
#include <net/if.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#endif

static const uint8_t g_slow_proto_mac[6] = { 0x01, 0x80, 0xc2, 0x00, 0x00, 0x02 };

static inline uint16_t oam_be16(const uint8_t *p)
{
	return (uint16_t)(((uint16_t)p[0] << 8) | p[1]);
}

static inline void oam_put_be16(uint8_t *p, uint16_t v)
{
	p[0] = (uint8_t)(v >> 8);
	p[1] = (uint8_t)(v & 0xffU);
}

void zte_oam_reset_state(struct zte_pond_ctx *ctx)
{
	ctx->oam_remote_seen = false;
	ctx->oam_discovery_complete = false;
	ctx->oam_ctc_supported = false;
	memset(ctx->oam_olt_mac, 0, sizeof(ctx->oam_olt_mac));
	ctx->oam_local_rev = 1U;
	ctx->next_oam_keepalive_ms = 0;
}

int zte_oam_open_socket(struct zte_pond_ctx *ctx)
{
#ifdef __linux__
	struct ifreq ifr;
	struct sockaddr_ll sll;
	struct packet_mreq mreq;
	int fd, fl;

	if (!ctx)
		return -EINVAL;
	if (ctx->oam_fd >= 0)
		return 0;

	fd = socket(AF_PACKET, SOCK_RAW, htons(ETH_P_SLOW));
	if (fd < 0)
		return -errno;

	fl = fcntl(fd, F_GETFL, 0);
	if (fl >= 0)
		fcntl(fd, F_SETFL, fl | O_NONBLOCK);

	memset(&ifr, 0, sizeof(ifr));
	snprintf(ifr.ifr_name, sizeof(ifr.ifr_name), "%s", ctx->cfg.netdev);
	if (ioctl(fd, SIOCGIFINDEX, &ifr) < 0) {
		int err = -errno;

		close(fd);
		return err;
	}
	ctx->oam_ifindex = ifr.ifr_ifindex;

	if (!ctx->cfg.pon_mac_set && ioctl(fd, SIOCGIFHWADDR, &ifr) == 0)
		memcpy(ctx->local_mac, ifr.ifr_hwaddr.sa_data, 6);

	memset(&sll, 0, sizeof(sll));
	sll.sll_family = AF_PACKET;
	sll.sll_ifindex = ctx->oam_ifindex;
	sll.sll_protocol = htons(ETH_P_SLOW);
	if (bind(fd, (struct sockaddr *)&sll, sizeof(sll)) < 0) {
		int err = -errno;

		close(fd);
		return err;
	}

	memset(&mreq, 0, sizeof(mreq));
	mreq.mr_ifindex = ctx->oam_ifindex;
	mreq.mr_type = PACKET_MR_MULTICAST;
	mreq.mr_alen = 6;
	memcpy(mreq.mr_address, g_slow_proto_mac, 6);
	(void)setsockopt(fd, SOL_PACKET, PACKET_ADD_MEMBERSHIP, &mreq, sizeof(mreq));

	ctx->oam_fd = fd;
	return 0;
#else
	(void)ctx;
	return -ENOSYS;
#endif
}

void zte_oam_close_socket(struct zte_pond_ctx *ctx)
{
	if (ctx && ctx->oam_fd >= 0) {
		close(ctx->oam_fd);
		ctx->oam_fd = -1;
	}
}

static int oam_send_frame(struct zte_pond_ctx *ctx, uint8_t code,
			  const uint8_t *payload, size_t payload_len)
{
	uint8_t frame[1514];
	uint16_t flags;
	size_t len = 18U + payload_len;

	if (!ctx || len > sizeof(frame))
		return -EINVAL;

	memset(frame, 0, len < 60U ? 60U : len);
	memcpy(&frame[0], g_slow_proto_mac, 6);
	memcpy(&frame[6], ctx->local_mac, 6);
	frame[12] = 0x88U;
	frame[13] = 0x09U; /* ETH_P_SLOW */
	frame[14] = 0x03U; /* OAM Subtype */

	flags = 0x0008U; /* local_evaluating */
	if (ctx->oam_remote_seen)
		flags = 0x0050U; /* local_stable | remote_stable */
	oam_put_be16(&frame[15], flags);
	frame[17] = code;

	if (payload && payload_len > 0)
		memcpy(&frame[18], payload, payload_len);
	if (len < 60U)
		len = 60U;

#ifdef __linux__
	if (ctx->oam_fd >= 0) {
		struct sockaddr_ll sll;
		ssize_t n;

		memset(&sll, 0, sizeof(sll));
		sll.sll_family = AF_PACKET;
		sll.sll_ifindex = ctx->oam_ifindex;
		sll.sll_halen = 6;
		memcpy(sll.sll_addr, g_slow_proto_mac, 6);

		n = sendto(ctx->oam_fd, frame, len, 0,
			   (struct sockaddr *)&sll, sizeof(sll));
		if (n > 0)
			ctx->tx_messages++;
		return n < 0 ? -errno : 0;
	}
#endif
	if (ctx->oam_fd >= 0) {
		ssize_t n = write(ctx->oam_fd, frame, len);

		if (n > 0)
			ctx->tx_messages++;
		return n < 0 ? -errno : 0;
	}
	return 0;
}

static void oam_send_info_pdu(struct zte_pond_ctx *ctx, const uint8_t *remote_tlv)
{
	uint8_t body[128];
	size_t off = 0;

	memset(body, 0, sizeof(body));
	/* Local Info TLV (16 bytes) */
	body[off + 0] = 0x01U;
	body[off + 1] = 16U;
	body[off + 2] = 0x01U; /* OAM v1 */
	oam_put_be16(&body[off + 3], ctx->oam_local_rev);
	body[off + 5] = 0x00U; /* State: Mux=fwd, Parser=fwd */
	body[off + 6] = 0x11U; /* Active + Unidir=0 + VarRetrieval=1 */
	oam_put_be16(&body[off + 7], 1518U);
	memcpy(&body[off + 9], ctx->cfg.ctc_oui, 3);
	body[off + 12] = 0x27U;
	body[off + 13] = 0x91U;
	body[off + 14] = 0x33U;
	body[off + 15] = 0x01U;
	off += 16U;

	if (remote_tlv) {
		body[off + 0] = 0x02U;
		body[off + 1] = 16U;
		memcpy(&body[off + 2], remote_tlv + 2U, 14U);
		off += 16U;
	}

	if (strcasecmp(ctx->cfg.oam_profile, "ieee") != 0) {
		/* CTC Extended OAM Info TLV (advertise CTC 3.0 / 2.1 / 2.0) */
		body[off + 0] = 0xfeU;
		body[off + 1] = 19U;
		memcpy(&body[off + 2], ctx->cfg.ctc_oui, 3);
		body[off + 5] = 0x01U; /* Support extended OAM */
		body[off + 6] = 0x30U; /* Active version 3.0 */
		memcpy(&body[off + 7], ctx->cfg.ctc_oui, 3);
		body[off + 10] = 0x30U;
		memcpy(&body[off + 11], ctx->cfg.ctc_oui, 3);
		body[off + 14] = 0x21U;
		memcpy(&body[off + 15], ctx->cfg.ctc_oui, 3);
		body[off + 18] = 0x20U;
		off += 19U;
	}

	body[off++] = 0x00U; /* End-of-TLV marker */
	(void)oam_send_frame(ctx, 0x00U, body, off);
}

static void pad_fixed_ascii(uint8_t *dst, size_t len, const char *src)
{
	size_t n;

	memset(dst, 0, len);
	if (!src)
		return;
	n = strlen(src);
	if (n > len)
		n = len;
	memcpy(dst, src, n);
}

static void handle_ctc_ext_oam(struct zte_pond_ctx *ctx, const uint8_t *p, size_t len)
{
	uint8_t opcode;

	if (len < 4U)
		return;
	opcode = p[3];

	if (opcode == 0x0aU && len >= 7U) {
		/* CTC ONU Authentication (Opcode 0x0A) */
		uint8_t auth_code = p[4];

		if (auth_code == 0x01U && len >= 8U) {
			uint8_t req_type = p[7];
			uint8_t resp[64];

			memset(resp, 0, sizeof(resp));
			memcpy(&resp[0], p, 3U);
			resp[3] = 0x0aU;
			if (req_type == 0x01U) {
				resp[4] = 0x02U; /* Auth Response */
				oam_put_be16(&resp[5], 37U);
				resp[7] = 0x01U; /* LOID + Password */
				pad_fixed_ascii(&resp[8], 24U, ctx->cfg.loid);
				pad_fixed_ascii(&resp[32], 12U, ctx->cfg.loid_passwd);
				(void)oam_send_frame(ctx, 0xfeU, resp, 44U);
				zte_secure_zero(resp, sizeof(resp));
			} else {
				resp[4] = 0x04U; /* Auth NAK -> request LOID mode 0x01 */
				oam_put_be16(&resp[5], 1U);
				resp[7] = 0x01U;
				(void)oam_send_frame(ctx, 0xfeU, resp, 8U);
			}
		} else if (auth_code == 0x03U && len >= 8U) {
			uint8_t res = p[7];

			if (res == 0x00U)
				ctx->auth_status = 1;
			else if (res == 0x01U)
				ctx->auth_status = 2;
			else if (res == 0x02U)
				ctx->auth_status = 3;
			else
				ctx->auth_status = 4;
			ctx->auth_status_dirty = true;
			if (ctx->auth_status == 1) {
				ctx->service_ready = true;
				ctx->datapath_dirty = true;
				ctx->datapath_due_ms = zte_mono_ms();
				snprintf(ctx->backend_state, sizeof(ctx->backend_state), "ready");
			}
			zte_pond_log_event(ctx, "oam", "CTC LOID auth result=%u (%s)",
					   (unsigned int)res,
					   zte_auth_meaning_str(ctx->auth_status));
		}
		return;
	}

	if (opcode == 0x01U) {
		/* Extended Variable Request -> Extended Variable Response (0x02) */
		uint8_t resp[512];
		size_t roff = 4U, pos = 4U;

		memcpy(&resp[0], p, 3U);
		resp[3] = 0x02U;

		while (pos + 3U <= len && roff + 64U < sizeof(resp)) {
			uint8_t branch = p[pos];
			uint16_t leaf = oam_be16(&p[pos + 1]);

			pos += 3U;
			if (branch == 0x00U)
				break;
			if (branch == 0xc9U || branch == 0x09U) {
				if (pos < len)
					pos += 1U + p[pos];
				continue;
			}

			resp[roff++] = branch;
			oam_put_be16(&resp[roff], leaf);
			if (branch == 0xc7U && leaf == 0x0001U) {
				resp[roff++] = 38U;
				pad_fixed_ascii(&resp[roff], 4U, ctx->cfg.vendor_id);
				pad_fixed_ascii(&resp[roff + 4], 4U, ctx->cfg.equipment_id);
				memcpy(&resp[roff + 8], ctx->local_mac, 6U);
				pad_fixed_ascii(&resp[roff + 14], 8U, ctx->cfg.hw_ver);
				pad_fixed_ascii(&resp[roff + 22], 16U, ctx->cfg.sw_ver_a);
				roff += 38U;
			} else if (branch == 0xc7U && leaf == 0x0002U) {
				resp[roff++] = 16U;
				pad_fixed_ascii(&resp[roff], 16U, ctx->cfg.sw_ver_a);
				roff += 16U;
			} else if (branch == 0xc7U && leaf == 0x0003U) {
				resp[roff++] = 8U;
				resp[roff + 0] = 'Z';
				resp[roff + 1] = 'T';
				resp[roff + 2] = 0x27U;
				resp[roff + 3] = 0x91U;
				resp[roff + 4] = 0x33U;
				resp[roff + 5] = 0x01U;
				resp[roff + 6] = 0x20U;
				resp[roff + 7] = 0x26U;
				roff += 8U;
			} else if (branch == 0xc7U && leaf == 0x0004U) {
				resp[roff++] = 8U;
				resp[roff + 0] = 0x01U; /* GE supported */
				resp[roff + 1] = ctx->cfg.ge_ports ? ctx->cfg.ge_ports : 4U;
				memset(&resp[roff + 2], 0, 6U);
				roff += 8U;
			} else {
				resp[roff++] = 0x86U; /* Attribute unsupported indicator */
			}
		}
		resp[roff++] = 0x00U;
		(void)oam_send_frame(ctx, 0xfeU, resp, roff);
		return;
	}

	if (opcode == 0x03U) {
		/* Extended Variable Set Request -> Set Response (0x04) */
		uint8_t resp[256];
		size_t roff = 4U, pos = 4U;

		memcpy(&resp[0], p, 3U);
		resp[3] = 0x04U;

		while (pos + 4U <= len && roff + 8U < sizeof(resp)) {
			uint8_t branch = p[pos];
			uint16_t leaf = oam_be16(&p[pos + 1]);
			uint8_t w = p[pos + 3];

			if (branch == 0x00U)
				break;
			if (branch == 0xc9U || branch == 0x09U) {
				/* Port index object context: [branch][leaf:2][width=1][port] */
				if (w < 0x80U && pos + 4U + w <= len) {
					memcpy(&resp[roff], &p[pos], 4U + w);
					roff += 4U + w;
					pos += 4U + w;
					continue;
				}
				break;
			}
			if (w >= 0x80U) {
				pos += 4U;
				continue;
			}
			if (pos + 4U + w > len)
				break;

			if (branch == 0xc7U && leaf == 0x0021U && w >= 1U) {
				/* CTC Port VLAN configuration */
				uint8_t vmode = p[pos + 4];

				if (vmode == 1U && w >= 5U) {
					/* Tag mode: [mode=1][tpid:2][tci:2] */
					uint16_t vid = oam_be16(&p[pos + 7]) & 0x0fffU;

					if (vid >= 1U && vid <= 4094U &&
					    ctx->unicast_vid_cnt < 16U) {
						ctx->unicast_vids[ctx->unicast_vid_cnt++] = vid;
						ctx->vlan_rule_count++;
					}
				} else if (vmode == 2U && w >= 9U) {
					/* Translation mode: [mode=2][def_tpid:2][def_tci:2][old_tpid:2][old_tci:2][new_tpid:2][new_tci:2] */
					size_t p_off = pos + 9U;

					while (p_off + 8U <= pos + 4U + w) {
						uint16_t u_vid = oam_be16(&p[p_off + 2]) & 0x0fffU;
						uint16_t a_vid = oam_be16(&p[p_off + 6]) & 0x0fffU;

						if (u_vid >= 1U && u_vid <= 4094U &&
						    a_vid >= 1U && a_vid <= 4094U &&
						    ctx->flow_count < ZTE_PON_MAX_FLOWS) {
							ctx->flows[ctx->flow_count++] = (struct zte_pon_flow){
								.alloc_id = 0,
								.gem_id = 0,
								.uni_vid = u_vid,
								.ani_vid = a_vid,
								.pbit_mask = 0xffU,
								.vlan_act = (u_vid == a_vid) ?
									    ZTE_PON_VLAN_PASS :
									    ZTE_PON_VLAN_TRANSLATE,
							};
							ctx->vlan_rule_count++;
						}
						p_off += 8U;
					}
				}
				ctx->datapath_dirty = true;
				ctx->datapath_due_ms = zte_mono_ms() + 100ULL;
			}

			resp[roff + 0] = branch;
			oam_put_be16(&resp[roff + 1], leaf);
			resp[roff + 3] = 0x80U; /* Set OK */
			roff += 4U;
			pos += 4U + w;
		}
		resp[roff++] = 0x00U;
		(void)oam_send_frame(ctx, 0xfeU, resp, roff);
	}
}

void zte_oam_process_frame(struct zte_pond_ctx *ctx, const uint8_t *buf, size_t len)
{
	uint8_t code;

	if (!ctx || !buf || len < 18U)
		return;
	if (buf[12] != 0x88U || buf[13] != 0x09U || buf[14] != 0x03U)
		return;
	if (memcmp(&buf[6], ctx->local_mac, 6) == 0)
		return;

	ctx->rx_messages++;
	memcpy(ctx->oam_olt_mac, &buf[6], 6);
	code = buf[17];

	if (code == 0x00U) {
		const uint8_t *p = &buf[18];
		size_t rem = len - 18U;
		const uint8_t *peer_local = NULL;

		while (rem >= 2U && p[0] != 0x00U) {
			uint8_t t = p[0], l = p[1];

			if (l < 2U || l > rem)
				break;
			if (t == 0x01U && l >= 16U)
				peer_local = p;
			else if (t == 0xfeU && l >= 7U)
				ctx->oam_ctc_supported = true;
			p += l;
			rem -= l;
		}
		if (peer_local) {
			bool first = !ctx->oam_discovery_complete;

			ctx->oam_remote_seen = true;
			ctx->oam_discovery_complete = true;
			ctx->channel_available = true;
			oam_send_info_pdu(ctx, peer_local);
			ctx->next_oam_keepalive_ms = zte_mono_ms() + 1000ULL;
			if (first) {
				zte_pond_log_event(ctx, "oam",
						   "EPON OAM discovery complete (CTC=%u)",
						   ctx->oam_ctc_supported ? 1U : 0U);
				if (strcasecmp(ctx->cfg.oam_profile, "ieee") == 0) {
					ctx->service_ready = true;
					ctx->datapath_dirty = true;
					ctx->datapath_due_ms = zte_mono_ms();
					snprintf(ctx->backend_state,
						 sizeof(ctx->backend_state), "ready");
				} else {
					snprintf(ctx->backend_state,
						 sizeof(ctx->backend_state), "oam_auth");
				}
			}
		}
	} else if (code == 0xfeU && len >= 22U) {
		handle_ctc_ext_oam(ctx, &buf[18], len - 18U);
	}
}

int zte_oam_handle_rx(struct zte_pond_ctx *ctx)
{
	uint8_t buf[1600];

	if (!ctx || ctx->oam_fd < 0)
		return 0;

	for (;;) {
		ssize_t n = read(ctx->oam_fd, buf, sizeof(buf));

		if (n < 0) {
			if (errno == EINTR)
				continue;
			if (errno == EAGAIN || errno == EWOULDBLOCK)
				break;
			return -errno;
		}
		if (n == 0)
			break;
		zte_oam_process_frame(ctx, buf, (size_t)n);
	}
	return 0;
}

void zte_oam_periodic(struct zte_pond_ctx *ctx, uint64_t now_ms)
{
	if (!ctx || ctx->oam_fd < 0 || !ctx->channel_available)
		return;
	if (now_ms >= ctx->next_oam_keepalive_ms) {
		oam_send_info_pdu(ctx, NULL);
		ctx->next_oam_keepalive_ms = now_ms + 1000ULL;
	}
}
