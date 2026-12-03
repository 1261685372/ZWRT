// SPDX-License-Identifier: GPL-2.0-only
/*
 * zte-wlan-caldata.c - Read-only MT7916/MT7915 factory calibration extractor
 *                      for ZTE ZX279133 / ZX279132 ONUs.
 *
 * Supports both factory "wlan" MTD partition layouts without mounting JFFS2 RW
 * or touching flash state:
 *  1. Raw EEPROM binary at offset 0 (e.g. ZTE F7615UV3b: 0x30000 B starting
 *     with little-endian 0x7916).
 *  2. JFFS2 filesystem containing "/caldata" (e.g. ZTE G7615 / G7615AV5:
 *     0xa0000 B across COMPR_NONE / COMPR_ZERO / COMPR_RTIME / COMPR_ZLIB
 *     inode fragments), verified with JFFS2 CRC32 (init=0, no final XOR) so
 *     obsolete or corrupt flash nodes are deterministically skipped.
 */

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include <zlib.h>

#define JFFS2_MAGIC_BITMASK		0x1985
#define JFFS2_NODETYPE_DIRENT		0xe001
#define JFFS2_NODETYPE_INODE		0xe002

#define JFFS2_COMPR_NONE		0x00
#define JFFS2_COMPR_ZERO		0x01
#define JFFS2_COMPR_RTIME		0x02
#define JFFS2_COMPR_ZLIB		0x06

#define MAX_WLAN_PART_BYTES		(8U * 1024U * 1024U)
#define MAX_CALDATA_BYTES		(2U * 1024U * 1024U)
#define MT7916_STD_30K_SIZE		0x030000U
#define MT7916_STD_A0K_SIZE		0x0a0000U

struct jffs2_unknown_node {
	uint16_t magic;
	uint16_t nodetype;
	uint32_t totlen;
	uint32_t hdr_crc;
} __attribute__((packed));

struct jffs2_raw_dirent {
	uint16_t magic;
	uint16_t nodetype;
	uint32_t totlen;
	uint32_t hdr_crc;
	uint32_t pino;
	uint32_t version;
	uint32_t ino;
	uint32_t mctime;
	uint8_t  nsize;
	uint8_t  type;
	uint8_t  unused[2];
	uint32_t node_crc;
	uint32_t name_crc;
} __attribute__((packed));

struct jffs2_raw_inode {
	uint16_t magic;
	uint16_t nodetype;
	uint32_t totlen;
	uint32_t hdr_crc;
	uint32_t ino;
	uint32_t version;
	uint32_t mode;
	uint16_t uid;
	uint16_t gid;
	uint32_t isize;
	uint32_t atime;
	uint32_t mtime;
	uint32_t ctime;
	uint32_t offset;
	uint32_t csize;
	uint32_t dsize;
	uint8_t  compr;
	uint8_t  usercompr;
	uint16_t flags;
	uint32_t data_crc;
	uint32_t node_crc;
} __attribute__((packed));

struct inode_frag {
	uint32_t version;
	uint32_t isize;
	uint32_t offset;
	uint32_t csize;
	uint32_t dsize;
	uint8_t  compr;
	const uint8_t *data;
};

static uint32_t jffs2_crc_table[256];
static int jffs2_crc_ready;

static void jffs2_crc32_init(void)
{
	uint32_t i, j;

	if (jffs2_crc_ready)
		return;

	for (i = 0; i < 256; i++) {
		uint32_t c = i;

		for (j = 0; j < 8; j++)
			c = (c & 1U) ? (0xedb88320U ^ (c >> 1)) : (c >> 1);
		jffs2_crc_table[i] = c;
	}
	jffs2_crc_ready = 1;
}

/* Linux fs/jffs2 uses reflected CRC32 with seed 0 and NO final XOR. */
static uint32_t jffs2_crc32(const void *buf, size_t len)
{
	const uint8_t *p = (const uint8_t *)buf;
	uint32_t crc = 0;
	size_t i;

	jffs2_crc32_init();
	for (i = 0; i < len; i++)
		crc = jffs2_crc_table[(crc ^ p[i]) & 0xffU] ^ (crc >> 8);
	return crc;
}

static int jffs2_rtime_decompress(const uint8_t *data_in, uint8_t *cpage_out,
				  uint32_t srclen, uint32_t destlen)
{
	uint16_t positions[256];
	uint32_t outpos = 0;
	uint32_t pos = 0;

	memset(positions, 0, sizeof(positions));

	while (outpos < destlen) {
		uint8_t value, repeat;
		uint32_t backoffs;

		if (pos >= srclen)
			return -1;
		value = data_in[pos++];
		cpage_out[outpos++] = value;

		if (pos >= srclen)
			return -1;
		repeat = data_in[pos++];
		backoffs = positions[value];
		positions[value] = (uint16_t)outpos;

		if (repeat) {
			if (outpos + repeat > destlen || backoffs >= outpos)
				return -1;
			if (backoffs + repeat >= outpos) {
				while (repeat--)
					cpage_out[outpos++] = cpage_out[backoffs++];
			} else {
				memcpy(&cpage_out[outpos], &cpage_out[backoffs],
				       repeat);
				outpos += repeat;
			}
		}
	}

	return 0;
}

static int is_mtk_eeprom_magic(const uint8_t *buf, size_t len)
{
	if (len < 4)
		return 0;
	/* MT7916 = 0x7916 (16 79), MT7915 = 0x7915 (15 79), MT7981/7986 variants */
	return (buf[1] == 0x79 &&
		(buf[0] == 0x16 || buf[0] == 0x15 ||
		 buf[0] == 0x81 || buf[0] == 0x86));
}

static int find_wlan_mtd_dev(char *out_path, size_t out_sz)
{
	DIR *dir;
	struct dirent *de;

	dir = opendir("/sys/class/mtd");
	if (!dir)
		return -1;

	while ((de = readdir(dir)) != NULL) {
		char name_path[320];
		char part_name[64];
		FILE *fp;
		size_t n;

		if (strncmp(de->d_name, "mtd", 3) != 0 ||
		    strchr(de->d_name, 'r') != NULL)
			continue;

		snprintf(name_path, sizeof(name_path),
			 "/sys/class/mtd/%s/name", de->d_name);
		fp = fopen(name_path, "r");
		if (!fp)
			continue;
		if (!fgets(part_name, sizeof(part_name), fp)) {
			fclose(fp);
			continue;
		}
		fclose(fp);

		n = strlen(part_name);
		while (n > 0 &&
		       (part_name[n - 1] == '\n' || part_name[n - 1] == '\r'))
			part_name[--n] = '\0';

		if (strcmp(part_name, "wlan") == 0) {
			snprintf(out_path, out_sz, "/dev/%s", de->d_name);
			closedir(dir);
			return 0;
		}
	}

	closedir(dir);
	return -1;
}

static uint8_t *slurp_readonly(const char *path, size_t *out_len)
{
	int fd;
	uint8_t *buf = NULL;
	size_t cap = 256 * 1024;
	size_t total = 0;

	fd = open(path, O_RDONLY | O_CLOEXEC);
	if (fd < 0)
		return NULL;

	buf = malloc(cap);
	if (!buf) {
		close(fd);
		return NULL;
	}

	for (;;) {
		ssize_t r;

		if (total == cap) {
			uint8_t *nb;

			if (cap >= MAX_WLAN_PART_BYTES)
				break;
			cap *= 2;
			if (cap > MAX_WLAN_PART_BYTES)
				cap = MAX_WLAN_PART_BYTES;
			nb = realloc(buf, cap);
			if (!nb) {
				free(buf);
				close(fd);
				return NULL;
			}
			buf = nb;
		}

		r = read(fd, buf + total, cap - total);
		if (r < 0) {
			if (errno == EINTR)
				continue;
			free(buf);
			close(fd);
			return NULL;
		}
		if (r == 0)
			break;
		total += (size_t)r;
	}

	close(fd);
	*out_len = total;
	return buf;
}

static int cmp_inode_frag(const void *a, const void *b)
{
	const struct inode_frag *fa = (const struct inode_frag *)a;
	const struct inode_frag *fb = (const struct inode_frag *)b;

	if (fa->version != fb->version)
		return (fa->version < fb->version) ? -1 : 1;
	if (fa->offset != fb->offset)
		return (fa->offset < fb->offset) ? -1 : 1;
	return 0;
}

static uint8_t *extract_jffs2_file(const uint8_t *buf, size_t len,
				   const char *target_name, size_t *out_size)
{
	size_t pos = 0;
	size_t name_len = strlen(target_name);
	uint32_t best_dirent_ver = 0;
	uint32_t target_ino = 0;
	struct inode_frag *frags = NULL;
	size_t frag_cnt = 0, frag_cap = 0;
	uint32_t file_size = 0;
	uint8_t *out = NULL;
	size_t i;

	/* Pass 1: locate active dirent with highest valid version */
	while (pos + sizeof(struct jffs2_unknown_node) <= len) {
		const struct jffs2_unknown_node *un =
			(const struct jffs2_unknown_node *)(buf + pos);
		uint32_t step;

		if (un->magic != JFFS2_MAGIC_BITMASK) {
			pos += 4;
			continue;
		}

		if (un->totlen < sizeof(*un) || pos + un->totlen > len ||
		    jffs2_crc32(un, 8) != un->hdr_crc) {
			pos += 4;
			continue;
		}

		if (un->nodetype == JFFS2_NODETYPE_DIRENT &&
		    un->totlen >= sizeof(struct jffs2_raw_dirent)) {
			const struct jffs2_raw_dirent *rd =
				(const struct jffs2_raw_dirent *)(buf + pos);
			const char *nm = (const char *)(rd + 1);

			if (sizeof(*rd) + rd->nsize <= un->totlen &&
			    jffs2_crc32(rd, sizeof(*rd) - 8) == rd->node_crc &&
			    jffs2_crc32(nm, rd->nsize) == rd->name_crc &&
			    rd->nsize == name_len &&
			    memcmp(nm, target_name, name_len) == 0 &&
			    rd->version >= best_dirent_ver) {
				best_dirent_ver = rd->version;
				target_ino = rd->ino;
			}
		}

		step = (un->totlen + 3U) & ~3U;
		pos += step ? step : 4;
	}

	if (target_ino == 0)
		return NULL;

	/* Pass 2: collect all CRC-verified active inode fragments for target_ino */
	pos = 0;
	while (pos + sizeof(struct jffs2_unknown_node) <= len) {
		const struct jffs2_unknown_node *un =
			(const struct jffs2_unknown_node *)(buf + pos);
		uint32_t step;

		if (un->magic != JFFS2_MAGIC_BITMASK) {
			pos += 4;
			continue;
		}

		if (un->totlen < sizeof(*un) || pos + un->totlen > len ||
		    jffs2_crc32(un, 8) != un->hdr_crc) {
			pos += 4;
			continue;
		}

		if (un->nodetype == JFFS2_NODETYPE_INODE &&
		    un->totlen >= sizeof(struct jffs2_raw_inode)) {
			const struct jffs2_raw_inode *ri =
				(const struct jffs2_raw_inode *)(buf + pos);
			const uint8_t *payload = (const uint8_t *)(ri + 1);

			if (ri->ino == target_ino &&
			    sizeof(*ri) + ri->csize <= un->totlen &&
			    jffs2_crc32(ri, sizeof(*ri) - 8) == ri->node_crc &&
			    (ri->csize == 0 ||
			     jffs2_crc32(payload, ri->csize) == ri->data_crc) &&
			    ri->isize <= MAX_CALDATA_BYTES &&
			    ri->offset + ri->dsize <= MAX_CALDATA_BYTES) {
				if (frag_cnt == frag_cap) {
					size_t nc = frag_cap ? frag_cap * 2 : 64;
					struct inode_frag *nf =
						realloc(frags, nc * sizeof(*frags));
					if (!nf) {
						free(frags);
						return NULL;
					}
					frags = nf;
					frag_cap = nc;
				}
				frags[frag_cnt].version = ri->version;
				frags[frag_cnt].isize = ri->isize;
				frags[frag_cnt].offset = ri->offset;
				frags[frag_cnt].csize = ri->csize;
				frags[frag_cnt].dsize = ri->dsize;
				frags[frag_cnt].compr = ri->compr;
				frags[frag_cnt].data = payload;
				frag_cnt++;
			}
		}

		step = (un->totlen + 3U) & ~3U;
		pos += step ? step : 4;
	}

	if (frag_cnt == 0) {
		free(frags);
		return NULL;
	}

	qsort(frags, frag_cnt, sizeof(*frags), cmp_inode_frag);
	file_size = frags[frag_cnt - 1].isize;
	for (i = 0; i < frag_cnt; i++) {
		if (frags[i].offset + frags[i].dsize > file_size &&
		    frags[i].isize > file_size)
			file_size = frags[i].isize;
	}

	if (file_size == 0 || file_size > MAX_CALDATA_BYTES) {
		free(frags);
		return NULL;
	}

	out = calloc(1, file_size);
	if (!out) {
		free(frags);
		return NULL;
	}

	for (i = 0; i < frag_cnt; i++) {
		const struct inode_frag *f = &frags[i];
		uint32_t dlen = f->dsize;

		if (dlen == 0 || f->offset >= file_size)
			continue;
		if (f->offset + dlen > file_size)
			dlen = file_size - f->offset;

		switch (f->compr) {
		case JFFS2_COMPR_NONE:
			if (f->csize < dlen)
				goto err_out;
			memcpy(out + f->offset, f->data, dlen);
			break;
		case JFFS2_COMPR_ZERO:
			memset(out + f->offset, 0, dlen);
			break;
		case JFFS2_COMPR_RTIME: {
			uint8_t *tmp = malloc(f->dsize);

			if (!tmp)
				goto err_out;
			if (jffs2_rtime_decompress(f->data, tmp,
						   f->csize, f->dsize) != 0) {
				free(tmp);
				goto err_out;
			}
			memcpy(out + f->offset, tmp, dlen);
			free(tmp);
			break;
		}
		case JFFS2_COMPR_ZLIB: {
			uLongf dest_len = f->dsize;
			uint8_t *tmp = malloc(f->dsize);

			if (!tmp)
				goto err_out;
			if (uncompress(tmp, &dest_len, f->data, f->csize) != Z_OK ||
			    dest_len < dlen) {
				free(tmp);
				goto err_out;
			}
			memcpy(out + f->offset, tmp, dlen);
			free(tmp);
			break;
		}
		default:
			goto err_out;
		}
	}

	free(frags);
	*out_size = file_size;
	return out;

err_out:
	free(out);
	free(frags);
	return NULL;
}

static int write_atomic(const char *out_path, const uint8_t *data, size_t len)
{
	char tmp_path[512];
	int fd;
	size_t written = 0;

	if (snprintf(tmp_path, sizeof(tmp_path), "%s.tmp.%d",
		     out_path, (int)getpid()) >= (int)sizeof(tmp_path))
		return -1;

	fd = open(tmp_path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
	if (fd < 0)
		return -1;

	while (written < len) {
		ssize_t w = write(fd, data + written, len - written);

		if (w < 0) {
			if (errno == EINTR)
				continue;
			close(fd);
			unlink(tmp_path);
			return -1;
		}
		written += (size_t)w;
	}

	if (close(fd) != 0) {
		unlink(tmp_path);
		return -1;
	}

	if (rename(tmp_path, out_path) != 0) {
		unlink(tmp_path);
		return -1;
	}

	return 0;
}

int main(int argc, char **argv)
{
	const char *in_path = NULL;
	const char *out_path = NULL;
	const char *mt76_eeprom_path = NULL;
	const char *jffs2_name = "caldata";
	char auto_mtd[300];
	uint8_t *part_buf = NULL;
	uint8_t *cal_buf = NULL;
	size_t part_len = 0, cal_len = 0;
	int opt, ret = 1;

	while ((opt = getopt(argc, argv, "i:o:e:n:")) != -1) {
		switch (opt) {
		case 'i':
			in_path = optarg;
			break;
		case 'o':
			out_path = optarg;
			break;
		case 'e':
			mt76_eeprom_path = optarg;
			break;
		case 'n':
			jffs2_name = optarg;
			break;
		default:
			fprintf(stderr,
				"Usage: %s [-i mtd_or_file] [-n jffs2_name] [-o full_caldata] [-e mt76_4k_eeprom]\n",
				argv[0]);
			return 2;
		}
	}

	if (!out_path && !mt76_eeprom_path) {
		fprintf(stderr,
			"zte-wlan-caldata: missing -o <full_caldata> or -e <mt76_4k_eeprom>\n");
		return 2;
	}

	if (!in_path) {
		if (find_wlan_mtd_dev(auto_mtd, sizeof(auto_mtd)) != 0) {
			fprintf(stderr,
				"zte-wlan-caldata: no \"wlan\" MTD partition found\n");
			return 1;
		}
		in_path = auto_mtd;
	}

	part_buf = slurp_readonly(in_path, &part_len);
	if (!part_buf || part_len < 4096) {
		fprintf(stderr, "zte-wlan-caldata: failed to read %s\n", in_path);
		free(part_buf);
		return 1;
	}

	/* Case 1: Raw MT7916/MT7915 EEPROM image at offset 0 (e.g. F7615UV3b) */
	if (is_mtk_eeprom_magic(part_buf, part_len)) {
		size_t cap = part_len < MT7916_STD_A0K_SIZE ?
			     part_len : MT7916_STD_A0K_SIZE;
		size_t last_non_ff = 0, idx;

		for (idx = cap; idx > 0; idx--) {
			if (part_buf[idx - 1] != 0xff) {
				last_non_ff = idx;
				break;
			}
		}

		if (last_non_ff <= MT7916_STD_30K_SIZE &&
		    part_len >= MT7916_STD_30K_SIZE)
			cal_len = MT7916_STD_30K_SIZE;
		else
			cal_len = cap;

		ret = 0;
		if (out_path) {
			if (write_atomic(out_path, part_buf, cal_len) == 0) {
				printf("zte-wlan-caldata: extracted raw EEPROM (%zu bytes, id=0x%02x%02x) -> %s\n",
				       cal_len, part_buf[1], part_buf[0], out_path);
			} else {
				ret = 1;
			}
		}
		if (ret == 0 && mt76_eeprom_path) {
			if (write_atomic(mt76_eeprom_path, part_buf, 4096) == 0) {
				printf("zte-wlan-caldata: extracted mt76 4K EEPROM (id=0x%02x%02x) -> %s\n",
				       part_buf[1], part_buf[0], mt76_eeprom_path);
			} else {
				ret = 1;
			}
		}
		free(part_buf);
		return ret;
	}

	/* Case 2: Read-only JFFS2 extraction with CRC32 validation (e.g. G7615) */
	cal_buf = extract_jffs2_file(part_buf, part_len, jffs2_name, &cal_len);
	if (!cal_buf && strcmp(jffs2_name, "MT7916_EEPROM.bin") != 0)
		cal_buf = extract_jffs2_file(part_buf, part_len,
					     "MT7916_EEPROM.bin", &cal_len);

	if (!cal_buf || cal_len < 4096 || !is_mtk_eeprom_magic(cal_buf, cal_len)) {
		fprintf(stderr,
			"zte-wlan-caldata: no valid MT7916 caldata found in %s\n",
			in_path);
		free(cal_buf);
		free(part_buf);
		return 1;
	}

	ret = 0;
	if (out_path) {
		if (write_atomic(out_path, cal_buf, cal_len) == 0) {
			printf("zte-wlan-caldata: extracted JFFS2 %s (%zu bytes, id=0x%02x%02x) -> %s\n",
			       jffs2_name, cal_len, cal_buf[1], cal_buf[0], out_path);
		} else {
			ret = 1;
		}
	}
	if (ret == 0 && mt76_eeprom_path) {
		if (write_atomic(mt76_eeprom_path, cal_buf, 4096) == 0) {
			printf("zte-wlan-caldata: extracted mt76 4K EEPROM from JFFS2 %s (id=0x%02x%02x) -> %s\n",
			       jffs2_name, cal_buf[1], cal_buf[0], mt76_eeprom_path);
		} else {
			ret = 1;
		}
	}

	free(cal_buf);
	free(part_buf);
	return ret;
}
