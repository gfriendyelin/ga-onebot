#!/bin/sh
set -eu
umask 077
node /opt/ga-onebot/init.mjs
unset QSIGN_API_KEY QSIGN_API_KEY_FILE
exec node --enable-source-maps ./llbot.js "$@"
