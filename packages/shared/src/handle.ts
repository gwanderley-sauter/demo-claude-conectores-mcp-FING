export const ANONYMOUS_HANDLE = 'anonimo';
export const MAX_HANDLE_LENGTH = 30;
export const MAX_ORIGINAL_HANDLE_LENGTH = 100;

/**
 * Normaliza o @ autodeclarado: sem acentos, minúsculas, apenas [a-z0-9._],
 * até 30 caracteres. Vazio (ou só símbolos) vira "anonimo".
 */
export function normalizeHandle(raw: string | null | undefined): string {
  const normalized = (raw ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9._]/g, '')
    .replace(/^[._]+/, '')
    .slice(0, MAX_HANDLE_LENGTH)
    .replace(/[._]+$/, '');
  return normalized || ANONYMOUS_HANDLE;
}

/** Versão do @ original guardada em metadata: sem quebras de linha e com tamanho limitado. */
export function cleanOriginalHandle(raw: string | null | undefined): string {
  return (raw ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim()
    .slice(0, MAX_ORIGINAL_HANDLE_LENGTH);
}
