"use strict";
// Visits to the website, counted by GoatCounter (no cookies, nothing that identifies a visitor).
// The account's name is public, in `stats` in the website's settings. Reading needs a key, which is kept in this browser.
let statsKey = localStorage.getItem("dash-stats") || sessionStorage.getItem("dash-stats") || "";
let statsDays = 30;
let statsAsked = 0;   // so a slow answer for one period can't replace a newer one
let bars = [];        // what the chart shows: { label, count }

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
    const show = function (id) { ["statsWait", "statsSetup", "statsRead"].forEach(function (one) { $(one).hidden = one !== id; }); };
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

const PERIODS = { 7: "7 days", 30: "30 days", 90: "90 days", 365: "12 months" };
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

function drawStats(length, days, pages, from, countries, sizes) {
    const now = days.slice(-length), before = days.slice(0, -length);
    const total = sum(now.map(function (d) { return d.daily; })), earlier = sum(before.map(function (d) { return d.daily; }));
    $("statsTotal").textContent = number(total);
    $("statsLabel").textContent = (total === 1 ? "visit" : "visits") + " in the last " + PERIODS[statsDays];
    $("statsBefore").textContent = earlier ? number(earlier) + " in the " + PERIODS[statsDays] + " before that" : "";
    $("statsNone").hidden = total > 0;
    $("statsParts").hidden = !total;
    if (!total) return;

    bars = [];
    now.forEach(function (d) {
        const date = new Date(d.day + "T00:00");
        const label = date.toLocaleDateString("en-IN", statsDays === 365 ? { month: "long", year: "numeric" } : { weekday: "short", day: "numeric", month: "long" });
        const last = bars[bars.length - 1];
        if (last && last.label === label) last.count += d.daily;   // a year is shown by month
        else bars.push({ label: label, short: date.toLocaleDateString("en-IN", statsDays === 365 ? { month: "short", year: "numeric" } : { day: "numeric", month: "short" }), count: d.daily });
    });
    drawChart();

    drawList("statsPages", pages.map(function (p) {
        return { name: p.path === "/" ? "Home page" : p.path.replace(/\/$/, "") === "/blog" ? "Blog" : (p.title || "").replace(/ \| Akhil Jain$/, "") || p.path, count: p.count };
    }));
    const sources = new Map();
    from.forEach(function (r) { const name = sourceName(r.name); sources.set(name, (sources.get(name) || 0) + r.count); });
    drawList("statsFrom", [...sources].map(function (s) { return { name: s[0], count: s[1] }; }).sort(function (a, b) { return b.count - a.count; }));
    drawList("statsCountries", countries.map(function (c) { return { name: c.name || "Not known", count: c.count }; }));
    const devices = { Phone: 0, Tablet: 0, Computer: 0, "Not known": 0 };
    sizes.forEach(function (s) { devices[{ phone: "Phone", largephone: "Phone", tablet: "Tablet", desktop: "Computer", desktophd: "Computer" }[s.id] || "Not known"] += s.count; });
    drawList("statsDevices", Object.keys(devices).map(function (name) { return { name: name, count: devices[name] }; })
        .filter(function (d) { return d.count; }).sort(function (a, b) { return b.count - a.count; }));
}
function drawList(id, rows) {
    const most = Math.max(...rows.map(function (r) { return r.count; }));
    $(id).replaceChildren(...rows.map(function (r) {
        const li = document.createElement("li"), name = document.createElement("span"), count = document.createElement("span"), bar = document.createElement("i");
        name.textContent = r.name;
        count.textContent = number(r.count);
        bar.style.width = r.count / most * 100 + "%";
        li.append(name, count, bar);
        return li;
    }));
    $(id).parentElement.hidden = !rows.length;
}

/* ---------- The chart ---------- */
let pointed = -1;
function drawChart() {
    const most = Math.max(...bars.map(function (b) { return b.count; }));
    // The top line is a round number: 2, 4, 10, 20, 40, 100…
    let top = 2;
    for (let i = 0; top < most; i++) top = [2, 4, 10][i % 3] * Math.pow(10, Math.floor(i / 3));
    $("chartTop").textContent = number(top);
    $("chartHalf").textContent = number(top / 2);
    $("chartBars").replaceChildren(...bars.map(function (b) {
        const slot = document.createElement("span"), bar = document.createElement("i");
        bar.style.height = b.count / top * 100 + "%";
        slot.append(bar);
        return slot;
    }));
    $("chartStart").textContent = bars[0].short;
    $("chartEnd").textContent = statsDays === 365 ? bars[bars.length - 1].short : "Today";
    const best = bars.find(function (b) { return b.count === most; });
    $("chart").setAttribute("aria-label", "Visits from " + bars[0].label + " to " + bars[bars.length - 1].label + ". Most: " + visits(best.count) + ", " + best.label + ". Use the arrow keys to read each one.");
    $("chartTable").replaceChildren(...bars.slice().reverse().map(function (b) {
        const tr = document.createElement("tr"), when = document.createElement("td"), count = document.createElement("td");
        when.textContent = b.label; count.textContent = number(b.count);
        tr.append(when, count);
        return tr;
    }));
    point(-1);
}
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
    const room = $("chartBars").clientWidth - tip.offsetWidth;
    tip.style.left = Math.max(0, Math.min(room, slots[i].offsetLeft + slots[i].offsetWidth / 2 - tip.offsetWidth / 2)) + "px";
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
