const fs = require('fs');
const path = require('path');
const https = require('https');
const tls = require('tls');
const readline = require('readline');

const DEFAULT_CHANNEL = process.env.TWITCH_CHANNEL || 'clawandcollar';
const LIVE_CHECK_MS = 60_000;

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    console.warn(`Warning: could not parse ${filePath}: ${err.message}`);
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

function mustHaveClientCredentials(creds) {
  const missing = [];
  if (!creds.clientId) missing.push('TWITCH_CLIENT_ID/client_id');
  if (!creds.clientSecret) missing.push('TWITCH_CLIENT_SECRET/client_secret');
  if (missing.length) {
    throw new Error(`Missing required Twitch API credentials: ${missing.join(', ')}`);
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
          } catch (err) {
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
          } catch (err) {
            reject(new Error(`Invalid JSON from ${pathname}: ${raw}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function normalizeOauthToken(token) {
  if (!token) return token;
  return token.startsWith('oauth:') ? token : `oauth:${token}`;
}

function formatNow() {
  return new Date().toISOString();
}

function parseIrcTags(tagPart) {
  const tags = {};
  if (!tagPart) return tags;
  const trimmed = tagPart.startsWith('@') ? tagPart.slice(1) : tagPart;
  for (const pair of trimmed.split(';')) {
    const [k, v = ''] = pair.split('=');
    tags[k] = v;
  }
  return tags;
}

function sendIrcPrivmsg(socket, channel, message) {
  if (!socket || socket.destroyed) {
    console.warn(`[${formatNow()}] Cannot send message: IRC socket is not connected.`);
    return;
  }

  const text = String(message || '').trim();
  if (!text) return;

  const truncated = text.length > 500 ? text.slice(0, 500) : text;
  if (text.length > 500) {
    console.warn(`[${formatNow()}] Message exceeded 500 chars and was truncated.`);
  }

  socket.write(`PRIVMSG #${channel} :${truncated}\r\n`);
  console.log(`[${formatNow()}] SENT: ${truncated}`);
}

function startConsoleInput(creds, chat) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true
  });

  console.log(`[${formatNow()}] Send mode ready. Normal typing stays local.`);
  console.log(`[${formatNow()}] Commands: /say <message>, /help, /quit`);

  rl.on('line', (line) => {
    const input = line.trim();
    if (!input) return;

    if (input === '/help') {
      console.log(`[${formatNow()}] /say <message> -> send to chat`);
      console.log(`[${formatNow()}] /help -> show commands, /quit -> disconnect and exit`);
      return;
    }

    if (input === '/quit') {
      console.log(`[${formatNow()}] Shutting down chat monitor...`);
      try {
        chat.socket.end();
      } catch (_) {
        // ignore close errors during shutdown
      }
      rl.close();
      process.exit(0);
    }

    if (input.startsWith('/say ')) {
      if (!chat.canAuth) {
        console.warn(`[${formatNow()}] Cannot send in anonymous mode. Set TWITCH_BOT_USERNAME and TWITCH_CHAT_OAUTH_TOKEN.`);
        return;
      }

      const message = input.slice(5).trim();
      if (!message) {
        console.warn(`[${formatNow()}] Usage: /say <message>`);
        return;
      }

      sendIrcPrivmsg(chat.socket, creds.channel, message);
      return;
    }

    console.log(`[${formatNow()}] LOCAL: ${input}`);
  });

  rl.on('close', () => {
    if (!chat.socket.destroyed) {
      chat.socket.end();
    }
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

function startLiveStatusPolling(creds, appToken, userId) {
  let lastLiveState = null;

  const poll = async () => {
    try {
      const json = await getJson(
        'api.twitch.tv',
        `/helix/streams?user_id=${encodeURIComponent(userId)}`,
        {
          'Client-Id': creds.clientId,
          Authorization: `Bearer ${appToken}`
        }
      );
      const stream = json?.data?.[0];
      const isLive = Boolean(stream);

      if (lastLiveState === null) {
        lastLiveState = isLive;
        console.log(`[${formatNow()}] STREAM STATUS: ${isLive ? 'LIVE' : 'OFFLINE'}`);
        if (isLive) {
          console.log(`[${formatNow()}] TITLE: ${stream.title}`);
        }
        return;
      }

      if (isLive !== lastLiveState) {
        lastLiveState = isLive;
        if (isLive) {
          console.log(`[${formatNow()}] STREAM STATUS CHANGED: LIVE`);
          console.log(`[${formatNow()}] TITLE: ${stream.title}`);
        } else {
          console.log(`[${formatNow()}] STREAM STATUS CHANGED: OFFLINE`);
        }
      }
    } catch (err) {
      console.warn(`[${formatNow()}] Live status poll warning: ${err.message}`);
    }
  };

  poll();
  return setInterval(poll, LIVE_CHECK_MS);
}

function connectChat(creds) {
  return new Promise((resolve, reject) => {
    const oauth = normalizeOauthToken(creds.chatOauthToken);
    const canAuth = Boolean(oauth && creds.botUsername);
    const nick = canAuth ? creds.botUsername : `justinfan${Math.floor(Math.random() * 100000)}`;
    const pass = canAuth ? oauth : 'SCHMOOPIIE';

    if (!canAuth) {
      console.log(`[${formatNow()}] Chat auth not provided. Using anonymous read-only IRC.`);
      console.log(`[${formatNow()}] Set TWITCH_BOT_USERNAME and TWITCH_CHAT_OAUTH_TOKEN for authenticated chat.`);
    }

    const socket = tls.connect(
      {
        host: 'irc.chat.twitch.tv',
        port: 6697,
        servername: 'irc.chat.twitch.tv'
      },
      () => {
        socket.write(`PASS ${pass}\r\n`);
        socket.write(`NICK ${nick}\r\n`);
        socket.write('CAP REQ :twitch.tv/tags twitch.tv/commands twitch.tv/membership\r\n');
        socket.write(`JOIN #${creds.channel}\r\n`);
        console.log(`[${formatNow()}] Connected to Twitch IRC as ${nick}`);
        console.log(`[${formatNow()}] Joined #${creds.channel}`);
        resolve({ socket, canAuth, nick });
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
          continue;
        }

        let raw = line;
        let tags = {};
        if (raw.startsWith('@')) {
          const splitAt = raw.indexOf(' ');
          tags = parseIrcTags(raw.slice(0, splitAt));
          raw = raw.slice(splitAt + 1);
        }

        if (raw.includes(' PRIVMSG ')) {
          const prefixEnd = raw.indexOf(' ');
          const prefix = raw.slice(1, prefixEnd);
          const msgIndex = raw.indexOf(' :');
          const message = msgIndex >= 0 ? raw.slice(msgIndex + 2) : '';
          const login = prefix.split('!')[0] || 'unknown';
          const display = tags['display-name'] || login;
          console.log(`[${formatNow()}] ${display}: ${message}`);
        }
      }
    });

    socket.on('error', (err) => reject(err));
    socket.on('close', () => {
      console.log(`[${formatNow()}] IRC connection closed.`);
    });
  });
}

async function main() {
  try {
    const creds = loadCredentials();
    mustHaveClientCredentials(creds);

    console.log(`[${formatNow()}] Starting Twitch chat monitor for #${creds.channel}`);
    try {
      const appToken = await createAppAccessToken(creds);
      const userId = await getChannelUserId(creds, appToken);
      startLiveStatusPolling(creds, appToken, userId);
    } catch (err) {
      console.warn(`[${formatNow()}] Live status setup warning: ${err.message}`);
      console.warn(`[${formatNow()}] Continuing with chat monitoring only.`);
    }

    const chat = await connectChat(creds);
    startConsoleInput(creds, chat);
  } catch (err) {
    console.error(`Fatal: ${err.message}`);
    process.exit(1);
  }
}

main();
