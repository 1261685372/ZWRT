# Skyworth SK-D849N CU（中国联通）TTL 刷机教程【测试 / 未实机验证】

- **适用机型**：Skyworth SK-D849N CU（中国联通，`vid=2` / `TDY09`）— **测试 / 未实机验证**
- **Target Profile**：`skyworth_sk-d849n-cu`
- **硬件规格**：`ZX279133`（`133s` 安全启动，双核 A53）、512 MiB DDR（含 32 MiB WOE 预留）、256 MiB SPI-NAND、10G XG-PON/10G-EPON（`GN28L95`/`UX3361`）+ 1× 2.5G (`RTL8221B-VB-CG`) + 3× 1G + 双 USB + MT7916 Wi-Fi 6
- **引导特点**：**开启 SecBoot 的 `nand-ubi` 方案**（`22 MiB kernel @ 0x00200000` + `224 MiB ubi @ 0x02000000`，裸 FIT `config-1`），**首次刷机须先通过内存版完成备份与正式包升级，最后在重启进入 U-Boot 时修改并保存 `mtdparts` 与 `bootcmd`**

---

## 一、所需固件文件

| 用途 | 文件名 |
| :--- | :--- |
| **1. 内存引导包**（放进 TFTP 目录） | `immortalwrt-zte-zx279133-skyworth_sk-d849n-cu-initramfs.itb` |
| **2. 正式持久化包**（在内存版中刷入） | `immortalwrt-zte-zx279133-skyworth_sk-d849n-cu-squashfs-sysupgrade.bin` |

> [!CAUTION]
> **特殊“夹层”分区结构警告（严禁套用其他机型偏移）！**
> 本机型保留了原厂分区位置：`kernel` 位于 `0x00200000`（`22 MiB`），而 **`others`、`wlan`、`parameter tags` 三个关键校准/参数分区夹在 `0x01800000..0x02000000` 之间**，`ubi` 从 `0x02000000` 开始。
> 切勿套用 F7005MV3 / G7615AV5 / SK-D840N 的分区命令，否则将直接擦毁夹在中间的 `wlan` 与 `parameter tags` 校准数据！

---

## 二、硬件连接与网络准备

1. **TTL 串口接线**：`3.3V` USB-TTL（严禁接 `VCC`），参数 **`115200 8N1`**，流控 `None`。
2. **电脑静态 IP 与 TFTP**：网线直连电脑与光猫网口，电脑设为静态 IP `192.168.1.100/24`（网关 `192.168.1.1`），启动 TFTP 服务端并放行 UDP 69 端口。

---

## 三、TTL + TFTP 刷机步骤（先内存升级，后改 U-Boot 环境变量）

### 第 1 步：中断进入 U-Boot 并留档原厂环境（暂不修改 `env`）

通电瞬间连续快速按 **回车 / 空格 / `Ctrl+C`** 进入 U-Boot 命令行，先留档原厂环境与分区表（**此处切勿修改或执行 `saveenv`**）：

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
tftpboot 0x88000000 immortalwrt-zte-zx279133-skyworth_sk-d849n-cu-initramfs.itb
bootm 0x88000000#config-1
```

等待跑码进入内存版 ImmortalWrt，确认网口可正常访问后，先执行 `cat /proc/mtd` 核对分区并备份 `u-boot`、`parameter tags`、`others`、`wlan` 全部 4 个只读分区。

### 第 3 步：在内存版中格式化 `ubi` 分区并刷入正式固件

确认 `cat /proc/mtd` 中 `ubi` 对应 `mtd5` 后，将 `squashfs-sysupgrade.bin` 传至 `/tmp/` 并执行：

```bash
ubidetach -m 5 2>/dev/null || true
ubiformat /dev/mtd5 -y
sysupgrade -n /tmp/immortalwrt-zte-zx279133-skyworth_sk-d849n-cu-squashfs-sysupgrade.bin
```

### 第 4 步：升级重启时中断进入 U-Boot，修改并保存环境变量

`sysupgrade` 刷写完成后会自动触发重启；**在重启瞬间立即连按回车 / 空格 / `Ctrl+C` 打断进入 U-Boot**，按本机型 DTS 物理偏移设置 `mtdparts` 与 `bootcmd` 并保存（完整避开中间 `0x01800000..0x02000000` 校准夹层）：

```text
setenv mtdparts 'mtdparts=spi-nand0:256m@0x0(whole flash),2m@0x0(u-boot),22m@0x200000(kernel),1m@0x1800000(others),4m@0x1900000(wlan),3m@0x1d00000(parameter tags),224m@0x2000000(ubi)'
setenv bootcmd 'mtd read kernel 0x88000000; bootm 0x88000000#config-1'
mtd list
saveenv
reset
```

*(等价裸片偏移写法：`setenv bootcmd 'mtd read spi-nand0 0x88000000 0x200000 0x1600000; bootm 0x88000000#config-1'`；请以 `mtd list` 实际显示的设备名 `spi-nand0` 为准。)*

执行 `reset` 后由新 `bootcmd` 引导正式系统；后续升级直接在 LuCI 上传 `squashfs-sysupgrade.bin` 即可。

> [!NOTE]
> 本机型尚处于【测试 / 未实机验证】阶段：若实机 U-Boot 存在类似 G7615 的 `bootcmd` 自愈重置逻辑，请在重启后通过 `printenv` 复核 `bootcmd` 是否生效。

---

## 四、DTS 分区布局与防变砖红线

*(注：下表 MTD 编号对应 Linux 内核 DTS 定义顺序，`ubi` 为 `mtd5`)*

| MTD | 分区名 | 起始偏移 | 大小 | 属性与说明 |
| :--- | :--- | :--- | :--- | :--- |
| `mtd0` | `u-boot` | `0x00000000` | `2 MiB` | **RO，严禁擦除** |
| `mtd1` | `parameter tags` | `0x01d00000` | `3 MiB` | **RO，严禁擦除**（含区域码 / MAC / 光校准） |
| `mtd2` | `kernel` | `0x00200000` | `22 MiB` | 可写，裸 FIT `config-1` |
| `mtd3` | `others` | `0x01800000` | `1 MiB` | **RO，严禁擦除**（位于 `kernel` 与 `ubi` 之间） |
| `mtd4` | `wlan` | `0x01900000` | `4 MiB` | **RO，严禁擦除**（含 MT7916 Wi-Fi 与光校准） |
| `mtd5` | `ubi` | `0x02000000` | `224 MiB` | 可写，动态 `linux,ubi`（`rootfs` + `rootfs_data`） |
