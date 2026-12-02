# SPDX-License-Identifier: GPL-2.0-only
#
# ZTE ZXHN F7615UV3 / F7615UV3b (China Unicom FTTR master gateway, vid=63):
#  - ZX279133 (133s, dual Cortex-A53), 512 MiB DDR, 256 MiB SPI-NAND
#    (16 MiB raw FIT kernel @ 0x01700000 + 216 MiB shared dynamic UBI @
#    0x02700000, preserving u-boot/others/parameter tags/wlan/usercfg/preplugin
#    and the top 1 MiB SPI-NAND BBT region read-only).
#  - 1x 2.5G RTL8221B/RTL8226B (C45 @ MDIO0 PHY1) + 3x 1G + dual USB.
#  - Upstream Semtech GN28L97 10G XG-PON BOSA on SoC I2C1 pads (gpio0.9/0.10),
#    with 1028B bob_GN28L96_gpon.bin loaded automatically from the preserved
#    read-only "parameter tags" / "usercfg" JFFS2 partitions by zte-pon-calibrate.
#  - FTTR downstream mini-OLT and MT7916 Wi-Fi are not supported yet.

define Device/zte_f7615uv3
  $(Device/zte-xgpon-onu-nand-ubi)
  DEVICE_VENDOR := ZTE
  DEVICE_MODEL := ZXHN F7615UV3
  DEVICE_DTS := zx279133-zte-f7615uv3
  KERNEL_SIZE := 16384k
  SUPPORTED_DEVICES := zte,f7615uv3 zte,f7615uv3b zte,zxhn-f7615uv3
endef
TARGET_DEVICES += zte_f7615uv3
