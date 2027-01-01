"use strict";
// Sends posts as email through Brevo (https://developers.brevo.com). The Brevo key is typed in by Akhil and kept in this browser.
const FROM = { name: "Akhil Jain", email: "aki@akiduggar.com" };
const DOMAIN = "akiduggar.com";
const LIST = "Monthly reflection";
let brevoKey = localStorage.getItem("dash-brevo") || sessionStorage.getItem("dash-brevo") || "";
let mail = null;        // { list: {id, count}, sent: Map of post slug -> campaign }

function forgetBrevo() {
    localStorage.removeItem("dash-brevo");
    sessionStorage.removeItem("dash-brevo");
    brevoKey = ""; mail = null;
}

async function brevo(path, method, body) {
    let response;
    try {
        response = await fetch("https://api.brevo.com/v3" + path, {
            method: method || "GET", cache: "no-store",
            headers: Object.assign({ "api-key": brevoKey, Accept: "application/json" }, body ? { "Content-Type": "application/json" } : {}),
            body: body ? JSON.stringify(body) : undefined
        });
    } catch (err) {
        const lost = new Error("Couldn't reach Brevo. Check your connection and try again.");
        lost.unknown = true;
        throw lost;
    }
    const text = await response.text();
    let data = {};
    try { data = JSON.parse(text); } catch (err) { /* some answers are empty */ }
    if (response.ok) return data;
    const said = data.message || "no reason given";
    const error = new Error(
        response.status === 401 && /IP address/i.test(said) ? "Brevo doesn't recognise this internet connection. In Brevo, open Settings, Security, Authorised IPs, and allow it." :
        response.status === 401 ? "Brevo doesn't accept this key. Create a new one in Brevo and connect again." :
        response.status === 402 ? "Brevo says you don't have enough emails left today for this list. Nothing was sent." :
        "Brevo couldn't do that. It said: " + said);
    error.status = response.status;
    error.unknown = response.status >= 500;
    throw error;
}

/* ---------- Setting up ---------- */
async function showNewsletter() {
    ["mailKey", "mailDomain", "mailSend", "mailJoin"].forEach(function (id) { $(id).hidden = true; });
    $("mailStep").textContent = "";
    if (!brevoKey) { $("mailKey").hidden = false; return; }
    $("mailStep").textContent = "Asking Brevo…";
    try {
        const domains = (await brevo("/senders/domains")).domains || [];
        const mine = domains.find(function (d) { return (d.domain_name || d.domain) === DOMAIN; });
        if (!mine || !mine.authenticated) {
            if (!mine) await brevo("/senders/domains", "POST", { name: DOMAIN });
            await showRecords();
            return;
        }
        await prepare();
        showSending();
    } catch (err) {
        console.error(err);
        toast(err.message, true);
        if (err.status === 401) $("mailKey").hidden = false;
        else $("mailStep").append(retryButton());
    } finally {
        if ($("mailStep").firstChild && $("mailStep").firstChild.nodeType === 3) $("mailStep").firstChild.remove();
    }
}
function retryButton() {
    const b = document.createElement("button");
    b.className = "btn plain";
    b.textContent = "Try again";
    b.onclick = showNewsletter;
    return b;
}
$("brevoForm").addEventListener("submit", function (e) {
    e.preventDefault();
    const value = $("brevoKey").value.trim();
    if (!value.startsWith("xkeysib-")) return toast("That doesn't look like a Brevo API key. It starts with xkeysib-.", true);
    working(e.target.querySelector("button"), "Connecting…", async function () {
        brevoKey = value;
        try { await brevo("/account"); } catch (err) { brevoKey = ""; throw err; }
        // Follow the choice made when signing in to the dashboard
        (localStorage.getItem("dash-token") ? localStorage : sessionStorage).setItem("dash-brevo", brevoKey);
        $("brevoKey").value = "";
        await showNewsletter();
    });
});

async function showRecords() {
    const found = (await brevo("/senders/domains/" + DOMAIN)).dns_records || {};
    const boxes = [];
    for (const key of Object.keys(found)) {
        const r = found[key];
        // The domain already has a DMARC record from GoDaddy, and it may only have one
        if (/dmarc/i.test(key) || !r || !r.value) continue;
        const name = String(r.host_name || "@").replace(/\.$/, "").replace(new RegExp("\\.?" + DOMAIN.replace(".", "\\.") + "$"), "") || "@";
        const box = document.createElement("div");
        box.className = "record";
        const dl = document.createElement("dl");
        [["Type", r.type], ["Name", name], ["Value", r.value]].forEach(function (row, i) {
            const dt = document.createElement("dt"); dt.textContent = row[0];
            const dd = document.createElement("dd"); dd.textContent = row[1];
            dl.append(dt, dd);
            if (!i) { dl.append(document.createElement("span")); return; }
            const b = document.createElement("button");
            b.className = "link";
            b.textContent = "Copy";
            b.onclick = async function () {
                try { await navigator.clipboard.writeText(row[1]); b.textContent = "Copied"; setTimeout(function () { b.textContent = "Copy"; }, 2000); }
                catch (err) { toast("Select the text and copy it yourself.", true); }
            };
            dl.append(b);
        });
        const state = document.createElement("p");
        state.className = "state" + (r.status ? " live" : "");
        state.textContent = r.status ? "Found" : "Not found yet";
        dl.append(state);
        box.append(dl);
        boxes.push(box);
    }
    $("records").replaceChildren(...boxes);
    $("mailDomain").hidden = false;
}
$("checkDomain").addEventListener("click", function () {
    working(this, "Checking…", async function () {
        try { await brevo("/senders/domains/" + DOMAIN + "/authenticate", "PUT"); }
        catch (err) { if (err.status !== 400) throw err; }   // 400: the records aren't visible yet
        await showNewsletter();
        if (!$("mailDomain").hidden) toast("Brevo can't see every record yet. Wait a few minutes and check again.", true);
        else if (!$("mailSend").hidden) toast("Done. You can send as " + FROM.email + ".");
    });
});

// Makes sure the sender and the list exist, and reads what has been sent
async function prepare() {
    const senders = (await brevo("/senders")).senders || [];
    const sender = senders.find(function (s) { return s.email.toLowerCase() === FROM.email; });
    if (!sender) await brevo("/senders", "POST", FROM);
    else if (!sender.active) throw new Error("Brevo hasn't confirmed " + FROM.email + " yet. Look for its email in your Titan inbox, then try again.");
    let list = ((await brevo("/contacts/lists?limit=50")).lists || []).find(function (l) { return l.name === LIST; });
    if (!list) {
        const folders = (await brevo("/contacts/folders?limit=10&offset=0")).folders || [];
        const folder = folders.length ? folders[0].id : (await brevo("/contacts/folders", "POST", { name: "Website" })).id;
        list = { id: (await brevo("/contacts/lists", "POST", { name: LIST, folderId: folder })).id };
    }
    const full = await brevo("/contacts/lists/" + list.id);
    mail = { list: { id: list.id, count: full.uniqueSubscribers === undefined ? full.totalSubscribers || 0 : full.uniqueSubscribers }, sent: await readCampaigns() };
}
const campaignName = function (post) { return "Post: " + post.slug; };
async function readCampaigns() {
    const all = (await brevo("/emailCampaigns?limit=100&excludeHtmlContent=true&statistics=globalStats")).campaigns || [];
    const map = new Map();
    all.forEach(function (c) {
        const known = map.get(c.name);
        // One that has gone out matters more than a leftover draft
        if (!known || (known.status === "draft" && c.status !== "draft")) map.set(c.name, c);
    });
    return map;
}

/* ---------- Sending ---------- */
function showSending() {
    const live = posts.filter(function (p) { return p.published; }).sort(function (a, b) { return b.date.localeCompare(a.date); });
    $("mailPost").replaceChildren(new Option(live.length ? "Choose a post" : "Publish a post first", ""), ...live.map(function (p) { return new Option(p.title, p.id); }));
    $("mailPost").disabled = !live.length;
    $("mailBox").hidden = true;
    showCount();
    $("mailSend").hidden = false;
    $("mailJoin").hidden = !settings || settings.data.brevo_form !== "";   // only while the website is ready for it and it isn't connected
}
function showCount() {
    const n = mail.list.count;
    $("joinCheck").hidden = !(settings && settings.data.brevo_form);
    $("subCount").textContent = (n === 1 ? "1 person is" : n + " people are") + " on your list. " + (settings && settings.data.brevo_form ? "New sign-ups join by themselves, straight away." : "New sign-ups don't join by themselves until the Brevo sign-up form is connected above. Add them here from the emails you get.");
}
const chosen = function () { return posts.find(function (p) { return p.id === $("mailPost").value; }); };
$("mailPost").addEventListener("change", function () {
    const post = chosen();
    $("mailBox").hidden = !post;
    if (!post) return;
    $("mailSubject").value = post.title;
    $("mailView").srcdoc = emailHtml(post).replace("{{ unsubscribe }}", "#");
    showState();
});
function showState() {
    const c = mail.sent.get(campaignName(chosen()));
    const out = c && c.status !== "draft";
    const n = mail.list.count;
    $("sendMail").disabled = !!out || !n;
    $("sendMail").textContent = n ? "Send to " + n + (n === 1 ? " person" : " people") : "Send to everyone";
    const stats = out && c.statistics && c.statistics.globalStats;
    $("mailState").textContent = out ? (c.status === "sent" ? "Already sent" + (c.sentDate ? " on " + niceDate(c.sentDate.slice(0, 10)) : "") + "." : "Brevo is sending this now.") +
        (stats && stats.delivered ? " Delivered to " + stats.delivered + ", opened by about " + (stats.uniqueViews || 0) + ", " + (stats.unsubscriptions || 0) + " unsubscribed." : "") :
        n ? "Send yourself a test first. The real one can't be called back." : "Your list is empty. Add people below first.";
}

// Email programs ignore style sheets, so every style goes on the element itself
function emailHtml(post) {
    const box = document.implementation.createHTMLDocument("").body;
    box.innerHTML = cleanHtml(post.body, function (src) { return src.startsWith("/img/") ? SITE + src : ""; });
    const serif = "font-family:Georgia,'Times New Roman',serif;font-weight:normal;";
    const styles = {
        p: "margin:0 0 20px", h2: serif + "font-size:26px;line-height:1.25;margin:36px 0 14px", h3: serif + "font-size:21px;line-height:1.3;margin:28px 0 10px",
        blockquote: serif + "font-size:22px;line-height:1.4;color:#8a1f3d;margin:28px 0", ul: "margin:0 0 20px;padding-left:22px", ol: "margin:0 0 20px;padding-left:22px",
        li: "margin:0 0 8px", a: "color:#8a1f3d", img: "display:block;max-width:100%;height:auto;border-radius:8px", hr: "border:0;border-top:2px dashed #8a1f3d;width:72px;margin:36px auto"
    };
    for (const tag in styles) box.querySelectorAll(tag).forEach(function (el) { el.setAttribute("style", styles[tag]); });
    // Outlook shows a photo at its full size unless told how wide the letter is
    box.querySelectorAll("img").forEach(function (img) {
        const width = +img.getAttribute("width");
        if (width) img.setAttribute("width", Math.min(width, 560));
        img.removeAttribute("height");
    });
    box.querySelectorAll('a[href^="/"]').forEach(function (a) { a.setAttribute("href", SITE + a.getAttribute("href")); });
    const safe = function (text) { const d = document.createElement("i"); d.textContent = text; return d.innerHTML.replace(/"/g, "&quot;"); };
    // Brevo fills in anything between double braces, so braces in the writing are written another way
    const plain = function (html) { return html.replace(/\{(?=[{%])/g, "&#123;"); };
    const url = SITE + "/blog/" + post.slug + "/";
    const cover = post.cover.startsWith("/img/") ? '<img src="' + SITE + safe(post.cover) + '" alt="' + safe(post.cover_alt) + '" width="600" style="' + styles.img + ';width:100%;margin:0 0 28px">' : "";
    return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
        '<body style="margin:0;padding:0;background:#ffffff"><div style="max-width:600px;margin:0 auto;padding:32px 20px;font:17px/1.65 Helvetica,Arial,sans-serif;color:#1f1a1c">' +
        '<p style="margin:0 0 32px;' + serif + 'font-size:20px"><a href="' + SITE + '" style="color:#1f1a1c;text-decoration:none">Akhil Jain</a></p>' +
        '<h1 style="' + serif + 'font-size:36px;line-height:1.15;margin:0 0 24px">' + plain(safe(post.title)) + "</h1>" + plain(cover) + plain(box.innerHTML) +
        '<p style="margin:32px 0"><a href="' + url + '" style="color:#8a1f3d">Read it on my website</a></p>' +
        '<p style="margin:40px 0 0;padding-top:20px;border-top:1px solid #e4dedb;font-size:14px;color:#5b5355">You asked for this on akiduggar.com. You can reply to me directly, or <a href="{{ unsubscribe }}" style="color:#5b5355">unsubscribe</a>.</p>' +
        "</div></body></html>";
}

// The email links to the post and its photos, so they must be on the site first
async function mustBeLive(post) {
    let page = "";
    try { page = await (await fetch(SITE + "/blog/" + post.slug + "/?v=" + Date.now(), { cache: "no-store" })).text(); } catch (err) { /* handled below */ }
    if (!page.includes(post.updated ? 'content="' + post.updated + '"' : "<article>")) throw new Error("The newest version of this post isn't on your site yet. Wait a minute or two and try again.");
}
async function draftCampaign(post) {
    const subject = $("mailSubject").value.trim();
    if (!subject) throw new Error("Give the email a subject first.");
    const body = { name: campaignName(post), subject: subject.replace(/\{(?=[{%])/g, "{ "), sender: FROM, replyTo: FROM.email, htmlContent: emailHtml(post), recipients: { listIds: [mail.list.id] } };
    if (post.summary) body.previewText = post.summary.replace(/\{(?=[{%])/g, "{ ");
    // Always look again first: it may have gone out from another browser
    mail.sent = await readCampaigns();
    const known = mail.sent.get(body.name);
    if (known && known.status !== "draft") { showState(); throw new Error("This post has already been sent."); }
    if (known) { await brevo("/emailCampaigns/" + known.id, "PUT", body); return known.id; }
    const id = (await brevo("/emailCampaigns", "POST", body)).id;
    mail.sent.set(body.name, { id: id, name: body.name, status: "draft" });
    return id;
}
$("testMail").addEventListener("click", function () {
    working(this, "Sending…", async function () {
        const post = chosen();
        await mustBeLive(post);
        const id = await draftCampaign(post);
        await brevo("/contacts", "POST", { email: FROM.email, updateEnabled: true });   // tests only go to known contacts
        await brevo("/emailCampaigns/" + id + "/sendTest", "POST", { emailTo: [FROM.email] });
        toast("Test sent to " + FROM.email + ". Look in your Titan inbox, and in spam.");
    });
});
$("sendMail").addEventListener("click", async function () {
    const post = chosen();
    const n = mail.list.count;
    if (!await ask("Send “" + $("mailSubject").value.trim() + "” to " + n + (n === 1 ? " person" : " people") + " now? It can't be called back.", "Send it")) return;
    await working(this, "Sending…", async function () {
        await mustBeLive(post);
        const id = await draftCampaign(post);
        try { await brevo("/emailCampaigns/" + id + "/sendNow", "POST"); }
        catch (err) {
            // No clear answer: it may have gone out, so never invite a second try blindly
            if (err.unknown) err.message = "Brevo didn't answer, so this may or may not have been sent. Check Campaigns in Brevo before you try again.";
            throw err;
        }
        mail.sent.set(campaignName(post), { id: id, name: campaignName(post), status: "queued" });
        toast("Brevo is sending it now.");
    });
    if (mail) showState();
});

/* ---------- Connecting the website's sign-up form ---------- */
$("joinForm").addEventListener("submit", function (e) {
    e.preventDefault();
    working(e.target.querySelector("button"), "Finishing…", async function () {
        await saveSettings({ brevo_form: $("joinLink").value });
        $("joinLink").value = "";
        $("mailJoin").hidden = true;
        showSettings();
        showCount();
        toast("Saved. Now press “Check that sign-ups arrive”.");
    });
});

// The form's answer can't be read from a browser, so sign up a made-up address the way the website does and look for it in Brevo
$("checkJoin").addEventListener("click", function () {
    const say = function (text) { $("joinResult").textContent = text; };
    working(this, "Checking…", async function () {
        const email = "signup-check-" + Date.now().toString(36) + "@" + DOMAIN;
        const body = new URLSearchParams({ EMAIL: email, email_address_check: "", locale: "en" });
        say("Signing up a made-up address. This can take up to a minute.");
        let response;
        try { response = await fetch(settings.data.brevo_form + "?isAjax=1", { method: "POST", body: body }); }
        catch (err) { say("This browser couldn't reach the Brevo form. An ad blocker may be stopping it. Turn it off for this page and check again."); return; }
        const answer = await response.text();
        let data = {};
        try { data = JSON.parse(answer); } catch (err) { /* errors come as a web page */ }
        if (!response.ok || !data.success) {
            $("mailJoin").hidden = false;
            const page = new DOMParser().parseFromString(answer, "text/html").querySelector("h1");
            const said = data.message || (page && page.textContent.trim()) || "error " + response.status;
            say("Brevo refused the sign-up. It said: “" + said + "”. " + (/token/i.test(said) || response.status === 404 ? "The form link is wrong or incomplete. Copy it again from the form's Share step and paste it above." : "Check the form in Brevo, then try again."));
            return;
        }
        let found = null;
        for (let i = 0; i < 15; i++) {
            await new Promise(function (done) { setTimeout(done, 3000); });
            try { found = await brevo("/contacts/" + encodeURIComponent(email)); }
            catch (err) { if (err.status !== 404) { say("The check couldn't finish. " + err.message); return; } }
            if (found && (found.listIds || []).includes(mail.list.id)) break;
        }
        const joined = found && (found.listIds || []).includes(mail.list.id);
        let left = "";
        if (found) try { await brevo("/contacts/" + encodeURIComponent(email), "DELETE"); } catch (err) { left = " The made-up address " + email + " is still in Brevo, so please delete it there."; }
        const other = !joined && found && (found.listIds || []).length ? (await brevo("/contacts/lists/" + found.listIds[0])).name : "";
        $("mailJoin").hidden = !!joined;
        say((joined ? "Working. Sign-ups from your website join your list straight away." :
            other ? "Brevo put the sign-up on the list “" + other + "” instead of “" + LIST + "”. Open the form in Brevo and choose " + LIST + "." :
            found ? "Brevo saved the address but didn't put it on any list. Open the form in Brevo, choose the " + LIST + " list and No confirmation, and save it." :
            "Brevo accepted the sign-up but hadn't saved the address after 45 seconds. Either the form still asks people to confirm, or Brevo is slow today. Check that No confirmation is saved, then try again.") + left);
    });
});

/* ---------- Adding people ---------- */
$("addForm").addEventListener("submit", function (e) {
    e.preventDefault();
    const found = [...new Set(($("addEmails").value.toLowerCase().match(/[^\s,;<>()"']+@[^\s,;<>()"']+\.[a-z]{2,}/g) || []))];
    if (!found.length) return toast("I couldn't find an email address in that.", true);
    if (found.length > 200) return toast("Add up to 200 at a time.", true);
    working(e.target.querySelector("button"), "Adding…", async function () {
        const failed = [];
        for (const email of found) {
            // Someone who unsubscribed stays unsubscribed: this doesn't touch that choice
            try { await brevo("/contacts", "POST", { email: email, listIds: [mail.list.id], updateEnabled: true }); }
            catch (err) { if (err.status !== 400) throw err; failed.push(email); }
        }
        const full = await brevo("/contacts/lists/" + mail.list.id);
        mail.list.count = full.uniqueSubscribers === undefined ? full.totalSubscribers || 0 : full.uniqueSubscribers;
        showCount();
        if (chosen()) showState();
        $("addEmails").value = failed.join("\n");
        $("addConsent").checked = false;
        toast(failed.length ? "Brevo refused the addresses still in the box. The rest are added." : "Added " + found.length + ".", !!failed.length);
    });
});
