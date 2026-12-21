/**
 * Download PNG of a chart (DA4.21, #355): the chart's own SVG, with the
 * computed colours and fonts copied inline (the theme styles it through CSS
 * classes a standalone SVG does not carry), drawn on a canvas with the card's
 * background. Built in the browser; nothing is sent to the server.
 */

const STYLE_PROPS = [
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'opacity',
  'font-family',
  'font-size',
  'font-weight',
  'text-anchor',
  'dominant-baseline',
  'visibility',
  'display',
] as const;

/** A standalone copy of the SVG with its computed styles inline. */
export function inlineSvg(svg: SVGSVGElement, background: string): { markup: string; width: number; height: number } {
  const rect = svg.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width || Number(svg.getAttribute('width')) || 600));
  const height = Math.max(1, Math.round(rect.height || Number(svg.getAttribute('height')) || 350));
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const source = [svg, ...Array.from(svg.querySelectorAll('*'))];
  const target = [clone, ...Array.from(clone.querySelectorAll('*'))];
  source.forEach((el, i) => {
    const computed = window.getComputedStyle(el);
    const out = target[i] as SVGElement | undefined;
    if (!out) return;
    const style = STYLE_PROPS.map((p) => {
      const v = computed.getPropertyValue(p);
      return v ? `${p}:${v}` : '';
    })
      .filter(Boolean)
      .join(';');
    if (style) out.setAttribute('style', style);
  });
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('width', '100%');
  bg.setAttribute('height', '100%');
  bg.setAttribute('fill', background);
  clone.insertBefore(bg, clone.firstChild);
  return { markup: new XMLSerializer().serializeToString(clone), width, height };
}

export interface PngOptions {
  /** Card background behind the chart. */
  background: string;
  /** Drawn above the chart (the legend and title are HTML, not part of the SVG). */
  title?: string;
  textColor?: string;
  fontFamily?: string;
  scale?: number;
}

const TITLE_HEIGHT = 36;

/** The chart drawn as a PNG blob at twice its size on screen, with its title above it. */
export function svgToPngBlob(svg: SVGSVGElement, options: PngOptions): Promise<Blob> {
  const scale = options.scale ?? 2;
  const { markup, width, height } = inlineSvg(svg, options.background);
  const top = options.title ? TITLE_HEIGHT : 0;
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = width * scale;
      canvas.height = (height + top) * scale;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas is not available'));
        return;
      }
      ctx.scale(scale, scale);
      ctx.fillStyle = options.background;
      ctx.fillRect(0, 0, width, height + top);
      if (options.title) {
        ctx.fillStyle = options.textColor ?? 'black';
        ctx.font = `600 15px ${options.fontFamily ?? 'sans-serif'}`;
        ctx.textBaseline = 'middle';
        ctx.fillText(options.title, 12, top / 2, width - 24);
      }
      ctx.drawImage(img, 0, top, width, height);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The chart could not be drawn'))), 'image/png');
    };
    img.onerror = () => reject(new Error('The chart could not be drawn'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  });
}
