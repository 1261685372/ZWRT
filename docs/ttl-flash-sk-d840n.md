# Skyworth SK-D840N（中国移动无 Wi-Fi 光猫）TTL 刷机教程

- **适用机型**：Skyworth SK-D840N（中国移动，`vid=5` / `TDY0A`，无 Wi-Fi）— **已实测（#41）**
- **Target Profile**：`skyworth_sk-d840n`
- **硬件规格**：`ZX279133`（双核 A53）、512 MiB DDR、256 MiB SPI-NAND（多批次兼容 `GD5F2GM7UExxG` / `Unim` / `Winbond`）、10G XG-PON/GPON/10G-EPON + 1× 2.5G (`RTL8226`/`RTL8221B`) + 3× 1G + 双 USB
- **引导特点**：**`zxboot-ubi` 零环境变量修改方案**，原厂 `U-Boot 2021.01-svn308776` 自动跳过已格为 UBI 的 `kernel0` 并直启 `kernel1`（固定 `bootm 0x880001e0#conf@133`）

---

## 一、所需固件文件

| 用途 | 文件名 |
| :--- | :--- |
| **1. 内存引导包**（放进 TFTP 目录） | `immortalwrt-zte-zx279133-skyworth_sk-d840n-initramfs.itb` |
| **2. 正式持久化包**（在内存版中刷入） | `immortalwrt-zte-zx279133-skyworth_sk-d840n-squashfs-sysupgrade.bin` |

---

## 二、硬件连接与网络准备

1. **TTL 串口接线**：`3.3V` USB-TTL（严禁接 `VCC`），参数 **`115200 8N1`**，流控 `None`。
2. **电脑网络配置**：静态 IP `192.168.1.100/24`（网关 `192.168.1.1`），启动 TFTP 服务端并放行 UDP 69 端口。
3. **网口连接**：网线直连电脑与光猫 2.5G 网口（如该口在 U-Boot 下无响应，可依次切换其他 LAN 口）。

> [!NOTE]
> 本机型与 SG350H 同属免改环境变量的 `zxboot-ubi` 方案，但仓库暂未保存 SK-D840N 专属的实机 U-Boot 中断键位与默认 TFTP 网口实录；中断 U-Boot 时请依次尝试通电连按回车 / 空格 / `Ctrl+C`，并以 `printenv` 实际输出为准。

---

## 三、TTL + TFTP 刷机步骤

### 第 1 步：中断进入 U-Boot 并 TFTP 引导内存版

进入 U-Boot 命令行后执行（无需 `saveenv`）：

```text
setenv ipaddr 192.168.1.1
setenv serverip 192.168.1.100
tftpboot 0x88000000 immortalwrt-zte-zx279133-skyworth_sk-d840n-initramfs.itb
bootm 0x88000000#conf@133
```

### 第 2 步：备份原厂只读与校准分区

进入内存版 ImmortalWrt（`http://192.168.1.1`，`root` 无密码）后，请务必先备份全部 6 个原厂只读分区（见第四节）。

> [!TIP]
> **多批次 SPI-NAND 提示**：SK-D840N 存在 `GD5F2GM7UExxG`、`Unim`、`Winbond` 等多批次闪存颗粒差异，首次刷机前请留存完整只读分区或编程器备份。

### 第 3 步：刷入正式持久化固件

通过 LuCI（**系统 → 备份与升级**，取消勾选“保留配置”）或命令行执行：

```bash
sysupgrade -n /tmp/immortalwrt-zte-zx279133-skyworth_sk-d840n-squashfs-sysupgrade.bin
```

升级脚本将自动写入 `kernel1`（`32 MiB @ 0x02200000`）并建立 `196 MiB` 跨段拼接动态 UBI（`ubiconcat0` `32M @ 0x00200000` + `ubiconcat1` `164M @ 0x05c00000`）。重启后原厂 `zxboot` 会自动跳过 `kernel0` 并从 `kernel1`（`conf@133`）引导正式系统。

---

## 四、防变砖红线（严禁擦除的只读分区）

本机型将 6 个原厂及校准分区原位只读保护，**严禁擦除或覆盖**：

| 分区名 | 起始偏移 | 大小 | 说明 |
| :--- | :--- | :--- | :--- |
| `boot` | `0x00000000` | `2 MiB` | 原厂 U-Boot（RO） |
| `others` | `0x04200000` | `6 MiB` | 原厂扩展区（RO） |
| `parameter tags` | `0x04800000` | `4 MiB` | MAC / SN / 出厂参数与校准（RO） |
| `usercfg` | `0x04c00000` | `8 MiB` | 原厂配置与校准备份（RO） |
| `middleware` | `0x05400000` | `4 MiB` | 原厂中间件区（RO） |
| `wlan` | `0x05800000` | `4 MiB` | 原厂校准数据区（RO） |
