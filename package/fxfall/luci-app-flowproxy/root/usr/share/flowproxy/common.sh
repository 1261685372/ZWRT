#!/bin/sh
# FlowProxy unified runtime library (merging upstream lifecycle/ARP probe + local domain/policy features)

UCI_CONFIG="flowproxy"
LOG_FILE="/var/log/flowproxy.log"
NFT_CONF="/tmp/flowproxy/nft.conf"
GENERATE_SCRIPT="/usr/share/flowproxy/generate_nft.sh"
STATE_FILE="/var/run/flowproxy.running"
DEGRADED_FILE="/var/run/flowproxy.degraded"
PAUSE_REASON_FILE="/tmp/flowproxy/guard-paused"
HEALTH_JSON_FILE="/tmp/flowproxy/health.json"
GEN_FILE="/var/run/flowproxy.gen"
MARK_FILE="/var/run/flowproxy.mark"
TARGET_FILE="/var/run/flowproxy.target"
WD_CFG_FILE="/var/run/flowproxy.wd_cfg"
WD_PID_FILE="/var/run/flowproxy.wd_pid"
LOCK_FILE="/var/lock/flowproxy.lock"
DNS_BACKUP_FILE="/etc/flowproxy/dns_backup.state"

. /usr/share/flowproxy/policy.sh

get_level_weight() {
	case "$1" in
		debug) echo 0 ;;
		info)  echo 1 ;;
		warn)  echo 2 ;;
		error) echo 3 ;;
		*)     echo 1 ;;
	esac
}

log_msg() {
	local level="$1"; shift
	local msg="$*"
	local timestamp
	timestamp=$(date '+%Y-%m-%d %H:%M:%S')

	local conf_level
	conf_level=$(uci -q get "$UCI_CONFIG.global.log_level" || true)
	conf_level="${conf_level:-info}"
	local conf_weight msg_weight
	conf_weight=$(get_level_weight "$conf_level")
	msg_weight=$(get_level_weight "$level")
	[ "$msg_weight" -lt "$conf_weight" ] && return 0

	local max_size max_count current_size
	max_size=$(uci -q get "$UCI_CONFIG.global.log_size" || true)
	case "$max_size" in ''|*[!0-9]*) max_size=1024 ;; esac
	[ "$max_size" -lt 64 ] && max_size=64

	max_count=$(uci -q get "$UCI_CONFIG.global.log_count" || true)
	case "$max_count" in ''|*[!0-9]*) max_count=3 ;; esac
	[ "$max_count" -lt 1 ] && max_count=1
	[ "$max_count" -gt 10 ] && max_count=10

	current_size=$(du -k "$LOG_FILE" 2>/dev/null | cut -f1 || true)
	if [ "${current_size:-0}" -gt "$max_size" ]; then
		rm -f "$LOG_FILE.old"
		local idx=$((max_count - 1))
		while [ "$idx" -ge 1 ]; do
			[ -f "${LOG_FILE}.${idx}" ] && mv -f "${LOG_FILE}.${idx}" "${LOG_FILE}.$((idx + 1))"
			idx=$((idx - 1))
		done
		mv -f "$LOG_FILE" "${LOG_FILE}.1"
		: > "$LOG_FILE"
	fi

	printf '[%s] [%s] %s\n' "$timestamp" "$level" "$msg" >> "$LOG_FILE"
}

_exec_clean_fd() {
	"$@" 8>&- 9>&-
}

acquire_lock() {
	local max_wait="${1:-30}"
	[ "${FLOWPROXY_LOCKED:-0}" = "1" ] && return 0
	mkdir -p "$(dirname "$LOCK_FILE")"
	if command -v flock >/dev/null 2>&1; then
		exec 8>"$LOCK_FILE"
		local wait_cnt=0
		while ! flock -x -n 8 2>/dev/null; do
			if [ "$wait_cnt" -ge "$max_wait" ]; then
				exec 8>&- 2>/dev/null || true
				return 1
			fi
			wait_cnt=$((wait_cnt + 1))
			sleep 1
		done
		FLOWPROXY_LOCK_METHOD="flock"
		FLOWPROXY_LOCKED=1
		return 0
	else
		local wait_cnt=0
		while ! mkdir "${LOCK_FILE}.d" 2>/dev/null; do
			local lock_pid
			lock_pid=$(cat "${LOCK_FILE}.d/pid" 2>/dev/null || true)
			if [ -n "$lock_pid" ] && [ "$lock_pid" != "$$" ] && ! kill -0 "$lock_pid" 2>/dev/null; then
				log_msg warn "Removing stale lock held by dead PID $lock_pid"
				rm -rf "${LOCK_FILE}.d"
				continue
			fi
			if [ "$wait_cnt" -ge "$max_wait" ]; then
				log_msg error "Timed out waiting for lock ${LOCK_FILE}.d"
				return 1
			fi
			wait_cnt=$((wait_cnt + 1))
			sleep 1
		done
		echo "$$" > "${LOCK_FILE}.d/pid"
		FLOWPROXY_LOCK_METHOD="mkdir"
		FLOWPROXY_LOCKED=1
		return 0
	fi
}

release_lock() {
	[ "${FLOWPROXY_LOCKED:-0}" != "1" ] && return 0
	if [ "${FLOWPROXY_LOCK_METHOD:-}" = "flock" ]; then
		flock -u 8 2>/dev/null || true
		exec 8>&- 2>/dev/null || true
	elif [ "${FLOWPROXY_LOCK_METHOD:-}" = "mkdir" ]; then
		rm -f "${LOCK_FILE}.d/pid" 2>/dev/null || true
		rmdir "${LOCK_FILE}.d" 2>/dev/null || true
	fi
	FLOWPROXY_LOCK_METHOD=""
	FLOWPROXY_LOCKED=0
	return 0
}

check_env() {
	if ! command -v nft >/dev/null 2>&1; then
		log_msg error "nftables binary not found"
		return 1
	fi
	return 0
}

_is_router_own_ip() {
	local tip="$1"
	[ -n "$tip" ] || return 1
	case "$tip" in 127.*|0.0.0.0) return 0 ;; esac
	ip -o -4 addr show 2>/dev/null | awk -v tip="$tip" '
		{
			for (i = 3; i <= NF; i++) {
				if ($i == "inet" && (i + 1) <= NF) {
					split($(i + 1), a, "/")
					if (a[1] == tip) { found = 1; exit 0 }
				}
			}
		}
		END { exit(found ? 0 : 1) }
	'
}

check_config() {
	local proxy_server_ip_addr
	proxy_server_ip_addr=$(uci -q get "$UCI_CONFIG.global.proxy_server_ip_addr" || true)
	if [ -z "$proxy_server_ip_addr" ]; then
		log_msg error "proxy_server_ip_addr not configured"
		return 1
	fi
	if _is_router_own_ip "$proxy_server_ip_addr"; then
		log_msg error "proxy_server_ip_addr ($proxy_server_ip_addr) cannot be loopback or the router's own IP"
		return 1
	fi
	local tcp_enabled udp_enabled
	tcp_enabled=$(uci -q get "$UCI_CONFIG.global.tcp_enabled" || true); tcp_enabled="${tcp_enabled:-1}"
	udp_enabled=$(uci -q get "$UCI_CONFIG.global.udp_enabled" || true); udp_enabled="${udp_enabled:-1}"
	if [ "$tcp_enabled" != "1" ] && [ "$udp_enabled" != "1" ]; then
		log_msg error "Both TCP and UDP diversion are disabled"
		return 1
	fi
	fp_policy_load || {
		log_msg error "Invalid pre-routing policy configuration"
		return 1
	}
	return 0
}

resolve_master_iface() {
	local iface="$1"
	if [ -L "/sys/class/net/$iface/master" ]; then
		local master_path master_name
		master_path=$(readlink "/sys/class/net/$iface/master" 2>/dev/null || true)
		master_name=$(basename "$master_path" 2>/dev/null || true)
		[ -n "$master_name" ] && { echo "$master_name"; return; }
	fi
	echo "$iface"
}

detect_iface_by_ip() {
	local target_ip="$1"
	[ -z "$target_ip" ] && return 1

	# 1. Longest-prefix match against local IPv4 interface subnets (immune to policy routing).
	local matched_dev
	matched_dev=$(ip -o -4 addr show 2>/dev/null | awk -v tip="$target_ip" '
		function ip2int(ip,   a, n) {
			n = split(ip, a, ".")
			if (n != 4) return -1
			return ((a[1] * 256 + a[2]) * 256 + a[3]) * 256 + a[4]
		}
		BEGIN {
			t = ip2int(tip)
			best_plen = -1
			best_dev = ""
		}
		t >= 0 {
			dev = $2
			sub(/@.*/, "", dev)
			if (dev == "lo") next
			for (i = 3; i <= NF; i++) {
				if ($i == "inet" && (i + 1) <= NF) {
					split($(i + 1), cidr, "/")
					addr = ip2int(cidr[1])
					plen = (cidr[2] != "") ? int(cidr[2]) : 32
					if (addr < 0 || plen < 0 || plen > 32) continue
					if (plen == 0) {
						if (plen > best_plen) {
							best_plen = plen
							best_dev = dev
						}
					} else {
						factor = 2 ^ (32 - plen)
						if (int(t / factor) == int(addr / factor)) {
							if (plen > best_plen) {
								best_plen = plen
								best_dev = dev
							}
						}
					}
				}
			}
		}
		END {
			if (best_dev != "") print best_dev
		}
	' || true)
	if [ -n "$matched_dev" ]; then
		echo "$matched_dev"
		return 0
	fi

	# 2. Fallback: direct route lookup via kernel fib.
	local route_line route_dev
	route_line=$(ip -4 route get "$target_ip" 2>/dev/null | head -n 1 || true)
	case "$route_line" in
		*" via "*) ;;
		*)
			route_dev=$(echo "$route_line" | awk '{for(i=1;i<=NF;i++) if($i=="dev") {print $(i+1); exit}}')
			if [ -n "$route_dev" ] && [ "$route_dev" != "lo" ]; then
				echo "$route_dev"
				return 0
			fi
			;;
	esac
	return 1
}

resolve_proxy_iface() {
	local conf_iface="${1:-}"
	local proxy_ip="${2:-}"
	[ -z "$conf_iface" ] && conf_iface=$(uci -q get "$UCI_CONFIG.global.interface" || true)
	[ -z "$proxy_ip" ] && proxy_ip=$(uci -q get "$UCI_CONFIG.global.proxy_server_ip_addr" || true)
	conf_iface="${conf_iface:-auto}"

	local resolved=""
	if [ "$conf_iface" = "auto" ]; then
		resolved=$(detect_iface_by_ip "$proxy_ip" || true)
		if [ -z "$resolved" ]; then
			log_msg warn "Unable to auto-detect interface for ${proxy_ip:-empty}, falling back to br-lan"
			resolved="br-lan"
		fi
	else
		resolved="$conf_iface"
	fi

	resolve_master_iface "$resolved"
}

_run_probe_cmd() {
	if [ -n "${FP_GUARD_LOOP:-}" ]; then
		[ "${STOP_REQUESTED:-0}" -eq 1 ] && return 1
		"$@" >/dev/null 2>&1 &
		SLEEP_PID=$!
		local ret=0
		wait "$SLEEP_PID" 2>/dev/null || ret=$?
		SLEEP_PID=""
		[ "${STOP_REQUESTED:-0}" -eq 1 ] && return 1
		return $ret
	else
		"$@" >/dev/null 2>&1
		return $?
	fi
}

iface_supports_arp() {
	local iface="$1"
	[ -d "/sys/class/net/$iface" ] || return 1
	local flags
	flags=$(cat "/sys/class/net/$iface/flags" 2>/dev/null || true)
	[ -z "$flags" ] && return 0
	# IFF_NOARP(0x80) | IFF_POINTOPOINT(0x10) | IFF_LOOPBACK(0x8) = 0x98
	if [ $((flags & 0x98)) -ne 0 ]; then
		return 1
	fi
	return 0
}

check_proxy_alive() {
	local ip="$1"
	local iface="$2"
	[ -n "$ip" ] && [ -n "$iface" ] || return 1

	if iface_supports_arp "$iface"; then
		if command -v arping >/dev/null 2>&1; then
			_run_probe_cmd arping -f -q -c 2 -w 2 -I "$iface" "$ip" && return 0
			return 1
		fi

		_run_probe_cmd ping -c 1 -W 1 -I "$iface" "$ip" && return 0
		ip neigh flush to "$ip" dev "$iface" >/dev/null 2>&1 || true
		_run_probe_cmd ping -c 1 -W 1 -I "$iface" "$ip" || true
		if ip neigh show to "$ip" dev "$iface" 2>/dev/null | grep -qE "REACHABLE|DELAY|PROBE"; then
			return 0
		fi
		return 1
	fi

	_run_probe_cmd ping -c 1 -W 1 -I "$iface" "$ip" && return 0
	return 1
}

write_health_status() {
	local state="$1"
	local paused="${2:-0}"
	local bad="${3:-0}"
	local good="${4:-0}"
	mkdir -p /tmp/flowproxy
	printf '{"state":"%s","paused":%s,"failures":%s,"successes":%s,"checked_at":%s}\n' \
		"$state" "$paused" "$bad" "$good" "$(date +%s)" > "${HEALTH_JSON_FILE}.next"
	mv -f "${HEALTH_JSON_FILE}.next" "$HEALTH_JSON_FILE"
}

generate_nft_cache() {
	local out_file="${1:-$NFT_CONF}"
	local conf_level
	conf_level=$(uci -q get "$UCI_CONFIG.global.log_level" || true)
	conf_level="${conf_level:-info}"

	mkdir -p "$(dirname "$out_file")" /tmp/flowproxy
	if [ ! -x "$GENERATE_SCRIPT" ]; then
		log_msg error "Generator script $GENERATE_SCRIPT not found or not executable"
		return 1
	fi

	local err_file="/tmp/flowproxy/gen_err.$$.tmp"
	local tmp_nft="${out_file}.next.$$"
	local ret=0
	FLOWPROXY_LOG_LEVEL="$conf_level" FLOWPROXY_OUTPUT_FILE="$tmp_nft" "$GENERATE_SCRIPT" >/dev/null 2>"$err_file" || ret=$?

	if [ "$ret" -eq 0 ] && [ -s "$tmp_nft" ]; then
		if ! nft -c -f "$tmp_nft" 2>>"$err_file"; then
			ret=1
		fi
	else
		ret=1
	fi

	if [ -s "$err_file" ]; then
		local line
		while IFS= read -r line; do
			if [ "$ret" -ne 0 ]; then
				log_msg error "nft-gen: $line"
			else
				log_msg debug "nft-gen: $line"
			fi
		done < "$err_file"
	fi
	rm -f "$err_file"

	if [ "$ret" -eq 0 ]; then
		mv -f "$tmp_nft" "$out_file"
		return 0
	fi
	rm -f "$tmp_nft"
	log_msg error "Failed to generate or validate nftables configuration"
	return 1
}

_wait_dns_ready() {
	local tries=0
	while [ "$tries" -lt 50 ]; do
		if [ -s /tmp/flowproxy/dns.ready ]; then
			local pid
			pid=$(cat /tmp/flowproxy/dns.ready 2>/dev/null || true)
			case "$pid" in
				''|*[!0-9]*) ;;
				*) kill -0 "$pid" 2>/dev/null && return 0 ;;
			esac
		fi
		usleep 100000 2>/dev/null || {
			sleep 1
			tries=$((tries + 9))
		}
		tries=$((tries + 1))
	done
	return 1
}

apply_nft_rules() {
	fp_policy_load || {
		log_msg error "Invalid pre-routing policy"
		return 1
	}
	mkdir -p /tmp/flowproxy

	local had_dns=0
	[ -s /tmp/flowproxy/dns.ready ] && had_dns=1

	if [ "$FP_DOMAIN_ACTIVE" = "1" ]; then
		fp_dns_config > /tmp/flowproxy/dns.next.conf
		if ! /usr/sbin/flowproxy-dns /tmp/flowproxy/dns.next.conf --check; then
			rm -f /tmp/flowproxy/dns.next.conf
			log_msg error "flowproxy-dns configuration validation failed"
			return 1
		fi
		# Stop DNS workers before final cache restore so newly cached IPs are included atomically.
		_exec_clean_fd /etc/init.d/flowproxy-dns stop >/dev/null 2>&1 || true
	else
		rm -f /tmp/flowproxy/dns.next.conf
		[ "$had_dns" = "0" ] || _exec_clean_fd /etc/init.d/flowproxy-dns stop >/dev/null 2>&1 || true
	fi

	local staged="/tmp/flowproxy/nft.staged.$$"
	if ! generate_nft_cache "$staged" || ! nft -f "$staged"; then
		rm -f "$staged" /tmp/flowproxy/dns.next.conf
		if [ "$had_dns" = "1" ] && [ -s /tmp/flowproxy/dns.conf ]; then
			_exec_clean_fd /etc/init.d/flowproxy-dns start >/dev/null 2>&1 || true
		fi
		log_msg error "Atomic nftables rule application failed; existing rules retained"
		return 1
	fi
	mv -f "$staged" "$NFT_CONF"

	if [ "$FP_DOMAIN_ACTIVE" = "1" ]; then
		mv -f /tmp/flowproxy/dns.next.conf /tmp/flowproxy/dns.conf
		if ! _exec_clean_fd /etc/init.d/flowproxy-dns start >/dev/null 2>&1 || ! _wait_dns_ready; then
			log_msg error "DNS bridge helper did not become ready"
			return 1
		fi
	fi

	return 0
}

restore_nft_rules() {
	fp_policy_load || return 1
	if [ "$FP_DOMAIN_ACTIVE" != "1" ] && [ -s "$NFT_CONF" ]; then
		log_msg info "Restoring nftables rules from cached $NFT_CONF"
		if nft -c -f "$NFT_CONF" >/dev/null 2>&1 && nft -f "$NFT_CONF" >/dev/null 2>&1; then
			return 0
		fi
		log_msg warn "Cached nftables config invalid, regenerating..."
	fi
	apply_nft_rules
}

add_route() {
	local proxy_server_ip_addr interface traffic_mark routing_table rule_priority
	proxy_server_ip_addr=$(uci -q get "$UCI_CONFIG.global.proxy_server_ip_addr" || true)
	interface=$(resolve_proxy_iface "" "$proxy_server_ip_addr")
	traffic_mark=$(uci -q get "$UCI_CONFIG.global.traffic_mark" || true); traffic_mark="${traffic_mark:-0x666}"
	routing_table=$(uci -q get "$UCI_CONFIG.global.routing_table" || true); routing_table="${routing_table:-888}"
	rule_priority=$(uci -q get "$UCI_CONFIG.global.rule_priority" || true); rule_priority="${rule_priority:-10000}"

	delete_route "quiet"

	log_msg info "Setting up routing table $routing_table and rule for mark $traffic_mark (priority $rule_priority, dev $interface)..."

	while ip rule del fwmark "$traffic_mark" lookup "$routing_table" 2>/dev/null; do :; done
	ip route flush table "$routing_table" 2>/dev/null || true

	local err
	if ! err=$(ip route add default via "$proxy_server_ip_addr" dev "$interface" table "$routing_table" 2>&1); then
		if ip link show dev "$interface" >/dev/null 2>&1 &&
		   err=$(ip route add default via "$proxy_server_ip_addr" dev "$interface" table "$routing_table" onlink 2>&1); then
			log_msg warn "Added route with onlink flag while $interface subnet is settling"
		else
			rm -f "$MARK_FILE"
			log_msg error "Failed to add default route via $proxy_server_ip_addr dev $interface: $err"
			return 1
		fi
	fi

	echo "$traffic_mark:$routing_table:$rule_priority" > "$MARK_FILE"
	if err=$(ip rule add fwmark "$traffic_mark" lookup "$routing_table" priority "$rule_priority" 2>&1); then
		log_msg info "Route active: via $proxy_server_ip_addr dev $interface table $routing_table mark $traffic_mark priority $rule_priority"
		return 0
	fi

	log_msg error "Failed to add ip rule: $err"
	delete_route "quiet"
	rm -f "$MARK_FILE"
	return 1
}

delete_route() {
	local quiet="${1:-}"
	local old_mark="" old_table="" old_prio=""

	if [ -f "$MARK_FILE" ]; then
		local saved_val
		saved_val=$(cat "$MARK_FILE" 2>/dev/null || true)
		old_mark=$(echo "$saved_val" | cut -d':' -f1)
		old_table=$(echo "$saved_val" | cut -d':' -f2)
		old_prio=$(echo "$saved_val" | cut -d':' -f3)
		[ "$quiet" != "quiet" ] && rm -f "$MARK_FILE"
	fi

	local curr_mark curr_table curr_prio
	curr_mark=$(uci -q get "$UCI_CONFIG.global.traffic_mark" || true); curr_mark="${curr_mark:-0x666}"
	curr_table=$(uci -q get "$UCI_CONFIG.global.routing_table" || true); curr_table="${curr_table:-888}"
	curr_prio=$(uci -q get "$UCI_CONFIG.global.rule_priority" || true); curr_prio="${curr_prio:-10000}"

	[ "$quiet" != "quiet" ] && log_msg info "Cleaning up FlowProxy policy routes..."

	_safe_del_rule() {
		local m="$1" t="$2" p="$3"
		[ -z "$m" ] || [ -z "$t" ] && return
		[ -n "$p" ] && while ip rule del fwmark "$m" lookup "$t" priority "$p" 2>/dev/null; do :; done
		while ip rule del fwmark "$m" lookup "$t" 2>/dev/null; do :; done
		ip route flush table "$t" 2>/dev/null || true
	}

	_safe_del_rule "$old_mark" "$old_table" "$old_prio"
	if [ "$old_mark" != "$curr_mark" ] || [ "$old_table" != "$curr_table" ] || [ "$old_prio" != "$curr_prio" ]; then
		_safe_del_rule "$curr_mark" "$curr_table" "$curr_prio"
	fi
}

delete_nft() {
	nft delete table inet flowproxy 2>/dev/null || true
	log_msg info "Removed nftables table 'flowproxy'"
}

_norm_server_list() {
	local raw="${1:-}"
	local out="" s
	for s in $(echo "$raw" | tr ',' ' '); do
		[ -n "$s" ] && out="${out:+$out }$s"
	done
	echo "$out"
}

# Verify whether a local loopback port has an actual live DNS listener (never flowproxy-dns/dnsmasq/mDNS).
_is_local_port_listening() {
	local port="$1"
	case "$port" in ''|*[!0-9]*) return 1 ;; esac
	[ "$port" -ge 1 ] && [ "$port" -le 65535 ] || return 1

	# FlowProxy's own bridge port (5533) and dnsmasq's own port are never valid upstream targets
	[ "$port" -eq 5533 ] && return 1
	local dnsmasq_port
	dnsmasq_port=$(uci -q get dhcp.@dnsmasq[0].port || true)
	dnsmasq_port="${dnsmasq_port:-53}"
	[ "$port" -eq "$dnsmasq_port" ] && return 1

	# Port 5353 is mDNS; reject if only mDNS daemons are running without a local DNS resolver
	if [ "$port" -eq 5353 ]; then
		if pidof umdns avahi-daemon mdnsd >/dev/null 2>&1 &&
		   ! pidof smartdns mosdns AdGuardHome chinadns-ng dnsproxy dnscrypt-proxy unbound https-dns-proxy sing-box xray clash mihomo >/dev/null 2>&1; then
			return 1
		fi
	fi

	# Unit/mock hook for offline shell testing
	if [ -n "${FP_MOCK_LISTEN_PORTS:-}" ]; then
		case " $FP_MOCK_LISTEN_PORTS " in *" $port "*) return 0 ;; *) return 1 ;; esac
	fi

	local hex_port f
	hex_port=$(printf '%04X' "$port")

	for f in /proc/net/udp /proc/net/udp6; do
		[ -r "$f" ] || continue
		if awk -v hp="$hex_port" '
			FNR > 1 {
				split($2, a, ":")
				if (toupper(a[2]) == hp) { found = 1; exit 0 }
			}
			END { exit(found ? 0 : 1) }
		' "$f" 2>/dev/null; then
			return 0
		fi
	done

	for f in /proc/net/tcp /proc/net/tcp6; do
		[ -r "$f" ] || continue
		if awk -v hp="$hex_port" '
			FNR > 1 && toupper($4) == "0A" {
				split($2, a, ":")
				if (toupper(a[2]) == hp) { found = 1; exit 0 }
			}
			END { exit(found ? 0 : 1) }
		' "$f" 2>/dev/null; then
			return 0
		fi
	done

	return 1
}

# Strip FlowProxy's own bridge (127.0.0.1#5533), dead loopback stubs (e.g. 127.0.0.1#5353 with no listener),
# and optionally FlowProxy's own proxy_server_ip_addr target when recovering from an unbacked-up state.
# Sets global FP_CLEAN_SERVERS, FP_DROPPED_SERVERS, FP_HAS_GLOBAL_SERVER.
_sanitize_dns_servers() {
	local raw="${1:-}"
	local strip_proxy="${2:-0}"
	local proxy_ip proxy_port
	proxy_ip=$(uci -q get "$UCI_CONFIG.global.proxy_server_ip_addr" || true)
	proxy_port=$(uci -q get "$UCI_CONFIG.global.proxy_server_dns_port" || true); proxy_port="${proxy_port:-53}"

	FP_CLEAN_SERVERS=""
	FP_DROPPED_SERVERS=0
	FP_HAS_GLOBAL_SERVER=0

	local s target host port is_scoped
	for s in $(echo "$raw" | tr ',' ' '); do
		[ -n "$s" ] || continue
		is_scoped=0
		target="$s"
		case "$s" in
			/*/*)
				is_scoped=1
				target="${s##*/}"
				if [ -z "$target" ] || [ "$target" = "#" ]; then
					FP_CLEAN_SERVERS="${FP_CLEAN_SERVERS:+$FP_CLEAN_SERVERS }$s"
					continue
				fi
				;;
		esac

		host="$target"
		port="53"
		case "$target" in
			*#*)
				host="${target%%#*}"
				port="${target#*#}"
				;;
			[0-9]*.[0-9]*.[0-9]*.[0-9]*:[0-9]*)
				host="${target%%:*}"
				port="${target#*:}"
				[ "$is_scoped" = "0" ] && s="${host}#${port}"
				;;
		esac

		# 1. Always strip FlowProxy's own local DNS bridge
		if { [ "$host" = "127.0.0.1" ] || [ "$host" = "::1" ]; } && [ "$port" = "5533" ]; then
			FP_DROPPED_SERVERS=1
			continue
		fi

		# 2. Strip dead/unbound loopback ports (e.g. stale 127.0.0.1#5353 with no listener)
		case "$host" in
			127.*|::1|0.0.0.0)
				if ! _is_local_port_listening "$port"; then
					FP_DROPPED_SERVERS=1
					continue
				fi
				;;
		esac

		# 3. Strip FlowProxy's own sidecar DNS target when sanitizing unbacked-up hijack state
		if [ "$strip_proxy" = "1" ] && [ -n "$proxy_ip" ] && [ "$host" = "$proxy_ip" ]; then
			if [ "$port" = "$proxy_port" ] || [ "$port" = "53" ] || [ "$port" = "5353" ]; then
				FP_DROPPED_SERVERS=1
				continue
			fi
		fi

		FP_CLEAN_SERVERS="${FP_CLEAN_SERVERS:+$FP_CLEAN_SERVERS }$s"
		[ "$is_scoped" = "0" ] && FP_HAS_GLOBAL_SERVER=1
	done
}

_write_dns_backup_state() {
	local noresolv="${1:-}"
	local dns_redirect="${2:-}"
	local servers_csv="${3:-}"
	mkdir -p "$(dirname "$DNS_BACKUP_FILE")"
	{
		printf 'noresolv=%s\n' "$noresolv"
		printf 'dns_redirect=%s\n' "$dns_redirect"
		printf 'servers=%s\n' "$servers_csv"
	} > "${DNS_BACKUP_FILE}.tmp" || return 1
	mv -f "${DNS_BACKUP_FILE}.tmp" "$DNS_BACKUP_FILE"
}

_migrate_legacy_dns_backup() {
	if [ ! -f "$DNS_BACKUP_FILE" ] && uci -q get "$UCI_CONFIG.dns_backup" >/dev/null; then
		local noresolv dns_redirect servers servers_csv
		noresolv=$(uci -q get "$UCI_CONFIG.dns_backup.noresolv" || true)
		dns_redirect=$(uci -q get "$UCI_CONFIG.dns_backup.dns_redirect" || true)
		servers=$(uci -q get "$UCI_CONFIG.dns_backup.servers" || true)

		_sanitize_dns_servers "$servers" "1"
		if [ "$noresolv" = "1" ] && [ "$FP_HAS_GLOBAL_SERVER" = "0" ] &&
		   [ -z "$(uci -q get dhcp.@dnsmasq[0].serversfile || true)" ]; then
			log_msg warn "Sanitized poisoned legacy dns_backup ($servers); resetting backup to default WAN DNS"
			noresolv=""
			dns_redirect="1"
			FP_CLEAN_SERVERS=""
		fi
		servers_csv=$(echo "$FP_CLEAN_SERVERS" | tr ' ' ',')
		_write_dns_backup_state "$noresolv" "$dns_redirect" "$servers_csv" || true
		uci -q delete "$UCI_CONFIG.dns_backup" || true
		uci commit "$UCI_CONFIG" 2>/dev/null || true
	fi
}

_has_dns_backup() {
	_migrate_legacy_dns_backup
	[ -f "$DNS_BACKUP_FILE" ]
}

_read_dns_backup_field() {
	local key="$1"
	[ -f "$DNS_BACKUP_FILE" ] || return 0
	sed -n "s/^${key}=//p" "$DNS_BACKUP_FILE" | head -n 1
}

_backup_dns_if_needed() {
	_migrate_legacy_dns_backup
	if [ ! -f "$DNS_BACKUP_FILE" ]; then
		local old_noresolv old_dns_redirect old_servers servers_csv
		old_noresolv=$(uci -q get dhcp.@dnsmasq[0].noresolv || true)
		old_dns_redirect=$(uci -q get dhcp.@dnsmasq[0].dns_redirect || true)
		old_servers=$({ uci -q get dhcp.@dnsmasq[0].server || true; } | tr '\n ' ',,' | sed 's/,,*/,/g; s/^,//; s/,$//')

		_sanitize_dns_servers "$old_servers" "1"
		if [ "$FP_DROPPED_SERVERS" = "1" ] && [ "$FP_HAS_GLOBAL_SERVER" = "0" ] &&
		   [ -z "$(uci -q get dhcp.@dnsmasq[0].serversfile || true)" ]; then
			log_msg warn "Detected stale/hijacked DNS ($old_servers) before backup; using clean WAN DNS baseline"
			old_noresolv=""
			if [ -z "$old_dns_redirect" ] || [ "$old_dns_redirect" = "0" ]; then
				old_dns_redirect="1"
			fi
		elif [ "$old_noresolv" = "1" ] && [ "$FP_HAS_GLOBAL_SERVER" = "0" ] &&
		     [ -z "$(uci -q get dhcp.@dnsmasq[0].serversfile || true)" ]; then
			log_msg warn "Detected orphaned noresolv=1 with no upstream server before backup; using clean WAN DNS baseline"
			old_noresolv=""
			if [ -z "$old_dns_redirect" ] || [ "$old_dns_redirect" = "0" ]; then
				old_dns_redirect="1"
			fi
		fi

		servers_csv=$(echo "$FP_CLEAN_SERVERS" | tr ' ' ',')
		log_msg debug "Backing up DNS: noresolv=${old_noresolv:-unset}, redirect=${old_dns_redirect:-unset}, servers=${servers_csv:-empty}"
		_write_dns_backup_state "$old_noresolv" "$old_dns_redirect" "$servers_csv" || return 1
	fi
	return 0
}

_apply_dnsmasq_config() {
	local target_noresolv="${1:-}"
	local target_redirect="${2:-}"
	local target_servers_norm="${3:-}"
	local delete_redirect_if_empty="${4:-0}"
	local delete_noresolv_if_empty="${5:-0}"

	local cur_noresolv cur_redirect cur_servers
	cur_noresolv=$(uci -q get dhcp.@dnsmasq[0].noresolv || true)
	cur_redirect=$(uci -q get dhcp.@dnsmasq[0].dns_redirect || true)
	cur_servers=$(_norm_server_list "$(uci -q get dhcp.@dnsmasq[0].server || true)")

	local noresolv_match=0
	if [ "$delete_noresolv_if_empty" = "1" ] && [ -z "$target_noresolv" ]; then
		[ -z "$cur_noresolv" ] && noresolv_match=1
	else
		[ "$cur_noresolv" = "$target_noresolv" ] && noresolv_match=1
	fi

	local redirect_match=0
	if [ "$delete_redirect_if_empty" = "1" ] && [ -z "$target_redirect" ]; then
		[ -z "$cur_redirect" ] && redirect_match=1
	else
		[ "$cur_redirect" = "$target_redirect" ] && redirect_match=1
	fi

	if [ "$noresolv_match" = "1" ] && [ "$redirect_match" = "1" ] && [ "$cur_servers" = "$target_servers_norm" ]; then
		log_msg debug "DNS configuration already matches target, skipping dnsmasq restart"
		return 0
	fi

	if [ -n "$target_noresolv" ]; then
		uci set dhcp.@dnsmasq[0].noresolv="$target_noresolv"
	elif [ "$delete_noresolv_if_empty" = "1" ]; then
		uci -q delete dhcp.@dnsmasq[0].noresolv || true
	else
		uci set dhcp.@dnsmasq[0].noresolv="0"
	fi

	if [ -n "$target_redirect" ]; then
		uci set dhcp.@dnsmasq[0].dns_redirect="$target_redirect"
	elif [ "$delete_redirect_if_empty" = "1" ]; then
		uci -q delete dhcp.@dnsmasq[0].dns_redirect || true
	fi

	uci -q delete dhcp.@dnsmasq[0].server || true
	if [ -n "$target_servers_norm" ]; then
		local s
		for s in $target_servers_norm; do
			[ -n "$s" ] && uci add_list dhcp.@dnsmasq[0].server="$s"
		done
	fi

	uci commit dhcp || return 1
	_exec_clean_fd /etc/init.d/dnsmasq restart >/dev/null 2>&1
}

setup_dns() {
	local enabled dns_proxy_enabled proxy_server_dns_port proxy_server_ip_addr
	enabled=$(uci -q get "$UCI_CONFIG.global.enabled" || true)
	if [ "${enabled:-0}" != "1" ]; then
		cleanup_dns
		return $?
	fi

	fp_policy_load || return 1
	dns_proxy_enabled=$(uci -q get "$UCI_CONFIG.global.dns_proxy_enabled" || true)
	proxy_server_dns_port=$(uci -q get "$UCI_CONFIG.global.proxy_server_dns_port" || true); proxy_server_dns_port="${proxy_server_dns_port:-53}"
	proxy_server_ip_addr=$(uci -q get "$UCI_CONFIG.global.proxy_server_ip_addr" || true)

	if [ "${dns_proxy_enabled:-0}" != "1" ] && [ "$FP_DOMAIN_ACTIVE" != "1" ]; then
		cleanup_dns
		return $?
	fi

	[ -z "$proxy_server_ip_addr" ] && { log_msg error "proxy_server_ip_addr not configured, cannot setup DNS"; return 1; }

	local dns_target="${proxy_server_ip_addr}#${proxy_server_dns_port}"
	[ "$FP_DOMAIN_ACTIVE" = "1" ] && dns_target="127.0.0.1#5533"

	log_msg info "Setting DNS upstream to $dns_target"
	_backup_dns_if_needed || return 1
	_apply_dnsmasq_config "1" "0" "$dns_target" "0" "0"
}

restore_dnsmasq_from_backup() {
	if _has_dns_backup; then
		log_msg info "Restoring original DNS configuration to dnsmasq..."
		local noresolv dns_redirect servers
		noresolv=$(_read_dns_backup_field "noresolv")
		dns_redirect=$(_read_dns_backup_field "dns_redirect")
		servers=$(_read_dns_backup_field "servers")

		# Re-validate backed-up servers so a previously poisoned backup (e.g. dead 127.0.0.1#5353 / #5533) heals automatically
		_sanitize_dns_servers "$servers" "0"
		if [ "$FP_HAS_GLOBAL_SERVER" = "0" ] && [ -z "$(uci -q get dhcp.@dnsmasq[0].serversfile || true)" ]; then
			if [ "$FP_DROPPED_SERVERS" = "1" ] || [ "$noresolv" = "1" ]; then
				log_msg warn "Backed-up DNS had dead/missing upstream (${servers:-none}); restoring clean WAN DNS defaults"
				noresolv=""
				if [ -z "$dns_redirect" ] || [ "$dns_redirect" = "0" ]; then
					dns_redirect="1"
				fi
			fi
		fi

		log_msg debug "Restoring DNS values: noresolv=${noresolv:-unset}, redirect=${dns_redirect:-unset}, servers=${FP_CLEAN_SERVERS:-empty}"
		_apply_dnsmasq_config "$noresolv" "$dns_redirect" "$FP_CLEAN_SERVERS" "1" "1" || return 1
	fi
	return 0
}

cleanup_dns() {
	if _has_dns_backup; then
		restore_dnsmasq_from_backup || return 1
		rm -f "$DNS_BACKUP_FILE"
	else
		# Self-heal if backup file was lost (e.g. sysupgrade/crash) while dhcp.@dnsmasq[0] still holds FlowProxy or dead loopback DNS
		local cur_noresolv cur_redirect cur_servers
		cur_noresolv=$(uci -q get dhcp.@dnsmasq[0].noresolv || true)
		cur_redirect=$(uci -q get dhcp.@dnsmasq[0].dns_redirect || true)
		cur_servers=$(_norm_server_list "$(uci -q get dhcp.@dnsmasq[0].server || true)")

		_sanitize_dns_servers "$cur_servers" "1"
		if [ "$FP_DROPPED_SERVERS" = "1" ] ||
		   { [ "$cur_noresolv" = "1" ] && [ "$FP_HAS_GLOBAL_SERVER" = "0" ] && [ -z "$(uci -q get dhcp.@dnsmasq[0].serversfile || true)" ]; }; then
			local target_noresolv="$cur_noresolv"
			local target_redirect="$cur_redirect"
			if [ "$FP_HAS_GLOBAL_SERVER" = "0" ] && [ -z "$(uci -q get dhcp.@dnsmasq[0].serversfile || true)" ]; then
				target_noresolv=""
				if [ -z "$target_redirect" ] || [ "$target_redirect" = "0" ]; then
					target_redirect="1"
				fi
			fi
			log_msg warn "Healing residual hijacked/dead DNS in dnsmasq (was: noresolv=${cur_noresolv:-unset}, servers=${cur_servers:-empty})"
			_apply_dnsmasq_config "$target_noresolv" "$target_redirect" "$FP_CLEAN_SERVERS" "1" "1" || return 1
		fi
	fi

	if uci -q get "$UCI_CONFIG.dns_backup" >/dev/null; then
		uci -q delete "$UCI_CONFIG.dns_backup" || true
		uci commit "$UCI_CONFIG" 2>/dev/null || true
	fi
	return 0
}

do_degrade() {
	local reason="${1:-device}"
	local proxy_ip
	proxy_ip=$(uci -q get "$UCI_CONFIG.global.proxy_server_ip_addr" || true)
	log_msg warn "Health check ($reason) failed for ${proxy_ip:-unknown}; hot-degrading FlowProxy to direct mode..."
	mkdir -p /tmp/flowproxy
	printf '%s\n' "$reason" > "$PAUSE_REASON_FILE"
	touch "$DEGRADED_FILE"
	_exec_clean_fd /etc/init.d/flowproxy-dns stop >/dev/null 2>&1 || true
	delete_route "quiet"
	delete_nft
	restore_dnsmasq_from_backup || true
	log_msg warn "FlowProxy hot-degraded to direct mode (monitoring remains active)"
	return 0
}

do_recover() {
	local proxy_ip
	proxy_ip=$(uci -q get "$UCI_CONFIG.global.proxy_server_ip_addr" || true)
	log_msg info "Health checks recovered for ${proxy_ip:-unknown}; restoring FlowProxy..."
	restore_nft_rules || return 1
	if ! add_route; then
		_exec_clean_fd /etc/init.d/flowproxy-dns stop >/dev/null 2>&1 || true
		delete_nft
		return 1
	fi
	if ! setup_dns; then
		restore_dnsmasq_from_backup || true
		_exec_clean_fd /etc/init.d/flowproxy-dns stop >/dev/null 2>&1 || true
		delete_route "quiet"
		delete_nft
		return 1
	fi
	rm -f "$DEGRADED_FILE" "$PAUSE_REASON_FILE"
	log_msg info "FlowProxy hot-recovered to active diversion mode"
	return 0
}
