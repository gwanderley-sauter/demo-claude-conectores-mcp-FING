import { Canvas, PatternBrush, PencilBrush, SprayBrush, type FabricObject } from 'fabric';
import { compactSvg } from './svg-compact';

/** Área lógica fixa: todo SVG sai 1000×1000, qualquer que seja a tela do celular. */
export const LOGICAL_SIZE = 1000;
const BACKGROUND = '#ffffff';

export type BrushKind = 'pencil' | 'spray' | 'pattern' | 'eraser';
export type SizeKind = 's' | 'm' | 'l';

const WIDTHS: Record<SizeKind, number> = { s: 8, m: 20, l: 48 };

export class DrawingBoard {
  readonly canvas: Canvas;
  private readonly history: FabricObject[] = [];
  private brush: BrushKind = 'pencil';
  private color = '#1e1b2e';
  private size: SizeKind = 'm';

  constructor(
    element: HTMLCanvasElement,
    private readonly container: HTMLElement,
    private readonly onChange: () => void,
  ) {
    this.canvas = new Canvas(element, {
      isDrawingMode: true,
      backgroundColor: BACKGROUND,
      selection: false,
      allowTouchScrolling: false,
    });
    this.canvas.on('path:created', ({ path }) => {
      path.set({ selectable: false, evented: false });
      // Traço do PatternBrush sem altura ou largura (toque, reta perfeita) exporta o
      // <pattern> com Infinity no SVG e some no PNG: nesse caso vira cor sólida.
      if (this.brush === 'pattern' && (path.width < 1 || path.height < 1)) {
        path.set({ stroke: this.color });
      }
      this.history.push(path);
      this.onChange();
    });
    new ResizeObserver(() => this.fit()).observe(container);
    this.fit();
    this.applyBrush();
  }

  get strokes() {
    return this.history.length;
  }

  setBrush(kind: BrushKind) {
    this.brush = kind;
    this.applyBrush();
  }

  setColor(color: string) {
    this.color = color;
    if (this.brush === 'eraser') this.brush = 'pencil';
    this.applyBrush();
  }

  setSize(size: SizeKind) {
    this.size = size;
    this.applyBrush();
  }

  get currentBrush() {
    return this.brush;
  }

  undo() {
    const last = this.history.pop();
    if (last) {
      this.canvas.remove(last);
      this.canvas.requestRenderAll();
      this.onChange();
    }
  }

  setEnabled(enabled: boolean) {
    this.canvas.isDrawingMode = enabled;
  }

  clear() {
    for (const obj of this.history.splice(0)) this.canvas.remove(obj);
    this.canvas.requestRenderAll();
    this.onChange();
  }

  toSVG(): string {
    return compactSvg(
      this.canvas.toSVG({
        width: String(LOGICAL_SIZE),
        height: String(LOGICAL_SIZE),
        viewBox: { x: 0, y: 0, width: LOGICAL_SIZE, height: LOGICAL_SIZE },
      }),
    );
  }

  /** Ajusta o canvas ao espaço disponível mantendo as coordenadas lógicas 1000×1000. */
  private fit() {
    const size = Math.floor(this.container.clientWidth);
    if (!size) return;
    this.canvas.setDimensions({ width: size, height: size });
    this.canvas.setZoom(size / LOGICAL_SIZE);
    this.canvas.requestRenderAll();
  }

  private applyBrush() {
    const width = WIDTHS[this.size];
    switch (this.brush) {
      case 'pencil': {
        const brush = new PencilBrush(this.canvas);
        brush.color = this.color;
        brush.width = width;
        brush.decimate = 2;
        this.canvas.freeDrawingBrush = brush;
        break;
      }
      case 'spray': {
        const brush = new SprayBrush(this.canvas);
        brush.color = this.color;
        brush.width = width * 3;
        brush.density = 10;
        brush.dotWidth = Math.max(2, width / 6);
        brush.dotWidthVariance = 2;
        brush.optimizeOverlapping = true;
        this.canvas.freeDrawingBrush = brush;
        break;
      }
      case 'pattern': {
        const brush = new PatternBrush(this.canvas);
        brush.color = this.color;
        brush.width = width * 1.5;
        this.canvas.freeDrawingBrush = brush;
        break;
      }
      case 'eraser': {
        // Fabric não traz borracha no core: um lápis na cor do fundo resolve,
        // porque o fundo é sempre branco.
        const brush = new PencilBrush(this.canvas);
        brush.color = BACKGROUND;
        brush.width = width * 2;
        this.canvas.freeDrawingBrush = brush;
        break;
      }
    }
  }
}
