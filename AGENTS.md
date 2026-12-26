# Working on FloodWay

This repository runs a fictional relief exercise. Keep the training label visible. Only a verified, eligible directed road may be used in a drill plan. Historical data and candidate water must never certify a road.

## Before changing behavior

- Read docs/product/acceptance.md. Keep the original journal replayable, even as policies evolve. Do not change the seed to force a test to pass.
- Keep authorization in the service. Redact credentials and restrict driver data to the assigned vehicle. Never log bearer tokens or private image content.
- One accepted write has one operation key, one revision and one audit record. Retry an uncertain submission with its original version and body. Do not silently replace a stale operation.
- Share the selected request, revision and confirmed vehicle position across the console. Give map controls keyboard alternatives. The server chooses the first eligible path.
- Preserve offline receipts across restarts. Never authorize movement from a cached assignment.

## Checks

Use Python 3.12, uv and Node 24. Run make setup doctor frontend, then make check. With a dedicated empty loopback PostGIS test database run make e2e field-test recovery. The journey runner migrates and rolls back its database. Never point it at a running exercise.

For API schema changes regenerate contracts/openapi.json with .venv/bin/python -m apps.api.main and run the schema equality test. For visual changes inspect narrow and wide layouts and keep an independent fallback for missing imagery. Preserve optional research and native gates. Document which checks ran.
