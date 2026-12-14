#!/usr/bin/env bash
# Instala la extension para el usuario actual.
set -euo pipefail

UUID="copilot-usage@josue.dev"
SRC="$(cd "$(dirname "$0")" && pwd)/$UUID"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"

rm -rf "$DEST"
mkdir -p "$DEST"
cp -r "$SRC/." "$DEST/"
glib-compile-schemas "$DEST/schemas"

echo "Instalada en $DEST"
echo
echo "En Wayland hay que cerrar sesion y volver a entrar para que GNOME la detecte."
echo "Despues: gnome-extensions enable $UUID"
