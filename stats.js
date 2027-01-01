"use strict";
// Visits to the website, counted by GoatCounter (no cookies, nothing that identifies a visitor).
// The account's name is public, in `stats` in the website's settings. Reading needs a key, which is kept in this browser.
let statsKey = localStorage.getItem("dash-stats") || sessionStorage.getItem("dash-stats") || "";
let statsDays = 30;
let statsAsked = 0;   // so a slow answer for one period can't replace a newer one
let statsPage = null; // the one page looked at, { id, path, name }, or null for the whole site
const statsKept = new Map();   // answers from the last few minutes, so going back to a period is instant
let bars = [];        // what the chart shows: { label, short, count }

function forgetStats() {
    localStorage.removeItem("dash-stats");
    sessionStorage.removeItem("dash-stats");
    statsKey = "";
    statsAsked++;
    statsPage = null;
    statsKept.clear();
    $("statsRead").hidden = true;
}

/* ---------- Asking GoatCounter ---------- */
const pause = function (ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); };
// GoatCounter takes 4 requests a second. The browser sends 2 for each question (it first checks that it may ask),
// so questions go out one after the other, a little over half a second apart. A refused check looks like a lost connection.
let statsTurn = Promise.resolve();
async function statsApi(path, query, options) {
    const o = options || {};
    for (let attempt = 0; ; attempt++) {
        const turn = statsTurn;
        statsTurn = turn.then(function () { return o.wanted && !o.wanted() ? null : pause(550); });
        await turn;
        if (o.wanted && !o.wanted()) { const error = new Error("No longer needed."); error.stale = true; throw error; }
        let response;
        try {
            response = await fetch("https://" + (o.site || settings.data.stats) + ".goatcounter.com/api/v0/" + path + "?" + new URLSearchParams(query || {}), {
                cache: "no-store", credentials: "omit", headers: { Authorization: "Bearer " + (o.key || statsKey), "Content-Type": "application/json" }
            });
        } catch (err) {
            if (navigator.onLine && attempt < 3) { await pause(1000 + attempt * 1000); continue; }
            throw new Error(navigator.onLine ? "GoatCounter isn't answering right now. Try again in a minute." : "You seem to be offline. Check your connection and try again.");
        }
        if (response.ok) return response.json();
        if (response.status === 429 && attempt < 3) { await pause(1000 + attempt * 1000); continue; }
        const error = new Error(
            response.status === 401 ? "GoatCounter doesn't accept that key. Copy it again from its API page." :
            response.status === 403 ? "That key isn't allowed to read your stats. Make a new one with Read statistics ticked." :
            response.status === 429 ? "GoatCounter needs a short break. Try again in a few minutes." :
            "GoatCounter couldn't answer (error " + response.status + "). Try again in a minute.");
        error.key = response.status === 401 || response.status === 403;
        throw error;
    }
}
function statsAnswer(path, query, wanted) {
    const name = path + "?" + new URLSearchParams(query), kept = statsKept.get(name);
    if (kept && Date.now() - kept.time < 180000) return kept.answer;
    const answer = statsApi(path, query, { wanted: wanted });
    statsKept.set(name, { time: Date.now(), answer: answer });
    answer.catch(function () { statsKept.delete(name); });
    return answer;
}

/* ---------- The page ---------- */
async function showStats() {
    const show = function (id) { ["statsWait", "statsSetup", "statsRead"].forEach(function (one) { $(one).hidden = one !== id; }); $("statsRange").hidden = id !== "statsRead"; };
    const shown = !$("statsRead").hidden;
    if (!settings || !("stats" in settings.data)) { $("statsState").textContent = "Your website isn't ready for this yet."; return show("statsWait"); }
    const site = settings.data.stats;
    if (!site || !statsKey) {
        $("statsNew").hidden = !!site;
        $("statsAgain").hidden = !site;
        $("statsSite").value = site;
        showKeyLink();
        return show("statsSetup");
    }
    if (!shown) { $("statsState").textContent = "Getting your stats…"; show("statsWait"); $("statsParts").hidden = true; }
    document.querySelectorAll("#statsRange button").forEach(function (b) { b.setAttribute("aria-pressed", +b.dataset.days === statsDays); });
    $("statsTop").classList.add("old");
    $("statsParts").classList.add("old");
    const asked = ++statsAsked;
    const wanted = function () { return asked === statsAsked && !$("v-stats").hidden; };
    try {
        const paths = [];
        for (let more = true; more;) {
            const found = await statsAnswer("paths", { limit: 200, after: paths.length ? paths[paths.length - 1].id : 0 }, wanted);
            paths.push(...(found.paths || []));
            more = found.more && paths.length < 1000;
        }
        // What people do is counted next to the visits, so visits are asked for by page
        const pages = paths.filter(function (p) { return !p.event; });
        const only = { include_paths: statsPage ? statsPage.id : pages.map(function (p) { return p.id; }).join(",") };
        // Whole days on this device's clock. The day by day numbers cover two years: every period, and the one before it.
        const midnight = function (back) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - back); return d.toISOString(); };
        const first = new Date();
        const length = statsDays === 365 ? Math.round((Date.UTC(first.getFullYear(), first.getMonth(), first.getDate()) - Date.UTC(first.getFullYear(), first.getMonth() - 11, 1)) / 864e5) + 1 : statsDays;   // whole months
        const end = new Date(new Date(midnight(-1)) - 1000).toISOString();
        const days = pages.length ? (await statsAnswer("stats/total", Object.assign({ start: midnight(735), end: end }, only), wanted)).stats || [] : [];
        if (!wanted()) return;
        show("statsRead");
        const total = drawVisits(days, length);
        $("statsTop").classList.remove("old");
        if (!total) { $("statsParts").hidden = true; return; }
        const range = { start: midnight(length - 1), end: end }, top = Object.assign({ limit: 20 }, range, only);
        const found = await Promise.all([statsAnswer("stats/hits", Object.assign({ limit: 100 }, range), wanted), statsAnswer("stats/toprefs", top, wanted),
            statsAnswer("stats/locations", top, wanted), statsAnswer("stats/sizes", Object.assign({}, range, only), wanted)]);
        if (!wanted()) return;
        drawParts(total, days.slice(-length), found[0].hits || [], found[1].stats || [], found[2].stats || [], found[3].stats || []);
        $("statsParts").hidden = false;
        $("statsParts").classList.remove("old");
    } catch (err) {
        if (err.stale || !wanted()) return;
        console.error(err);
        if (err.key) { forgetStats(); showStats(); }
        else if ($("statsRead").hidden) $("statsState").textContent = err.message;
        else $("statsTop").classList.remove("old");
        toast(err.message, true);
    }
}

const PERIODS = { 7: "7 days", 30: "30 days", 84: "12 weeks", 365: "12 months" };
const number = function (n) { return n.toLocaleString("en-IN"); };
const visits = function (n) { return number(n) + (n === 1 ? " visit" : " visits"); };
const sum = function (list) { return list.reduce(function (n, one) { return n + one; }, 0); };

// The same place under one plain name, such as ig, l.instagram.com and com.instagram.android
const SOURCES = [["Instagram", "ig"], ["Facebook", "fb"], ["LinkedIn", "li"], ["YouTube", "yt"], ["WhatsApp", "wa"], ["Google"], ["Bing"], ["ChatGPT"], ["DuckDuckGo"], ["Threads"], ["Telegram"], ["Pinterest"], ["Reddit"], ["X", "twitter", "t.co", "x.com"]];
function sourceName(text) {
    if (!text) return "Direct or unknown";
    const short = text.replace(/^[a-z-]+:\/\//i, "").replace(/^(www|m)\./, "").replace(/\/$/, ""), host = short.split("/")[0].toLowerCase();
    if (/^(brevo|newsletter|sendinblue)$|sibforms|brevo\.com$|sendibm/.test(host)) return "Your newsletter";
    const known = SOURCES.find(function (s) { return s.some(function (one) { one = one.toLowerCase(); return host === one || (one.length > 3 && host.split(".").includes(one)); }); });
    return known ? known[0] : short;
}

// Compared with the period before, unless counting had only just begun then
function compared(total, before, length) {
    const earlier = sum(before.map(function (d) { return d.daily; }));
    const began = before.findIndex(function (d) { return d.daily; });
    if (!earlier || began > length / 4) return "";
    const more = total - earlier, percent = Math.round(Math.abs(more) / earlier * 100);
    const than = " the " + PERIODS[statsDays] + " before, which had " + number(earlier);
    if (!more || (earlier >= 20 && percent < 3)) return "About the same as" + than;
    return (more > 0 ? "▲ " : "▼ ") + (earlier < 20 ? number(Math.abs(more)) : percent + "%") + (more > 0 ? " more than" : " fewer than") + than;
}
// A month, a week or a day on the chart
function group(now) {
    const dated = function (day) { return new Date(day + "T00:00"); };
    const say = function (date, parts) { return date.toLocaleDateString("en-IN", parts); };
    const list = [];
    now.forEach(function (d, i) {
        const date = dated(d.day), last = list[list.length - 1];
        if (statsDays === 365 ? last && date.getDate() > 1 : statsDays === 84 && i % 7) { last.count += d.daily; return; }
        const short = { day: "numeric", month: "short" };
        if (statsDays === 365) list.push({ label: say(date, { month: "long", year: "numeric" }), short: say(date, { month: "short" }), count: d.daily });
        else if (statsDays === 84) list.push({ label: say(date, short) + " to " + say(dated(now[Math.min(i + 6, now.length - 1)].day), short), short: say(date, short), count: d.daily });
        else list.push({ label: say(date, { weekday: "short", day: "numeric", month: "short" }), short: say(date, statsDays === 7 ? { weekday: "short" } : short), count: d.daily });
    });
    const end = list[list.length - 1];
    if (statsDays === 365) end.label += " so far";
    else if (statsDays !== 84) end.label = end.short = "Today";
    return list;
}

const el = function (tag, text, name) { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (name) e.className = name; return e; };

function drawVisits(days, length) {
    const now = days.slice(-length), total = sum(now.map(function (d) { return d.daily; }));
    $("statsOnly").hidden = !statsPage;
    if (statsPage) $("statsOnlyName").textContent = statsPage.name;
    $("statsTotal").textContent = number(total);
    $("statsLabel").textContent = (total === 1 ? "visit" : "visits") + " in the last " + PERIODS[statsDays];
    $("statsBefore").textContent = compared(total, days.slice(0, -length).slice(-length), length);
    $("statsNone").hidden = total > 0;
    $("chartBox").hidden = !total;
    if (!total) return 0;

    bars = group(now);
    drawChart();
    const busiest = now.reduce(function (best, d) { return d.daily > best.daily ? d : best; });
    const first = days.findIndex(function (d) { return d.daily; });   // days before counting began don't lower the average
    const perDay = total / Math.min(now.length, days.length - first);
    $("statsFacts").replaceChildren(...[
        ["Today", visits(now[now.length - 1].daily)],
        ["On an average day", perDay < 10 ? visits(Math.round(perDay * 10) / 10) : visits(Math.round(perDay))],
        ["Busiest day", new Date(busiest.day + "T00:00").toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" }) + ", " + visits(busiest.daily)]
    ].map(function (f) { const box = el("div"); box.append(el("dt", f[0]), el("dd", f[1])); return box; }));
    return total;
}

// What the website reports besides visits, and the parts of the home page from top to bottom
const ACTIONS = [["signup", "joined the newsletter"], ["message", "sent you a message"], ["blog-button", "opened the blog from your home page"], ["talk", "played your Josh Talks video"],
    ["to-instagram", "went to your Instagram"], ["to-linkedin", "went to your LinkedIn"], ["to-x", "went to your X"], ["share", "copied a post's link"]];
const HOME = [["stories", "A few things I've learned"], ["work", "More than once, I considered walking away"], ["silence", "Ten days without talking"], ["running", "I still start too fast"],
    ["samayik", "48 minutes of sitting still"], ["why", "Your purpose statement"], ["journey", "How I got here"], ["speaking", "Ask me to speak"], ["reflections", "Newsletter"], ["instagram", "Instagram"], ["contact", "Write to me"]];
const plainPath = function (path) { return path.replace(/\/$/, "") || "/"; };
const pageName = function (p) {
    const path = plainPath(p.path);
    return path === "/" ? "Home page" : path === "/blog" ? "Blog" : (p.title || "").replace(/ \| Akhil Jain$/, "") || p.path;
};

function drawParts(total, now, hits, from, countries, sizes) {
    const pages = hits.filter(function (h) { return !h.event; });
    const done = new Map(hits.filter(function (h) { return h.event; }).map(function (h) { return [h.path.replace(/^\//, ""), h.count]; }));
    const only = statsPage && plainPath(statsPage.path);

    $("statsActions").replaceChildren(...ACTIONS.map(function (a) {
        const n = done.get(a[0]) || 0, li = el("li", undefined, n ? "" : "zero");
        li.append(el("b", number(n)), el("span", a[1]));
        return li;
    }));
    $("statsActions").parentElement.hidden = !!statsPage;

    // How many of a post's visitors reached its end
    const ended = function (path) { const n = done.get("finished" + path); return n || path.startsWith("/blog/") ? number(n || 0) + " read to the end" : ""; };
    drawList("statsPages", total, pages.map(function (p) {
        const path = plainPath(p.path);
        return { name: pageName(p), count: p.count, more: ended(path), press: function () { statsPage = { id: p.path_id, path: p.path, name: pageName(p) }; showStats(); scrollTo(0, 0); } };
    }));
    if (statsPage) $("statsPages").parentElement.hidden = true;
    $("statsEnded").textContent = only ? ended(only) : "";

    const home = pages.find(function (p) { return plainPath(p.path) === "/"; });
    $("statsReach").parentElement.hidden = true;
    if (home && (!only || only === "/")) drawList("statsReach", home.count, HOME.map(function (h) { return { name: h[1], count: done.get("part-" + h[0]) || 0 }; }), true);

    const sources = new Map();
    from.forEach(function (r) { const name = sourceName(r.name); sources.set(name, (sources.get(name) || 0) + r.count); });
    drawList("statsFrom", total, [...sources].map(function (s) { return { name: s[0], count: s[1], dim: s[0] === sourceName("") }; }));
    drawList("statsCountries", total, countries.map(function (c) { const known = c.name && c.name !== "(unknown)"; return { name: known ? c.name : "Unknown", count: c.count, dim: !known }; }));
    const devices = { Phone: 0, Tablet: 0, Computer: 0, Unknown: 0 };
    sizes.forEach(function (s) { devices[{ phone: "Phone", largephone: "Phone", tablet: "Tablet", desktop: "Computer", desktophd: "Computer" }[s.id] || "Unknown"] += s.count; });
    drawList("statsDevices", total, Object.keys(devices).map(function (name) { return { name: name, count: devices[name], dim: name === "Unknown" }; }).filter(function (d) { return d.count; }));
    drawTimes(now, total);
}
// The length of each bar is its share of `total`. What isn't known is grey.
function drawList(id, total, rows, inOrder) {
    if (!inOrder) rows.sort(function (a, b) { return b.count - a.count; });
    const items = rows.map(function (r, i) {
        const li = el("li", undefined, r.dim ? "dim" : ""), name = el(r.press ? "button" : "span", r.name, "what");
        const part = Math.min(100, r.count / total * 100), bar = el("i");
        if (r.press) { name.title = "Show only this page"; name.onclick = r.press; }
        bar.style.setProperty("--part", part + "%");
        li.hidden = !inOrder && i > 5;
        li.append(name, el("span", !r.count ? "" : part < 1 ? "under 1%" : Math.round(part) + "%", "share"), el("b", number(r.count)), bar);
        if (r.more) li.append(el("small", r.more));
        return li;
    });
    $(id).replaceChildren(...items);
    if (!inOrder && items.length > 6) {
        const li = el("li", undefined, "rest"), more = el("button", "Show " + (items.length - 6) + " more", "link");
        more.onclick = function () { items.forEach(function (one) { one.hidden = false; }); li.remove(); };
        li.append(more);
        $(id).append(li);
    }
    $(id).parentElement.hidden = !rows.length;
}

// Days of the week by three-hour blocks. Darker is busier.
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const SHADES = ["#f3edea", "#f1d9de", "#dfa9b6", "#a84862", "#8a1f3d"];
function drawTimes(now, total) {
    const hour = function (h) { return (h % 12 || 12) + (h % 24 < 12 ? " am" : " pm"); };
    const week = DAYS.map(function () { return [0, 0, 0, 0, 0, 0, 0, 0]; });
    now.forEach(function (d) { const day = (new Date(d.day + "T00:00").getDay() + 6) % 7; d.hourly.forEach(function (n, h) { week[day][Math.floor(h / 3)] += n; }); });
    const most = Math.max(...week.flat()), day = week.findIndex(function (w) { return w.includes(most); }), block = week[day].indexOf(most);
    $("statsBusy").textContent = total < 30 ? "Too few visits to show a pattern yet." : "Busiest on " + DAYS[day] + "s, " + hour(block * 3) + " to " + hour(block * 3 + 3) + ".";
    const head = el("tr");
    head.append(el("td"), ...week[0].map(function (n, i) { const th = el("th", hour(i * 3)); th.scope = "col"; return th; }));
    $("statsTimes").replaceChildren(head, ...week.map(function (w, i) {
        const tr = el("tr"), th = el("th", DAYS[i].slice(0, 3));
        th.scope = "row";
        tr.append(th, ...w.map(function (n) {
            const td = el("td", n ? number(n) : ""), shade = n ? Math.max(1, Math.ceil(n / most * 4)) : 0;
            td.style.background = SHADES[shade];
            if (shade > 2) td.style.color = "#fff";
            return td;
        }));
        return tr;
    }));
}

/* ---------- The chart ---------- */
let pointed = -1;
function drawChart() {
    const most = Math.max(...bars.map(function (b) { return b.count; }));
    const best = bars.find(function (b) { return b.count === most; });
    // The top line is a round number just above the highest bar
    let top = [2, 4, 6, 8].find(function (n) { return n >= most; });
    for (let ten = 10; !top; ten *= 10) top = [1, 1.2, 1.6, 2, 3, 4, 6, 8].map(function (n) { return Math.round(n * ten); }).find(function (n) { return n >= most; });
    $("chartTop").textContent = number(top);
    $("chartHalf").textContent = number(top / 2);
    $("chartBars").replaceChildren(...bars.map(function (b) {
        const slot = document.createElement("span"), bar = document.createElement("i");
        bar.style.height = b.count / top * 100 + "%";
        if (b === best) bar.className = "most";
        slot.append(bar);
        return slot;
    }));
    // A few dates, counted back from today so the newest always has one
    const step = Math.ceil(bars.length / 6);
    $("chartDates").replaceChildren(...bars.map(function (b, i) {
        const slot = document.createElement("span");
        const back = bars.length - 1 - i;
        if (back % step === 0) slot.textContent = b.short;
        if (bars.length > 7 && back / step % 2) slot.className = "extra";   // left out on a phone
        return slot;
    }));
    $("chart").setAttribute("aria-label", "Visits from " + bars[0].label + " to " + bars[bars.length - 1].label + ". Most: " + visits(best.count) + ", " + best.label + ". Use the arrow keys to read each one.");
    $("chartTable").replaceChildren(...bars.slice().reverse().map(function (b) {
        const tr = document.createElement("tr"), when = document.createElement("td"), count = document.createElement("td");
        when.textContent = b.label; count.textContent = number(b.count);
        tr.append(when, count);
        return tr;
    }));
    point(-1);
    $("chartBest").textContent = number(most);
    $("chartBest").style.bottom = most / top * 100 + "%";
    over($("chartBest"), bars.indexOf(best));
}
// Centres a label over a bar, without leaving the chart
function over(label, i) {
    const slot = $("chartBars").children[i], room = $("chartBars").clientWidth - label.offsetWidth;
    label.style.left = Math.max(0, Math.min(room, slot.offsetLeft + slot.offsetWidth / 2 - label.offsetWidth / 2)) + "px";
}
addEventListener("resize", function () { if (!$("chartBox").hidden && bars.length) over($("chartBest"), bars.findIndex(function (b) { return number(b.count) === $("chartBest").textContent; })); });
function point(i) {
    const slots = $("chartBars").children, tip = $("chartTip");
    if (slots[pointed]) slots[pointed].classList.remove("on");
    pointed = i;
    tip.hidden = !slots[i];
    if (!slots[i]) return;
    slots[i].classList.add("on");
    const count = document.createElement("b");
    count.textContent = visits(bars[i].count);
    tip.replaceChildren(count, " " + bars[i].label);
    over(tip, i);
}
const pointAt = function (e) {
    const box = $("chartBars").getBoundingClientRect();
    point(Math.max(0, Math.min(bars.length - 1, Math.floor((e.clientX - box.left) / box.width * bars.length))));
};
$("chart").addEventListener("pointermove", pointAt);
$("chart").addEventListener("pointerdown", pointAt);
$("chart").addEventListener("pointerleave", function (e) { if (e.pointerType === "mouse") point(-1); });
$("chart").addEventListener("blur", function () { point(-1); });
$("chart").addEventListener("keydown", function (e) {
    const to = { ArrowLeft: pointed < 0 ? bars.length - 1 : Math.max(0, pointed - 1), ArrowRight: Math.min(bars.length - 1, pointed + 1), Home: 0, End: bars.length - 1, Escape: -1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    point(to);
});
$("statsRange").addEventListener("click", function (e) {
    const b = e.target.closest("button");
    if (!b) return;
    statsDays = +b.dataset.days;
    showStats();
});

$("statsAll").addEventListener("click", function () { statsPage = null; showStats(); });

/* ---------- Setting up ---------- */
// Takes the account's name, or any address copied from GoatCounter
const siteName = function (text) {
    const found = /^(?:https?:\/\/)?([a-z0-9][a-z0-9-]*)(?:\.goatcounter\.com(?:\/.*)?)?$/i.exec(text.trim());
    return found && found[1].toLowerCase() !== "www" ? found[1].toLowerCase() : "";
};
function showKeyLink() {
    const site = siteName($("statsSite").value);
    $("statsKeyLink").href = site ? "https://" + site + ".goatcounter.com/user/api" : "https://www.goatcounter.com";
}
$("statsSite").addEventListener("input", showKeyLink);
$("statsForm").addEventListener("submit", function (e) {
    e.preventDefault();
    const site = siteName($("statsSite").value), key = $("statsKey").value.trim();
    if (!site) return toast("That isn't a GoatCounter address. It looks like akiduggar.goatcounter.com.", true);
    if (!/^[\w-]{20,}$/.test(key)) return toast("That doesn't look like the whole key. Copy it again from GoatCounter's API page.", true);
    working(e.target.querySelector("button"), "Checking…", async function () {
        await statsApi("stats/total", {}, { site: site, key: key });
        const first = settings.data.stats !== site;
        if (first) await saveSettings({ stats: site });
        statsKey = key;
        (localStorage.getItem("dash-token") ? localStorage : sessionStorage).setItem("dash-stats", key);
        $("statsKey").value = "";
        await showStats();
        if (first) toast("Done. Your site starts counting visits in a few minutes.");
    });
});
