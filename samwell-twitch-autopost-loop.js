const fs = require('fs');
const path = require('path');
const https = require('https');
const tls = require('tls');

const DEFAULT_CHANNEL = process.env.TWITCH_CHANNEL || 'clawandcollar';
const LIVE_CHECK_MS = Number(process.env.TWITCH_LIVE_CHECK_MS || 60_000);
const POST_INTERVAL_MS = Number(process.env.TWITCH_POST_INTERVAL_MS || 300_000);

const AUTO_MESSAGES = [
  'Samwell: prowling the Claw and Collar lounge tonight. Catnip tea is steeping. Claws out for good vibes only.',
  'Samwell: hydrate, stretch, and give your nearest cat a respectful head boop.',
  'Samwell: the velvet paw report says chat is cozy, catnip reserves are stable, and the dungeon disco is approved.',
  'Samwell: if your day is wild, breathe deep and let the purr engine reset your soul.',
  'Samwell: Claw and Collar roll call. Drop a meow in chat if you are still lurking in style.',
  'Samwell: posture check, sip check, snack check. Catnip is optional but encouraged.',
  'Samwell: from my little house of chaos, big heart beats boring energy every time.',
  'Samwell: moonlight is on the Claw and Collar patio and I am guarding the vibe and the catnip drawer.',
  'Samwell: be kind, be weird, and keep your claws classy.',
  'Samwell: the collar is polished, the whiskers are aligned, and I approve this stream energy.',
  'Samwell: catnip forecast is 100 percent chance of purring with scattered bursts of gremlin mode.',
  'Samwell: checking in from the velvet throne. You are doing better than you think.'
];

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    console.warn(`[${formatNow()}] Warning: could not parse ${filePath}: ${err.message}`);
    return {};
  }
}

function loadCredentials() {
  const filePath = path.join(__dirname, 'credentials', 'twitch.json');
  const fileCreds = readJsonIfExists(filePath);

  return {
    clientId: process.env.TWITCH_CLIENT_ID || fileCreds.client_id,
    clientSecret: process.env.TWITCH_CLIENT_SECRET || fileCreds.client_secret,
    channel: (process.env.TWITCH_CHANNEL || fileCreds.channel || DEFAULT_CHANNEL).replace(/^#/, ''),
    botUsername: process.env.TWITCH_BOT_USERNAME || fileCreds.bot_username,
    chatOauthToken:
      process.env.TWITCH_CHAT_OAUTH_TOKEN ||
      process.env.TWITCH_OAUTH_TOKEN ||
      process.env.TWITCH_ACCESS_TOKEN ||
      fileCreds.chat_oauth_token ||
      fileCreds.oauth_token ||
      fileCreds.access_token
  };
}

function formatNow() {
  return new Date().toISOString();
}

function normalizeOauthToken(token) {
  if (!token) return token;
  return token.startsWith('oauth:') ? token : `oauth:${token}`;
}

function mustHaveCredentials(creds) {
  const missing = [];
  if (!creds.clientId) missing.push('TWITCH_CLIENT_ID/client_id');
  if (!creds.clientSecret) missing.push('TWITCH_CLIENT_SECRET/client_secret');
  if (!creds.botUsername) missing.push('TWITCH_BOT_USERNAME/bot_username');
  if (!creds.chatOauthToken) missing.push('TWITCH_CHAT_OAUTH_TOKEN/chat_oauth_token');
  if (missing.length) {
    throw new Error(`Missing required credentials: ${missing.join(', ')}`);
  }
}

function postForm(pathname, formData) {
  return new Promise((resolve, reject) => {
    const body = new URLSearchParams(formData).toString();
    const req = https.request(
      {
        hostname: 'id.twitch.tv',
        path: pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (res) => {
        let raw = '';
        res.on('data', (d) => (raw += d));
        res.on('end', () => {
          try {
            const json = JSON.parse(raw || '{}');
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolve(json);
            } else {
              reject(new Error(`POST ${pathname} failed (${res.statusCode}): ${raw}`));
            }
          } catch {
            reject(new Error(`Invalid JSON from ${pathname}: ${raw}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function getJson(hostname, pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname,
        path: pathname,
        method: 'GET',
        headers
      },
      (res) => {
        let raw = '';
        res.on('data', (d) => (raw += d));
        res.on('end', () => {
          try {
            const json = JSON.parse(raw || '{}');
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolve(json);
            } else {
              reject(new Error(`GET ${pathname} failed (${res.statusCode}): ${raw}`));
            }
          } catch {
            reject(new Error(`Invalid JSON from ${pathname}: ${raw}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function createAppAccessToken(creds) {
  const token = await postForm('/oauth2/token', {
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    grant_type: 'client_credentials'
  });
  return token.access_token;
}

async function getChannelUserId(creds, appToken) {
  const json = await getJson(
    'api.twitch.tv',
    `/helix/users?login=${encodeURIComponent(creds.channel)}`,
    {
      'Client-Id': creds.clientId,
      Authorization: `Bearer ${appToken}`
    }
  );

  const user = json?.data?.[0];
  if (!user?.id) {
    throw new Error(`Could not resolve channel user id for ${creds.channel}`);
  }
  return user.id;
}

async function fetchLiveStream(creds, appToken, userId) {
  const json = await getJson(
    'api.twitch.tv',
    `/helix/streams?user_id=${encodeURIComponent(userId)}`,
    {
      'Client-Id': creds.clientId,
      Authorization: `Bearer ${appToken}`
    }
  );
  return json?.data?.[0] || null;
}

function connectChat(creds) {
  return new Promise((resolve, reject) => {
    const oauth = normalizeOauthToken(creds.chatOauthToken);
    const socket = tls.connect(
      {
        host: 'irc.chat.twitch.tv',
        port: 6697,
        servername: 'irc.chat.twitch.tv'
      },
      () => {
        socket.write(`PASS ${oauth}\r\n`);
        socket.write(`NICK ${creds.botUsername}\r\n`);
        socket.write('CAP REQ :twitch.tv/tags twitch.tv/commands twitch.tv/membership\r\n');
        socket.write(`JOIN #${creds.channel}\r\n`);
        console.log(`[${formatNow()}] Connected to Twitch IRC as ${creds.botUsername}`);
        console.log(`[${formatNow()}] Joined #${creds.channel}`);
        resolve(socket);
      }
    );

    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\r\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line) continue;
        if (line.startsWith('PING ')) {
          socket.write(line.replace('PING', 'PONG') + '\r\n');
        }
      }
    });

    socket.on('error', (err) => reject(err));
    socket.on('close', () => {
      console.warn(`[${formatNow()}] IRC connection closed.`);
    });
  });
}

function sendIrcPrivmsg(socket, channel, message) {
  if (!socket || socket.destroyed) {
    console.warn(`[${formatNow()}] Skip send: IRC socket is not connected.`);
    return false;
  }

  const text = String(message || '').trim();
  if (!text) return false;

  const truncated = text.length > 500 ? text.slice(0, 500) : text;
  socket.write(`PRIVMSG #${channel} :${truncated}\r\n`);
  console.log(`[${formatNow()}] AUTOPOST: ${truncated}`);
  return true;
}

async function main() {
  try {
    const creds = loadCredentials();
    mustHaveCredentials(creds);

    console.log(`[${formatNow()}] Starting Samwell Twitch auto-post loop for #${creds.channel}`);
    console.log(`[${formatNow()}] Post interval: ${Math.round(POST_INTERVAL_MS / 1000)}s`);

    const appToken = await createAppAccessToken(creds);
    const userId = await getChannelUserId(creds, appToken);
    const chatSocket = await connectChat(creds);

    let liveStream = null;
    let lastLiveState = null;
    let messageIndex = 0;

    const pollLiveState = async () => {
      try {
        const stream = await fetchLiveStream(creds, appToken, userId);
        const isLive = Boolean(stream);
        liveStream = stream;

        if (lastLiveState === null) {
          lastLiveState = isLive;
          console.log(`[${formatNow()}] STREAM STATUS: ${isLive ? 'LIVE' : 'OFFLINE'}`);
          if (isLive && stream?.title) {
            console.log(`[${formatNow()}] TITLE: ${stream.title}`);
          }
          return;
        }

        if (isLive !== lastLiveState) {
          lastLiveState = isLive;
          console.log(`[${formatNow()}] STREAM STATUS CHANGED: ${isLive ? 'LIVE' : 'OFFLINE'}`);
          if (isLive && stream?.title) {
            console.log(`[${formatNow()}] TITLE: ${stream.title}`);
          }
        }
      } catch (err) {
        console.warn(`[${formatNow()}] Live status poll warning: ${err.message}`);
      }
    };

    const tryAutoPost = async () => {
      try {
        if (!liveStream) {
          console.log(`[${formatNow()}] Skip auto-post: stream is offline.`);
          return;
        }

        const message = AUTO_MESSAGES[messageIndex % AUTO_MESSAGES.length];
        const sent = sendIrcPrivmsg(chatSocket, creds.channel, message);
        if (sent) {
          messageIndex += 1;
        }
      } catch (err) {
        console.warn(`[${formatNow()}] Auto-post warning: ${err.message}`);
      }
    };

    await pollLiveState();
    setInterval(pollLiveState, LIVE_CHECK_MS);
    setInterval(tryAutoPost, POST_INTERVAL_MS);

    console.log(`[${formatNow()}] Auto-post loop is running. Press Ctrl+C to stop.`);
  } catch (err) {
    console.error(`Fatal: ${err.message}`);
    process.exit(1);
  }
}

main();