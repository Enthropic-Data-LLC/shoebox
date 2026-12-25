#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Shoebox in a podman container.  ./shoebox.sh build | start | stop | restart | logs | status
# The image also carries command-line tools, run in the current folder: getmyancestors, and Shoebox's
# own mergemyancestors (the original gives people each other's sources):
#   ./shoebox.sh getmyancestors -u USER -i KWZX-123 -a 6 -o tree.ged
#   ./shoebox.sh mergemyancestors -i a.ged b.ged -o both.ged
set -e
HERE=$(pwd)
cd "$(dirname "$0")"
NAME=shoebox
PORT=${PORT:-8642}
case "${1:-}" in
  build)   podman build -t localhost/shoebox:latest . ;;
  start)   podman container exists $NAME && podman rm -f $NAME >/dev/null
           podman run -d --name $NAME --replace -p 127.0.0.1:$PORT:8642 localhost/shoebox:latest >/dev/null
           echo "Shoebox: http://localhost:$PORT/" ;;
  stop)    podman rm -f $NAME >/dev/null && echo stopped ;;
  restart) "$0" build && "$0" start ;;
  logs)    podman logs -f $NAME ;;
  status)  podman ps --filter name=$NAME --format '{{.Names}} {{.Status}} {{.Ports}}' ;;
  getmyancestors|mergemyancestors)
           # A throwaway container that sees only the current folder, writing files as you.
           tool=$1; shift
           # The container can read and change that whole folder: never hand it the home folder
           # (SSH keys, browser data) or a folder that contains it.
           here=$(cd "$HERE" && pwd -P); home=$(cd "$HOME" && pwd -P)
           case "$home/" in
             "${here%/}"/*) echo "Run $tool from a folder of its own, not $here: the container can read and change everything in it." >&2
                            echo "For example: mkdir -p ~/family-trees && cd ~/family-trees" >&2
                            exit 2 ;;
           esac
           podman image exists localhost/shoebox:latest || "$0" build
           [ "$tool" = mergemyancestors ] && tool="python /app/fsjobs.py"
           tty=; [ -t 0 ] && [ -t 1 ] && tty=-it
           exec podman run --rm $tty --userns=keep-id --user "$(id -u):$(id -g)" -e HOME=/tmp \
             -v "$HERE:/work:Z" -w /work localhost/shoebox:latest $tool "$@" ;;
  *)       echo "usage: $0 build|start|stop|restart|logs|status|getmyancestors ...|mergemyancestors ..."; exit 2 ;;
esac
