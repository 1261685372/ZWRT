// SPDX-License-Identifier: MIT
/*
 * prism-mem: Hardware Reserved-Memory (32 MiB SE-DDR), SEC & NPU TUN Bridge
 *
 * Slices used in the 32 MiB reserved physical memory region (/dev/zx*-seddr):
 *   - fake  (Slice 1): offset 0x00100000, size 0x00300000 (3 MiB) - Fake-IP DB
 *   - vault (Slice 6): offset 0x01900000, size 0x00700000 (7 MiB) - Profile/CIDR Vault
 *
 * Uses word-aligned volatile 32-bit transfers with explicit hardware memory
 * barriers over MAP_SHARED write-combining mappings so ARM64 Normal-NC / WC
 * memory never faults on unaligned accesses or exposes reordered header writes.
 */

#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <glob.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#define PRISM_MEM_MAGIC		0x5052534dU /* "PRSM" */
#define PRISM_MEM_VERSION	1U

#define SLICE_FAKE_OFFSET	0x00100000UL
#define SLICE_FAKE_SIZE		0x00300000UL /* 3 MiB */

#define SLICE_VAULT_OFFSET	0x01900000UL
#define SLICE_VAULT_SIZE	0x00700000UL /* 7 MiB */

struct prism_blob_hdr {
	uint32_t magic;
	uint32_t version;
	uint32_t data_len;
	uint32_t crc32;
	uint64_t updated_sec;
	uint64_t reserved;
};

struct seddr_hw_info {
	uint32_t phys_base;
	uint32_t total_bytes;
	uint32_t active_sdt_mask;
	uint32_t flags;
};

struct sec_hw_info {
	uint32_t abi_version;
	uint32_t queue_id;
	uint32_t queue_depth;
	uint32_t max_batch;
	uint32_t arena_size;
	uint32_t slot_size;
	uint32_t max_op_len;
	uint32_t max_sessions;
	uint64_t alg_mask;
};

#define SEDDR_IOC_GET_INFO	_IOR('Z', 0x01, struct seddr_hw_info)
#define SEC_IOC_GET_INFO	_IOR('Z', 0x01, struct sec_hw_info)

/* NPU binary control UAPI (/dev/zx279133-ctl, ioctl 0x0a) */
#define ZTE_NPU_CTL_DEV		"/dev/zx279133-ctl"
#define ZTE_NPU_CTL_VERSION	2U
#define ZTE_NPU_CTL_IOC_MAGIC	'N'
#define ZTE_NPU_TUN_OP_GET	0U
#define ZTE_NPU_TUN_OP_SET_CMD	1U
#define ZTE_NPU_TUN_CMD_MAX	512U

struct zte_npu_tun_op_req {
	uint32_t version;
	uint32_t op;
	uint32_t flags;
	uint32_t reserved0;
	uint8_t  enabled;
	uint8_t  active;
	uint8_t  auto_discover;
	uint8_t  route_fib;
	uint8_t  ppu_armed;
	uint8_t  rss_isolated;
	uint8_t  esp_rss_active;
	uint8_t  dev_count;
	uint64_t rx_xmit_packets;
	uint64_t rx_xmit_bytes;
	uint64_t rx_csum_valid;
	uint64_t rx_route_hits;
	uint64_t rx_bypass_hits;
	uint64_t rx_ring_drops;
	uint64_t rx_fallbacks;
	uint64_t rx_esp_hash_packets;
	uint32_t cmd_len;
	uint32_t reserved;
	char     cmd[ZTE_NPU_TUN_CMD_MAX];
};

_Static_assert(sizeof(struct zte_npu_tun_op_req) == 608U,
	       "zte_npu_tun_op_req UAPI size mismatch");

#define ZTE_NPU_CTL_IOC_TUN_OP	_IOWR(ZTE_NPU_CTL_IOC_MAGIC, 0x0a, struct zte_npu_tun_op_req)

static inline void wc_write_barrier(void)
{
#if defined(__aarch64__)
	__asm__ volatile("dsb sy" ::: "memory");
#else
	__sync_synchronize();
#endif
}

static void secure_zero(void *ptr, size_t len)
{
	volatile uint8_t *p = (volatile uint8_t *)ptr;

	while (len--)
		*p++ = 0;
}

static uint32_t crc32_ieee(const uint8_t *buf, size_t len)
{
	uint32_t crc = 0xffffffffU;
	size_t i;
	int b;

	for (i = 0; i < len; i++) {
		crc ^= buf[i];
		for (b = 0; b < 8; b++)
			crc = (crc >> 1) ^ (0xedb88320U & (-(int32_t)(crc & 1U)));
	}
	return ~crc;
}

static void wc_read_bytes(void *dst, const volatile void *src_io, size_t len)
{
	const volatile uint32_t *s32 = (const volatile uint32_t *)src_io;
	uint8_t *d8 = (uint8_t *)dst;
	size_t words = len >> 2;
	size_t rem = len & 3U;
	size_t i;

	for (i = 0; i < words; i++) {
		uint32_t w = s32[i];
		memcpy(d8 + (i << 2), &w, 4);
	}
	if (rem) {
		uint32_t w = s32[words];
		memcpy(d8 + (words << 2), &w, rem);
	}
}

static void wc_write_bytes(volatile void *dst_io, const void *src, size_t len)
{
	volatile uint32_t *d32 = (volatile uint32_t *)dst_io;
	const uint8_t *s8 = (const uint8_t *)src;
	size_t words = len >> 2;
	size_t rem = len & 3U;
	size_t i;

	for (i = 0; i < words; i++) {
		uint32_t w;
		memcpy(&w, s8 + (i << 2), 4);
		d32[i] = w;
	}
	if (rem) {
		uint32_t w = 0;
		memcpy(&w, s8 + (words << 2), rem);
		d32[words] = w;
	}
}

static int find_first_dev(const char *pattern, char *out, size_t out_sz)
{
	glob_t g;
	int rc;

	memset(&g, 0, sizeof(g));
	rc = glob(pattern, 0, NULL, &g);
	if (rc != 0 || g.gl_pathc == 0) {
		globfree(&g);
		return -1;
	}
	snprintf(out, out_sz, "%s", g.gl_pathv[0]);
	globfree(&g);
	return 0;
}

static int resolve_slice(const char *name, unsigned long *off, unsigned long *cap)
{
	if (!strcmp(name, "fake")) {
		*off = SLICE_FAKE_OFFSET;
		*cap = SLICE_FAKE_SIZE;
		return 0;
	}
	if (!strcmp(name, "vault")) {
		*off = SLICE_VAULT_OFFSET;
		*cap = SLICE_VAULT_SIZE;
		return 0;
	}
	return -1;
}

static void inspect_slice(int fd, unsigned long off, unsigned long cap,
			  uint32_t *stored_len, int *crc_ok, uint64_t *updated)
{
	struct prism_blob_hdr hdr;
	void *map;

	*stored_len = 0;
	*crc_ok = 0;
	*updated = 0;

	map = mmap(NULL, cap, PROT_READ, MAP_SHARED, fd, (off_t)off);
	if (map == MAP_FAILED)
		return;

	wc_read_bytes(&hdr, map, sizeof(hdr));
	if (hdr.magic == PRISM_MEM_MAGIC && hdr.version == PRISM_MEM_VERSION &&
	    hdr.data_len > 0 && hdr.data_len <= cap - sizeof(hdr)) {
		uint8_t *tmp = malloc(hdr.data_len);
		*stored_len = hdr.data_len;
		*updated = hdr.updated_sec;
		if (tmp) {
			wc_read_bytes(tmp, (const volatile uint8_t *)map + sizeof(hdr),
				      hdr.data_len);
			if (crc32_ieee(tmp, hdr.data_len) == hdr.crc32)
				*crc_ok = 1;
			free(tmp);
		}
	}
	munmap(map, cap);
}

static int cmd_status(void)
{
	char mem_dev[128] = "";
	char sec_dev[128] = "";
	struct seddr_hw_info minfo;
	struct sec_hw_info sinfo;
	int mfd = -1, sfd = -1;
	int mem_ok = 0, sec_ok = 0;
	uint32_t fake_len = 0, vault_len = 0;
	int fake_crc = 0, vault_crc = 0;
	uint64_t fake_ts = 0, vault_ts = 0;

	memset(&minfo, 0, sizeof(minfo));
	memset(&sinfo, 0, sizeof(sinfo));

	if (find_first_dev("/dev/*-seddr", mem_dev, sizeof(mem_dev)) == 0) {
		mfd = open(mem_dev, O_RDONLY | O_CLOEXEC);
		if (mfd >= 0) {
			if (ioctl(mfd, SEDDR_IOC_GET_INFO, &minfo) == 0 &&
			    minfo.total_bytes >= SLICE_VAULT_OFFSET + SLICE_VAULT_SIZE) {
				mem_ok = 1;
				inspect_slice(mfd, SLICE_FAKE_OFFSET, SLICE_FAKE_SIZE,
					      &fake_len, &fake_crc, &fake_ts);
				inspect_slice(mfd, SLICE_VAULT_OFFSET, SLICE_VAULT_SIZE,
					      &vault_len, &vault_crc, &vault_ts);
			}
			close(mfd);
		}
	}

	if (find_first_dev("/dev/*-sec", sec_dev, sizeof(sec_dev)) == 0) {
		sfd = open(sec_dev, O_RDWR | O_CLOEXEC);
		if (sfd >= 0) {
			if (ioctl(sfd, SEC_IOC_GET_INFO, &sinfo) == 0 &&
			    sinfo.abi_version >= 1)
				sec_ok = 1;
			close(sfd);
		}
	}

	printf("{\"seddr\":{\"available\":%s,\"dev\":\"%s\",\"phys_base\":\"0x%08x\","
	       "\"total_bytes\":%u,\"prepared\":%u,"
	       "\"fake\":{\"offset\":%lu,\"capacity\":%lu,\"stored_bytes\":%u,\"crc_ok\":%s,\"updated\":%llu},"
	       "\"vault\":{\"offset\":%lu,\"capacity\":%lu,\"stored_bytes\":%u,\"crc_ok\":%s,\"updated\":%llu}},"
	       "\"sec\":{\"available\":%s,\"dev\":\"%s\",\"queue_id\":%u,\"queue_depth\":%u,"
	       "\"arena_size\":%u,\"slot_size\":%u,\"max_batch\":%u,\"max_sessions\":%u,\"alg_mask\":\"0x%llx\"}}\n",
	       mem_ok ? "true" : "false", mem_dev, minfo.phys_base,
	       minfo.total_bytes, minfo.flags & 1U,
	       SLICE_FAKE_OFFSET, SLICE_FAKE_SIZE, fake_len, fake_crc ? "true" : "false",
	       (unsigned long long)fake_ts,
	       SLICE_VAULT_OFFSET, SLICE_VAULT_SIZE, vault_len, vault_crc ? "true" : "false",
	       (unsigned long long)vault_ts,
	       sec_ok ? "true" : "false", sec_dev, sinfo.queue_id, sinfo.queue_depth,
	       sinfo.arena_size, sinfo.slot_size, sinfo.max_batch, sinfo.max_sessions,
	       (unsigned long long)sinfo.alg_mask);
	return 0;
}

static int cmd_save(const char *slice_name, const char *in_path)
{
	char mem_dev[128];
	unsigned long off, cap;
	struct stat st;
	struct prism_blob_hdr hdr;
	uint8_t *buf = NULL;
	void *map = MAP_FAILED;
	int fd = -1, ifd = -1, ret = 1;
	ssize_t rd;

	if (resolve_slice(slice_name, &off, &cap) != 0)
		return 2;
	if (find_first_dev("/dev/*-seddr", mem_dev, sizeof(mem_dev)) != 0)
		return 3;

	ifd = open(in_path, O_RDONLY | O_CLOEXEC);
	if (ifd < 0 || fstat(ifd, &st) != 0)
		goto out;
	if (st.st_size <= 0 || (unsigned long)st.st_size > cap - sizeof(hdr))
		goto out;

	buf = malloc((size_t)st.st_size);
	if (!buf)
		goto out;
	rd = read(ifd, buf, (size_t)st.st_size);
	if (rd != st.st_size)
		goto out;

	fd = open(mem_dev, O_RDWR | O_CLOEXEC);
	if (fd < 0)
		goto out;
	map = mmap(NULL, cap, PROT_READ | PROT_WRITE, MAP_SHARED, fd, (off_t)off);
	if (map == MAP_FAILED)
		goto out;

	/* Invalidate magic first before updating body, then commit magic last */
	memset(&hdr, 0, sizeof(hdr));
	wc_write_bytes(map, &hdr, sizeof(uint32_t));
	wc_write_barrier();
	msync(map, sizeof(hdr), MS_SYNC);

	wc_write_bytes((volatile uint8_t *)map + sizeof(hdr), buf, (size_t)st.st_size);
	wc_write_barrier();
	msync(map, sizeof(hdr) + (size_t)st.st_size, MS_SYNC);

	hdr.magic = PRISM_MEM_MAGIC;
	hdr.version = PRISM_MEM_VERSION;
	hdr.data_len = (uint32_t)st.st_size;
	hdr.crc32 = crc32_ieee(buf, (size_t)st.st_size);
	hdr.updated_sec = (uint64_t)time(NULL);
	wc_write_bytes((volatile uint8_t *)map + sizeof(uint32_t),
		       (const uint8_t *)&hdr + sizeof(uint32_t),
		       sizeof(hdr) - sizeof(uint32_t));
	wc_write_barrier();
	wc_write_bytes(map, &hdr.magic, sizeof(uint32_t));
	wc_write_barrier();
	msync(map, sizeof(hdr), MS_SYNC);
	ret = 0;

out:
	if (map != MAP_FAILED)
		munmap(map, cap);
	if (fd >= 0)
		close(fd);
	if (ifd >= 0)
		close(ifd);
	free(buf);
	return ret;
}

static int cmd_load(const char *slice_name, const char *out_path)
{
	char mem_dev[128];
	char tmp_path[256];
	unsigned long off, cap;
	struct prism_blob_hdr hdr;
	uint8_t *buf = NULL;
	void *map = MAP_FAILED;
	int fd = -1, ofd = -1, ret = 1;

	if (resolve_slice(slice_name, &off, &cap) != 0)
		return 2;
	if (find_first_dev("/dev/*-seddr", mem_dev, sizeof(mem_dev)) != 0)
		return 3;

	fd = open(mem_dev, O_RDONLY | O_CLOEXEC);
	if (fd < 0)
		goto out;
	map = mmap(NULL, cap, PROT_READ, MAP_SHARED, fd, (off_t)off);
	if (map == MAP_FAILED)
		goto out;

	wc_read_bytes(&hdr, map, sizeof(hdr));
	if (hdr.magic != PRISM_MEM_MAGIC || hdr.version != PRISM_MEM_VERSION ||
	    hdr.data_len == 0 || hdr.data_len > cap - sizeof(hdr))
		goto out;

	buf = malloc(hdr.data_len);
	if (!buf)
		goto out;
	wc_read_bytes(buf, (const volatile uint8_t *)map + sizeof(hdr), hdr.data_len);
	if (crc32_ieee(buf, hdr.data_len) != hdr.crc32)
		goto out;

	snprintf(tmp_path, sizeof(tmp_path), "%s.tmp.%d", out_path, (int)getpid());
	ofd = open(tmp_path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
	if (ofd < 0)
		goto out;
	if (write(ofd, buf, hdr.data_len) != (ssize_t)hdr.data_len) {
		close(ofd);
		unlink(tmp_path);
		goto out;
	}
	close(ofd);
	ofd = -1;
	if (rename(tmp_path, out_path) != 0) {
		unlink(tmp_path);
		goto out;
	}
	ret = 0;

out:
	if (map != MAP_FAILED)
		munmap(map, cap);
	if (fd >= 0)
		close(fd);
	if (ofd >= 0)
		close(ofd);
	free(buf);
	return ret;
}

static int cmd_wipe(const char *slice_name)
{
	char mem_dev[128];
	unsigned long off, cap;
	struct prism_blob_hdr zero;
	void *map;
	int fd;

	if (resolve_slice(slice_name, &off, &cap) != 0)
		return 2;
	if (find_first_dev("/dev/*-seddr", mem_dev, sizeof(mem_dev)) != 0)
		return 3;

	fd = open(mem_dev, O_RDWR | O_CLOEXEC);
	if (fd < 0)
		return 1;
	map = mmap(NULL, sizeof(zero), PROT_READ | PROT_WRITE, MAP_SHARED, fd, (off_t)off);
	if (map == MAP_FAILED) {
		close(fd);
		return 1;
	}
	memset(&zero, 0, sizeof(zero));
	wc_write_bytes(map, &zero, sizeof(zero));
	wc_write_barrier();
	msync(map, sizeof(zero), MS_SYNC);
	munmap(map, sizeof(zero));
	close(fd);
	return 0;
}

static int cmd_tun_get(void)
{
	struct zte_npu_tun_op_req req;
	int fd, rc;

	memset(&req, 0, sizeof(req));
	req.version = ZTE_NPU_CTL_VERSION;
	req.op = ZTE_NPU_TUN_OP_GET;

	fd = open(ZTE_NPU_CTL_DEV, O_RDONLY | O_CLOEXEC);
	if (fd < 0)
		return 1;

	rc = ioctl(fd, ZTE_NPU_CTL_IOC_TUN_OP, &req);
	close(fd);
	if (rc < 0)
		return 1;

	printf("enabled=%u active=%u auto=%u route=%u ppu_d04=%u rss_isolated=%u "
	       "esp_rss=%u devs=%u xmit_packets=%llu xmit_bytes=%llu "
	       "csum_valid=%llu route_hits=%llu bypass_hits=%llu ring_drops=%llu "
	       "fallbacks=%llu esp_hash_packets=%llu "
	       "ppu_armed=%u rx_xmit_packets=%llu rx_xmit_bytes=%llu "
	       "rx_csum_valid=%llu rx_route_hits=%llu rx_bypass_hits=%llu "
	       "rx_ring_drops=%llu rx_fallbacks=%llu rx_esp_hash_packets=%llu\n",
	       (unsigned int)req.enabled,
	       (unsigned int)req.active,
	       (unsigned int)req.auto_discover,
	       (unsigned int)req.route_fib,
	       (unsigned int)req.ppu_armed,
	       (unsigned int)req.rss_isolated,
	       (unsigned int)req.esp_rss_active,
	       (unsigned int)req.dev_count,
	       (unsigned long long)req.rx_xmit_packets,
	       (unsigned long long)req.rx_xmit_bytes,
	       (unsigned long long)req.rx_csum_valid,
	       (unsigned long long)req.rx_route_hits,
	       (unsigned long long)req.rx_bypass_hits,
	       (unsigned long long)req.rx_ring_drops,
	       (unsigned long long)req.rx_fallbacks,
	       (unsigned long long)req.rx_esp_hash_packets,
	       (unsigned int)req.ppu_armed,
	       (unsigned long long)req.rx_xmit_packets,
	       (unsigned long long)req.rx_xmit_bytes,
	       (unsigned long long)req.rx_csum_valid,
	       (unsigned long long)req.rx_route_hits,
	       (unsigned long long)req.rx_bypass_hits,
	       (unsigned long long)req.rx_ring_drops,
	       (unsigned long long)req.rx_fallbacks,
	       (unsigned long long)req.rx_esp_hash_packets);
	return 0;
}

static int cmd_tun_set(const char *cmd_str)
{
	struct zte_npu_tun_op_req req;
	size_t len, i;
	int has_nonspace = 0;
	int fd, rc;

	if (!cmd_str)
		return 2;
	len = strlen(cmd_str);
	if (len == 0 || len > ZTE_NPU_TUN_CMD_MAX) {
		fprintf(stderr, "prism-mem: invalid tun-set command length (%zu)\n", len);
		return 2;
	}
	for (i = 0; i < len; i++) {
		if (cmd_str[i] != ' ' && cmd_str[i] != '\t' &&
		    cmd_str[i] != '\r' && cmd_str[i] != '\n') {
			has_nonspace = 1;
			break;
		}
	}
	if (!has_nonspace) {
		fprintf(stderr, "prism-mem: empty tun-set command\n");
		return 2;
	}

	memset(&req, 0, sizeof(req));
	req.version = ZTE_NPU_CTL_VERSION;
	req.op = ZTE_NPU_TUN_OP_SET_CMD;
	req.flags = 0U;
	req.reserved0 = 0U;
	req.cmd_len = (uint32_t)len;
	memcpy(req.cmd, cmd_str, len);

	fd = open(ZTE_NPU_CTL_DEV, O_RDWR | O_CLOEXEC);
	if (fd < 0) {
		secure_zero(&req, sizeof(req));
		return 1;
	}

	rc = ioctl(fd, ZTE_NPU_CTL_IOC_TUN_OP, &req);
	close(fd);
	secure_zero(&req, sizeof(req));
	return rc < 0 ? 1 : 0;
}

int main(int argc, char **argv)
{
	if (argc < 2 || (!strcmp(argv[1], "status") && argc == 2))
		return cmd_status();
	if (!strcmp(argv[1], "save") && argc == 4)
		return cmd_save(argv[2], argv[3]);
	if (!strcmp(argv[1], "load") && argc == 4)
		return cmd_load(argv[2], argv[3]);
	if (!strcmp(argv[1], "wipe") && argc == 3)
		return cmd_wipe(argv[2]);
	if (!strcmp(argv[1], "tun-get") && argc == 2)
		return cmd_tun_get();
	if (!strcmp(argv[1], "tun-set") && argc == 3)
		return cmd_tun_set(argv[2]);

	fprintf(stderr,
		"Usage: %s {status | save <fake|vault> <file> | load <fake|vault> <file> | wipe <fake|vault> | tun-get | tun-set <cmd_string>}\n",
		argv[0]);
	return 2;
}
