'use strict';
// Standalone validator & single-file offline HTML builder for site-planning-3d-web.
// Usage:
//   node scripts/build_standalone.cjs --scene <abs-scene.json> --output <abs-index.html> [--image <abs-plan-img>] [--check]
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

function parseArgs(argv) {
  const opts = { check: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--scene') opts.scene = argv[++i];
    else if (k === '--output') opts.output = argv[++i];
    else if (k === '--image') opts.image = argv[++i];
    else if (k === '--check') opts.check = true;
  }
  return opts;
}

function detectMime(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function buildHtml(scene) {
  const title = escapeHtml(scene.name || '三维场地规划');
  const sceneJson = JSON.stringify(scene).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title} · 三维场地规划</title>
<style>
  :root{--bg:#eef2ef;--panel:#ffffff;--border:#d4ddd8;--text:#1e2c26;--muted:#5b6e65;--accent:#1f6f54}
  *{box-sizing:border-box}
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;background:var(--bg);color:var(--text);display:flex;height:100vh;overflow:hidden}
  .stage{flex:1;position:relative;display:flex;flex-direction:column}
  .topbar{height:48px;background:var(--panel);border-bottom:1px solid var(--border);display:flex;align-items:center;gap:10px;padding:0 16px;font-size:13px}
  .topbar strong{font-size:15px}
  .topbar .sp{flex:1}
  .btn{border:1px solid var(--border);background:#fff;color:var(--text);padding:5px 10px;border-radius:6px;cursor:pointer;font-size:12px}
  .btn.active,.btn.primary{background:var(--accent);color:#fff;border-color:var(--accent)}
  canvas{flex:1;width:100%;height:100%;display:block;cursor:grab}
  canvas:active{cursor:grabbing}
  .sidebar{width:300px;background:var(--panel);border-left:1px solid var(--border);display:flex;flex-direction:column;overflow:hidden}
  .sec{padding:12px 14px;border-bottom:1px solid var(--border)}
  .sec h3{margin:0 0 8px;font-size:13px;color:var(--muted)}
  .metrics{display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px}
  .card{background:#f5f8f6;padding:8px 10px;border-radius:6px}
  .card b{display:block;font-size:16px;margin-top:2px}
  .list{flex:1;overflow:auto;padding:8px 10px}
  .item{padding:7px 9px;border-radius:6px;font-size:12px;display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:4px;border:1px solid transparent}
  .item:hover{background:#f3f7f5}
  .item.sel{background:#e7f3ee;border-color:#9bcab8}
  .dot{width:10px;height:10px;border-radius:3px;flex:none}
  .meta{color:var(--muted);font-size:11px;margin-left:auto}
  .inspector{padding:12px 14px;border-top:1px solid var(--border);font-size:12px;background:#fafcfb}
  .row{display:flex;align-items:center;justify-content:space-between;margin:6px 0;gap:8px}
  .row input[type=number]{width:84px;padding:3px 6px;border:1px solid var(--border);border-radius:4px}
</style>
</head>
<body>
<div class="stage">
  <div class="topbar">
    <strong>${title}</strong>
    <span style="color:var(--muted)">三维场地交互预览（离线单文件）</span>
    <span class="sp"></span>
    <button class="btn active" id="v-iso">轴测</button>
    <button class="btn" id="v-top">总平俯视</button>
    <button class="btn" id="v-front">南立面</button>
    <button class="btn" id="btn-reset">重置视角</button>
    <button class="btn primary" id="btn-save">导出工程 JSON</button>
  </div>
  <canvas id="cv"></canvas>
</div>
<aside class="sidebar">
  <div class="sec">
    <h3>场地指标</h3>
    <div class="metrics" id="metrics"></div>
  </div>
  <div class="sec" style="padding-bottom:8px">
    <h3>图层与对象（点击高亮编辑）</h3>
    <div class="row" style="font-size:12px">
      <label><input type="checkbox" id="chk-edges" checked> 体块轮廓</label>
      <label><input type="checkbox" id="chk-grid" checked> 网格</label>
      <label><input type="checkbox" id="chk-plan" checked> 底图</label>
    </div>
  </div>
  <div class="list" id="obj-list"></div>
  <div class="inspector" id="inspector">点击左侧对象可微调高度与可见性</div>
</aside>
<script>
const SCENE = ${sceneJson};
const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');
let selectedId = null;
let cam = { yaw: -0.68, pitch: 0.58, zoom: 1.0, tx: 0, ty: 0 };
let drag = null;
let planImg = null;
if (SCENE.plan && SCENE.plan.url) {
  planImg = new Image();
  planImg.onload = () => draw();
  planImg.src = SCENE.plan.url;
}

function polyArea(pts) {
  if (!Array.isArray(pts) || pts.length < 3) return 0;
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i], [x2, z2] = pts[(i + 1) % pts.length];
    a += x1 * z2 - x2 * z1;
  }
  return Math.abs(a) * 0.5;
}

function updateMetrics() {
  const objs = SCENE.objects || [];
  let bldgFoot = 0, gfa = 0, bldgCount = 0;
  for (const o of objs) {
    if (o.type === 'building' && o.visible !== false) {
      bldgCount++;
      const a = o.footprint ? polyArea(o.footprint) : (o.size[0] * o.size[2]);
      bldgFoot += a;
      const fh = o.floorHeight || 3.0;
      const floors = Math.max(1, Math.round((o.size[1] || 3) / fh));
      gfa += a * floors;
    }
  }
  const siteA = SCENE.siteArea || ((SCENE.plan && SCENE.plan.width) ? SCENE.plan.width * (SCENE.plan.width / (SCENE.plan.aspect || 1.33)) : 0);
  const far = siteA > 0 ? (gfa / siteA).toFixed(2) : '-';
  document.getElementById('metrics').innerHTML =
    '<div class="card">建筑栋数<b>' + bldgCount + '</b></div>' +
    '<div class="card">对象总数<b>' + objs.length + '</b></div>' +
    '<div class="card">估算总建面<b>' + Math.round(gfa).toLocaleString() + ' ㎡</b></div>' +
    '<div class="card">估算容积率<b>' + far + '</b></div>';
}

function renderList() {
  const el = document.getElementById('obj-list');
  el.innerHTML = '';
  for (const o of (SCENE.objects || [])) {
    const div = document.createElement('div');
    div.className = 'item' + (o.id === selectedId ? ' sel' : '');
    div.innerHTML = '<span class="dot" style="background:' + (o.color || '#999') + '"></span>' +
      '<span>' + (o.name || o.id) + '</span>' +
      '<span class="meta">' + o.type + (o.type === 'building' ? ' · ' + Number(o.size[1]).toFixed(1) + 'm' : '') + '</span>';
    div.onclick = () => { selectedId = o.id; renderList(); renderInspector(); draw(); };
    el.appendChild(div);
  }
}

function renderInspector() {
  const box = document.getElementById('inspector');
  const o = (SCENE.objects || []).find(x => x.id === selectedId);
  if (!o) { box.textContent = '点击左侧对象可微调高度与可见性'; return; }
  box.innerHTML = '<div><b>' + (o.name || o.id) + '</b> (' + o.type + ')</div>' +
    '<div class="row"><span>高度 (m)</span><input type="number" id="inp-h" step="0.5" min="0.1" value="' + Number(o.size[1]).toFixed(2) + '"></div>' +
    '<div class="row"><span>可见</span><input type="checkbox" id="inp-vis" ' + (o.visible !== false ? 'checked' : '') + '></div>';
  document.getElementById('inp-h').oninput = e => {
    const v = Math.max(0.1, Number(e.target.value) || o.size[1]);
    o.size[1] = v;
    if (o.type === 'building') o.p[1] = v / 2 + 0.15;
    updateMetrics(); renderList(); draw();
  };
  document.getElementById('inp-vis').onchange = e => { o.visible = e.target.checked; updateMetrics(); draw(); };
}

function getWorldRadius() {
  let r = (SCENE.plan && SCENE.plan.width) ? SCENE.plan.width * 0.6 : 60;
  for (const o of (SCENE.objects || [])) {
    const d = Math.hypot(o.p[0] || 0, o.p[2] || 0) + Math.max(o.size[0] || 1, o.size[2] || 1) * 0.6;
    if (d > r) r = d;
  }
  return Math.max(20, r);
}

function project(x, y, z, scale, cx, cy) {
  const cyaw = Math.cos(cam.yaw), syaw = Math.sin(cam.yaw);
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const rx = x * cyaw - z * syaw;
  const rz = x * syaw + z * cyaw;
  const ry = y * cp - rz * sp;
  const depth = y * sp + rz * cp;
  return [cx + cam.tx + rx * scale, cy + cam.ty - ry * scale, depth];
}

function shade(hex, f) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '#cccccc');
  if (!m) return '#cccccc';
  const n = parseInt(m[1], 16);
  const r = Math.min(255, Math.max(0, Math.round(((n >> 16) & 255) * f)));
  const g = Math.min(255, Math.max(0, Math.round(((n >> 8) & 255) * f)));
  const b = Math.min(255, Math.max(0, Math.round((n & 255) * f)));
  return 'rgb(' + r + ',' + g + ',' + b + ')';
}

function getObjectFootprint(o) {
  if (Array.isArray(o.footprint) && o.footprint.length >= 3) {
    return o.footprint.map(([x, z]) => [o.p[0] + x, o.p[2] + z]);
  }
  if (Array.isArray(o.path) && o.path.length >= 2) {
    const hw = (o.width || 4) * 0.5;
    const pts = o.path.map(([x, z]) => [o.p[0] + x, o.p[2] + z]);
    const left = [], right = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len * hw, nz = dx / len * hw;
      left.push([pts[i][0] + nx, pts[i][1] + nz]);
      right.unshift([pts[i][0] - nx, pts[i][1] - nz]);
    }
    return left.concat(right);
  }
  const hx = (o.size[0] || 4) * 0.5, hz = (o.size[2] || 4) * 0.5;
  return [[o.p[0]-hx, o.p[2]-hz], [o.p[0]+hx, o.p[2]-hz], [o.p[0]+hx, o.p[2]+hz], [o.p[0]-hx, o.p[2]+hz]];
}

function draw() {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#edf1ec';
  ctx.fillRect(0, 0, w, h);

  const radius = getWorldRadius();
  const scale = (Math.min(w, h) * 0.42 / radius) * cam.zoom;
  const cx = w * 0.5, cy = h * 0.54;
  const showEdges = document.getElementById('chk-edges').checked;
  const showGrid = document.getElementById('chk-grid').checked;

  if (showGrid) {
    ctx.strokeStyle = 'rgba(60,85,72,0.12)';
    ctx.lineWidth = 1;
    const step = Math.max(10, Math.round(radius / 5 / 10) * 10);
    for (let g = -radius; g <= radius; g += step) {
      const a = project(g, 0, -radius, scale, cx, cy), b = project(g, 0, radius, scale, cx, cy);
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      const c = project(-radius, 0, g, scale, cx, cy), d = project(radius, 0, g, scale, cx, cy);
      ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.lineTo(d[0], d[1]); ctx.stroke();
    }
  }

  const faces = [];
  for (const o of (SCENE.objects || [])) {
    if (o.visible === false) continue;
    const isSel = o.id === selectedId;
    const baseCol = isSel ? '#f29f4b' : (o.color || '#d9e3de');
    if (o.type === 'tree') {
      const r = (o.size[0] || 4) * 0.5, th = o.size[1] || 6;
      const pTop = project(o.p[0], th * 0.72, o.p[2], scale, cx, cy);
      faces.push({ depth: pTop[2], kind: 'tree', x: pTop[0], y: pTop[1], r: Math.max(3, r * scale * 0.7), col: baseCol });
      continue;
    }
    const fp = getObjectFootprint(o);
    const y0 = o.p[1] - (o.size[1] || 0.2) * 0.5;
    const y1 = o.p[1] + (o.size[1] || 0.2) * 0.5;
    const topPts = fp.map(([x, z]) => project(x, y1, z, scale, cx, cy));
    const botPts = fp.map(([x, z]) => project(x, y0, z, scale, cx, cy));
    const topDepth = topPts.reduce((s, p) => s + p[2], 0) / topPts.length;
    faces.push({ depth: topDepth + 0.05, kind: 'poly', pts: topPts, col: shade(baseCol, 1.0), edge: showEdges });
    if (o.size[1] > 0.35) {
      for (let i = 0; i < fp.length; i++) {
        const j = (i + 1) % fp.length;
        const quad = [botPts[i], botPts[j], topPts[j], topPts[i]];
        const d = (quad[0][2] + quad[1][2] + quad[2][2] + quad[3][2]) * 0.25;
        faces.push({ depth: d, kind: 'poly', pts: quad, col: shade(baseCol, i % 2 === 0 ? 0.84 : 0.74), edge: showEdges });
      }
    }
  }
  faces.sort((a, b) => a.depth - b.depth);
  for (const f of faces) {
    if (f.kind === 'tree') {
      ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fillStyle = shade(f.col, 0.95); ctx.fill();
      ctx.strokeStyle = 'rgba(30,55,40,0.35)'; ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(f.pts[0][0], f.pts[0][1]);
      for (let i = 1; i < f.pts.length; i++) ctx.lineTo(f.pts[i][0], f.pts[i][1]);
      ctx.closePath();
      ctx.fillStyle = f.col; ctx.fill();
      if (f.edge) { ctx.strokeStyle = 'rgba(30,44,38,0.35)'; ctx.lineWidth = 0.8; ctx.stroke(); }
    }
  }
}

cv.onmousedown = e => { drag = { x: e.clientX, y: e.clientY, btn: e.button, yaw: cam.yaw, pitch: cam.pitch, tx: cam.tx, ty: cam.ty }; };
window.onmousemove = e => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (drag.btn === 2 || e.shiftKey) { cam.tx = drag.tx + dx; cam.ty = drag.ty + dy; }
  else { cam.yaw = drag.yaw + dx * 0.008; cam.pitch = Math.max(0.05, Math.min(1.52, drag.pitch + dy * 0.008)); }
  draw();
};
window.onmouseup = () => { drag = null; };
cv.oncontextmenu = e => e.preventDefault();
cv.onwheel = e => { e.preventDefault(); cam.zoom = Math.max(0.25, Math.min(6, cam.zoom * (e.deltaY < 0 ? 1.1 : 0.9))); draw(); };
window.onresize = draw;
document.getElementById('chk-edges').onchange = draw;
document.getElementById('chk-grid').onchange = draw;
document.getElementById('chk-plan').onchange = draw;
document.getElementById('v-iso').onclick = () => { cam = { yaw: -0.68, pitch: 0.58, zoom: 1, tx: 0, ty: 0 }; draw(); };
document.getElementById('v-top').onclick = () => { cam = { yaw: 0, pitch: 1.52, zoom: 1, tx: 0, ty: 0 }; draw(); };
document.getElementById('v-front').onclick = () => { cam = { yaw: 0, pitch: 0.08, zoom: 1, tx: 0, ty: 0 }; draw(); };
document.getElementById('btn-reset').onclick = () => { cam = { yaw: -0.68, pitch: 0.58, zoom: 1, tx: 0, ty: 0 }; draw(); };
document.getElementById('btn-save').onclick = () => {
  const blob = new Blob([JSON.stringify(SCENE, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = (SCENE.name || 'site-plan') + '.json'; a.click();
};
updateMetrics(); renderList(); draw();
</script>
</body>
</html>`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.scene || (!opts.check && !opts.output)) {
    throw new Error('用法：node scripts/build_standalone.cjs --scene <场地工程.json> [--output <index.html>] [--image <主底图>] [--check]');
  }
  const scenePath = path.resolve(opts.scene);
  const scene = JSON.parse(fs.readFileSync(scenePath, 'utf8'));

  if (opts.image) {
    const imgPath = path.resolve(opts.image);
    const bytes = fs.readFileSync(imgPath);
    const mime = detectMime(imgPath);
    scene.plan = {
      ...(scene.plan || { width: 100 }),
      url: `data:${mime};base64,${bytes.toString('base64')}`,
      name: path.basename(imgPath),
      opacity: Number.isFinite(scene.plan && scene.plan.opacity) ? scene.plan.opacity : 0.48
    };
  }

  const modulesDir = path.join(__dirname, '..', '固定编辑器', 'modules');
  const { validGeometry } = await import(pathToFileURL(path.join(modulesDir, 'valid-geometry.js')));
  const { validProductData } = await import(pathToFileURL(path.join(modulesDir, 'product-workspace.js')));

  if (!validGeometry(scene)) {
    throw new Error('场地工程未通过 validGeometry 校验，请对照 固定编辑器/场地工程规范.md 检查 version/root/objects/footprint/path/plan.width');
  }
  if (!validProductData(scene)) {
    throw new Error('场地工程未通过 validProductData 校验，请检查 presentation.preset / use / floorHeight 等字段');
  }

  const counts = (scene.objects || []).reduce((acc, o) => ({ ...acc, [o.type]: (acc[o.type] || 0) + 1 }), {});
  if (opts.check) {
    console.log(JSON.stringify({ ok: true, scene: scenePath, objects: scene.objects.length, counts }));
    return;
  }

  const outPath = path.resolve(opts.output);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const html = buildHtml(scene);
  fs.writeFileSync(outPath, html, 'utf8');
  console.log(JSON.stringify({ ok: true, html: outPath, bytes: Buffer.byteLength(html), objects: scene.objects.length, counts }));
}

main().catch(err => {
  console.error('site-planning-3d-web 失败：' + (err.message || String(err)));
  process.exit(1);
});
