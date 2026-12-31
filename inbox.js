"use strict";
// Messages from the website's contact form. They are kept by a small script in Akhil's own Google account.
// The script's link is public (the website posts to it). Reading needs the inbox key, which is kept in this browser and in the script.
let inboxKey = localStorage.getItem("dash-inbox") || sessionStorage.getItem("dash-inbox") || "";
let messages = null;    // newest first, or null until they have been fetched
let inboxView = "new";
let inboxSaving = 0;    // changes on their way to Google
let inboxChanges = 0;   // every change made here so far
let inboxAsked = 0;     // when the messages were last asked for
let inboxAgain = false; // setting it up from the start although the website already has a link
const LINK = /https:\/\/script\.google\.com\/(?:a\/(?:macros\/)?[\w.-]+\/)?(?:macros\/)?s\/[\w-]+\/exec/;

// What runs at Google. It asks for no access to anything else in the account.
const SCRIPT = String.raw`const KEY = "PUT-KEY-HERE";
// Keeps the messages from the contact form on akiduggar.com. The key above opens them, so don't share it.

function doPost(e) {
  const p = (e && e.parameter) || {};
  if (!p.action) return reply(add(p));
  if (p.key !== KEY) return reply({ error: "key" });
  const store = PropertiesService.getScriptProperties();
  const ids = String(p.ids || "").split(",").filter(function (id) { return id.indexOf("m-") === 0; });
  if (p.action === "delete") ids.forEach(function (id) { store.deleteProperty(id); });
  if (p.action === "mark") ids.forEach(function (id) {
    const text = store.getProperty(id);
    if (!text) return;
    const m = JSON.parse(text);
    m.read = p.read === "yes";
    store.setProperty(id, JSON.stringify(m));
  });
  if (p.action !== "list") return reply({ success: true });
  const all = store.getProperties();
  return reply({ success: true, messages: Object.keys(all).filter(isMessage).map(function (id) {
    return Object.assign({ id: id }, JSON.parse(all[id]));
  }) });
}

function doGet() {
  return ContentService.createTextOutput("This link works. Paste it into your dashboard.");
}

function add(p) {
  const m = { time: Date.now(), name: text(p.name, 200), email: text(p.email, 254), type: text(p.type, 100),
    message: text(p.message, 8000), list: p.monthly_reflection === "Yes", read: false };
  if (p.botcheck || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m.email) || !m.message) return { success: false };
  // Google keeps at most 9 KB for each message. The email always has all of it.
  while (Utilities.newBlob(JSON.stringify(m)).getBytes().length > 8500) {
    m.message = m.message.slice(0, Math.floor(m.message.length * 0.9));
    m.cut = true;
  }
  const store = PropertiesService.getScriptProperties();
  const id = "m-" + m.time.toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  try {
    store.setProperty(id, JSON.stringify(m));
  } catch (err) {
    // Full: make room by letting go of the oldest messages already read, never the new ones
    const all = store.getProperties();
    Object.keys(all).filter(function (key) { return isMessage(key) && JSON.parse(all[key]).read; }).sort().slice(0, 20)
      .forEach(function (key) { store.deleteProperty(key); });
    store.setProperty(id, JSON.stringify(m));
  }
  return { success: true };
}

function isMessage(id) { return id.indexOf("m-") === 0; }
function text(value, most) { return String(value || "").trim().slice(0, most); }
function reply(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
`;

function forgetInbox() {
    localStorage.removeItem("dash-inbox");
    sessionStorage.removeItem("dash-inbox");
    inboxKey = ""; messages = null; inboxAsked = 0; inboxAgain = false;
    showInboxCount();
}
function keepInboxKey(key) {
    inboxKey = key;
    (localStorage.getItem("dash-token") ? localStorage : sessionStorage).setItem("dash-inbox", key);
}

async function inbox(fields, link) {
    let response, data = null;
    try {
        response = await fetch(link || settings.data.inbox, { method: "POST", cache: "no-store", credentials: "omit", body: new URLSearchParams(fields) });
    } catch (err) {
        throw new Error("Couldn't reach your messages at Google. Check your connection and try again.");
    }
    try { data = JSON.parse(await response.text()); } catch (err) { /* problems come as a web page */ }
    if (data && data.error === "key") { const error = new Error("The inbox key on this device doesn't open your messages."); error.key = true; throw error; }
    if (!data) throw new Error("Google didn't answer the way your inbox script does. Try again in a minute.");
    return data;
}

/* ---------- Reading ---------- */
const unread = function () { return (messages || []).filter(function (m) { return !m.read; }); };
function showInboxCount() {
    const n = unread().length;
    $("inboxCount").textContent = n ? " (" + n + ")" : "";
}
async function fetchMessages() {
    inboxAsked = Date.now();
    const before = inboxChanges;
    const found = (await inbox({ action: "list", key: inboxKey })).messages;
    if (!inboxKey) return;        // signed out meanwhile
    if (!inboxSaving && before === inboxChanges) messages = found.sort(function (a, b) { return b.time - a.time; });   // else what is on screen is newer
    showInboxCount();
}
const inboxReady = function () { return !!(inboxKey && settings && settings.data.inbox && !inboxAgain); };
// Quietly, for the number in the menu. On the Messages page it looks again sooner, because someone is waiting there.
async function checkInbox() {
    const reading = !$("v-messages").hidden;
    if (document.hidden || busy || !inboxReady() || Date.now() - inboxAsked < (reading ? 5000 : 60000)) return;
    try { await fetchMessages(); if (!$("v-messages").hidden) drawMessages(); }
    catch (err) { console.error(err); }
}
document.addEventListener("visibilitychange", function () { if (!document.hidden) checkInbox(); });
addEventListener("focus", checkInbox);
setInterval(function () { if (!$("v-messages").hidden) checkInbox(); }, 30000);

async function showMessages() {
    const show = function (id) { ["inboxWait", "inboxSetup", "inboxUnlock", "inboxRead"].forEach(function (one) { $(one).hidden = one !== id; }); };
    if (!settings || !("inbox" in settings.data)) { $("inboxState").textContent = "Your website isn't ready for this yet."; return show("inboxWait"); }
    if (!settings.data.inbox || inboxAgain) {
        if (!inboxKey) keepInboxKey([...crypto.getRandomValues(new Uint8Array(32))].map(function (n) { return n.toString(16).padStart(2, "0"); }).join(""));
        return show("inboxSetup");
    }
    if (!inboxKey) return show("inboxUnlock");
    if (messages) { drawMessages(); show("inboxRead"); }
    else { $("inboxState").textContent = "Getting your messages…"; show("inboxWait"); }
    try {
        await fetchMessages();
        drawMessages();
        show("inboxRead");
    } catch (err) {
        console.error(err);
        if (err.key) { forgetInbox(); show("inboxUnlock"); }
        else if (!messages) $("inboxState").textContent = err.message;
        toast(err.message, true);
    }
}

function drawMessages() {
    if (!messages) return;   // signed out meanwhile
    const fresh = unread();
    const rows = inboxView === "new" ? fresh : messages.filter(function (m) { return m.read; });
    $("showNew").textContent = "New (" + fresh.length + ")";
    $("showRead").textContent = "Read (" + (messages.length - fresh.length) + ")";
    $("showNew").setAttribute("aria-pressed", inboxView === "new");
    $("showRead").setAttribute("aria-pressed", inboxView === "read");
    $("readAll").hidden = inboxView !== "new" || rows.length < 2;
    $("messages").replaceChildren(...rows.map(drawMessage));
    if (!rows.length) {
        const li = document.createElement("li");
        li.className = "none";
        li.textContent = inboxView === "new" ? "No new messages." : "Messages you mark as read are kept here.";
        $("messages").append(li);
    }
    showInboxCount();
}
function drawMessage(m) {
    const li = document.createElement("li");
    const add = function (tag, text, name) { const el = document.createElement(tag); el.textContent = text; if (name) el.className = name; li.append(el); return el; };
    const when = new Date(m.time).toLocaleString("en-IN", { day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" });
    add("h2", m.name || m.email);
    add("p", (m.type ? m.type + ", " : "") + when, "hint");
    add("p", m.email, "hint");
    add("p", m.message, "said");
    if (m.cut) add("p", "This message was too long to keep whole. The rest is in your email.", "hint");
    if (m.list) add("p", "Asked for the monthly reflection.", "hint");
    const row = add("div", "", "row");
    const reply = document.createElement("a");
    reply.className = "btn plain";
    reply.textContent = "Reply";
    reply.href = "mailto:" + encodeURIComponent(m.email).replace("%40", "@") + "?subject=" + encodeURIComponent("Re: your message on " + DOMAIN) +
        "&body=" + encodeURIComponent("\n\n\nOn " + when + ", you wrote:\n" + m.message.slice(0, 1000));
    const button = function (text, name, act) { const b = document.createElement("button"); b.className = name; b.textContent = text; b.onclick = act; row.append(b); };
    button(m.read ? "Mark as new" : "Mark as read", "btn", function () { mark([m], !m.read); });
    row.append(reply);
    button("Delete", "link", async function () {
        if (!await ask("Delete this message from " + (m.name || m.email) + "? The email you got stays in your mailbox.", "Delete")) return;
        const before = messages;
        messages = messages.filter(function (one) { return one.id !== m.id; });
        change({ action: "delete", ids: m.id }, function () { messages = before; });
    });
    return li;
}
// Shows the change at once, and takes it back if Google didn't get it
async function change(fields, undo) {
    drawMessages();
    inboxSaving++;
    inboxChanges++;
    try { await inbox(Object.assign({ key: inboxKey }, fields)); }
    catch (err) {
        console.error(err);
        if (messages) { undo(); drawMessages(); }
        toast("That wasn't saved. " + err.message, true);
    } finally { inboxSaving--; }
}
function mark(some, read) {
    some.forEach(function (m) { m.read = read; });
    return change({ action: "mark", ids: some.map(function (m) { return m.id; }).join(","), read: read ? "yes" : "no" },
        function () { some.forEach(function (m) { m.read = !read; }); });
}
$("showNew").addEventListener("click", function () { inboxView = "new"; drawMessages(); });
$("showRead").addEventListener("click", function () { inboxView = "read"; drawMessages(); });
$("readAll").addEventListener("click", function () { mark(unread(), true); });

/* ---------- Setting up ---------- */
async function copy(button, text) {
    const before = button.textContent;
    try { await navigator.clipboard.writeText(text); button.textContent = "Copied"; setTimeout(function () { button.textContent = before; }, 2000); }
    catch (err) { toast("This browser didn't allow copying. Try again.", true); }
}
$("copyScript").addEventListener("click", function () { copy(this, SCRIPT.replace("PUT-KEY-HERE", inboxKey)); });
$("copyInboxKey").addEventListener("click", function () { copy(this, inboxKey); });
$("inboxForm").addEventListener("submit", function (e) {
    e.preventDefault();
    const link = LINK.exec($("inboxLink").value);
    if (!link) return toast("That isn't the web app link. It starts with https://script.google.com and ends in /exec.", true);
    working(e.target.querySelector("button"), "Checking…", async function () {
        // Leave a message the way the website does, then look for it with the key
        const email = "check-" + Date.now().toString(36) + "@" + DOMAIN;
        const wrong = "Google didn't let the website in. In your script, choose Deploy, then New deployment, and check that Execute as says Me and Who has access says Anyone. Then paste the new link.";
        let found;
        try {
            await inbox({ name: "Test", email: email, type: "Test", message: "Test" }, link[0]);
            found = (await inbox({ action: "list", key: inboxKey }, link[0])).messages.filter(function (m) { return m.email === email; });
        } catch (err) {
            throw new Error(err.key ? "That script has a different key. Copy the code again, replace everything in the script, then choose Deploy, New deployment, and paste the new link." : wrong);
        }
        if (!found.length) throw new Error("The test message didn't arrive. Copy the code again and check that it replaced everything in the script.");
        await inbox({ action: "delete", key: inboxKey, ids: found.map(function (m) { return m.id; }).join(",") }, link[0]);
        await saveSettings({ inbox: link[0] });
        inboxAgain = false;
        messages = null;
        $("inboxLink").value = "";
        await showMessages();
        toast("Done. Messages sent from your site will show up here in about 10 minutes, once browsers let go of the old page.");
    });
});
$("unlockForm").addEventListener("submit", function (e) {
    e.preventDefault();
    const key = /[0-9a-f]{64}/.exec($("inboxKey").value);
    if (!key) return toast("That doesn't look like the inbox key. It is 64 letters and numbers long.", true);
    working(e.target.querySelector("button"), "Opening…", async function () {
        await inbox({ action: "list", key: key[0] });
        keepInboxKey(key[0]);
        $("inboxKey").value = "";
        await showMessages();
    });
});
$("inboxRestart").addEventListener("click", async function () {
    if (!await ask("Set up a new inbox? Messages in the old one won't show here any more. They are still in your email.", "Set up again")) return;
    forgetInbox();
    inboxAgain = true;
    showMessages();
});
