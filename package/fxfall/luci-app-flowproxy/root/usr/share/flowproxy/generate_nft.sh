#!/bin/sh
# Generate nftables configuration for flowproxy

. /lib/functions.sh

[ -n "$UCI_CONFIG_DIR" ] && export UCI_CONFIG_DIR

CONFIG="flowproxy"
NFT_TABLE="flowproxy"
OUTPUT_FILE="${FLOWPROXY_OUTPUT_FILE:-/tmp/flowproxy/nft.conf}"

# Preview RPCs may run while the service is generating real rules.
if [ "$FLOWPROXY_PREVIEW" = "1" ]; then
	OUTPUT_FILE="/tmp/flowproxy/nft.preview.$$.conf"
fi

mkdir -p "$(dirname "$OUTPUT_FILE")"

. /usr/share/flowproxy/policy.sh
. /usr/share/flowproxy/service_ips.sh
fp_policy_load || exit 1

DNS_CONFIG=""
if [ "$FP_DOMAIN_ACTIVE" = "1" ]; then
	DNS_CONFIG="${FLOWPROXY_WORK_DIR:-/tmp/flowproxy}/dns.generate.$$.conf"
	mkdir -p "$(dirname "$DNS_CONFIG")"
	fp_dns_config > "$DNS_CONFIG"
	/usr/sbin/flowproxy-dns "$DNS_CONFIG" --check || { rm -f "$DNS_CONFIG"; exit 1; }
fi
trap '[ -z "$DNS_CONFIG" ] || rm -f "$DNS_CONFIG"; [ "$FLOWPROXY_PREVIEW" != "1" ] || rm -f "$OUTPUT_FILE"' EXIT

ENABLED_SETS=" "

log_debug() {
	[ "$FLOWPROXY_LOG_LEVEL" = "debug" ] && echo "DEBUG: $*" >&2
}

download_missing_list() {
	local url="$1" target="$2" set_type="$3"
	local tmp_dl="${target}.init.$$"
	mkdir -p "$(dirname "$target")"
	if command -v curl >/dev/null 2>&1; then
		curl --noproxy '*' --location --max-redirs 3 --fail --silent --show-error \
			--connect-timeout 8 --max-time 25 --max-filesize 8388608 \
			"$url" -o "$tmp_dl" || { rm -f "$tmp_dl"; return 1; }
	else
		wget -q -O "$tmp_dl" "$url" --timeout=15 --no-check-certificate || { rm -f "$tmp_dl"; return 1; }
	fi

	# Validate non-empty valid entries before atomic replacement
	local valid_cnt
	valid_cnt=$(tr -d '\r' < "$tmp_dl" | sanitize_elements_stream "$set_type" | wc -l)
	if [ "${valid_cnt:-0}" -lt 1 ]; then
		rm -f "$tmp_dl"
		return 1
	fi
	chmod 0644 "$tmp_dl" 2>/dev/null || true
	mv -f "$tmp_dl" "$target"
}

sanitize_elements_stream() {
	local set_type="$1"
	LC_ALL=C awk -v stype="$set_type" '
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
			gsub(/[,;\t]+/, " ")
			for (f = 1; f <= NF; f++) {
				tok = $f
				ok = 0
				if (stype == "ipv4_addr") ok = valid_v4_range(tok)
				else if (stype == "inet_service") ok = valid_port(tok)
				else if (stype == "ether_addr") ok = valid_mac(tok)
				if (ok) print tok
			}
		}
	'
}

get_file_elements() {
	local file_path="$1"
	local set_type="$2"
	[ -f "$file_path" ] || return

	if [ "$FLOWPROXY_PREVIEW" = "1" ]; then
		tr -d '\r' < "$file_path" | sanitize_elements_stream "$set_type" | awk '
			BEGIN { count = 0; total = 0 }
			{
				total++
				if (count < 100) {
					if (count > 0) {
						printf ", "
						if (count % 2 == 0) printf "\n\t\t\t     "
					}
					printf "%s", $0
					count++
				}
			}
			END {
				if (total > 100) printf ", ... (%d more items omitted for preview)", total - 100
			}'
		return
	fi

	tr -d '\r' < "$file_path" | sanitize_elements_stream "$set_type" | awk '
		BEGIN { count = 0 }
		{
			if (count > 0) {
				printf ", "
				if (count % 4 == 0) printf "\n\t\t\t     "
			}
			printf "%s", $0
			count++
		}
		END { if (count > 0) print "" }'
}

gen_set_definition() {
	local section="$1"
	local type enabled auto_gen file_path download_url elems is_interval auto_merge

	enabled=$(uci -q get "$CONFIG.$section.enabled")
	[ "$enabled" = "0" ] && { log_debug "Set $section is disabled, skipping"; return; }

	log_debug "Generating set: $section"
	ENABLED_SETS="${ENABLED_SETS}@${section} "
	type=$(uci -q get "$CONFIG.$section.type")
	[ -z "$type" ] && type="ipv4_addr"

	elems=""
	if [ "$section" = "private_dst_ip_v4" ]; then
		auto_gen=$(uci -q get "$CONFIG.$section.auto_generate")
		if [ "$auto_gen" = "1" ] || [ -z "$auto_gen" ]; then
			elems="10.0.0.0/8, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16"
		fi
	fi

	local uci_elems="" e
	for e in $(uci -q get "$CONFIG.$section.elements"); do
		[ -n "$uci_elems" ] && uci_elems="${uci_elems}, "
		uci_elems="${uci_elems}${e}"
	done
	[ -n "$uci_elems" ] && { [ -n "$elems" ] && elems="${elems}, "; elems="${elems}${uci_elems}"; }

	file_path=$(uci -q get "$CONFIG.$section.file_path")
	download_url=$(uci -q get "$CONFIG.$section.download_url")
	if [ -n "$download_url" ] && [ -n "$file_path" ] && [ ! -f "$file_path" ]; then
		if [ "$FLOWPROXY_VALIDATE" = "1" ]; then
			echo "Missing list file during import validation: $file_path" >&2
			return 1
		elif [ "$FLOWPROXY_PREVIEW" != "1" ]; then
			echo "Downloading initial $section data from $download_url to $file_path..." >&2
			download_missing_list "$download_url" "$file_path" "$type" || \
				echo "Warning: failed to download initial $section data; continuing with empty file set" >&2
		fi
	fi

	if [ -n "$file_path" ] && [ -f "$file_path" ]; then
		local file_elems
		file_elems=$(get_file_elements "$file_path" "$type")
		if [ -n "$file_elems" ]; then
			[ -n "$elems" ] && elems="${elems}, "
			elems="${elems}${file_elems}"
		fi
	fi

	is_interval=0
	auto_merge=0
	case "$type" in
		ipv4_addr|inet_service)
			is_interval=1
			auto_merge=1
			;;
		ether_addr)
			case "$elems" in *-* ) is_interval=1 ;; esac
			;;
	esac

	printf "\tset %s {\n" "$section"
	printf "\t\ttype %s\n" "$type"
	[ "$is_interval" = "1" ] && printf "\t\tflags interval\n"
	[ "$auto_merge" = "1" ] && printf "\t\tauto-merge\n"
	[ -n "$elems" ] && printf "\t\telements = { %s }\n" "$elems"
	printf "\t}\n\n"
}

process_rule() {
	local section="$1"
	local proto="$2"
	local enabled match_type match_value action counter

	enabled=$(uci -q get "$CONFIG.$section.enabled")
	[ "$enabled" = "0" ] && { log_debug "Rule $section is disabled, skipping"; return; }
	match_type=$(uci -q get "$CONFIG.$section.match_type")
	[ -z "$match_type" ] && match_type="dst_ip"
	match_value=$(uci -q get "$CONFIG.$section.match_value")
	[ -z "$match_value" ] && return

	log_debug "Processing $proto rule: $section ($match_type=$match_value)"
	action=$(uci -q get "$CONFIG.$section.action"); [ -z "$action" ] && action="return"
	counter=$(uci -q get "$CONFIG.$section.counter")

	case "$match_value" in
		@*)
			local set_ref
			set_ref=$(echo "$match_value" | cut -d' ' -f1)
			if ! echo "$ENABLED_SETS" | grep -q " ${set_ref} "; then
				log_debug "Skipping rule $section: set ${set_ref} is not defined or disabled"
				return
			fi
			;;
	esac

	match_value=$(echo "$match_value" | sed -E 's/ (return|accept|drop)$//g')
	local segment=""
	case "$match_type" in
		src_mac)  segment="ether saddr $match_value ip protocol $proto" ;;
		src_ip)   segment="ip saddr $match_value ip protocol $proto" ;;
		dst_ip)   segment="ip daddr $match_value ip protocol $proto" ;;
		src_port) segment="ip protocol $proto $proto sport $match_value" ;;
		dst_port) segment="ip protocol $proto $proto dport $match_value" ;;
		*)        segment="$match_value ip protocol $proto" ;;
	esac

	local line="$segment"
	[ "$counter" = "1" ] && line="$line counter"
	line="$line $action"
	[ -n "$line" ] && echo "        $line"
}

if [ "$1" = "runtime" ]; then
	ROUTING_TABLE=$(uci -q get "$CONFIG.global.routing_table")
	ROUTING_TABLE="${ROUTING_TABLE:-888}"
	echo "--- [ nftables live rules ] ---"
	if nft list table inet "$NFT_TABLE" >/dev/null 2>&1; then
		nft list table inet "$NFT_TABLE" 2>/dev/null | awk '
			BEGIN { count = 0; skip = 0 }
			/elements = \{/ {
				if ($0 ~ /\}/) { print $0; next }
				print $0; skip = 1; count = 0; next
			}
			skip == 1 && /\}/ {
				if (count >= 20) printf "\t\t\t     ... (items truncated for preview)\n"
				print $0; skip = 0; next
			}
			skip == 1 {
				count++
				if (count < 20) print $0
				next
			}
			{ print $0 }'
	else
		echo "(table not found)"
	fi
	echo ""
	echo "--- [ ip rule list ] ---"
	ip rule show 2>/dev/null
	echo ""
	echo "--- [ ip route table $ROUTING_TABLE ] ---"
	ip route show table "$ROUTING_TABLE" 2>/dev/null || echo "(table empty)"
	exit 0
fi

SECTIONS_SET=$(uci -q show "$CONFIG" | sed -n 's/^flowproxy\.\([^.=]*\)=nftset$/\1/p')
SECTIONS_TCP=$(uci -q show "$CONFIG" | sed -n 's/^flowproxy\.\([^.=]*\)=tcp_rule$/\1/p')
SECTIONS_UDP=$(uci -q show "$CONFIG" | sed -n 's/^flowproxy\.\([^.=]*\)=udp_rule$/\1/p')

cat > "$OUTPUT_FILE" << EOF
#!/usr/sbin/nft -f
table inet $NFT_TABLE
flush table inet $NFT_TABLE

table inet $NFT_TABLE {
EOF

for s in $SECTIONS_SET; do
	gen_set_definition "$s" >> "$OUTPUT_FILE" || exit 1
done

for vendor in apple microsoft; do
	flag="$FP_APPLE"
	[ "$vendor" != "microsoft" ] || flag="$FP_MICROSOFT"
	elements=""
	[ "$flag" != "1" ] || elements=$(fp_service_elements "$vendor") || exit 1
	{
		printf '\tset fp_%s_service_v4 {\n\t\ttype ipv4_addr\n\t\tflags interval\n\t\tauto-merge\n' "$vendor"
		[ -z "$elements" ] || printf '\t\telements = { %s }\n' "$elements"
		printf '\t}\n\n'
	} >> "$OUTPUT_FILE"
done

{
	printf '\tset fp_direct_domains {\n\t\ttype ipv4_addr\n\t\tflags timeout\n\t\ttimeout 1d\n'
	if [ "$FP_DOMAIN_ACTIVE" = "1" ] && [ -n "$DNS_CONFIG" ]; then
		/usr/sbin/flowproxy-dns "$DNS_CONFIG" --restore || exit 1
	fi
	printf '\t}\n\n'
} >> "$OUTPUT_FILE"

TCP_ENABLED=$(uci -q get "$CONFIG.global.tcp_enabled"); TCP_ENABLED="${TCP_ENABLED:-1}"
UDP_ENABLED=$(uci -q get "$CONFIG.global.udp_enabled"); UDP_ENABLED="${UDP_ENABLED:-1}"
TRAFFIC_MARK=$(uci -q get "$CONFIG.global.traffic_mark"); TRAFFIC_MARK="${TRAFFIC_MARK:-0x666}"
PROXY_SERVER_IP_ADDR=$(uci -q get "$CONFIG.global.proxy_server_ip_addr")

if [ "$TCP_ENABLED" = "1" ]; then
	cat >> "$OUTPUT_FILE" << EOF
    chain LAN_MARKFLOW_TCP {
        type filter hook prerouting priority mangle; policy accept;
        fib daddr type { unspec, local, anycast, multicast } counter return
EOF
	if [ -n "$PROXY_SERVER_IP_ADDR" ]; then
		echo "        ip saddr $PROXY_SERVER_IP_ADDR ip protocol tcp counter return" >> "$OUTPUT_FILE"
	fi
	if [ "$FP_APPLE" = "1" ]; then
		echo "        ip protocol tcp ip daddr @fp_apple_service_v4 counter return" >> "$OUTPUT_FILE"
	fi
	if [ "$FP_MICROSOFT" = "1" ]; then
		echo "        ip protocol tcp ip daddr @fp_microsoft_service_v4 counter return" >> "$OUTPUT_FILE"
	fi
	if [ "$FP_DOMAIN_ACTIVE" = "1" ]; then
		echo "        ip protocol tcp ip daddr @fp_direct_domains counter return" >> "$OUTPUT_FILE"
	fi
	for s in $SECTIONS_TCP; do process_rule "$s" "tcp" >> "$OUTPUT_FILE"; done
	echo "        ip protocol tcp counter meta mark set $TRAFFIC_MARK" >> "$OUTPUT_FILE"
	echo "    }" >> "$OUTPUT_FILE"
fi

if [ "$UDP_ENABLED" = "1" ]; then
	cat >> "$OUTPUT_FILE" << EOF
    chain LAN_MARKFLOW_UDP {
        type filter hook prerouting priority mangle; policy accept;
        fib daddr type { unspec, local, anycast, multicast } counter return
EOF
	if [ -n "$PROXY_SERVER_IP_ADDR" ]; then
		echo "        ip saddr $PROXY_SERVER_IP_ADDR ip protocol udp counter return" >> "$OUTPUT_FILE"
	fi
	if [ "$FP_APPLE" = "1" ]; then
		echo "        ip protocol udp ip daddr @fp_apple_service_v4 counter return" >> "$OUTPUT_FILE"
	fi
	if [ "$FP_MICROSOFT" = "1" ]; then
		echo "        ip protocol udp ip daddr @fp_microsoft_service_v4 counter return" >> "$OUTPUT_FILE"
	fi
	if [ "$FP_DOMAIN_ACTIVE" = "1" ]; then
		echo "        ip protocol udp ip daddr @fp_direct_domains counter return" >> "$OUTPUT_FILE"
	fi
	for s in $SECTIONS_UDP; do process_rule "$s" "udp" >> "$OUTPUT_FILE"; done
	echo "        ip protocol udp counter meta mark set $TRAFFIC_MARK" >> "$OUTPUT_FILE"
	echo "    }" >> "$OUTPUT_FILE"
fi

echo "}" >> "$OUTPUT_FILE"
cat "$OUTPUT_FILE"
