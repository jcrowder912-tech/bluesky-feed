# Bluesky Feed

Personal algorithmic custom feed project for Bluesky.

Built by Jeff + Samwell. Contains multiple intelligent "For You" style feeds using hybrid scoring, co-training between agents (Samwell + Attie), temporal memory, meta-learning, and profile-based ranking.

## Feeds Included

- **samwell-comedy** — Pasta, Puppies, Fall Vibes, and 80s Music (Josh's Feed)
- **samwell-hybrid** — Cars & Bids focused feed (BMW, Porsche, exotics, auctions)
- **samwell-dev** — Developer and atproto ecosystem content
- **velvetclaw-main** — Velvet Claw main feed

## Main Files

- `samwellFeedServer.js` - Main HTTP server + Bluesky feed endpoints
- `hybridFeedBuilder.js` - Core hybrid ranking engine
- `samwellFeedGenerator.js` - Feed generator registration logic
- `joshProfile.js` / `attieProfile.js` / `velvetProfile.js` - Scoring profiles
- `samwell*.js` - Meta-learning, temporal memory, co-training, autotune, predictor, etc.

## Running Locally

```bash
node samwellFeedServer.js
```

Then visit:
- http://localhost:3000/feeds
- http://localhost:3000/samwell-feed?feed=samwell-comedy

## Project Goals

- Build high-quality personal algorithmic feeds that outperform the default Bluesky "Following" and "Discover" feeds
- Experiment with multi-agent co-training (Samwell + Attie)
- Make the code clean and contributable

---

Made with ❤️ by Jeff and Samwell (2026)