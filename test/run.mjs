import fs from 'node:fs';
import worker from '../src/worker.ts';

const ics = fs.readFileSync(new URL('./sample.ics', import.meta.url), 'utf8');
globalThis.fetch = async () => new Response(ics, { status: 200 });
// "now" = Mon 30 Nov 2026 14:57 Singapore time
const fixed = Date.UTC(2026, 10, 30, 6, 57);
Date.now = () => fixed;

const env = { KEY: 'k', ICS_URL: 'http://x/cal.ics', KID1: 'Alex,A', KID2: 'Sam,S' };

const bad = await worker.fetch(new Request('https://w.test/?key=wrong'), env);
console.log('wrong key ->', bad.status);

const res = await worker.fetch(new Request('https://w.test/?key=k'), env);
const html = await res.text();
fs.writeFileSync(process.argv[2] || new URL('./out.html', import.meta.url), html);
console.log('ok ->', res.status, html.length, 'bytes');
// crude content assertions
const notes = [...html.matchAll(/<div class="n">([^<]*)<\/div>/g)].map((m) => m[1]);
console.log(notes);
