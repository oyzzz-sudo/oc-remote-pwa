// Set or reset a gateway user's password from the CLI (admin channel).
// Usage: node gateway/setpw.mjs <username>   (prompts twice, writes scrypt record into users.json)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(__dirname, 'users.json');
const username = process.argv[2];
if (!username) {
  console.error('usage: node setpw.mjs <username>');
  process.exit(1);
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
let p1, p2;
if (process.stdin.isTTY) {
  // interactive: prompt twice
  const ask = (q) => new Promise((r) => rl.question(q, r));
  p1 = await ask(`new password for ${username}: `);
  p2 = await ask('repeat: ');
  rl.close();
} else {
  // piped stdin (docker exec -i | printf): read everything, then split
  [p1, p2] = fs.readFileSync(0, 'utf8').split('\n');
}
if (!p1 || p1 !== p2) {
  console.error('empty or mismatched, aborted');
  process.exit(1);
}
if (p1.length < 6) {
  console.error('password must be at least 6 characters');
  process.exit(1);
}

const salt = crypto.randomBytes(16);
const users = (() => {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')).users || {}; } catch { return {}; }
})();
users[username] = { salt: salt.toString('hex'), hash: crypto.scryptSync(p1, salt, 64).toString('hex'), pv: ((users[username] || {}).pv || 0) + 1 };
fs.writeFileSync(FILE, JSON.stringify({ users }, null, 2) + '\n', { mode: 0o600 });
console.log(`ok: ${username} updated in users.json (gateway hot-reloads, no restart needed)`);
