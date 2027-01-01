"use strict";
// Never run inside another website's page, where someone could trick you into pressing a button
if (top !== self) { document.body.replaceChildren(); throw new Error("The dashboard doesn't open inside other pages."); }
const REPO = "akizel/my-website";
const BRANCH = "main";
const SITE = "https://akiduggar.com";
const RAW = "https://raw.githubusercontent.com/" + REPO + "/" + BRANCH;
const $ = function (id) { return document.getElementById(id); };

const FIELDS = {
    signup: [
        ["signup_show", "Show the sign-up form", "check"],
        ["signup_heading", "Heading"], ["signup_text", "Text", "long"], ["signup_button", "Button"],
        ["signup_note", "Consent note", "long"], ["signup_thanks", "Message after signing up"],
        ["signup_subject", "Subject of the sign-up emails you receive"],
        ["brevo_form", "Brevo sign-up form link", "brevo", "Puts new sign-ups on your newsletter list. Leave it empty to stop that."],
        ["web3forms_key", "Web3Forms access key", "key", "Decides which mailbox gets the sign-ups. Your contact form uses it too."]
    ],
    blog: [
        ["blog_heading", "Heading on the blog page"], ["blog_intro", "Introduction", "long"],
        ["blog_empty", "Message while there are no posts"], ["home_button", "Button on your home page that opens the blog"]
    ]
};

const NEEDS_WRITE = "Your key isn't allowed to change my-website yet. On GitHub, open the key, choose Edit, check that my-website is selected, and set Contents to Read and write. The same key will then work here.";

// The wording from before the list moved to Brevo, replaced once it does unless Akhil has changed it
const OLD_NOTE = "Your address comes to me through a service called Web3Forms. I'll only use it to send you the note. Reply to any of them if you want to stop.";

let token = localStorage.getItem("dash-token") || sessionStorage.getItem("dash-token") || "";
let posts = [];          // what is on GitHub
let settings = null;     // { data, sha }
let photos = [];         // paths of the blog photos on GitHub
let current = null;      // the post in the editor
let busy = false;

/* ---------- Drafts, kept in this browser only ---------- */
const idb = new Promise(function (ok, fail) {
    const open = indexedDB.open("dashboard", 1);
    open.onupgradeneeded = function () { open.result.createObjectStore("drafts", { keyPath: "id" }); };
    open.onsuccess = function () { ok(open.result); };
    open.onerror = function () { fail(open.error); };
});
async function drafts(mode, work) {
    const db = await idb;
    return new Promise(function (ok, fail) {
        const tx = db.transaction("drafts", mode);
        const request = work(tx.objectStore("drafts"));
        tx.oncomplete = function () { ok(request.result); };
        tx.onerror = tx.onabort = function () { fail(tx.error); };
    });
}
const allDrafts = function () { return drafts("readonly", function (s) { return s.getAll(); }); };
const putDraft = function (d) { return drafts("readwrite", function (s) { return s.put(d); }); };
const dropDraft = function (id) { return drafts("readwrite", function (s) { return s.delete(id); }); };

/* ---------- GitHub ---------- */
async function api(path, method, body) {
    let response;
    try {
        response = await fetch("https://api.github.com/repos/" + REPO + path, {
            method: method || "GET", cache: "no-store",
            headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
            body: body ? JSON.stringify(body) : undefined
        });
    } catch (err) {
        throw new Error("Couldn't reach GitHub. Check your connection and try again.");
    }
    if (response.ok) return response.json();
    const said = await response.json().then(function (j) { return j.message || ""; }, function () { return ""; });
    const error = new Error(
        response.status === 401 ? "GitHub no longer accepts your key. Sign out and create a new one." :
        /not accessible by personal access token/i.test(said) ? NEEDS_WRITE :
        "GitHub couldn't do that. It said: " + (said || "no reason given") + " (error " + response.status + ")");
    error.status = response.status;
    throw error;
}
function decode(base64) {
    return new TextDecoder().decode(Uint8Array.from(atob(base64.replace(/\s/g, "")), function (c) { return c.charCodeAt(0); }));
}
async function readTree() {
    const head = (await api("/git/ref/heads/" + BRANCH)).object.sha;
    // Asked for by commit, the file list answers with the commit's id, so get the tree's own id from the commit
    const root = (await api("/git/commits/" + head)).tree.sha;
    const tree = await api("/git/trees/" + root + "?recursive=1");
    return { head: head, tree: root, files: new Map(tree.tree.map(function (f) { return [f.path, f.sha]; })) };
}
async function load() {
    const state = await readTree();
    const paths = [...state.files.keys()].filter(function (p) { return /^_posts\/\d{4}-\d\d-\d\d-.+\.html$/.test(p); });
    const read = async function (path) { return decode((await api("/git/blobs/" + state.files.get(path))).content); };
    const settingsSha = state.files.get("_data/settings.json");
    const results = await Promise.all([
        Promise.all(paths.map(async function (path) { return parsePost(path, state.files.get(path), await read(path)); })),
        settingsSha ? read("_data/settings.json") : null
    ]);
    posts = results[0];
    photos = [...state.files.keys()].filter(function (p) { return p.startsWith("img/blog/"); });
    settings = results[1] ? { data: JSON.parse(results[1]), sha: settingsSha } : null;
}
// One commit for the post and its photos together, so the site never shows half a change.
// `expected` is [path, version we opened], or a list of them: if one changed elsewhere since, stop rather than overwrite.
async function save(message, files, expected) {
    const entries = [];
    for (const f of files) {
        const entry = { path: f.path, mode: "100644", type: "blob" };
        if (f.remove) entry.sha = null;
        else if (f.base64) entry.sha = (await api("/git/blobs", "POST", { content: f.base64, encoding: "base64" })).sha;
        else entry.content = f.text;
        entries.push(entry);
    }
    for (let attempt = 0; ; attempt++) {
        const now = await readTree();
        const wrong = (Array.isArray(expected[0]) ? expected : [expected]).find(function (e) { return (now.files.get(e[0]) || null) !== e[1]; });
        if (wrong) {
            const error = new Error(wrong[1] ? "This was changed somewhere else since you opened it. Reload the page to get the newest version." : "A post with this title and date already exists. Change the title.");
            error.stale = !!wrong[1];
            throw error;
        }
        const tree = await api("/git/trees", "POST", { base_tree: now.tree, tree: entries.filter(function (e) { return e.sha !== null || now.files.has(e.path); }) });   // GitHub refuses to remove what is already gone
        const commit = await api("/git/commits", "POST", { message: message, tree: tree.sha, parents: [now.head] });
        try {
            await api("/git/refs/heads/" + BRANCH, "PATCH", { sha: commit.sha, force: false });
            return;
        } catch (err) {
            if (err.status !== 422 || attempt === 2) throw err;   // someone saved a moment before us: try again on top
        }
    }
}

/* ---------- Post files ---------- */
function parsePost(path, sha, text) {
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
    const post = { id: path, path: path, sha: sha, slug: path.slice(18, -5), title: "", kind: "Essay", date: path.slice(7, 17), published: true, publish_at: "", summary: "", cover: "", cover_alt: "", cover_size: "", body: "" };
    if (!match) { post.body = text; return post; }
    for (const line of match[1].split(/\r?\n/)) {
        const cut = line.indexOf(":");
        const key = line.slice(0, cut).trim();
        let value = line.slice(cut + 1).trim();
        if (value[0] === '"') { try { value = JSON.parse(value); } catch (err) { /* keep the text as it is */ } }
        if (key === "published") post.published = value !== "false";
        else if (key === "date") post.date = value.slice(0, 10);
        else if (["title", "kind", "summary", "cover", "cover_alt", "cover_size", "updated", "publish_at"].includes(key)) post[key] = value;
    }
    post.body = match[2].trim().replace(/&#123;/g, "{");
    return post;
}
function writePost(post, version) {
    const q = JSON.stringify;
    return ["---", "title: " + q(post.title), "kind: " + q(post.kind), "date: " + post.date, "published: " + post.published,
        // The website's own job looks for this line, publishes the post at that time and removes the line
        ...(post.publish_at ? ["publish_at: " + q(post.publish_at)] : []),
        "summary: " + q(post.summary), "cover: " + q(post.cover), "cover_alt: " + q(post.cover_alt), ...(post.cover && post.cover_size ? ["cover_size: " + q(post.cover_size)] : []), "updated: " + q(version), "---",
        post.body.replace(/\{(?=[{%])/g, "&#123;"), ""].join("\n");
}
const slugify = function (title) {
    return title.normalize("NFKD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 70).replace(/-+$/, "") || "post-" + Date.now().toString(36);
};
// Photos already on the site are shown from GitHub, so they appear before the site has rebuilt
const forEditor = function (src) { return src.startsWith("/img/") ? RAW + src : src; };
const forFile = function (src) { return src.startsWith(RAW + "/img/") ? src.slice(RAW.length) : /^(\/img\/|data:image\/(webp|jpeg|png);)/.test(src) ? src : ""; };
const editorHtml = function (html) { return cleanHtml(html, function (src) { return forEditor(forFile(src)); }); };
const today = function () { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const localTime = function (at) { const d = new Date(at); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const niceTime = function (at) { return new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }); };
const stateOf = function (post) { return post.published ? "Live" : !post.publish_at ? "Hidden" : new Date(post.publish_at) > new Date() ? "Scheduled for " + niceTime(post.publish_at) : "Going live in a few minutes"; };
const niceDate = function (date) { return date ? new Date(date + "T00:00").toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }) : ""; };

/* ---------- Small helpers ---------- */
let toastTimer;
function toast(text, bad, link) {
    const box = $("toast");
    box.textContent = text;
    box.className = "show" + (bad ? " bad" : "");
    if (link) { const a = document.createElement("a"); a.href = link; a.target = "_blank"; a.rel = "noopener"; a.textContent = "See it"; box.append(" ", a); }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.className = ""; }, bad || link ? 20000 : 5000);
}
// `field`, if given, asks for a line of text too: { type, value, placeholder, optional }. The answer is then that text, or false if cancelled.
function ask(text, yes, field) {
    $("askText").textContent = text;
    $("askYes").textContent = yes;
    $("askInput").type = field && field.type || "text";
    $("askInput").hidden = !field;
    $("askInput").required = !!field && !field.optional;
    $("askInput").placeholder = field && field.placeholder || "";
    $("askInput").value = field && field.value || "";
    const box = $("ask");
    box.returnValue = "no";
    box.showModal();
    return new Promise(function (ok) {
        box.addEventListener("close", function () { ok(box.returnValue === "yes" ? (field ? $("askInput").value : true) : false); }, { once: true });
    });
}
async function working(button, label, job) {
    if (busy) return;
    busy = true;
    const before = button.textContent;
    button.textContent = label;
    document.body.classList.add("busy");
    $("v-edit").inert = true;   // nothing typed while saving can be lost
    try { await job(); } catch (err) { console.error(err); toast(err.message, true); }
    finally { busy = false; button.textContent = before; $("v-edit").inert = false; document.body.classList.remove("busy"); if (current) refreshBar(); }
}

/* ---------- Moving between screens ---------- */
let loaded = false;
async function route() {
    await keepDraft();
    let view = location.hash.slice(1) || "posts";
    if (!token) view = "connect";
    else if (!loaded) {
        $("opening").textContent = "Opening your dashboard…";
        $("openAgain").hidden = true;
        try { await load(); loaded = true; if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {}); }   // asks the browser not to clear drafts by itself
        catch (err) {
            console.error(err);
            // Only a refused key needs a new sign-in. Anything else, such as a lost connection, just needs another try
            if (err.status !== 401 && err.status !== 404) {
                document.querySelectorAll("main>section").forEach(function (s) { s.hidden = true; });
                $("opening").textContent = err.message;
                $("opening").hidden = $("openAgain").hidden = false;
                return;
            }
            toast(err.message, true);
            view = "connect";
        }
    }
    const editing = view.startsWith("edit/") && await openPost(decodeURIComponent(view.slice(5)));
    if (view.startsWith("edit/") && !editing) { location.hash = "posts"; return; }
    if (!editing) current = null;
    const name = editing ? "edit" : ["posts", "messages", "newsletter", "stats", "settings", "connect"].includes(view) ? view : "posts";
    document.querySelectorAll("main>section").forEach(function (s) { s.hidden = s.id !== "v-" + name; });
    $("opening").hidden = $("openAgain").hidden = true;
    $("top").hidden = name === "connect";
    setMenu(false);
    document.querySelectorAll(".top nav a").forEach(function (a) {
        if (a.hash === "#" + (editing ? "posts" : name)) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    if (name === "posts") await showPosts();
    if (name === "messages") showMessages();
    else if (name !== "connect") checkInbox();
    if (name === "stats") showStats();
    if (name === "newsletter") showNewsletter();
    if (name === "newsletter" || name === "settings") showSettings();
    if (editing) { grow($("title")); grow($("summary")); }
    scrollTo(0, 0);
}
addEventListener("hashchange", route);
$("tryAgain").addEventListener("click", route);
$("otherKey").addEventListener("click", function () {
    $("opening").hidden = $("openAgain").hidden = true;
    $("v-connect").hidden = false;
    $("token").focus();
});

// Phone menu, the same as on the website
function setMenu(open) {
    $("top").classList.toggle("open", open);
    $("menuBtn").setAttribute("aria-expanded", open);
}
$("menuBtn").addEventListener("click", function () { setMenu(!$("top").classList.contains("open")); });
document.addEventListener("click", function (e) { if (!$("top").contains(e.target) || e.target.closest("a")) setMenu(false); });
document.addEventListener("keydown", function (e) { if (e.key === "Escape" && $("top").classList.contains("open")) { setMenu(false); $("menuBtn").focus(); } });
$("year").textContent = new Date().getFullYear();

$("connectForm").addEventListener("submit", function (e) {
    e.preventDefault();
    const value = $("token").value.trim();
    // Older "classic" keys open every repository you have, so they aren't accepted here
    if (!value.startsWith("github_pat_")) return toast("That doesn't look like the right kind of key. It starts with github_pat_.", true);
    working(e.submitter || e.target.querySelector("button"), "Signing in…", async function () {
        token = value;
        try {
            const repo = await api("");
            if (!repo.permissions || !repo.permissions.push) throw new Error(NEEDS_WRITE);
            // my-website is public, so any key can read it. Storing an empty, unused file is the only way to know this one can write.
            await api("/git/blobs", "POST", { content: "", encoding: "utf-8" });
            await load();
        } catch (err) { token = ""; throw err; }
        loaded = true;
        const keep = $("remember").checked ? localStorage : sessionStorage;
        const other = keep === localStorage ? sessionStorage : localStorage;
        keep.setItem("dash-token", token);
        if (brevoKey) keep.setItem("dash-brevo", brevoKey);
        if (inboxKey) keep.setItem("dash-inbox", inboxKey);
        if (statsKey) keep.setItem("dash-stats", statsKey);
        // Leave no older copy of the keys behind
        other.removeItem("dash-token");
        other.removeItem("dash-brevo");
        other.removeItem("dash-inbox");
        other.removeItem("dash-stats");
        $("token").value = "";
        location.hash = "posts";
        await route();
    });
});
$("signOut").addEventListener("click", function () {
    forgetBrevo();
    forgetInbox();
    forgetStats();
    localStorage.removeItem("dash-token");
    sessionStorage.removeItem("dash-token");
    token = ""; loaded = false; posts = []; settings = null;
    location.hash = "";
    route();
});

// Signing out in one tab signs out the others too
addEventListener("storage", function (e) {
    if (e.storageArea !== localStorage || !token || sessionStorage.getItem("dash-token")) return;
    if ((e.key === "dash-token" && !e.newValue) || e.key === null) {
        forgetInbox();
        forgetStats();
        token = ""; brevoKey = ""; mail = null; loaded = false; posts = []; settings = null;
        route();
    }
});

/* ---------- List of posts ---------- */
async function showPosts() {
    const kept = await allDrafts();
    const byId = new Map(posts.map(function (p) { return [p.id, { post: p }]; }));
    kept.forEach(function (d) { byId.set(d.id, { post: d, draft: true, live: byId.get(d.id) && byId.get(d.id).post }); });
    const rows = [...byId.values()].sort(function (a, b) { return b.post.date.localeCompare(a.post.date) || b.post.id.localeCompare(a.post.id); });
    $("list").replaceChildren(...rows.map(function (row) {
        const li = document.createElement("li");
        const a = document.createElement("a");
        a.href = "#edit/" + encodeURIComponent(row.post.id);
        const title = document.createElement("strong");
        title.textContent = row.post.title || "Untitled";
        const meta = document.createElement("span");
        meta.textContent = row.post.kind + ", " + niceDate(row.post.date);
        const state = document.createElement("span");
        const onSite = row.draft ? row.live : row.post;
        state.className = "state" + (onSite && onSite.published ? " live" : "");
        state.textContent = !onSite ? "Draft on this device" : stateOf(onSite) + (row.draft ? ", with changes not published" : "");
        a.append(title, meta, state);
        li.append(a);
        return li;
    }));
    if (!rows.length) {
        const li = document.createElement("li");
        li.className = "none";
        li.textContent = "Nothing here yet. Your first post will show up in this list.";
        $("list").append(li);
    }
}
$("newPost").addEventListener("click", function () { location.hash = "edit/new-" + Date.now().toString(36); });

/* ---------- A post that changed somewhere else while a draft of it was kept here ---------- */
const PARTS = { title: "title", summary: "summary", kind: "category", date: "date", cover: "cover photo", body: "text" };
const partOf = function (post, part) {
    if (part === "body") return cleanHtml(editorHtml(post.body), forFile);
    if (part === "cover") return post.cover + "\n" + (post.cover ? post.cover_alt : "");
    return post[part].replace(/\s+/g, " ").trim();
};
const copyPart = function (to, from, part) { to[part] = from[part]; if (part === "cover") { to.cover_alt = from.cover_alt; to.cover_size = from.cover_size; } };
const listed = function (parts) { return parts.map(function (p) { return PARTS[p]; }).join(", ").replace(/, ([^,]*)$/, " and $1"); };
// Compares the draft with the version it started from. What Akhil didn't touch comes from the newer version,
// what they did touch stays theirs, and what changed on both sides is a clash they decide on.
async function catchUp(kept, live) {
    if (!live) return { post: Object.assign({}, kept, { path: "", sha: "", slug: "", published: false, publish_at: "", clash: [] }), text: "This post was deleted somewhere else. Your copy is safe here. Press Publish to put it back on your site." };
    let base = null;
    try { base = parsePost(kept.path, kept.sha, decode((await api("/git/blobs/" + kept.sha)).content)); }
    catch (err) { if (err.status !== 404) throw err; }   // 404: the old version is gone, so every difference is a clash
    const post = Object.assign({}, kept, { path: live.path, sha: live.sha, slug: live.slug, published: live.published, publish_at: live.publish_at, clash: [] });
    const fresh = [];
    let mine = false;
    for (const part in PARTS) {
        const now = partOf(live, part), yours = partOf(kept, part), before = base && partOf(base, part);
        if (yours === now) continue;
        if (yours === before) { copyPart(post, live, part); fresh.push(part); continue; }
        mine = true;
        if (now !== before || (kept.clash || []).includes(part)) post.clash.push(part);
    }
    return { post: mine ? post : null, text: fresh.length ? "This post was changed somewhere else. The newer " + listed(fresh) + (fresh.length > 1 ? " are" : " is") + " in, and your own changes are kept." : "" };
}
function showNews(text) {
    const clash = current.clash || [];
    if (clash.length) text = (text ? text + " " : "") + "The " + listed(clash) + " changed in both places. You're seeing yours.";
    $("newsText").textContent = text || "";
    $("news").hidden = !text;
    $("useNewer").hidden = !clash.length;
    $("useNewer").textContent = "Use the newer " + listed(clash);
}
$("useNewer").addEventListener("click", async function () {
    const parts = current.clash;
    if (!await ask("Replace your " + listed(parts) + " with the newer version? Yours will be lost.", "Use the newer version")) return;
    const post = collect();
    parts.forEach(function (part) { copyPart(post, current.live, part); });
    post.clash = [];
    fill(post);
    touched();
});
// Publishing found a newer version: bring it in, keep what was typed, and let Akhil look before trying again
async function bringIn(done) {
    const id = current.id;
    clearTimeout(draftTimer);
    await putDraft(collect());
    current.dirty = false;
    await load();
    await openPost(id);
    grow($("title")); grow($("summary"));
    scrollTo(0, 0);
    return new Error("This post was changed somewhere else, so nothing was " + done + " yet. The newest version is open now. Check it, then try again.");
}

/* ---------- Editor ---------- */
async function openPost(id) {
    const live = posts.find(function (p) { return p.id === id; });
    let kept = (await allDrafts()).find(function (d) { return d.id === id; });
    if (!live && !kept && !id.startsWith("new-")) return false;
    let caught = null;
    if (kept && kept.path && kept.sha !== (live && live.sha)) {
        try { caught = await catchUp(kept, live); }
        catch (err) { console.error(err); toast("This post has a newer version, but it couldn't be loaded. " + err.message, true); }
        if (caught && !caught.post) {   // nothing typed here differs from the newer version
            await dropDraft(id);
            kept = null;
        } else if (caught) kept = caught.post;
    }
    const post = kept || live || { title: "", kind: categories()[0], date: today(), published: false, publish_at: "", summary: "", cover: "", cover_alt: "", cover_size: "", body: "" };
    current = Object.assign({}, post, { id: id, live: live || null, dirty: false, changed: !!kept });
    fill(post);
    showNews(!caught ? "" : caught.post ? caught.text : "This post was changed somewhere else. The newest version is open now.");
    refreshBar();
    return true;
}
function fill(post) {
    ["cover", "cover_alt", "cover_size", "clash"].forEach(function (key) { current[key] = post[key]; });
    $("title").value = post.title;
    $("summary").value = post.summary;
    showKinds(post.kind);
    $("date").value = post.date;
    $("body").innerHTML = editorHtml(post.body);
    showCover();
    showNews("");
    grow($("title")); grow($("summary"));
}
function refreshBar() {
    const live = current.live;
    $("editState").textContent = (!live ? "Draft" : stateOf(live)) + (current.changed ? ", changes saved on this device only" : "");
    const planned = !!(live && !live.published && live.publish_at);
    const out = !!(live && live.published);
    $("publishBtn").textContent = out || planned ? "Update" : "Publish";
    $("publishBtn").disabled = (out || planned) && !current.changed;
    $("hideBtn").hidden = !out && !planned;
    $("hideBtn").textContent = planned ? "Cancel schedule" : "Hide from site";
    $("nowBtn").hidden = !planned;
    $("viewBtn").hidden = !out;
    if (out) $("viewBtn").href = SITE + "/blog/" + live.slug + "/";
    $("timeBtn").hidden = out;
    $("timeBtn").textContent = planned ? "Change time" : "Schedule";
    $("discardBtn").hidden = !(live && current.changed);
    $("deleteBtn").hidden = !live && !current.changed;
}
function collect() {
    return {
        id: current.id, path: current.path, sha: current.sha, slug: current.slug, published: current.published, publish_at: current.publish_at || "",
        title: $("title").value.replace(/\s+/g, " ").trim(), summary: $("summary").value.replace(/\s+/g, " ").trim(),
        kind: $("kind").value, date: $("date").value || today(), cover: current.cover, cover_alt: current.cover_alt, cover_size: current.cover_size || "", clash: current.clash || [],
        body: cleanHtml($("body").innerHTML, forFile)
    };
}
let draftTimer;
async function keepDraft() {
    clearTimeout(draftTimer);
    if (!current || !current.dirty) return;
    current.dirty = false;
    try { await putDraft(collect()); }
    catch (err) { console.error(err); if (current) current.dirty = true; toast("This browser couldn't save your draft. Publish it or copy the text before you close this page.", true); }
}
function touched() {
    if (!current) return;
    current.dirty = true;
    if (!current.changed) { current.changed = true; refreshBar(); }
    clearTimeout(draftTimer);
    draftTimer = setTimeout(keepDraft, 700);
}
document.addEventListener("visibilitychange", function () { if (document.hidden) keepDraft(); });
addEventListener("beforeunload", function (e) { if (busy || (current && current.dirty)) { keepDraft(); e.preventDefault(); } });

function grow(el) { el.style.height = "auto"; el.style.height = el.scrollHeight + "px"; }
["title", "summary"].forEach(function (id) {
    $(id).addEventListener("input", function () { grow(this); touched(); });
    $(id).addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); (id === "title" ? $("summary") : $("body")).focus(); } });
});
["kind", "date", "body"].forEach(function (id) { $(id).addEventListener("input", touched); });
$("body").addEventListener("focus", function () { document.execCommand("defaultParagraphSeparator", false, "p"); });
$("body").addEventListener("paste", function (e) {
    const photo = [...e.clipboardData.files].find(function (f) { return f.type.startsWith("image/"); });
    const html = e.clipboardData.getData("text/html");
    e.preventDefault();
    if (photo && !html) return addPhoto(photo);
    if (html) {
        const lost = /<img/i.test(html);
        document.execCommand("insertHTML", false, cleanHtml(html, function () { return ""; }));
        if (lost) toast("The text is in. Add its photos with the Photo button.");
    } else {
        const box = document.createElement("div");
        e.clipboardData.getData("text/plain").split(/\n{2,}/).forEach(function (part) {
            const p = document.createElement("p"); p.textContent = part; box.append(p);
        });
        const only = box.children.length === 1;
        document.execCommand(only ? "insertText" : "insertHTML", false, only ? box.textContent : box.innerHTML);
    }
});
$("body").addEventListener("drop", function (e) {
    e.preventDefault();
    const photo = [...e.dataTransfer.files].find(function (f) { return f.type.startsWith("image/"); });
    if (photo) addPhoto(photo);
});

$("tools").addEventListener("mousedown", function (e) { e.preventDefault(); });   // keep the selection in the text
$("tools").addEventListener("click", async function (e) {
    const b = e.target.closest("button");
    if (!b) return;
    if (!$("body").contains(getSelection().anchorNode)) $("body").focus();
    if (b.dataset.block) document.execCommand("formatBlock", false, b.dataset.block);
    if (b.dataset.cmd) document.execCommand(b.dataset.cmd);
    if (b.dataset.act === "photo") { rememberPlace(); pickFile(addPhoto); }
    if (b.dataset.act === "link") {
        const at = getSelection().anchorNode, old = at && (at.closest ? at : at.parentElement).closest("#body a");
        rememberPlace();
        if (old) {
            if (!await ask("These words link to " + old.getAttribute("href") + ". Remove the link?", "Remove link")) return;
            restorePlace();
            getSelection().selectAllChildren(old);
            document.execCommand("unlink");
            return touched();
        }
        if (place.collapsed) return toast("Select the words you want to turn into a link first.");
        const url = await ask("Where should this link go?", "Add link", { type: "url", placeholder: "https://" });
        restorePlace();
        if (url && /^https?:/i.test(url)) document.execCommand("createLink", false, url);
    }
    touched();
});
$("body").addEventListener("click", async function (e) {
    const img = e.target;
    if (img.tagName !== "IMG") return;
    const said = await ask("What does this photo show? Screen readers and search engines use it.", "Save", { value: img.alt, placeholder: "Such as: Speaking on a panel in Delhi", optional: true });
    if (said === false || !current || !img.isConnected) return;
    img.alt = said.replace(/\s+/g, " ").trim();
    touched();
});
let place = null;
function rememberPlace() {
    const s = getSelection();
    if (s.rangeCount && $("body").contains(s.anchorNode)) place = s.getRangeAt(0).cloneRange();
    else { place = document.createRange(); place.selectNodeContents($("body")); place.collapse(false); }
}
function restorePlace() { $("body").focus(); const s = getSelection(); s.removeAllRanges(); s.addRange(place); }

/* Photos are made smaller here, then travel with the post when you publish */
let onFile = null;
function pickFile(then) { onFile = then; $("file").value = ""; $("file").click(); }
$("file").addEventListener("change", function () { if (this.files[0] && onFile) onFile(this.files[0]); });
async function shrink(file) {
    let picture;
    try { picture = await createImageBitmap(file); }
    catch (err) { throw new Error("This browser can't read that photo. Try a JPG or PNG."); }
    const scale = Math.min(1, 1600 / Math.max(picture.width, picture.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(picture.width * scale);
    canvas.height = Math.round(picture.height * scale);
    const pen = canvas.getContext("2d");
    pen.fillStyle = "#fff";
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
    return { src: canvas.toDataURL("image/jpeg", .84), width: canvas.width, height: canvas.height };   // some email programs can't show anything newer
}
async function addPhoto(file) {
    if (!place || !$("body").contains(place.startContainer)) rememberPlace();
    try {
        const img = document.createElement("img");
        const small = await shrink(file);
        img.src = small.src;
        img.alt = "";
        img.width = small.width;
        img.height = small.height;
        restorePlace();
        document.execCommand("insertHTML", false, img.outerHTML);
        touched();
        toast("Photo added. Press it to say what it shows, for people who can't see it.");
    } catch (err) { toast(err.message, true); }
    place = null;
}
function showCover() {
    const box = $("coverBox");
    box.replaceChildren();
    const button = function (text, act) { const b = document.createElement("button"); b.className = "link"; b.textContent = text; b.onclick = act; return b; };
    const choose = function () {
        pickFile(async function (file) {
            try {
                const small = await shrink(file);
                current.cover = small.src;
                current.cover_size = small.width + "x" + small.height;
                touched(); showCover();
            } catch (err) { toast(err.message, true); }
        });
    };
    if (!current.cover) return box.append(button("Add a cover photo", choose));
    const img = document.createElement("img");
    img.src = forEditor(current.cover);
    img.alt = "";
    const alt = document.createElement("input");
    alt.value = current.cover_alt;
    alt.placeholder = "What the photo shows, for people who can't see it";
    alt.setAttribute("aria-label", "What the photo shows");
    alt.oninput = function () { current.cover_alt = alt.value; touched(); };
    const row = document.createElement("div");
    row.className = "row";
    row.append(button("Change photo", choose), button("Remove photo", function () { current.cover = current.cover_alt = current.cover_size = ""; touched(); showCover(); }));
    box.append(img, alt, row);
}

/* ---------- Publish, hide, delete ---------- */
async function send(published, at) {
    const post = collect();
    if (!post.title) { $("title").focus(); throw new Error("Give the post a title first."); }
    if (!post.body) { $("body").focus(); throw new Error("Write something in the post first."); }
    if (!settings) await load();
    if (!settings) throw new Error("Your website can't show posts yet. Ask Claude to publish the website side first. Your draft is safe on this device.");
    post.published = published;
    // A scheduled post carries the day it goes live
    if (at) post.date = localTime(at).slice(0, 10);
    else if (published && post.publish_at && post.date > today()) post.date = today();
    const was = post.publish_at;
    post.publish_at = at || "";
    const isNew = !post.path;
    if (isNew) {
        post.slug = slugify(post.title);
        // The address comes from the title alone, so two posts can't share one
        const taken = new Set(posts.map(function (p) { return p.slug; }));
        for (let n = 2, base = post.slug; taken.has(post.slug); n++) post.slug = base + "-" + n;
        post.path = "_posts/" + post.date + "-" + post.slug + ".html";
    }
    const files = [];
    const version = Date.now().toString(36);
    const upload = function (src) {
        const m = /^data:image\/(webp|jpeg|png);base64,(.+)$/.exec(src);
        if (!m) return src;
        const path = "img/blog/" + post.slug + "-" + version + "-" + (files.length + 1) + "." + (m[1] === "jpeg" ? "jpg" : m[1]);
        files.push({ path: path, base64: m[2] });
        return "/" + path;
    };
    post.cover = upload(post.cover);
    post.body = cleanHtml(post.body, upload);
    files.push({ path: post.path, text: writePost(post, version) });
    const verb = at ? (was === at ? "Update scheduled" : "Schedule") : published ? (isNew || !current.live.published ? "Publish" : "Update") : was ? "Unschedule" : "Hide";
    try { await save(verb + " post: " + post.title, files, [post.path, post.sha || null]); }
    catch (err) { throw err.stale ? await bringIn(at ? "saved" : published ? "published" : "hidden") : err; }
    // From here the change is on GitHub
    const oldId = current.id;
    current.dirty = false;
    await dropDraft(oldId);
    await load();
    history.replaceState(null, "", "#edit/" + encodeURIComponent(post.path));
    await openPost(post.path);
    return { url: SITE + "/blog/" + post.slug + "/", version: version };
}
const settled = async function () {
    const clash = current.clash || [];
    return !clash.length || ask("The " + listed(clash) + " also changed somewhere else. Use yours in place of the newer version?", "Use mine");
};
$("publishBtn").addEventListener("click", async function () {
    if (busy || !await settled()) return;
    const live = current.live;
    if (live && !live.published && live.publish_at) return schedule(this, live.publish_at);
    publish(this);
});
function publish(button) {
    working(button, "Publishing…", async function () {
        const sent = await send(true);
        toast("Published. It will be on your site in a minute or two.");
        waitUntilLive(sent);
    });
}
function schedule(button, at) {
    working(button, "Saving…", async function () { await send(false, at); toast("Saved. It goes live on " + niceTime(at) + "."); });
}
$("nowBtn").addEventListener("click", async function () { if (!busy && await settled()) publish(this); });
$("timeBtn").addEventListener("click", async function () {
    if (busy || !await settled()) return;
    const box = $("when"), field = $("whenAt"), soon = Date.now() + 5 * 60000;
    const planned = current.publish_at && new Date(current.publish_at) > new Date(soon);
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    field.min = localTime(soon);
    field.value = localTime(planned ? current.publish_at : tomorrow);
    box.returnValue = "no";
    box.showModal();
    await new Promise(function (ok) { box.addEventListener("close", ok, { once: true }); });
    if (box.returnValue !== "yes") return;
    const at = new Date(field.value);
    if (!(at > new Date())) return toast("That time has already passed. Choose a later one, or press Publish.", true);
    schedule(this, at.toISOString());
});
async function waitUntilLive(sent) {
    for (let i = 0; i < 18; i++) {
        await new Promise(function (ok) { setTimeout(ok, 10000); });
        try {
            const page = await fetch(sent.url + "?v=" + sent.version + i, { cache: "no-store" });
            if (page.ok && (await page.text()).includes('content="' + sent.version + '"')) return toast("Your post is live.", false, sent.url);
        } catch (err) { /* not there yet */ }
    }
    toast("Your post is saved, but the site hasn't updated yet. Check it in a few minutes.", false, sent.url);
}
$("hideBtn").addEventListener("click", async function () {
    if (busy || !await settled()) return;
    const planned = !current.live.published;
    working(this, planned ? "Cancelling…" : "Hiding…", async function () { await send(false); toast(planned ? "Schedule cancelled. The post stays hidden until you publish it." : "Hidden. It will leave your site in a minute or two."); });
});
$("discardBtn").addEventListener("click", async function () {
    if (!await ask("Go back to the version on GitHub? Your changes will be lost.", "Undo my changes")) return;
    const id = current.id;
    current.dirty = false;
    clearTimeout(draftTimer);
    await dropDraft(id);
    try { await load(); } catch (err) { toast(err.message, true); }
    await openPost(id);
    grow($("title")); grow($("summary"));
});
// A deleted post takes its photos along, or they would stay on the site for anyone with their address. One that another post shows is kept.
function photosOf(post) {
    const shown = function (p) { return p.cover + " " + p.body; };
    const others = posts.filter(function (p) { return p.id !== post.id; }).map(shown).join(" ");
    return photos.filter(function (path) {
        // Also the earlier photos of this post, which the dashboard named after it
        const name = path.slice("img/blog/".length), own = name.startsWith(post.slug + "-") && /^[a-z0-9]{8}-\d+\.(jpg|png|webp)$/.test(name.slice(post.slug.length + 1));
        return (own || shown(post).includes("/" + path)) && !others.includes("/" + path);
    });
}
$("deleteBtn").addEventListener("click", async function () {
    const live = current.live;
    if (!await ask(live ? "Delete this post and its photos from your site? If you emailed it, the photos disappear from that email too. To keep it, hide it instead." : "Delete this draft? It can't be recovered.", "Delete")) return;
    working(this, "Deleting…", async function () {
        if (live) {
            try { await save("Delete post: " + live.title, [live.path].concat(photosOf(live)).map(function (path) { return { path: path, remove: true }; }), [live.path, live.sha]); }
            catch (err) { throw err.stale ? await bringIn("deleted") : err; }
            await load();
        }
        current.dirty = false;
        clearTimeout(draftTimer);
        await dropDraft(current.id);
        current = null;
        location.hash = "posts";
        toast(live ? "Deleted. It will leave your site in a minute or two." : "Draft deleted.");
    });
});

/* ---------- Categories, kept with the website's settings ---------- */
const categories = function () {
    const list = settings && settings.data.categories;
    return Array.isArray(list) && list.length ? list : ["Essay", "Monthly reflection", "Event"];
};
function showKinds(chosen) {
    const list = categories();
    $("kind").replaceChildren(...(list.includes(chosen) ? list : list.concat(chosen)).map(function (k) { return new Option(k, k); }));
    $("kind").value = chosen;
}
function categoryRow(name) {
    const li = document.createElement("li");
    const input = document.createElement("input");
    input.type = "text";
    input.value = name;
    input.dataset.was = name;
    input.maxLength = 40;
    input.required = true;
    input.setAttribute("aria-label", name ? "Category " + name : "New category");
    li.append(input);
    const used = name ? posts.filter(function (p) { return p.kind === name; }).length : 0;
    if (used) {
        const note = document.createElement("p");
        note.className = "hint";
        note.textContent = "Used by " + used + (used === 1 ? " post" : " posts") + ", so it can be renamed but not removed.";
        li.append(note);
    } else {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "link";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", "Remove " + (name || "this category"));
        remove.onclick = function () { li.remove(); };
        li.append(remove);
    }
    return li;
}
$("addCat").addEventListener("click", function () {
    const row = categoryRow("");
    $("catList").append(row);
    row.querySelector("input").focus();
});
async function editCategories() {
    if (busy) return;
    if (!settings) return toast("Your website isn't ready for the dashboard yet.", true);
    const box = $("cats");
    const all = [...new Set(categories().concat(posts.map(function (p) { return p.kind; })))];
    $("catList").replaceChildren(...all.map(categoryRow));
    box.returnValue = "no";
    box.showModal();
    await new Promise(function (ok) { box.addEventListener("close", ok, { once: true }); });
    if (box.returnValue !== "yes") return;
    const list = [], renamed = new Map();
    $("catList").querySelectorAll("input").forEach(function (input) {
        let name = input.value.replace(/\s+/g, " ").trim();
        if (!name) return;
        // "event" and "Event" are the same category
        name = list.find(function (k) { return k.toLowerCase() === name.toLowerCase(); }) || name;
        if (!list.includes(name)) list.push(name);
        if (input.dataset.was && input.dataset.was !== name) renamed.set(input.dataset.was, name);
    });
    if (!list.length) return toast("Keep at least one category.", true);
    await working(this, "Saving…", async function () {
        const open = current && current.id;
        if (current && current.dirty) await keepDraft();
        const chosen = open && $("kind").value;
        const moved = posts.filter(function (p) { return renamed.has(p.kind); });
        const files = moved.map(function (p) { return { path: p.path, text: writePost(Object.assign({}, p, { kind: renamed.get(p.kind) }), p.updated || "") }; });
        files.push({ path: "_data/settings.json", text: JSON.stringify(Object.assign({}, settings.data, { categories: list }), null, 2) + "\n" });
        try { await save("Update categories", files, moved.map(function (p) { return [p.path, p.sha]; }).concat([["_data/settings.json", settings.sha]])); }
        catch (err) {
            if (!err.stale) throw err;
            await load();
            throw new Error("Something on your site changed since you opened this page, so the categories weren't saved. Try again now.");
        }
        for (const d of await allDrafts()) if (renamed.has(d.kind)) await putDraft(Object.assign(d, { kind: renamed.get(d.kind) }));
        await load();
        if (open && current && current.id === open) {
            const live = posts.find(function (p) { return p.id === open; }) || null;
            // Typing stays as it is. Only the category and the version it is based on move on
            if (live && current.live && live.sha !== current.live.sha) { current.sha = live.sha; current.live = live; }
            showKinds(renamed.get(chosen) || (list.includes(chosen) ? chosen : list[0]));
            if (current.changed) await putDraft(collect());
            refreshBar();
        }
        toast("Categories saved.");
    });
}
$("editCats").addEventListener("click", editCategories);
$("editCats2").addEventListener("click", editCategories);

/* ---------- Settings ---------- */
function showSettings() {
    document.querySelectorAll("form.settings").forEach(function (form) {
        form.replaceChildren();
        if (!settings) { form.append("Your website isn't ready for the dashboard yet."); return; }
        FIELDS[form.dataset.fields].forEach(function (f) {
            if (f[0] === "brevo_form" && !("brevo_form" in settings.data)) return;   // the website can't use it yet
            const label = document.createElement("label");
            const input = document.createElement(f[2] === "long" ? "textarea" : "input");
            input.name = f[0];
            if (f[2] === "check") {
                input.type = "checkbox";
                input.checked = settings.data[f[0]] !== false;
                label.className = "check";
                label.append(input, " " + f[1]);
            } else {
                input.value = settings.data[f[0]] || "";
                input.required = f[2] !== "brevo";
                if (f[2] === "key") input.pattern = "\\s*[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\\s*";
                if (f[2] === "key") input.title = "The key from your Web3Forms email, such as 1234abcd-12ab-34cd-56ef-1234567890ab";
                label.append(f[1], input);
            }
            form.append(label);
            if (f[3]) { const p = document.createElement("p"); p.className = "hint"; p.textContent = f[3]; form.append(p); }
        });
        const b = document.createElement("button");
        b.className = "btn";
        b.textContent = "Save";
        form.append(b);
        form.querySelectorAll("textarea").forEach(grow);
    });
}
async function saveSettings(changes) {
    const data = Object.assign({}, settings.data);
    for (const key in changes) data[key] = typeof changes[key] === "string" ? changes[key].trim() : changes[key];
    // The embed code is fine too: take the link out of it, with the == it often ends in
    const link = /https:\/\/[a-z0-9.-]*sibforms\.com\/serve\/[\w=%-]+/i.exec(data.brevo_form || "");
    if (data.brevo_form && !link) throw new Error("That isn't a Brevo form link. It looks like https://….sibforms.com/serve/…");
    if (link) data.brevo_form = link[0];
    if (link && !settings.data.brevo_form) {
        if (data.signup_note === OLD_NOTE) data.signup_note = "Your address comes to me through Web3Forms and is kept in Brevo, the service that sends the note. I'll only use it for that. Every note has an unsubscribe link.";
    }
    await save("Update website settings", [{ path: "_data/settings.json", text: JSON.stringify(data, null, 2) + "\n" }], ["_data/settings.json", settings.sha]);
    await load();
}
document.querySelectorAll("form.settings").forEach(function (form) {
    form.addEventListener("submit", function (e) {
        e.preventDefault();
        working(form.querySelector(".btn"), "Saving…", async function () {
            const changes = {};
            for (const f of FIELDS[form.dataset.fields]) if (form.elements[f[0]]) changes[f[0]] = f[2] === "check" ? form.elements[f[0]].checked : form.elements[f[0]].value;
            await saveSettings(changes);
            toast("Saved. Your site will update in a minute or two.");
            showSettings();
        });
    });
});

addEventListener("DOMContentLoaded", route);   // once newsletter.js, inbox.js and stats.js are here too
