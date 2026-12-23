// The two meshes are schematic. Heatmap cells and changes in intensity use measured RMS.
const TAU = 2 * Math.PI;
const cyan = '98,224,249',
  green = '94,240,160',
  gold = '254,192,103';
const tint = (rgb, amount) => 'rgba(' + rgb + ',' + amount + ')';

function surface(canvas) {
  const ctx = canvas.getContext('2d');
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.round(scale * w),
    height = Math.round(scale * h);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}
function glow(c, x, y, size, color, power) {
  const gradient = c.createRadialGradient(x, y, 0, x, y, size);
  gradient.addColorStop(0, tint(color, power));
  gradient.addColorStop(0.52, tint(color, power * 0.39));
  gradient.addColorStop(1, tint(color, 0));
  c.fillStyle = gradient;
  c.fillRect(x - size, y - size, 2 * size, 2 * size);
}
function normalize(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const low = sorted[Math.floor(values.length * 0.04)],
    high = sorted[Math.floor(values.length * 0.96)];
  return values.map((v) => Math.min(1, Math.max(0, (v - low) / (high - low || 1))));
}

function globe(c, x, y, r, color, t, signal, pulse) {
  const density = r < 60 ? 32 : 53;
  const turn = t * 0.21,
    tilt = 0.35 * Math.sin(t * 0.3) + 0.49;
  const sin = Math.sin,
    cos = Math.cos;
  c.save();
  c.translate(x, y);
  c.rotate(0.12 * sin(t * 0.22));
  glow(c, 0, 0, r * 1.95, color, 0.12 + 0.1 * pulse);
  glow(c, 0, 0, r * 0.9, color, 0.07 + 0.08 * pulse);
  c.globalCompositeOperation = 'lighter';
  const columns = density * 2;
  const earlier = [];
  for (let j = 1; j < density; j++) {
    const v = (Math.PI * j) / density;
    let last;
    for (let i = 0; i <= columns; i++) {
      const u = (TAU * i) / columns;
      const twist = 0.15 * sin(4 * v + t * 0.41) + 0.08 * cos(3 * u + 4 * v);
      const a = u + turn + twist;
      const ripple =
        sin(3 * u + 2 * v + t * 0.45) * sin(v) * 0.08 +
        0.063 * cos(v * 6 - 3 * u + t * 0.26) * sin(v);
      const R = r * (1 + ripple + pulse * 0.05);
      const k = v + 0.073 * sin(3 * u + 5 * v + t * 0.5) * sin(v);
      const xx = cos(a) * sin(k),
        yy = cos(k),
        zz = sin(a) * sin(k);
      const depth = zz * cos(tilt) - yy * sin(tilt);
      const px = R * xx,
        py = R * (yy * cos(tilt) + zz * sin(tilt));
      const bright = (depth + 1) / 2;
      const value = signal.length ? signal[(j * columns + i) % signal.length] : 0.4;
      const alpha = 0.09 + 0.4 * bright * bright + 0.3 * value + 0.18 * pulse;
      const size = (0.5 + bright * 0.82 + value * 0.5) * (r < 58 ? 0.69 : 1);
      c.fillStyle = tint(color, alpha);
      c.fillRect(px - size * 0.5, py - size * 0.5, size, size);
      if ((last && j % 3 === 0) || (earlier[i] && i % 9 === 0)) {
        c.beginPath();
        c.moveTo(px, py);
        if (last && j % 3 === 0) c.lineTo(last[0], last[1]);
        if (earlier[i] && i % 9 === 0) {
          c.moveTo(px, py);
          c.lineTo(earlier[i][0], earlier[i][1]);
        }
        c.lineWidth = 0.52;
        c.strokeStyle = tint(color, 0.06 + 0.23 * bright);
        c.stroke();
      }
      if ((i * 17 + j * 31) % 187 === 0 && bright > 0.46) {
        glow(c, px, py, 6, color, 0.32);
        c.fillStyle = tint(color, 0.98);
        c.fillRect(px - 1, py - 1, 2, 2);
      }
      last = [px, py];
      earlier[i] = last;
    }
  }
  c.restore();
}

function threads(c, left, right, y, height, color, progress, t, direction) {
  const w = right - left;
  c.save();
  c.globalCompositeOperation = 'lighter';
  for (let j = 0; j < 25; j++) {
    const seed = j * 0.77;
    const q = j / 24 - 0.5;
    const position = (u) => {
      const v = direction > 0 ? u : 1 - u;
      const sy = Math.sin(seed * 3 + t * 0.17) * 0.11;
      const envelope = Math.sin(v * Math.PI);
      const off =
        q * (0.29 + 0.57 * (1 - v)) +
        envelope * (Math.sin(v * 5 + seed * 0.25 + t * 0.7) * 0.18 + sy * 0.6);
      return y + off * height;
    };
    c.beginPath();
    for (let n = 0; n <= 44; n++) {
      const u = n / 44;
      c.lineTo(left + u * w, position(u));
    }
    c.lineWidth = j % 5 === 0 ? 0.95 : 0.65;
    c.strokeStyle = tint(color, (j % 3 === 0 ? 0.29 : 0.125) + progress * 0.25);
    c.stroke();
    for (let n = 0; n < 4; n++) {
      const u = (0.013 * (j * j + 61 * n) + 0.294 * n + t * 0.092 * (1 + (j % 3) / 8)) % 1;
      const cx = left + u * w,
        cy = position(u);
      const radius = (j % 7 === 0 ? 1.75 : 0.82) * (1 + progress * 0.28);
      if (radius > 1.5) glow(c, cx, cy, 6, color, 0.36);
      c.fillStyle = tint(color, 0.62 + 0.15 * progress);
      c.beginPath();
      c.arc(cx, cy, radius, 0, TAU);
      c.fill();
    }
  }
  c.restore();
}

export function createField(canvas, rows = 6) {
  let pause = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let t = 0,
    last = 0,
    source = [],
    reader = [],
    left = -5000,
    right = -5000;
  let mode = 'idle';
  function render(now) {
    const { ctx: c, w, h } = surface(canvas);
    if (!w || !h) return;
    const small = w < 700;
    const cx = w * 0.5,
      cy = h * 0.465,
      r = Math.min(h * 0.267, w * 0.134);
    const xa = w * (small ? 0.19 : 0.2),
      xb = w - xa;
    const heatW = Math.min(w * 0.165, 184);
    const pitch = heatW / 64;
    const halfHeight =
      rows === 6 ? 3 * Math.max(3, Math.min(9, heatW / 19)) : Math.min(38, h * 0.155);
    const cellH = (halfHeight * 2) / rows;
    const la = mode === 'encode' ? 1 : Math.max(0, 1 - (now - left) / 890);
    const lb = mode === 'read' ? 1 : Math.max(0, 1 - (now - right) / 640);
    for (let i = 10; i < w; i += 22)
      for (let j = 10; j < h; j += 22) {
        c.fillStyle = 'rgba(157,192,220,.115)';
        c.fillRect(i, j, 1, 1);
      }
    glow(c, xa, cy, r * 2.85, cyan, 0.055);
    glow(c, xb, cy, r * 2.85, green, 0.055);
    const margin = small ? 6 : 15;
    threads(c, xa + 0.64 * r, cx - heatW / 2 - margin, cy, r * 1.48, cyan, la, t, 1);
    threads(c, cx + heatW / 2 + margin, xb - 0.64 * r, cy, r * 1.48, green, lb, t, -1);
    globe(c, xa, cy, r, cyan, t, source, la);
    globe(c, xb, cy, r, green, -t + 16, reader, lb);
    glow(c, cx, cy, heatW * 0.93, gold, source.length ? 0.081 : 0.025);
    const top = cy - halfHeight,
      start = cx - heatW / 2;
    const gap = pitch < 1.7 ? 0.2 : 0.72;
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < 64; i++) {
        const v = source[j * 64 + i] ?? 0;
        c.fillStyle = tint(
          gold,
          source.length ? 0.13 + 0.8 * Math.pow(v, rows === 6 ? 1.7 : 1.1) : 0.095,
        );
        c.fillRect(
          start + i * pitch,
          top + j * cellH,
          pitch - gap,
          cellH - Math.min(1.25, cellH * 0.26),
        );
      }
    for (const dx of [-1, 1])
      for (const dy of [-1, 1]) {
        const x = cx + dx * (heatW / 2 + margin * 0.55),
          y = cy + dy * (halfHeight + margin * 0.68);
        c.strokeStyle = tint(gold, 0.7);
        c.beginPath();
        c.moveTo(x - dx * 7, y);
        c.lineTo(x, y);
        c.lineTo(x, y - dy * 7);
        c.stroke();
      }
  }
  function animate(now) {
    if (!pause && now - last > 40 && !document.hidden) {
      t += Math.min((now - last) / 1000, 0.08);
      render(now);
      last = now;
    }
    requestAnimationFrame(animate);
  }
  new ResizeObserver(() => render(performance.now())).observe(canvas);
  requestAnimationFrame(animate);
  return {
    paused: () => pause,
    toggle() {
      pause = !pause;
      render(performance.now());
      return pause;
    },
    update(event, data) {
      mode = event;
      if (event === 'encode') {
        left = performance.now();
        source = [];
        reader = [];
      }
      if (event === 'bridge') {
        if (rows === 6) {
          const avg = data[0].map(
            (_, i) => data.reduce((sum, row) => sum + row[i], 0) / data.length,
          );
          source = normalize(
            data.flatMap((row) => row.map((val, i) => Math.abs(val - avg[i]) / (avg[i] || 1))),
          );
        } else {
          // Each document layer has its own scale. Compare channels within a layer.
          source = data.flatMap(normalize);
        }
        left = performance.now();
      }
      if (event === 'read' || event === 'seal') {
        right = performance.now();
        if (data) reader = normalize(data.flat());
      }
      if (event === 'reset') {
        source = [];
        reader = [];
      }
      if (pause) render(performance.now());
    },
  };
}

export function plotMap(canvas, order, path) {
  const { ctx: c, w, h } = surface(canvas);
  const r = Math.max(12, Math.min(17, w * 0.074));
  const rx = Math.min(w * 0.5 - r - 7, h * 0.67),
    ry = h * 0.5 - r - 8;
  const coords = Object.fromEntries(
    [...'ABCDEF'].map((name, i) => {
      const a = (i * Math.PI) / 3 - Math.PI / 2;
      return [name, [w / 2 + rx * Math.cos(a), h / 2 + ry * Math.sin(a)]];
    }),
  );
  const edges = order.map((s, i) => [s, order[(i + 1) % 6]]);
  c.lineCap = 'round';
  for (const [s, d] of edges) {
    const active = path.some((v, j) => v === d && path[j - 1] === s);
    const [x, y] = coords[s],
      [endX, endY] = coords[d];
    const distance = Math.hypot(x - endX, y - endY);
    const off = distance > 1.6 * ry ? 0.16 : 0.048;
    const mx = (x + endX) / 2 + (y - endY) * off,
      my = (y + endY) / 2 + (endX - x) * off;
    const a = Math.atan2(endY - my, endX - mx);
    const ex = endX - Math.cos(a) * (r + 5),
      ey = endY - Math.sin(a) * (r + 5);
    c.strokeStyle = active ? '#65e3a0' : '#547588';
    c.lineWidth = active ? 2 : 1.4;
    c.beginPath();
    c.moveTo(x, y);
    c.quadraticCurveTo(mx, my, ex, ey);
    c.stroke();
    c.beginPath();
    c.moveTo(ex - 7 * Math.cos(a - 0.49), ey - 7 * Math.sin(a - 0.49));
    c.lineTo(ex, ey);
    c.lineTo(ex - 7 * Math.cos(a + 0.49), ey - 7 * Math.sin(a + 0.49));
    c.stroke();
  }
  for (const [name, [x, y]] of Object.entries(coords)) {
    const visited = path.includes(name),
      current = name === path.at(-1);
    if (visited) glow(c, x, y, r * 2, green, 0.15);
    c.fillStyle = current ? '#68e49e' : visited ? '#123426' : '#102832';
    c.strokeStyle = visited ? '#58d291' : '#428495';
    c.lineWidth = 1.25;
    c.beginPath();
    c.arc(x, y, r, 0, TAU);
    c.fill();
    c.stroke();
    c.fillStyle = current ? '#0c2419' : visited ? '#8ff9be' : '#8de7f2';
    c.font = '600 ' + (r < 14 ? 12 : 14) + 'px Jet,monospace';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(name, x, y + 0.75);
  }
  canvas.setAttribute('aria-label', edges.map(([s, d]) => s + ' to ' + d).join(', '));
}
