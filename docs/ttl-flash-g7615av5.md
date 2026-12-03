# ZTE ZXHN G7615AV5（FTTR 主网关）TTL 刷机与分区说明【测试 / 未实机验证】

- **适用机型**：ZTE ZXHN G7615AV5（`vid=104`，FTTR 主网关）— **测试 / 未实机验证**
- **Target Profile**：`zte_g7615av5`
- **硬件规格**：`ZX279133`（双核 A53）、512 MiB DDR（含 32 MiB WOE 预留）、256 MiB SPI-NAND、上行 Combo PON（`GN28L95`，支持 XG-PON / GPON / 10G-EPON）+ 1× 2.5G (`RTL8226B`/8221B) + 3× 1G + MT7916 Wi-Fi 6（下行 FTTR mini-OLT 暂未适配）

---

## 一、固件产物

| 用途 | 文件名 |
| :--- | :--- |
| **1. 内存引导包** | `immortalwrt-zte-zx279133-zte_g7615av5-initramfs.itb` |
| **2. 正式持久化包**（`nand-ubi`，裸 FIT `config-1`） | `immortalwrt-zte-zx279133-zte_g7615av5-squashfs-sysupgrade.bin` |

---

## 二、串口与 TTL 刷机现状

| 项目 | 说明 |
| :--- | :--- |
| **串口参数** | `3.3V` TTL（禁接 `VCC`），**`115200 8N1`**，流控 `None`（控制台 `ttyAMA0`） |
| **U-Boot 刷写命令** | **尚未实机验证确认**。确切的 U-Boot 解锁/中断方式、环境变量设置与 TFTP 引导实录待实机补充。 |

> [!CAUTION]
> **严禁直接套用 F7005MV3 的 `mtdparts` 偏移！**
> F7005MV3 的 `kernel` 起点为 `0x00700000`，而 **G7615AV5 的 `kernel` 起点为 `0x01700000`**（前 `23 MiB` 全部为只读保护区，包含 `wlan` Wi-Fi/光校准与 `usercfg`/`middle`）。若错误套用 `0x00700000`，将直接覆写摧毁 `wlan` 与原厂分区！

---

## 三、DTS 分区布局与防变砖红线

| 分区名 | 起始偏移 | 大小 | 属性与说明 |
| :--- | :--- | :--- | :--- |
| `u-boot` | `0x00000000` | `3 MiB` | **RO，严禁擦除** |
| `others` | `0x00300000` | `2 MiB` | **RO，严禁擦除** |
| `parameter tags` | `0x00500000` | `2 MiB` | **RO，严禁擦除**（MAC / SN / 出厂参数） |
| `wlan` | `0x00700000` | `2 MiB` | **RO，严禁擦除**（MT7916 Wi-Fi / 光校准） |
| `usercfg` | `0x00900000` | `8 MiB` | **RO，严禁擦除** |
| `middle` | `0x01100000` | `6 MiB` | **RO，严禁擦除** |
| `kernel` | `0x01700000` | `16 MiB` | 可写，置于原厂 `kernel1` 起点（裸 FIT `config-1`） |
| `ubi` | `0x02700000` | `217 MiB` | 可写，动态 `linux,ubi`（`rootfs` + `rootfs_data`） |

*(注：实机验证者在获得 U-Boot 控制权后，请先 `printenv`、`mtd list` 留档并完整备份前 `23 MiB` 分区，再进行内存 `tftpboot 0x88000000 ...-initramfs.itb` → `bootm 0x88000000#config-1` 测试。)*
