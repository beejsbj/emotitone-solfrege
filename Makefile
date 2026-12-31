# Local gates for the i247 agent factory (i247.yaml, verification.quality.target).
# Each step runs a package script, so scripts/verify.mjs still takes the shared
# verification lock. CI runs the same steps as separate jobs in .github/workflows/ci.yml.
#
# On a shared host with a heavy-job queue, set GATE_RUNNER to its launcher, for example
#   make check GATE_RUNNER='cockpit resources run --profile local-small --'
# so the full suite queues instead of running raw.
GATE_RUNNER ?=

.PHONY: check quick

## Full gate: the four required CI checks (build includes the type-check).
check:
	bun run lint
	$(GATE_RUNNER) bun run test:run
	bun run test:verify
	$(GATE_RUNNER) bun run build

## Quick gate: lint and types.
quick:
	bun run lint
	$(GATE_RUNNER) bun run type-check
