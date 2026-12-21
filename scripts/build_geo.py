"""Constituency shapes for the map view, from the ONS July 2024 boundaries.

Downloads the ultra generalised (BUC) boundaries for England and Wales, projects them, simplifies
them and writes site/data/geo.json: {"box": [x, y, w, h], "seats": {gss: svg path}}. Boundaries
only change at a review, so the file is made once and kept. Delete it to make it again.

Usage: python3 scripts/build_geo.py [local.geojson]
"""
import json
import math
import os
import sys
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "site", "data", "geo.json")
SOURCE = ("https://services1.arcgis.com/ESMARspQHYMw9BZ9/arcgis/rest/services/"
          "Westminster_Parliamentary_Constituencies_July_2024_Boundaries_UK_BUC/FeatureServer/0/query?")
HEIGHT = 600  # map units, about the size of the hex map so zoom and strokes match
TOLERANCE = 0.25  # in map units: small enough to keep London's seats recognisable when zoomed in


def download():
    feats, offset = [], 0
    while True:
        q = urllib.parse.urlencode({"where": "PCON24CD LIKE 'E%' OR PCON24CD LIKE 'W%'", "outFields": "PCON24CD",
                                    "outSR": 4326, "geometryPrecision": 4, "resultOffset": offset, "f": "geojson"})
        req = urllib.request.Request(SOURCE + q, headers={"User-Agent": "green-selections-tracker"})
        with urllib.request.urlopen(req, timeout=120) as r:
            page = json.load(r)["features"]
        feats += page
        if len(page) < 1000:
            return feats
        offset += len(page)


def simplify(pts, tol):
    """Douglas-Peucker."""
    if len(pts) < 3:
        return pts
    (x1, y1), (x2, y2) = pts[0], pts[-1]
    dx, dy = x2 - x1, y2 - y1
    length = math.hypot(dx, dy) or 1e-9
    i, dmax = 0, 0
    for j in range(1, len(pts) - 1):
        d = abs(dy * pts[j][0] - dx * pts[j][1] + x2 * y1 - y2 * x1) / length
        if d > dmax:
            i, dmax = j, d
    if dmax <= tol:
        return [pts[0], pts[-1]]
    return simplify(pts[:i + 1], tol)[:-1] + simplify(pts[i:], tol)


def main():
    if os.path.exists(OUT):
        return
    feats = json.load(open(sys.argv[1]))["features"] if len(sys.argv) > 1 else download()
    k = math.cos(math.radians(52.5))  # a simple equirectangular projection, true at the middle of England
    rings = {}
    for f in feats:
        code = f["properties"]["PCON24CD"]
        g = f["geometry"]
        polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
        rings[code] = [[(p[0] * k, -p[1]) for p in ring] for poly in polys for ring in poly]
    xs = [p[0] for rs in rings.values() for r in rs for p in r]
    ys = [p[1] for rs in rings.values() for r in rs for p in r]
    x0, y0 = min(xs), min(ys)
    scale = HEIGHT / (max(ys) - y0)
    seats = {}
    for code, rs in rings.items():
        d = ""
        for ring in rs:
            ring = [((x - x0) * scale, (y - y0) * scale) for x, y in ring]
            # A closed ring starts and ends on the same point, so split it at its farthest point first.
            far = max(range(len(ring)), key=lambda j: math.dist(ring[0], ring[j]))
            pts = simplify(ring[:far + 1], TOLERANCE)[:-1] + simplify(ring[far:], TOLERANCE)
            if len(pts) < 4:
                continue
            d += "M" + "L".join(f"{x:.1f} {y:.1f}" for x, y in pts) + "Z"
        if d:
            seats[code] = d
    box = [0, 0, round((max(xs) - x0) * scale, 1), HEIGHT]
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump({"box": box, "seats": seats}, f, separators=(",", ":"), sort_keys=True)
    print(f"Wrote {len(seats)} constituency shapes to {OUT}")


if __name__ == "__main__":
    main()
