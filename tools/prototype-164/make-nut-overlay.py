"""PROTOTYPE #164: derive the nuts-only sprites from the filled and the empty feeder.

Usage: python tools/prototype-164/make-nut-overlay.py   (needs Pillow)

Copies a pixel of the filled feeder where it differs from the empty one, plus a border of 2 pixels,
where both are the same. The border keeps the edge exact when the game scales the sprite. The canvas
stays that of the feeder, so the overlay uses the shift and scale of the feeder.
"""
from pathlib import Path

from PIL import Image, ImageChops, ImageFilter

FOLDER = Path(__file__).parents[2] / "squirrel_madness/graphics/entities/structures"

for tier in ("wooden", "steel"):
    filled = Image.open(FOLDER / f"{tier}-feeder.png").convert("RGBA")
    empty = Image.open(FOLDER / f"empty-{tier}-feeder.png").convert("RGBA")
    # Per band, because the difference of the alpha bands is 0 everywhere.
    mask = Image.new("L", filled.size, 0)
    for band in ImageChops.difference(filled, empty).split():
        mask = ImageChops.lighter(mask, band)
    mask = mask.point(lambda value: 255 if value else 0).filter(ImageFilter.MaxFilter(5))

    nuts = Image.new("RGBA", filled.size, (0, 0, 0, 0))
    nuts.paste(filled, (0, 0), mask)
    nuts.save(FOLDER / f"{tier}-feeder-nuts.png")

    # A half-transparent pixel would be drawn twice, and the feeder would get darker there.
    twice = [pixel for pixel in nuts.get_flattened_data() if 0 < pixel[3] < 255]
    same = ImageChops.difference(Image.alpha_composite(empty, nuts), filled).getbbox(alpha_only=False) is None
    print(f"{tier}: box {nuts.getbbox()}, half-transparent {len(twice)}, empty + nuts == filled: {same}")
