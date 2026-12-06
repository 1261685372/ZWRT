<img src="https://avatars.githubusercontent.com/u/53193414?s=200&v=4" alt="ImmortalWrt logo" width="140" height="140" align="right">

# ImmortalWrt for ZTE ZX279133 / ZX279132

基于 [ImmortalWrt](https://github.com/immortalwrt/immortalwrt) `v25.12.1` 与 **Linux 7.3.7** 内核，面向中兴 **ZX279133 / ZX279132 (ARM64 Cortex-A53)** 路由与光猫家族的开源统一适配分支。

所有机型均遵循标准 ImmortalWrt 目录与构建规范，无需额外脚本或自定义 `defconfig`，直接通过 `make menuconfig` 选择机型即可编译产出可刷写固件。

> [!WARNING]
> **Wi-Fi 机型测试声明（未经过实际机器测试，欢迎反馈）**
> - 本仓库中所有带 Wi-Fi 硬件的 PON 机型（**ZTE ZXHN G7615**、**ZTE ZXHN G7615AV5**、**Skyworth SK-D849N CU**、**ZTE ZXHN F7615UV3b**、**ZTE ZXHN G7615V2**、**ZTE ZXHN G7715V5**）均处于**【测试】**阶段，欢迎有真机的开发者提交 Issue 反馈（建议附 `lspci`、`dmesg | grep -E 'pcie|woe|wifi|mt79|ath12k'`、`/sys/kernel/debug/zx279133_wifi`（MTK 机型可另附 `/sys/kernel/debug/zx279133_woe`）与校准提取日志）。
> - **ZTE ZXHN G7615** 与 **ZTE ZXHN G7715V5** 当前**暂仅产出 `initramfs.itb` 内存引导镜像**（`G7715V5` 默认内置高通 `QCN9224` Wi-Fi 7 `kmod-ath12k` + NPU Stock Direct `D-18a/b` 硬件加速与只读 `wlan` JFFS2 `caldata` 自动提取，全闪存分区只读保护）。
> - `MT7916` Wi-Fi 6 机型底层已统一预留 PCIe RC、32 MiB `woe-ddr`、只读 `wlan` 校准提取（`zte-mtwifi-support`）及 `D-15/D-16/D-17/D-21` NPU 无线硬件快转接口，支持 **`mt76`（开源 `mac80211`）** 与 **`mtwifi`（MTK `mt_wifi 7.6.7.3`）** 两种驱动二选一编译：
>   - **方式 A — 开源 `mt76`（`kmod-mt7915e`）**：在 `.config` 追加 `CONFIG_PACKAGE_kmod-mt7915e=y`、`CONFIG_PACKAGE_kmod-mt7916-firmware=y`、`CONFIG_PACKAGE_wpad-openssl=y`、`CONFIG_PACKAGE_zte-mtwifi-support=y`（或在 `make menuconfig` → `Kernel modules` → `Wireless Drivers` 勾选 `kmod-mt7915e` 与 `kmod-mt7916-firmware`），再执行 `make defconfig && make -j$(nproc)`。
>   - **方式 B — MTK 闭源 `mtwifi`（`kmod-zte-mt7916-mtwifi`，与 `kmod-mt7915e` 互斥）**：在 `.config` 追加 `CONFIG_PACKAGE_kmod-zte-mt7916-mtwifi=y`、`CONFIG_PACKAGE_zte-mtwifi-support=y`（或在 `make menuconfig` → `Kernel modules` → `Wireless Drivers` 勾选 `kmod-zte-mt7916-mtwifi`），再执行 `make defconfig && make -j$(nproc)`。

---

## 核心特性

- **统一硬件转发分层**：标准 `nf_flow_table` → `fnoffload.ko` → `npu.ko` 三层架构，支持 IPv4/IPv6、802.1Q VLAN、PPPoE、NAT44/NAT66 及 DS-Lite / 6in4 / 6rd / IPIP / GRE / VXLAN / WireGuard / IPsec 硬件加速。
- **NPU Smart SQM v5 与 L7 应用流控**：全机型启用 32 MiB `se-ddr`、1000 槽 PPU 纯 SRAM 硬件 DPI、2028 桶 PLCR-4K 硬件限速、内置 `ZOAF v2` 应用特征库、按应用/终端时长与流量配额管控及 C11 `autorate`（默认 `experimental_sqm=0` 保持线速透传）。
- **TUN 零 `sk_buff` XDP 直通加速**：`kmod-npu-tun` 替代标准 `kmod-tun`，提供 64 帧批量 XDP 直灌与硬件 L4 校验和卸载，支持 Mihomo / Sing-box / Prism / Tailscale / EasyTier / ZeroTier / OpenVPN。
- **BTTL SEC / TRNG 硬件加解密**：支持 AES-GCM / CBC / CTR / CCM、SM4 / SM3、SHA1–512 等算法，配套 `/dev/crypto`、OpenSSL 硬件引擎、kTLS 与 IPsec ESP GRO 卸载。
- **原生光猫 PON 与纯二层透明桥加速**：支持 10G XG-PON / 10G-EPON（G7615AV5 确认支持 GPON），提供原生 PLOAM/OMCI（含华为 OLT 兼容、16 位 Hex SN、自定义 PON MAC）、多芯片 BOSA 光校准及 `D-13 v2` 纯二层光猫桥硬件加速。

---

## 支持机型

> 📘 **各机型 TTL 刷机教程与分区红线**：请参阅 [`docs/README.md`](docs/README.md)

在 `make menuconfig` 中依次选择：`Target System (ZTE SoCs)` → `Subtarget (ZX279133 based boards)` → `Target Profile`。

| 机型名称 | Target Profile | SoC / 内存 | 网口与光口硬件 | 闪存与分区方案 | 生成固件产物 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **ZTE ZXSLC SR1010** | `zte_zxslc-sr1010` | ZX279133 (双核 A53)<br>512 MiB | 1× 2.5G WAN + 4× 2.5G LAN (`RTL8372N` DSA 经 10GBase-R) + USB | 128 MiB SPI-NAND，保留原厂双槽 (`firmware-slot1/2` 各 41 MiB) + `Plugin/.owrt` 共享叠加层，可与原厂系统互切 | `squashfs-sysupgrade.bin`（原厂包格式）<br>`initramfs.itb` |
| **ZTE ZXSLC SR1010 Max** | `zte_zxslc-sr1010-max` | ZX279133 (双核 A53)<br>512 MiB | 同 SR1010 | 合并大空间单槽：`16 MiB` 纯 FIT `kernel` + `106 MiB` 共享动态 UBI（`ubi0:rootfs` + `ubi0:rootfs_data`） | `squashfs-sysupgrade.bin`<br>`initramfs.itb` |
| **STAR SG350H**<br>*(兼容 SG351 / SG350 v1.1)* | `star_sg350h` | ZX279133 (双核 A53)<br>512 MiB | 10G XG-PON/10G-EPON 光口（`UX3361`/`UX3360`/`GN28L95`/`GN28L97` + EEPROM 校准，10G-EPON 需匹配兼容波长/速率光头）+ 1× 2.5G (`GPY211C`) + 3× 1G + USB | 兼容并行 NAND 与 SPI-NAND；`32 MiB` `zxboot` `kernel1` 纯 FIT 槽 + `211 MiB` 共享动态 UBI | `squashfs-sysupgrade.bin`<br>`initramfs.itb` |
| **CMDC HX5-9saLite**<br>*(OEM F627 V6.0)* | `cmdc_hx5-9salite` | ZX279133 (双核 A53)<br>512 MiB | 10G XG-PON/10G-EPON 光口（`UX3361` 校准，10G-EPON 需匹配兼容波长/速率光头）+ 1× 2.5G (`RTL8226`/`RTL8221B` @ MDIO1 PHY5) + 3× 1G + 双 USB | 256 MiB 并行 NAND：`32 MiB` `zxboot` `kernel1` 纯 FIT 槽（`conf@00180491`）+ `211 MiB` 共享动态 UBI | `squashfs-sysupgrade.bin`<br>`initramfs.itb` |
| **ZTE ZXHN F7005MV3** | `zte_f7005mv3` | ZX279133 (双核 A53)<br>512 MiB | 10G XG-PON/10G-EPON 光口（`GN28L96`/`GN28L97` 校准）+ 1× 2.5G (`RTL8221B`) + 3× 1G | 256 MiB SPI-NAND：`16 MiB` `kernel` + `233 MiB` 共享动态 UBI | `squashfs-sysupgrade.bin`<br>`initramfs.itb` |
| **ZTE ZXHN G7615**<br>*([测试 / 未实机验证]，兼容 CU / CT)* | `zte_g7615` | ZX279132 (四核 A53)<br>512 MiB（含 32 MiB WOE 预留） | 10G XG-PON/10G-EPON 光口（自动读取 CU/CT `bob_GN28L95_{gpon,epon}.bin` 双制式校准）+ 1× 2.5G (`RTL8221B`) + 3× 1G + USB + MT7916 Wi-Fi 6（可选 `mt76`/`mtwifi`） | SPI-NAND：`8 MiB` `kernel` + 共享动态 UBI（64-bit FIT `conf@132SG`；分区待 webuboot 方案定型） | `initramfs.itb`（`sysupgrade.bin` 暂缓生成） |
| **ZTE ZXHN G7615AV5**<br>*([测试]，vid=104，FTTR 主网关)* | `zte_g7615av5` | ZX279133 (双核 A53)<br>512 MiB（含 32 MiB WOE 预留） | 上行 Combo PON 光口（`GN28L95` BOSA @ I2C0，默认 10G XG-PON，支持 GPON / 10G-EPON）+ `ZX279201A` 伴随桥 10GBASE-R `UNI57` 硬件卸载 1× 2.5G (`RTL8226B` @ MDIO0 PHY1) + 3× 1G + 双 USB + 16-bit 面板移位 LED + 默认内置 `MT7916` Wi-Fi 6（`mtwifi` 7.6.7.3 + 0-CPU WOE + LuCI 管理，可选切 `mt76`；下行 FTTR mini-OLT 暂未适配） | 256 MiB SPI-NAND：`16 MiB` `kernel`（`@ 0x1700000`）+ `217 MiB` 共享动态 UBI（前 23 MiB 原厂分区只读保留） | `squashfs-sysupgrade.bin`<br>`initramfs.itb` |
| **Skyworth SK-D849N CU**<br>*([测试 / 未实机验证]，中国联通 ONU，vid=2/TDY09)* | `skyworth_sk-d849n-cu` | ZX279133 (双核 A53)<br>512 MiB（含 32 MiB WOE 预留） | 10G XG-PON/10G-EPON 光口（`GN28L95`/`UX3361` BOSA，自动读取 `wlan` / `parameter tags` 校准）+ 1× 2.5G (`RTL8221B-VB-CG` @ MDIO1 PHY5) + 3× 1G + 双 USB + MT7916 Wi-Fi 6（可选 `mt76`/`mtwifi`） | 256 MiB SPI-NAND，保留原厂分区序与偏移：`22 MiB` `kernel` + `224 MiB` 共享动态 UBI（`u-boot`/`parameter tags`/`others`/`wlan` 只读保留） | `squashfs-sysupgrade.bin`<br>`initramfs.itb` |
| **Skyworth SK-D840N**<br>*(中国移动无 Wi-Fi ONU，vid=5/TDY0A)* | `skyworth_sk-d840n` | ZX279133 (双核 A53)<br>512 MiB | 10G XG-PON/GPON/10G-EPON 自适应光口（`UX3361` 等多 BOSA 自适应，自动读取 `wlan` / `usercfg` / `parameter tags` 校准）+ 1× 2.5G (`RTL8226`/`RTL8221B` @ MDIO1 PHY5) + 3× 1G + 双 USB | 256 MiB SPI-NAND（`GD5F2GM7UExxG` / `Unim` / `Winbond` 等多批次）：`32 MiB` `zxboot` `kernel1` 纯 FIT 槽（`conf@133`）+ `196 MiB` 拼接共享动态 UBI（`boot`/`others`/`parameter tags`/`usercfg`/`middleware`/`wlan` 只读保留） | `squashfs-sysupgrade.bin`<br>`initramfs.itb` |
| **ZTE ZXHN F7615UV3b**<br>*([测试 / 未实机验证]，中国联通 FTTR 主网关，vid=63)* | `zte_f7615uv3b` | ZX279133 (双核 A53)<br>512 MiB（含 32 MiB WOE 预留） | 10G XG-PON/GPON/10G-EPON 自适应光口（`GN28L97` 等多 BOSA 自适应，I2C1 自动读取 `parameter tags` / `usercfg` 校准）+ 1× 2.5G (`RTL8221B`/`RTL8226B` @ MDIO0 PHY1) + 3× 1G + 双 USB + MT7916 Wi-Fi 6（可选 `mt76`/`mtwifi`；下行 FTTR mini-OLT 暂未适配） | 256 MiB SPI-NAND：`16 MiB` `kernel`（`@ 0x1700000`）+ `216 MiB` 共享动态 UBI（前 23 MiB 原厂校准分区与尾部 1 MiB BBT 只读保留） | `squashfs-sysupgrade.bin`<br>`initramfs.itb` |
| **ZTE ZXHN G7615V2**<br>*([测试 / 未实机验证]，中国联通 FTTR 主网关，vid=77)* | `zte_g7615v2` | ZX279133 (双核 A53)<br>512 MiB（含 32 MiB WOE 预留） | 10G XG-PON/GPON/10G-EPON 自适应光口（`GN28L97` 等多 BOSA 自适应，I2C0 自动读取 `parameter tags` / `usercfg` 校准）+ 1× 2.5G (`RTL8226B`/`RTL8221B` @ MDIO0 PHY1) + 3× 1G + 双 USB + MT7916 Wi-Fi 6（可选 `mt76`/`mtwifi`；下行 FTTR mini-OLT 暂未适配） | 256 MiB SPI-NAND：`16 MiB` `kernel`（`@ 0x1700000`）+ `216 MiB` 共享动态 UBI（前 23 MiB 原厂校准分区与尾部 1 MiB BBT 只读保留） | `squashfs-sysupgrade.bin`<br>`initramfs.itb` |
| **ZTE ZXHN F7015UV3b**<br>*([测试 / 未实机验证]，中国联通无 Wi-Fi 光猫，vid=80)* | `zte_f7015uv3b` | ZX279133 (双核 A53)<br>512 MiB | 10G XG-PON/GPON/10G-EPON 自适应光口（`GN28L97` 等多 BOSA 自适应，I2C1 自动读取 `parameter tags` / `usercfg` 校准）+ 1× 2.5G (`RTL8221B`/`RTL8226B` @ MDIO0 PHY1) + 3× 1G + 双 USB | 256 MiB SPI-NAND：`16 MiB` `kernel`（`@ 0x1700000`）+ `216 MiB` 共享动态 UBI（前 23 MiB 原厂校准分区与尾部 1 MiB BBT 只读保留） | `squashfs-sysupgrade.bin`<br>`initramfs.itb` |
| **ZTE ZXHN G7715V5**<br>*([测试 / 实机验证中]，中国移动 FTTR Wi-Fi 7 主网关)* | `zte_g7715v5` | ZX279133 (双核 A53)<br>512 MiB（含 96 MiB CMA + 32 MiB WOE 预留） | 10G XG-PON/GPON/10G-EPON 自适应光口（`GN28L97` BOSA @ I2C0）+ `ZX279201` 伴随桥（10GBASE-R 承载 1× 2.5G `RTL8221B` `lan1` 及可选 FTTR `mini-olt`）+ 3× 1G + `QCN9224` Wi-Fi 7（默认 `kmod-ath12k` + NPU Stock Direct WOE） | 256 MiB SPI-NAND：首阶段全 11 个原厂分区只读保护（待实机核验 SecBoot 引导） | `initramfs.itb`（首阶段仅内存引导） |

---

## 插件与软件包支持情况

### 1. 默认随机型自动选装

通过标准 `target.mk`、`DEVICE_PACKAGES` 与 `target/linux/zte/image/Config.in` 自动按板型装配，无需手动维护包列表：

| 类别 | 软件包 / 插件 | 适用机型 | 说明 |
| :--- | :--- | :--- | :--- |
| **NPU 核心驱动** | `kmod-zte-npu`、`kmod-zte-fnoffload`、`kmod-npu-tun` | 全部 12 机型 | NPU 硬件转发、flowtable 卸载与 XDP 加速 TUN 驱动（替代 `kmod-tun`） |
| **板级网络驱动** | `kmod-zte-rtl8372n` | SR1010 / SR1010 Max | RTL8372N DSA 交换机与 10G Conduit 驱动 |
| **板级光口驱动** | `kmod-zte-direct-ge`、`kmod-zte-npu-pon` | SG350H / HX5-9saLite / F7005MV3 / G7615 / G7615AV5 / SK-D849N CU / SK-D840N / F7615UV3b / G7615V2 / F7015UV3b | 直连千兆口与原生 PON 光口驱动 |
| **核心控制与加密** | `zte-core`、`zx-sec-ctl`、`libopenssl-devcrypto`、`kmod-tls` | 全部 12 机型 | C11 多合一控制工具（`/dev/zx279133-ctl` 二进制 `ioctl`）、BTTL SEC/kTLS 硬件加速 |
| **NPU SQM / DPI** | `npu-qos`、`sqm-npu-policy`、`luci-app-zte-sqm` | 全部 12 机型 | NPU Smart SQM v5、ZOAF v2 应用识别/限速/配额、客户端行为统计与 `autorate` |
| **原生 PON 管理** | `zte-pon-tools`、`luci-app-zte-pon` | SG350H / HX5-9saLite / F7005MV3 / G7615 / G7615AV5 / SK-D849N CU / SK-D840N / F7615UV3b / G7615V2 / F7015UV3b | PON O1–O5 状态、光功率 DDM、BOSA 校准、OMCI、SN/MAC 修改与脱敏诊断导出 |
| **双槽切换管理** | `zte-fwslot`、`zte-sr1010-shared-overlay`、`luci-app-zte-fwslot` | SR1010（双槽） | SR1010 原厂/ImmortalWrt 双槽切换与 `Plugin/.owrt` 共享叠加层（`SR1010 Max` 仅保留 `zte-fwslot`） |
| **基础 LuCI 与系统** | `luci-base`、`luci-mod-admin-full`、`luci-app-firewall`、`luci-theme-design`、`luci-theme-bootstrap`、`luci-app-cpufreq`、`autocore`、`firewall4` | 全部 12 机型 | 完整 LuCI Web 管理（默认 Design 主题与中文界面）、防火墙、CPU 调频与硬件流表状态 |

### 2. 仓库内置可选插件（`make menuconfig` 按需勾选）

| 插件 / 软件包 | 目录位置 | 功能说明 |
| :--- | :--- | :--- |
| **`luci-app-zte-iptv`**<br>*(含 `zte-iptv-omcproxy`、`zte-iptv-msd`)* | `package/zte/` | ZTE 专用 IPTV 管理：支持纯二层桥接（联动 `D-13 v2` 硬件加速）、纯 `fw4` IGMPv2/v3 & MLDv2 组播代理、以及组播/FCC/RTSP 转 HTTP 单播（MSD Hub） |
| **`luci-app-prism`** | `package/fxfall/luci-app-prism` | 轻量级透明代理路由与 NPU TUN 直通控制器，支持大陆 CIDR 分流（保活硬件流表）、预留内存 Fake-IP 持久化及 NPU/SEC 状态监控 |
| **`luci-app-flowproxy`** | `package/fxfall/luci-app-flowproxy` | FlowProxy 流量分流管理界面 |
| **`dae`** | `package/network/services/dae` | eBPF 高性能透明代理服务（v2.1.1） |
| **`mcfast`** | `package/network/services/mcfast` | 基于 eBPF 的组播入口快速转发服务 |
| **`luci-app-fwupdate`** / `fwupdate` | `package/utils/` | GitHub Releases 固件版本检测与在线升级插件 |
| **`luci-app-lxc`** | `package/utils/luci-app-lxc` | LXC 容器 Web 管理界面 |
| **`luci-theme-aerowrt`** | `package/utils/luci-theme-aerowrt` | AeroWRT 主题 |

---

## 编译指南（标准 ImmortalWrt 流程）

### 1. 环境准备（Debian / Ubuntu Linux）

```bash
sudo apt update -y
sudo apt install -y ack antlr3 asciidoc autoconf automake autopoint binutils bison build-essential \
  bzip2 ccache clang cmake cpio curl device-tree-compiler ecj fastjar flex gawk gettext gcc-multilib \
  g++-multilib git gnutls-dev gperf haveged help2man intltool lib32gcc-s1 libc6-dev-i386 libelf-dev \
  libglib2.0-dev libgmp3-dev libltdl-dev libmpc-dev libmpfr-dev libncurses-dev libpython3-dev \
  libreadline-dev libssl-dev libtool libyaml-dev libz-dev lld llvm lrzsz mkisofs msmtp nano \
  ninja-build p7zip p7zip-full patch pkgconf python3 python3-pip python3-ply python3-docutils \
  python3-pyelftools qemu-utils re2c rsync scons squashfs-tools subversion swig texinfo uglifyjs \
  upx-ucl unzip vim wget xmlto xxd zlib1g-dev zstd
```

> ARM64 Linux 主机（如 Debian Trixie arm64）可省略 `gcc-multilib`、`g++-multilib`、`lib32gcc-s1`、`libc6-dev-i386`。

### 2. 拉取与安装 Feeds

```bash
./scripts/feeds update -a
./scripts/feeds install -a
```

### 3. 配置目标机型并编译

方式一：交互式 `menuconfig`（推荐）

```bash
make menuconfig
# Target System -> ZTE SoCs
# Subtarget     -> ZX279133 based boards
# Target Profile -> 选择 SR1010 / SR1010 Max / SG350H / HX5-9saLite / F7005MV3 / G7615 / G7615AV5 / SK-D849N CU / SK-D840N / F7615UV3b / G7615V2 / F7015UV3b / G7715V5
# （可选）Target Images -> ramdisk 以同时生成 initramfs.itb

make download -j$(nproc)
make -j$(nproc)
```

方式二：命令行快速生成单板 `.config`

```bash
cat > .config <<'EOF'
CONFIG_TARGET_zte=y
CONFIG_TARGET_zte_zx279133=y
CONFIG_TARGET_zte_zx279133_DEVICE_star_sg350h=y
EOF
# 可替换为: zte_zxslc-sr1010 | zte_zxslc-sr1010-max | star_sg350h | cmdc_hx5-9salite | zte_f7005mv3 | zte_g7615 | zte_g7615av5 | skyworth_sk-d849n-cu | skyworth_sk-d840n | zte_f7615uv3b | zte_g7615v2 | zte_f7015uv3b | zte_g7715v5

make defconfig
make -j$(nproc)
```

编译完成后，固件镜像位于 `bin/targets/zte/zx279133/`。

---

## 致谢与许可

- 基于 [OpenWrt](https://openwrt.org/) 与 [ImmortalWrt](https://github.com/immortalwrt/immortalwrt) 构建。
- 遵循 GPL-2.0-only 及各软件包对应开源许可证。
