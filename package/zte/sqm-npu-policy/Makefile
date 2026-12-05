# SPDX-License-Identifier: GPL-2.0-only
include $(TOPDIR)/rules.mk

PKG_NAME:=sqm-npu-policy
PKG_RELEASE:=30
PKG_FILE_DEPENDS:=$(CURDIR)/files $(CURDIR)/src
PKG_LICENSE:=GPL-2.0-only

include $(INCLUDE_DIR)/package.mk

define Package/sqm-npu-policy
  SECTION:=net
  CATEGORY:=Network
  TITLE:=ZX279133/ZX279132 unified NPU SQM v5, external OAF & C11 autorate
  DEPENDS:=@TARGET_zte_zx279133 +zte-core +npu-qos +nftables
endef

define Package/sqm-npu-policy/description
 Unified ZX279133/ZX279132 NPU hardware SQM v5 backend with zero built-in
 traffic classification rules: uniform 8-queue DWRR (quantum 4096 B) when
 unstarted or without OAF rules, dual-gated Q0..Q7 queue splitting upon loading
 external OAF rules (/etc/sqm-npu/oaf.db or /etc/sqm-npu/custom_oaf.cfg),
 2028-bucket PLCR-4K rate limiting, low-wear MAC behavior telemetry, scheduled
 MAC policy guard, and C11 load-aware autorate.
endef

define Package/sqm-npu-policy/conffiles
/etc/config/sqm-npu
/etc/sqm-npu/custom_oaf.cfg
/etc/sqm-npu/history
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Build/Compile
	:
endef

define Package/sqm-npu-policy/install
	$(INSTALL_DIR) $(1)/etc/config $(1)/etc/init.d $(1)/etc/sqm-npu \
		$(1)/etc/hotplug.d/iface $(1)/etc/hotplug.d/net $(1)/usr/sbin
	$(INSTALL_CONF) ./files/sqm-npu.config $(1)/etc/config/sqm-npu
	$(INSTALL_CONF) ./files/custom_oaf.cfg $(1)/etc/sqm-npu/custom_oaf.cfg
	$(INSTALL_BIN) ./files/sqm-npu.init $(1)/etc/init.d/sqm-npu
	$(INSTALL_DATA) ./files/95-sqm-npu.iface $(1)/etc/hotplug.d/iface/95-sqm-npu
	$(INSTALL_DATA) ./files/95-sqm-npu.net $(1)/etc/hotplug.d/net/95-sqm-npu
	$(LN) zte-core $(1)/usr/sbin/sqm-npu-ctl
	$(LN) zte-core $(1)/usr/sbin/sqm-npu-autorate
endef

$(eval $(call BuildPackage,sqm-npu-policy))
