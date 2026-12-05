# check: the node's real NVIDIA card is missing, reports an XID error or is hotter than its own slowdown temperature
# Only a node whose real card brings the real tool (/usr/bin/nvidia-smi, the CDI device, issue 428) runs it. The simulated nodes have
# only the stand-in /usr/local/bin/nvidia-smi (issue 1002), which this check must never take for a card: it skips them.
smi=${NHC_NVIDIA_SMI:-/usr/bin/nvidia-smi}  # the tests point it at a stub
[ -x "$smi" ] || return 0
if ! timeout 5 "$smi" -L 2> /dev/null | grep -q '^GPU '; then add "real GPU missing"; return 0; fi
xid=$(printf '%s\n' "$mine" | grep '^DCGM_FI_DEV_XID_ERRORS{' | awk '$NF != 0 {print $NF; exit}')
[ -n "$xid" ] && add "real GPU XID $xid"
temp=$(printf '%s\n' "$mine" | grep '^DCGM_FI_DEV_GPU_TEMP{' | awk '$NF + 0 > m {m = $NF + 0} END {if (NR) print m}')
slow=$(timeout 5 "$smi" -q -d TEMPERATURE 2> /dev/null | awk -F: '/GPU Slowdown Temp/ {gsub(/[^0-9]/, "", $2); print $2; exit}')
[ -n "$temp" ] && [ -n "$slow" ] && [ "$temp" -gt "$slow" ] 2> /dev/null && add "real GPU ${temp}C over its slowdown ${slow}C"
return 0
