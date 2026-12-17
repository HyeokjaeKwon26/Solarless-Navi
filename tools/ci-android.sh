#!/usr/bin/env bash
# Run inside android/. A rate-limited Maven request can fail before any tasks run.
set -euo pipefail
log="$(mktemp)"
trap 'rm -f -- "$log"' EXIT
for delay in 0 25 75; do
  if (( delay )); then
    echo "Maven dependency fetch was rate-limited. Retrying in $delay seconds."
    sleep "$delay"
  fi
  if bash ./gradlew "$@" 2>&1 | tee "$log"; then
    exit 0
  else
    status=$?
  fi
  if ! grep -Eq "(Could not (GET|HEAD)|Received status code).*429 .*Too Many Requests" "$log" ||
     grep -Eq '(tests completed, [1-9][0-9]* failed|There were failing tests|Lint found errors)' "$log"; then
    exit "$status"
  fi
done
exit "$status"
