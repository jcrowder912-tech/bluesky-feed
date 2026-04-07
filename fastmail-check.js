'use strict';

const { spawn } = require('child_process');
const path = require('path');

function runJsonScript(scriptPath, args = []) {
  return new Promise((resolve, reject) => {
    const proc = spawn('node', [scriptPath, ...args], {
      cwd: path.resolve(__dirname),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, DOTENV_LOG: 'off' }
    });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    proc.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    proc.on('close', (code) => {
      const lines = stdout.split(/\r?\n/);
      const jsonLineIndex = lines.findIndex((line) => line.trim().startsWith('{'));
      const jsonText = jsonLineIndex >= 0
        ? lines.slice(jsonLineIndex).join('\n').trim()
        : stdout.trim();

      if (code !== 0) {
        return reject(new Error(stderr.trim() || jsonText || `Script failed: ${scriptPath}`));
      }

      try {
        resolve(JSON.parse(jsonText));
      } catch (error) {
        reject(new Error(`Failed to parse JSON from ${path.basename(scriptPath)}: ${error.message}`));
      }
    });
  });
}

async function checkFastmailInbox(limit = 10) {
  const scriptPath = path.resolve(__dirname, 'fastmail-inbox-check.js');
  return runJsonScript(scriptPath, [String(limit)]);
}

async function trashCarsAndBids() {
  const scriptPath = path.resolve(__dirname, 'fastmail-jmap', 'fastmail-trash-carsandbids.js');
  return runJsonScript(scriptPath);
}

if (require.main === module) {
  const command = process.argv[2] || 'inbox';
  const limit = Number(process.argv[3] || 10);
  const runner = command === 'trash-carsandbids' ? trashCarsAndBids : () => checkFastmailInbox(limit);

  runner()
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((error) => {
      console.error(JSON.stringify({ success: false, error: error.message }, null, 2));
      process.exit(1);
    });
}

module.exports = { checkFastmailInbox, trashCarsAndBids };