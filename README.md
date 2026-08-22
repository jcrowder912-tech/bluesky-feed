🐾 Samwell Feed Generator
A Bluesky feed engine built by someone who didn’t plan to become an AT Protocol developer… but did anyway.

Samwell is my custom feed generator for the AT Protocol.
It runs on Node.js, serves a DID document, and publishes curated Bluesky feeds through a clean, simple backend.

This project started as me trying to get one feed working…
and somewhere along the way I ended up learning DID documents, Cloudflare caching rules, tunnels, identity resolution, and the whole ATProto flow.
So yeah — this is my feed generator, built the Jeff way.

⭐ What Samwell Does
Generates Bluesky feeds using custom logic

Serves a valid DID at /.well-known/did.json

Works behind Cloudflare Tunnel

Uses a cache‑bypass rule so Bluesky always gets the fresh DID

Powers feeds like samwell-comedy (and more coming)

⭐ Why I Built It
I wanted my own Bluesky feeds — not just to follow them, but to make them.
Samwell is the engine that grabs posts, filters them, and publishes them as a feed people can subscribe to.

This project taught me:

how DID documents work

how Bluesky resolves identity

how feed generators talk to the AT Protocol

how to host and serve everything cleanly

So if you’re looking at this repo thinking “wow, this looks complicated”…
trust me, I learned it piece by piece.

⭐ How To Run It
Code
npm install
npm start
Samwell will start up, serve the DID, and expose the feed endpoint.

Make sure your DID document is publicly reachable at:

Code
https://feed.samwellclaw.com/.well-known/did.json
And yes — Cloudflare must bypass cache for that path.
(Ask me how I know.)

⭐ Deployment Notes
Hostname: feed.samwellclaw.com

DID: did:web:feed.samwellclaw.com

Endpoint: https://feed.samwellclaw.com

Feed URL:  
https://bsky.app/profile/samwellclaw.bsky.social/feed/samwell-comedy

⭐ Future Plans
More feed types

Better logging

Automatic post ingestion

Samwell personality upgrades

Maybe a dashboard

Maybe a second agent

⭐ About the Developer
I’m Jeff.
I didn’t start out as an AT Protocol developer…
but after building Samwell, debugging DID resolution, and fighting Cloudflare’s caching demons,
I think it’s fair to say I became one.
