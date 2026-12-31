.PHONY: test e2e spec build

# Python version for `make e2e`, and the folder `make build` writes to.
PYTHON ?= 3.13
DIST ?= dist

# Unit tests, for critical behaviour and what e2e/ cannot reach.
test:
	uv run python -m unittest discover -s tests -p 'test_*.py'

# End-to-end tests: build the wheels, install them in a clean environment, run them against local stubs.
e2e:
	rm -rf e2e/.wheels
	$(MAKE) build DIST=e2e/.wheels
	e2e/install.sh $(PYTHON)
	cd e2e && npm ci --ignore-scripts
	cd e2e && E2E_PYTHON=$(PYTHON) npm test

# Refresh the public API spec copy used by tests/test_spec_coverage.py.
spec:
	curl -fsS https://api.notamify.com/api/v2/openapi.json | python3 -m json.tool > tests/fixtures/openapi.json

# Build notamify-sdk and the notamify CLI distribution into dist/.
build:
	uv build --out-dir $(DIST) .
	uv build --no-sources --out-dir $(DIST) cli
