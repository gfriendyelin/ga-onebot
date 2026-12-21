#!/bin/sh
set -eu
umask 077

if [ "${GA_LOCKED_CHILD-}" != 1 ]; then
  exec env NODE_OPTIONS='' NODE_PATH='' /usr/local/bin/node --no-addons /opt/ga-onebot/locked-run.mjs "$@"
fi

NODE_OPTIONS='' NODE_PATH='' /usr/local/bin/node --no-addons /opt/ga-onebot/check-lock.mjs
export GA_INSTANCE_LOCK_OWNER_PID=$$

uid=$(id -u)
gid=$(id -g)
if [ "$uid" = 0 ]; then
  echo 'GA OneBot: locked child must run as a non-root user.' >&2
  exit 1
fi

# Also allow an explicit non-root docker --user if the volume is already writable.
if [ "$gid" = 0 ] || [ "$uid" != "${PUID-$uid}" ] || [ "$gid" != "${PGID-$gid}" ]; then
  echo 'GA OneBot: use a non-root UID:GID matching PUID and PGID.' >&2
  exit 1
fi
if [ ! -d "$LLBOT_DATA_DIR" ] || [ ! -w "$LLBOT_DATA_DIR" ] || [ ! -x "$LLBOT_DATA_DIR" ]; then
  echo "GA OneBot: data is not writable by $uid:$gid. Check the mount and NAS ACLs." >&2
  exit 1
fi
export HOME="$LLBOT_DATA_DIR/.home"
mkdir -p "$HOME"
echo "GA OneBot: starting as uid=$uid gid=$gid"
node /opt/ga-onebot/init.mjs
unset QSIGN_API_KEY QSIGN_API_KEY_FILE
exec node --enable-source-maps ./llbot.js "$@"
