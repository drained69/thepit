// The hero's living fog: slow ink (metaballs) drifting over a faint board, with two of your armies walking the grid
// and clearing a hole of vision around themselves. Pure canvas, no assets; pauses when off screen or in a background
// tab, and draws a single still frame when the visitor prefers reduced motion.

type Blob = { x: number; y: number; r: number; ax: number; ay: number; fx: number; fy: number; p: number };
type Walker = { from: [number, number]; to: [number, number]; t0: number };

const SCALE = 4; // field resolution: one sample per 4 CSS px, upscaled smoothly (the softness is the look)
const STEP_MS = 1700; // how long an army takes to move one cell
const INK = [17, 17, 17];

export function startHero(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const field = document.createElement("canvas");
  const fctx = field.getContext("2d")!;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

  let W = 0;
  let H = 0;
  let dpr = 1;
  let img: ImageData;
  let cell = 80;
  let cols = 0;
  let rows = 0;
  let ox = 0;
  let oy = 0;

  // Ink sits to the right on wide screens (the copy lives bottom-left) and everywhere on narrow ones.
  const blobs: Blob[] = Array.from({ length: 9 }, (_, i) => ({
    x: 0.56 + ((i * 0.37) % 0.42),
    y: 0.22 + ((i * 0.53) % 0.6),
    r: 0.085 + ((i * 0.07) % 0.07),
    ax: 0.05 + ((i * 0.031) % 0.06),
    ay: 0.04 + ((i * 0.047) % 0.06),
    fx: 0.00011 + ((i * 0.000037) % 0.00009),
    fy: 0.00009 + ((i * 0.000029) % 0.00011),
    p: i * 1.7,
  }));
  const walkers: Walker[] = [
    { from: [0, 0], to: [0, 0], t0: 0 },
    { from: [0, 0], to: [0, 0], t0: STEP_MS / 2 },
  ];

  function resize() {
    const rect = canvas.getBoundingClientRect();
    dpr = Math.min(devicePixelRatio || 1, 2);
    W = Math.max(1, Math.round(rect.width));
    H = Math.max(1, Math.round(rect.height));
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    field.width = Math.ceil(W / SCALE);
    field.height = Math.ceil(H / SCALE);
    img = fctx.createImageData(field.width, field.height);
    cell = Math.max(56, Math.min(110, Math.round(Math.min(W, H) / 6.5)));
    cols = Math.ceil(W / cell) + 1;
    rows = Math.ceil(H / cell) + 1;
    ox = (W % cell) / 2;
    oy = (H % cell) / 2;
    // Start the armies inside the ink.
    const c0 = Math.max(1, Math.floor(cols * (W > 760 ? 0.66 : 0.45)));
    const r0 = Math.max(1, Math.floor(rows * (W > 760 ? 0.45 : 0.25)));
    walkers[0].from = walkers[0].to = [c0, r0];
    walkers[1].from = walkers[1].to = [Math.min(cols - 2, c0 + 2), r0 + 1];
  }

  const minCol = () => (W > 760 ? Math.floor(cols * 0.5) : 0);
  const maxRow = () => (W > 760 ? rows - 3 : Math.max(2, Math.floor(rows * 0.42)));
  function nextCell([c, r]: [number, number]): [number, number] {
    const moves: [number, number][] = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    const ok = moves
      .map(([dc, dr]) => [c + dc, r + dr] as [number, number])
      .filter(([nc, nr]) => nc >= minCol() && nc <= cols - 2 && nr >= 1 && nr <= maxRow());
    return ok.length ? ok[Math.floor(Math.random() * ok.length)] : [c, r];
  }

  const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const center = ([c, r]: [number, number]) => [ox + c * cell + cell / 2, oy + r * cell + cell / 2];

  function walkerPos(w: Walker, t: number) {
    let k = (t - w.t0) / STEP_MS;
    if (k >= 1) {
      w.from = w.to;
      w.to = nextCell(w.to);
      w.t0 = t + 500; // a beat on each cell before moving again
      k = 0;
    }
    k = Math.max(0, Math.min(1, k));
    const [ax, ay] = center(w.from);
    const [bx, by] = center(w.to);
    const e = ease(k);
    return [ax + (bx - ax) * e, ay + (by - ay) * e];
  }

  function draw(t: number) {
    const fw = field.width;
    const fh = field.height;
    const wide = W > 760;
    const span = Math.max(W, H);

    // Blob centres and radii in field pixels.
    const bs = blobs.map((b) => {
      const x = (wide ? b.x : b.x - 0.25) * W + Math.sin(t * b.fx + b.p) * b.ax * W;
      const y = (wide ? b.y : 0.08 + b.y * 0.5) * H + Math.cos(t * b.fy + b.p * 1.3) * b.ay * H;
      const r = b.r * span * (wide ? 1 : 1.35);
      return [x / SCALE, y / SCALE, (r / SCALE) ** 2];
    });
    const units = walkers.map((w) => walkerPos(w, t));
    // Vision: a soft-edged disc around each army where the fog thins to nothing.
    const R = (cell * 1.25) / SCALE;
    const vis = units.map(([x, y]) => [x / SCALE, y / SCALE]);

    const d = img.data;
    for (let y = 0; y < fh; y++) {
      for (let x = 0; x < fw; x++) {
        let f = 0;
        for (let i = 0; i < bs.length; i++) {
          const dx = x - bs[i][0];
          const dy = y - bs[i][1];
          f += bs[i][2] / (dx * dx + dy * dy + 1);
        }
        let v = 1;
        for (let i = 0; i < vis.length; i++) {
          const dx = x - vis[i][0];
          const dy = y - vis[i][1];
          const k = (Math.sqrt(dx * dx + dy * dy) - R * 0.5) / (R * 0.5);
          if (k < 1) v *= k <= 0 ? 0 : k * k * (3 - 2 * k);
        }
        // Soft threshold: a defined edge, feathered like ink bleeding into paper. Vision fades the result, so a
        // hole's edge is equally soft however dense the fog around it.
        const a = (f <= 0.7 ? 0 : f >= 1.3 ? 1 : (f - 0.7) / 0.6) * v;
        const o = (y * fw + x) * 4;
        d[o] = INK[0];
        d[o + 1] = INK[1];
        d[o + 2] = INK[2];
        d[o + 3] = a * a * (3 - 2 * a) * 255;
      }
    }
    fctx.putImageData(img, 0, 0);

    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx!.clearRect(0, 0, W, H);

    // The board under everything: a faint grid on the paper.
    ctx!.globalCompositeOperation = "source-over";
    ctx!.strokeStyle = "rgba(17,17,17,.07)";
    ctx!.lineWidth = 1;
    gridPath();
    ctx!.stroke();

    ctx!.imageSmoothingEnabled = true;
    ctx!.imageSmoothingQuality = "high";
    ctx!.drawImage(field, 0, 0, W, H);

    // The same grid, visible inside the fog only.
    ctx!.globalCompositeOperation = "source-atop";
    ctx!.strokeStyle = "rgba(255,255,255,.07)";
    gridPath();
    ctx!.stroke();
    ctx!.globalCompositeOperation = "source-over";

    // Your armies: green squares with a dashed vision ring.
    units.forEach(([x, y], i) => {
      ctx!.save();
      ctx!.setLineDash([3, 5]);
      ctx!.strokeStyle = "rgba(28,199,68,.45)";
      ctx!.beginPath();
      ctx!.arc(x, y, cell * 1.05, 0, Math.PI * 2);
      ctx!.stroke();
      ctx!.restore();
      const s = Math.max(14, cell * 0.22);
      ctx!.shadowColor = "rgba(28,199,68,.55)";
      ctx!.shadowBlur = 18;
      ctx!.fillStyle = "#1cc744";
      ctx!.fillRect(x - s / 2, y - s / 2, s, s);
      ctx!.shadowBlur = 0;
      ctx!.fillStyle = "#111";
      ctx!.font = `600 ${Math.round(s * 0.62)}px "Geist Mono", ui-monospace, monospace`;
      ctx!.textAlign = "center";
      ctx!.textBaseline = "middle";
      ctx!.fillText(i ? "B" : "A", x, y + 1);
    });
  }

  function gridPath() {
    ctx!.beginPath();
    for (let c = 0; c <= cols; c++) {
      const x = Math.round(ox + c * cell) + 0.5;
      ctx!.moveTo(x, 0);
      ctx!.lineTo(x, H);
    }
    for (let r = 0; r <= rows; r++) {
      const y = Math.round(oy + r * cell) + 0.5;
      ctx!.moveTo(0, y);
      ctx!.lineTo(W, y);
    }
  }

  let raf = 0;
  let visible = true;
  const loop = (t: number) => {
    draw(t);
    raf = visible && !document.hidden ? requestAnimationFrame(loop) : 0;
  };
  const kick = () => {
    if (!reduced && !raf && visible && !document.hidden) raf = requestAnimationFrame(loop);
  };

  resize();
  draw(performance.now());
  new ResizeObserver(() => {
    resize();
    draw(performance.now());
  }).observe(canvas);
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    kick();
  }).observe(canvas);
  document.addEventListener("visibilitychange", kick);
  kick();
}
