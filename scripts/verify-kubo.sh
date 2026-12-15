#!/usr/bin/env bash
# Never reuse an operator's IPFS repository or contact public peers.
set -euo pipefail
cd "$(dirname "$0")/.."
ipfs=${SAFECLOUD_KUBO:-ipfs}
"$ipfs" version
home=$(mktemp -d)
export IPFS_PATH="$home/ipfs"
pid=
cleanup() {
  if [[ -n "$pid" ]]; then
    kill -TERM "$pid" 2>/dev/null || true
    wait "$pid" || true
  fi
  rm -rf "$home"
}
trap cleanup EXIT
"$ipfs" init --profile=test > "$home/init.log"
"$ipfs" config show | node -e '
const x=JSON.parse(require("fs").readFileSync(0));
if(x.AutoConf?.Enabled!==false||x.Bootstrap.length||x.Discovery.MDNS.Enabled!==false||
    ![x.Addresses.Gateway,x.Addresses.API,...x.Addresses.Swarm].every(s=>s.startsWith("/ip4/127.0.0.1/"))) {
    throw Error("Expected Kubo 0.43.2 isolated test profile");
}'
"$ipfs" daemon --routing=none > "$home/kubo.log" 2>&1 &
pid=$!
for i in {1..120}; do
  if grep -q 'Daemon is ready' "$home/kubo.log"; then break; fi
  kill -0 "$pid"
  sleep .25
done
grep -q 'Daemon is ready' "$home/kubo.log"
port=$(cut -d/ -f5 "$IPFS_PATH/api")
[[ "$port" =~ ^[0-9]+$ ]]
IPFS_API_URL="http://127.0.0.1:$port" node tests/ipfs.test.js
