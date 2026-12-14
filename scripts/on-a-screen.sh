#!/bin/sh
# Runs something that has windows where there is no screen (Linux): on a
# screen in memory, with a window manager and a bus of its own.
#
#   scripts/on-a-screen.sh npm run crash
export LIBGL_ALWAYS_SOFTWARE=1
exec xvfb-run -a -s "-screen 0 1600x1000x24" dbus-run-session -- sh -c 'openbox & exec "$@"' sh "$@"
