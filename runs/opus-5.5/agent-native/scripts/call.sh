#!/usr/bin/env bash
# call.sh <tool> '<json args>' [role]   — call an agent-native tool on this workspace's branch
ROLE="${3:-physician}"; PORT="${PORT:-5410}"; BR="${BRANCH:-gb-v6-opus-55-202612150112}"
curl -s -X POST "http://localhost:$PORT/agent-native/tools/$1?_branch=$BR" -H "X-Role: $ROLE" -H "X-User-Id: agent-$ROLE" -H 'Content-Type: application/json' -d "$2"
