# ZTE ZXHN G7715V5（中国移动 FTTR Wi-Fi 7 主网关）TTL 内存引导与安全红线说明【测试 / 实机验证中】

- **适用机型**：ZTE ZXHN G7715V5（中国移动 FTTR Wi-Fi 7 主网关）— **测试 / 实机验证中**
- **Target Profile**：`zte_g7715v5`
- **硬件规格**：`ZX279133`（`133s` 安全启动，双核 Cortex-A53）、`512 MiB` DDR（含 `96 MiB` 可复用 CMA、统一 `32 MiB` PON `se-ddr` @ `0x91000000` + `32 MiB` Wi-Fi `woe-ddr` @ `0x93000000` + `576 KiB` EL3 `secmon` @ `0x9ff70000`）、`256 MiB` SPI-NAND、上行多模自适应 PON 光口（`GN28L97` BOSA @ `I2C0`）+ `ZX279201` 伴随芯片（经 `XMAC0` `10GBASE-R` 承载 1× 2.5G `RTL8221B` `lan1` 及可选下行 FTTR `mini-olt` `UX3326` @ `I2C1`）+ 3× 1G 直连千兆口（丝印倒序 `lan2~lan4`）+ 高通 **`QCN9224` Wi-Fi 7**（PCIe Gen3，`ath12k` + NPU Stock Direct `REO8 + TCL3/WBM4` 硬件加速）
- **当前状态**：首阶段采用**纯内存引导方案（仅产出 `initramfs.itb`，暂不生成 `squashfs-sysupgrade.bin`）**，设备树将全部 11 个原厂 SPI-NAND 分区标为只读（`read-only;`），待实机核验 U-Boot `bootm` SecBoot 行为与持久化分区布局后再开放闪存刷写。

## 一、当前固件产物与预装驱动

| 用途 | 文件名 |
| :--- | :--- |
| **内存引导测试包**（FIT `#config-1`） | `immortalwrt-zte-zx279133-zte_g7715v5-initramfs.itb` |
| **正式持久化包** | *(首阶段暂不生成，全闪存分区只读保护)* |

默认自动选装：`kmod-zte-zx279201`（`SSP0` SPI 伴随桥驱动）、`kmod-ath12k` + `ath12k-firmware-qcn9274` + `wpad-openssl`（Wi-Fi 7 驱动与固件），开机由 `/etc/hotplug.d/firmware/11-ath12k-caldata` 只读挂载原厂 `wlan` JFFS2 分区自动提取 `caldata`（无后缀，122,880 B）至 `board.bin` / `cal-pci-0000:01:00.0.bin`，并由 DT 门控热插拔脚本自动派生双频独立本地管理 MAC 与 5 GHz `EHT160` 频宽；下行 FTTR 从光口实验工具 `zte-miniolt` 可在 `make menuconfig` → `Network` 按需选装。

## 二、串口参数与 `512 MiB` 内存防撞硬约束

1. **TTL 串口参数**：必须使用 **`3.3V` USB-TTL**，仅接 **`TX`、`RX`、`GND`** 三线（**严禁连接 `VCC`**），波特率 **`115200 8N1`**，流控 `None`（控制台 `ttyAMA0`）。
2. **严禁刷写 `mtd0`（`u-boot`）或提前执行 `saveenv`**：
   - 本机启用 `133s` 硬件安全启动，严禁擦写或替换 `u-boot` 分区。
   - **ZWRT 统一安全顺序铁律**：首次上机测试 `initramfs.itb` 时，**严禁修改 `mtdparts` / `bootcmd` 或执行 `saveenv`**；即便后续开放 `nand-ubi` 持久化升级，也必须严格遵循**「先纯内存 TFTP 启动 `initramfs.itb` → 验证硬件并完整备份全分区 → 在内存版执行 `sysupgrade -n` → 重启打断进入 U-Boot 最后修改 `env` 并 `saveenv`」**的顺序，杜绝因提前改掉 `zxboot` 导致无法回退原厂系统。
3. **必须设置 `initrd_high=0x8f800000`**：
   - 本机 `512 MiB` DDR（`0x80000000..0xa0000000`）高位分布有 `0x8f800000`（`2 MiB` IPsec）、`0x91000000`（`32 MiB` `se-ddr`）、`0x93000000`（`32 MiB` `woe-ddr`）、`0x9ff70000`（`576 KiB` EL3 `secmon`）及 `45 MiB` 动态 `no-map` NPU DMA 池（`bmu` + `se-hash` + `idm`）。
   - TFTP 引导前执行 `setenv initrd_high 0x8f800000` 并加载至 `0x88000000`，可将 FIT 镜像与 ramdisk 严格约束在 `0x84000000..0x8f800000` 连续空闲内存区内，同时为 `ath12k` 保留充足的 `96 MiB` CMA 连续物理内存。

## 三、TTL + TFTP 纯内存引导与实机核验步骤

### 第 1 步：打断 U-Boot 并留存原厂环境快照

电脑网卡设为静态 IP **`192.168.1.100/24`**（网关 `192.168.1.1`），网线直连光猫千兆口（优先接 **LAN2~LAN4** 直连千兆口），启动 TFTP 服务端（放行 **UDP 69**）并放入 `immortalwrt-zte-zx279133-zte_g7715v5-initramfs.itb`。上电瞬间连续敲击回车或空格进入 U-Boot，先记录原厂信息：

```text
printenv
help bootm
mtd list
```

### 第 2 步：单次 TFTP 纯内存启动（不写闪存、不执行 `saveenv`）

```text
setenv ipaddr 192.168.1.1
setenv serverip 192.168.1.100
setenv initrd_high 0x8f800000
ping 192.168.1.100
tftpboot 0x88000000 immortalwrt-zte-zx279133-zte_g7715v5-initramfs.itb
bootm 0x88000000#config-1
```

若 `bootm` 正常引导，系统将纯内存运行（默认管理地址 `http://192.168.1.1`，`root` 无密码）；断电重启即可 100% 无损回到原厂固件。

### 第 3 步：备份原厂只读分区与核验关键子系统

1. **备份全部原厂关键分区至电脑留底**：
   ```bash
   cat /proc/mtd
   mkdir -p /tmp/factory_backup
   for n in 0 1 2 3 4 5; do
       dd if=/dev/mtd${n} of=/tmp/factory_backup/mtd${n}.bin bs=131072
   done
   ```
   在电脑端执行 `scp -O root@192.168.1.1:/tmp/factory_backup/*.bin ./` 拉回本地妥善保管。

2. **核验 `ZX279201` 2.5G 口、`QCN9224` Wi-Fi 7 WOE 与 PON 光口**：
   ```bash
   lspci
   dmesg | grep -iE 'pcie|msi|zx279201|ath12k|woe|nppt|pon'
   cat /sys/kernel/debug/zx279133_wifi   # QCA WOE 状态统一在此导出（无 zx279133_woe）
   cat /sys/kernel/debug/ath12k/*/woe_peers
   zte-ponctl status
   ```

## 四、原厂 SPI-NAND 只读保护分区表

当前 `zx279133-zte-g7715v5.dts` 按原厂精确偏移将全部分区锁定为只读（`platform.sh` 亦内置 `MTD_WRITEABLE` 硬门禁拦截任何误刷操作）：

| MTD | 分区标签 | 起始偏移 | 大小 | 保护说明 |
| :--- | :--- | :--- | :--- | :--- |
| `mtd0` | `u-boot` | `0x00000000` | `3 MiB` | **RO，严禁擦写**（`133s` 加密 SPL/U-Boot、EL3 安全监控与环境变量） |
| `mtd1` | `others` | `0x00300000` | `2 MiB` | **RO，严禁擦写**（原厂双槽启动标志等元数据） |
| `mtd2` | `parameter tags` | `0x00500000` | `2 MiB` | **RO，严禁擦写**（出厂 MAC/SN 与 `GN28L97` BOSA 光校准数据） |
| `mtd3` | `wlan` | `0x00700000` | `2 MiB` | **RO，严禁擦写**（原厂 JFFS2 格式，含 QCN9224 `caldata` 射频校准与 `paramtag`） |
| `mtd4` | `usercfg` | `0x00900000` | `8 MiB` | **RO，严禁擦写**（备份光校准与原厂用户配置） |
| `mtd5` | `middle` | `0x01100000` | `6 MiB` | **RO，只读保留**（原厂中间件分区） |
| `mtd6` / `mtd7` | `kernel1` / `kernel2` | `0x01700000` / `0x04700000` | 各 `48 MiB` | **RO，只读保留**（原厂主备签名系统槽） |
| `mtd8` / `mtd9` | `osgi1` / `osgi2` | `0x07700000` / `0x0a300000` | 各 `44 MiB` | **RO，只读保留**（原厂双槽插件框架） |
| `mtd10` | `plugin_data` | `0x0cf00000` | `49 MiB` | **RO，只读保留**（原厂数据区，覆盖至 `0x10000000`） |
