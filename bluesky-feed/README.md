# bluesky-feed

Personal algorithmic custom feed project for Bluesky.

This repository contains the code for multiple intelligent "For You" style feeds, including hybrid scoring, agent co-training (Samwell + Attie), temporal memory, meta-learning, and profile-based ranking.

## Included Feeds

- **samwell-comedy** — "Josh's Feed" (Pasta, Puppies, Fall Vibes, 80s Music)
- **samwell-hybrid** — Cars & Bids focused feed
- **samwell-dev** — Developer and atproto content
- **velvetclaw-main** — Main Velvet Claw feed

## Core Files

- `samwellFeedServer.js` — Main web server and feed endpoints
- `hybridFeedBuilder.js` — Core ranking and hybrid feed logic
- `samwellFeedGenerator.js` — Feed generator registration
- Various `samwell*.js` and profile files — learning systems, scoring, autotune, predictor, etc.

## How to Run

```bash
cd bluesky-feed
node samwellFeedServer.js
```

Then open:
- http://localhost:3000/feeds
- http://localhost:3000/samwell-feed?feed=samwell-comedy

---

Live at: https://feeds.samwellclaw.com

Built by Jeff + Samwell (August 2026)