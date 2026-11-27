import { DrawingBoard, type BrushKind, type SizeKind } from './drawing';

const COLORS = [
  '#1e1b2e',
  '#e11d48',
  '#f97316',
  '#facc15',
  '#22c55e',
  '#0ea5e9',
  '#6911df',
  '#ec4899',
  '#92400e',
  '#94a3b8',
];
const STORAGE_KEYS = { clientId: 'mosaico.clientId', handle: 'mosaico.handle' };
/** Mesmo limite da API (2 MB). */
const MAX_SVG_BYTES = 2 * 1024 * 1024;

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

type Screen = 'welcome' | 'draw' | 'done';
const showScreen = (name: Screen) => {
  document.querySelectorAll<HTMLElement>('[data-screen]').forEach((el) => {
    el.hidden = el.dataset.screen !== name;
  });
};

// Celular: o dedo desenha em vez de rolar ou dar zoom.
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });
// Só no quadro: fora dele a página ainda rola, para o botão de envio nunca ficar inalcançável.
$('#board').addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });

const storage = {
  get: (key: string) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set: (key: string, value: string) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* modo privado: segue sem persistir */
    }
  },
};

function clientId(): string {
  let id = storage.get(STORAGE_KEYS.clientId);
  if (!id) {
    // crypto.randomUUID só existe em contexto seguro; getRandomValues funciona também em http na LAN.
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    storage.set(STORAGE_KEYS.clientId, id);
  }
  return id;
}

const formatTime = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.max(0, seconds % 60)).padStart(2, '0')}`;

let timerSeconds = 150;
let board: DrawingBoard | undefined;
let countdown: number | undefined;
let sending = false;

async function loadConfig() {
  try {
    const res = await fetch('/api/config');
    if (res.ok) timerSeconds = ((await res.json()) as { timerSeconds: number }).timerSeconds;
  } catch {
    /* usa o padrão */
  }
  document.querySelectorAll('[data-timer-label]').forEach((el) => {
    el.textContent = formatTime(timerSeconds);
  });
}

function setupTools(b: DrawingBoard) {
  const colors = $('#colors');
  COLORS.forEach((color, i) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `swatch${i === 0 ? ' active' : ''}`;
    button.style.setProperty('--swatch', color);
    button.setAttribute('aria-label', `Cor ${color}`);
    button.addEventListener('click', () => {
      b.setColor(color);
      markActive(colors, button);
      syncBrushButtons();
    });
    colors.append(button);
  });

  const brushes = $('#brushes');
  const syncBrushButtons = () => {
    brushes.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.brush === b.currentBrush);
    });
  };
  brushes.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      b.setBrush(btn.dataset.brush as BrushKind);
      syncBrushButtons();
    });
  });

  const sizes = $('#sizes');
  sizes.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      b.setSize(btn.dataset.size as SizeKind);
      markActive(sizes, btn);
    });
  });

  $('#undo').addEventListener('click', () => b.undo());
}

function markActive(group: HTMLElement, active: HTMLElement) {
  group.querySelectorAll('button').forEach((btn) => btn.classList.toggle('active', btn === active));
}

function startDrawing() {
  const handle = $<HTMLInputElement>('#handle').value.trim();
  storage.set(STORAGE_KEYS.handle, handle);
  $('#who').textContent = handle ? (handle.startsWith('@') ? handle : `@${handle}`) : 'anônimo';
  $('#error').hidden = true;
  showScreen('draw');

  if (!board) {
    board = new DrawingBoard($<HTMLCanvasElement>('#canvas'), $('#board'), () => {
      $<HTMLButtonElement>('#undo').disabled = !board || board.strokes === 0;
    });
    setupTools(board);
  } else {
    board.clear();
  }
  board.setEnabled(true);
  startCountdown();
}

function startCountdown() {
  let remaining = timerSeconds;
  const timer = $('#timer');
  const tick = () => {
    timer.textContent = formatTime(remaining);
    timer.classList.toggle('urgent', remaining <= 15);
    if (remaining <= 0) {
      window.clearInterval(countdown);
      void timeUp();
    }
    remaining -= 1;
  };
  window.clearInterval(countdown);
  tick();
  countdown = window.setInterval(tick, 1000);
}

async function timeUp() {
  if (!board) return;
  board.setEnabled(false);
  if (board.strokes > 0) {
    await submit();
  } else {
    finish('O tempo acabou', 'Não deu tempo de desenhar? Tente de novo.', '⏰');
  }
}

async function submit() {
  if (!board || sending) return;
  if (board.strokes === 0) {
    showError('Desenhe alguma coisa antes de enviar.');
    return;
  }
  const svg = board.toSVG();
  if (new Blob([svg]).size > MAX_SVG_BYTES) {
    showError('Desenho pesado demais. Desfaça alguns traços de spray e envie de novo.');
    board.setEnabled(true);
    return;
  }
  sending = true;
  const button = $<HTMLButtonElement>('#submit');
  button.disabled = true;
  button.textContent = 'Enviando…';
  $('#error').hidden = true;

  try {
    const res = await fetch('/api/drawings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-client-id': clientId() },
      body: JSON.stringify({
        svg,
        handle: storage.get(STORAGE_KEYS.handle) ?? '',
        clientId: clientId(),
      }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? `Falha no envio (${res.status}).`);
    }
    window.clearInterval(countdown);
    board.setEnabled(false);
    finish('Desenho enviado!', 'Agora é com o Claude. Olhe para o telão.', '🎉');
  } catch (err) {
    board.setEnabled(true);
    showError(
      err instanceof TypeError
        ? 'Sem conexão. Confira a internet e toque em enviar de novo.'
        : (err as Error).message,
    );
  } finally {
    sending = false;
    button.disabled = false;
    button.textContent = 'Enviar desenho';
  }
}

function showError(message: string) {
  const el = $('#error');
  el.textContent = message;
  el.hidden = false;
}

function finish(title: string, text: string, emoji: string) {
  $('#done-title').textContent = title;
  $('#done-text').textContent = text;
  $('.big-emoji').textContent = emoji;
  showScreen('done');
}

$<HTMLInputElement>('#handle').value = storage.get(STORAGE_KEYS.handle) ?? '';
$('#start').addEventListener('click', startDrawing);
$('#submit').addEventListener('click', () => void submit());
$('#again').addEventListener('click', () => showScreen('welcome'));
void loadConfig();
