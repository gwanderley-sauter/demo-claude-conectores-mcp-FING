// Ilustra pelo Claude todos os desenhos que ainda não têm resultado em ilustracoes/.
// Usa o mesmo store dos serviços (STORAGE/BUCKET/DATA_DIR) e o código já buildado.
//
//   npm run build
//   ANTHROPIC_API_KEY=... node scripts/illustrate.mjs            # .data/ local
//   STORAGE=gcs BUCKET=... ANTHROPIC_API_KEY=... node scripts/illustrate.mjs
//
// Chave de usuário (sk-ant-usr-…) sem workspace fixo: defina também ANTHROPIC_WORKSPACE_ID.
// Variáveis opcionais: ILLUSTRATION_MODEL, ILLUSTRATION_EFFORT, ILLUSTRATION_CONCURRENCY.
import { createStoreFromEnv, readIllustrationIndex } from '@mosaico/shared';
import {
  claudeIllustrate,
  createAnthropicClient,
  DEFAULT_ILLUSTRATION_MODEL,
  Illustrator,
} from '../apps/draw/dist/illustrator.js';

if (!process.env.ANTHROPIC_API_KEY) {
  console.error('Defina ANTHROPIC_API_KEY.');
  process.exit(1);
}

const store = createStoreFromEnv();
const model = process.env.ILLUSTRATION_MODEL ?? DEFAULT_ILLUSTRATION_MODEL;
const illustrator = new Illustrator(
  store,
  claudeIllustrate(createAnthropicClient(), {
    model,
    effort: process.env.ILLUSTRATION_EFFORT ?? 'medium',
  }),
  { concurrency: Number(process.env.ILLUSTRATION_CONCURRENCY ?? 6), model, staleAfterMs: 0 },
);

const started = Date.now();
const count = await illustrator.sweep();
console.log(`${count} desenho(s) para ilustrar com ${model}...`);
await illustrator.idle();

const index = await readIllustrationIndex(store);
const byStatus = {};
for (const info of index.values()) byStatus[info.status] = (byStatus[info.status] ?? 0) + 1;
console.log(`Pronto em ${Math.round((Date.now() - started) / 1000)} s.`, byStatus);
for (const [id, info] of index) {
  if (info.status !== 'done') console.log(`  ${info.status}: ${id} (${info.reason ?? ''})`);
}
