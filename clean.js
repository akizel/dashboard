// Turns whatever is typed or pasted (Word, Google Docs, web pages) into the few tags the blog uses.
const CLEAN_MAP = { B: "strong", STRONG: "strong", I: "em", EM: "em", H1: "h2", H2: "h2", H3: "h3", H4: "h3", H5: "h3", H6: "h3", P: "p", BLOCKQUOTE: "blockquote", UL: "ul", OL: "ol", LI: "li", A: "a", BR: "br", HR: "hr", IMG: "img" };
const DROP = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "SVG", "MATH", "TEMPLATE", "TITLE", "META", "LINK", "NOSCRIPT", "TEXTAREA", "SELECT", "BUTTON", "INPUT"]);
const BLOCK = new Set(["P", "H2", "H3", "BLOCKQUOTE", "UL", "OL", "HR"]);

function cleanHtml(html, imageSrc) {
    const source = new DOMParser().parseFromString(html, "text/html").body;
    const out = document.implementation.createHTMLDocument("").body;
    const doc = out.ownerDocument;

    function walk(from, to) {
        for (const node of from.childNodes) {
            if (node.nodeType === 3) { to.append(node.data.replace(/[\u00a0\s]+/g, " ")); continue; }
            if (node.nodeType !== 1 || DROP.has(node.tagName.toUpperCase())) continue;
            const weight = node.style.fontWeight;
            let tag = CLEAN_MAP[node.tagName];
            // Google Docs wraps everything in a <b> that isn't bold, and marks real bold with styles
            if (tag === "strong" && weight === "normal") tag = null;
            if (node.tagName === "SPAN" && (weight === "bold" || +weight >= 600)) tag = "strong";
            else if (node.tagName === "SPAN" && node.style.fontStyle === "italic") tag = "em";
            if (!tag && /^(DIV|SECTION|ARTICLE|FIGURE|FIGCAPTION|TR)$/.test(node.tagName)) tag = "p";
            if (!tag) { walk(node, to); continue; }
            const el = doc.createElement(tag);
            if (tag === "a") {
                const href = (node.getAttribute("href") || "").trim();
                if (!/^(https?:|mailto:|\/(?!\/))/i.test(href)) { walk(node, to); continue; }
                el.setAttribute("href", href);
            }
            if (tag === "img") {
                const src = imageSrc(node.getAttribute("src") || "");
                if (!src) continue;
                el.setAttribute("src", src);
                el.setAttribute("alt", node.getAttribute("alt") || "");
                // With its size known, the page keeps room for a photo that is still loading
                for (const side of ["width", "height"]) if (/^[1-9]\d{0,4}$/.test(node.getAttribute(side) || "")) el.setAttribute(side, node.getAttribute(side));
            }
            walk(node, el);
            to.append(el);
        }
    }

    // Paragraphs can't hold other blocks, and loose text needs a paragraph
    function tidy(parent) {
        let loose = null;
        for (const node of [...parent.childNodes]) {
            const isBlock = node.nodeType === 1 && BLOCK.has(node.tagName);
            if (!isBlock) {
                if (node.nodeType === 3 && !node.data.trim() && !loose) { node.remove(); continue; }
                if (!loose) { loose = doc.createElement("p"); node.before(loose); }
                loose.append(node);
                continue;
            }
            loose = null;
            if (node.tagName === "BLOCKQUOTE") tidy(node);
            else if (/^(P|H2|H3)$/.test(node.tagName) && [...node.querySelectorAll("*")].some(function (n) { return BLOCK.has(n.tagName); })) {
                tidy(node);
                node.replaceWith(...node.childNodes);
            }
        }
        for (const el of [...parent.children]) {
            if (/^(P|H2|H3|BLOCKQUOTE)$/.test(el.tagName) && !el.textContent.trim() && !el.querySelector("img")) el.remove();
        }
    }

    walk(source, out);
    tidy(out);
    return [...out.children].map(function (el) { return el.outerHTML; }).join("\n");
}
