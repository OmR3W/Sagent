// Çalıştır: node examples/egik-atis/physics.check.mjs
import assert from 'node:assert/strict';
import { energy, ideal, launch, step } from './physics.js';

const run = (p, dt = 1 / 600) => { let s = launch(p); while (!s.done) s = step(s, p, dt); return s; };
const near = (a, b, tol, name) => assert.ok(Math.abs(a - b) <= tol * Math.abs(b), `${name}: ${a} ≈ ${b}`);

// Havasızda sayısal çözüm kapalı çözümle aynı olmalı (yerden ve yüksekten).
for (const p of [{ v0: 30, angleDeg: 45, h0: 0, g: 9.81, m: 1, k: 0 }, { v0: 20, angleDeg: 20, h0: 25, g: 1.62, m: 2, k: 0 }]) {
  const s = run(p), id = ideal(p);
  near(s.x, id.range, 1e-4, 'menzil');
  near(s.maxY, id.height, 1e-4, 'tepe');
  near(s.t, id.time, 1e-4, 'süre');
  near(energy(s, p).total, energy(launch(p), p).total, 1e-6, 'enerji korunur');
}
// 45° havasızda en uzak; hava direnci menzili ve enerjiyi azaltır.
const base = { v0: 30, h0: 0, g: 9.81, m: 1, k: 0 };
assert.ok(run({ ...base, angleDeg: 45 }).x > run({ ...base, angleDeg: 40 }).x);
assert.ok(run({ ...base, angleDeg: 45 }).x > run({ ...base, angleDeg: 50 }).x);
const drag = { ...base, angleDeg: 45, k: 0.02 };
const sd = run(drag);
assert.ok(sd.x < ideal(drag).range * 0.8, 'dirençle menzil kısalır');
assert.ok(energy(sd, drag).total < energy(launch(drag), drag).total, 'dirençle enerji azalır');
console.log('physics.check: tamam');
