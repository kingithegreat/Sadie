#!/usr/bin/env bash
# Live check for Automation Center → Credentials against a throwaway local n8n.
#
#   cd widget && bash scripts/n8n-live-credentials-test.sh
#
# Starts n8nio/n8n (free, local) in Docker on 127.0.0.1:${N8N_LIVE_PORT:-15678},
# creates an owner and an API key with DUMMY values, runs the live jest suite,
# then removes the container. Nothing here touches a real n8n or a real secret.
# Keep the container for poking around with KEEP_N8N=1.
set -euo pipefail

PORT="${N8N_LIVE_PORT:-15678}"
NAME="${N8N_LIVE_CONTAINER:-homebot-n8n-livetest}"
IMAGE="${N8N_LIVE_IMAGE:-n8nio/n8n:latest}"
BASE="http://127.0.0.1:${PORT}"
WORK="$(mktemp -d)"
KEYFILE="${WORK}/n8n-api-key"
cleanup() {
  rm -rf "${WORK}"
  if [ "${KEEP_N8N:-0}" != "1" ]; then docker rm -f "${NAME}" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

command -v docker >/dev/null || { echo "Docker is not installed — the live n8n test cannot run." >&2; exit 2; }
docker rm -f "${NAME}" >/dev/null 2>&1 || true
docker run -d --name "${NAME}" -p "127.0.0.1:${PORT}:5678" \
  --add-host host.docker.internal:host-gateway \
  -e N8N_DIAGNOSTICS_ENABLED=false -e N8N_PERSONALIZATION_ENABLED=false \
  -e N8N_SECURE_COOKIE=false "${IMAGE}" >/dev/null

echo "Waiting for n8n on ${BASE} ..."
for _ in $(seq 1 90); do
  # /healthz answers before the REST API is up; readiness waits for the DB
  # and the "n8n is starting up" page to go away.
  if curl -sf "${BASE}/healthz/readiness" >/dev/null 2>&1 \
     && curl -sf "${BASE}/rest/settings" 2>/dev/null | grep -q '"data"'; then break; fi
  sleep 2
done

# Dummy owner (local throwaway instance only).
OWNER='{"email":"livetest-owner@example.invalid","firstName":"Live","lastName":"Test","password":"DummyOnly-Passw0rd"}'
curl -sf -c "${WORK}/c" -H 'Content-Type: application/json' -X POST "${BASE}/rest/owner/setup" -d "${OWNER}" >/dev/null
curl -sf -b "${WORK}/c" -c "${WORK}/c" -H 'Content-Type: application/json' -X POST "${BASE}/rest/login" \
  -d '{"emailOrLdapLoginId":"livetest-owner@example.invalid","password":"DummyOnly-Passw0rd"}' >/dev/null
SCOPES="$(curl -sf -b "${WORK}/c" "${BASE}/rest/api-keys/scopes" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify(JSON.parse(s).data)))')"
curl -sf -b "${WORK}/c" -H 'Content-Type: application/json' -X POST "${BASE}/rest/api-keys" \
  -d "{\"label\":\"homebot-livetest\",\"scopes\":${SCOPES},\"expiresAt\":null}" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const d=JSON.parse(s).data;process.stdout.write(d.rawApiKey||d.apiKey)})' > "${KEYFILE}"
chmod 600 "${KEYFILE}"
echo "n8n $(docker exec "${NAME}" n8n --version) ready; API key minted (not printed)."

HOMEBOT_N8N_LIVE_URL="${BASE}" HOMEBOT_N8N_LIVE_KEY_FILE="${KEYFILE}" \
  npx jest --config=jest.config.ts --runInBand --testPathPattern=automation-credentials.n8n-live "$@"
