# ZTE ZXHN G7615AV5（FTTR 主网关）TTL 刷机教程【测试 / 未实机验证】

- **适用机型**：ZTE ZXHN G7615AV5（`vid=104`，FTTR 主网关）— **测试 / 未实机验证**
- **Target Profile**：`zte_g7615av5`
- **硬件规格**：`ZX279133`（`133s` 安全启动，双核 A53）、512 MiB DDR（含 32 MiB WOE 预留）、256 MiB SPI-NAND、上行 Combo PON（`GN28L95` @ I2C0，支持 XG-PON / GPON / 10G-EPON）+ `ZX279201A` 伴随桥 10GBASE-R `UNI57` 硬件卸载 1× 2.5G (`RTL8226B`) + 3× 1G + 双 USB + 16-bit 前面板移位 LED + 默认内置 `MT7916` Wi-Fi 6（`mtwifi` + 0-CPU WOE + `wlan` JFFS2 校准自动提取；下行 FTTR mini-OLT 暂未适配）
- **引导特点**：**开启 SecBoot 的 `nand-ubi` 方案**（`16 MiB kernel @ 0x01700000` + `217 MiB ubi @ 0x02700000`，裸 FIT `config-1`），**首次刷机须先通过内存版完成备份与正式包升级，最后在重启进入 U-Boot 时修改并保存 `mtdparts` 与 `bootcmd`**

---

## 一、所需固件文件

| 用途 | 文件名 |
| :--- | :--- |
| **1. 内存引导包**（放进 TFTP 目录） | `immortalwrt-zte-zx279133-zte_g7615av5-initramfs.itb` |
| **2. 正式持久化包**（在内存版中刷入） | `immortalwrt-zte-zx279133-zte_g7615av5-squashfs-sysupgrade.bin` |

> [!CAUTION]
> **严禁套用 F7005MV3 的 `0x00700000` 偏移！**
> F7005MV3 的 `kernel` 起点为 `0x00700000`，而 **G7615AV5 的 `kernel` 起点为 `0x01700000`**（前 `23 MiB` 全部为只读保护区，含 `wlan` Wi-Fi/光校准与 `usercfg`/`middle`）。若错误套用 `0x00700000`，将直接覆写摧毁 `wlan` 与原厂分区！

---

## 二、硬件连接与网络准备

1. **TTL 串口接线**：`3.3V` USB-TTL（严禁接 `VCC`），参数 **`115200 8N1`**，流控 `None`（控制台 `ttyAMA0`）。
2. **电脑静态 IP 与 TFTP**：网线直连电脑与光猫网口（建议优先尝试千兆口 **LAN2~LAN4**），电脑设为静态 IP `192.168.1.100/24`（网关 `192.168.1.1`），启动 TFTP 服务端并放行 UDP 69 端口。

---

## 三、TTL + TFTP 刷机步骤（先内存升级，后改 U-Boot 环境变量）

### 第 1 步：中断进入 U-Boot 并留档原厂环境（暂不修改 `env`）

通电瞬间连续快速按 **回车 / 空格 / `Ctrl+C`** 进入 U-Boot 命令行，先执行以下命令留档（**此处切勿修改环境变量或执行 `saveenv`**）：

```text
printenv
mtd list
```

### 第 2 步：不改环境变量，先 TFTP 加载并启动内存版固件

*(内存固件仅在 DDR 中临时运行，不会擦写或损坏任何原厂分区；此处临时设置仅对当次会话生效，**切勿执行 `saveenv`**。`setenv initrd_high 0x8f800000` 用于防止 ramdisk 与 512M 内存高端 NPU/WOE 保留区碰撞；若遇到无法进入 Web 界面，直接断电重启即可无损回原厂，并提供完整 TTL 日志排查。)*

```text
setenv ipaddr 192.168.1.1
setenv serverip 192.168.1.100
setenv initrd_high 0x8f800000
ping 192.168.1.100
tftpboot 0x88000000 immortalwrt-zte-zx279133-zte_g7615av5-initramfs.itb
bootm 0x88000000#config-1
```

等待跑码进入内存版 ImmortalWrt，确认网口与 Web（`http://192.168.1.1`）可正常访问后，先执行 `cat /proc/mtd` 核对分区并备份前 6 个只读原厂分区（`mtd0`..`mtd5`）至电脑。

### 第 3 步：在内存版中格式化 `ubi` 分区并刷入正式固件

确认 `cat /proc/mtd` 中 `ubi` 对应 `mtd7` 后，将 `squashfs-sysupgrade.bin` 传至 `/tmp/` 并执行：

```bash
ubidetach -m 7 2>/dev/null || true
ubiformat /dev/mtd7 -y
sysupgrade -n /tmp/immortalwrt-zte-zx279133-zte_g7615av5-squashfs-sysupgrade.bin
```

### 第 4 步：升级重启时中断进入 U-Boot，修改并保存环境变量

`sysupgrade` 刷写完成后会自动触发重启；**在重启瞬间立即连按回车 / 空格 / `Ctrl+C` 打断进入 U-Boot**，按本机型 DTS 分区布局设置 `mtdparts` 与 `bootcmd` 并保存（保留前 `23 MiB` 原厂分区，`kernel` 位于 `0x01700000`，`ubi` 位于 `0x02700000`）：

```text
setenv mtdparts 'mtdparts=spi-nand0:256m@0x0(whole flash),3m@0x0(u-boot),2m@0x300000(others),2m@0x500000(parameter tags),2m@0x700000(wlan),8m@0x900000(usercfg),6m@0x1100000(middle),16m@0x1700000(kernel),217m@0x2700000(ubi)'
setenv bootcmd 'mtd read kernel 0x88000000; bootm 0x88000000#config-1'
mtd list
saveenv
reset
```

*(等价裸片偏移写法：`setenv bootcmd 'mtd read spi-nand0 0x88000000 0x1700000 0x1000000; bootm 0x88000000#config-1'`；请以 `mtd list` 实际显示的设备名 `spi-nand0` 为准。)*

执行 `reset` 后由新 `bootcmd` 引导正式系统；后续日常升级直接在 LuCI 上传 `squashfs-sysupgrade.bin` 即可。

> [!NOTE]
> 本机型尚处于【测试 / 未实机验证】阶段：若实机 U-Boot 存在类似 G7615 的 `bootcmd` 自愈重置逻辑，需在重启后通过 `printenv` 复核 `bootcmd` 是否被改回原厂，必要时配合解锁 U-Boot 或自定义宏变量引导。

---

## 四、DTS 分区布局、防变砖红线与原厂 `env` 还原

| MTD | 分区名 | 起始偏移 | 大小 | 属性与说明 |
| :--- | :--- | :--- | :--- | :--- |
| `mtd0` | `u-boot` | `0x00000000` | `3 MiB` | **RO，严禁擦除**（含 `133s` 安全启动链与 `0x280000` 明文环境变量，`U-Boot V3.0.6P1N6`） |
| `mtd1` | `others` | `0x00300000` | `2 MiB` | **RO，严禁擦除** |
| `mtd2` | `parameter tags` | `0x00500000` | `2 MiB` | **RO，严禁擦除**（MAC / SN / 出厂参数） |
| `mtd3` | `wlan` | `0x00700000` | `2 MiB` | **RO，严禁擦除**（MT7916 Wi-Fi / 光校准） |
| `mtd4` | `usercfg` | `0x00900000` | `8 MiB` | **RO，严禁擦除** |
| `mtd5` | `middle` | `0x01100000` | `6 MiB` | **RO，严禁擦除** |
| `mtd6` | `kernel` | `0x01700000` | `16 MiB` | 可写，置于原厂 `kernel1` 起点（裸 FIT `config-1`） |
| `mtd7` | `ubi` | `0x02700000` | `217 MiB` | 可写，动态 `linux,ubi`（`rootfs` + `rootfs_data`） |

> [!TIP]
> **原厂 U-Boot 环境变量还原参考（提取自原厂 `u-boot` 分区 `0x280000`）**：
> 若在未执行 `ubiformat` / `sysupgrade` 覆盖原厂分区的情况下误改了 U-Boot 环境变量（或恢复原厂分区镜像后需要回退原厂引导），可在 U-Boot 命令行执行以下命令还原：
> ```text
> setenv fdt_high 84000000
> setenv mtdids 'nand0=spi-nand0'
> setenv mtdparts 'mtdparts=spi-nand0:256m@0x0(whole flash),3m@0x0(u-boot),2m@0x300000(others),2m@0x500000(parameter tags),2m@0x700000(wlan),8m@0x900000(usercfg),6m@0x1100000(middle),48m@0x1700000(kernel1),48m@0x4700000(kernel2),44m@0x7700000(osgi1),44m@0xa300000(osgi2),49m@0xcf00000(plugin_data),48m@0x1700000(rootfs1),48m@0x4700000(rootfs2),'
> setenv bootargs 'console=ttyAMA0,115200n8  patch=9ff70000 earlyprintk=pl011,0x10d0d000 swiotlb=128 vid=104 pcie_pme=nomsi root=/dev/mtdblock12 ro rootfstype=jffs2 mem=512M; '
> setenv bootcmd 'zxboot'
> saveenv
> reset
> ```
