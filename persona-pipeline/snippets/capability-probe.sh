# W1a (ADR-0074 Decision 5; AGENTS.md § runbook blocks): whether the
# installed state.mjs names the capability PROBE_TOKEN, the exact string its
# source spells (a subcommand or a flag, quotes included), so that a block
# never passes a flag or runs a subcommand an older release lacks. PROBE_RC
# is 0 when it does, 1 when it does not, and 2 when the file cannot be read;
# each status is read in a condition, so errexit changes nothing here.
grep -q -F -e "$PROBE_TOKEN" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null && PROBE_RC=0 || PROBE_RC=$?
