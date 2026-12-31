#!/bin/sh
# Installs the built wheels in a clean environment, the way a customer would.
#
#   ./install.sh [python-version] [wheel-dir]     defaults: 3.13 and .wheels
#
# The suite runs what this installs, never the source checkout.
set -eu
cd "$(dirname "$0")"
version=${1:-3.13}
wheels=${2:-.wheels}
venv=".venvs/$version"

uv venv --quiet --clear --python "$version" "$venv"
uv pip install --python "$venv" "$wheels"/notamify_sdk-*.whl "$wheels"/notamify-*.whl
