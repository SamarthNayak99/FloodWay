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
	ruff format --check .
	ruff check .
	python -m pytest -q
integration:
	@test -n "$$TEST_DATABASE_URL" || { echo 'Provide a disposable PostGIS TEST_DATABASE_URL'; exit 1; }
	python -m pytest -q
seed:
	python -m apps.api.seed
