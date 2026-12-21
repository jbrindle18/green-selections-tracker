// Green selections tracker: renders site/data/data.json.
// Three views on one page: home (#/), a seat (#/seat/peckham) and a suggestion form (#/suggest/peckham).
const CONFIG = {
  // Google Form the suggestion form posts to (answers land in Joe's Google account).
  formAction: "https://docs.google.com/forms/d/e/1FAIpQLSdn7-lSdZ2cYkL5gXbe51pSIrzwHip1F1RpgJAZ106i8pGReQ/formResponse",
  formFields: { seat: "entry.454403350", details: "entry.1912394778", links: "entry.1991194296" },
  upcomingDays: 30,
  pageSize: 15,
  changesShown: 8,
};

const DATE_LABELS = {
  nomOpen: "Nominations open",
  nomClose: "Nominations close",
  hustings: "Hustings",
  ballotOpen: "Ballot opens",
  ballotClose: "Ballot closes",
  result: "Result announced",
};
// The same dates, as they read after a seat's name ("Peckham nominations close").
const DATE_VERBS = {
  nomOpen: ["nominations open", "Nominations open in"],
  nomClose: ["nominations close", "Nominations close in"],
  hustings: ["hustings", "Hustings in"],
  ballotOpen: ["ballot opens", "Ballots open in"],
  ballotClose: ["ballot closes", "Ballots close in"],
  result: ["result due", "Results due in"],
};
const HUB = "members25.greenparty.org.uk";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const today = new Date().toISOString().slice(0, 10);
const asDate = (d) => new Date(d + "T12:00:00");
const fmtLong = (d) => d ? asDate(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", ...(d.slice(0, 4) !== today.slice(0, 4) && { year: "numeric" }) }) : "";
const fmtShort = (d) => asDate(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(d.slice(0, 4) !== today.slice(0, 4) && { year: "numeric" }) });
const fmtDay = (d) => asDate(d).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
const safeUrl = (u) => /^https?:\/\//.test(u || "") ? u : "";
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const listWords = (a) => a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
const slugOf = (name) => name.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

let DATA, HEX, bySeat, bySlug, candBySeat;
const state = { status: "", showAll: false, shown: CONFIG.pageSize, changesShown: CONFIG.changesShown, sel: null, mapView: localStorage.getItem("mapView") === "geo" ? "geo" : "hex" };

async function load() {
  const [data, hex] = await Promise.all([
    fetch("data/data.json", { cache: "no-cache" }).then((r) => r.json()),
    fetch("data/hexes.json").then((r) => r.json()),
  ]);
  DATA = data; HEX = hex.hexes;
  DATA.changes ||= [];
  applyDeadlines();
  bySeat = new Map(DATA.seats.map((s) => [s.code, s]));
  bySlug = new Map(DATA.seats.map((s) => [slugOf(s.name), s]));
  candBySeat = new Map();
  for (const c of DATA.candidates) {
    if (!candBySeat.has(c.code)) candBySeat.set(c.code, []);
    candBySeat.get(c.code).push(c);
  }
  const dl = $("#seat-names");
  for (const s of [...DATA.seats].sort((a, b) => a.name.localeCompare(b.name))) dl.append(new Option(s.name));
  state.sel = defaultSeat()?.code || null;
  renderHome();
  route();
  // Which local parties cover each seat (scripts/build_local_parties.py). Not needed to draw the page,
  // so it loads after, and the open panel or seat page fills it in when it arrives.
  fetch("data/local-parties.json").then((r) => r.json()).then((lp) => {
    LOCAL = lp;
    document.querySelectorAll("[data-local-parties]").forEach((el) => { el.outerHTML = localPartiesRow(el.dataset.localParties); });
  }).catch(() => {});
}

// The Green local parties covering a seat, from the party's own local party finder. A party
// covering only a sliver of the seat (under 5% of its people) is left out.
let LOCAL = null;
// Then the regional party, or for Wales the national party, the Wales Green Party.
function localPartiesRow(code) {
  if (!LOCAL) return `<span data-local-parties="${code}" hidden></span>`;
  const { local = [], regions = [] } = LOCAL[code] || {};
  const list = local.filter((x) => x[2] >= 0.05);
  const link = (name, url) => (url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(name)}</a>` : esc(name));
  const one = list.length === 1;
  const page = (name) => `<a class="lp-page" href="https://eugene-mccarthy.github.io/find-my-local-party/#/party/${name.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}" target="_blank" rel="noopener" aria-label="Councillors and contacts for ${esc(name)}">Councillors and contacts</a>`;
  const item = ([name, url, share]) => `<li>${link(name, url)}${one ? "" : ` <span class="lp-share">${share >= 0.95 ? "almost all" : `about ${Math.round(share * 100)}%`}</span>`} ${page(name)}</li>`;
  const wales = regions.filter(([name]) => /^wales\b/i.test(name)), england = regions.filter((r) => !wales.includes(r));
  const regionRow = (label, rs) => (rs.length ? `<dt>${label}${rs.length > 1 ? "s" : ""}</dt><dd><ul class="lp">${rs.map(([n, u]) => `<li>${link(n, u)}</li>`).join("")}</ul></dd>` : "");
  return (list.length ? `<dt>${one ? "Local party" : "Local parties"}</dt><dd><ul class="lp">${list.map(item).join("")}</ul></dd>` : "")
    + regionRow("Regional party", england) + regionRow("National party", wales);
}

// ---------- Deadlines (UK time) ----------
// Close a selection on the site the moment its deadline passes, rather than waiting for
// the next data update. No time given = end of that day.
function londonTime(dateStr, timeStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm] = (timeStr || "23:59").split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm, timeStr ? 0 : 59);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const asLondon = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return new Date(guess - (asLondon - guess));
}
let deadlineTimer;
function applyDeadlines() {
  const now = Date.now();
  let next = Infinity;
  for (const s of DATA.seats) {
    if (s.status === "Timetable announced" && s.dates.nomOpen) {
      const o = londonTime(s.dates.nomOpen, s.nomOpenTime || "00:00").getTime();
      if (o <= now) s.status = "Nominations open"; else next = Math.min(next, o);
    }
    if (s.status !== "Nominations open" || !s.dates.nomClose) continue;
    const t = londonTime(s.dates.nomClose, s.nomCloseTime).getTime();
    if (t <= now) s.status = "Nominations closed";
    else next = Math.min(next, t);
  }
  clearTimeout(deadlineTimer);
  if (next - now < 864e5) deadlineTimer = setTimeout(() => { applyDeadlines(); renderHome(); route(); }, next - now + 1000);
}
function closesIn(s) {
  if (s.status !== "Nominations open" || !s.dates.nomClose) return "";
  const ms = londonTime(s.dates.nomClose, s.nomCloseTime).getTime() - Date.now();
  if (ms <= 0 || ms > 2 * 864e5) return "";
  const mins = Math.round(ms / 6e4), hrs = Math.round(ms / 36e5);
  return ` <span class="countdown">in ${mins < 60 ? plural(mins, "minute") : plural(hrs, "hour")}</span>`;
}
const fmtTime = (t) => {
  if (!t) return "";
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}${m ? ":" + String(m).padStart(2, "0") : ""}${h < 12 ? "am" : "pm"}`;
};

// ---------- Helpers ----------
const hasNews = (s) => s.status !== "No news yet" || candBySeat.has(s.code);
const stage = (st) => `<span class="stage" data-s="${esc(st)}"><span class="sw"></span>${esc(st === "No news yet" ? "No news" : st)}</span>`;
const seatLink = (s, cls = "seatname") => `<a class="${cls}" href="#/seat/${slugOf(s.name)}">${esc(s.name)}</a>`;
const greenVote = (s) => s.green2024 == null ? "" : `${s.green2024.toFixed(1)}%`;
const seatSub = (s) => `${esc(s.region)}. ${s.green2024 == null ? "No Green result here in 2024." : `Greens won ${greenVote(s)} here in 2024.`}`;
const sourceLink = (u) => !safeUrl(u) ? "" : u.includes(HUB) ? `<a href="${esc(u)}" target="_blank" rel="noopener">Party candidate hub</a> (members)` : `<a href="${esc(u)}" target="_blank" rel="noopener">Source</a>`;

function nextDate(seat) {
  const upcoming = Object.entries(seat.dates).filter(([, d]) => d && d >= today).sort((a, b) => a[1].localeCompare(b[1]));
  return upcoming[0] ? { key: upcoming[0][0], date: upcoming[0][1] } : null;
}
function upcomingEvents() {
  const until = new Date(Date.now() + CONFIG.upcomingDays * 864e5).toISOString().slice(0, 10);
  const ev = [];
  for (const s of DATA.seats) for (const [k, d] of Object.entries(s.dates)) if (d && d >= today && d <= until) ev.push({ seat: s, key: k, date: d });
  return ev.sort((a, b) => a.date.localeCompare(b.date) || a.seat.name.localeCompare(b.seat.name));
}
// The seat shown in the panel before anyone picks one: the next deadline, else the latest change.
function defaultSeat() {
  const ev = upcomingEvents().find((e) => e.key === "nomClose") || upcomingEvents()[0];
  if (ev) return ev.seat;
  const ch = DATA.changes[0];
  return ch ? bySeat.get(ch.code) : null;
}
function statusCounts() {
  const counts = new Map(DATA.seatStatuses.map((s) => [s, 0]));
  for (const s of DATA.seats) counts.set(s.status, (counts.get(s.status) || 0) + 1);
  return [...counts].filter(([, n]) => n > 0);
}
// Candidates, one per line. Each name opens the seat page and shows a card of past contests on hover or focus.
// With `fold`, only the first three show, with a button for the rest.
function candidateNames(s, { fold = false } = {}) {
  const c = candBySeat.get(s.code) || [];
  const chosen = s.selected && c.find((x) => x.name === s.selected);
  const list = s.selected ? [chosen || { name: s.selected }] : c;
  if (!list.length) return `<span class="none">None yet</span>`;
  const shown = fold && list.length > 3 ? 3 : list.length;
  const item = (x, i) => `<li${i >= shown ? " hidden" : ""}><a class="cand-name${s.selected ? " won" : ""}" href="#/seat/${slugOf(s.name)}" data-cand="${esc(x.name)}">${esc(x.name)}</a></li>`;
  const more = list.length - shown;
  return `<ul class="cand-list">${list.map(item).join("")}${more ? `<li><button type="button" class="more-cands" aria-expanded="false">… ${more} more</button></li>` : ""}</ul>`;
}

// ---------- Past contests (Democracy Club) ----------
// Drawn as Cadrify draws them (ui/ElectionHistoryCard): a line for each election someone
// contested, with the date, the ward and council, their party, a medal for where they came and
// a tick or a cross. Resting on a line opens how that ballot was counted: a bar for each
// candidate in their party's colour, scaled to the top vote, with the share and a tick for each elected.
const PARTIES = [
  [/^labour/i, "LAB", "Labour", "#E4003B"],
  [/^conservative/i, "CON", "Conservative", "#0087DC"],
  [/^liberal democrat/i, "LDM", "Lib Dem", "#FAA61A"],
  [/^green/i, "GRN", "Green", "#02A95B"],
  [/^reform/i, "RFM", "Reform UK", "#12B6CF"],
  [/^plaid/i, "PLC", "Plaid Cymru", "#005B54"],
  [/^scottish national/i, "SNP", "SNP", "#FDF38E"],
  [/uk independence/i, "UKIP", "UKIP", "#70147A"],
  [/^workers party/i, "WPB", "Workers Party", "#FE0000"],
  [/trade unionist and socialist/i, "TUSC", "TUSC", "#D60000"],
  [/^(independent|)$/i, "IND", "Independent", "#94A3B8"],
];
const SLATE = "#5C6678";
function party(name) {
  const p = String(name || "").trim();
  const hit = PARTIES.find(([re]) => re.test(p));
  if (hit) return { code: hit[1], short: hit[2], colour: hit[3], name: p || "Independent" };
  const short = p.replace(/\s*\([^)]*\)\s*$/, "").replace(/^The /, "").replace(/\s+Party$/i, "").trim() || p;
  const words = short.split(/\s+/).filter((w) => !/^(the|of|and|for|party)$/i.test(w));
  const code = (words.length > 1 ? words.map((w) => w[0]).join("").slice(0, 4) : (words[0] || "").slice(0, 3)).toUpperCase();
  return { code: code || "OTH", short, colour: SLATE, name: p };
}
// Ink or white on a fill, whichever reads (Cadrify lib/colours textOn).
function textOn(hex) {
  const h = hex.replace("#", "");
  const ch = (i) => { const v = parseInt(h.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(0) + 0.7152 * ch(2) + 0.0722 * ch(4) > 0.4 ? "#0E1A2B" : "#FFFFFF";
}
const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");
const fmtNum = (n) => n.toLocaleString("en-GB");
const dmy = (iso) => iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4);
const BALLOT = "https://candidates.democracyclub.org.uk/elections/";
const icon = (d, size = 11, stroke = 2.5) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const TICK = "M20 6 9 17l-5-5", CROSS = "M18 6 6 18M6 6l12 12";
const EXTERNAL = `<svg class="ext" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>`;
// Where they came: gold, silver, bronze, and an outline below third. The words beside it say the same.
const medal = (place) => `<svg class="medal" data-rank="${place <= 3 ? place : "other"}" viewBox="0 0 16 18" width="12" height="14" aria-hidden="true"><path class="ribbon" d="M4.2 1 7 7.2M11.8 1 9 7.2"/><circle class="disc" cx="8" cy="11.4" r="4.6"/></svg>`;

const candByName = (name) => DATA.candidates.find((x) => x.name === name);
// Anyone whose elections a card can show: a tracked candidate by name, or someone who stood in a
// seat's 2024 general election by "dc:" and their Democracy Club id (see renderResults2024).
const OTHERS = new Map();
const person = (key) => OTHERS.get(key) || candByName(key);

// A record in the tracker's shape from a seat's history file (scripts/dc_records.py seat_histories).
function dcRecord(pid, hist) {
  const contests = (hist.people[pid] || []).map(([date, ballot, council, ward, partyName]) => {
    const c = { date, ballot, council, ward, party: partyName, elected: null };
    const b = hist.ballots[ballot], i = b ? b.candidates.findIndex((x) => x[4] === pid) : -1;
    if (i < 0) return c;
    return { ...c, elected: b.candidates[i][3], place: i + 1, of: b.candidates.length,
      result: { seats: b.seats, ballots: b.ballots, candidates: b.candidates.map((x) => [x[0], x[1], x[2], x[3], x[4] === pid ? 1 : 0]) } };
  });
  return { url: `https://candidates.democracyclub.org.uk/person/${pid}`, contests };
}
const pastContests = (r) => (r ? r.contests.filter((x) => x.date <= today) : []);

function contestRow(c, i) {
  const p = party(c.party);
  const where = [c.ward, c.council].filter(Boolean).join(", ");
  const placeTitle = c.place ? [`Came ${ordinal(c.place)}${c.of ? ` of ${c.of}` : ""}`, ...(c.result ? (() => {
    const me = c.result.candidates.find((x) => x[4]);
    return me ? [`${fmtNum(me[2])} votes`, `${(100 * me[2] / c.result.ballots).toFixed(1)}%`] : [];
  })() : [])].join(", ") : c.date > today ? "Not yet held" : "No count on file";
  const result = c.elected == null ? `<span></span>`
    : `<span class="hc-result"${c.elected ? " data-won" : ""} role="img" aria-label="${c.elected ? "Elected" : "Not elected"}" title="${c.elected ? "Elected" : "Not elected"}">${icon(c.elected ? TICK : CROSS)}</span>`;
  const cells = `<span class="hc-date">${dmy(c.date)}</span>
    <span class="hc-where" title="${esc(where)}"><b>${esc(c.ward || c.council)}</b>${c.ward && c.council ? `<small>${esc(c.council)}</small>` : ""}</span>
    <span class="hc-party" title="${esc(p.name)}"><i style="background:${p.colour}"></i><span>${esc(p.short)}</span></span>
    <span class="hc-place" title="${esc(placeTitle)}">${c.place ? `${medal(c.place)}<span>${ordinal(c.place)}</span>` : `<span class="hc-none">·</span>`}</span>
    ${result}`;
  return c.result
    ? `<a class="hc-row" href="${BALLOT}${encodeURIComponent(c.ballot)}/" target="_blank" rel="noopener" data-i="${i}">${cells}</a>`
    : `<span class="hc-row">${cells}</span>`;
}

// One person's elections, newest first. `inline` is the seat page's copy, where a count opens under the list.
function historyCard(key, { inline = false } = {}) {
  const c = person(key), r = c && c.record, name = c ? c.name : key;
  if (!r) return `<div class="hc"><div class="hc-head"><b>${esc(name)}</b><span>No Democracy Club record found</span></div></div>`;
  const past = pastContests(r), won = past.filter((x) => x.elected).length;
  const hint = inline ? ["Click an election to see the count", "Tap an election to see the count"]
    : ["Rest on an election to see the count", "Tap an election to see the count"];
  return `<div class="hc"${inline ? " data-inline" : ""} data-cand="${esc(key)}">
    <div class="hc-head"><b>${esc(name)}</b><span>${past.length ? `${plural(past.length, "election")} contested, ${won} won` : "No past elections"}</span></div>
    <div class="hc-rows">${r.contests.map(contestRow).join("")}</div>
    <div class="hc-foot"><span>${r.contests.some((x) => x.result) ? `<span class="by-pointer">${hint[0]}</span><span class="by-touch">${hint[1]}</span>` : ""}</span>
      <span><a href="${esc(r.url)}" target="_blank" rel="noopener">Democracy Club record${EXTERNAL}</a></span></div>
    <div class="hc-credit">Built with <a href="https://cadrify.org" target="_blank" rel="noopener">Cadrify</a></div>
  </div>`;
}

// How one ballot was counted: a line a candidate, in the order they came.
// candidates are [name, party, votes, elected, self, key]. Shares are of ballots cast. With a key,
// the name opens that person's elections on hover, as names do elsewhere.
function countPanel({ title, sub, seats = 1, ballots, estimated = false, candidates, ballot, extra = "" }) {
  const top = Math.max(0, ...candidates.map((x) => x[2]));
  const lines = candidates.map(([name, partyName, votes, elected, self, key]) => {
    const p = party(partyName);
    const width = top ? (100 * votes / top) : 0;
    const inside = width >= 40;
    const v = fmtNum(votes);
    return `<span class="ct-line"${self ? " data-self" : ""}>
      <span class="ct-name" title="${esc(name)}">${key ? `<a class="cand-name" href="${esc(person(key).record.url)}" target="_blank" rel="noopener" data-cand="${esc(key)}">${esc(name)}</a>` : esc(name)}</span>
      <span class="ct-code" style="background:${p.colour};color:${textOn(p.colour)}" title="${esc(p.name)}">${esc(p.code)}</span>
      <span class="ct-track"><span class="ct-fill" style="width:${width.toFixed(1)}%;background:${p.colour}">${inside ? `<span class="ct-in" style="color:${textOn(p.colour)}">${v}</span>` : ""}</span>${inside ? "" : `<span class="ct-out">${v}</span>`}</span>
      <span class="ct-share">${ballots ? (100 * votes / ballots).toFixed(1) + "%" : ""}</span>
      <span class="ct-won"${elected ? ` role="img" aria-label="Elected" title="Elected"` : ""}>${elected ? icon(TICK, 12) : ""}</span>
    </span>`;
  }).join("");
  const foot = [ballots ? `${fmtNum(ballots)} ballots cast${estimated ? ", estimated" : ""}` : "", extra].filter(Boolean).join(" · ");
  return `<div class="ct">
    <div class="ct-head"><b>${esc(title)}</b><span>${esc(sub)}${seats > 1 ? ` · ${seats} seats` : ""}</span></div>
    <div class="ct-lines">${lines}</div>
    <div class="ct-foot"${seats > 1 ? ` title="Each voter had up to ${seats} votes, so shares add to more than 100%."` : ""}>${foot || "Share is of ballots cast"}</div>
    ${ballot ? `<a class="ct-link" href="${BALLOT}${encodeURIComponent(ballot)}/" target="_blank" rel="noopener">Open on Democracy Club${EXTERNAL}</a>` : ""}
  </div>`;
}
function contestCount(c) {
  const r = c.result;
  return countPanel({ title: c.ward || c.council, sub: dmy(c.date), seats: r.seats, ballots: r.ballots, estimated: r.seats > 1, candidates: r.candidates, ballot: c.ballot });
}

// Green vote in 2024, on a tint that darkens in steps. The number is always written.
function voteChip(s) {
  if (s.green2024 == null) return `<span class="none">None</span>`;
  const v = s.green2024, step = v < 5 ? 1 : v < 10 ? 2 : v < 20 ? 3 : v < 40 ? 4 : 5;
  return `<span class="vote" data-step="${step}">${v.toFixed(1)}%</span>`;
}

// ---------- Home ----------
function renderHome() {
  $("#total-seats").textContent = DATA.seats.length;
  renderMap(); renderKey(); renderPanel(); renderDeadlines(); renderTable(); renderChanges();
}

function renderKey() {
  $("#key").innerHTML = statusCounts().map(([s, n]) =>
    `<li><button type="button" data-filter="${esc(s)}" aria-pressed="${state.status === s}"><span class="stage" data-s="${esc(s)}"><span class="sw"></span>${esc(s === "No news yet" ? "No news" : s)} ${n}</span></button></li>`).join("");
}
$("#key").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-filter]"); if (!b) return;
  state.status = state.status === b.dataset.filter ? "" : b.dataset.filter;
  state.shown = CONFIG.pageSize;
  renderKey(); renderTable(); highlightMap();
});

function renderPanel() {
  const s = bySeat.get(state.sel);
  if (!s) { $("#panel").innerHTML = `<p class="empty">Select a seat on the map, or search by postcode.</p>`; return; }
  const nd = s.status === "Nominations open" && s.dates.nomClose;
  const camp = { allowed: "Allowed", "not allowed": "Not allowed" }[s.campaigning];
  const changed = DATA.changes.find((c) => c.code === s.code);
  $("#panel").innerHTML = `<h2>${esc(s.name)}</h2>
    <p class="sub">${seatSub(s)}</p>
    <dl class="facts">
      <dt>Stage</dt><dd class="strong">${esc(s.status === "No news yet" ? "No news yet" : s.status)}</dd>
      ${nd ? `<dt>Nominations close</dt><dd class="strong">${fmtLong(s.dates.nomClose)}${s.nomCloseTime ? ", " + fmtTime(s.nomCloseTime) : ""}</dd>` : ""}
      ${!nd && nextDate(s) ? `<dt>${DATE_LABELS[nextDate(s).key]}</dt><dd class="strong">${fmtLong(nextDate(s).date)}</dd>` : ""}
      <dt>Candidates</dt><dd>${candidateNames(s)}</dd>
      ${camp && s.status !== "Selected" ? `<dt>Campaigning</dt><dd>${camp}</dd>` : ""}
      ${localPartiesRow(s.code)}
    </dl>
    <div class="actions">
      <a class="btn big" href="#/seat/${slugOf(s.name)}">Open seat page</a>
      <a class="btn line big" href="#/suggest/${slugOf(s.name)}">Suggest an edit</a>
    </div>
    ${changed ? `<p class="small" style="margin:16px 0 0">Last updated ${fmtLong(changed.date)}</p>` : ""}`;
}
function selectSeat(code, { scroll = false } = {}) {
  state.sel = code;
  renderPanel();
  document.querySelectorAll("#map .cell.sel").forEach((g) => g.classList.remove("sel"));
  document.querySelectorAll(`#map .cell[data-code="${code}"]`).forEach((g) => { g.classList.add("sel"); g.parentNode.append(g); });
  if (scroll && matchMedia("(max-width: 900px)").matches) $("#panel").scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderDeadlines() {
  // Group the same date and kind across seats ("Nominations open in A, B and C").
  const groups = [];
  for (const e of upcomingEvents()) {
    const g = groups.find((x) => x.date === e.date && x.key === e.key);
    g ? g.seats.push(e.seat) : groups.push({ date: e.date, key: e.key, seats: [e.seat] });
  }
  $("#deadlines").innerHTML = groups.slice(0, 5).map((g) => {
    const [verb, lead] = DATE_VERBS[g.key];
    const what = g.seats.length === 1
      ? `${seatLink(g.seats[0])} ${verb}${g.key === "nomClose" ? closesIn(g.seats[0]) : ""}`
      : `${lead} ${listWords(g.seats.map((s) => seatLink(s)))}`;
    return `<li><span class="when">${g.date === today ? `<span class="today">Today</span>` : fmtShort(g.date)}</span><span>${what}</span></li>`;
  }).join("") || `<li><span></span><span class="empty">No dates announced for the next ${CONFIG.upcomingDays} days.</span></li>`;
  const quiet = DATA.seats.filter((s) => s.status === "Nominations closed" && !candBySeat.has(s.code) && !s.selected).length;
  $("#quiet").innerHTML = quiet ? `${plural(quiet, "seat")} closed nominations with no candidates listed. <a href="#/suggest">Suggest an edit</a>` : "";
}

function filtered() {
  return DATA.seats.filter((s) => {
    if (state.status) return s.status === state.status;
    return state.showAll || hasNews(s);
  }).sort((a, b) => {
    const na = nextDate(a)?.date || "9999", nb = nextDate(b)?.date || "9999";
    return (hasNews(b) - hasNews(a)) || na.localeCompare(nb) || a.name.localeCompare(b.name);
  });
}
function renderTable() {
  const rows = filtered();
  $("#h-seats").textContent = state.status ? (state.status === "No news yet" ? "Seats with no news" : `Seats at ${state.status.toLowerCase()}`) : state.showAll ? "All seats" : "Seats with news";
  const note = $("#filter-note");
  note.hidden = !state.status;
  note.innerHTML = state.status ? `${plural(rows.length, "seat")}. <button type="button" class="linkish" id="clear-filter">Show seats with news</button>` : "";
  $("#rows").innerHTML = rows.slice(0, state.shown).map((s) => {
    const nd = nextDate(s);
    const when = nd ? `${nd.key === "nomClose" && nd.date === today ? "<strong>Closes today</strong>" : `${DATE_LABELS[nd.key]} ${fmtShort(nd.date)}`}` : "";
    return `<tr>
      <th scope="row">${seatLink(s, "")}</th>
      <td class="stage-cell">${stage(s.status)}</td>
      <td data-label="Next date">${when || `<span class="none">None announced</span>`}</td>
      <td data-label="Candidates">${candidateNames(s, { fold: true })}</td>
      <td data-label="Green vote 2024" class="num">${voteChip(s)}</td></tr>`;
  }).join("") || `<tr><td colspan="5" class="empty">No seats at this stage.</td></tr>`;
  const left = rows.length - state.shown;
  $("#more").innerHTML = left > 0 ? `<button type="button" class="btn line" id="show-more">Show ${Math.min(CONFIG.pageSize, left)} more</button>` : "";
}
$("#show-all").addEventListener("change", (e) => { state.showAll = e.target.checked; state.status = ""; state.shown = CONFIG.pageSize; renderKey(); renderTable(); highlightMap(); });
document.addEventListener("click", (e) => {
  if (e.target.id === "show-more") { state.shown += CONFIG.pageSize; renderTable(); }
  const more = e.target.closest(".more-cands");
  if (more) {
    const list = more.closest(".cand-list");
    list.querySelectorAll("li[hidden]").forEach((li) => (li.hidden = false));
    more.parentElement.remove();
    list.querySelector("li:nth-child(4) a")?.focus();
  }
  if (e.target.id === "clear-filter") { state.status = ""; renderKey(); renderTable(); highlightMap(); }
  if (e.target.id === "more-changes-btn") { state.changesShown += 12; renderChanges(); }
});

function changeRow(c, { seat = true } = {}) {
  const s = bySeat.get(c.code);
  return `<li><span class="when">${fmtShort(c.date)}</span><span>${seat ? seatLink(s) + " " : ""}${esc(seat ? c.text.charAt(0).toLowerCase() + c.text.slice(1) : c.text)}${c.source ? " " + sourceLink(c.source) : ""}</span></li>`;
}
function renderChanges() {
  const list = DATA.changes.slice(0, state.changesShown);
  $("#change-list").innerHTML = list.map((c) => changeRow(c)).join("") || `<li><span></span><span class="empty">No changes recorded yet.</span></li>`;
  $("#more-changes").innerHTML = DATA.changes.length > state.changesShown ? `<button type="button" class="btn line" id="more-changes-btn">Show more changes</button>` : "";
}

// ---------- Map ----------
// Hex map: "odd-r" layout, pointy-top hexagons; r grows northward.
const hexPath = (cx, cy, r) => {
  let d = "";
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 180 * (60 * i - 30);
    d += (i ? "L" : "M") + (cx + r * Math.cos(a)).toFixed(2) + " " + (cy + r * Math.sin(a)).toFixed(2);
  }
  return d + "Z";
};
const VIEW = { cur: null, dragged: false, full: null, apply: null };
const CENTRES = new Map();

// The map: hexagons (every seat the same size) or the real constituency shapes.
let GEO;
function renderMap() {
  document.querySelectorAll(".map-style button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === state.mapView)));
  CENTRES.clear();
  if (state.mapView === "geo") return renderGeo();
  renderHex();
}
document.querySelector(".map-style").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-view]");
  if (!b || b.dataset.view === state.mapView) return;
  state.mapView = b.dataset.view;
  try { localStorage.setItem("mapView", state.mapView); } catch {}
  VIEW.cur = null; // the two maps use different coordinates
  renderMap();
});
const cellHtml = (s, inner) => `<g class="cell${s.code === state.sel ? " sel" : ""}" data-code="${s.code}" data-s="${esc(s.status)}" tabindex="0" role="button" aria-label="${esc(s.name)}: ${esc(s.status)}">${inner}</g>`;
// Clicks, keys and tooltips for a map's seats.
function wireMap(svg) {
  svg.addEventListener("click", (e) => {
    if (VIEW.dragged) { VIEW.dragged = false; return; } // a pan or pinch, not a click
    const g = e.target.closest(".cell"); if (g) selectSeat(g.dataset.code, { scroll: true });
  });
  svg.addEventListener("keydown", (e) => {
    const g = e.target.closest(".cell");
    if (g && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); selectSeat(g.dataset.code, { scroll: true }); }
  });
  svg.addEventListener("mouseover", (e) => {
    const g = e.target.closest(".cell"); if (!g) return;
    if (svg.classList.contains("geo") && g.nextElementSibling) g.parentNode.append(g); // draw its outline on top
    const s = bySeat.get(g.dataset.code);
    const c = candBySeat.get(s.code) || [];
    g.dataset.tip = `<strong>${esc(s.name)}</strong>${esc(s.status)}${s.selected ? ": " + esc(s.selected) : c.length ? `, ${plural(c.length, "candidate")}` : ""}`;
  });
}
const zoomControls = `<div class="zoom-ctl" role="group" aria-label="Map zoom">
      <button type="button" data-zoom="in" aria-label="Zoom in">+</button>
      <button type="button" data-zoom="out" aria-label="Zoom out">&minus;</button>
      <button type="button" data-zoom="reset" aria-label="Show the whole map">All</button>
    </div>`;
// The real map, from the ONS July 2024 boundaries. Loaded the first time someone picks it.
async function renderGeo() {
  if (!GEO) {
    $("#map").innerHTML = `<p class="map-loading">Loading the map…</p>`;
    try { GEO = await fetch("data/geo.json").then((r) => r.json()); }
    catch { $("#map").innerHTML = `<p class="map-loading">Couldn't load the map. Try the hexagons.</p>`; return; }
    if (state.mapView !== "geo") return;
  }
  const [bx, by, bw, bh] = GEO.box;
  const full = { x: bx, y: by, w: bw, h: bh };
  const shapes = [], london = [];
  let lx0 = Infinity, ly0 = Infinity, lx1 = -Infinity, ly1 = -Infinity;
  for (const s of DATA.seats) {
    const d = GEO.seats[s.code]; if (!d) continue;
    const n = d.match(/-?[\d.]+/g).map(Number);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < n.length; i += 2) { x0 = Math.min(x0, n[i]); x1 = Math.max(x1, n[i]); y0 = Math.min(y0, n[i + 1]); y1 = Math.max(y1, n[i + 1]); }
    CENTRES.set(s.code, { x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
    const cell = cellHtml(s, `<path class="fill" d="${d}"></path>`);
    shapes.push(cell);
    if (s.region === "London") {
      london.push(cell);
      lx0 = Math.min(lx0, x0); ly0 = Math.min(ly0, y0); lx1 = Math.max(lx1, x1); ly1 = Math.max(ly1, y1);
    }
  }
  if (!VIEW.cur) VIEW.cur = { ...full };
  const pad = 1;
  $("#map").innerHTML = `${zoomControls}
    <svg class="geo" viewBox="${VIEW.cur.x} ${VIEW.cur.y} ${VIEW.cur.w} ${VIEW.cur.h}" role="group" aria-label="Map of England and Wales constituencies coloured by selection stage. The seat list below has the same information.">${shapes.join("")}</svg>
    ${london.length ? `<figure class="inset"><figcaption>London</figcaption>
      <svg class="geo" viewBox="${lx0 - pad} ${ly0 - pad} ${lx1 - lx0 + 2 * pad} ${ly1 - ly0 + 2 * pad}" role="group" aria-label="London constituencies, enlarged">${london.join("")}</svg></figure>` : ""}`;
  const [svg, inset] = document.querySelectorAll("#map svg");
  setupZoom(svg, full);
  wireMap(svg);
  if (inset) wireMap(inset);
  highlightMap();
}
function renderHex() {
  const size = 10, w = Math.sqrt(3) * size, h = 2 * size;
  const pts = [];
  for (const [code, hx] of Object.entries(HEX)) {
    const odd = ((hx.r % 2) + 2) % 2;
    pts.push({ code, x: hx.q * w + (odd ? w / 2 : 0), y: -hx.r * h * 0.75 });
  }
  const minX = Math.min(...pts.map((p) => p.x)) - w, maxX = Math.max(...pts.map((p) => p.x)) + w;
  const minY = Math.min(...pts.map((p) => p.y)) - h, maxY = Math.max(...pts.map((p) => p.y)) + h;
  for (const p of pts) CENTRES.set(p.code, p);
  const cells = pts.map((p) => {
    const s = bySeat.get(p.code);
    if (!s) return "";
    return cellHtml(s, `<path class="fill" d="${hexPath(p.x, p.y, size - 0.4)}"></path>`);
  }).join("");
  const full = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  if (!VIEW.cur) VIEW.cur = { ...full };
  $("#map").innerHTML = `${zoomControls}<svg viewBox="${VIEW.cur.x} ${VIEW.cur.y} ${VIEW.cur.w} ${VIEW.cur.h}" role="group" aria-label="Hex map of England and Wales constituencies coloured by selection stage. The seat list below has the same information.">${cells}</svg>`;
  const svg = $("#map svg");
  setupZoom(svg, full);
  wireMap(svg);
  highlightMap();
}
function highlightMap() {
  document.querySelectorAll("#map .cell").forEach((p) => p.classList.toggle("dim", !!state.status && bySeat.get(p.dataset.code).status !== state.status));
}
// Zoom the map to fit some seats (null = the whole map).
function fitMap(codes) {
  if (!VIEW.apply) return;
  const f = VIEW.full;
  if (!codes) { VIEW.cur = { ...f }; return VIEW.apply(); }
  const ps = codes.map((c) => CENTRES.get(c)).filter(Boolean); if (!ps.length) return;
  const pad = 40;
  const x0 = Math.min(...ps.map((p) => p.x)) - pad, x1 = Math.max(...ps.map((p) => p.x)) + pad;
  const y0 = Math.min(...ps.map((p) => p.y)) - pad, y1 = Math.max(...ps.map((p) => p.y)) + pad;
  const w = Math.max(x1 - x0, (y1 - y0) * f.w / f.h, f.w / 4); // keep some surroundings for context
  VIEW.cur = { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - (w * f.h / f.w) / 2, w };
  VIEW.apply();
}
// Zoom and pan: + / − buttons, double-click, scroll, pinch (touch or trackpad), drag to move.
function setupZoom(svg, full) {
  const MAX = 8;
  const zoomed = () => VIEW.cur.w < full.w - 0.01;
  const apply = () => {
    const c = VIEW.cur;
    c.w = Math.min(full.w, Math.max(full.w / MAX, c.w)); c.h = c.w * full.h / full.w;
    c.x = Math.min(full.x + full.w - c.w, Math.max(full.x, c.x));
    c.y = Math.min(full.y + full.h - c.h, Math.max(full.y, c.y));
    svg.setAttribute("viewBox", `${c.x} ${c.y} ${c.w} ${c.h}`);
    svg.classList.toggle("zoomed", zoomed());
    $("#map").classList.toggle("is-zoomed", zoomed());
    $("#map [data-zoom=reset]").hidden = !zoomed();
    $("#map [data-zoom=out]").disabled = !zoomed();
    $("#map [data-zoom=in]").disabled = c.w <= full.w / MAX + 0.01;
  };
  const toSvg = (cx, cy) => {
    const p = svg.createSVGPoint(); p.x = cx; p.y = cy;
    return p.matrixTransform(svg.getScreenCTM().inverse());
  };
  const zoomAt = (k, pt) => {
    const c = VIEW.cur;
    pt = pt || { x: c.x + c.w / 2, y: c.y + c.h / 2 };
    c.x = pt.x - (pt.x - c.x) / k; c.y = pt.y - (pt.y - c.y) / k; c.w /= k;
    apply();
  };
  VIEW.full = full; VIEW.apply = apply;
  apply();
  $("#map .zoom-ctl").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.zoom === "in") zoomAt(1.6);
    if (b.dataset.zoom === "out") zoomAt(1 / 1.6);
    if (b.dataset.zoom === "reset") { VIEW.cur = { ...full }; apply(); }
  });
  svg.addEventListener("dblclick", (e) => { e.preventDefault(); zoomAt(2, toSvg(e.clientX, e.clientY)); });
  // Scrolling zooms, as on Cadrify's maps: a mouse wheel or two fingers on a trackpad. A trackpad
  // pinch arrives as a wheel event with Ctrl held, and moves in smaller steps, so it gets a bigger factor.
  // At full size, scrolling down still scrolls the page, so the map never traps it.
  svg.addEventListener("wheel", (e) => {
    const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
    if (!e.ctrlKey && dy > 0 && !zoomed()) return;
    e.preventDefault();
    zoomAt(Math.exp(-Math.max(-200, Math.min(200, dy)) * (e.ctrlKey ? 0.01 : 0.0025)), toSvg(e.clientX, e.clientY));
  }, { passive: false });
  const pts = new Map();
  let last = null;
  const snapshot = () => {
    const a = [...pts.values()];
    if (a.length === 1) return { x: a[0].x, y: a[0].y, d: 0 };
    return { x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2, d: Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) };
  };
  svg.addEventListener("pointerdown", (e) => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY });
    last = snapshot(); VIEW.dragged = false;
  });
  svg.addEventListener("pointermove", (e) => {
    const p = pts.get(e.pointerId); if (!p) return;
    p.x = e.clientX; p.y = e.clientY;
    if (Math.hypot(p.x - p.x0, p.y - p.y0) > 5) VIEW.dragged = true;
    if (!VIEW.dragged) return;
    if (pts.size === 1 && !zoomed()) return; // nothing to pan at full size
    svg.setPointerCapture?.(e.pointerId);
    const now = snapshot();
    const scale = svg.getScreenCTM().a;
    if (pts.size >= 2 && last.d && now.d) zoomAt(now.d / last.d, toSvg(now.x, now.y));
    VIEW.cur.x -= (now.x - last.x) / scale; VIEW.cur.y -= (now.y - last.y) / scale;
    apply();
    last = now;
  });
  const up = (e) => { pts.delete(e.pointerId); last = pts.size ? snapshot() : null; };
  svg.addEventListener("pointerup", up);
  svg.addEventListener("pointercancel", up);
}

// ---------- Search: postcode or constituency name ----------
const POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i;
$("#find").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("#find-q").value.trim(), msg = $("#find-msg");
  msg.textContent = "";
  if (!q) return;
  let seat = null;
  if (POSTCODE.test(q)) {
    msg.textContent = "Looking up…";
    try {
      const r = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(q.replace(/\s+/g, ""))}`);
      const j = await r.json();
      seat = bySeat.get(j.result?.codes?.parliamentary_constituency_2024) || null;
      msg.textContent = seat ? "" : j.result ? "That postcode isn't in England or Wales." : "We couldn't find that postcode.";
    } catch { msg.textContent = "Postcode lookup isn't working. Try the constituency name."; }
  } else {
    const ql = q.toLowerCase();
    seat = DATA.seats.find((s) => s.name.toLowerCase() === ql) || DATA.seats.find((s) => s.name.toLowerCase().startsWith(ql)) || DATA.seats.find((s) => s.name.toLowerCase().includes(ql));
    if (!seat) msg.textContent = "No constituency matches that.";
  }
  if (seat) goToSeat(seat);
});
function goToSeat(seat) {
  $("#find-q").value = "";
  closeSuggestions();
  if (location.hash.startsWith("#/seat/") || location.hash.startsWith("#/suggest")) location.hash = `#/seat/${slugOf(seat.name)}`;
  else { selectSeat(seat.code); fitMap([seat.code]); $(".home-grid").scrollIntoView({ behavior: "smooth", block: "start" }); }
}

// Suggestions as you type a name: seats starting with it first, then a word starting with it,
// then anywhere in the name. Arrow keys move through them, Enter picks one, Escape closes the list.
// A postcode (anything with a digit) gets no suggestions: Enter looks it up.
const findQ = $("#find-q"), findList = $("#find-list");
let suggestions = [], active = -1;
function matchSeats(q) {
  const ql = q.toLowerCase(), word = new RegExp(`\\b${ql.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i");
  const rank = (s) => { const n = s.name.toLowerCase(); return n.startsWith(ql) ? 0 : word.test(s.name) ? 1 : n.includes(ql) ? 2 : 3; };
  return DATA.seats.map((s) => [rank(s), s]).filter(([r]) => r < 3)
    .sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name)).slice(0, 8).map(([, s]) => s);
}
function boldMatch(name, q) {
  const i = name.toLowerCase().indexOf(q.toLowerCase());
  return i < 0 ? esc(name) : `${esc(name.slice(0, i))}<strong>${esc(name.slice(i, i + q.length))}</strong>${esc(name.slice(i + q.length))}`;
}
function closeSuggestions() {
  suggestions = []; active = -1;
  findList.hidden = true; findList.innerHTML = "";
  findQ.setAttribute("aria-expanded", "false"); findQ.removeAttribute("aria-activedescendant");
}
function showSuggestions() {
  const q = findQ.value.trim();
  if (!DATA || q.length < 2 || /\d/.test(q)) return closeSuggestions();
  suggestions = matchSeats(q); active = -1;
  findQ.removeAttribute("aria-activedescendant");
  if (!suggestions.length) {
    findList.innerHTML = `<li class="find-none" role="presentation">No constituency matches that</li>`;
  } else {
    findList.innerHTML = suggestions.map((s, i) => `<li id="find-opt-${i}" role="option" aria-selected="false" data-i="${i}">
      <span class="find-name">${boldMatch(s.name, q)}</span>${stage(s.status)}</li>`).join("");
  }
  findList.hidden = false; findQ.setAttribute("aria-expanded", "true");
}
function setActive(i) {
  const opts = findList.querySelectorAll("[role=option]"); if (!opts.length) return;
  active = (i + opts.length) % opts.length;
  opts.forEach((o, j) => o.setAttribute("aria-selected", String(j === active)));
  findQ.setAttribute("aria-activedescendant", opts[active].id);
  opts[active].scrollIntoView({ block: "nearest" });
}
findQ.addEventListener("input", () => { $("#find-msg").textContent = ""; showSuggestions(); });
findQ.addEventListener("focus", showSuggestions);
findQ.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") { e.preventDefault(); if (findList.hidden) showSuggestions(); setActive(active + 1); }
  else if (e.key === "ArrowUp") { e.preventDefault(); setActive(active - 1); }
  else if (e.key === "Escape" && !findList.hidden) { e.preventDefault(); closeSuggestions(); }
  else if (e.key === "Enter" && active >= 0 && suggestions[active]) { e.preventDefault(); goToSeat(suggestions[active]); }
});
// pointerdown, not click, so the choice lands before the input loses focus
findList.addEventListener("pointerdown", (e) => {
  const li = e.target.closest("[role=option]"); if (!li) return;
  e.preventDefault(); goToSeat(suggestions[+li.dataset.i]);
});
findQ.addEventListener("blur", () => setTimeout(closeSuggestions, 0));

// ---------- Seat page ----------
function candidateItem(x) {
  const initials = x.name.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  const pic = x.photo
    ? `<img class="avatar" src="${esc(x.photo)}" alt="" width="64" height="64" loading="lazy">`
    : `<span class="avatar initials" aria-hidden="true">${esc(initials)}</span>`;
  const links = [
    safeUrl(x.social) ? `<a href="${esc(x.social)}" target="_blank" rel="noopener">${esc(socialLabel(x.social))}</a>` : "",
    safeUrl(x.source) && x.source !== x.social ? `<a href="${esc(x.source)}" target="_blank" rel="noopener">Announcement</a>` : "",
    x.greensOrganise ? (safeUrl(x.greensOrganiseSource) ? `<a href="${esc(x.greensOrganiseSource)}" target="_blank" rel="noopener">Endorsed by Greens Organise</a>` : "Endorsed by Greens Organise") : "",
  ].filter(Boolean).join(" · ");
  return `<li class="cand">${pic}<div>
    <strong>${esc(x.name)}</strong> <span class="small">${esc(x.status)}${x.announced ? `, announced ${fmtLong(x.announced)}` : ""}</span>
    ${links ? `<div class="cand-links">${links}</div>` : ""}
    ${x.notes ? `<div class="small">${esc(x.notes)}</div>` : ""}
    ${x.record && x.record.contests.length ? historyCard(x.name, { inline: true }) : ""}
  </div></li>`;
}
function socialLabel(u) {
  try {
    const url = new URL(u);
    const host = url.hostname.replace(/^www\./, "");
    return { "instagram.com": "Instagram", "x.com": "X", "twitter.com": "X", "bsky.app": "Bluesky", "facebook.com": "Facebook",
      "tiktok.com": "TikTok", "threads.net": "Threads", "linkedin.com": "LinkedIn" }[host] || host;
  } catch { return "Profile"; }
}

function steps(s) {
  const order = ["Timetable announced", "Nominations open", "Nominations closed", "Hustings", "Ballot open", "Selected"];
  if (!order.includes(s.status)) return "";
  const list = order.filter((st) => st !== "Hustings" || s.status === "Hustings" || s.dates.hustings);
  const at = list.indexOf(s.status);
  const d = s.dates;
  const range = (a, b) => a && b ? `${fmtShort(a)} to ${fmtShort(b)}` : a ? `From ${fmtShort(a)}` : b ? `Until ${fmtShort(b)}` : "";
  const dateFor = {
    "Timetable announced": "",
    "Nominations open": range(d.nomOpen, d.nomClose),
    "Nominations closed": d.nomClose ? fmtShort(d.nomClose) : "",
    "Hustings": d.hustings ? fmtShort(d.hustings) : "",
    "Ballot open": range(d.ballotOpen, d.ballotClose),
    "Selected": d.result ? fmtShort(d.result) : "",
  };
  const names = { "Ballot open": "Ballot" };
  return `<ol class="steps" aria-label="Selection stages" style="--n:${list.length}" data-s="${esc(s.status)}">${list.map((st, i) =>
    `<li class="${i < at ? "done" : i === at ? "now" : "todo"}"${i === at ? ` aria-current="step"` : ""}><div class="bar"></div><div class="label">${esc(names[st] || st)}</div>${dateFor[st] ? `<div class="date">${dateFor[st]}</div>` : ""}</li>`).join("")}</ol>`;
}

function renderSeat(s) {
  const c = candBySeat.get(s.code) || [];
  const slug = slugOf(s.name);
  const camp = { allowed: "Allowed", "not allowed": "Not allowed" }[s.campaigning] || "Not known";
  const openClose = s.status === "Nominations open" && s.dates.nomClose;
  const history = DATA.changes.filter((x) => x.code === s.code);
  document.title = `${s.name}: Green selections tracker`;
  $("#view-seat").innerHTML = `
    <section class="seat-hero">
      <div class="wrap">
        <a class="back" href="#/">All seats</a>
        <div class="row">
          <div><h1>${esc(s.name)}</h1><p>${seatSub(s)}</p></div>
          <div class="actions">
            <a class="btn bright" href="#/suggest/${slug}">Suggest an edit</a>
            <button type="button" class="btn line-light" id="copy-link">Copy link</button>
          </div>
        </div>
      </div>
    </section>
    <main class="wrap seat-body">
      ${openClose ? `<p class="urgent">Nominations close on ${fmtDay(s.dates.nomClose)}${s.nomCloseTime ? " at " + fmtTime(s.nomCloseTime) : ""}.</p>` : ""}
      ${steps(s) || `<p class="status-line">${esc(s.status === "No news yet" ? "No selection news yet." : s.status + ".")}</p>`}
      <div class="seat-grid">
        <section>
          <h2>Candidates</h2>
          ${s.selected ? `<p class="chosen">Selected: <strong>${esc(s.selected)}</strong></p>` : ""}
          ${c.length ? `<ul class="cands">${c.map(candidateItem).join("")}</ul>` : `<p class="empty">No candidates listed yet.</p>`}
          <p style="margin:16px 0 0;font-size:15px"><a href="#/suggest/${slug}">Suggest a candidate</a></p>
        </section>
        <aside class="rules">
          <h2>Selection rules</h2>
          ${s.method ? `<p>${esc(s.method)}</p>` : ""}
          <dl>
            ${localPartiesRow(s.code)}
            ${s.status !== "Selected" ? `<dt>Campaigning</dt><dd><strong>${camp}</strong></dd>` : ""}
            ${s.source ? `<dt>Source</dt><dd>${sourceLink(s.source)}</dd>` : ""}
            ${s.lastChecked ? `<dt>Checked</dt><dd>${fmtLong(s.lastChecked)}</dd>` : ""}
            ${s.notes ? `<dt>Notes</dt><dd>${esc(s.notes)}</dd>` : ""}
          </dl>
        </aside>
      </div>
      <section class="results-2024" id="results-2024" hidden></section>
      <section class="history">
        <h2>History</h2>
        ${history.length ? `<ol class="rows changes">${history.map((x) => changeRow(x, { seat: false })).join("")}</ol>` : `<p class="empty">No changes recorded yet.</p>`}
      </section>
    </main>`;
  renderResults2024(s);
  $("#copy-link").addEventListener("click", (e) => {
    const url = location.origin + location.pathname + "#/seat/" + slug;
    navigator.clipboard?.writeText(url).then(() => { e.target.textContent = "Link copied"; setTimeout(() => (e.target.textContent = "Copy link"), 2000); },
      () => prompt("Copy this link:", url));
  });
}

// The 2024 general election in this seat, from Democracy Club. Loaded only when a seat page opens.
let RESULTS;
async function renderResults2024(s) {
  let hist = null;
  try {
    [RESULTS, hist] = await Promise.all([
      RESULTS || fetch("data/results-2024.json").then((r) => r.json()),
      fetch(`data/history/${s.code}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
  } catch { return; }
  const el = $("#results-2024");
  const seat = el && RESULTS[s.code];
  if (hist) for (const x of seat?.candidates || []) if (x[4] && hist.people[x[4]]) OTHERS.set(`dc:${x[4]}`, { name: x[0], record: dcRecord(x[4], hist) });
  if (!seat || !seat.candidates.length) return;
  const c = seat.candidates, total = c.reduce((a, x) => a + x[2], 0);
  const winner = c.find((x) => x[3]) || c[0];
  const green = c.findIndex((x) => /^green/i.test(x[1]));
  el.innerHTML = `<h2>General election, July 2024</h2>
    <p class="muted">${esc(party(winner[1]).short)} won the seat.${green >= 0 ? ` Greens came ${ordinal(green + 1)} with ${(100 * c[green][2] / total).toFixed(1)}%.` : ""}</p>
    ${countPanel({ title: s.name, sub: dmy("2024-07-04"), ballots: total, candidates: c.map((x) => [x[0], x[1], x[2], x[3], 0, OTHERS.has(`dc:${x[4]}`) ? `dc:${x[4]}` : null]), ballot: seat.ballot, extra: `Majority ${fmtNum(c[0][2] - (c[1]?.[2] || 0))}` })}`;
  el.hidden = false;
}

// ---------- Suggest an edit ----------
// The form shows a seat's current details. On sending, only what changed is written as plain
// lines into the existing Google Form's "details" field, so the daily submissions check reads it as before.
function renderSuggest(s) {
  document.title = `Suggest an edit${s ? " to " + s.name : ""}: Green selections tracker`;
  const v = $("#view-suggest");
  if (!s) {
    v.innerHTML = `<main class="wrap suggest-body">
      <a href="#/" style="font-weight:700;font-size:15px">All seats</a>
      <h1>Suggest an edit</h1>
      <p class="intro">Choose the constituency first.</p>
      <form class="form" id="pick-seat" style="max-width:520px">
        <label>Constituency<input name="seat" list="seat-names" required autocomplete="off"></label>
        <p class="error" id="pick-msg" role="status"></p>
        <div><button class="btn big" type="submit">Continue</button></div>
      </form></main>`;
    $("#pick-seat").addEventListener("submit", (e) => {
      e.preventDefault();
      const q = e.target.seat.value.trim().toLowerCase();
      const m = DATA.seats.find((x) => x.name.toLowerCase() === q) || DATA.seats.find((x) => x.name.toLowerCase().startsWith(q));
      if (m) location.hash = `#/suggest/${slugOf(m.name)}`; else $("#pick-msg").textContent = "No constituency matches that.";
    });
    return;
  }
  const slug = slugOf(s.name);
  const cands = candBySeat.get(s.code) || [];
  const statuses = DATA.seatStatuses;
  const d = s.dates;
  const row = (c = {}) => `<div class="cand-row"${c.name ? ` data-orig="${esc(c.name)}" data-link="${esc(c.social || c.source || "")}"` : ""}>
      <input aria-label="Candidate name" name="cname" value="${esc(c.name || "")}" placeholder="Name">
      <input aria-label="Link to their announcement" name="clink" value="${esc(c.social || c.source || "")}" placeholder="Link to their announcement">
      <button type="button" class="remove">Remove</button></div>`;
  v.innerHTML = `<main class="wrap suggest-body">
    <a href="#/seat/${slug}" style="font-weight:700;font-size:15px">Back to ${esc(s.name)}</a>
    <h1>Suggest an edit to ${esc(s.name)}</h1>
    <p class="intro">Change anything that's out of date.</p>
    <div class="suggest-grid">
      <form class="form" id="suggest-form" novalidate>
        <div class="pair">
          <label>Stage
            <select name="status">${statuses.map((x) => `<option${x === s.status ? " selected" : ""}>${esc(x)}</option>`).join("")}</select>
          </label>
          <label>Campaigning
            <select name="campaigning">${["allowed", "not allowed", "not known"].map((x) => `<option value="${x}"${x === s.campaigning ? " selected" : ""}>${x.charAt(0).toUpperCase() + x.slice(1)}</option>`).join("")}</select>
          </label>
        </div>
        <div class="pair">
          <label>Nominations open<input type="date" name="nomOpen" value="${esc(d.nomOpen)}"></label>
          <label>Nominations close<input type="date" name="nomClose" value="${esc(d.nomClose)}"></label>
        </div>
        <div class="pair">
          <label>Ballot opens<input type="date" name="ballotOpen" value="${esc(d.ballotOpen)}"></label>
          <label>Ballot closes<input type="date" name="ballotClose" value="${esc(d.ballotClose)}"></label>
        </div>
        <label>Selected candidate<input name="selected" value="${esc(s.selected)}"></label>
        <fieldset>
          <legend>Candidates</legend>
          <div class="cand-rows" id="cand-rows">${cands.map(row).join("")}</div>
          <button type="button" class="btn line" id="add-cand" style="margin-top:10px">Add a candidate</button>
        </fieldset>
        <div class="source-box">
          <label>Where was this announced?
            <span class="hint">Links to posts, news stories or party pages, one per line.</span>
            <textarea name="links" rows="2" placeholder="https://"></textarea>
          </label>
          <label>Anything else<textarea name="other" rows="2"></textarea></label>
        </div>
        <label class="hp" aria-hidden="true">Leave this empty <input name="website" tabindex="-1" autocomplete="off"></label>
        <div id="suggest-msg" role="status"></div>
        <div class="actions">
          <button type="submit" class="btn big">Send suggestion</button>
          <a class="btn line big" href="#/seat/${slug}">Cancel</a>
        </div>
      </form>
      <aside class="suggest-side">
        <section>
          <h2>What happens next</h2>
          <p>Suggestions are checked by hand before they go on the site, so it may take a day or two.</p>
          <p>Only send what has been announced in public. Never include a returning officer's name or contact details.</p>
        </section>
      </aside>
    </div></main>`;
  const form = $("#suggest-form");
  $("#add-cand").addEventListener("click", () => { $("#cand-rows").insertAdjacentHTML("beforeend", row()); $("#cand-rows .cand-row:last-child input").focus(); });
  $("#cand-rows").addEventListener("click", (e) => { if (e.target.closest(".remove")) e.target.closest(".cand-row").remove(); });

  const describe = () => {
    const lines = [];
    const f = form.elements;
    if (f.status.value !== s.status) lines.push(`Stage: ${f.status.value}`);
    if (f.campaigning.value !== s.campaigning) lines.push(`Campaigning: ${f.campaigning.value}`);
    for (const k of ["nomOpen", "nomClose", "ballotOpen", "ballotClose"]) if (f[k].value !== (d[k] || "")) lines.push(`${DATE_LABELS[k]}: ${f[k].value ? fmtLong(f[k].value) : "(remove date)"}`);
    if (f.selected.value.trim() !== s.selected) lines.push(`Selected candidate: ${f.selected.value.trim() || "(none)"}`);
    const rows = [...form.querySelectorAll(".cand-row")];
    const kept = new Set();
    for (const r of rows) {
      const name = r.querySelector("[name=cname]").value.trim(), link = r.querySelector("[name=clink]").value.trim();
      const orig = r.dataset.orig;
      if (orig) kept.add(orig);
      if (!name) { if (orig) kept.delete(orig); continue; }
      if (!orig) lines.push(`Add candidate: ${name}${link ? ", " + link : ""}`);
      else if (name !== orig) lines.push(`Rename candidate: ${orig} to ${name}`);
      else if (link !== (r.dataset.link || "")) lines.push(`Link for ${name}: ${link || "(remove)"}`);
    }
    for (const c of cands) if (!kept.has(c.name)) lines.push(`Remove candidate: ${c.name}`);
    if (f.other.value.trim()) lines.push(f.other.value.trim());
    return lines;
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#suggest-msg");
    if (form.elements.website.value) return; // bots fill the hidden field
    const lines = describe();
    const links = form.elements.links.value.trim();
    if (!lines.length) { msg.innerHTML = `<p class="error">Change something, or write in "Anything else", before sending.</p>`; return; }
    if (!links) { msg.innerHTML = `<p class="error">Add a link to where it was announced.</p>`; form.elements.links.focus(); return; }
    const body = new URLSearchParams();
    body.append(CONFIG.formFields.seat, s.name);
    body.append(CONFIG.formFields.details, lines.join("\n"));
    body.append(CONFIG.formFields.links, links);
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; msg.innerHTML = `<p>Sending…</p>`;
    try {
      await fetch(CONFIG.formAction, { method: "POST", mode: "no-cors", body });
      renderSuggest(s);
      $("#suggest-msg").innerHTML = `<p class="sent">Thanks, your suggestion has been sent.</p>`;
      $("#suggest-msg").scrollIntoView({ block: "center" });
    } catch {
      msg.innerHTML = `<p class="error">That didn't send. Please try again, or email joe@joebrindle.uk.</p>`;
      btn.disabled = false;
    }
  });
}

// ---------- Routing ----------
function show(view) {
  for (const id of ["home", "seat", "suggest"]) $(`#view-${id}`).hidden = id !== view;
  document.body.dataset.view = view;
}
function route() {
  if (!DATA) return;
  const h = decodeURIComponent(location.hash.slice(1));
  // Old shared links were #peckham: send them to the seat page.
  if (h && !h.startsWith("/") && bySlug.get(h)) { location.replace(`#/seat/${h}`); return; }
  const [, kind, slug] = h.split("/");
  if (kind === "seat" && bySlug.get(slug)) { show("seat"); renderSeat(bySlug.get(slug)); scrollTo(0, 0); return; }
  if (kind === "suggest") { show("suggest"); renderSuggest(bySlug.get(slug) || null); scrollTo(0, 0); return; }
  document.title = "Green selections tracker: candidates for the next general election in England and Wales";
  const wasHidden = $("#view-home").hidden;
  show("home");
  if (kind === "changes") $("#changes").scrollIntoView();
  else if (wasHidden) scrollTo(0, 0);
}
addEventListener("hashchange", route);
setInterval(() => { if (DATA && !$("#view-home").hidden) renderDeadlines(); }, 6e4); // keep countdowns current

// Hover or focus a candidate's name to see their elections, as Cadrify's lockable card works
// (ui/Tooltip, ui/hoverPin). The card opens at once, but only pins open once the pointer has
// rested on the name for LOCK_MS, shown by a ring that fills. Until then it closes as soon as the
// pointer leaves the name, so passing over names doesn't leave cards behind. Once pinned the pointer
// can move into the card, and resting on an election opens its count beside it.
const LOCK_MS = 1000, CLOSE_MS = 300;
const card = $("#cand-card");
let hideTimer, restTimer, lockTimer;
const locked = () => card.hasAttribute("data-locked");
function showCard(a, { arm = true } = {}) {
  clearTimeout(hideTimer);
  if (!card.hidden && card.dataset.for === a.dataset.cand && card.dataset.at === a.getBoundingClientRect().top + "") return;
  clearTimeout(lockTimer);
  card.removeAttribute("data-locked");
  card.innerHTML = historyCard(a.dataset.cand);
  const hc = card.querySelector(".hc");
  if (arm && person(a.dataset.cand)?.record) {
    hc.insertAdjacentHTML("beforeend", `<div class="lock-hint"><svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><circle cx="10" cy="10" r="7" class="lock-track"/><circle cx="10" cy="10" r="7" class="lock-fill" style="animation-duration:${LOCK_MS}ms"/></svg>Keep the pointer here to pin this open</div>`);
    lockTimer = setTimeout(lockCard, LOCK_MS);
  }
  card.dataset.for = a.dataset.cand;
  card.dataset.at = a.getBoundingClientRect().top + "";
  card.hidden = false;
  const r = a.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.left, innerWidth - card.offsetWidth - 8));
  const below = r.bottom + 6 + card.offsetHeight <= innerHeight;
  card.style.left = left + scrollX + "px";
  card.style.top = (below ? r.bottom + 6 : Math.max(8, r.top - card.offsetHeight - 6)) + scrollY + "px";
}
function lockCard() {
  if (card.hidden) return;
  card.setAttribute("data-locked", "");
  card.querySelector(".lock-hint")?.remove();
  card.querySelector(".hc").insertAdjacentHTML("afterbegin", `<button type="button" class="hc-close" aria-label="Close">${icon(CROSS, 13, 2)}</button>`);
}
const hideCard = () => { clearTimeout(hideTimer); clearTimeout(restTimer); clearTimeout(lockTimer); card.hidden = true; card.removeAttribute("data-locked"); card.dataset.for = ""; };
const hideSoon = () => { clearTimeout(hideTimer); hideTimer = setTimeout(hideCard, CLOSE_MS); };

// Open the count for line i of a card. A pointer on its way from a line to the count crosses
// other lines, so once one count is open another only replaces it after the pointer rests.
function openCount(hc, i, atOnce) {
  clearTimeout(restTimer);
  const open = hc.querySelector(".hc-row[data-active]");
  if (open && open.dataset.i === String(i)) return;
  const go = () => {
    const c = person(hc.dataset.cand).record.contests[i];
    hc.querySelectorAll(".hc-row[data-active]").forEach((x) => x.removeAttribute("data-active"));
    hc.querySelector(`.hc-row[data-i="${i}"]`).setAttribute("data-active", "");
    hc.querySelector(".ct-slot")?.remove();
    const slot = document.createElement("div");
    slot.className = "ct-slot";
    slot.innerHTML = contestCount(c);
    let side = "below";
    if (!hc.hasAttribute("data-inline") && innerWidth >= 720) {
      const r = hc.getBoundingClientRect();
      side = r.right + 362 <= innerWidth - 8 ? "right" : r.left - 362 >= 8 ? "left" : "below";
    }
    slot.dataset.side = side;
    // Under the list, the count goes above the footer, so the links and credit stay at the bottom of the box.
    if (side === "below") hc.insertBefore(slot, hc.querySelector(".hc-foot")); else hc.append(slot);
  };
  if (atOnce || !open) go(); else restTimer = setTimeout(go, 140);
}
document.addEventListener("pointerover", (e) => {
  if (e.pointerType === "touch") return;
  const a = e.target.closest(".cand-name");
  if (a) return showCard(a);
  if (e.target.closest("#cand-card") && locked()) { clearTimeout(hideTimer); const row = e.target.closest(".hc-row[data-i]"); if (row) openCount(row.closest(".hc"), +row.dataset.i); }
});
document.addEventListener("pointerout", (e) => {
  if (e.target.closest(".hc-row")) clearTimeout(restTimer);
  if (!e.target.closest(".cand-name, #cand-card") || e.relatedTarget?.closest?.("#cand-card")) return;
  if (locked()) hideSoon(); // time to cross from the name into the card
  else if (e.target.closest(".cand-name")) hideCard(); // not pinned yet: leaving the name closes it
});
// A pinned card closes on its close button, on a click elsewhere, or on Escape.
document.addEventListener("pointerdown", (e) => {
  if (e.target.closest(".hc-close")) return hideCard();
  if (locked() && !e.target.closest("#cand-card, .cand-name")) hideCard();
});
// A click (or tap) on a line opens its count first. The next click follows the link to Democracy Club.
document.addEventListener("click", (e) => {
  const row = e.target.closest(".hc-row[data-i]");
  if (row && !row.hasAttribute("data-active")) { e.preventDefault(); openCount(row.closest(".hc"), +row.dataset.i, true); }
});
document.addEventListener("focusin", (e) => {
  const a = e.target.closest(".cand-name");
  if (a) showCard(a, { arm: false }); else if (!e.target.closest("#cand-card")) hideCard();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideCard(); });
addEventListener("hashchange", hideCard);

const tip = $("#tip");
document.addEventListener("pointermove", (e) => {
  const t = e.target.closest("[data-tip]");
  if (!t || e.pointerType === "touch") { tip.hidden = true; return; }
  tip.innerHTML = t.dataset.tip; tip.hidden = false;
  const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8);
  const y = e.clientY + 18 + tip.offsetHeight > innerHeight ? e.clientY - tip.offsetHeight - 10 : e.clientY + 18;
  tip.style.left = x + "px"; tip.style.top = y + "px";
});

load().catch((err) => {
  $("#view-home .home").insertAdjacentHTML("afterbegin", `<p class="urgent" role="alert">Couldn't load the data. Try refreshing.</p>`);
  console.error(err);
});
