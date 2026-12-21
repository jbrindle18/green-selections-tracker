"""Which Green local parties cover each constituency, from the party's own local party finder.

Run by hand now and then (local party areas rarely change):

    python scripts/build_local_parties.py [cache_dir] [directory_parties.json]

The finder at greenparty.org.uk/get-involved/find-your-local-party/ is backed by
data.greenparty.org.uk/api/. For each region it gives every local party's boundary
(regionalparty/{region id}/), and for a postcode it gives that postcode's local party with its
website (v1/{postcode}/). Each 2021 census neighbourhood (LSOA, about 1,600 people) is placed in
the local party whose boundary holds its centre, and counted towards the constituency it is in, so
a party's share of a seat is roughly its share of the seat's people.

Where the finder has no website for a party, the local party directory's link is used if one is
given (a JSON list of {name, links: {website}}), matched by name.

Each local party belongs to one of the party's regions (Wales is a region in the party's data, but
is the Wales Green Party, a national party: the site words it so).

Writes site/data/local-parties.json: {gss: {"local": [[name, website, share], ...], "regions":
[[name, website], ...]}}, local parties largest share first, regions in the order their local
parties come. Only party names and websites are kept.
"""

import ast
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from collections import defaultdict

from shapely.geometry import Point, shape
from shapely.strtree import STRtree

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "site", "data", "local-parties.json")
GP = "https://data.greenparty.org.uk/api/"
ONS = "https://services1.arcgis.com/ESMARspQHYMw9BZ9/arcgis/rest/services/"
UA = {"User-Agent": "green-selections-tracker"}
# One place in each of the party's regions in England and Wales, to learn the regions' ids.
REGION_OUTCODES = ["SW1A", "BN1", "BS1", "CB1", "NG1", "B1", "M1", "NE1", "LS1", "CF10"]
# Regional parties' websites, checked December 2026. The South East's (segreens.org.uk) didn't load.
REGION_SITES = {
    "London Green Party": "https://london.greenparty.org.uk/",
    "South West Green Party": "https://southwest.greenparty.org.uk/",
    "Eastern Green Party": "https://eastern.greenparty.org.uk/",
    "East Midlands Green Party": "https://eastmidlands.greenparty.org.uk/",
    "West Midlands Green Party": "https://westmidlands.greenparty.org.uk/",
    "North West Green Party": "https://northwest.greenparty.org.uk/",
    "North East Green Party": "https://northeast.greenparty.org.uk/",
    "Yorkshire & Humber Green Party": "https://yorkshireandhumber.greenparty.org.uk/",
    "Wales Green Party": "https://wales.greenparty.org.uk/",
}


def get(url, data=None, cache=None):
    if cache and os.path.exists(cache):
        return json.load(open(cache, encoding="utf-8"))
    body = json.dumps(data).encode() if data is not None else None
    headers = dict(UA, **({"Content-Type": "application/json"} if body else {}))
    for attempt in range(4):
        try:
            out = json.load(urllib.request.urlopen(urllib.request.Request(url, body, headers), timeout=120))
            break
        except Exception as e:
            if attempt == 3:
                raise
            print(f"  retrying {url[:80]} ({e})", file=sys.stderr)
            time.sleep(3 * (attempt + 1))
    if cache:
        with open(cache, "w", encoding="utf-8") as f:
            json.dump(out, f)
    return out


def arcgis(service, fields, cache):
    if cache and os.path.exists(cache):
        return json.load(open(cache, encoding="utf-8"))
    rows, offset = [], 0
    while True:
        q = urllib.parse.urlencode({"where": "1=1", "outFields": fields, "returnGeometry": "false",
                                    "orderByFields": "ObjectId" if "PCON" in service else "FID",
                                    "resultOffset": offset, "resultRecordCount": 2000, "f": "json"})
        res = get(f"{ONS}{service}/FeatureServer/0/query?{q}")
        rows += [f["attributes"] for f in res["features"]]
        if not res["features"] or not res.get("exceededTransferLimit"):
            break
        offset += len(res["features"])
    if cache:
        with open(cache, "w", encoding="utf-8") as f:
            json.dump(rows, f)
    return rows


def local_party(postcode):
    """The finder's answer for a postcode: (name, website, region id), or None."""
    try:
        d = get(f"{GP}v1/{urllib.parse.quote(postcode.replace(' ', ''))}/")
    except Exception:
        return None
    for v in d.get("constituencies", {}).values():
        if v.get("detailedType") == "Local Party":
            contact = (v.get("contact") or [{}])[0]
            parent = v.get("parent") or {}
            return v["name"], (contact.get("website") or "").strip() or None, parent.get("ID"), parent.get("Name")
    return None


def postcodes_near(points):
    """Nearest postcodes to (lon, lat) points, from postcodes.io, 100 at a time."""
    out = []
    for i in range(0, len(points), 100):
        batch = [{"longitude": x, "latitude": y, "limit": 3, "radius": 2000} for x, y in points[i:i + 100]]
        res = get("https://api.postcodes.io/postcodes", {"geolocations": batch})["result"]
        out += [[p["postcode"] for p in (r["result"] or [])] for r in res]
    return out


def norm(name):
    return " ".join(name.lower().replace("&", "and").replace("greens", "green party").split())


def tidy_url(url):
    url = (url or "").strip()
    if url and not url.startswith(("http://", "https://")):
        url = "https://" + url
    return url or None


def main(cache_dir=None, directory=None):
    c = (lambda name: os.path.join(cache_dir, name)) if cache_dir else (lambda name: None)
    if cache_dir:
        os.makedirs(cache_dir, exist_ok=True)
    seats = {s["code"] for s in json.load(open(os.path.join(ROOT, "site", "data", "data.json"), encoding="utf-8"))["seats"]}

    # 1. Every local party's boundary, region by region.
    regions = {}
    for outcode in REGION_OUTCODES:
        pc = get(f"https://api.postcodes.io/random/postcodes?outcode={outcode}")["result"]["postcode"]
        found = local_party(pc)
        if found and found[2]:
            regions[found[2]] = found[3]
        time.sleep(0.3)
    print(f"Regions: {len(regions)}")
    shapes, names, region_of = [], [], {}
    for rid in sorted(regions):
        for part in get(f"{GP}regionalparty/{rid}/", cache=c(f"region-{rid}.json")):
            g = part["geojson"]
            g = ast.literal_eval(g) if isinstance(g, str) else g
            geom = shape(g).buffer(0)
            if not geom.is_empty:
                shapes.append(geom)
                names.append(part["name"].strip())
                region_of[part["name"].strip()] = regions[rid]
        time.sleep(0.3)
    print(f"Local party areas: {len(shapes)} pieces, {len(set(names))} parties")
    tree = STRtree(shapes)

    # 2. Each neighbourhood to its local party and its constituency.
    centres = {r["LSOA21CD"]: (r["LONG"], r["LAT"]) for r in arcgis("LSOA_2021_EW_BSC_V4_RUC", "LSOA21CD,LAT,LONG", c("lsoa-centres.json"))}
    seat_of = {r["LSOA21CD"]: r["PCON24CD"] for r in arcgis("LSOA21_PCON24_LAD21_EW_LU", "LSOA21CD,PCON24CD", c("lsoa-pcon.json"))}
    counts, total, inside, unplaced = defaultdict(lambda: defaultdict(int)), defaultdict(int), defaultdict(list), []
    for lsoa, gss in seat_of.items():
        if gss not in seats or lsoa not in centres:
            continue
        pt = Point(centres[lsoa])
        total[gss] += 1
        hits = [i for i in tree.query(pt) if shapes[i].contains(pt)]
        if not hits:  # on a boundary line or a gap between areas: take the nearest
            hits = [tree.nearest(pt)]
            unplaced.append(lsoa)
        name = names[hits[0]]
        counts[gss][name] += 1
        inside[name].append(centres[lsoa])
    print(f"Neighbourhoods: {sum(total.values())} in {len(total)} seats, {len(unplaced)} placed by nearest area")

    # 3. Each party's website, by asking the finder about a postcode inside its area.
    sites = json.load(open(c("sites.json"), encoding="utf-8")) if cache_dir and os.path.exists(c("sites.json")) else {}
    for name, pts in sorted(inside.items()):
        if name in sites:
            continue
        sample = [pts[i * len(pts) // 3] for i in range(min(3, len(pts)))]
        for pcs in postcodes_near(sample):
            found = next((f for f in (local_party(p) for p in pcs[:1]) if f and f[0].strip() == name), None)
            time.sleep(0.3)
            if found:
                sites[name] = found[1]
                break
        else:
            sites[name] = None
            print(f"  no website found for {name}", file=sys.stderr)
    if cache_dir:
        with open(c("sites.json"), "w", encoding="utf-8") as f:
            json.dump(sites, f)

    if directory:
        known = {norm(p["name"]): (p.get("links") or {}).get("website") for p in json.load(open(directory, encoding="utf-8")) if not p.get("former")}
        for name in sites:
            if not sites[name] and known.get(norm(name)):
                sites[name] = known[norm(name)]
                print(f"  website for {name} from the directory")
    sites = {n: tidy_url(u) for n, u in sites.items()}
    print("No website:", ", ".join(sorted(n for n in inside if not sites.get(n))) or "none")

    out = {}
    for gss in sorted(counts):
        local = sorted(([n, sites.get(n), round(k / total[gss], 2)] for n, k in counts[gss].items()), key=lambda x: (-x[2], x[0]))
        regs = list(dict.fromkeys(region_of[n] for n, _, share in local if share >= 0.05 or n == local[0][0]))
        out[gss] = {"local": local, "regions": [[r, REGION_SITES.get(r)] for r in regs]}
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    print(f"Local parties: {len(out)} of {len(seats)} seats, {len(inside)} parties")


if __name__ == "__main__":
    main(*sys.argv[1:3])
