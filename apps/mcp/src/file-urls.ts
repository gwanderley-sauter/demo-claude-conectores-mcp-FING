import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { DrawingStore } from '@mosaico/shared';

/**
 * Links temporários servidos pelo próprio MCP (GET /files/<chave>?exp=…&sig=…).
 * Alternativa às signed URLs do GCS para quando a conta de serviço do Cloud Run não
 * pode assinar (sem serviceAccountTokenCreator, ex.: conta padrão do Compute).
 * A chave do HMAC deriva do segredo do conector, então não há variável nova.
 */
export interface FileUrlSigner {
  url(key: string, ttlSeconds: number): string;
  verify(key: string, exp: string | undefined, sig: string | undefined): boolean;
}

/** Só estes arquivos podem ser servidos: desenhos, ilustrações e mosaicos/cenas. */
export const SERVABLE_KEY =
  /^(desenhos|ilustracoes|mosaicos)\/(?:[a-z0-9._-]+\/)?[a-zA-Z0-9._-]+\.(png|svg)$/;

export function createFileUrlSigner(
  secret: string,
  publicUrl: string,
  nowMs: () => number = Date.now,
): FileUrlSigner {
  const key = createHash('sha256').update(`files:${secret}`).digest();
  const sign = (k: string, exp: number) =>
    createHmac('sha256', key).update(`${k}\n${exp}`).digest('base64url');
  const base = publicUrl.replace(/\/+$/, '');
  return {
    url(k, ttlSeconds) {
      const exp = Math.floor(nowMs() / 1000) + ttlSeconds;
      return `${base}/files/${k}?exp=${exp}&sig=${sign(k, exp)}`;
    },
    verify(k, exp, sig) {
      if (!SERVABLE_KEY.test(k) || k.includes('..') || !exp || !sig) return false;
      const expNum = Number(exp);
      if (!Number.isInteger(expNum) || expNum * 1000 < nowMs()) return false;
      const expected = Buffer.from(sign(k, expNum));
      const given = Buffer.from(sig);
      return given.length === expected.length && timingSafeEqual(given, expected);
    },
  };
}

/** O mesmo store, mas signedUrl gera links do próprio MCP. */
export function withSelfSignedUrls(store: DrawingStore, signer: FileUrlSigner): DrawingStore {
  return new Proxy(store, {
    get(target, prop, receiver) {
      if (prop === 'signedUrl') {
        return async (key: string, ttlSeconds: number) => signer.url(key, ttlSeconds);
      }
      const value: unknown = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
