# ZTE ZXHN F7615UV3b（中国联通 FTTR 主网关）TTL 刷机与分区说明【测试 / 未实机验证】

- **适用机型**：ZTE ZXHN F7615UV3b（中国联通，HW V3.0，`vid=63`，FTTR 主网关）— **测试 / 未实机验证**
- **Target Profile**：`zte_f7615uv3b`
- **硬件规格**：`ZX279133`（`133s` 安全启动，双核 A53）、512 MiB DDR（含 32 MiB WOE 预留）、256 MiB SPI-NAND、10G XG-PON/GPON/10G-EPON（`GN28L97` 等多 BOSA 自适应）+ 1× 2.5G (`RTL8221B`/`RTL8226B`) + 3× 1G + 双 USB + MT7916 Wi-Fi 6（下行 FTTR mini-OLT 暂未适配）

---

## 一、固件产物

| 用途 | 文件名 |
| :--- | :--- |
| **1. 内存引导包** | `immortalwrt-zte-zx279133-zte_f7615uv3b-initramfs.itb` |
| **2. 正式持久化包**（`nand-ubi`，裸 FIT `config-1`） | `immortalwrt-zte-zx279133-zte_f7615uv3b-squashfs-sysupgrade.bin` |

---

## 二、串口与 TTL 刷机现状

| 项目 | 说明 |
| :--- | :--- |
| **串口参数** | `3.3V` TTL（禁接 `VCC`），**`115200 8N1`**，流控 `None`（控制台 `ttyAMA0`） |
| **U-Boot 刷写命令** | **待解锁 U-Boot 实机引导确认**。确切的 U-Boot 解锁/中断方式、环境变量设置与 TFTP 引导实录待实机补充。 |

> [!CAUTION]
> **严禁套用 F7005MV3 的 `0x00700000` 偏移！**
> F7615UV3b 的 `kernel` 起点为 **`0x01700000`**，且不仅前 `23 MiB` 全部为只读保护区，闪存尾部还保留了 **`1 MiB` `bbt_reserved`（`@ 0x0ff00000`）**，均严禁擦写！

---

## 三、DTS 分区布局与防变砖红线

| 分区名 | 起始偏移 | 大小 | 属性与说明 |
| :--- | :--- | :--- | :--- |
| `u-boot` | `0x00000000` | `3 MiB` | **RO，严禁擦除** |
| `others` | `0x00300000` | `2 MiB` | **RO，严禁擦除** |
| `parameter tags` | `0x00500000` | `2 MiB` | **RO，严禁擦除**（含 `TAGH0201` 与 `bob_GN28L96_gpon.bin` 校准） |
| `wlan` | `0x00700000` | `2 MiB` | **RO，严禁擦除**（含 MT7916 校准与备份 `paramtag`） |
| `usercfg` | `0x00900000` | `8 MiB` | **RO，严禁擦除**（含备份校准） |
| `preplugin` | `0x01100000` | `6 MiB` | **RO，严禁擦除** |
| `kernel` | `0x01700000` | `16 MiB` | 可写，原厂 `kernel1` 起点（裸 FIT `config-1`） |
| `ubi` | `0x02700000` | `216 MiB` | 可写，动态 `linux,ubi`（`rootfs` + `rootfs_data`） |
| `bbt_reserved` | `0x0ff00000` | `1 MiB` | **RO，严禁擦除**（闪存尾部坏块表保留区） |

*(注：实机验证者在解锁进入 U-Boot 后，请先 `printenv`、`mtd list` 留档并完整备份前 `23 MiB` 分区，再进行内存 `tftpboot 0x88000000 ...-initramfs.itb` → `bootm 0x88000000#config-1` 引导测试。)*
