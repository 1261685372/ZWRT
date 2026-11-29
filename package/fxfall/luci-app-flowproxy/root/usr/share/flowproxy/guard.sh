#!/bin/sh
# FlowProxy unified watchdog & fallback daemon (ARP/Ping + optional SOCKS5 + HTTPS node probe)

set -f
umask 077
mkdir -p /tmp/flowproxy /var/lock

exec 9>/var/lock/flowproxy-guard.lock
flock -n 9 || exit 0

. /usr/share/flowproxy/common.sh
. /usr/share/flowproxy/guard-lib.sh

MY_GEN="${1:-}"
FP_PAUSE_FILE="$PAUSE_REASON_FILE"
FP_GUARD_LOOP=1
STOP_REQUESTED=0
SLEEP_PID=""

cleanup_guard() {
	[ "$(cat "$WD_PID_FILE" 2>/dev/null)" = "$$" ] && rm -f "$WD_PID_FILE"
}

handle_signal() {
	STOP_REQUESTED=1
	[ -n "$SLEEP_PID" ] && kill "$SLEEP_PID" 2>/dev/null || true
}

trap 'handle_signal' TERM INT
trap 'cleanup_guard' EXIT

echo "$$" > "$WD_PID_FILE"

number() {
	local value
	value=$(uci -q get "flowproxy.global.$1")
	case "$value" in ''|*[!0-9]*) value="$2" ;; esac
	[ "$value" -ge "$3" ] && [ "$value" -le "$4" ] || value="$2"
	printf '%s\n' "$value"
}

is_guard_context_valid() {
	[ "$STOP_REQUESTED" -eq 0 ] || return 1
	[ -f "$STATE_FILE" ] || return 1
	if [ -n "$MY_GEN" ]; then
		[ "$(cat "$GEN_FILE" 2>/dev/null)" = "$MY_GEN" ] || return 1
	fi
	[ "$(uci -q get flowproxy.global.enabled)" = "1" ] || return 1
	return 0
}

fp_service_running() {
	[ -f "$STATE_FILE" ]
}

fp_probe_device() {
	[ -n "$FP_SERVER" ] || return 1
	check_proxy_alive "$FP_SERVER" "$FP_IFACE" || return 1

	if [ "$FP_PROBE_MODE" = "socks5" ]; then
		_run_probe_cmd /usr/sbin/flowproxy-health "$FP_SERVER" "$FP_SOCKS_PORT" "$FP_TIMEOUT" || return 1
	fi

	# A paused/degraded service intentionally stops the DNS bridge.
	if [ ! -f "$FP_PAUSE_FILE" ] && [ ! -f "$DEGRADED_FILE" ] &&
	   [ "$(uci -q get flowproxy.global.domain_direct_enabled)" = "1" ] &&
	   [ -n "$(uci -q get flowproxy.global.direct_domain_suffix)$(uci -q get flowproxy.global.direct_domain_keyword)" ]; then
		local pid
		pid=$(cat /tmp/flowproxy/dns.ready 2>/dev/null)
		case "$pid" in ''|*[!0-9]*) return 1 ;; esac
		kill -0 "$pid" 2>/dev/null || return 1
	fi
	return 0
}

fp_probe_node() {
	_run_probe_cmd /usr/sbin/flowproxy-health "$FP_SERVER" "$FP_SOCKS_PORT" "$FP_TIMEOUT" || return 1

	local urls url code
	urls=$(uci -q get flowproxy.global.node_probe_url)
	[ -n "$urls" ] || urls="https://www.youtube.com/generate_204"
	for url in $urls; do
		[ "$STOP_REQUESTED" -eq 0 ] || return 1
		case "$url" in https://*) ;; *) continue ;; esac
		code=$(curl --noproxy '' --socks5-hostname "$FP_SERVER:$FP_SOCKS_PORT" \
			--proto '=https' --proto-redir '=https' --location --max-redirs 2 \
			--connect-timeout "$FP_TIMEOUT" --max-time "$FP_TIMEOUT" \
			--max-filesize 65536 --silent --output /dev/null --write-out '%{http_code}' "$url") || continue
		case "$code" in 2[0-9][0-9]) return 0 ;; esac
	done
	return 1
}

fp_guard_status() {
	local paused=0
	if [ -f "$FP_PAUSE_FILE" ] || [ -f "$DEGRADED_FILE" ]; then
		paused=1
	fi
	write_health_status "$1" "$paused" "$fp_bad" "$fp_good"
}

fp_guard_pause() {
	local reason="$1"
	if acquire_lock 5; then
		if ! is_guard_context_valid; then
			release_lock
			return 1
		fi
		do_degrade "$reason"
		logger -t flowproxy-guard "$reason health check failed repeatedly; restored direct routing and original DNS"
		release_lock
		return 0
	fi
	log_msg warn "Watchdog: lock busy while attempting hot-degrade ($reason); retrying next cycle"
	return 1
}

fp_guard_resume() {
	if acquire_lock 5; then
		if ! is_guard_context_valid; then
			release_lock
			return 1
		fi
		if do_recover; then
			logger -t flowproxy-guard "Health checks recovered; restored FlowProxy diversion"
			release_lock
			return 0
		fi
		log_msg warn "Watchdog: recovery failed; retaining direct fallback"
		release_lock
		return 1
	fi
	log_msg warn "Watchdog: lock busy while attempting recovery; retrying next cycle"
	return 1
}

fp_heal_if_missing() {
	if ! nft list table inet flowproxy >/dev/null 2>&1; then
		if acquire_lock 0; then
			if is_guard_context_valid && [ ! -f "$DEGRADED_FILE" ] && ! nft list table inet flowproxy >/dev/null 2>&1; then
				log_msg warn "Watchdog: nftables table missing while online; restoring rules and route..."
				restore_nft_rules && add_route || log_msg error "Watchdog: self-heal failed"
			fi
			release_lock
		fi
	fi
}

interruptible_sleep() {
	local secs="$1"
	[ "$STOP_REQUESTED" -eq 1 ] && return 1
	sleep "$secs" &
	SLEEP_PID=$!
	wait "$SLEEP_PID" 2>/dev/null
	SLEEP_PID=""
	[ "$STOP_REQUESTED" -eq 1 ] && return 1
	return 0
}

log_msg info "Watchdog started (gen=${MY_GEN:-manual})"

while is_guard_context_valid; do
	FP_ENABLED=$(uci -q get flowproxy.global.enabled)
	[ "$FP_ENABLED" = "1" ] || break
	FP_DEVICE_FALLBACK=$(uci -q get flowproxy.global.device_fallback_enabled); FP_DEVICE_FALLBACK="${FP_DEVICE_FALLBACK:-1}"
	FP_NODE_FALLBACK=$(uci -q get flowproxy.global.node_fallback_enabled); FP_NODE_FALLBACK="${FP_NODE_FALLBACK:-0}"
	[ "${FP_DEVICE_FALLBACK}${FP_NODE_FALLBACK}" != "00" ] || break
	FP_PROBE_MODE=$(uci -q get flowproxy.global.device_probe_mode); FP_PROBE_MODE="${FP_PROBE_MODE:-arp}"
	FP_SERVER=$(uci -q get flowproxy.global.proxy_server_ip_addr)
	FP_IFACE=$(resolve_proxy_iface "" "$FP_SERVER")
	FP_SOCKS_PORT=$(number health_socks_port 7890 1 65535)
	FP_TIMEOUT=$(number health_timeout 5 1 30)
	FP_INTERVAL=$(number health_interval 5 3 300)
	FP_FAILURES=$(number health_failures 3 1 20)
	FP_SUCCESSES=$(number health_successes 2 1 20)

	probe_start=$(date +%s)

	# Skip probing while service reload or configuration import holds its lock.
	if flock -n "$LOCK_FILE" -c true 2>/dev/null &&
	   flock -n /var/lock/flowproxy-import.lock -c true 2>/dev/null; then
		fp_guard_step
	else
		fp_bad=0; fp_good=0; fp_last_failure=''
	fi

	probe_end=$(date +%s)
	elapsed=$((probe_end - probe_start))
	[ "$elapsed" -lt 0 ] && elapsed=0
	sleep_secs=$((FP_INTERVAL - elapsed))
	[ "$sleep_secs" -lt 1 ] && sleep_secs=1
	interruptible_sleep "$sleep_secs" || break
done

log_msg info "Watchdog stopped"
exit 0
