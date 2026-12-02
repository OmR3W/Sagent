// Eğik atış: Newton'un 2. yasası, F = m·g (aşağı) + hava direnci F = -k·|v|·v. Birimler SI (m, s, kg).

export const PLANETS = { 'Dünya': 9.81, 'Ay': 1.62, 'Mars': 3.71, 'Jüpiter': 24.79 };

export function launch({ v0, angleDeg, h0 }) {
  const a = (angleDeg * Math.PI) / 180;
  return { t: 0, x: 0, y: h0, vx: v0 * Math.cos(a), vy: v0 * Math.sin(a), maxY: h0, done: false };
}

/** İvme ve kuvvetler (N). */
export function forces(s, { m, g, k }) {
  const v = Math.hypot(s.vx, s.vy);
  const drag = { x: -k * v * s.vx, y: -k * v * s.vy };
  const grav = { x: 0, y: -m * g };
  return { drag, grav, ax: (drag.x + grav.x) / m, ay: (drag.y + grav.y) / m };
}

const deriv = (s, p) => { const f = forces(s, p); return [s.vx, s.vy, f.ax, f.ay]; };

/** RK4 ile dt kadar ilerler; yere değerse temas anına enterpole edip durur. */
export function step(s, p, dt) {
  if (s.done) return s;
  const at = (k, h) => ({ ...s, x: s.x + k[0] * h, y: s.y + k[1] * h, vx: s.vx + k[2] * h, vy: s.vy + k[3] * h });
  const k1 = deriv(s, p), k2 = deriv(at(k1, dt / 2), p), k3 = deriv(at(k2, dt / 2), p), k4 = deriv(at(k3, dt), p);
  const d = i => (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]) / 6;
  const n = { t: s.t + dt, x: s.x + d(0) * dt, y: s.y + d(1) * dt, vx: s.vx + d(2) * dt, vy: s.vy + d(3) * dt, done: false };
  n.maxY = Math.max(s.maxY, n.y);
  if (n.y <= 0 && n.vy < 0) {
    const f = s.y / (s.y - n.y); // yere değdiği an
    Object.assign(n, { t: s.t + f * dt, x: s.x + f * (n.x - s.x), y: 0, vx: s.vx + f * (n.vx - s.vx), vy: s.vy + f * (n.vy - s.vy), done: true });
  }
  return n;
}

/** Havasız (k = 0) kapalı çözüm: menzil, tepe yüksekliği, uçuş süresi. */
export function ideal({ v0, angleDeg, h0, g }) {
  const a = (angleDeg * Math.PI) / 180, vx = v0 * Math.cos(a), vy = v0 * Math.sin(a);
  const T = (vy + Math.sqrt(vy * vy + 2 * g * h0)) / g;
  return { range: vx * T, height: h0 + (vy > 0 ? (vy * vy) / (2 * g) : 0), time: T, at: t => ({ x: vx * t, y: h0 + vy * t - (g * t * t) / 2 }) };
}

export const energy = (s, { m, g }) => {
  const ke = 0.5 * m * (s.vx * s.vx + s.vy * s.vy), pe = m * g * s.y;
  return { ke, pe, total: ke + pe };
};
