# Skyworth SK-D849N CU（中国联通）TTL 刷机与分区说明【测试 / 未实机验证】

- **适用机型**：Skyworth SK-D849N CU（中国联通，`vid=2` / `TDY09`）— **测试 / 未实机验证**
- **Target Profile**：`skyworth_sk-d849n-cu`
- **硬件规格**：`ZX279133`（`133s` 安全启动，双核 A53）、512 MiB DDR（含 32 MiB WOE 预留）、256 MiB SPI-NAND、10G XG-PON/10G-EPON（`GN28L95`/`UX3361`）+ 1× 2.5G (`RTL8221B-VB-CG`) + 3× 1G + 双 USB + MT7916 Wi-Fi 6

---

## 一、固件产物

| 用途 | 文件名 |
| :--- | :--- |
| **1. 内存引导包** | `immortalwrt-zte-zx279133-skyworth_sk-d849n-cu-initramfs.itb` |
| **2. 正式持久化包**（`nand-ubi`，裸 FIT `config-1`） | `immortalwrt-zte-zx279133-skyworth_sk-d849n-cu-squashfs-sysupgrade.bin` |

---

## 二、串口与 TTL 刷机现状

| 项目 | 说明 |
| :--- | :--- |
| **串口参数** | `3.3V` TTL（禁接 `VCC`），**`115200 8N1`**，流控 `None` |
| **U-Boot 刷写命令** | **尚未实机验证确认**。确切的 U-Boot 解锁/中断方式、环境变量设置与 TFTP 引导实录待实机补充。 |

> [!CAUTION]
> **特殊“夹层”分区结构警告（严禁套用其他机型偏移）！**
> 本机型保留了原厂分区顺序：`kernel` 位于 `0x00200000`（`22 MiB`），而 **`others`、`wlan`、`parameter tags` 三个关键校准/参数分区夹在 `0x01800000..0x02000000` 之间**，`ubi` 从 `0x02000000` 开始。
> 切勿套用 F7005MV3 / G7615AV5 / SK-D840N 的分区命令，否则将直接擦毁夹在中间的 `wlan` 与 `parameter tags` 校准数据！

---

## 三、DTS 分区布局与防变砖红线

| 分区名 | 起始偏移 | 大小 | 属性与说明 |
| :--- | :--- | :--- | :--- |
| `u-boot` | `0x00000000` | `2 MiB` | **RO，严禁擦除** |
| `kernel` | `0x00200000` | `22 MiB` | 可写，裸 FIT `config-1` |
| `others` | `0x01800000` | `1 MiB` | **RO，严禁擦除**（位于 `kernel` 与 `ubi` 之间） |
| `wlan` | `0x01900000` | `4 MiB` | **RO，严禁擦除**（含 MT7916 Wi-Fi 与光校准） |
| `parameter tags` | `0x01d00000` | `3 MiB` | **RO，严禁擦除**（含区域码 / MAC / 光校准） |
| `ubi` | `0x02000000` | `224 MiB` | 可写，动态 `linux,ubi`（`rootfs` + `rootfs_data`） |

*(注：实机验证者在进入 U-Boot 后，请先执行 `printenv`、`mtd list` 留档并备份 `u-boot`、`others`、`wlan`、`parameter tags`，再测试 `tftpboot 0x88000000 ...-initramfs.itb` → `bootm 0x88000000#config-1`。)*
