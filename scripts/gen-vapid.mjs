#!/usr/bin/env node
// Generate gateway/vapid.json — the ES256 signing key for RFC 8292 web push (VAPID).
// Zero-dependency (node:crypto only). Run once on the gateway host:
//   node scripts/gen-vapid.mjs            # writes gateway/vapid.json (chmod 600)
//   node scripts/gen-vapid.mjs --stdout   # print instead of writing
// The file is gitignored; without it the push-notification feature stays disabled
// (the rest of the app is unaffected).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const b64u = (b) => Buffer.from(b).toString('base64url');
const ecdh = crypto.createECDH('prime256v1');
ecdh.generateKeys();
const pub = ecdh.getPublicKey(); // 65 bytes uncompressed: 0x04 || X || Y
const vapid = {
  publicKey: b64u(pub), // the applicationServerKey the browser subscribes with
  sub: 'mailto:you@example.com', // contact URL per RFC 8292 — change to yours
  privateKey: { kty: 'EC', crv: 'P-256', x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), d: b64u(ecdh.getPrivateKey()) },
};
const out = process.argv.includes('--stdout')
  ? null
  : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'gateway', 'vapid.json');
if (out) {
  fs.writeFileSync(out, JSON.stringify(vapid, null, 1) + '\n', { mode: 0o600 });
  console.log(`written: ${out} (600)`);
} else {
  console.log(JSON.stringify(vapid, null, 1));
}
