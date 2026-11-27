#!/usr/bin/env node
// Envia os desenhos de exemplo pela API real do draw, como se fossem pessoas da plateia.
// Uso: node scripts/seed.mjs [URL do draw] [quantidade]
//   node scripts/seed.mjs                                  -> http://localhost:8080, 20 desenhos
//   node scripts/seed.mjs https://mosaico-draw-xxx.run.app 5
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const baseUrl = (process.argv[2] ?? 'http://localhost:8080').replace(/\/$/, '');
const count = Number(process.argv[3] ?? 20);
const samplesDir = fileURLToPath(new URL('./samples/', import.meta.url));
const samples = readdirSync(samplesDir)
  .filter((f) => f.endsWith('.svg'))
  .map((f) => ({
    name: f.replace(/\.svg$/, ''),
    svg: readFileSync(join(samplesDir, f), 'utf8'),
  }));

let ok = 0;
for (let i = 0; i < count; i++) {
  const sample = samples[i % samples.length];
  const clientId = `seed-${String(i).padStart(4, '0')}`;
  const res = await fetch(`${baseUrl}/api/drawings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-client-id': clientId },
    body: JSON.stringify({ svg: sample.svg, handle: `@teste.${sample.name}${i}`, clientId }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.ok) ok++;
  console.log(res.status, body.id ?? body.error);
}
console.log(`${ok}/${count} enviados para ${baseUrl}`);
