#!/bin/sh
# SPDX-License-Identifier: MIT
# fw4-compatible script include for Prism TUN dataplane self-healing.
# Note: /sbin/fw4 invokes includes while holding exclusive flock on FD 1000
# (/var/run/fw4.lock). Detach and close inherited lock FDs safely across both
# BusyBox ash/bash (multi-digit IO_NUMBER) and strict POSIX sh (dash).

[ -x /usr/libexec/prism/prism-ctl ] || exit 0
[ "$(uci -q get prism.config.enabled 2>/dev/null || echo 0)" = "1" ] || exit 0

(
	exec 5>&- 6>&- 7>&- 8>&- 9>&- </dev/null >/dev/null 2>&1
	if ( exec 1000>&- ); then
		exec 1000>&-
		exec /usr/libexec/prism/prism-ctl fw-heal
	elif [ -x /bin/busybox ]; then
		exec /bin/busybox ash -c 'exec 1000>&-; exec "$@"' -- /usr/libexec/prism/prism-ctl fw-heal
	elif [ -x /bin/bash ]; then
		exec /bin/bash -c 'exec 1000>&-; exec "$@"' -- /usr/libexec/prism/prism-ctl fw-heal
	else
		exec /usr/libexec/prism/prism-ctl fw-heal
	fi
) &

exit 0
