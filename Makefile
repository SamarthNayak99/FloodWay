export UV_CACHE_DIR ?= $(CURDIR)/.uv_cache
export PATH := $(CURDIR)/.venv/bin:$(PATH)
.PHONY: setup doctor check integration seed
setup:
	@command -v uv >/dev/null || { echo "Install uv and Python 3.12+ first"; exit 1; }
	uv sync --locked
doctor:
	@test -x .venv/bin/python || { echo 'Run make setup first'; exit 1; }
	python -V
	uv --version
	node --version
	df -h .
	python -c 'import fastapi, rasterio, psycopg, os; print("Database URL configured:", bool(os.getenv("DATABASE_URL")))'
check:
	uv lock --check
	mypy --explicit-package-bases --follow-imports=silent infra/evaluation.py infra/recovery.py apps/api/auth.py
	ruff format --check .
	ruff check .
	python -m pytest -q
integration:
	@test -n "$$TEST_DATABASE_URL" || { echo 'Provide a disposable PostGIS TEST_DATABASE_URL'; exit 1; }
	python -m pytest -q
seed:
	python -m apps.api.seed

.PHONY: frontend e2e field-test demo recovery release-check
frontend:
	npm ci --prefix apps/console --no-audit --no-fund
	npm ci --prefix apps/field --no-audit --no-fund
	npm run build --prefix apps/console
e2e:
	npm test --prefix apps/console
	npm run journey --prefix apps/console
field-test:
	npm test --prefix apps/field
	npm run drill --prefix apps/field
demo:
	python -m infra.demo
recovery:
	python -m infra.recovery
release-check:
	$(MAKE) setup doctor frontend check integration e2e field-test recovery
	python -m infra.evaluation "$$FLOODWAY_EVALUATION"

.PHONY: evaluate replay
evaluate:
	@test -n "$$FLOODWAY_PAIRED_MANIFEST" && test -n "$$FLOODWAY_MODEL_CHECKPOINT" || { echo 'Configure the private paired manifest and model checkpoint paths'; exit 1; }
	uv sync --locked --extra research
	python -m packages.research.compare "$$FLOODWAY_PAIRED_MANIFEST" "$$FLOODWAY_MODEL_CHECKPOINT"
replay:
	@test -n "$$TEST_DATABASE_URL" || { echo 'Provide a disposable PostGIS TEST_DATABASE_URL'; exit 1; }
	python -m pytest -q tests/test_api_integration.py
