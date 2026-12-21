"""Past election records for candidates, from Democracy Club's open data.

Called by build_data.py. Finds each candidate's Democracy Club person ID (from
`democracyClubId` in their content file, or by a unique first and last name
match among Green Party candidacies) and lists the contests they have stood in,
with votes, share of the vote and where they came.

Past results don't change, so ballot totals and election names are cached in
data/democracyclub-cache.json and only new ballots are downloaded. If Democracy
Club can't be reached, the previous records are kept.
"""
import csv
import io
import json
import os
import re
import sys
import urllib.request
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, "data", "democracyclub-cache.json")
EXPORT = "https://candidates.democracyclub.org.uk/data/export_csv/?format=csv&extra_fields=votes_cast&extra_fields=elected&"
ELECTIONS = "https://elections.democracyclub.org.uk/api/elections/"
PERSON = "https://candidates.democracyclub.org.uk/person/"
GREEN = "PP63"


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "green-selections-tracker"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8")


def rows(query):
    return list(csv.DictReader(io.StringIO(fetch(EXPORT + query))))


def name_key(name):
    words = re.sub(r"[^a-z ]", "", name.lower().replace("-", " ")).split()
    return (words[0], words[-1]) if words else None


def party_key(p):
    return "Labour" if p.startswith("Labour") else p


def ballot_summary(ballot_rows):
    """How a ballot was counted: every candidate in the order they came, the seats, and the ballots cast.

    Democracy Club doesn't give ballots cast. In a one-seat ballot it is the sum of the votes. Where
    several councillors are elected each voter has several votes, so ballots cast is estimated by
    counting each party once (its top candidate), and shares then add to more than 100%."""
    best = defaultdict(int)
    for r in ballot_rows:
        best[party_key(r["party_name"])] = max(best[party_key(r["party_name"])], int(r["votes_cast"] or 0))
    ranked = sorted(ballot_rows, key=lambda r: -int(r["votes_cast"] or 0))
    seats = sum(1 for r in ballot_rows if r["elected"] == "t") or 1
    return {
        "ballots": sum(best.values()) if seats > 1 else sum(int(r["votes_cast"] or 0) for r in ballot_rows),
        "seats": seats,
        "cands": [[r["person_id"], r["person_name"], r["party_name"], int(r["votes_cast"] or 0), r["elected"] == "t"]
                  for r in ranked],
    }


def election_name(election_id, cache):
    names = cache.setdefault("elections", {})
    if election_id not in names:
        kind = election_id.split(".")[0]
        if kind == "parl" and election_id.count(".") == 1:
            names[election_id] = "General election"
        else:
            try:
                d = json.loads(fetch(ELECTIONS + election_id + "/"))
                org = (d.get("organisation") or {}).get("official_name")
                title = d.get("election_title") or election_id
                names[election_id] = org if kind == "local" and org else title
            except Exception:
                return election_id
    return names[election_id]


def add_records(candidates, sources, previous):
    """Set candidate["record"] for each candidate. sources maps a candidate name to its democracyClubId field."""
    cache = json.load(open(CACHE, encoding="utf-8")) if os.path.exists(CACHE) else {}
    try:
        green = rows(f"party_id={GREEN}")
    except Exception as e:
        print(f"WARNING: Democracy Club unreachable ({e}), keeping previous records", file=sys.stderr)
        for c in candidates:
            if previous.get(c["name"]):
                c["record"] = previous[c["name"]]
        return

    by_name, by_person = defaultdict(set), defaultdict(list)
    for r in green:
        by_name[name_key(r["person_name"])].add(r["person_id"])
        by_person[r["person_id"]].append(r)

    ballots = cache.setdefault("ballots", {})
    wanted = {}
    for c in candidates:
        given = str(sources.get(c["name"]) or "").strip()
        m = re.search(r"(\d+)", given)
        if given.lower() == "none":
            continue
        if m:
            pid = m.group(1)
        else:
            ids = by_name.get(name_key(c["name"]), set())
            if len(ids) != 1:
                if len(ids) > 1:
                    print(f"WARNING: {c['name']} matches {len(ids)} Democracy Club people, set democracyClubId", file=sys.stderr)
                continue
            pid = next(iter(ids))
        wanted[c["name"]] = pid

    # Download full results for any ballot these candidates stood in that isn't cached yet.
    missing = {r["election_id"] for pid in wanted.values() for r in by_person.get(pid, [])
               if r["votes_cast"] and "cands" not in ballots.get(r["ballot_paper_id"], {})}
    for election_id in sorted(missing):
        try:
            grouped = defaultdict(list)
            for r in rows(f"election_id={election_id}"):
                grouped[r["ballot_paper_id"]].append(r)
            for b, rs in grouped.items():
                if any(r["votes_cast"] for r in rs):
                    ballots[b] = ballot_summary(rs)
        except Exception as e:
            print(f"WARNING: couldn't fetch {election_id} ({e})", file=sys.stderr)

    for c in candidates:
        pid = wanted.get(c["name"])
        if not pid:
            continue
        contests = []
        for r in sorted(by_person.get(pid, []), key=lambda r: r["election_date"], reverse=True):
            if r["cancelled_poll"] == "t":
                continue
            b = ballots.get(r["ballot_paper_id"], {})
            cands = b.get("cands", [])
            place = next((i + 1 for i, x in enumerate(cands) if x[0] == pid), None)
            contests.append({
                "date": r["election_date"],
                "ballot": r["ballot_paper_id"],
                "council": election_name(r["election_id"], cache),
                "ward": r["post_label"],
                "party": r["party_name"],
                "elected": (r["elected"] == "t") if cands else None,
                "place": place,
                "of": len(cands) or None,
                "result": {
                    "seats": b["seats"],
                    "ballots": b["ballots"],
                    # name, party, votes, elected, and 1 for the person the record is about
                    "candidates": [[x[1], x[2], x[3], x[4], int(x[0] == pid)] for x in cands],
                } if cands else None,
            })
        c["record"] = {"url": PERSON + pid, "contests": contests}

    # Keep only the ballots someone on the tracker stood in.
    used = {r["ballot_paper_id"] for pid in wanted.values() for r in by_person.get(pid, [])}
    cache["ballots"] = {k: v for k, v in ballots.items() if k in used}
    os.makedirs(os.path.dirname(CACHE), exist_ok=True)
    with open(CACHE, "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def general_election_2024(out_path):
    """Every candidate's votes at the 2024 general election, by constituency GSS code.
    A finished result never changes, so the file is downloaded once and then kept."""
    if os.path.exists(out_path):
        return  # delete the file to download it again
    try:
        data = rows("election_id=parl.2024-07-04&extra_fields=gss")
    except Exception as e:
        print(f"WARNING: couldn't fetch 2024 results ({e})", file=sys.stderr)
        return
    seats = {}
    for r in data:
        if r.get("gss") and r["votes_cast"]:
            seat = seats.setdefault(r["gss"], {"ballot": r["ballot_paper_id"], "candidates": []})
            seat["candidates"].append([r["person_name"], r["party_name"], int(r["votes_cast"]), r["elected"] == "t", r["person_id"]])
    for v in seats.values():
        v["candidates"].sort(key=lambda c: -c[2])
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(seats, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def names_by_day(election_ids, cache):
    """Fill in election names a polling day at a time: one request lists every council with an
    election that day, where asking about each election would take thousands."""
    names = cache.setdefault("elections", {})
    wanted = {e for e in election_ids if e not in names and not e.startswith("parl.")}
    for day in sorted({e.rsplit(".", 1)[-1] for e in wanted}):
        url = f"{ELECTIONS}?poll_open_date={day}&identifier_type=organisation&limit=200"
        while url:
            try:
                page = json.loads(fetch(url))
            except Exception as e:
                print(f"WARNING: couldn't list elections on {day} ({e})", file=sys.stderr)
                break
            for d in page["results"]:
                org = (d.get("organisation") or {}).get("official_name") or ""
                org = re.sub(r"^The ", "", org)
                kind = d["election_id"].split(".")[0]
                names[d["election_id"]] = org if kind == "local" and org else d.get("election_title") or d["election_id"]
            url = page.get("next")
            if url:
                url = url.replace("http://", "https://")


# Elections not run by a council, named by their kind. The post (region, force area) says where.
KINDS = {"senedd": "Senedd", "naw": "National Assembly for Wales", "europarl": "European Parliament",
         "mayor": "Mayor", "pcc": "Police and crime commissioner", "gla": "London Assembly",
         "sp": "Scottish Parliament", "nia": "Northern Ireland Assembly"}


def seat_histories(out_dir):
    """For every seat, the past contests of everyone who stood there at the 2024 general election,
    so any name in a seat's 2024 result can open the same history card as a tracker candidate.

    Writes out_dir/{gss}.json: {"people": {person_id: [[date, ballot, council, ward, party], ...]},
    "ballots": {ballot: {"seats": n, "ballots": n, "candidates": [[name, party, votes, elected, person_id]]}}}.
    A ballot is listed once even when several people in the seat stood in it. Files are only
    rewritten when they change. If Democracy Club can't be reached, the files stay as they are."""
    cache = json.load(open(CACHE, encoding="utf-8")) if os.path.exists(CACHE) else {}
    try:
        everything = rows("extra_fields=gss")
    except Exception as e:
        print(f"WARNING: Democracy Club unreachable ({e}), keeping seat histories", file=sys.stderr)
        return
    by_person, by_ballot = defaultdict(list), defaultdict(list)
    for r in everything:
        if r["cancelled_poll"] == "t":
            continue
        by_person[r["person_id"]].append(r)
        by_ballot[r["ballot_paper_id"]].append(r)
    seats = defaultdict(set)
    for r in everything:
        if r["election_id"] == "parl.2024-07-04" and r["gss"][:1] in ("E", "W"):
            seats[r["gss"]].add(r["person_id"])
    names_by_day({r["election_id"] for pids in seats.values() for pid in pids for r in by_person[pid]}, cache)
    names = cache["elections"]

    def council(election_id):
        if election_id in names:
            return names[election_id]
        if election_id.startswith("parl."):
            return "General election" if election_id.count(".") == 1 else "By-election"
        return KINDS.get(election_id.split(".")[0], election_id)

    counted = {}
    def count(b):
        if b not in counted:
            rs = by_ballot[b]
            counted[b] = ballot_summary(rs) if any(r["votes_cast"] for r in rs) else None
        return counted[b]

    os.makedirs(out_dir, exist_ok=True)
    written = 0
    for gss, pids in seats.items():
        people, ballots = {}, {}
        for pid in sorted(pids):
            contests = []
            for r in sorted(by_person[pid], key=lambda r: r["election_date"], reverse=True):
                b = r["ballot_paper_id"]
                contests.append([r["election_date"], b, council(r["election_id"]), r["post_label"], r["party_name"]])
                s = count(b)
                if s and b not in ballots:
                    ballots[b] = {"seats": s["seats"], "ballots": s["ballots"],
                                  "candidates": [[x[1], x[2], x[3], x[4], x[0]] for x in s["cands"]]}
            people[pid] = contests
        text = json.dumps({"people": people, "ballots": ballots}, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        path = os.path.join(out_dir, gss + ".json")
        if not os.path.exists(path) or open(path, encoding="utf-8").read() != text:
            with open(path, "w", encoding="utf-8") as f:
                f.write(text)
            written += 1
    with open(CACHE, "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    print(f"Seat histories: {len(seats)} seats, {written} files updated")
