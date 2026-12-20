#!/bin/sh
set -eu
umask 077

uid=$(id -u)
gid=$(id -g)
if [ "$uid" = 0 ]; then
  export PUID="${PUID-1000}" PGID="${PGID-1000}"
  # The privileged helper imports only Node builtins. Do not preload user code.
  NODE_OPTIONS='' NODE_PATH='' /usr/local/bin/node --no-addons /opt/ga-onebot/permissions.mjs
  exec /usr/bin/setpriv --reuid="$PUID" --regid="$PGID" --clear-groups --no-new-privs \
    /bin/sh /opt/ga-onebot/entrypoint.sh "$@"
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
