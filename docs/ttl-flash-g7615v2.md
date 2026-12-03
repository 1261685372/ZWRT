# ZTE ZXHN G7615V2（中国联通 FTTR 主网关）U-Boot / SecBoot 解析与 TTL 刷机教程【测试 / 未实机验证】

- **适用机型**：ZTE ZXHN G7615V2（中国联通，HW V2.0，`vid=77` / `0x4d`，FTTR Wi-Fi 6 主网关，原厂固件 `V3.0.5P1N25`）— **测试 / 未实机验证**
- **Target Profile**：`zte_g7615v2`
- **硬件规格**：`ZX279133`（`133s` 硬件安全启动，双核 Cortex-A53）、`512 MiB` DDR（统一 `32 MiB` PON NPU `se-ddr` @ `0x91000000` + `32 MiB` Wi-Fi WOE @ `0x93000000`）、`256 MiB` SPI-NAND（`128 KiB` 擦除块）、10G XG-PON / GPON / XGS-PON / 1G-EPON / 10G-EPON 多模自适应上行光口（本样本出厂 `GN28L97`，上行光管理总线为 **SoC `I2C0`** `gpio0.7`/`0.8`）+ 1× 2.5G（`RTL8226B` / `RTL8221B` @ MDIO0 PHY1）+ 3× 1G + 双 USB + `MT7916` Wi-Fi 6（下行 FTTR `mini-olt` 从光口与 POTS 语音口暂未适配）
- **引导方案**：**开启 `133s` SecBoot 的 `nand-ubi` 方案**（`16 MiB kernel @ 0x01700000` 裸 FIT `config-1` + `216 MiB ubi @ 0x02700000` 动态共享 UBI），通过修改原厂明文 U-Boot 环境变量 `mtdparts`、`initrd_high` 与 `bootcmd` 绕过 `zxboot` 容器验签

---

## 一、原厂 `mtd01_u-boot.bin`、`others` 与 `133s` SecBoot 逆向现状

基于原厂 SPI-NAND 完整提取的 `mtd01_u-boot.bin`（`3 MiB`）、`mtd02_others.bin`（`2 MiB`）与 `mtd07/08_kernel1/2.bin`（各 `48 MiB`）二进制实测结构如下：

### 1. `u-boot` 分区（`mtd0`，`0x00000000..0x00300000`）内部精确布局

| 分区内部偏移 | 有效长度 | 加密 / 校验状态 | 内容与硬件作用 |
| :--- | :--- | :--- | :--- |
| `0x000000..0x01ffff` | `128 KiB`（载荷 `48 KiB`） | **`133s` 硬件加密 + 签名**（`+0x10` 魔数 `"133s"`，首 16B `7294a9b4...`） | 一级引导 **SPL**（由 `ZX279133` 片上 BootROM 读取硬件 eFuse 密钥直接验签并解密执行） |
| `0x020000..0x0f883f` | `~866 KiB`（载荷 `864 KiB`） | **`133s` 硬件加密 + 签名**（`+0x20010` 魔数 `"133s"`） | 主引导程序 **U-Boot Proper**（`U-Boot V3.0.5P1N13 20240827162208`） |
| `0x140000..0x175d7f`<br>`0x180000..0x1b5d7f` | 各 `~215.4 KiB` | 专用安全监控头（`11111111dddddddd3333333388888888`） | 主备双份 **EL3 TrustZone / PSCI 安全监控固件**（`2024-08-27`），启动后常驻物理内存 `0x9ff70000`（DTS 已通过 `secmon_reserved` 锁定保护 `576 KiB`） |
| `0x280000..0x29ffff` | `128 KiB`（单擦除块） | **明文未加密**（标准 4 字节小端 `CRC32 = 0x40167978`） | **原厂 U-Boot 环境变量区**（`saveenv` 落盘位置，非冗余单扇区格式） |

*(注：其余擦除块 `0x100000..0x13ffff`、`0x1c0000..0x27ffff` 与 `0x2a0000..0x2fffff` 均为全 `0xFF` 空白预留区。)*

### 2. 原厂默认 U-Boot 环境变量基线（提取自 `0x280000`）

```text
baudrate=115200
bootdelay=1
bootcmd=zxboot
bootargs=console=ttyAMA0,115200n8  patch=9ff70000 earlyprintk=pl011,0x10d0d000 swiotlb=128 vid=77 pcie_pme=nomsi root=/dev/mtdblock12 ro rootfstype=jffs2 mem=512M; 
ethact=eth0
ethaddr=00:29:47:00:00:32
fdt_high=84000000
fdtcontroladdr=9ee4caf0
ipaddr=192.168.1.1
serverip=192.168.1.100
mtdids=nand0=spi-nand0
mtdparts=mtdparts=spi-nand0:256m@0x0(whole flash),3m@0x0(u-boot),2m@0x300000(others),2m@0x500000(parameter tags),2m@0x700000(wlan),8m@0x900000(usercfg),6m@0x1100000(preplugin),48m@0x1700000(kernel1),48m@0x4700000(kernel2),16m@0x7700000(framework),16m@0x8700000(framework1),104m@0x9700000(plugin_data),48m@0x1700000(rootfs1),48m@0x4700000(rootfs2),
versioninfo=U-Boot V3.0.5P1N13 20240827162208 0x1700000 0x00 0x83 0x83 0x560000
```

### 3. SecBoot 边界、引导机制与 `512 MiB` 内存防撞规则

1. **严禁替换或刷写 `mtd0`（`u-boot`）**：本机 SoC 已熔断启用 `133s` 硬件安全启动，BootROM 上电强制校验 `0x000000` 处的 `"133s"` 签名密文。**绝对禁止**刷入任何未签名的第三方或明文 U-Boot（如 `ZTE-MAX.mtd0.bootloader.bin` 或一代 `G7615` 引导），否则上电即变死砖，只能拆焊 SPI-NAND 用编程器回写本机原厂备份的 `mtd01_u-boot.bin`。
2. **为什么不能使用原厂 `zxboot`**：原厂 `mtd02_others` 记录双槽标志（`BootImageNum=0x00000000`），`zxboot` 读取 `kernel1`（`0x01700000`）或 `kernel2`（`0x04700000`）时，强制校验 `0x99999999` 容器头部的 **256 字节 RSA-2048 签名**及 `+0x1e0`（`c34f5e5e`）之后的 **`133s` AES 加密 FIT 载荷**，未签名开源固件无法通过 `zxboot` 引导。
3. **为什么必须按“先纯内存启动验证 → 备份全分区 → 验证 `saveenv` 冷启持久化 → 最后写闪存”顺序执行**：
   - 在同代 `133s` 已实测光猫（如 `F7005MV3`）上，原厂 U-Boot 的标准 `bootm` 命令未接入 `zxboot` 私有验签链，将 `bootcmd` 改为 `mtd read kernel 0x88000000; bootm 0x88000000#config-1` 即可直接引导裸 FIT 镜像。
   - 但本机 **`U-Boot V3.0.5P1N13`（`2024-08-27`）主程序处于 `133s` 密文态**，真机刷写前必须先通过不写闪存的 TFTP 内存启动逐一确认：① `bootdelay=1` 串口是否可无口令中断；② `bootm` 命令是否完整保留且未强制 FIT 验签；③ 冷重启后 U-Boot 是否存在自动把 `bootcmd` 重置回 `zxboot` 的自愈逻辑。
4. **`512 MiB` Wi-Fi 机型专属 `initrd_high` 防撞规则（关键细节）**：
   - 原厂环境已设 `fdt_high=84000000`（设备树重定位至 `0x84000000` 下方，安全避开 `0x80200000` 内核解压区），但**未设置 `initrd_high`**。
   - 本机 `512 MiB` 物理内存（`0x80000000..0xa0000000`）高地址段分布有：`0x8f800000`（`2 MiB` IPsec）、`0x91000000`（`32 MiB` PON `se-ddr`）、`0x93000000`（`32 MiB` Wi-Fi `woe-ddr`）、`0x9ff70000`（`576 KiB` EL3 `secmon`），以及内核早启阶段自 `0x9ff70000` 向下动态划出的 `45 MiB` `no-map` DMA 池（`bmu` 19M + `se-hash` 16M + `idm` 10M，约占 `0x9d270000..0x9ff70000`）。
   - 若不设 `initrd_high`，U-Boot 默认会将 `initramfs.itb` 的 ramdisk 重定位到顶层内存（`~0x9d800000..0x9ee00000`），可能与动态 `no-map` DMA 池重叠。**设置 `setenv initrd_high 0x8f800000` 并配合 TFTP 加载地址 `0x88000000`**，可将 FIT 与 ramdisk 全部严格限制在 `0x84000000..0x8f800000` 这段 **`184 MiB` 完全连续无保留的纯净内存区**内，彻底消除内存碰撞隐患。

---

## 二、所需固件文件与环境准备

| 用途 | 文件名 |
| :--- | :--- |
| **1. 内存引导包**（放进电脑 TFTP 根目录） | `immortalwrt-zte-zx279133-zte_g7615v2-initramfs.itb` |
| **2. 正式持久化包**（在内存版系统中刷入） | `immortalwrt-zte-zx279133-zte_g7615v2-squashfs-sysupgrade.bin` |

> [!CAUTION]
> **切勿与一代 `ZXHN G7615`（`ZX279132`）或 `F7005MV3` 混淆！**
> - 一代 `G7615` 为四核 `ZX279132`（`0x07700000` 偏移），`F7005MV3` 为 `0x00700000` 偏移；而 **`G7615V2` 基于 `ZX279133`（`133s`），`kernel` 起点固定为 `0x01700000`**！
> - 闪存前 **`23 MiB`** 全部为只读保护区（含 `parameter tags` 光校准、`wlan` `192 KiB` MT7916 无线校准与 `usercfg` 备份校准），尾部 **`1 MiB` `bbt_reserved`（`@ 0x0ff00000`）** 为硬件坏块表区，**全程严禁擦写**！

1. **TTL 串口接线**：使用 **`3.3V` USB-TTL**，仅接 **`TX`、`RX`、`GND`** 三根线（**严禁连接 `VCC`**），串口参数 **`115200 8N1`**，流控 `None`（控制台 `ttyAMA0`）。
2. **电脑静态 IP 与 TFTP**：网线直连电脑与光猫千兆网口（建议优先插 **LAN2~LAN4** 内置千兆口，对应原厂 `ethact=eth0`），电脑网卡设为静态 IP **`192.168.1.100/24`**（网关 `192.168.1.1`，与原厂 `env` 默认地址完全一致），启动 TFTP 服务端并放行防火墙 **UDP 69** 端口。

---

## 三、零风险五步刷机流程（先内存验证，后持久化）

### 第 1 步：通电打断 `bootdelay=1` 并核查 U-Boot 环境

1. 打开串口终端，给光猫上电。原厂 `bootdelay=1` 倒计时为 1 秒，上电瞬间连续快速敲击 **回车 / 空格 / `Ctrl+C`** 中断自动引导，进入 U-Boot 命令行提示符。
2. 执行以下命令并将输出完整留档保存：
   ```text
   printenv
   help bootm
   mtd list
   ```
   - 若串口无法中断或提示输入口令：说明该批次 U-Boot 锁定了串口输入，请勿强行拆焊，可在原厂系统中开启临时 Telnet 检查双分区或串口标志并反馈日志。
   - 若 `help bootm` 正常显示帮助，继续第 2 步进行**零闪存写入**的内存引导测试。

### 第 2 步：不写任何闪存，先用 TFTP 测试 `initramfs.itb` 纯内存启动

在 U-Boot 中直接执行（**此处暂不执行 `saveenv`**）：

```text
setenv ipaddr 192.168.1.1
setenv serverip 192.168.1.100
setenv initrd_high 0x8f800000
ping 192.168.1.100
tftpboot 0x88000000 immortalwrt-zte-zx279133-zte_g7615v2-initramfs.itb
bootm 0x88000000#config-1
```

- 若 `bootm` 报错提示 RSA / FIT 签名校验失败：说明 `V3.0.5P1N13` 对 `bootm` 也启用了验签，此时直接断电重启即可 100% 无损回到原厂联通系统。

### 第 3 步：在内存版 ImmortalWrt 中核验硬件并完整备份原厂分区

成功启动进入内存版 ImmortalWrt shell（默认管理地址 `192.168.1.1`，`root` 无密码）后，**在修改任何闪存前必须完成以下备份与硬件核验**：

1. **核对 MTD 分区表**：
   ```bash
   cat /proc/mtd
   ```
   确认分区严格匹配：`mtd0: "u-boot"` .. `mtd5: "preplugin"`、`mtd6: "kernel"`（`01000000`）、`mtd7: "ubi"`（`0d800000`）、`mtd8: "bbt_reserved"`（`00100000`）。

2. **备份全部只读原厂分区与尾部 BBT 至电脑**（必做救砖与校准备份！）：
   ```bash
   mkdir -p /tmp/factory_backup
   for n in 0 1 2 3 4 5 8; do
       dd if=/dev/mtd${n} of=/tmp/factory_backup/mtd${n}.bin bs=131072
   done
   ls -lh /tmp/factory_backup/
   ```
   在电脑端执行 `scp -O root@192.168.1.1:/tmp/factory_backup/*.bin ./` 拉回本地妥善保存（若后续可能需要回退原厂联通固件，建议在重启回原厂或用编程器/U-Boot 读取方式额外留存 `0x01700000` 起的 `48 MiB` `kernel1` 及 `framework`/`plugin_data`）。

3. **核验 2.5G 网口（`lan1`）、Wi-Fi（`MT7916`）与上行光口校准**：
   ```bash
   dmesg | grep -iE 'mdio|phy|nppt|pcie|mt7915|mt_wifi|woe|pon|i2c'
   ip link show
   zte-ponctl status
   ```
   - **2.5G 网口多批次 PHY 核验**：原厂 `kmodule` 同时包含 `rlt8226b.ko` 与 `zx279051.ko` 两套候选驱动。当前 DTS 默认 `compatible = "ethernet-phy-ieee802.3-c45"` 自动匹配主流批次 **Realtek `RTL8226B` / `RTL8221B`**（对应原厂 `bdinfo` `"phy_RTL8226"`）。若发现 `lan2~lan4` 正常而 `lan1` 未识别到 PHY，可执行 `mdio 19000000.mdio mmd 1:7 raw 2` 查看：若返回 `0x84b9`（中兴自研 `ZX279051`），只需将 `zx279133-zte-g7615v2.dts` 中 `ethernet-phy@1` 的 `compatible` 改为 `"ethernet-phy-id0000.84b9"` 重新编译即可驱动。
   - **联通 1G/10G-EPON 局端型号兼容提示**：`zte-pond` 默认从机型名自动推导 `equipment_id="G7615V2"`（GPON/XG-PON OMCI 及 CTC 3.0 16 字节扩展型号均直发 `"G7615V2"`），而 CTC OAM 4 字节短型号默认截取前 4 位 `"G761"`。若遇到部分联通 EPON OLT 严格校验原厂 4 字节短型号 `"6152"`，可在刷好正式系统后执行 `uci set pon.main.onu_model='6152' && uci commit pon && /etc/init.d/zte-pond restart`。

### 第 4 步：修改 U-Boot 环境变量并验证冷重启持久化

确认第 2~3 步硬件工作正常且原厂备份已拷回电脑后，执行 `reboot` 重启并再次按键打断进入 U-Boot，写入本机专用 `mtdparts`、`initrd_high` 与 `bootcmd` 并保存至 `0x280000`：

```text
setenv mtdparts 'mtdparts=spi-nand0:256m@0x0(whole flash),3m@0x0(u-boot),2m@0x300000(others),2m@0x500000(parameter tags),2m@0x700000(wlan),8m@0x900000(usercfg),6m@0x1100000(preplugin),16m@0x1700000(kernel),216m@0x2700000(ubi),1m@0xff00000(bbt_reserved)'
setenv initrd_high 0x8f800000
setenv bootcmd 'mtd read kernel 0x88000000; bootm 0x88000000#config-1'
mtd list
saveenv
```

*(等价裸片偏移写法：`setenv bootcmd 'mtd read spi-nand0 0x88000000 0x1700000 0x1000000; bootm 0x88000000#config-1'`；请以 `mtd list` 显示的实际设备名 `spi-nand0` 为准。)*

**关键冷启持久化复核**：执行 `reset`（或断电重上电）并立即按键中断回 U-Boot，执行：
```text
printenv bootcmd mtdparts initrd_high
```
- 确认 `bootcmd` 仍保持为 `mtd read kernel 0x88000000; bootm 0x88000000#config-1`，**未被 U-Boot 自动改回 `zxboot`**（若发现 `bootcmd` 被强制重置，请勿急于刷盘，记录 `printenv` 全量输出提交 Issue 分析其宏调用链）。
- 复核通过后，再次通过 TFTP 启动内存版系统准备写盘：
  ```text
  tftpboot 0x88000000 immortalwrt-zte-zx279133-zte_g7615v2-initramfs.itb
  bootm 0x88000000#config-1
  ```

### 第 5 步：格式化 `ubi`（`mtd7`）并刷入正式持久化固件

在内存版 ImmortalWrt 中，将 `immortalwrt-zte-zx279133-zte_g7615v2-squashfs-sysupgrade.bin` 上传至 `/tmp/`，核对 `grep '"ubi"' /proc/mtd` 为 `mtd7` 后执行：

```bash
ubidetach -m 7 2>/dev/null || true
ubiformat /dev/mtd7 -y
sysupgrade -n /tmp/immortalwrt-zte-zx279133-zte_g7615v2-squashfs-sysupgrade.bin
```

`sysupgrade` 会将裸 FIT 内核刷入 `mtd6`（`kernel @ 0x01700000`），并在 `mtd7`（`ubi @ 0x02700000`）建立 `ubi0:rootfs` 与动态读写层 `ubi0:rootfs_data`，完成后自动重启并由新 `bootcmd` 引导正式系统。后续日常升级直接在 LuCI **系统 → 备份与升级** 上传 `squashfs-sysupgrade.bin` 即可。

---

## 四、DTS 分区布局、防变砖红线与原厂回退

| MTD | 分区名 | 起始偏移 | 大小 | 属性与说明 |
| :--- | :--- | :--- | :--- | :--- |
| `mtd0` | `u-boot` | `0x00000000` | `3 MiB` | **RO，严禁擦写**（含 `133s` 加密 SPL/U-Boot、`0x140000`/`0x180000` 双份 EL3 固件与 `0x280000` 明文环境变量） |
| `mtd1` | `others` | `0x00300000` | `2 MiB` | **RO，严禁擦写**（含 `BootImageNum` 双槽启动标志等原厂元数据） |
| `mtd2` | `parameter tags` | `0x00500000` | `2 MiB` | **RO，严禁擦写**（含出厂 MAC/SN `TAGH0201` 与 `1,028 B` `bob_GN28L96_gpon.bin` BOSA 光校准） |
| `mtd3` | `wlan` | `0x00700000` | `2 MiB` | **RO，严禁擦写**（含 `192 KiB` `0x7916` MT7916 无线校准与备份 `paramtag`） |
| `mtd4` | `usercfg` | `0x00900000` | `8 MiB` | **RO，严禁擦写**（含备份 `bob_GN28L96_gpon.bin` 与原厂用户配置） |
| `mtd5` | `preplugin` | `0x01100000` | `6 MiB` | **RO，严禁擦写**（原厂预置插件分区） |
| `mtd6` | `kernel` | `0x01700000` | `16 MiB` | 可写，原厂 `kernel1` 起点（存放裸 FIT `config-1`） |
| `mtd7` | `ubi` | `0x02700000` | `216 MiB` | 可写，合并原厂 `kernel1` 尾部 + `kernel2` + `framework` + `framework1` + `plugin_data`（动态 `ubi0:rootfs` + `ubi0:rootfs_data`） |
| `mtd8` | `bbt_reserved` | `0x0ff00000` | `1 MiB` | **RO，严禁擦写**（SPI-NAND 尾部硬件坏块表保留区） |

> [!WARNING]
> **回退原厂联通系统方法**：本方案将 `0x01700000..0x0ff00000`（`232 MiB`）重划为 `kernel + ubi`（覆盖了原厂 `kernel1`、`kernel2`、`framework`、`framework1` 与 `plugin_data`）。如需回退原厂系统，须将事先备份的原厂 `mtd07_kernel1.bin`（`@ 0x01700000`）及相关原厂分区写回对应偏移，然后在 U-Boot 中恢复原厂环境变量：
> ```text
> setenv mtdparts 'mtdparts=spi-nand0:256m@0x0(whole flash),3m@0x0(u-boot),2m@0x300000(others),2m@0x500000(parameter tags),2m@0x700000(wlan),8m@0x900000(usercfg),6m@0x1100000(preplugin),48m@0x1700000(kernel1),48m@0x4700000(kernel2),16m@0x7700000(framework),16m@0x8700000(framework1),104m@0x9700000(plugin_data),48m@0x1700000(rootfs1),48m@0x4700000(rootfs2),'
> setenv bootcmd zxboot
> saveenv
> reset
> ```
