# TOOLS.md - Local Notes

Skills define _how_ tools work. This file is for _your_ specifics — the stuff that's unique to your setup.

## What Goes Here

Things like:

- Camera names and locations
- SSH hosts and aliases
- Preferred voices for TTS
- Speaker/room names
- Device nicknames
- Anything environment-specific

## Examples

```markdown
### Cameras

- living-room → Main area, 180° wide angle
- front-door → Entrance, motion-triggered

### SSH

- home-server → 192.168.1.100, user: admin

### TTS

- Preferred voice: "Nova" (warm, slightly British)
- Default speaker: Kitchen HomePod
```

## Why Separate?

Skills are shared. Your setup is yours. Keeping them apart means you can update skills without losing your notes, and share skills without leaking your infrastructure.

---

Add whatever helps you do your job. This is your cheat sheet.

## Gmail Commands (Jeff)

- Purpose: Work Gmail via API from this workspace (not browser-only).
- Credential source: C:/Users/Jeff/Samwell-Home/credentials/
- Dependency source: C:/Users/Jeff/Samwell-Home/node_modules/googleapis

Use these commands:

- Inbox top 5: node gmail-inbox-top.js 5
- Inbox full list (all pages): node gmail-inbox-top.js --all
- Inbox full list to file: node gmail-inbox-top.js --all --out inbox-full-list.txt
- Search inbox: node gmail-search.js "from:linkedin newer_than:7d"
- Trash by query (safe preview): node gmail-trash-query.js "from:linkedin is:unread"
- Trash by query (execute): node gmail-trash-query.js "from:linkedin is:unread" --confirm
- Safe trash with JSON proof (preview): node gmail-safe-trash.js "from:linkedin is:unread"
- Safe trash with JSON proof (execute): node gmail-safe-trash.js "from:linkedin is:unread" --confirm --out trash-proof.json

Safety rule:

- For any delete or trash action, run preview first, then run with --confirm only after reporting match count.
- After any destructive action, report verification with both counts:
	- Before: match count from preview query
	- After: remaining count from the same query
## LinkedIn Commands (Jeff)

- Purpose: Post updates and read profile via LinkedIn API.
- Credential source: C:/Users/Jeff/Samwell-Home/credentials/linkedin.json (client_id + client_secret)
- Token storage: C:/Users/Jeff/Samwell-Home/credentials/linkedin.tokens.json (auto-saved by oauth script)
- Callback port: 18790 (separate from OpenClaw on 18789)

OAuth setup (one-time):
1. Fill in client_secret in credentials/linkedin.json
2. Add redirect URI http://127.0.0.1:18790/callback to LinkedIn app dashboard
3. Enable "Marketing Developer Platform" product in your LinkedIn app (for company page scopes)
4. node linkedin-oauth.js         — starts callback server, prints auth URL, saves token
5. node linkedin-oauth.js verify  — confirm token works
6. node linkedin-oauth.js pages   — list company pages you admin (grab the org ID)
7. Add "org_id": "YOUR_ORG_ID" to credentials/linkedin.json (sets default page)

Personal profile posts:
- Print profile:                   node linkedin.js profile
- Post publicly:                   node linkedin.js post "your text"
- Post to connections only:        node linkedin.js post "your text" --connections

Company page posts (admin required):
- List your admin pages:           node linkedin-post.js pages
- Post to page (default org_id):   node linkedin-post.js "your text"
- Post to page (explicit):         node linkedin-post.js "your text" --page 12345678
- Post members-only:               node linkedin-post.js "your text" --connections
- Post (from Samwell code):        require('./linkedin-post').postToPage('text', orgId)

Token notes:
- LinkedIn tokens last ~60 days (basic apps). No automatic refresh.
- Re-run linkedin-oauth.js when token expires.
- Scopes: r_liteprofile w_member_social w_organization_social r_organization_social
- 403 on company post = not admin of that page OR missing w_organization_social scope

## Fastmail Commands (Jeff)

- Purpose: Check Fastmail inbox via IMAP.
- Credential file: C:/Users/Jeff/Samwell-Home/credentials/fastmail.json (needs "user" and "password" — use an app password)

Commands:
- node samwell.js fastmail          → show unread inbox (default 10)
- node samwell.js fastmail 5       → show last 5 unread
- node samwell.js check_fastmail   → same as above

Now integrated into samwell.js.

## Bluesky Commands (Jeff)

- Purpose: Post to @samwellclaw via AT Protocol from this workspace.
- Credential source: C:/Users/Jeff/Samwell-Home/credentials/bluesky.json (auto-resolved; no local copy needed)
- Working directory: exec tool CWD is already the workspace root (C:/Users/Jeff/.openclaw/workspace)

⚠️ PATH RULE: Scripts live at the workspace ROOT. Always use `node samwell.js` — NEVER `node workspace/samwell.js`. Using the workspace/ prefix causes a Cannot find module double-path error.

Use these commands:

- Verify login only: node samwell.js check
- Post with verification: node samwell.js post "your text"
- Post with strict confirmation token: node samwell.js post-safe "your text"
- Post safely on Windows (preserves `$` and newlines): $msg = @'
your text with $10 and multiline
'@; $msg | node samwell.js post-safe --stdin
- Post from file: node samwell.js post --text-file .\post.txt
- Post from file (strict confirmation token): node samwell.js post-safe --text-file .\post.txt
- View recent post audit log: node samwell.js post-log 20
- Interactive post mode: node samwell.js listen
- Check DM availability: node samwell.js dm-check somehandle.bsky.social
- Send DM: node samwell.js dm somehandle.bsky.social "your message"
- List recent DM conversations: node samwell.js dms
- Check notifications: node samwell.js notifications 20
- Standalone post with verification: node bluesky-post.js "your text"

DM notes:

- Bluesky DMs usually require mutual follows plus chat availability on both sides.
- Prefer running dm-check before sending the first message to a new account.
- For DM workflows, do not use curl against Bluesky xrpc endpoints (for example getPost/getPostThread). Use `node samwell.js dms`, `node samwell.js dm-check ...`, and `node samwell.js dm ...` only.
- Treat a successful DM as confirmed only when the exec toolResult returns a conversation ID and message ID.

Verification rule:

- NEVER say a post is live without first calling exec and receiving a toolResult.
- Treat a Bluesky post as published ONLY if the exec toolResult contains both:
	- URI: at://did:.../app.bsky.feed.post/...
	- URL: https://bsky.app/profile/.../post/...
- For Samwell chat execution, require `POST_CONFIRMED` plus `PROOF_URI:` and `PROOF_URL:` from `node samwell.js post-safe ...`.
- Do not say a post is live based on draft text, memory, or prior context alone.
- After posting, report the exact returned URI and URL in the reply.
- If post text contains `$` (for example `$10 USDC`), prefer `post --stdin` or `post --text-file` to avoid shell interpolation.
- Post audit rows are written to: `logs/bluesky-posts.jsonl`.