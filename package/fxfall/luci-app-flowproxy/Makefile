include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-flowproxy
PKG_VERSION:=1.0.3
PKG_RELEASE:=15

LUCI_TITLE:=LuCI Support for FlowProxy Traffic Diversion
LUCI_DEPENDS:=+luci-base +nftables +ip-full +iputils-arping +curl +jsonfilter

define Package/$(PKG_NAME)/conffiles
/etc/config/flowproxy
endef

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	rm -f /tmp/luci-indexcache.*
	rm -rf /tmp/luci-modulecache/
	if [ -x /etc/init.d/flowproxy-guard ]; then
		/etc/init.d/flowproxy-guard stop >/dev/null 2>&1 || true
		/etc/init.d/flowproxy-guard disable >/dev/null 2>&1 || true
	fi
	rm -f /etc/rc.d/*flowproxy-guard /etc/rc.d/*flowproxy-dns
	/etc/init.d/rpcd restart >/dev/null 2>&1 || true
	/etc/init.d/flowproxy enable >/dev/null 2>&1 || true
	/etc/init.d/flowproxy reload >/dev/null 2>&1 || true
}
exit 0
endef

define Package/$(PKG_NAME)/prerm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	if [ -x /etc/init.d/flowproxy-guard ]; then
		/etc/init.d/flowproxy-guard stop >/dev/null 2>&1 || true
		/etc/init.d/flowproxy-guard disable >/dev/null 2>&1 || true
	fi
	/etc/init.d/flowproxy stop >/dev/null 2>&1 || true
	/etc/init.d/flowproxy-dns stop >/dev/null 2>&1 || true
	/etc/init.d/flowproxy disable >/dev/null 2>&1 || true
fi
exit 0
endef

define Package/$(PKG_NAME)/postrm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ] && [ "$${1:-remove}" = remove ]; then
	rm -rf /tmp/flowproxy
	rm -f /etc/flowproxy/dns_backup.state
	rm -f /var/log/flowproxy.log*
	rm -f /var/run/flowproxy.*
	rm -rf /var/lock/flowproxy*
fi
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
