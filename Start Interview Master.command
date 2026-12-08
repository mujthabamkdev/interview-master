#!/bin/sh
cd "$(dirname "$0")" || exit 1
npm run start:local
result=$?
if [ "$result" -ne 0 ]; then
  printf '\nStartup stopped. Read the message above, then press Return to close.\n'
  read -r ignored
fi
exit "$result"
