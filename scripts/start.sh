#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export CLINIC_HOST_DATA_DIR="${CLINIC_HOST_DATA_DIR:-$(pwd -P)/.clinic-data}"
mkdir -p "$CLINIC_HOST_DATA_DIR"
chmod 700 "$CLINIC_HOST_DATA_DIR"
docker compose --profile build-workers build pdf-worker-image image-worker-image
docker compose up --build -d web
