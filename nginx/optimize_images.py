"""Crea junto a cada PNG/JPG una copia WebP liviana (solo dentro de la imagen
de producción; no modifica los archivos originales)."""
import pathlib
import sys

from PIL import Image

MAX_SIDE = 1500

for path in pathlib.Path(sys.argv[1]).rglob("*"):
    if path.suffix.lower() not in {".png", ".jpg", ".jpeg"}:
        continue
    target = path.with_name(path.name + ".webp")
    try:
        with Image.open(path) as source:
            image = source.convert("RGBA")
        image.thumbnail((MAX_SIDE, MAX_SIDE))
        image.save(target, "WEBP", quality=85, method=4)
    except OSError as exc:
        print(f"Se omite {path}: {exc}")
        continue
    if target.stat().st_size >= path.stat().st_size:
        target.unlink()
