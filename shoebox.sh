#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Shoebox in a podman container.  ./shoebox.sh build | start | stop | restart | logs | status
set -e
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
  *)       echo "usage: $0 build|start|stop|restart|logs|status"; exit 2 ;;
esac
