# ADR-0074 Decision 5, item 2 (C1): the next step's arguments, next-step.json
# in TEXT_DIR, checked before the block's first write against the next step
# the last write records (DETAIL_KIND, DETAIL_VERB, CONFIDENCE). The digest
# the check prints (DETAIL_SHA) binds the file the last write reads. A last
# write that takes none (DETAIL_TAKES empty) refuses the file, never drops it;
# a state.mjs that records no arguments (an older release) takes none, and
# says so. A conflict (VERDICT) ignores the file, so a stray one never keeps
# a conflict from reaching its gate. The check writes nothing; settle, the
# first write, resets "$@".
DETAIL_FILE="$TEXT_DIR/next-step.json"
DETAIL_SHA=''
if [ "${VERDICT:-}" != conflict ] && { [ -e "$DETAIL_FILE" ] || [ -L "$DETAIL_FILE" ]; }; then
  [ -n "$DETAIL_TAKES" ] || { echo "✗ next-step.json is in TEXT_DIR ($TEXT_DIR), but the last write records no next step that takes arguments (an owner gate, the verify form, or a lifecycle's clear). Remove the file; nothing was written." >&2; exit 1; }
  if grep -q -e "'next-step-detail-file'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
    set -- --next-step-kind "$DETAIL_KIND"
    [ -z "$DETAIL_VERB" ] || set -- "$@" --next-step-verb "$DETAIL_VERB"
    DETAIL_SHA="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" next-step-detail-check "$@" \
      --next-step-confidence "$CONFIDENCE" --next-step-detail-file "$DETAIL_FILE")" \
      || { echo "✗ The last write would refuse next-step.json in TEXT_DIR ($TEXT_DIR), for the reason above; nothing was written. Fix it, or remove it where the next step takes no arguments, and run this block again." >&2; exit 1; }
  else
    echo "next-step.json: this state.mjs records no next step's arguments (an older release); the last write goes on without them" >&2
  fi
fi
