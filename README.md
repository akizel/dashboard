# Dashboard for akiduggar.com

A page for writing, publishing, hiding and deleting blog posts, and for changing the newsletter sign-up. It saves everything to the `my-website` repository, which publishes akiduggar.com.

**Who can use it.** Anyone can open the page, but it does nothing without a GitHub key that is allowed to change `my-website`. The key is typed in by the owner and kept in their browser. Never put a key in this repository.

**Drafts** stay in the browser they were written in until they are published. A hidden post is no longer on the site, but its text is still in the public `my-website` repository.

**Newsletter.** Posts are emailed through Brevo as aki@akiduggar.com. The Brevo key is also typed in by the owner and kept in their browser. New sign-ups join the Brevo list "Monthly reflection" through the form link in `my-website/_data/settings.json`.

**Files.** `index.html` is the page, `app.js` runs posts and settings, `newsletter.js` runs the newsletter, `clean.js` tidies pasted text, `style.css` is the look.
