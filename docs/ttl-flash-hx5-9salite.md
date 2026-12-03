# CMDC HX5-9saLite（OEM F627 V6.0）TTL 刷机教程

- **适用机型**：CMDC HX5-9saLite（OEM F627 V6.0）— **已实测（PR #19）**
- **Target Profile**：`cmdc_hx5-9salite`
- **硬件规格**：`ZX279133`（双核 A53）、512 MiB DDR、256 MiB 并行 Denali NAND、10G XG-PON/10G-EPON + 1× 2.5G (`RTL8226`/`RTL8221B`) + 3× 1G + 双 USB
- **引导特点**：**`zxboot-ubi` 零环境变量修改方案**，纯 FIT 配置节点为 `conf@00180491`（由原厂 `zxboot` 从 `others+0x400000` 的 `ZXICVID` 自动解析）

---

## 一、所需固件文件

| 用途 | 文件名 |
| :--- | :--- |
| **1. 内存引导包**（放进 TFTP 目录） | `immortalwrt-zte-zx279133-cmdc_hx5-9salite-initramfs.itb` |
| **2. 正式持久化包**（在内存版中刷入） | `immortalwrt-zte-zx279133-cmdc_hx5-9salite-squashfs-sysupgrade.bin` |

---

## 二、硬件连接与网络准备

1. **TTL 串口接线**：`3.3V` USB-TTL（严禁接 `VCC`），参数 **`115200 8N1`**，流控 `None`。
2. **电脑网络配置**：静态 IP `192.168.1.100/24`（网关 `192.168.1.1`），启动 TFTP 服务端并放行 UDP 69 端口。
3. **网口连接**：使用网线连接电脑与光猫 2.5G 网口（如该口在 U-Boot 下无响应，可依次尝试其他 LAN 口）。

> [!NOTE]
> 本机型的闪存分区布局与引导架构与 STAR SG350H 逐字节一致，但仓库内暂未收录 HX5-9saLite 专属的主板 UART 丝印照片与特定中断键位实录；如遇到不同中断键位，可尝试通电连按回车 / 空格 / `Ctrl+C` 并结合 `printenv` 确认默认网口与 IP。

---

## 三、TTL + TFTP 刷机步骤

### 第 1 步：中断进入 U-Boot 并 TFTP 引导内存版

进入 U-Boot 提示符后，确认或临时设置 IP（无需 `saveenv`），加载 `initramfs.itb`：

```text
setenv ipaddr 192.168.1.1
setenv serverip 192.168.1.100
tftpboot 0x88000000 immortalwrt-zte-zx279133-cmdc_hx5-9salite-initramfs.itb
bootm 0x88000000#conf@00180491
```

*(注：若直接执行 `bootm 0x88000000` 亦可命中默认配置；显式指定 `#conf@00180491` 可确保匹配原厂 `ZXICVID` 节点。)*

### 第 2 步：备份原厂只读与校准分区

进入内存版 ImmortalWrt（`http://192.168.1.1`，`root` 无密码）后，强烈建议先备份 `boot`、`others`、`parameter tags`、`GN25L95_datas`。

### 第 3 步：刷入正式持久化固件

通过 LuCI（**系统 → 备份与升级**，取消勾选“保留配置”）或命令行刷写：

```bash
sysupgrade -n /tmp/immortalwrt-zte-zx279133-cmdc_hx5-9salite-squashfs-sysupgrade.bin
```

升级脚本将自动写入 `kernel1`（`32 MiB @ 0x02200000`）并建立 `211 MiB` 跨段拼接 UBI（`ubiconcat0` `32M @ 0x00200000` + `ubiconcat1` `179M @ 0x04c00000`）。重启后串口出现 `search kernel0 image failed` 属正常现象，原厂 `zxboot` 会自动从 `kernel1` 启动正式系统。

---

## 四、防变砖红线（严禁擦除的只读分区）

| 分区名 | 起始偏移 | 大小 | 说明 |
| :--- | :--- | :--- | :--- |
| `boot` | `0x00000000` | `2 MiB` | 原厂 U-Boot（RO） |
| `others` | `0x04200000` | `6 MiB` | 含 `ZXICVID` SOFT VID，决定 `zxboot` 配置节点（RO） |
| `parameter tags` | `0x04800000` | `4 MiB` | MAC / SN / 出厂参数（RO） |
| `GN25L95_datas` | `0x0ff00000` | `1 MiB` | 含 `UX3361.ini` 光模块校准数据（RO） |
