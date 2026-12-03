# STAR SG350H（兼容 SG351 / SG350 v1.1）TTL 刷机教程

- **适用机型**：STAR SG350H（兼容 SG351 / SG350 v1.1）— **已实测**
- **Target Profile**：`star_sg350h`
- **硬件规格**：`ZX279133`（双核 A53）、512 MiB DDR、256 MiB 并行 NAND / SPI-NAND 双兼容、10G XG-PON/10G-EPON + 1× 2.5G (`GPY211C`) + 3× 1G + USB
- **引导特点**：**`zxboot-ubi` 零环境变量修改方案**，无需改动原厂 U-Boot 任何参数

---

## 一、所需固件文件

| 用途 | 文件名 |
| :--- | :--- |
| **1. 内存引导包**（放进 TFTP 目录） | `immortalwrt-zte-zx279133-star_sg350h-initramfs.itb` |
| **2. 正式持久化包**（在内存版中刷入） | `immortalwrt-zte-zx279133-star_sg350h-squashfs-sysupgrade.bin` |

---

## 二、硬件连接与网络准备

1. **TTL 串口接线**：
   - 使用 **3.3V** USB-TTL，仅接 `TX` / `RX` / `GND`（交叉接 `TX↔RX`，**严禁接 `VCC`**）。
   - 串口终端设置为 **`115200 8N1`**，流控 `None`。
2. **网线与电脑静态 IP**：
   - 网线直连电脑与光猫的 **2.5G 网口**（U-Boot 下为 `eth0`）。
   - 电脑以太网适配器设为静态 IP：`192.168.1.100`，子网掩码 `255.255.255.0`，默认网关 `192.168.1.1`。
3. **启动 TFTP 服务端**：
   - 将 `immortalwrt-zte-zx279133-star_sg350h-initramfs.itb` 放入 TFTP 根目录，放行防火墙 **UDP 69** 端口。

---

## 三、TTL + TFTP 刷机步骤

### 第 1 步：中断进入 U-Boot

1. 打开串口终端，给光猫通电。
2. 原厂 `bootdelay=1`，通电瞬间在串口终端**连续快速敲击回车键（或空格键）**，直至出现 `=>` 或 `ZXIC>` 提示符。

### 第 2 步：TFTP 加载并启动内存版固件

光猫默认通常为 `ipaddr=192.168.1.1`、`serverip=192.168.1.100`；如 `printenv` 显示不一致，先执行 `setenv`（无需 `saveenv`）：

```text
setenv ipaddr 192.168.1.1
setenv serverip 192.168.1.100
tftpboot 0x88000000 immortalwrt-zte-zx279133-star_sg350h-initramfs.itb
bootm 0x88000000
```

等待约 **15~30 秒**，串口跑码完成后按回车即可进入内存版 ImmortalWrt Shell。

### 第 3 步：备份原厂只读分区（强烈建议）

首次刷机请在内存版中执行 `cat /proc/mtd` 确认分区，并用 `dd` 或 `nanddump` 备份 `boot`、`others`、`parameter tags`、`GN25L95_datas` 到电脑保存。

### 第 4 步：刷入正式持久化固件

任选以下两种方式之一：

- **方式 A（Web 界面）**：浏览器访问 `http://192.168.1.1`（`root` 无密码）→ **系统 → 备份与升级** → 上传 `immortalwrt-zte-zx279133-star_sg350h-squashfs-sysupgrade.bin`，**取消勾选“保留当前配置”** 并刷写。
- **方式 B（SSH / 串口命令行）**：将正式包传至 `/tmp/` 后执行：
  ```bash
  sysupgrade -n /tmp/immortalwrt-zte-zx279133-star_sg350h-squashfs-sysupgrade.bin
  ```

系统会自动擦写 `kernel1`（`32 MiB @ 0x02200000`）并格式化跨段拼接的 `211 MiB` UBI 分区（`ubiconcat0` `32M @ 0x00200000` + `ubiconcat1` `179M @ 0x04c00000`），完成后自动重启。

### 第 5 步：正常启动现象说明

> [!NOTE]
> 重启时串口会打印 **`search kernel0 image failed`**，这属于**完全正常现象**！因为原厂 `kernel0` 空间已被回收作为 `ubiconcat0` 并入 211 MiB 共享 UBI，原厂 `zxboot` 会在约 0.1 秒内自动跳过并无缝引导 `kernel1`（`conf@00080002`）启动正式系统。

---

## 四、防变砖红线（严禁擦除的只读分区）

| 分区名 | 起始偏移 | 大小 | 说明 |
| :--- | :--- | :--- | :--- |
| `boot` | `0x00000000` | `2 MiB` | 原厂 U-Boot（RO） |
| `others` | `0x04200000` | `6 MiB` | 原厂扩展参数区（RO） |
| `parameter tags` | `0x04800000` | `4 MiB` | MAC / SN / LOID 等出厂参数（RO） |
| `GN25L95_datas` | `0x0ff00000` | `1 MiB` | 光模块 BOSA 校准表（RO） |
