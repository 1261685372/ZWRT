# ZTE ZXHN F7615UV3b（中国联通 FTTR 主网关）TTL 刷机教程【测试 / 未实机验证】

- **适用机型**：ZTE ZXHN F7615UV3b（中国联通，HW V3.0，`vid=63`，FTTR 主网关）— **测试 / 未实机验证**
- **Target Profile**：`zte_f7615uv3b`
- **硬件规格**：`ZX279133`（`133s` 安全启动，双核 A53）、512 MiB DDR（含 32 MiB WOE 预留）、256 MiB SPI-NAND、10G XG-PON/GPON/10G-EPON（`GN28L97` 等多 BOSA 自适应）+ 1× 2.5G (`RTL8221B`/`RTL8226B`) + 3× 1G + 双 USB + MT7916 Wi-Fi 6（下行 FTTR mini-OLT 暂未适配）
- **引导特点**：**开启 SecBoot 的 `nand-ubi` 方案**（`16 MiB kernel @ 0x01700000` + `216 MiB ubi @ 0x02700000`，裸 FIT `config-1`），**首次刷机须先通过内存版完成备份与正式包升级，最后在重启进入 U-Boot 时修改并保存 `mtdparts` 与 `bootcmd`**

---

## 一、所需固件文件

| 用途 | 文件名 |
| :--- | :--- |
| **1. 内存引导包**（放进 TFTP 目录） | `immortalwrt-zte-zx279133-zte_f7615uv3b-initramfs.itb` |
| **2. 正式持久化包**（在内存版中刷入） | `immortalwrt-zte-zx279133-zte_f7615uv3b-squashfs-sysupgrade.bin` |

> [!CAUTION]
> **严禁套用 F7005MV3 的 `0x00700000` 偏移！**
> F7615UV3b 的 `kernel` 起点为 **`0x01700000`**，且不仅前 `23 MiB` 全部为只读保护区，闪存尾部还保留了 **`1 MiB` `bbt_reserved`（`@ 0x0ff00000`）**，均严禁擦写！

---

## 二、硬件连接与网络准备

1. **TTL 串口接线**：`3.3V` USB-TTL（严禁接 `VCC`），参数 **`115200 8N1`**，流控 `None`（控制台 `ttyAMA0`）。
2. **电脑静态 IP 与 TFTP**：网线直连电脑与光猫网口，电脑设为静态 IP `192.168.1.100/24`（网关 `192.168.1.1`），启动 TFTP 服务端并放行 UDP 69 端口。

---

## 三、TTL + TFTP 刷机步骤（先内存升级，后改 U-Boot 环境变量）

### 第 1 步：解锁 / 中断进入 U-Boot 并留档原厂环境（暂不修改 `env`）

解锁或通电中断进入 U-Boot 命令行后，先留档原厂环境与分区表（**此处切勿修改或执行 `saveenv`**）：

```text
printenv
mtd list
```

### 第 2 步：不改环境变量，先 TFTP 加载并启动内存版固件

*(此处临时设置仅对当次引导生效，**切勿执行 `saveenv`**；`setenv initrd_high 0x8f800000` 可避免 ramdisk 与 512M 内存高端 NPU/WOE 保留区碰撞。若内存版网口异常，直接断电重启即可无损回到原厂系统。)*

```text
setenv ipaddr 192.168.1.1
setenv serverip 192.168.1.100
setenv initrd_high 0x8f800000
ping 192.168.1.100
tftpboot 0x88000000 immortalwrt-zte-zx279133-zte_f7615uv3b-initramfs.itb
bootm 0x88000000#config-1
```

等待跑码进入内存版 ImmortalWrt，确认网口可正常访问后，先执行 `cat /proc/mtd` 核对分区并备份前 6 个只读原厂分区（`mtd0`..`mtd5`）及尾部 `mtd8`（`bbt_reserved`）。

### 第 3 步：在内存版中格式化 `ubi` 分区并刷入正式固件

确认 `cat /proc/mtd` 中 `ubi` 对应 `mtd7` 后，将 `squashfs-sysupgrade.bin` 传至 `/tmp/` 并执行：

```bash
ubidetach -m 7 2>/dev/null || true
ubiformat /dev/mtd7 -y
sysupgrade -n /tmp/immortalwrt-zte-zx279133-zte_f7615uv3b-squashfs-sysupgrade.bin
```

### 第 4 步：升级重启时中断进入 U-Boot，修改并保存环境变量

`sysupgrade` 刷写完成后会自动触发重启；**在重启瞬间立即连按回车 / 空格 / `Ctrl+C` 打断进入 U-Boot**，按本机型 DTS 分区布局设置 `mtdparts` 与 `bootcmd` 并保存（完整保护前 `23 MiB` 与尾部 `1 MiB` `bbt_reserved`）：

```text
setenv mtdparts 'mtdparts=spi-nand0:256m@0x0(whole flash),3m@0x0(u-boot),2m@0x300000(others),2m@0x500000(parameter tags),2m@0x700000(wlan),8m@0x900000(usercfg),6m@0x1100000(preplugin),16m@0x1700000(kernel),216m@0x2700000(ubi),1m@0xff00000(bbt_reserved)'
setenv bootcmd 'mtd read kernel 0x88000000; bootm 0x88000000#config-1'
mtd list
saveenv
reset
```

*(等价裸片偏移写法：`setenv bootcmd 'mtd read spi-nand0 0x88000000 0x1700000 0x1000000; bootm 0x88000000#config-1'`；请以 `mtd list` 实际显示的设备名 `spi-nand0` 为准。)*

执行 `reset` 后由新 `bootcmd` 引导正式系统；后续升级直接在 LuCI 上传 `squashfs-sysupgrade.bin` 即可。

> [!NOTE]
> 本机型尚处于【测试 / 未实机验证】阶段：若实机 U-Boot 存在类似 G7615 的 `bootcmd` 自愈重置逻辑，请在重启后通过 `printenv` 复核 `bootcmd` 是否被改回原厂，必要时配合解锁 U-Boot 或自定义宏变量引导。

---

## 四、DTS 分区布局与防变砖红线

| MTD | 分区名 | 起始偏移 | 大小 | 属性与说明 |
| :--- | :--- | :--- | :--- | :--- |
| `mtd0` | `u-boot` | `0x00000000` | `3 MiB` | **RO，严禁擦除** |
| `mtd1` | `others` | `0x00300000` | `2 MiB` | **RO，严禁擦除** |
| `mtd2` | `parameter tags` | `0x00500000` | `2 MiB` | **RO，严禁擦除**（含 `TAGH0201` 与 `bob_GN28L96_gpon.bin` 校准） |
| `mtd3` | `wlan` | `0x00700000` | `2 MiB` | **RO，严禁擦除**（含 MT7916 校准与备份 `paramtag`） |
| `mtd4` | `usercfg` | `0x00900000` | `8 MiB` | **RO，严禁擦除**（含备份校准） |
| `mtd5` | `preplugin` | `0x01100000` | `6 MiB` | **RO，严禁擦除** |
| `mtd6` | `kernel` | `0x01700000` | `16 MiB` | 可写，原厂 `kernel1` 起点（裸 FIT `config-1`） |
| `mtd7` | `ubi` | `0x02700000` | `216 MiB` | 可写，动态 `linux,ubi`（`rootfs` + `rootfs_data`） |
| `mtd8` | `bbt_reserved` | `0x0ff00000` | `1 MiB` | **RO，严禁擦除**（闪存尾部坏块表保留区） |
