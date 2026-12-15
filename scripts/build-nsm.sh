#!/usr/bin/env bash
# Build inside the Linux image that will contain the trusted Client.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -s)" == Linux ]] || { echo 'Linux with linux/nsm.h required' >&2; exit 1; }
mkdir -p dist/nitro
"${CC:-cc}" -std=c11 -O2 -D_FORTIFY_SOURCE=2 -fstack-protector-strong -fPIE -pie \
  -Wall -Wextra -Werror -Wl,-z,relro,-z,now -o dist/nitro/safecloud-nsm examples/providers/nsm.c
