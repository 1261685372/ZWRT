#!/bin/sh
# Unified updater for Apple/Microsoft service IP sets and file-backed nftables sets (chnroute.txt, etc.)

set -eu
umask 022

. /usr/share/flowproxy/common.sh
. /usr/share/flowproxy/service_ips.sh

SERVICE_CACHE="/etc/flowproxy/service-ips"
LIST_STATUS_DIR="/etc/flowproxy/list-status"
RUNTIME="/tmp/flowproxy/ip-updater"

service_enabled() {
	[ "$(uci -q get "flowproxy.global.${1}_ip_direct_enabled")" = "1" ]
}

write_service_status() {
	local vendor="$1" result="$2" previous=0
	mkdir -p "$SERVICE_CACHE"
	if [ -s "$SERVICE_CACHE/$vendor.json" ]; then
		previous=$(jsonfilter -i "$SERVICE_CACHE/$vendor.json" -e '@.last_success' 2>/dev/null || echo 0)
	fi
	[ "$result" != "ok" ] || previous=$(date +%s)
	printf '{"last_success":%s,"last_attempt":%s,"result":"%s"}\n' \
		"${previous:-0}" "$(date +%s)" "$result" > "$SERVICE_CACHE/$vendor.json.next"
	mv -f "$SERVICE_CACHE/$vendor.json.next" "$SERVICE_CACHE/$vendor.json"
}

file_mtime_epoch() {
	local path="$1"
	[ -f "$path" ] || { echo 0; return; }
	local ts=""
	ts=$(date -r "$path" +%s 2>/dev/null || stat -c %Y "$path" 2>/dev/null || echo 0)
	case "$ts" in ''|*[!0-9]*) ts=0 ;; esac
	echo "$ts"
}

write_list_status() {
	local section="$1" result="$2" count="${3:-0}" file_path="${4:-}"
	mkdir -p "$LIST_STATUS_DIR"
	local status_file="$LIST_STATUS_DIR/$section.json"
	local previous=0
	if [ -s "$status_file" ]; then
		previous=$(jsonfilter -i "$status_file" -e '@.last_success' 2>/dev/null || echo 0)
	fi
	if [ "${previous:-0}" -eq 0 ] && [ -n "$file_path" ] && [ -f "$file_path" ]; then
		previous=$(file_mtime_epoch "$file_path")
	fi
	if [ "$result" = "ok" ]; then
		previous=$(date +%s)
	elif [ "${count:-0}" -eq 0 ] && [ -n "$file_path" ] && [ -f "$file_path" ]; then
		count=$(wc -l < "$file_path" 2>/dev/null | tr -d ' ' || echo 0)
	fi
	printf '{"last_success":%s,"last_attempt":%s,"count":%s,"result":"%s"}\n' \
		"${previous:-0}" "$(date +%s)" "${count:-0}" "$result" > "${status_file}.next"
	mv -f "${status_file}.next" "$status_file"
}

download_https_strict() {
	curl --noproxy '*' --proto '=https' --tlsv1.2 --location --max-redirs 3 \
		--fail --silent --show-error --connect-timeout 8 --max-time 40 \
		--max-filesize 2097152 "$@"
}

download_list_url() {
	local url="$1" out="$2"
	case "$url" in
		http://*|https://*) ;;
		*) return 1 ;;
	esac
	if command -v curl >/dev/null 2>&1; then
		curl --noproxy '*' --proto '=http,https' --location --max-redirs 4 \
			--fail --silent --show-error --connect-timeout 10 --max-time 60 \
			--max-filesize 8388608 "$url" -o "$out"
	else
		wget -q -O "$out" "$url" --timeout=30 --no-check-certificate
	fi
}

fetch_service_vendor() {
	local vendor="$1" work="$2" id
	case "$vendor" in
		apple)
			download_https_strict -H 'Accept: application/vnd.github.raw+json' \
				'https://api.github.com/repos/blackmatrix7/ios_rule_script/contents/rule/Clash/Apple/Apple.list' \
				-o "$work/raw" || return 1
			awk -F, '$1 == "IP-CIDR" { print $2 }' "$work/raw" > "$work/input"
			# Must retain Apple's canonical 17.0.0.0/8 block.
			grep -qx '17.0.0.0/8' "$work/input" || return 1
			;;
		microsoft)
			id=$(cat /proc/sys/kernel/random/uuid)
			: > "$work/input"
			local instance
			for instance in worldwide China; do
				download_https_strict "https://endpoints.office.com/endpoints/$instance?clientrequestid=$id" \
					-o "$work/$instance.json" || return 1
				jsonfilter -i "$work/$instance.json" -e '@[*].ips[*]' > "$work/ips" || return 1
				awk 'index($0, ":") == 0 { if (index($0, "/") == 0) print $0 "/32"; else print }' \
					"$work/ips" >> "$work/input"
			done
			;;
		*)
			return 1
			;;
	esac
	fp_service_validate "$work/input" > "$work/validated" || return 1
	LC_ALL=C sort -u "$work/validated" > "$work/next.cidr"
	awk '
		BEGIN { print "table inet fp_service_validate {\n\tset addresses {\n\t\ttype ipv4_addr\n\t\tflags interval\n\t\tauto-merge\n\t\telements = {" }
		NF { printf "%s%s", n++ ? ", " : "\t\t\t", $0 }
		END { print "\n\t\t}\n\t}\n}" }
	' "$work/next.cidr" > "$work/check.nft"
	nft -c -f "$work/check.nft" >/dev/null 2>&1 || return 1
}

publish_service_vendor() {
	local vendor="$1" work="$2" set="fp_${1}_service_v4"
	mkdir -p "$SERVICE_CACHE"
	if ! acquire_lock 15; then
		return 1
	fi
	local rc=0
	if service_enabled "$vendor" && [ -f "$STATE_FILE" ] && [ ! -f "$DEGRADED_FILE" ] &&
	   nft list set inet flowproxy "$set" >/dev/null 2>&1; then
		{
			printf 'flush set inet flowproxy %s\nadd element inet flowproxy %s { ' "$set" "$set"
			awk 'NF { printf "%s%s", n++ ? ", " : "", $0 }' "$work/next.cidr"
			printf ' }\n'
		} > "$work/apply.nft"
		if ! nft -c -f "$work/apply.nft" >/dev/null 2>&1 || ! nft -f "$work/apply.nft" >/dev/null 2>&1; then
			rc=1
		fi
	fi
	if [ "$rc" -eq 0 ]; then
		if ! cmp -s "$work/next.cidr" "$SERVICE_CACHE/$vendor.cidr" 2>/dev/null; then
			cp "$work/next.cidr" "$SERVICE_CACHE/$vendor.cidr.next"
			chmod 0644 "$SERVICE_CACHE/$vendor.cidr.next"
			mv -f "$SERVICE_CACHE/$vendor.cidr.next" "$SERVICE_CACHE/$vendor.cidr"
		fi
		[ ! -f "$NFT_CONF" ] || generate_nft_cache "$NFT_CONF" >/dev/null 2>&1 || true
	fi
	release_lock
	return "$rc"
}

validate_and_prepare_nftset_file() {
	local raw_file="$1" set_type="$2" min_entries="$3" out_file="$4" check_nft="$5"
	[ -s "$raw_file" ] || return 1

	if ! tr -d '\r' < "$raw_file" | LC_ALL=C awk -v stype="$set_type" '
		function valid_v4_cidr(tok,   p, n, ip, plen, o, m, i) {
			n = split(tok, p, "/")
			if (n > 2) return 0
			ip = p[1]
			if (n == 2) {
				if (p[2] !~ /^[0-9]+$/) return 0
				plen = p[2] + 0
				if (plen < 0 || plen > 32) return 0
			}
			m = split(ip, o, ".")
			if (m != 4) return 0
			for (i = 1; i <= 4; i++) {
				if (o[i] !~ /^[0-9]+$/) return 0
				if (o[i] + 0 > 255) return 0
			}
			return 1
		}
		function valid_v4_range(tok,   r, k) {
			k = split(tok, r, "-")
			if (k == 1) return valid_v4_cidr(tok)
			if (k == 2) return valid_v4_cidr(r[1]) && valid_v4_cidr(r[2]) && index(r[1], "/") == 0 && index(r[2], "/") == 0
			return 0
		}
		function valid_port(tok,   r, k, lo, hi) {
			k = split(tok, r, "-")
			if (k == 1) {
				if (tok !~ /^[0-9]+$/) return 0
				lo = tok + 0
				return (lo >= 1 && lo <= 65535)
			}
			if (k == 2 && r[1] ~ /^[0-9]+$/ && r[2] ~ /^[0-9]+$/) {
				lo = r[1] + 0; hi = r[2] + 0
				return (lo >= 1 && hi <= 65535 && lo <= hi)
			}
			return 0
		}
		function valid_mac(tok) {
			return (tok ~ /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/)
		}
		{
			sub(/#.*/, "")
			gsub(/^[ \t]+|[ \t]+$/, "")
			if ($0 == "") next
			gsub(/[,;\t]+/, " ")
			for (f = 1; f <= NF; f++) {
				tok = $f
				ok = 0
				if (stype == "ipv4_addr") ok = valid_v4_range(tok)
				else if (stype == "inet_service") ok = valid_port(tok)
				else if (stype == "ether_addr") ok = valid_mac(tok)
				if (!ok) exit 1
				print tok
				count++
			}
		}
		END {
			if (count < 1) exit 1
		}
	' > "${out_file}.unsorted"; then
		rm -f "${out_file}.unsorted"
		return 1
	fi

	LC_ALL=C sort -u "${out_file}.unsorted" > "$out_file"
	rm -f "${out_file}.unsorted"

	local line_cnt
	line_cnt=$(wc -l < "$out_file" | tr -d ' ')
	if [ "${line_cnt:-0}" -lt "$min_entries" ]; then
		return 1
	fi

	local flags_block=""
	case "$set_type" in
		ipv4_addr|inet_service)
			flags_block=$(printf '\t\tflags interval\n\t\tauto-merge\n')
			;;
		ether_addr)
			if grep -q '-' "$out_file"; then
				flags_block=$(printf '\t\tflags interval\n')
			fi
			;;
	esac

	{
		printf 'table inet fp_list_validate {\n\tset entries {\n\t\ttype %s\n' "$set_type"
		[ -z "$flags_block" ] || printf '%s\n' "$flags_block"
		printf '\t\telements = {\n'
		awk 'NF { printf "%s%s", n++ ? ", " : "\t\t\t", $0; if (n % 8 == 0) printf "\n\t\t\t" }' "$out_file"
		printf '\n\t\t}\n\t}\n}\n'
	} > "$check_nft"

	nft -c -f "$check_nft" >/dev/null 2>&1 || return 1
	return 0
}

publish_nftset_file() {
	local section="$1" set_type="$2" target_path="$3" work="$4"
	mkdir -p "$(dirname "$target_path")"

	local staged_file="${target_path}.tmp.$$"
	cp "$work/next.list" "$staged_file" || { rm -f "$staged_file"; return 1; }
	chmod 0644 "$staged_file" 2>/dev/null || true
	mv -f "$staged_file" "$target_path" || { rm -f "$staged_file"; return 1; }

	if ! acquire_lock 15; then
		log_msg warn "List $section updated on disk ($target_path), but lock busy; nftables will sync on next reload"
		return 0
	fi

	local rc=0
	local sec_enabled
	sec_enabled=$(uci -q get "flowproxy.$section.enabled"); sec_enabled="${sec_enabled:-1}"

	if [ "$sec_enabled" != "0" ] && [ -f "$STATE_FILE" ] && [ ! -f "$DEGRADED_FILE" ] &&
	   nft list set inet flowproxy "$section" >/dev/null 2>&1; then
		# Merge any inline UCI elements configured on this section so none are lost during hot reload.
		local merged_elems="" e
		if [ "$section" = "private_dst_ip_v4" ]; then
			local auto_gen
			auto_gen=$(uci -q get "flowproxy.$section.auto_generate")
			if [ "$auto_gen" = "1" ] || [ -z "$auto_gen" ]; then
				merged_elems="10.0.0.0/8, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16"
			fi
		fi
		for e in $(uci -q get "flowproxy.$section.elements"); do
			[ -n "$merged_elems" ] && merged_elems="${merged_elems}, "
			merged_elems="${merged_elems}${e}"
		done

		{
			printf 'flush set inet flowproxy %s\nadd element inet flowproxy %s { ' "$section" "$section"
			if [ -n "$merged_elems" ]; then
				printf '%s, ' "$merged_elems"
			fi
			awk 'NF { printf "%s%s", n++ ? ", " : "", $0 }' "$work/next.list"
			printf ' }\n'
		} > "$work/apply.nft"

		if ! nft -c -f "$work/apply.nft" >/dev/null 2>&1 || ! nft -f "$work/apply.nft" >/dev/null 2>&1; then
			log_msg warn "Hot reload of set @$section failed; attempting full atomic table refresh..."
			apply_nft_rules || rc=1
		fi
	fi

	if [ "$rc" -eq 0 ] && [ -f "$NFT_CONF" ]; then
		generate_nft_cache "$NFT_CONF" >/dev/null 2>&1 || true
	fi

	release_lock
	return "$rc"
}

update_single_nftset() {
	local section="$1"
	local mode="${2:-force}"
	local override_url="${3:-}"
	local override_path="${4:-}"

	local sec_type enabled auto_upd interval url file_path
	sec_type=$(uci -q get "flowproxy.$section.type"); sec_type="${sec_type:-ipv4_addr}"
	enabled=$(uci -q get "flowproxy.$section.enabled"); enabled="${enabled:-1}"
	auto_upd=$(uci -q get "flowproxy.$section.auto_update")
	[ "$section" = "chnroute_dst_ip_v4" ] && auto_upd="${auto_upd:-1}"
	interval=$(uci -q get "flowproxy.$section.update_interval"); interval="${interval:-168}"
	case "$interval" in ''|*[!0-9]*) interval=168 ;; esac
	[ "$interval" -lt 1 ] && interval=1
	[ "$interval" -gt 8760 ] && interval=8760

	url="${override_url:-$(uci -q get "flowproxy.$section.download_url" || true)}"
	file_path="${override_path:-$(uci -q get "flowproxy.$section.file_path" || true)}"
	[ "$section" = "chnroute_dst_ip_v4" ] && [ -z "$file_path" ] && file_path="/usr/share/flowproxy/chnroute.txt"

	[ -n "$url" ] && [ -n "$file_path" ] || return 1

	if [ "$mode" = "due" ]; then
		[ "$enabled" != "0" ] && [ "$auto_upd" = "1" ] || return 0
		local now last_ts status_file="$LIST_STATUS_DIR/$section.json"
		now=$(date +%s)
		last_ts=0
		if [ -s "$status_file" ]; then
			last_ts=$(jsonfilter -i "$status_file" -e '@.last_success' 2>/dev/null || echo 0)
		fi
		if [ "${last_ts:-0}" -eq 0 ] && [ -f "$file_path" ]; then
			last_ts=$(file_mtime_epoch "$file_path")
		fi
		if [ "$((now - ${last_ts:-0}))" -lt "$((interval * 3600))" ]; then
			return 0
		fi
	fi

	local min_entries=1
	[ "$section" = "chnroute_dst_ip_v4" ] && min_entries=500

	mkdir -p "$RUNTIME"
	local work
	work=$(mktemp -d "$RUNTIME/${section}.XXXXXX")

	if download_list_url "$url" "$work/raw" &&
	   validate_and_prepare_nftset_file "$work/raw" "$sec_type" "$min_entries" "$work/next.list" "$work/check.nft" &&
	   publish_nftset_file "$section" "$sec_type" "$file_path" "$work"; then
		local count
		count=$(wc -l < "$work/next.list" | tr -d ' ')
		write_list_status "$section" "ok" "$count" "$file_path"
		log_msg info "IP list @$section updated and reloaded atomically ($count entries)"
		logger -t flowproxy-updater "$section list verified and reloaded ($count entries)"
		LAST_UPDATED_COUNT="$count"
		rm -rf "$work"
		return 0
	fi

	write_list_status "$section" "failed" 0 "$file_path"
	log_msg warn "IP list @$section update failed from $url; keeping existing file $file_path"
	logger -t flowproxy-updater "$section update failed; keeping existing list"
	rm -rf "$work"
	return 1
}

run_service_ips_pass() {
	local mode="${1:-force}"
	local vendor work failed=0 last now
	mkdir -p "$SERVICE_CACHE" "$RUNTIME"
	for vendor in apple microsoft; do
		service_enabled "$vendor" || continue
		now=$(date +%s)
		if [ "$mode" = "due" ] && [ -s "$SERVICE_CACHE/$vendor.json" ]; then
			last=$(jsonfilter -i "$SERVICE_CACHE/$vendor.json" -e '@.last_success' 2>/dev/null || echo 0)
			[ "$((now - ${last:-0}))" -ge 86400 ] || continue
		fi
		work=$(mktemp -d "$RUNTIME/$vendor.XXXXXX")
		if fetch_service_vendor "$vendor" "$work" && publish_service_vendor "$vendor" "$work"; then
			write_service_status "$vendor" "ok"
			log_msg info "Service IP list ($vendor) verified and reloaded"
			logger -t flowproxy-updater "$vendor IPv4 list verified and applied"
		else
			write_service_status "$vendor" "failed"
			log_msg warn "Service IP list ($vendor) update failed; keeping last valid list"
			logger -t flowproxy-updater "$vendor update failed; keeping the last valid list"
			failed=1
		fi
		rm -rf "$work"
	done
	return "$failed"
}

run_file_sets_pass() {
	local mode="${1:-due}"
	local sections s failed=0
	sections=$(uci -q show flowproxy | sed -n 's/^flowproxy\.\([^.=]*\)=nftset$/\1/p')
	for s in $sections; do
		local url path enabled auto_upd
		enabled=$(uci -q get "flowproxy.$s.enabled" || true); enabled="${enabled:-1}"
		[ "$enabled" = "0" ] && continue
		url=$(uci -q get "flowproxy.$s.download_url" || true)
		path=$(uci -q get "flowproxy.$s.file_path" || true)
		[ -n "$url" ] && [ -n "$path" ] || continue
		if [ "$mode" = "due" ]; then
			auto_upd=$(uci -q get "flowproxy.$s.auto_update" || true)
			[ "$s" = "chnroute_dst_ip_v4" ] && auto_upd="${auto_upd:-1}"
			[ "$auto_upd" = "1" ] || continue
		fi
		update_single_nftset "$s" "$mode" "" "" || failed=1
	done
	return "$failed"
}

with_updater_lock() {
	mkdir -p /var/lock
	exec 9>/var/lock/flowproxy-service-ips.lock
	if [ "${1:-}" = "wait" ]; then
		flock -w 30 9 || return 1
	else
		flock -n 9 || return 0
	fi
	shift
	local rc=0
	"$@" || rc=$?
	flock -u 9 2>/dev/null || true
	exec 9>&- 2>/dev/null || true
	return "$rc"
}

LAST_UPDATED_COUNT=0

case "${1:---once}" in
	--once)
		with_updater_lock nowait run_service_ips_pass force
		;;
	--all)
		rc=0
		with_updater_lock nowait run_service_ips_pass force || rc=1
		with_updater_lock nowait run_file_sets_pass force || rc=1
		exit "$rc"
		;;
	--chnroute)
		target_sec="${2:-chnroute_dst_ip_v4}"
		if with_updater_lock wait update_single_nftset "$target_sec" force "${FP_OVERRIDE_URL:-}" "${FP_OVERRIDE_PATH:-}"; then
			printf '{"result":true,"count":%s,"last_success":%s}\n' "${LAST_UPDATED_COUNT:-0}" "$(date +%s)"
			exit 0
		else
			printf '{"result":false,"error":"Download or validation failed; existing list preserved"}\n'
			exit 1
		fi
		;;
	--watch)
		trap 'exit 0' TERM INT
		# Allow WAN PPPoE/DHCP and sysntpd clock sync to settle on cold boot.
		sleep 15 & wait $! || exit 0
		while :; do
			had_err=0
			with_updater_lock nowait run_service_ips_pass due || had_err=1
			with_updater_lock nowait run_file_sets_pass due || had_err=1
			if [ "$had_err" -eq 1 ]; then
				sleep 300 & wait $! || break
			else
				sleep 3600 & wait $! || break
			fi
		done
		;;
	*)
		echo "usage: update_service_ips.sh [--once|--all|--chnroute [section]|--watch]" >&2
		exit 2
		;;
esac
