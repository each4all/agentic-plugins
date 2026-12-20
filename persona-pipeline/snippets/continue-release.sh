# W1a (ADR-0074 Decision 4, item 3): end the claim of the continued step
# whose directory CLAIM_DIR names (its basis.json), RELEASE_OUTCOME done
# after the step's last write, stopped on a failure after the take. Cleanup
# only: its answer goes to standard error, never the block's status. The
# host is CONTINUE_HOST, the host the step ran on. A claim
# an archive already ended, or one no longer held, is reported, not an error.
if [ -n "${CLAIM_DIR:-}" ]; then
  if node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" continue-step --op release --continue-dir "$CLAIM_DIR" \
    --repo-root "$REPO_ROOT" --host "$CONTINUE_HOST" --outcome "$RELEASE_OUTCOME" >&2; then
    :
  else
    echo "continue: the claim in $CLAIM_DIR was not released ($RELEASE_OUTCOME); the next check reads it" >&2
  fi
fi
