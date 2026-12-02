"""One-off: build hdb/data/towns.geojson from URA Master Plan 2019 planning areas.

Source: URA, Master Plan 2019 Planning Area Boundary (No Sea), data.gov.sg
dataset d_4765db0e87b9c86336792efe8a1f7a66, Singapore Open Data Licence v1.0.
Boundaries are static, so the weekly Action does not rerun this script.
Requires: shapely (pip install shapely).
"""
import json
import sys
import time
import urllib.request
from pathlib import Path

from shapely.geometry import mapping, shape
from shapely.ops import unary_union

DATASET = "d_4765db0e87b9c86336792efe8a1f7a66"
OUT = Path(__file__).resolve().parents[1] / "data" / "towns.geojson"

# HDB town -> URA planning areas. 24 towns match by name.
SPECIAL = {
    "KALLANG/WHAMPOA": ["KALLANG"],
    # HDB's "Central Area" is not a URA planning area; approximate it with the
    # central planning areas that hold its HDB estates.
    "CENTRAL AREA": ["DOWNTOWN CORE", "OUTRAM", "ROCHOR", "MUSEUM",
                     "SINGAPORE RIVER", "MARINA SOUTH", "MARINA EAST", "STRAITS VIEW"],
}
HDB_TOWNS = ["ANG MO KIO", "BEDOK", "BISHAN", "BUKIT BATOK", "BUKIT MERAH", "BUKIT PANJANG",
             "BUKIT TIMAH", "CENTRAL AREA", "CHOA CHU KANG", "CLEMENTI", "GEYLANG", "HOUGANG",
             "JURONG EAST", "JURONG WEST", "KALLANG/WHAMPOA", "LIM CHU KANG", "MARINE PARADE",
             "PASIR RIS", "PUNGGOL", "QUEENSTOWN", "SEMBAWANG", "SENGKANG", "SERANGOON",
             "TAMPINES", "TOA PAYOH", "WOODLANDS", "YISHUN"]


def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "razakworkemail-hdb-dashboard"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def download():
    base = f"https://api-open.data.gov.sg/v1/public/api/datasets/{DATASET}"
    get_json(base + "/initiate-download")
    for _ in range(20):
        time.sleep(6)
        data = get_json(base + "/poll-download").get("data") or {}
        if data.get("url"):
            req = urllib.request.Request(data["url"], headers={"User-Agent": "razakworkemail-hdb-dashboard"})
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.load(r)
    sys.exit("planning area download did not complete")


def rounded(geom, nd=5):
    def r(c):
        if isinstance(c[0], (int, float)):
            return [round(c[0], nd), round(c[1], nd)]
        return [r(x) for x in c]
    g = mapping(geom)
    return {"type": g["type"], "coordinates": r(g["coordinates"])}


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else None
    gj = json.loads(Path(src).read_text()) if src else download()
    areas = {f["properties"]["PLN_AREA_N"]: (shape(f["geometry"]), f["properties"]["REGION_N"])
             for f in gj["features"]}
    used = set()
    feats = []
    for town in HDB_TOWNS:
        names = SPECIAL.get(town, [town])
        geom = unary_union([areas[n][0] for n in names]).buffer(0)
        used.update(names)
        feats.append({"type": "Feature",
                      "properties": {"town": town, "region": areas[names[0]][1], "ura_areas": names},
                      "geometry": rounded(geom.simplify(0.0003, preserve_topology=True))})
    for name, (geom, region) in sorted(areas.items()):
        if name in used:
            continue
        feats.append({"type": "Feature", "properties": {"town": None, "ura_area": name, "region": region},
                      "geometry": rounded(geom.simplify(0.0005, preserve_topology=True))})
    out = {"type": "FeatureCollection",
           "attribution": "Contains information from Master Plan 2019 Planning Area Boundary (No Sea), URA, "
                          "data.gov.sg, under the Singapore Open Data Licence v1.0",
           "features": feats}
    OUT.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes, {len(feats)} features)")


if __name__ == "__main__":
    main()
