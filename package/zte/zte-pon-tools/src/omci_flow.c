/* SPDX-License-Identifier: GPL-2.0-only */
#include "zte_pond.h"

#include <dirent.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

static inline uint16_t flow_be16(const uint8_t *p)
{
	return (uint16_t)(((uint16_t)p[0] << 8) | p[1]);
}

static inline uint32_t flow_be32(const uint8_t *p)
{
	return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) |
	       ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}

static void add_vid_unique(uint16_t *arr, uint8_t *cnt, uint8_t cap, uint16_t vid)
{
	uint8_t i;

	if (vid < 1U || vid > 4094U)
		return;
	for (i = 0; i < *cnt; i++) {
		if (arr[i] == vid)
			return;
	}
	if (*cnt < cap)
		arr[(*cnt)++] = vid;
}

bool zte_pon_vlan_subif_exists(const char *netdev, uint16_t vid)
{
	const char *root = getenv("ZTE_PON_SYS_NET_DIR");
	char path[256];
	struct stat st;

	if (!netdev || !*netdev || vid < 1U || vid > 4094U)
		return false;
	if (!root || !*root)
		root = "/sys/class/net";
	snprintf(path, sizeof(path), "%s/%s.%u", root, netdev, (unsigned int)vid);
	return stat(path, &st) == 0;
}

uint32_t zte_pon_scan_subif_hash(const char *netdev)
{
	const char *root = getenv("ZTE_PON_SYS_NET_DIR");
	char prefix[32];
	size_t plen;
	DIR *dir;
	struct dirent *de;
	uint32_t h = 2166136261U;

	if (!netdev || !*netdev)
		return h;
	if (!root || !*root)
		root = "/sys/class/net";
	snprintf(prefix, sizeof(prefix), "%s.", netdev);
	plen = strlen(prefix);

	dir = opendir(root);
	if (!dir)
		return h;
	while ((de = readdir(dir)) != NULL) {
		if (strncmp(de->d_name, prefix, plen) == 0) {
			unsigned long v = strtoul(de->d_name + plen, NULL, 10);

			if (v >= 1UL && v <= 4094UL) {
				h ^= (uint32_t)v;
				h *= 16777619U;
			}
		}
	}
	closedir(dir);
	return h;
}

struct ext_vlan_map {
	uint16_t uni_vid;
	uint16_t ani_vid;
	uint8_t vlan_act;
	uint8_t flt_pbit_mask;
};

static size_t parse_me171_rules(const struct zte_pond_ctx *ctx,
				const struct zte_omci_table *tbl,
				struct ext_vlan_map *out, size_t cap,
				uint16_t *uni_vids, uint8_t *uni_vid_cnt)
{
	size_t i, n = 0;

	if (!tbl)
		return 0;

	for (i = 0; i < tbl->row_count; i++) {
		const uint8_t *row = tbl->rows[i].data;
		uint32_t w0, w1, w2, w3;
		uint8_t flt_out_prio, flt_in_prio, rm_tags, trt_out_prio, trt_in_prio;
		uint16_t flt_in_vid, trt_out_vid, trt_in_vid;
		struct ext_vlan_map m;
		size_t k;
		bool dup = false;

		if (tbl->rows[i].data_len != 16U)
			continue;

		w0 = flow_be32(&row[0]);
		w1 = flow_be32(&row[4]);
		w2 = flow_be32(&row[8]);
		w3 = flow_be32(&row[12]);

		flt_out_prio = (uint8_t)((w0 >> 28) & 0xfU);
		flt_in_prio  = (uint8_t)((w1 >> 28) & 0xfU);
		flt_in_vid   = (uint16_t)((w1 >> 15) & 0x1fffU);
		rm_tags      = (uint8_t)((w2 >> 30) & 0x3U);
		trt_out_prio = (uint8_t)((w2 >> 16) & 0xfU);
		trt_out_vid  = (uint16_t)((w2 >> 3) & 0x1fffU);
		trt_in_prio  = (uint8_t)((w3 >> 16) & 0xfU);
		trt_in_vid   = (uint16_t)((w3 >> 3) & 0x1fffU);

		/* Skip discard rules and default catch-all no-op rules */
		if (rm_tags == 3U)
			continue;
		if (flt_out_prio == 14U || flt_in_prio == 14U)
			continue;

		memset(&m, 0, sizeof(m));
		m.flt_pbit_mask = (flt_in_prio <= 7U) ?
				  (uint8_t)(1U << flt_in_prio) : 0xffU;

		if (flt_out_prio == 15U && flt_in_prio == 15U) {
			/* Untagged UNI rule -> Push single tag V */
			uint16_t target_v = (trt_in_prio != 15U) ? trt_in_vid :
					    ((trt_out_prio != 15U) ? trt_out_vid : 0U);

			if (rm_tags == 0U && target_v >= 1U && target_v <= 4094U) {
				add_vid_unique(uni_vids, uni_vid_cnt, 16U, target_v);
				if (zte_pon_vlan_subif_exists(ctx->cfg.netdev, target_v)) {
					m.uni_vid = target_v;
					m.ani_vid = target_v;
					m.vlan_act = ZTE_PON_VLAN_PASS;
				} else {
					m.uni_vid = ZTE_PON_VLAN_UNTAGGED;
					m.ani_vid = target_v;
					m.vlan_act = ZTE_PON_VLAN_PUSH_ANI;
				}
			} else {
				continue;
			}
		} else if (flt_out_prio == 15U && flt_in_vid >= 1U && flt_in_vid <= 4094U) {
			/* Single-tagged UNI rule (VID = flt_in_vid) */
			uint16_t u = flt_in_vid;
			uint16_t a = u;

			if (rm_tags == 1U && trt_in_prio != 15U) {
				if (trt_in_vid >= 1U && trt_in_vid <= 4094U)
					a = trt_in_vid;
				else if (trt_in_vid == 4096U || trt_in_vid == 4097U)
					a = u;
				else
					continue;
			} else if (rm_tags == 1U && trt_out_prio != 15U &&
				   trt_out_vid >= 1U && trt_out_vid <= 4094U) {
				a = trt_out_vid;
			} else if (rm_tags == 0U && trt_in_prio == 15U && trt_out_prio == 15U) {
				a = u;
			} else {
				continue;
			}

			add_vid_unique(uni_vids, uni_vid_cnt, 16U, u);
			add_vid_unique(uni_vids, uni_vid_cnt, 16U, a);
			m.uni_vid = u;
			m.ani_vid = a;
			m.vlan_act = (u == a) ? ZTE_PON_VLAN_PASS : ZTE_PON_VLAN_TRANSLATE;
		} else {
			continue;
		}

		for (k = 0; k < n; k++) {
			if (out[k].uni_vid == m.uni_vid &&
			    out[k].ani_vid == m.ani_vid &&
			    out[k].vlan_act == m.vlan_act) {
				out[k].flt_pbit_mask |= m.flt_pbit_mask;
				dup = true;
				break;
			}
		}
		if (!dup && n < cap)
			out[n++] = m;
	}

	return n;
}

static void add_resolved_flow(struct zte_pon_flow *flows, uint32_t *cnt,
			      struct zte_pon_flow f)
{
	uint32_t i;

	for (i = 0; i < *cnt; i++) {
		if (flows[i].multicast == f.multicast &&
		    flows[i].alloc_id == f.alloc_id &&
		    flows[i].gem_id == f.gem_id &&
		    flows[i].uni_vid == f.uni_vid &&
		    flows[i].ani_vid == f.ani_vid &&
		    flows[i].vlan_act == f.vlan_act) {
			flows[i].pbit_mask |= f.pbit_mask;
			flows[i].aes_enable |= f.aes_enable;
			return;
		}
	}
	if (*cnt < ZTE_PON_MAX_FLOWS)
		flows[(*cnt)++] = f;
}

void zte_omci_resolve_flows(struct zte_pond_ctx *ctx)
{
	struct { uint16_t eid; uint16_t alloc; } tconts[32];
	size_t ntcont = 0;
	struct {
		uint16_t eid;
		uint16_t gem;
		uint16_t alloc;
		bool bidir;
		bool ds_ok;
		bool aes_us;
	} ctps[64];
	size_t nctp = 0;
	struct {
		uint16_t eid;
		uint16_t gem;
		uint16_t alloc;
		bool aes_us;
	} iwtps[64];
	size_t niwtp = 0;
	struct {
		uint16_t eid;
		uint16_t gem;
	} mc_iwtps[32];
	size_t nmc = 0;
	struct {
		uint16_t mapper_eid;
		uint16_t tp_ptr;
		uint16_t gem;
		uint16_t alloc;
		uint8_t pbit_mask;
		bool aes_us;
	} mappers[64];
	size_t nmapper = 0;
	struct {
		uint16_t bp_eid;
		uint16_t bridge_id;
		uint8_t tp_type;
		uint16_t tp_ptr;
		uint16_t vf_vids[12];
		uint8_t vf_cnt;
	} bps[64];
	size_t nbp = 0;

	struct zte_pon_flow out_flows[ZTE_PON_MAX_FLOWS];
	uint32_t nflows = 0;
	bool bound_from_171 = false;
	size_t i, j, k;

	ctx->tcont_count = 0;
	ctx->gem_port_count = 0;
	ctx->gem_iwtp_count = 0;
	ctx->vlan_rule_count = 0;
	ctx->unicast_vid_cnt = 0;
	ctx->mcast_vid_cnt = 0;
	ctx->igmp_vid_cnt = 0;

	/* 1. Active T-CONTs (ME 262) */
	for (i = 0; i < ctx->mib_count; i++) {
		const struct zte_omci_me *e = &ctx->mibs[i];
		uint16_t alloc;

		if (!e->used || e->class_id != 262)
			continue;
		alloc = flow_be16(e->attrs[1].val);
		if (alloc != 0U && alloc != 0x00ffU && alloc != 0xffffU && ntcont < 32U) {
			tconts[ntcont].eid = e->entity_id;
			tconts[ntcont].alloc = alloc;
			ntcont++;
		}
	}
	ctx->tcont_count = (uint16_t)ntcont;

	/* 2. GEM Port Network CTP (ME 268) */
	for (i = 0; i < ctx->mib_count; i++) {
		const struct zte_omci_me *e = &ctx->mibs[i];
		uint16_t gem, tc_ptr, alloc = 0;
		uint8_t dir, ring;
		bool has_tc = false;

		if (!e->used || e->class_id != 268)
			continue;
		ctx->gem_port_count++;
		gem = flow_be16(e->attrs[1].val);
		tc_ptr = flow_be16(e->attrs[2].val);
		dir = e->attrs[3].val[0];
		ring = e->attrs[10].val[0];

		for (j = 0; j < ntcont; j++) {
			if (tconts[j].eid == tc_ptr) {
				alloc = tconts[j].alloc;
				has_tc = true;
				break;
			}
		}
		if (nctp < 64U) {
			ctps[nctp].eid = e->entity_id;
			ctps[nctp].gem = gem;
			ctps[nctp].alloc = alloc;
			ctps[nctp].bidir = has_tc && (dir == 3U || dir == 2U);
			ctps[nctp].ds_ok = (dir == 1U || dir == 3U);
			ctps[nctp].aes_us = (ring == 1U);
			nctp++;
		}
	}

	/* 3. GEM IWTP (ME 266) & Multicast GEM IWTP (ME 281) */
	for (i = 0; i < ctx->mib_count; i++) {
		const struct zte_omci_me *e = &ctx->mibs[i];
		uint16_t ctp_ptr;

		if (!e->used)
			continue;
		if (e->class_id == 266) {
			ctx->gem_iwtp_count++;
			ctp_ptr = flow_be16(e->attrs[1].val);
			for (j = 0; j < nctp; j++) {
				if (ctps[j].eid == ctp_ptr && ctps[j].bidir && niwtp < 64U) {
					iwtps[niwtp].eid = e->entity_id;
					iwtps[niwtp].gem = ctps[j].gem;
					iwtps[niwtp].alloc = ctps[j].alloc;
					iwtps[niwtp].aes_us = ctps[j].aes_us;
					niwtp++;
				}
			}
		} else if (e->class_id == 281) {
			const struct zte_omci_table *mt = zte_omci_get_table(ctx, e, 9);

			ctp_ptr = flow_be16(e->attrs[1].val);
			for (j = 0; j < nctp; j++) {
				if (ctps[j].eid == ctp_ptr && ctps[j].ds_ok && nmc < 32U) {
					mc_iwtps[nmc].eid = e->entity_id;
					mc_iwtps[nmc].gem = ctps[j].gem;
					nmc++;
				}
			}
			if (mt) {
				for (j = 0; j < mt->row_count && nmc < 32U; j++) {
					if (mt->rows[j].data_len >= 2U) {
						uint16_t mg = flow_be16(mt->rows[j].data);

						if (mg > 0U && mg != 0xffffU) {
							mc_iwtps[nmc].eid = e->entity_id;
							mc_iwtps[nmc].gem = mg;
							nmc++;
						}
					}
				}
			}
		}
	}

	/* 4. IEEE 802.1p Mapper Service Profile (ME 130) */
	for (i = 0; i < ctx->mib_count; i++) {
		const struct zte_omci_me *e = &ctx->mibs[i];
		uint8_t pbit;

		if (!e->used || e->class_id != 130)
			continue;
		for (pbit = 0; pbit < 8U; pbit++) {
			uint16_t iw_ptr = flow_be16(e->attrs[2U + pbit].val);

			if (iw_ptr == 0U || iw_ptr == 0xffffU)
				continue;
			for (j = 0; j < niwtp; j++) {
				if (iwtps[j].eid != iw_ptr)
					continue;
				for (k = 0; k < nmapper; k++) {
					if (mappers[k].mapper_eid == e->entity_id &&
					    mappers[k].gem == iwtps[j].gem &&
					    mappers[k].alloc == iwtps[j].alloc) {
						mappers[k].pbit_mask |= (uint8_t)(1U << pbit);
						break;
					}
				}
				if (k == nmapper && nmapper < 64U) {
					mappers[nmapper].mapper_eid = e->entity_id;
					mappers[nmapper].tp_ptr = flow_be16(e->attrs[1].val);
					mappers[nmapper].gem = iwtps[j].gem;
					mappers[nmapper].alloc = iwtps[j].alloc;
					mappers[nmapper].pbit_mask = (uint8_t)(1U << pbit);
					mappers[nmapper].aes_us = iwtps[j].aes_us;
					nmapper++;
				}
			}
		}
	}

	/* 5. MAC Bridge Port Config Data (ME 47) + VLAN Tagging Filter Data (ME 84) */
	for (i = 0; i < ctx->mib_count && nbp < 64U; i++) {
		const struct zte_omci_me *e = &ctx->mibs[i];
		const struct zte_omci_me *vf;

		if (!e->used || e->class_id != 47)
			continue;
		memset(&bps[nbp], 0, sizeof(bps[nbp]));
		bps[nbp].bp_eid = e->entity_id;
		bps[nbp].bridge_id = flow_be16(e->attrs[1].val);
		bps[nbp].tp_type = e->attrs[3].val[0];
		bps[nbp].tp_ptr = flow_be16(e->attrs[4].val);

		vf = zte_omci_find_me_const(ctx, 84, e->entity_id);
		if (vf) {
			uint8_t nent = vf->attrs[3].val[0];

			if (nent > 12U)
				nent = 12U;
			for (j = 0; j < nent; j++) {
				uint16_t vid = flow_be16(&vf->attrs[1].val[j * 2U]) & 0x0fffU;

				if (vid >= 1U && vid <= 4094U) {
					bps[nbp].vf_vids[bps[nbp].vf_cnt++] = vid;
					if (bps[nbp].tp_type == 6U)
						add_vid_unique(ctx->mcast_vids, &ctx->mcast_vid_cnt, 16U, vid);
					else
						add_vid_unique(ctx->unicast_vids, &ctx->unicast_vid_cnt, 16U, vid);
				}
			}
		}
		nbp++;
	}

	/* 6. Multicast Operations Profile (ME 309) IGMP/MC VLAN discovery */
	for (i = 0; i < ctx->mib_count; i++) {
		const struct zte_omci_me *e = &ctx->mibs[i];
		uint16_t up_vid, dn_vid;
		const struct zte_omci_table *t7;

		if (!e->used || e->class_id != 309)
			continue;
		up_vid = flow_be16(e->attrs[4].val) & 0x0fffU;
		if (up_vid >= 1U && up_vid <= 4094U)
			add_vid_unique(ctx->igmp_vids, &ctx->igmp_vid_cnt, 16U, up_vid);
		if (e->attrs[16].val[0] != 0U) {
			dn_vid = flow_be16(&e->attrs[16].val[1]) & 0x0fffU;
			if (dn_vid >= 1U && dn_vid <= 4094U)
				add_vid_unique(ctx->mcast_vids, &ctx->mcast_vid_cnt, 16U, dn_vid);
		}
		t7 = zte_omci_get_table(ctx, e, 7);
		if (t7) {
			for (j = 0; j < t7->row_count; j++) {
				if (t7->rows[j].data_len >= 6U) {
					uint16_t sv = flow_be16(&t7->rows[j].data[4]) & 0x0fffU;

					add_vid_unique(ctx->mcast_vids, &ctx->mcast_vid_cnt, 16U, sv);
				}
			}
		}
	}

	/* 7. ME 171 (Extended VLAN Tagging Operation) 3-mode VLAN solver */
	for (i = 0; i < ctx->mib_count; i++) {
		const struct zte_omci_me *e = &ctx->mibs[i];
		const struct zte_omci_table *tbl;
		struct ext_vlan_map maps[16];
		size_t nmap, m;
		uint8_t assoc_type;
		uint16_t assoc_ptr;

		if (!e->used || e->class_id != 171)
			continue;
		tbl = zte_omci_get_table(ctx, e, 6);
		if (!tbl || tbl->row_count == 0U)
			continue;
		ctx->vlan_rule_count = (uint16_t)(ctx->vlan_rule_count + tbl->row_count);
		nmap = parse_me171_rules(ctx, tbl, maps, 16U,
					 ctx->unicast_vids, &ctx->unicast_vid_cnt);
		if (nmap == 0U)
			continue;

		assoc_type = e->attrs[1].val[0];
		assoc_ptr = flow_be16(e->attrs[7].val);

		/*
		 * ITU-T G.988 §9.3.13 ME 171 Association type:
		 *   0 = MAC bridge port config data (ME 47)
		 *   1 = IEEE 802.1p mapper service profile (ME 130)
		 *   2 = PPTP Ethernet UNI (ME 11 -> ME 47 tp_type 1 or direct ME 130 tp_ptr)
		 *   5 = GEM interworking TP (ME 266)
		 *  10 = VEIP (ME 329 -> ME 47 tp_type 11 or direct ME 130 tp_ptr)
		 */
		if (assoc_type == 1U) {
			/* Directly bound to 802.1p Mapper */
			for (j = 0; j < nmapper; j++) {
				if (mappers[j].mapper_eid != assoc_ptr)
					continue;
				for (m = 0; m < nmap; m++) {
					struct zte_pon_flow f = {
						.alloc_id = mappers[j].alloc,
						.gem_id = mappers[j].gem,
						.uni_vid = maps[m].uni_vid,
						.ani_vid = maps[m].ani_vid,
						.pbit_mask = mappers[j].pbit_mask & maps[m].flt_pbit_mask,
						.vlan_act = maps[m].vlan_act,
						.multicast = 0,
						.aes_enable = mappers[j].aes_us ? 1U : 0U,
					};
					if (!f.pbit_mask)
						f.pbit_mask = mappers[j].pbit_mask;
					add_resolved_flow(out_flows, &nflows, f);
					bound_from_171 = true;
				}
			}
		} else if (assoc_type == 5U) {
			/* Directly bound to GEM IWTP */
			for (j = 0; j < niwtp; j++) {
				if (iwtps[j].eid != assoc_ptr)
					continue;
				for (m = 0; m < nmap; m++) {
					struct zte_pon_flow f = {
						.alloc_id = iwtps[j].alloc,
						.gem_id = iwtps[j].gem,
						.uni_vid = maps[m].uni_vid,
						.ani_vid = maps[m].ani_vid,
						.pbit_mask = maps[m].flt_pbit_mask,
						.vlan_act = maps[m].vlan_act,
						.multicast = 0,
						.aes_enable = iwtps[j].aes_us ? 1U : 0U,
					};
					add_resolved_flow(out_flows, &nflows, f);
					bound_from_171 = true;
				}
			}
		} else {
			bool is_veip = (assoc_type == 10U || assoc_type == 11U);
			bool is_pptp = (assoc_type == 2U);
			bool matched_via_bp = false;

			/* Bound to Bridge Port (0), VEIP (10/11), or PPTP UNI (2): trace via Bridge */
			for (j = 0; j < nbp; j++) {
				bool bp_match = false;

				if (assoc_type == 0U && bps[j].bp_eid == assoc_ptr) {
					bp_match = true;
				} else if ((is_veip && bps[j].tp_type == 11U) ||
					   (is_pptp && bps[j].tp_type == 1U)) {
					if (bps[j].tp_ptr == assoc_ptr ||
					    (is_veip &&
					     (assoc_ptr == 0x0101U || assoc_ptr == 0x0001U || assoc_ptr == 0x0a01U) &&
					     (bps[j].tp_ptr == 0x0101U || bps[j].tp_ptr == 0x0001U || bps[j].tp_ptr == 0x0a01U)))
						bp_match = true;
				}
				if (!bp_match)
					continue;

				/* Find ANI-side Bridge Ports (tp_type 3=Mapper, 5=GEM IWTP) on same bridge */
				for (k = 0; k < nbp; k++) {
					size_t x;

					if (bps[k].bridge_id != bps[j].bridge_id)
						continue;
					if (bps[k].tp_type != 3U && bps[k].tp_type != 5U)
						continue;

					for (m = 0; m < nmap; m++) {
						/* If ANI BP has ME 84 filter list, intersect with ani_vid! */
						if (bps[k].vf_cnt > 0U) {
							bool allowed = false;
							uint8_t vi;

							for (vi = 0; vi < bps[k].vf_cnt; vi++) {
								if (bps[k].vf_vids[vi] == maps[m].ani_vid) {
									allowed = true;
									break;
								}
							}
							if (!allowed)
								continue;
						}

						if (bps[k].tp_type == 3U) {
							for (x = 0; x < nmapper; x++) {
								if (mappers[x].mapper_eid != bps[k].tp_ptr)
									continue;
								struct zte_pon_flow f = {
									.alloc_id = mappers[x].alloc,
									.gem_id = mappers[x].gem,
									.uni_vid = maps[m].uni_vid,
									.ani_vid = maps[m].ani_vid,
									.pbit_mask = mappers[x].pbit_mask & maps[m].flt_pbit_mask,
									.vlan_act = maps[m].vlan_act,
									.multicast = 0,
									.aes_enable = mappers[x].aes_us ? 1U : 0U,
								};
								if (!f.pbit_mask)
									f.pbit_mask = mappers[x].pbit_mask;
								add_resolved_flow(out_flows, &nflows, f);
								bound_from_171 = true;
								matched_via_bp = true;
							}
						} else if (bps[k].tp_type == 5U) {
							for (x = 0; x < niwtp; x++) {
								if (iwtps[x].eid != bps[k].tp_ptr)
									continue;
								struct zte_pon_flow f = {
									.alloc_id = iwtps[x].alloc,
									.gem_id = iwtps[x].gem,
									.uni_vid = maps[m].uni_vid,
									.ani_vid = maps[m].ani_vid,
									.pbit_mask = maps[m].flt_pbit_mask,
									.vlan_act = maps[m].vlan_act,
									.multicast = 0,
									.aes_enable = iwtps[x].aes_us ? 1U : 0U,
								};
								add_resolved_flow(out_flows, &nflows, f);
								bound_from_171 = true;
								matched_via_bp = true;
							}
						}
					}
				}
			}

			/* Direct bridge-less VEIP/PPTP -> ME 130 (802.1p Mapper TP pointer) topology */
			if (!matched_via_bp && (is_veip || is_pptp)) {
				for (j = 0; j < nmapper; j++) {
					uint16_t tp = mappers[j].tp_ptr;
					bool tp_match = (tp == assoc_ptr);

					if (!tp_match && is_veip &&
					    (assoc_ptr == 0x0101U || assoc_ptr == 0x0001U || assoc_ptr == 0x0a01U) &&
					    (tp == 0x0101U || tp == 0x0001U || tp == 0x0a01U))
						tp_match = true;
					if (!tp_match)
						continue;
					for (m = 0; m < nmap; m++) {
						struct zte_pon_flow f = {
							.alloc_id = mappers[j].alloc,
							.gem_id = mappers[j].gem,
							.uni_vid = maps[m].uni_vid,
							.ani_vid = maps[m].ani_vid,
							.pbit_mask = mappers[j].pbit_mask & maps[m].flt_pbit_mask,
							.vlan_act = maps[m].vlan_act,
							.multicast = 0,
							.aes_enable = mappers[j].aes_us ? 1U : 0U,
						};
						if (!f.pbit_mask)
							f.pbit_mask = mappers[j].pbit_mask;
						add_resolved_flow(out_flows, &nflows, f);
						bound_from_171 = true;
					}
				}
			}
		}
	}

	/* 8. Fallback when OLT provisions Bridge + ME 84 or direct Mapper/IWTP without ME 171 */
	if (!bound_from_171) {
		for (k = 0; k < nbp; k++) {
			size_t x;
			uint8_t vi;

			if (bps[k].tp_type == 3U) {
				for (x = 0; x < nmapper; x++) {
					if (mappers[x].mapper_eid != bps[k].tp_ptr)
						continue;
					if (bps[k].vf_cnt > 0U) {
						for (vi = 0; vi < bps[k].vf_cnt; vi++) {
							struct zte_pon_flow f = {
								.alloc_id = mappers[x].alloc,
								.gem_id = mappers[x].gem,
								.uni_vid = bps[k].vf_vids[vi],
								.ani_vid = bps[k].vf_vids[vi],
								.pbit_mask = mappers[x].pbit_mask,
								.vlan_act = ZTE_PON_VLAN_PASS,
								.multicast = 0,
								.aes_enable = mappers[x].aes_us ? 1U : 0U,
							};
							add_resolved_flow(out_flows, &nflows, f);
						}
					} else {
						struct zte_pon_flow f = {
							.alloc_id = mappers[x].alloc,
							.gem_id = mappers[x].gem,
							.uni_vid = ZTE_PON_VLAN_UNSPEC,
							.ani_vid = ZTE_PON_VLAN_UNSPEC,
							.pbit_mask = mappers[x].pbit_mask,
							.vlan_act = ZTE_PON_VLAN_PASS,
							.multicast = 0,
							.aes_enable = mappers[x].aes_us ? 1U : 0U,
						};
						add_resolved_flow(out_flows, &nflows, f);
					}
				}
			} else if (bps[k].tp_type == 5U) {
				for (x = 0; x < niwtp; x++) {
					if (iwtps[x].eid != bps[k].tp_ptr)
						continue;
					if (bps[k].vf_cnt > 0U) {
						for (vi = 0; vi < bps[k].vf_cnt; vi++) {
							struct zte_pon_flow f = {
								.alloc_id = iwtps[x].alloc,
								.gem_id = iwtps[x].gem,
								.uni_vid = bps[k].vf_vids[vi],
								.ani_vid = bps[k].vf_vids[vi],
								.pbit_mask = 0xffU,
								.vlan_act = ZTE_PON_VLAN_PASS,
								.multicast = 0,
								.aes_enable = iwtps[x].aes_us ? 1U : 0U,
							};
							add_resolved_flow(out_flows, &nflows, f);
						}
					} else {
						struct zte_pon_flow f = {
							.alloc_id = iwtps[x].alloc,
							.gem_id = iwtps[x].gem,
							.uni_vid = ZTE_PON_VLAN_UNSPEC,
							.ani_vid = ZTE_PON_VLAN_UNSPEC,
							.pbit_mask = 0xffU,
							.vlan_act = ZTE_PON_VLAN_PASS,
							.multicast = 0,
							.aes_enable = iwtps[x].aes_us ? 1U : 0U,
						};
						add_resolved_flow(out_flows, &nflows, f);
					}
				}
			}
		}

		/* Pure L3 / VEIP direct GEM IWTP without MAC Bridge */
		if (nflows == 0U) {
			size_t x;

			for (x = 0; x < niwtp; x++) {
				struct zte_pon_flow f = {
					.alloc_id = iwtps[x].alloc,
					.gem_id = iwtps[x].gem,
					.uni_vid = ZTE_PON_VLAN_UNSPEC,
					.ani_vid = ZTE_PON_VLAN_UNSPEC,
					.pbit_mask = 0xffU,
					.vlan_act = ZTE_PON_VLAN_PASS,
					.multicast = 0,
					.aes_enable = iwtps[x].aes_us ? 1U : 0U,
				};
				add_resolved_flow(out_flows, &nflows, f);
			}
		}
	}

	/* 9. Append Multicast GEM flows */
	for (i = 0; i < nmc; i++) {
		if (ctx->mcast_vid_cnt > 0U) {
			uint8_t vi;

			for (vi = 0; vi < ctx->mcast_vid_cnt; vi++) {
				struct zte_pon_flow f = {
					.alloc_id = 0,
					.gem_id = mc_iwtps[i].gem,
					.uni_vid = ctx->mcast_vids[vi],
					.ani_vid = ctx->mcast_vids[vi],
					.pbit_mask = 0xffU,
					.vlan_act = ZTE_PON_VLAN_PASS,
					.multicast = 1U,
					.aes_enable = 0,
				};
				add_resolved_flow(out_flows, &nflows, f);
			}
		} else {
			struct zte_pon_flow f = {
				.alloc_id = 0,
				.gem_id = mc_iwtps[i].gem,
				.uni_vid = ZTE_PON_VLAN_UNSPEC,
				.ani_vid = ZTE_PON_VLAN_UNSPEC,
				.pbit_mask = 0xffU,
				.vlan_act = ZTE_PON_VLAN_PASS,
				.multicast = 1U,
				.aes_enable = 0,
			};
			add_resolved_flow(out_flows, &nflows, f);
		}
	}

	memcpy(ctx->flows, out_flows, nflows * sizeof(out_flows[0]));
	ctx->flow_count = nflows;
	ctx->active_alloc_id = 0;
	ctx->active_gem_id = 0;
	ctx->service_ready = false;

	for (i = 0; i < nflows; i++) {
		if (!out_flows[i].multicast) {
			ctx->active_alloc_id = out_flows[i].alloc_id;
			ctx->active_gem_id = out_flows[i].gem_id;
			ctx->service_ready = (ctx->last_onu_state == 5U);
			break;
		}
	}

	zte_pond_log_event(ctx, "datapath",
			   "Solved %u flow(s) (tcont=%zu ctp=%zu iwtp=%zu mc=%zu map=%zu bp=%zu ready=%u)",
			   (unsigned int)nflows, ntcont, nctp, niwtp, nmc, nmapper, nbp,
			   ctx->service_ready ? 1U : 0U);
}

static const char *vlan_act_label(uint8_t act)
{
	switch (act) {
	case ZTE_PON_VLAN_TRANSLATE:
		return "translate";
	case ZTE_PON_VLAN_PUSH_ANI:
		return "push_ani";
	case ZTE_PON_VLAN_PASS:
	default:
		return "pass";
	}
}

static void append_vid_array(struct zte_strbuf *sb, const uint16_t *arr, uint8_t cnt)
{
	uint8_t i;

	sb_puts(sb, "[");
	for (i = 0; i < cnt; i++) {
		if (i > 0)
			sb_puts(sb, ",");
		sb_appendf(sb, "%u", (unsigned int)arr[i]);
	}
	sb_puts(sb, "]");
}

void zte_pond_format_status_json(const struct zte_pond_ctx *ctx,
				 struct zte_strbuf *sb)
{
	bool is_epon = zte_mode_is_epon(ctx->cfg.pon_mode);

	sb_puts(sb, "{");
	sb_puts(sb, "\"version\":");
	sb_put_json_str(sb, ZTE_POND_VERSION);
	sb_puts(sb, ",\"protocol\":");
	sb_put_json_str(sb, is_epon ? "oam" : "omci");
	sb_puts(sb, ",\"interface\":");
	sb_put_json_str(sb, is_epon ? ctx->cfg.netdev : ZTE_PON_DEV_PATH);
	sb_puts(sb, ",\"pon_netdev\":");
	sb_put_json_str(sb, ctx->cfg.netdev);
	sb_puts(sb, ",\"backend_state\":");
	sb_put_json_str(sb, ctx->backend_state[0] ? ctx->backend_state : "idle");
	sb_appendf(sb, ",\"channel_available\":%s", ctx->channel_available ? "true" : "false");
	sb_appendf(sb, ",\"omcc_version\":%u", (unsigned int)ctx->cfg.omcc_ver);
	sb_puts(sb, ",\"oam_profile\":");
	sb_put_json_str(sb, ctx->cfg.oam_profile);
	sb_appendf(sb, ",\"oam_discovery_complete\":%s",
		   ctx->oam_discovery_complete ? "true" : "false");
	sb_appendf(sb, ",\"oam_ctc_supported\":%s",
		   ctx->oam_ctc_supported ? "true" : "false");
	sb_appendf(sb, ",\"loid_configured\":%s",
		   ctx->cfg.loid[0] ? "true" : "false");

	if (ctx->auth_status >= 0)
		sb_appendf(sb, ",\"authentication_status\":%d", ctx->auth_status);
	else
		sb_puts(sb, ",\"authentication_status\":null");
	sb_puts(sb, ",\"authentication_meaning\":");
	sb_put_json_str(sb, zte_auth_meaning_str(ctx->auth_status));

	sb_appendf(sb, ",\"enhanced_security\":%s,\"enh_sec_enabled\":%s",
		   ctx->cfg.enh_sec_enable ? "true" : "false",
		   ctx->cfg.enh_sec_enable ? "true" : "false");
	sb_puts(sb, ",\"enhanced_security_mode\":");
	sb_put_json_str(sb, ctx->esc_active_mode == ZTE_ENH_ROW_ITU16 ? "itu" : "zte");
	sb_puts(sb, ",\"enh_sec_mode\":");
	sb_put_json_str(sb, ctx->esc_active_mode == ZTE_ENH_ROW_ITU16 ? "itu" : "zte");
	sb_appendf(sb, ",\"enhanced_security_state\":%u,\"enh_sec_state\":%u",
		   (unsigned int)ctx->esc_auth_state,
		   (unsigned int)ctx->esc_auth_state);
	sb_appendf(sb, ",\"msk_active\":%s", ctx->esc_msk_active ? "true" : "false");

	sb_puts(sb, ",\"olt_vendor_id\":");
	sb_put_json_str(sb, ctx->olt_vendor_id);
	sb_puts(sb, ",\"olt_equipment_id\":");
	sb_put_json_str(sb, ctx->olt_equipment_id);
	sb_puts(sb, ",\"olt_version\":");
	sb_put_json_str(sb, ctx->olt_version);

	if (ctx->active_alloc_id)
		sb_appendf(sb, ",\"active_alloc_id\":%u", (unsigned int)ctx->active_alloc_id);
	else
		sb_puts(sb, ",\"active_alloc_id\":null");
	if (ctx->active_gem_id)
		sb_appendf(sb, ",\"active_gem_id\":%u", (unsigned int)ctx->active_gem_id);
	else
		sb_puts(sb, ",\"active_gem_id\":null");

	{
		size_t used_mibs = 0, mi;

		for (mi = 0; mi < ctx->mib_count; mi++) {
			if (ctx->mibs[mi].used)
				used_mibs++;
		}
		sb_appendf(sb, ",\"mib_count\":%zu", used_mibs);
	}
	sb_appendf(sb, ",\"tcont_count\":%u", (unsigned int)ctx->tcont_count);
	sb_appendf(sb, ",\"gem_port_count\":%u", (unsigned int)ctx->gem_port_count);
	sb_appendf(sb, ",\"gem_iwtp_count\":%u", (unsigned int)ctx->gem_iwtp_count);
	sb_appendf(sb, ",\"vlan_rule_count\":%u", (unsigned int)ctx->vlan_rule_count);

	sb_puts(sb, ",\"vlan_ids\":");
	append_vid_array(sb, ctx->unicast_vids, ctx->unicast_vid_cnt);
	sb_puts(sb, ",\"multicast_vlan_ids\":");
	append_vid_array(sb, ctx->mcast_vids, ctx->mcast_vid_cnt);
	sb_puts(sb, ",\"igmp_upstream_vlan_ids\":");
	append_vid_array(sb, ctx->igmp_vids, ctx->igmp_vid_cnt);

	sb_appendf(sb, ",\"rx_messages\":%llu,\"tx_messages\":%llu,\"parse_errors\":%llu",
		   (unsigned long long)ctx->rx_messages,
		   (unsigned long long)ctx->tx_messages,
		   (unsigned long long)ctx->parse_errors);

	if (ctx->last_tx.valid) {
		sb_appendf(sb,
			   ",\"last_transaction\":{\"tci\":%u,\"class_id\":%u,\"entity_id\":%u,\"action\":%u,\"result\":%u}",
			   (unsigned int)ctx->last_tx.tci,
			   (unsigned int)ctx->last_tx.class_id,
			   (unsigned int)ctx->last_tx.entity_id,
			   (unsigned int)ctx->last_tx.action,
			   (unsigned int)ctx->last_tx.result);
	} else {
		sb_puts(sb, ",\"last_transaction\":null");
	}
	sb_puts(sb, "}");
}

void zte_pond_format_datapath_json(const struct zte_pond_ctx *ctx,
				   struct zte_strbuf *sb)
{
	uint32_t i;

	sb_appendf(sb, "{\"service_ready\":%s,\"count\":%u,\"candidates\":[",
		   ctx->service_ready ? "true" : "false",
		   (unsigned int)ctx->flow_count);
	for (i = 0; i < ctx->flow_count; i++) {
		const struct zte_pon_flow *f = &ctx->flows[i];
		uint16_t compat_vid = (f->uni_vid >= 1U && f->uni_vid <= 4094U) ? f->uni_vid :
				      ((f->ani_vid >= 1U && f->ani_vid <= 4094U) ? f->ani_vid : 4096U);

		if (i > 0)
			sb_puts(sb, ",");
		sb_appendf(sb,
			   "{\"alloc_id\":%u,\"gem_id\":%u,\"vlan_id\":%u,"
			   "\"uni_vid\":%u,\"ani_vid\":%u,\"vlan_act\":%u,\"vlan_act_str\":",
			   (unsigned int)f->alloc_id,
			   (unsigned int)f->gem_id,
			   (unsigned int)compat_vid,
			   (unsigned int)f->uni_vid,
			   (unsigned int)f->ani_vid,
			   (unsigned int)f->vlan_act);
		sb_put_json_str(sb, vlan_act_label(f->vlan_act));
		sb_appendf(sb, ",\"pbit_mask\":%u,\"multicast\":%s,\"aes_enable\":%s}",
			   (unsigned int)f->pbit_mask,
			   f->multicast ? "true" : "false",
			   f->aes_enable ? "true" : "false");
	}
	sb_puts(sb, "]}");
}

void zte_pond_format_events_json(const struct zte_pond_ctx *ctx,
				 uint32_t after_seq, struct zte_strbuf *sb)
{
	uint32_t oldest, s;
	bool first = true;

	sb_puts(sb, "[");
	if (ctx->event_seq > 0U) {
		oldest = (ctx->event_seq > ZTE_MAX_EVENTS) ?
			 (ctx->event_seq - ZTE_MAX_EVENTS + 1U) : 1U;
		if (after_seq + 1U > oldest)
			oldest = after_seq + 1U;
		for (s = oldest; s <= ctx->event_seq; s++) {
			const struct zte_pond_event *ev =
				&ctx->events[(s - 1U) % ZTE_MAX_EVENTS];

			if (ev->seq != s)
				continue;
			if (!first)
				sb_puts(sb, ",");
			first = false;
			sb_appendf(sb, "{\"sequence\":%u,\"timestamp_ms\":%llu,\"kind\":",
				   (unsigned int)ev->seq,
				   (unsigned long long)ev->ts_ms);
			sb_put_json_str(sb, ev->type);
			sb_puts(sb, ",\"message\":");
			sb_put_json_str(sb, ev->detail);
			sb_puts(sb, "}");
		}
	}
	sb_puts(sb, "]");
}
