const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const http = require('http');
const https = require('https');
const tls = require('tls');
const readline = require('readline');

const DEFAULT_CHANNEL = process.env.TWITCH_CHANNEL || 'clawandcollar';
const LIVE_CHECK_MS = 60_000;
const OPENCLAW_SESSION_KEY = process.env.OPENCLAW_SESSION_KEY || 'agent:main:main';
const OPENCLAW_BASE_URL =
  process.env.OPENCLAW_URL ||
  process.env.OPENCLAW_BASE_URL ||
  'http://127.0.0.1:18789';
const OPENCLAW_API_TOKEN =
  process.env.OPENCLAW_API_TOKEN ||
  process.env.OPENCLAW_GATEWAY_TOKEN ||
  getGatewayTokenFromConfig() ||
  '';
const AUTO_POST_ENABLED = false; // Disabled so chat cleanly forwards to main Samwell session
const AUTO_POST_PREFIX = process.env.TWITCH_AUTO_POST_PREFIX || 'REPLY:';
const AUTO_POST_TIMEOUT_MS = Number(process.env.TWITCH_AUTO_POST_TIMEOUT_MS || 90000);
const ALLOW_SELF_TEST_FORWARD = ['1', 'true', 'yes', 'on'].includes(
  String(process.env.ALLOW_SELF_TEST_FORWARD || '').toLowerCase()
);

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

function getGatewayTokenFromConfig() {
  try {
    const cfgPath = path.join(process.env.USERPROFILE || process.env.HOME || '', '.openclaw', 'openclaw.json');
    if (!cfgPath) return '';
    const cfg = readJsonIfExists(cfgPath);
    return cfg?.gateway?.auth?.token || '';
  } catch {
    return '';
  }
}

function resolveOpenClawCli() {
  if (process.env.OPENCLAW_CLI) {
    return process.env.OPENCLAW_CLI;
  }

  const candidates = process.platform === 'win32'
    ? [
        'openclaw.cmd',
        'openclaw',
        path.join(process.env.APPDATA || '', 'npm', 'openclaw.cmd'),
        path.join(process.env.USERPROFILE || '', 'AppData', 'Roaming', 'npm', 'openclaw.cmd')
      ]
    : ['openclaw'];

  for (const candidate of candidates) {
    if (!candidate) continue;
    if (candidate === 'openclaw' || candidate === 'openclaw.cmd') {
      return candidate;
    }
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return 'openclaw';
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
  console.log(`[${formatNow()}] SENT to chat: ${truncated}`);
}

function parseJsonObjectFromOutput(text) {
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function getAgentTextPayload(agentJson) {
  if (!agentJson || !agentJson.result || !Array.isArray(agentJson.result.payloads)) {
    return '';
  }
  const parts = agentJson.result.payloads
    .map((p) => (p && typeof p.text === 'string' ? p.text.trim() : ''))
    .filter(Boolean);
  return parts.join('\n').trim();
}

function runOpenClawAgent(prompt) {
  return new Promise((resolve, reject) => {
    const openclawCli = resolveOpenClawCli();
    execFile(
      openclawCli,
      ['agent', '--session-key', OPENCLAW_SESSION_KEY, '--message', prompt, '--json'],
      { timeout: AUTO_POST_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(stderr || err.message));
          return;
        }
        const parsed = parseJsonObjectFromOutput(stdout);
        if (!parsed) {
          reject(new Error('Could not parse OpenClaw JSON response.'));
          return;
        }
        resolve(parsed);
      }
    );
  });
}

async function sendToOpenClaw(message, displayName, originalMessage) {
  try {
    const autoPostInstruction = AUTO_POST_ENABLED
      ? `When replying, start your message with "${AUTO_POST_PREFIX}" and then the exact Twitch message. If no reply is needed, output "NO_REPLY".`
      : 'Only reply if it adds value. If replying, output ONLY the exact message to send (no explanations).';
    const prompt = `[Twitch Chat] ${displayName}: ${originalMessage}\n\nDecide if and what to reply in the Twitch chat. Keep responses short, witty, in character as Samwell. ${autoPostInstruction}`;

    // Write incoming Twitch messages to a file so Samwell can reliably read them
    const logPath = path.join(__dirname, 'twitch-incoming.md');
    const entry = `\n[${formatNow()}] ${displayName}: ${originalMessage}\n${prompt}\n---\n`;
    fs.appendFileSync(logPath, entry);

    console.log(`[${formatNow()}] [FORWARDED] ${displayName}: ${originalMessage}`);
    console.log(`[${formatNow()}]   → Appended to twitch-incoming.md`);
    return '';
  } catch (e) {
    console.warn(`[${formatNow()}] Could not forward message: ${e.message}`);
    return '';
  }
}

function startConsoleInput(creds, chat) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true
  });

  console.log(`[${formatNow()}] Console ready. Type to test locally.`);
  console.log(`[${formatNow()}] /say <msg> to send, /quit to exit`);

  rl.on('line', (line) => {
    const input = line.trim();
    if (!input) return;

    if (input === '/quit') {
      console.log(`[${formatNow()}] Shutting down...`);
      chat.socket.end();
      rl.close();
      process.exit(0);
    }

    if (input.startsWith('/say ')) {
      const message = input.slice(5).trim();
      if (message) sendIrcPrivmsg(chat.socket, creds.channel, message);
      return;
    }

    console.log(`[${formatNow()}] LOCAL TEST: ${input}`);
  });
}

function connectChat(creds) {
  return new Promise((resolve, reject) => {
    const oauth = normalizeOauthToken(creds.chatOauthToken);
    const canAuth = Boolean(oauth && creds.botUsername);
    const nick = canAuth ? creds.botUsername : `justinfan${Math.floor(Math.random() * 100000)}`;
    const pass = canAuth ? oauth : 'SCHMOOPIIE';

    if (!canAuth) {
      console.log(`[${formatNow()}] Using anonymous read-only mode.`);
    } else {
      console.log(`[${formatNow()}] Authenticated as ${nick} (can post).`);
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
        console.log(`[${formatNow()}] ✅ Connected to Twitch IRC as ${nick}`);
        console.log(`[${formatNow()}] Joined #${creds.channel} — listening for messages...`);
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
          const displayLower = display.toLowerCase();
          const botLower = String(creds.botUsername || '').toLowerCase();
          const messageLower = message.toLowerCase();
          const selfMessage = botLower && displayLower === botLower;
          const allowSelfForward = ALLOW_SELF_TEST_FORWARD && selfMessage && messageLower.includes('samwell');
          const directedToSamwell =
            messageLower.includes('samwell') ||
            messageLower.startsWith('@samwell') ||
            messageLower.startsWith('samwell:') ||
            messageLower.startsWith('samwell,');

          console.log(`[${formatNow()}] ${display}: ${message}`);

          // Skip our own messages and system messages
          if ((selfMessage && !allowSelfForward) ||
              displayLower === 'samwell' ||
              message.startsWith('!')) {
            continue;
          }

          // Forward every real message; add a stronger hint for likely directed messages.
          const forwardedMessage = directedToSamwell
            ? `[SAMWELL_MENTION - PRIORITY] ${message}`
            : message;
          sendToOpenClaw(message, display, forwardedMessage).then((replyText) => {
            if (!AUTO_POST_ENABLED || !replyText) return;
            if (replyText === 'NO_REPLY') return;
            if (!replyText.startsWith(AUTO_POST_PREFIX)) return;

            const outbound = replyText.slice(AUTO_POST_PREFIX.length).trim();
            if (!outbound) return;
            sendIrcPrivmsg(socket, creds.channel, outbound);
          });
        }
      }
    });

    socket.on('error', (err) => {
      console.error(`[${formatNow()}] IRC Error:`, err.message);
      reject(err);
    });

    socket.on('close', () => {
      console.log(`[${formatNow()}] IRC connection closed.`);
    });
  });
}

async function main() {
  try {
    const creds = loadCredentials();
    mustHaveClientCredentials(creds);

    console.log(`\n=== Samwell Twitch IRC Bridge v2 ===`);
    console.log(`Channel: #${creds.channel}`);
    console.log(`Bot: ${creds.botUsername || 'anonymous'}`);
    console.log(`Mode: ${creds.chatOauthToken ? 'Authenticated (read + post)' : 'Read-only'}`);
    console.log(`===================================\n`);

    try {
      const appToken = await createAppAccessToken(creds); // reuse from original if needed
      // live polling omitted for simplicity or keep from original
    } catch (e) {
      console.warn('Live status skipped');
    }

    const chat = await connectChat(creds);
    startConsoleInput(creds, chat);

    console.log(`\nSamwell is now in the chat. Messages are forwarded to the main OpenClaw session.`);
    console.log(`You (Samwell) will decide what to reply when the prompt arrives.\n`);

  } catch (err) {
    console.error(`Fatal: ${err.message}`);
    process.exit(1);
  }
}

main();
