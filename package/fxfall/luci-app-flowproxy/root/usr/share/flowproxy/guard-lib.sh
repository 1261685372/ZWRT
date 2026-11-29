#!/bin/sh
# State machine shared by the watchdog daemon and isolated failure/recovery tests.

fp_bad=0
fp_good=0
fp_last_failure=''

fp_guard_step() {
	local paused=0 failure='' state=healthy
	if [ -f "$FP_PAUSE_FILE" ] || [ -f "${DEGRADED_FILE:-/var/run/flowproxy.degraded}" ]; then
		paused=1
	fi

	if [ "$FP_ENABLED" != "1" ]; then
		rm -f "$FP_PAUSE_FILE" "${DEGRADED_FILE:-/var/run/flowproxy.degraded}"
		fp_bad=0; fp_good=0; fp_last_failure=''
		fp_guard_status inactive
		return
	fi

	if [ "$paused" = "0" ] && ! fp_service_running; then
		# A manual stop must never be undone by the watchdog.
		fp_bad=0; fp_good=0; fp_last_failure=''
		fp_guard_status inactive
		return
	fi

	if [ "${FP_DEVICE_FALLBACK}${FP_NODE_FALLBACK}" = "00" ]; then
		fp_bad=0; fp_good=0; fp_last_failure=''
		if [ "$paused" = "1" ]; then
			fp_guard_resume || true
		fi
		fp_guard_status disabled
		return
	fi

	if ! fp_probe_device; then
		if [ "$FP_DEVICE_FALLBACK" = "1" ]; then
			failure=device
		else
			# An unavailable LAN endpoint cannot establish a remote-node failure.
			fp_bad=0; fp_good=0; fp_last_failure=''
			if [ "$paused" = "1" ]; then
				local p_reason
				p_reason=$(cat "$FP_PAUSE_FILE" 2>/dev/null)
				fp_guard_status "paused_${p_reason:-device}"
			else
				fp_guard_status device_unreachable
			fi
			return
		fi
	elif [ "$FP_NODE_FALLBACK" = "1" ] && ! fp_probe_node; then
		failure=node
	fi

	if [ -n "$failure" ]; then
		fp_good=0
		[ "$fp_last_failure" = "$failure" ] || fp_bad=0
		fp_last_failure="$failure"
		fp_bad=$((fp_bad + 1))
		state="checking_$failure"
		if [ "$paused" = "1" ]; then
			printf '%s\n' "$failure" > "$FP_PAUSE_FILE"
			state="paused_$failure"
		elif [ "$fp_bad" -ge "$FP_FAILURES" ]; then
			if fp_guard_pause "$failure"; then
				state="paused_$failure"
			fi
		fi
	else
		fp_bad=0
		fp_last_failure=''
		fp_good=$((fp_good + 1))
		if [ "$paused" = "1" ]; then
			local cur_reason
			cur_reason=$(cat "$FP_PAUSE_FILE" 2>/dev/null)
			state="paused_${cur_reason:-device}"
			if [ "$fp_good" -ge "$FP_SUCCESSES" ] && fp_guard_resume; then
				fp_good=0
				state=healthy
			fi
		else
			type fp_heal_if_missing >/dev/null 2>&1 && fp_heal_if_missing
		fi
	fi

	# Saturate counters to prevent integer overflow during long router uptime.
	[ "$fp_bad" -le "$FP_FAILURES" ] || fp_bad="$FP_FAILURES"
	[ "$fp_good" -le "$FP_SUCCESSES" ] || fp_good="$FP_SUCCESSES"
	fp_guard_status "$state"
}
