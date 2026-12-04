include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-prism
PKG_VERSION:=1.0.0
PKG_RELEASE:=17
PKG_LICENSE:=MIT

PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-prism
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI Lightweight Transparent Routing & NPU Bridge (Prism)
  DEPENDS:=+luci-base +rpcd +TARGET_zte:kmod-npu-tun +!TARGET_zte:kmod-tun +kmod-nft-core +kmod-nft-tproxy +kmod-nft-socket +nftables-json +ip-full +ca-bundle +uclient-fetch
  DEFAULT:=n
endef

define Package/luci-app-prism/description
  Pure LuCI JavaScript + fw4 (nftables) transparent proxy controller featuring
  profile overrides, China mainland CIDR bypass (preserving hardware flowtable),
  port/device TUN bypass, hardware reserved-RAM vault/Fake-IP persistence,
  NPU direct-TUN & SEC crypto status telemetry, and reserved GitHub core updater.
endef

define Package/luci-app-prism/conffiles
/etc/config/prism
/etc/prism/cn_ipv4.txt
/etc/prism/cn_ipv6.txt
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_CPPFLAGS) $(TARGET_LDFLAGS) -Wall -Wextra -O2 \
		-o $(PKG_BUILD_DIR)/prism-mem $(PKG_BUILD_DIR)/prism-mem.c
endef

define Package/luci-app-prism/install
	$(INSTALL_DIR) $(1)/usr/libexec/prism
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/prism-mem $(1)/usr/libexec/prism/prism-mem
	$(INSTALL_BIN) ./root/usr/libexec/prism/prism-ctl $(1)/usr/libexec/prism/prism-ctl
	$(INSTALL_BIN) ./root/usr/libexec/prism/fw4-include.sh $(1)/usr/libexec/prism/fw4-include.sh

	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./root/etc/config/prism $(1)/etc/config/prism

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./root/etc/init.d/prism $(1)/etc/init.d/prism

	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./root/etc/uci-defaults/99-prism-ucitrack $(1)/etc/uci-defaults/99-prism-ucitrack

	$(INSTALL_DIR) $(1)/etc/hotplug.d/net
	$(INSTALL_DATA) ./root/etc/hotplug.d/net/95-prism $(1)/etc/hotplug.d/net/95-prism

	$(INSTALL_DIR) $(1)/usr/share/nftables.d/chain-pre/input
	$(INSTALL_DIR) $(1)/usr/share/nftables.d/chain-pre/forward
	$(INSTALL_DIR) $(1)/usr/share/nftables.d/chain-pre/output
	$(LN) /var/run/prism/fw4-input.nft $(1)/usr/share/nftables.d/chain-pre/input/95-prism.nft
	$(LN) /var/run/prism/fw4-forward.nft $(1)/usr/share/nftables.d/chain-pre/forward/95-prism.nft
	$(LN) /var/run/prism/fw4-output.nft $(1)/usr/share/nftables.d/chain-pre/output/95-prism.nft

	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./root/lib/upgrade/prism.sh $(1)/lib/upgrade/prism.sh
	$(INSTALL_DATA) ./root/lib/upgrade/keep.d/prism $(1)/lib/upgrade/keep.d/prism

	$(INSTALL_DIR) $(1)/etc/prism/core $(1)/etc/prism/profiles $(1)/etc/prism/store $(1)/etc/prism/ui $(1)/etc/prism/geodata
	$(INSTALL_DATA) ./root/etc/prism/cn_ipv4.txt $(1)/etc/prism/cn_ipv4.txt
	$(INSTALL_DATA) ./root/etc/prism/cn_ipv6.txt $(1)/etc/prism/cn_ipv6.txt

	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_BIN) ./root/usr/libexec/rpcd/luci.prism $(1)/usr/libexec/rpcd/luci.prism

	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-prism.json $(1)/usr/share/luci/menu.d/luci-app-prism.json

	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-prism.json $(1)/usr/share/rpcd/acl.d/luci-app-prism.json

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/prism
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/prism/overview.js $(1)/www/luci-static/resources/view/prism/overview.js
endef

define Package/luci-app-prism/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ "$${PKG_UPGRADE}" != "1" ]; then
	uci -q delete firewall.prism >/dev/null 2>&1 && uci -q commit firewall >/dev/null 2>&1 || true
fi
exit 0
endef

$(eval $(call BuildPackage,luci-app-prism))
