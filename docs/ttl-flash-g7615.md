# ZTE ZXHN G7615（CU / CT）TTL 引导与环境变量说明【测试 / 未实机验证】

- **适用机型**：ZTE ZXHN G7615（兼容联通 CU `vid=57` / 电信 CT `vid=141`）— **测试 / 未实机验证**
- **Target Profile**：`zte_g7615`
- **硬件规格**：**`ZX279132`**（四核 A53，`132s` 安全启动）、512 MiB DDR（含 32 MiB WOE 预留）、SPI-NAND、10G XG-PON/10G-EPON + 1× 2.5G (`RTL8221B`) + 3× 1G + 双 USB + MT7916 Wi-Fi 6
- **当前状态**：主线**暂仅产出 `initramfs.itb`**，`squashfs-sysupgrade.bin` 已暂时取消生成（社区正在推进 webuboot 跳转方案，闪存持久化分区尚未最终定型）。

---

## 一、当前固件产物

| 用途 | 文件名 |
| :--- | :--- |
| **内存引导测试包**（64-bit FIT `conf@132SG`） | `immortalwrt-zte-zx279133-zte_g7615-initramfs.itb` |
| **正式持久化包** | *(暂缓生成，待 webuboot 与分区方案定型)* |

---

## 二、串口参数与原厂 SecBoot U-Boot 两大硬约束

- **串口参数**：`3.3V` TTL（禁接 `VCC`），**`115200 8N1`**，流控 `None`。
- **原厂 U-Boot 引导格式**：原厂 U-Boot（`2016.01-rc3`）默认启动命令为 `bootm 0x88000240#conf@132SG`。

### 硬约束 1：必须使用 64-bit FIT 与 `#conf@132SG`

G7615 原厂 U-Boot 会忽略设备树中的 `#address-cells = <1>`，强制按 64-bit 读取 `load` / `entry` 地址。因此本机型必须使用仓库内置的 `fit-64bit` 格式与 `#conf@132SG` 配置节点，切勿混用其他 ZX279133 机型的 `initramfs.itb`（会触发 `do_sync exception` 崩溃）。

### 硬约束 2：原厂 `bootzpon` 会自愈重置 `bootcmd`，但**不触碰自定义环境变量**

原厂 U-Boot 的 `bootzpon`（`do_settings`）在每次冷启动时都会校验 `bootcmd`，若被改动会强制覆回原厂串并 `saveenv`，因此**直接改 `bootcmd` 无法持久化自启**；但 `do_settings` **不会清除用户自定义的宏变量**（例如 `owrt`）。

---

## 三、TTL + TFTP 内存引导与自定义环境变量用法

1. 电脑网线直连光猫，设静态 IP `192.168.1.100/24`，启动 TFTP 服务端（放行 UDP 69）并放入 `immortalwrt-zte-zx279133-zte_g7615-initramfs.itb`。
2. 进入 U-Boot 命令行后，先直接单次 TFTP 内存引导（**切勿执行 `saveenv`**，也不修改原厂 `mtdparts` / `bootcmd`）：
   ```text
   setenv ipaddr 192.168.1.1
   setenv serverip 192.168.1.100
   setenv initrd_high 0x8f800000
   tftpboot 0x88000000 immortalwrt-zte-zx279133-zte_g7615-initramfs.itb
   bootm 0x88000000#conf@132SG
   ```
3. **仅在确认内存版已正常进入系统且需要反复调试时**，才可选将上述命令保存为自定义宏变量 `owrt`（不会被原厂 `do_settings` 清除，且不影响原厂重启自愈回原厂系统）：
   ```text
   setenv owrt 'setenv ipaddr 192.168.1.1; setenv serverip 192.168.1.100; setenv initrd_high 0x8f800000; tftpboot 0x88000000 immortalwrt-zte-zx279133-zte_g7615-initramfs.itb; bootm 0x88000000#conf@132SG'
   saveenv
   ```
   后续进入 U-Boot 后只需执行 `run owrt` 即可一键 TFTP 引导内存版。

---

## 四、防变砖红线与 CU / CT 分区关键差异

DTS 现行方案（Scheme A）将 `0x00000000..0x07700000` 全段及尾部 `bbt_reserved` 设为只读保护，仅规划 `kernel`（`8 MiB @ 0x07700000`）与 `ubi`（`128 MiB @ 0x07f00000`）为可写区：

| 保护区域 | 偏移与大小 | 严禁擦除原因 |
| :--- | :--- | :--- |
| `u-boot` / `others` / `parameter tags` | `0x00000000..0x00700000` (`3M + 2M + 2M`) | 原厂启动链与 CU (`vid=57`) 光校准 |
| `wlan` | `0x00700000` (`2 MiB`) | **CT (`vid=141`) 的 `bob_GN28L95_gpon.bin` 与 `paramtag` 物理位于 `0x008c0208`（落在本分区尾部）**，且含 MT7916 Wi-Fi 校准 |
| `usercfg` / `preplugin` / `oem_kernel1` / `oem_kernel2` | `0x00900000..0x07700000` (`8M + 6M + 48M + 48M`) | 保留原厂签名系统与用户配置区（SecBoot 保护，RO） |
| `bbt_reserved` | `0x0ff00000` (`1 MiB`) | 闪存尾部坏块表保留区（RO） |

> [!CAUTION]
> **CU 与 CT 机型差异提醒**：电信 CT（`vid=141`）的 BOSA 光校准位于 `wlan` 分区尾部（`0x008c0208`），**`parameter tags`、`wlan`、`usercfg` 三者均严禁擦除**！
