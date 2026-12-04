# SPDX-License-Identifier: GPL-2.0-only

include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI support for MediaTek MT7916 mtwifi
LUCI_DESCRIPTION:=Simple OpenWrt-unified LuCI Wi-Fi configuration interface for MediaTek MT7916 mt_wifi (aligned with mac80211/mt76 /etc/config/wireless schema)
LUCI_DEPENDS:=@TARGET_zte +luci-base +zte-mtwifi-support
LUCI_PKGARCH:=all

PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only

define Package/luci-app-zte-mtwifi/postinst
[ -n "$${IPKG_INSTROOT}" ] || { \
	rm -f /tmp/luci-indexcache.*
	rm -rf /tmp/luci-modulecache/
	/etc/init.d/ucitrack reload 2>/dev/null
	/etc/init.d/rpcd reload 2>/dev/null
	exit 0
}
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
