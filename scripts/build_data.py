"""Build site/data/data.json from the tracker's files in this repo.

The tracker covers selections for the next general election only.

  data/seats.json              every England and Wales seat (code, name, nation)
  content/selections/*.json    one file per seat with selection news
  content/candidates/*.json    one file per publicly announced candidate

The selections and candidates files are edited on the site's /admin/ page
(Sveltia CMS) or by the daily candidate hub check's pull requests.
Standard library only.
"""
import glob
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dc_records  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "site", "data", "data.json")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

SEAT_STATUSES = [
    "No news yet", "Timetable announced", "Nominations open", "Nominations closed", "Hustings",
    "Ballot open", "Selected", "Paused", "Not standing",
]
CAND_STATUSES = [
    "Declared", "Shortlisted", "Selected", "Not selected", "Withdrawn",
]
def photo(v, where, warnings):
    """A photo path inside site/ (e.g. photos/name.jpg); blank if the file isn't there."""
    v = (v or "").strip().lstrip("/")
    if v.startswith("site/"):
        v = v[5:]
    if v and not os.path.isfile(os.path.join(ROOT, "site", v)):
        warnings.append(f"{where}: photo '{v}' not found, left out")
        return ""
    return v


def close_time(v, where):
    v = (v or "").strip()
    if v and not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", v):
        print(f"Warning: {where}: closing time '{v}' isn't HH:MM (24-hour); ignored.")
        return ""
    return v


DATE_KEYS = ["nomOpen", "nomClose", "hustings", "ballotOpen", "ballotClose", "result"]
CAMPAIGNING = ["allowed", "not allowed", "not known"]

warnings = []


def read_folder(name):
    out = []
    for path in sorted(glob.glob(os.path.join(ROOT, "content", name, "*.json"))):
        try:
            d = json.load(open(path, encoding="utf-8"))
        except ValueError as e:
            warnings.append(f"{name}/{os.path.basename(path)}: not valid JSON ({e}), left out")
            continue
        d["_file"] = f"{name}/{os.path.basename(path)}"
        out.append(d)
    return out


def clean(v):
    return (v or "").strip()


def date(v, where):
    v = clean(str(v or ""))[:10]
    if not v:
        return ""
    if DATE_RE.match(v):
        return v
    # Accept DD/MM/YYYY, which a UK-locale sheet may export.
    m = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4})$", v)
    if m:
        return f"{m.group(3)}-{int(m.group(2)):02d}-{int(m.group(1)):02d}"
    warnings.append(f"{where}: date '{v}' is not YYYY-MM-DD, left out")
    return ""


def url(v, where):
    v = clean(v)
    if v and not v.startswith(("http://", "https://")):
        warnings.append(f"{where}: source '{v}' is not a link, left out")
        return ""
    return v


def git(*args):
    return subprocess.run(["git", "-C", ROOT, *args], capture_output=True, text=True, check=True).stdout


def json_at(rev, path):
    """A content file as it was at a commit, or None if it didn't exist (or isn't valid JSON)."""
    try:
        return json.loads(git("show", f"{rev}:{path}"))
    except (subprocess.CalledProcessError, ValueError):
        return None


def long_date(d):
    try:
        x = datetime.strptime(date(d, "change")[:10], "%Y-%m-%d")
    except ValueError:
        return ""
    return f"{x.day} {x.strftime('%B')}"


def join_names(names):
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]


def selection_change(old, new):
    """Plain sentences for what changed in a seat's selection file."""
    if new is None:
        return []
    old = old or {}
    get = lambda d, k: clean(str(d.get(k) or ""))
    out = []
    changed = lambda k: get(new, k) != get(old, k) and long_date(get(new, k))
    status = get(new, "status")
    if status != get(old, "status") and status and not (status == "Selected" and get(new, "selected")):
        out.append(f"Stage {'changed' if old else 'set'} to {status}.")

    def span(label, a, b):
        da, db = long_date(get(new, a)), long_date(get(new, b))
        if da and db and (changed(a) or changed(b)):
            if da.split()[1] == db.split()[1]:
                da = da.split()[0]
            out.append(f"{label} {da} to {db}.")
        elif changed(a):
            out.append(f"{label} open {da}." if label != "Ballot" else f"Ballot opens {da}.")
        elif changed(b):
            out.append(f"{label} close {db}." if label != "Ballot" else f"Ballot closes {db}.")
    span("Nominations", "nomOpen", "nomClose")
    span("Ballot", "ballotOpen", "ballotClose")
    if changed("result") and get(new, "result") != get(new, "ballotClose"):
        out.append(f"Result due {long_date(get(new, 'result'))}.")
    if get(new, "selected") != get(old, "selected") and get(new, "selected"):
        out.append(f"{get(new, 'selected')} selected.")
    if get(new, "campaigning") != get(old, "campaigning") and get(new, "campaigning") in ("allowed", "not allowed"):
        out.append(f"Campaigning {get(new, 'campaigning')}.")
    note = get(new, "notes")
    if note != get(old, "notes") and note and len(note) <= 160:
        out.append(note if note.endswith(".") else note + ".")
    return out


def recent_changes(code_by_name, limit=200):
    """What changed in content/, newest first, from the git history.

    Each entry is one seat on one commit, written as plain sentences. Needs the full
    history (fetch-depth: 0 in the publish workflow); returns [] without git.
    """
    try:
        log = git("log", "-n", "400", "--no-renames", "--format=%x00%H %cs", "--name-status", "--", "content/")
    except (OSError, subprocess.CalledProcessError):
        return []
    entries = []
    for block in log.split("\x00")[1:]:
        lines = [l for l in block.splitlines() if l.strip()]
        sha, day = lines[0].split()
        by_seat = {}  # seat code -> {"text": [...], "added": [...], "source": ""}
        for line in lines[1:]:
            kind, path = line.split("\t", 1)
            folder = path.split("/")[1] if path.count("/") >= 2 else ""
            new = None if kind == "D" else json_at(sha, path)
            old = None if kind == "A" else json_at(sha + "^", path)
            doc = new or old or {}
            code = code_by_name.get(clean(doc.get("seat")).lower())
            if not code:
                continue
            e = by_seat.setdefault(code, {"text": [], "added": [], "moved": {}, "source": ""})
            if folder == "selections":
                e["text"] += selection_change(old, new)
                e["source"] = e["source"] or clean(doc.get("source"))
            elif folder == "candidates":
                name = clean(doc.get("name"))
                if not name:
                    continue
                if new is None:
                    e["text"].append(f"Removed {name}.")
                elif old is None:
                    e["added"].append(name)
                elif clean(new.get("status")) != clean(old.get("status")):
                    e["moved"].setdefault(clean(new.get("status")).lower(), []).append(name)
                if new is not None:
                    e["source"] = e["source"] or clean(new.get("source")) or clean(new.get("social"))
        for code, e in by_seat.items():
            text = list(e["text"])
            for status, names in e["moved"].items():
                text.append(f"{join_names(sorted(names))} {'is' if len(names) == 1 else 'are'} now {status}.")
            if e["added"]:
                n = len(e["added"])
                text.insert(0, f"Added {join_names(sorted(e['added']))} as {'a candidate' if n == 1 else 'candidates'}.")
            if text:
                src = e["source"] if e["source"].startswith(("http://", "https://")) else ""
                entries.append({"date": day, "code": code, "text": " ".join(text), "source": src})
        if len(entries) >= limit:
            break
    return entries[:limit]


def main():
    hex_doc = json.load(open(os.path.join(ROOT, "data", "hexes.json"), encoding="utf-8"))
    hexes = hex_doc["hexes"]
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(os.path.join(os.path.dirname(OUT), "hexes.json"), "w", encoding="utf-8") as f:
        json.dump(hex_doc, f, separators=(",", ":"))

    base = json.load(open(os.path.join(ROOT, "data", "seats.json"), encoding="utf-8"))
    green24 = json.load(open(os.path.join(ROOT, "data", "green-2024.json"), encoding="utf-8"))["share"]
    by_name = {b["name"].lower(): b for b in base}
    news = {}
    for d in read_folder("selections"):
        where = d["_file"]
        seat = by_name.get(clean(d.get("seat")).lower())
        if not seat:
            warnings.append(f"{where}: unknown seat '{d.get('seat')}', left out")
            continue
        if seat["code"] in news:
            warnings.append(f"{where}: second file for {seat['name']}, left out")
            continue
        news[seat["code"]] = d

    seats = []
    for b in base:
        code = b["code"]
        if code not in hexes:
            warnings.append(f"seats.json: unknown code {code}")
            continue
        d = news.get(code, {})
        where = d.get("_file", code)
        status = clean(d.get("status")) or "No news yet"
        if status not in SEAT_STATUSES:
            warnings.append(f"{where}: unknown status '{status}', shown as No news yet")
            status = "No news yet"
        camp = clean(d.get("campaigning")) or "not known"
        if camp not in CAMPAIGNING:
            camp = "not known"
        seats.append({
            "code": code,
            "name": b["name"],
            "nation": b["nation"],
            "region": hexes[code]["region"],
            "green2024": green24.get(code),
            "status": status,
            "selected": clean(d.get("selected")),
            "dates": {k: date(d.get(k), f"{where} {k}") for k in DATE_KEYS},
            "nomCloseTime": close_time(d.get("nomCloseTime"), where),
            "nomOpenTime": close_time(d.get("nomOpenTime"), where),
            "campaigning": camp,
            "method": clean(d.get("method")),
            "source": url(d.get("source"), where),
            "notes": clean(d.get("notes")),
            "lastChecked": date(d.get("lastChecked"), f"{where} lastChecked"),
        })

    code_by_name = {b["name"].lower(): b["code"] for b in base}
    candidates = []
    for d in read_folder("candidates"):
        where = d["_file"]
        name = clean(d.get("name"))
        code = code_by_name.get(clean(d.get("seat")).lower())
        if not code or not name:
            warnings.append(f"{where}: missing name or unknown seat '{d.get('seat')}', left out")
            continue
        status = clean(d.get("status"))
        if status not in CAND_STATUSES:
            warnings.append(f"{where}: unknown status '{status}', shown as Declared")
            status = "Declared"
        candidates.append({
            "code": code,
            "name": name,
            "status": status,
            "announced": date(d.get("announced"), where),
            "added": date(d.get("added"), where) or date(d.get("announced"), where),
            "source": url(d.get("source"), where),
            "social": url(d.get("social"), where),
            "photo": photo(d.get("photo"), where, warnings),
            "greensOrganise": bool(d.get("greensOrganise")),
            "greensOrganiseSource": url(d.get("greensOrganiseSource"), where),
            "notes": clean(d.get("notes")),
        })
    candidates.sort(key=lambda c: (c["announced"], c["name"]))

    # Past contests from Democracy Club. Keep the last build's records if it can't be reached.
    previous = {}
    if os.path.exists(OUT):
        previous = {c["name"]: c.get("record") for c in json.load(open(OUT, encoding="utf-8")).get("candidates", [])}
    sources = {clean(d.get("name")): d.get("democracyClubId") for d in read_folder("candidates")}
    dc_records.add_records(candidates, sources, previous)
    dc_records.general_election_2024(os.path.join(ROOT, "site", "data", "results-2024.json"))
    dc_records.seat_histories(os.path.join(ROOT, "site", "data", "history"))

    data = {
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
        "seatStatuses": SEAT_STATUSES,
        "seats": seats,
        "candidates": candidates,
        "changes": recent_changes(code_by_name),
    }
    for w in warnings:
        print("WARNING:", w, file=sys.stderr)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    # Only rewrite when content changed, so scheduled runs don't make empty commits.
    body = {k: v for k, v in data.items() if k != "updated"}
    if os.path.exists(OUT):
        old = json.load(open(OUT, encoding="utf-8"))
        if {k: v for k, v in old.items() if k != "updated"} == body:
            print("No changes.")
            return
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print(f"Wrote {len(seats)} seats, {len(candidates)} candidates.")


if __name__ == "__main__":
    main()
