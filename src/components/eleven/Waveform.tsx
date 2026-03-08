import { useEffect, useRef, type HTMLAttributes } from 'react';

export type ElevenWaveformProps = HTMLAttributes<HTMLDivElement> & {
  data?: number[];
  barWidth?: number;
  barGap?: number;
  barRadius?: number;
  barColor?: string;
  height?: number;
};

// Adapted from ElevenLabs UI waveform registry component.
export function ElevenWaveform({
  data = [],
  barWidth = 3,
  barGap = 2,
  barRadius = 2,
  barColor = 'var(--text)',
  height = 32,
  className,
  ...props
}: ElevenWaveformProps): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const resolveColor = (): string => {
      if (!barColor.startsWith('var(')) return barColor;
      const varName = barColor.replace('var(', '').replace(')', '').trim();
      const resolved = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
      return resolved || '#888';
    };

    const render = (): void => {
      const rect = container.getBoundingClientRect();
      if (!rect.width || !rect.height) return;

      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.floor(rect.width * dpr);
      canvas.height = Math.floor(rect.height * dpr);
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);

      const bars = Math.max(1, Math.floor(rect.width / (barWidth + barGap)));
      const centerY = rect.height / 2;
      const fill = resolveColor();

      for (let i = 0; i < bars; i += 1) {
        const idx = data.length ? Math.floor((i / bars) * data.length) : 0;
        const sample = data[idx] ?? 0;
        const normalized = Math.min(1, Math.max(0, sample));
        const dynamicHeight = Math.max(3, normalized * (rect.height * 0.9));
        const x = i * (barWidth + barGap);
        const y = centerY - dynamicHeight / 2;

        ctx.fillStyle = fill;
        ctx.globalAlpha = 0.2 + normalized * 0.8;
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, dynamicHeight, barRadius);
        ctx.fill();
      }

      ctx.globalAlpha = 1;
    };

    const observer = new ResizeObserver(() => render());
    observer.observe(container);
    const themeObserver = new MutationObserver(() => render());
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });
    render();

    return () => {
      observer.disconnect();
      themeObserver.disconnect();
    };
  }, [data, barColor, barGap, barRadius, barWidth]);

  return (
    <div ref={containerRef} className={className} style={{ height: `${height}px` }} {...props}>
      <canvas ref={canvasRef} className="eleven-waveform-canvas" />
    </div>
  );
}
