# ZTE ZXHN F7015UV3b（中国联通无 Wi-Fi 10G PON 光猫）U-Boot / SecBoot 解析与 TTL 刷机教程【测试 / 未实机验证】

- **适用机型**：ZTE ZXHN F7015UV3b（中国联通，HW V3.0，`vid=80`，无 Wi-Fi 万兆光猫，原厂固件 `V3.0.0P1N20`）— **测试 / 未实机验证**
- **Target Profile**：`zte_f7015uv3b`
- **硬件规格**：`ZX279133`（`133s` 硬件安全启动，双核 Cortex-A53）、`512 MiB` DDR（纯有线光猫，无需预留 `32 MiB` Wi-Fi WOE）、`256 MiB` SPI-NAND（128 KiB 擦除块）、10G XG-PON / GPON / XGS-PON / 1G-EPON / 10G-EPON 多模自适应光口（本样本为 `GN28L97`，光管理总线 `I2C1` `gpio0.9`/`0.10`）+ 1× 2.5G（`RTL8221B` / `RTL8226B` @ MDIO0 PHY1）+ 3× 1G + 双 USB（原厂 POTS 语音口暂未适配）
- **引导方案**：**开启 `133s` SecBoot 的 `nand-ubi` 方案**（`16 MiB kernel @ 0x01700000` 裸 FIT `config-1` + `216 MiB ubi @ 0x02700000` 动态共享 UBI），利用原厂明文 U-Boot 环境变量区切换 `mtdparts` 与 `bootcmd` 绕过 `zxboot` 容器验签

---

## 一、原厂 `mtd01_u-boot.bin` 与 `133s` SecBoot 逆向现状

基于原厂 SPI-NAND 提取的 `mtd01_u-boot.bin`（`3 MiB`，`0x00000000..0x00300000`）二进制结构实测结果如下：

### 1. `u-boot` 分区（`mtd0`）内部精确布局

| 分区内部偏移 | 长度 | 加密 / 校验状态 | 内容与硬件作用 |
| :--- | :--- | :--- | :--- |
| `0x000000..0x01ffff` | `128 KiB` | **`133s` 硬件加密 + 签名**（`+0x10` 魔数 `"133s"`） | 一级引导 SPL（头部 16 字节 `7294a9b4...` 与已实测 `F7005MV3` / `F7615UV3b` 同构，由 SoC BootROM 硬件 eFuse 密钥直接验签解密） |
| `0x020000..0x0ec782` | `~818 KiB` | **`133s` 硬件加密 + 签名**（`+0x20010` 魔数 `"133s"`） | 主引导程序 **U-Boot Proper**（`U-Boot V3.0.0P1N8 20251103223611`） |
| `0x140000..0x175df1`<br>`0x180000..0x1b5df1` | 各 `~216 KiB` | 专用安全监控头（`11111111dddddddd...`） | 主备双份 **EL3 TrustZone / PSCI 安全监控固件**（构建时间 `2025-10-10`），启动时常驻物理内存 `0x9ff70000`（DTS 已通过 `secmon_reserved` 锁定保护 `576 KiB`） |
| `0x280000..0x29ffff` | `128 KiB`（1 块） | **明文未加密**（标准 U-Boot `CRC32 = 0x5db527e4`） | **原厂 U-Boot 环境变量区**（`saveenv` 落盘位置，非冗余单扇区格式） |

### 2. 原厂默认 U-Boot 环境变量关键项（提取自 `0x280000`）

```text
baudrate=115200
bootdelay=1
bootcmd=zxboot
bootargs=console=ttyAMA0,115200n8  patch=9ff70000 earlyprintk=pl011,0x10d0d000 swiotlb=128 vid=80 pcie_pme=nomsi root=/dev/mtdblock13 ro rootfstype=jffs2 mem=512M; 
ethact=eth0
ipaddr=192.168.1.1
serverip=192.168.1.100
fdt_high=84000000
fdtcontroladdr=9ee58b10
mtdids=nand0=spi-nand0
mtdparts=mtdparts=spi-nand0:262144k@0x0(whole flash),3072k@0x0(u-boot),2048k@0x300000(others),2048k@0x500000(parameter tags),2048k@0x700000(wlan),8192k@0x900000(usercfg),6144k@0x1100000(preplugin),49152k@0x1700000(kernel1),49152k@0x4700000(kernel2),16384k@0x7700000(framework),16384k@0x8700000(framework1),106496k@0x9700000(plugin_data),49152k@0x1700000(rootfs1),49152k@0x4700000(rootfs2),
versioninfo=U-Boot V3.0.0P1N8 20251103223611 0x4700000 0x01 0x83 0x83 0x540000
```

### 3. SecBoot 边界判定与刷机策略

1. **严禁替换或刷写 `mtd0`（`u-boot`）**：由于 SoC 已熔断开启 `133s` 硬件安全启动，BootROM 上电必校验 `0x000000` 处的 `"133s"` 加密头。**绝对禁止**刷入任何未签名的第三方或旧版明文 U-Boot（如社区流传的 `ZTE-MAX.mtd0.bootloader.bin`），否则上电即死砖，只能拆焊 SPI-NAND 用编程器回写本机备份的 `mtd01_u-boot.bin`。
2. **为什么不能走原厂 `zxboot`**：原厂 `bootcmd=zxboot` 会读取 `kernel1`（`0x01700000`）或 `kernel2`（`0x04700000`）的 `0x99999999` 容器并强制校验 `+0x200` 处的 `133s`（`V03.00.0022`）RSA 签名与 AES 密文，开源固件无法通过 `zxboot` 验签。
3. **为什么采用“先纯内存引导验证、后改环境刷机”流程**：
   - 在同架构 `133s` 已实测机型（如 `F7005MV3`）上，原厂 U-Boot 的标准 `bootm` 命令未接入 `zxboot` 专有验签链，将 `bootcmd` 改为 `mtd read kernel 0x88000000; bootm 0x88000000#config-1` 即可直接引导裸 FIT 镜像。
   - 但本机搭载的 **`U-Boot V3.0.0P1N8`（`2025-11-03`）主程序本体处于 `133s` 加密态**，静态逆向无法在脱离真机的情况下提前断言该版本是否新增了：① 串口打断口令锁、② `bootm` 命令裁剪/FIT 验签、或 ③ 重启自动将 `bootcmd` 重置回 `zxboot` 的自愈逻辑。
   - 因此，**首次上机务必严格按下方“先 TFTP 纯内存启动验证 → 备份全分区 → 验证 `saveenv` 重启持久化 → 最后写闪存”的零风险顺序操作**。

---

## 二、所需固件文件与环境准备

| 用途 | 文件名 |
| :--- | :--- |
| **1. 内存引导包**（放进电脑 TFTP 根目录） | `immortalwrt-zte-zx279133-zte_f7015uv3b-initramfs.itb` |
| **2. 正式持久化包**（在内存版系统中刷入） | `immortalwrt-zte-zx279133-zte_f7015uv3b-squashfs-sysupgrade.bin` |

> [!CAUTION]
> **严禁跨机型套用分区偏移！**
> F7015UV3b 的 `kernel` 起点为 **`0x01700000`**（切勿套用 F7005MV3 的 `0x00700000`），前 **`23 MiB`** 原厂只读分区（含 `parameter tags` / `wlan` / `usercfg` 光校准与出厂 MAC/SN 参数）及闪存尾部 **`1 MiB` `bbt_reserved`（`@ 0x0ff00000`）** 严禁擦写！

1. **TTL 接线**：使用 **`3.3V` USB-TTL**，仅连接 **`TX`、`RX`、`GND`** 三根线（**严禁接 `VCC`**），串口参数 **`115200 8N1`**，流控 `None`（对应 `ttyAMA0`）。
2. **电脑网口与 TFTP**：网线直连电脑与光猫千兆口（建议优先插 **LAN2~LAN4** 千兆口，避免个别 U-Boot 未初始化外置 2.5G 口），电脑网卡配置静态 IP **`192.168.1.100/24`**（网关 `192.168.1.1`，与本机原厂 `env` 默认值完全一致），启动 TFTP 服务端并放行防火墙 **UDP 69** 端口。

---

## 三、零风险分步刷机流程（先内存验证，后持久化）

### 第 1 步：通电打断 `bootdelay=1` 并核查 U-Boot 命令集

1. 打开串口终端，给光猫上电。原厂 `bootdelay=1` 窗口为 1 秒，上电瞬间连续快速敲击 **回车 / 空格 / `Ctrl+C`** 中断自动引导，进入 `=>` 或 `ZTE>` 提示符。
2. 执行以下命令并完整保存串口日志：
   ```text
   printenv
   help bootm
   mtd list
   ```
   - **判定检查**：
     - 若串口无法打断或提示输入密码：说明 `V3.0.0P1N8` 锁死了控制台输入，请勿强行操作，可在原厂系统中通过临时 Telnet 开门工具检查 `fw_setenv` / 双分区状态并反馈日志。
     - 若 `help bootm` 正常输出帮助信息，继续第 2 步进行**零闪存写入**的内存引导测试。

### 第 2 步：不改任何闪存，先用 TFTP 测试 `initramfs.itb` 纯内存启动

> **内存地址安全说明**：内核入口为 `0x80200000`，原厂 `fdt_high=84000000` 会将设备树安全重定位至 `0x84000000` 下方；将 FIT 镜像下载至 `0x88000000` 可完全避开内核解压区、`0x8f800000`（IPsec 预留）、`0x91000000`（32 MiB PON NPU `se-ddr`）与 `0x9ff70000`（EL3 `secmon`）。

在 U-Boot 中直接执行（暂不执行 `saveenv`）：

```text
setenv ipaddr 192.168.1.1
setenv serverip 192.168.1.100
ping 192.168.1.100
tftpboot 0x88000000 immortalwrt-zte-zx279133-zte_f7015uv3b-initramfs.itb
bootm 0x88000000#config-1
```

- **异常排查**：
  - 若 `bootm` 报错提示 RSA / FIT Signature 校验失败：说明 `V3.0.0P1N8` 对 `bootm` 也启用了验签，此时断电重启即可无损回到原厂系统，切勿修改闪存。
  - 若极少数情况下卡在 `Starting kernel ...` 之后的 initrd 解压阶段，可在 U-Boot 中补充一行 `setenv initrd_high 0x8f000000` 后重新执行 `tftpboot` 与 `bootm`。

### 第 3 步：在内存版 ImmortalWrt 中核验硬件并完整备份原厂分区

成功跑码进入内存版 ImmortalWrt shell（默认 IP `192.168.1.1`，`root` 无密码）后，**在动闪存之前必须先完成以下核验与备份**：

1. **核对 MTD 分区表**：
   ```bash
   cat /proc/mtd
   ```
   确认输出严格为 `mtd0: "u-boot"` .. `mtd5: "preplugin"`、`mtd6: "kernel"`（`01000000`）、`mtd7: "ubi"`（`0d800000`）、`mtd8: "bbt_reserved"`（`00100000`）。

2. **备份全部只读原厂分区与尾部 BBT 至电脑**（关键救砖凭证！）：
   ```bash
   mkdir -p /tmp/factory_backup
   for n in 0 1 2 3 4 5 8; do
       dd if=/dev/mtd${n} of=/tmp/factory_backup/mtd${n}.bin bs=131072
   done
   ls -lh /tmp/factory_backup/
   ```
   在电脑端通过 `scp -O root@192.168.1.1:/tmp/factory_backup/*.bin ./` 拉回本地妥善存档。

3. **核验 2.5G 网口（`lan1`）与光模块校准状态**：
   ```bash
   dmesg | grep -iE 'mdio|phy|nppt|pon|i2c'
   ip link show
   zte-ponctl status
   ```
   - **2.5G PHY 多批次说明**：原厂固件同时内置了 `rlt8226b.ko`、`zx279051.ko` 与 `jl4201.ko` 三种候选驱动。当前设备树默认 `compatible = "ethernet-phy-ieee802.3-c45"` 原生匹配主流批次 **Realtek `RTL8221B` / `RTL8226B`**（对应 `bdinfo` `"phy_RTL8226"`）。若发现 `lan2~lan4` 正常但 `lan1` 未绑定 PHY，可执行 `mdio 19000000.mdio mmd 1:7 raw 2` 与 `mdio 19000000.mdio mmd 1:1 raw 2 3` 查看寄存器：
     - 若 `MMD 7 reg 2` 返回 `0x84b9`（中兴自研 `ZX279051`）：只需将 `zx279133-zte-f7015uv3b.dts` 中 `ethernet-phy@1` 的 `compatible` 改为 `"ethernet-phy-id0000.84b9"` 重新编译即可驱动；
     - 若 `MMD 1 reg 2/3` 返回 `0x937c` / `0x4050`（景略 `JL4201`）：请提交 Issue 附上寄存器输出以便补充专用 PHY 驱动。

### 第 4 步：写入 U-Boot 环境变量并验证重启持久化

确认第 2~3 步内存版运行正常、备份已拷回电脑后，执行 `reboot` 重启并再次打断进入 U-Boot，设置本机专用 `mtdparts` 与 `bootcmd` 并保存至 `0x280000`：

```text
setenv mtdparts 'mtdparts=spi-nand0:256m@0x0(whole flash),3m@0x0(u-boot),2m@0x300000(others),2m@0x500000(parameter tags),2m@0x700000(wlan),8m@0x900000(usercfg),6m@0x1100000(preplugin),16m@0x1700000(kernel),216m@0x2700000(ubi),1m@0xff00000(bbt_reserved)'
setenv bootcmd 'mtd read kernel 0x88000000; bootm 0x88000000#config-1'
mtd list
saveenv
```

*(等价裸片偏移写法：`setenv bootcmd 'mtd read spi-nand0 0x88000000 0x1700000 0x1000000; bootm 0x88000000#config-1'`；若 `mtd list` 不可用请以 `nand read` / 实际设备名为准。)*

**关键持久化复核**：执行 `reset` 让机器冷重启一次并立即按键打断回 U-Boot，输入 `printenv bootcmd`：
- 确认 `bootcmd` 仍保持为我们刚保存的 `mtd read kernel 0x88000000; bootm 0x88000000#config-1`（未被 U-Boot 自动还原为 `zxboot`）。
- 确认无误后，再次通过 TFTP 进入内存版系统准备写盘：
  ```text
  tftpboot 0x88000000 immortalwrt-zte-zx279133-zte_f7015uv3b-initramfs.itb
  bootm 0x88000000#config-1
  ```

### 第 5 步：格式化 `ubi`（`mtd7`）并刷入正式持久化固件

在内存版 ImmortalWrt 中，将 `immortalwrt-zte-zx279133-zte_f7015uv3b-squashfs-sysupgrade.bin` 上传至 `/tmp/`，核对 `grep '"ubi"' /proc/mtd` 为 `mtd7` 后执行：

```bash
ubidetach -m 7 2>/dev/null || true
ubiformat /dev/mtd7 -y
sysupgrade -n /tmp/immortalwrt-zte-zx279133-zte_f7015uv3b-squashfs-sysupgrade.bin
```

`sysupgrade` 会自动将裸 FIT 内核写入 `mtd6`（`kernel @ 0x01700000`），并在 `mtd7`（`ubi @ 0x02700000`）创建 `ubi0:rootfs` 与动态叠加层 `ubi0:rootfs_data`，完成后自动重启进入正式系统。后续日常升级直接在 LuCI **系统 → 备份与升级** 上传 `squashfs-sysupgrade.bin` 即可。

---

## 四、DTS 分区布局、防变砖红线与原厂回退

| MTD | 分区名 | 起始偏移 | 大小 | 属性与说明 |
| :--- | :--- | :--- | :--- | :--- |
| `mtd0` | `u-boot` | `0x00000000` | `3 MiB` | **RO，严禁擦写**（含 `133s` 加密 SPL/U-Boot、`0x140000`/`0x180000` EL3 固件与 `0x280000` 环境变量） |
| `mtd1` | `others` | `0x00300000` | `2 MiB` | **RO，严禁擦写**（含双槽启动标志等原厂元数据） |
| `mtd2` | `parameter tags` | `0x00500000` | `2 MiB` | **RO，严禁擦写**（含出厂 MAC/SN/LOID `TAGH0201` 与 `bob_GN28L96_gpon.bin` BOSA 光校准） |
| `mtd3` | `wlan` | `0x00700000` | `2 MiB` | **RO，严禁擦写**（含备份 `TAGH0201` `paramtag`，本机无无线校准） |
| `mtd4` | `usercfg` | `0x00900000` | `8 MiB` | **RO，严禁擦写**（含备份 `bob_GN28L96_gpon.bin` 与原厂用户配置） |
| `mtd5` | `preplugin` | `0x01100000` | `6 MiB` | **RO，严禁擦写**（原厂预置插件分区） |
| `mtd6` | `kernel` | `0x01700000` | `16 MiB` | 可写，原厂 `kernel1` 起点（存放裸 FIT `config-1`） |
| `mtd7` | `ubi` | `0x02700000` | `216 MiB` | 可写，合并原厂 `kernel1` 尾部 + `kernel2` + `framework` + `framework1` + `plugin_data`（`ubi0:rootfs` + `ubi0:rootfs_data`） |
| `mtd8` | `bbt_reserved` | `0x0ff00000` | `1 MiB` | **RO，严禁擦写**（SPI-NAND 尾部硬件坏块表保留区） |

> [!WARNING]
> **回退原厂说明**：本方案将 `0x01700000..0x0ff00000`（`232 MiB`）合并为 `kernel + ubi`，若后续需回退联通原厂系统，需事先额外备份原厂 `kernel1`（`48 MiB @ 0x01700000`）或 `kernel2`（`48 MiB @ 0x04700000`）及 `framework`/`framework1`/`plugin_data`，恢复对应分区镜像后再在 U-Boot 中恢复原厂 `mtdparts` 与 `setenv bootcmd zxboot && saveenv`。
