#!/bin/sh
# opencode storage GC safety net (cron, daily)
#
# Why: OpenCode spills every shell command's raw stdout to
#   ~/.local/share/opencode/shell/<projectID>/sh_*.out
# and oversized tool results to ~/.local/share/opencode/tool-output/tool_*.
# Deleting a session does NOT remove these files. Upstream v2.4.x relies on a
# 7-day age-only TTL that (a) may not run reliably and (b) cannot stop a single
# runaway command from writing tens of GB within days (GH #67112: 105G/113G/115G
# real-world cases). There is no per-file size cap on v2.4.5.
#
# Rules:
#   A) age-based: delete files older than AGE_DAYS (mirrors upstream TTL as a fallback)
#   B) size cap:  delete files larger than LIMIT_MB regardless of age (bounds the
#                 blast radius of one runaway command to LIMIT_MB per file)
#
# Scope: only sh_*.out / tool_* files. Never touches the DB, sessions, or config.
# Side effect: "view full output" for evicted old commands is gone (truncated
# preview in the transcript remains).

DATA="$HOME/.local/share/opencode"
AGE_DAYS=7
LIMIT_MB=256

[ -d "$DATA" ] || exit 0

size_mb() {
    du -sm "$DATA/shell" "$DATA/tool-output" 2>/dev/null | awk '{s+=$1} END{print s+0}'
}

before=$(size_mb)

# A + B in one pass: only the two known spill-file name patterns
find "$DATA/shell" "$DATA/tool-output" -type f \
    \( -name 'sh_*.out' -o -name 'tool_*' \) \
    \( -mtime +"$AGE_DAYS" -o -size +"${LIMIT_MB}M" \) \
    -delete 2>/dev/null

after=$(size_mb)
echo "$(date '+%F %T') gc: ${before}M -> ${after}M (age>${AGE_DAYS}d or size>${LIMIT_MB}M)"
