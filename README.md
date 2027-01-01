# Dashboard for akiduggar.com

A page for writing, publishing, hiding and deleting blog posts, and for changing the newsletter sign-up. It saves everything to the `my-website` repository, which publishes akiduggar.com.

**Who can use it.** Anyone can open the page, but it does nothing without a GitHub key that is allowed to change `my-website`. The key is typed in by the owner and kept in their browser. Never put a key in this repository.

**Deleting** a post also removes its photos, unless another post shows them. Git history keeps both.

**Drafts** stay in the browser they were written in until they are published. A hidden post is no longer on the site, but its text is still in the public `my-website` repository.

**Newsletter.** Posts are emailed through Brevo as aki@akiduggar.com. The Brevo key is also typed in by the owner and kept in their browser. New sign-ups join the Brevo list "Monthly reflection" through the form link in `my-website/_data/settings.json`.

**Messages.** The website's contact form also hands each message to a small Google Apps Script in the owner's own Google account (its code is in `inbox.js`). The script's link is public, in `inbox` in `my-website/_data/settings.json`. Reading, marking and deleting need the inbox key, which is only in the script and in the owner's browser. The script keeps up to about 500 KB, and lets go of the oldest read messages when it is full.

**Stats.** GoatCounter counts visits to the website (its `stats.js` sends them; the account's name is in `stats` in `my-website/_data/settings.json`). The Stats page reads them with a key that is typed in by the owner, kept in their browser, and only allowed to read statistics.

**Files.** `index.html` is the page, `app.js` runs posts and settings, `newsletter.js` runs the newsletter, `inbox.js` runs the messages, `stats.js` runs the stats, `clean.js` tidies pasted text, `style.css` is the look.
