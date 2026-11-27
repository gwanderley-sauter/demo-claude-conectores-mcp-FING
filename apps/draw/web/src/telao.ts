import QRCode from 'qrcode';

// ?url= permite apontar o QR para um domínio curto em vez da origem atual.
const appUrl = new URLSearchParams(location.search).get('url') ?? `${location.origin}/`;
const POLL_MS = 2000;

const qr = document.getElementById('qr')!;
const count = document.getElementById('count')!;
const countLabel = document.getElementById('count-label')!;
const participants = document.getElementById('participants')!;
document.getElementById('url')!.textContent = appUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');

QRCode.toString(appUrl, { type: 'svg', margin: 1, color: { dark: '#1e1b2e', light: '#ffffff' } })
  .then((svg) => {
    qr.innerHTML = svg;
  })
  .catch(() => {
    qr.textContent = appUrl;
  });

let shown = 0;

async function poll() {
  try {
    const res = await fetch('/api/stats', { cache: 'no-store' });
    if (res.ok) {
      const stats = (await res.json()) as { drawings: number; participants: number };
      if (stats.drawings !== shown) {
        shown = stats.drawings;
        count.textContent = String(shown);
        count.classList.remove('bump');
        void count.offsetWidth; // reinicia a animação
        count.classList.add('bump');
      }
      countLabel.textContent = shown === 1 ? 'desenho recebido' : 'desenhos recebidos';
      participants.textContent =
        stats.participants === 1
          ? '1 pessoa desenhando'
          : `${stats.participants} pessoas desenhando`;
    }
  } catch {
    /* rede instável: tenta no próximo ciclo */
  } finally {
    window.setTimeout(poll, POLL_MS);
  }
}

void poll();
