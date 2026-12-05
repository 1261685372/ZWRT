# SPDX-License-Identifier: GPL-2.0-only

include $(TOPDIR)/rules.mk

PKG_NAME:=zte-mtwifi-support
PKG_VERSION:=1.0.0
PKG_RELEASE:=6

PKG_MAINTAINER:=ZWRT Project <dev@zwrt.local>
PKG_LICENSE:=GPL-2.0-only

include $(INCLUDE_DIR)/package.mk

define Package/zte-mtwifi-support
  SECTION:=utils
  CATEGORY:=Utilities
  DEPENDS:=@TARGET_zte +zlib
  DEFAULT:=y if PACKAGE_kmod-mt7915e
  TITLE:=Read-only MT7916 WLAN caldata extractor & mt76/mtwifi staging for ZTE ONUs
endef

define Package/zte-mtwifi-support/description
  Extracts factory MediaTek MT7916 calibration data (raw or JFFS2 caldata with
  strict CRC32 verification) read-only from the stock "wlan" MTD partition,
  stages both the 4 KiB EEPROM slice for mainline mac80211/mt76 (mt7915e) and
  the full MT7916_EEPROM.bin plus /etc/wireless/l1profile.dat for mtkfeeds
  mtwifi (mt_wifi), and refreshes firewall4 hardware flowtable bindings on
  Wi-Fi-enabled ZX279133 / ZX279132 boards.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_CPPFLAGS) -std=gnu11 -O2 -Wall -Wextra -Werror \
		-D_GNU_SOURCE \
		$(PKG_BUILD_DIR)/zte-wlan-caldata.c \
		$(TARGET_LDFLAGS) -lz \
		-o $(PKG_BUILD_DIR)/zte-wlan-caldata
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_CPPFLAGS) -std=gnu11 -O2 -Wall -Wextra -Werror \
		-D_GNU_SOURCE \
		$(PKG_BUILD_DIR)/zte-mtwifi-info.c \
		$(TARGET_LDFLAGS) \
		-o $(PKG_BUILD_DIR)/zte-mtwifi-info
endef

define Package/zte-mtwifi-support/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/zte-wlan-caldata $(1)/usr/sbin/zte-wlan-caldata
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/zte-mtwifi-info $(1)/usr/sbin/zte-mtwifi-info
	$(INSTALL_BIN) ./files/zte-mtwifi-dat $(1)/usr/sbin/zte-mtwifi-dat
	$(INSTALL_DIR) $(1)/lib/preinit
	$(INSTALL_DATA) ./files/81_zte_mtwifi_caldata $(1)/lib/preinit/81_zte_mtwifi_caldata
	$(INSTALL_DIR) $(1)/lib/netifd/wireless
	$(INSTALL_BIN) ./files/mtwifi.netifd $(1)/lib/netifd/wireless/mtwifi.sh
	$(INSTALL_DIR) $(1)/lib/wifi
	$(INSTALL_DATA) ./files/mtwifi.wifi $(1)/lib/wifi/mtwifi.sh
	$(INSTALL_DIR) $(1)/etc/hotplug.d/firmware
	$(INSTALL_DATA) ./files/11-zte-mtwifi-caldata $(1)/etc/hotplug.d/firmware/11-zte-mtwifi-caldata
	$(INSTALL_DIR) $(1)/etc/hotplug.d/net
	$(INSTALL_DATA) ./files/99-zte-mtwifi-fw4 $(1)/etc/hotplug.d/net/99-zte-mtwifi-fw4
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/zte-mtwifi-caldata.init $(1)/etc/init.d/zte-mtwifi-caldata
	$(INSTALL_BIN) ./files/zte-mtwifi.init $(1)/etc/init.d/zte-mtwifi
endef

$(eval $(call BuildPackage,zte-mtwifi-support))
