"use strict";
// Visits to the website, counted by GoatCounter (no cookies, nothing that identifies a visitor).
// The account's name is public, in `stats` in the website's settings. Reading needs a key, which is kept in this browser.
let statsKey = localStorage.getItem("dash-stats") || sessionStorage.getItem("dash-stats") || "";
let statsDays = 30;
let statsAsked = 0;   // so a slow answer for one period can't replace a newer one
let bars = [];        // what the chart shows: { label, short, count }

function forgetStats() {
    localStorage.removeItem("dash-stats");
    sessionStorage.removeItem("dash-stats");
    statsKey = "";
    statsAsked++;
    $("statsRead").hidden = true;
}

/* ---------- Asking GoatCounter ---------- */
const pause = function (ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); };
let statsTurn = Promise.resolve();
async function statsApi(path, query, site, key) {
    for (let attempt = 0; ; attempt++) {
        // It allows 4 questions a second, so they go out one after the other
        const turn = statsTurn;
        statsTurn = turn.then(function () { return pause(260); });
        await turn;
        let response;
        try {
            response = await fetch("https://" + (site || settings.data.stats) + ".goatcounter.com/api/v0/" + path + "?" + new URLSearchParams(query || {}), {
                cache: "no-store", credentials: "omit", headers: { Authorization: "Bearer " + (key || statsKey), "Content-Type": "application/json" }
            });
        } catch (err) {
            throw new Error("Couldn't reach GoatCounter. Check your connection and the address, and try again.");
        }
        if (response.ok) return response.json();
        if (response.status === 429 && attempt < 3) { await pause(1100); continue; }
        const error = new Error(
            response.status === 401 ? "GoatCounter doesn't accept that key. Copy it again from its API page." :
            response.status === 403 ? "That key isn't allowed to read your stats. Make a new one with Read statistics ticked." :
            "GoatCounter couldn't answer (error " + response.status + "). Try again in a minute.");
        error.key = response.status === 401 || response.status === 403;
        throw error;
    }
}

/* ---------- The page ---------- */
async function showStats() {
    const show = function (id) { ["statsWait", "statsSetup", "statsRead"].forEach(function (one) { $(one).hidden = one !== id; }); $("statsRange").hidden = id !== "statsRead"; };
    if (!settings || !("stats" in settings.data)) { $("statsState").textContent = "Your website isn't ready for this yet."; return show("statsWait"); }
    const site = settings.data.stats;
    if (!site || !statsKey) {
        $("statsNew").hidden = !!site;
        $("statsAgain").hidden = !site;
        $("statsSite").value = site;
        showKeyLink();
        return show("statsSetup");
    }
    if ($("statsRead").hidden) { $("statsState").textContent = "Getting your stats…"; show("statsWait"); }
    document.querySelectorAll("#statsRange button").forEach(function (b) { b.setAttribute("aria-pressed", +b.dataset.days === statsDays); });
    $("statsBody").classList.add("old");
    const asked = ++statsAsked;
    try {
        // Whole days on this device's clock. The day by day numbers go back twice as far, for the comparison.
        const first = new Date();
        const days = statsDays === 365 ? Math.round((Date.UTC(first.getFullYear(), first.getMonth(), first.getDate()) - Date.UTC(first.getFullYear(), first.getMonth() - 11, 1)) / 864e5) + 1 : statsDays;   // whole months
        const midnight = function (back) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - back); return d.toISOString(); };
        const end = new Date(new Date(midnight(-1)) - 1000).toISOString();
        const range = { start: midnight(days - 1), end: end };
        const top = Object.assign({ limit: 10 }, range);
        const found = await Promise.all([
            statsApi("stats/total", { start: midnight(days * 2 - 1), end: end }),
            statsApi("stats/hits", top), statsApi("stats/toprefs", top), statsApi("stats/locations", top), statsApi("stats/sizes", range)
        ]);
        if (asked !== statsAsked) return;
        show("statsRead");
        drawStats(days, found[0].stats || [], found[1].hits || [], found[2].stats || [], found[3].stats || [], found[4].stats || []);
    } catch (err) {
        if (asked !== statsAsked) return;
        console.error(err);
        if (err.key) { forgetStats(); showStats(); }
        else if ($("statsRead").hidden) $("statsState").textContent = err.message;
        toast(err.message, true);
    } finally {
        if (asked === statsAsked) $("statsBody").classList.remove("old");
    }
}

const PERIODS = { 7: "7 days", 30: "30 days", 84: "12 weeks", 365: "12 months" };
const number = function (n) { return n.toLocaleString("en-IN"); };
const visits = function (n) { return number(n) + (n === 1 ? " visit" : " visits"); };
const sum = function (list) { return list.reduce(function (n, one) { return n + one; }, 0); };

// The same place under one plain name, such as l.instagram.com and instagram.com/akiduggar
const SOURCES = [[/^t\.co$|^(x|twitter)(\.com)?$/, "X"], [/(^|\.)google(\.[a-z.]+)?$/, "Google"],
    ...["Instagram", "LinkedIn", "Facebook", "YouTube", "WhatsApp", "Bing", "ChatGPT"].map(function (name) { return [new RegExp("(^|\\.)" + name.toLowerCase() + "(\\.com)?$"), name]; })];
function sourceName(text) {
    if (!text) return "Opened directly, or not known";
    const short = text.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");
    const known = SOURCES.find(function (s) { return s[0].test(short.split("/")[0].toLowerCase()); });
    return known ? known[1] : short;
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

function drawStats(length, days, pages, from, countries, sizes) {
    const now = days.slice(-length), total = sum(now.map(function (d) { return d.daily; }));
    $("statsTotal").textContent = number(total);
    $("statsLabel").textContent = (total === 1 ? "visit" : "visits") + " in the last " + PERIODS[statsDays];
    $("statsBefore").textContent = compared(total, days.slice(0, -length), length);
    $("statsNone").hidden = total > 0;
    $("chartBox").hidden = $("statsParts").hidden = !total;
    if (!total) return;

    bars = group(now);
    drawChart();
    const busiest = now.reduce(function (best, d) { return d.daily > best.daily ? d : best; });
    const first = days.findIndex(function (d) { return d.daily; });   // days before counting began don't lower the average
    const perDay = total / Math.min(now.length, days.length - first);
    $("statsFacts").replaceChildren(...[
        ["Today", visits(now[now.length - 1].daily)],
        ["On an average day", perDay < 10 ? visits(Math.round(perDay * 10) / 10) : visits(Math.round(perDay))],
        ["Busiest day", new Date(busiest.day + "T00:00").toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" }) + ", " + visits(busiest.daily)]
    ].map(function (f) {
        const box = document.createElement("div"), name = document.createElement("dt"), value = document.createElement("dd");
        name.textContent = f[0]; value.textContent = f[1];
        box.append(name, value);
        return box;
    }));

    drawList("statsPages", total, pages.map(function (p) {
        return { name: p.path === "/" ? "Home page" : p.path.replace(/\/$/, "") === "/blog" ? "Blog" : (p.title || "").replace(/ \| Akhil Jain$/, "") || p.path, count: p.count };
    }));
    const sources = new Map();
    from.forEach(function (r) { const name = sourceName(r.name); sources.set(name, (sources.get(name) || 0) + r.count); });
    drawList("statsFrom", total, [...sources].map(function (s) { return { name: s[0], count: s[1], dim: s[0] === sourceName("") }; }));
    drawList("statsCountries", total, countries.map(function (c) { const known = c.name && c.name !== "(unknown)"; return { name: known ? c.name : "Not known", count: c.count, dim: !known }; }));
    const devices = { Phone: 0, Tablet: 0, Computer: 0, "Not known": 0 };
    sizes.forEach(function (s) { devices[{ phone: "Phone", largephone: "Phone", tablet: "Tablet", desktop: "Computer", desktophd: "Computer" }[s.id] || "Not known"] += s.count; });
    drawList("statsDevices", total, Object.keys(devices).map(function (name) { return { name: name, count: devices[name], dim: name === "Not known" }; }).filter(function (d) { return d.count; }));
}
// The length of each bar is its share of all visits. What isn't known is grey.
function drawList(id, total, rows) {
    rows.sort(function (a, b) { return b.count - a.count; });
    const items = rows.map(function (r, i) {
        const li = document.createElement("li"), name = document.createElement("span"), share = document.createElement("span"), count = document.createElement("b"), bar = document.createElement("i");
        const part = Math.min(100, r.count / total * 100);
        name.textContent = r.name;
        share.textContent = part < 1 ? "under 1%" : Math.round(part) + "%";
        count.textContent = number(r.count);
        bar.style.width = part + "%";
        if (r.dim) li.className = "dim";
        li.hidden = i > 4;
        li.append(bar, name, share, count);
        return li;
    });
    $(id).replaceChildren(...items);
    if (items.length > 5) {
        const li = document.createElement("li"), more = document.createElement("button");
        more.className = "link";
        more.textContent = "Show " + (items.length - 5) + " more";
        more.onclick = function () { items.forEach(function (one) { one.hidden = false; }); li.remove(); };
        li.append(more);
        $(id).append(li);
    }
    $(id).parentElement.hidden = !rows.length;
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
        await statsApi("stats/total", {}, site, key);
        const first = settings.data.stats !== site;
        if (first) await saveSettings({ stats: site });
        statsKey = key;
        (localStorage.getItem("dash-token") ? localStorage : sessionStorage).setItem("dash-stats", key);
        $("statsKey").value = "";
        await showStats();
        if (first) toast("Done. Your site starts counting visits in a few minutes.");
    });
});
