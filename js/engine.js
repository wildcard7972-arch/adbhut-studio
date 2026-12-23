// Adbhut Studio — 60 FPS Smooth Interpolation Engine & Multi-Layer Renderer
// Visual-only. Zero audio, zero AI, zero limits.

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function applyEasing(t, curve = 'ease-in-out') {
  const x = Math.max(0, Math.min(1, t));
  switch (curve) {
    case 'linear':
      return x;
    case 'ease-in':
      return x * x * x;
    case 'ease-out':
      return 1 - Math.pow(1 - x, 3);
    case 'ease-in-out':
    default:
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function createKeyframe(overrides = {}) {
  return {
    id: uid('kf'),
    duration: 1.0, // seconds until next keyframe
    easing: 'ease-in-out',
    camera: { x: 0, y: 0, zoom: 1, shake: 0 },
    background: null, // { assetId, x, y, scale, opacity, flipX }
    items: [], // [{ instanceId, assetId, name, x, y, scale, rotation, opacity, flipX }]
    ...overrides,
  };
}

export function createScene(name = 'Scene 1') {
  return {
    id: uid('sc'),
    name,
    width: 1280,
    height: 720,
    storyboard: {
      assetId: null,
      visible: true,
      opacity: 0.4,
    },
    keyframes: [
      createKeyframe({ duration: 1.2, easing: 'ease-in-out' }),
      createKeyframe({ duration: 1.2, easing: 'ease-out' }),
    ],
  };
}

export function createDefaultProject() {
  const firstScene = createScene('Scene 1');
  return {
    app: 'adbhut-studio',
    version: 1,
    name: 'Untitled Project',
    activeSceneId: firstScene.id,
    scenes: [firstScene],
  };
}

export function getSceneDuration(scene) {
  if (!scene || !scene.keyframes.length) return 0;
  if (scene.keyframes.length === 1) return Math.max(0.2, Number(scene.keyframes[0].duration) || 1);
  let sum = 0;
  for (let i = 0; i < scene.keyframes.length - 1; i++) {
    sum += Math.max(0.1, Number(scene.keyframes[i].duration) || 1);
  }
  return sum;
}

export function getKeyframeStartTime(scene, index) {
  let t = 0;
  for (let i = 0; i < index && i < scene.keyframes.length - 1; i++) {
    t += Math.max(0.1, Number(scene.keyframes[i].duration) || 1);
  }
  return t;
}

function interpolateItem(a, b, easedT) {
  if (a && b) {
    return {
      instanceId: a.instanceId,
      assetId: a.assetId,
      name: a.name,
      x: lerp(a.x, b.x, easedT),
      y: lerp(a.y, b.y, easedT),
      scale: lerp(a.scale, b.scale, easedT),
      rotation: lerp(a.rotation, b.rotation, easedT),
      opacity: lerp(a.opacity, b.opacity, easedT),
      flipX: easedT < 0.5 ? !!a.flipX : !!b.flipX,
    };
  }
  if (a && !b) {
    return { ...a };
  }
  return null;
}

function interpolateCamera(a, b, easedT) {
  const ca = a || { x: 0, y: 0, zoom: 1, shake: 0 };
  const cb = b || ca;
  return {
    x: lerp(ca.x || 0, cb.x || 0, easedT),
    y: lerp(ca.y || 0, cb.y || 0, easedT),
    zoom: lerp(ca.zoom || 1, cb.zoom || 1, easedT),
    shake: lerp(ca.shake || 0, cb.shake || 0, easedT),
  };
}

function interpolateBackground(a, b, easedT) {
  if (!a) return null;
  if (!b || a.assetId !== b.assetId) return { ...a };
  return {
    assetId: a.assetId,
    x: lerp(a.x || 0, b.x || 0, easedT),
    y: lerp(a.y || 0, b.y || 0, easedT),
    scale: lerp(a.scale || 1, b.scale || 1, easedT),
    opacity: lerp(a.opacity ?? 1, b.opacity ?? 1, easedT),
    flipX: easedT < 0.5 ? !!a.flipX : !!b.flipX,
  };
}

export function sampleSceneAtTime(scene, timeSec) {
  const kfs = scene.keyframes || [];
  if (kfs.length === 0) {
    return {
      kfIndex: 0,
      easedT: 0,
      camera: { x: 0, y: 0, zoom: 1, shake: 0 },
      background: null,
      items: [],
    };
  }
  if (kfs.length === 1) {
    return {
      kfIndex: 0,
      easedT: 0,
      camera: { ...kfs[0].camera },
      background: kfs[0].background ? { ...kfs[0].background } : null,
      items: kfs[0].items.map((it) => ({ ...it })),
    };
  }

  const total = getSceneDuration(scene);
  const clamped = Math.max(0, Math.min(total, timeSec));
  let acc = 0;
  let kfIndex = 0;
  let localT = 0;

  for (let i = 0; i < kfs.length - 1; i++) {
    const dur = Math.max(0.1, Number(kfs[i].duration) || 1);
    if (clamped <= acc + dur || i === kfs.length - 2) {
      kfIndex = i;
      localT = (clamped - acc) / dur;
      break;
    }
    acc += dur;
  }

  const a = kfs[kfIndex];
  const b = kfs[kfIndex + 1];
  const easedT = applyEasing(localT, a.easing || 'ease-in-out');

  const bById = new Map();
  for (const item of b.items) bById.set(item.instanceId, item);

  const items = [];
  for (const itemA of a.items) {
    const itemB = bById.get(itemA.instanceId);
    const merged = interpolateItem(itemA, itemB, easedT);
    if (merged) items.push(merged);
  }

  return {
    kfIndex,
    easedT,
    camera: interpolateCamera(a.camera, b.camera, easedT),
    background: interpolateBackground(a.background, b.background, easedT),
    items,
  };
}

export class ImageCache {
  constructor() {
    this.map = new Map();
  }

  sync(assets) {
    const activeIds = new Set();
    for (const asset of assets) {
      activeIds.add(asset.id);
      const existing = this.map.get(asset.id);
      if (existing && existing.src === asset.dataUrl) continue;
      const img = new Image();
      img.decoding = 'async';
      img.src = asset.dataUrl;
      this.map.set(asset.id, img);
    }
    for (const id of this.map.keys()) {
      if (!activeIds.has(id)) this.map.delete(id);
    }
  }

  get(assetId) {
    if (!assetId) return null;
    const img = this.map.get(assetId);
    if (!img || !img.complete || img.naturalWidth === 0) return null;
    return img;
  }

  async ensureLoaded(assetId) {
    if (!assetId) return null;
    const img = this.map.get(assetId);
    if (!img) return null;
    if (img.complete && img.naturalWidth > 0) return img;
    await new Promise((resolve) => {
      img.addEventListener('load', resolve, { once: true });
      img.addEventListener('error', resolve, { once: true });
    });
    return img.naturalWidth > 0 ? img : null;
  }
}

export function computeDrawSize(img, canvasW, canvasH, mode = 'contain') {
  const iw = img.naturalWidth || 1;
  const ih = img.naturalHeight || 1;
  if (mode === 'cover') {
    const ratio = Math.max(canvasW / iw, canvasH / ih);
    return { w: iw * ratio, h: ih * ratio };
  }
  // Default fit inside ~45% of canvas height for characters/props
  const maxH = canvasH * 0.55;
  const maxW = canvasW * 0.55;
  const ratio = Math.min(maxW / iw, maxH / ih);
  return { w: iw * ratio, h: ih * ratio };
}

function drawBackground(ctx, bg, imgCache, w, h, alphaOverride = null) {
  if (!bg || !bg.assetId) return;
  const img = imgCache.get(bg.assetId);
  if (!img) return;
  const { w: dw, h: dh } = computeDrawSize(img, w, h, 'cover');
  ctx.save();
  ctx.globalAlpha = alphaOverride !== null ? alphaOverride : (bg.opacity ?? 1);
  ctx.translate(w / 2 + (bg.x || 0), h / 2 + (bg.y || 0));
  ctx.scale((bg.flipX ? -1 : 1) * (bg.scale || 1), bg.scale || 1);
  ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
}

function drawItems(ctx, items, imgCache, w, h, opts = {}) {
  const { tint = null, alphaMul = 1, selectedInstanceId = null, showSelection = false } = opts;
  for (const item of items) {
    const img = imgCache.get(item.assetId);
    if (!img) continue;
    const { w: dw, h: dh } = computeDrawSize(img, w, h, 'contain');

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, (item.opacity ?? 1) * alphaMul));
    ctx.translate(w / 2 + (item.x || 0), h / 2 + (item.y || 0));
    ctx.rotate(((item.rotation || 0) * Math.PI) / 180);
    ctx.scale((item.flipX ? -1 : 1) * (item.scale || 1), item.scale || 1);

    if (tint) {
      // Offscreen tint for crisp onion-skin silhouettes
      const oc = document.createElement('canvas');
      oc.width = Math.max(1, Math.round(dw));
      oc.height = Math.max(1, Math.round(dh));
      const octx = oc.getContext('2d');
      octx.drawImage(img, 0, 0, oc.width, oc.height);
      octx.globalCompositeOperation = 'source-atop';
      octx.fillStyle = tint;
      octx.fillRect(0, 0, oc.width, oc.height);
      ctx.drawImage(oc, -dw / 2, -dh / 2, dw, dh);
    } else {
      ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
    }

    if (showSelection && selectedInstanceId && item.instanceId === selectedInstanceId) {
      ctx.scale(item.flipX ? -1 : 1, 1);
      ctx.strokeStyle = '#ff2a2a';
      ctx.lineWidth = Math.max(2, 2.5 / Math.max(0.25, item.scale || 1));
      ctx.setLineDash([8, 6]);
      ctx.strokeRect(-dw / 2 - 4, -dh / 2 - 4, dw + 8, dh + 8);
      ctx.setLineDash([]);
    }
    ctx.restore();
  }
}

export function renderFrame(ctx, w, h, scene, imgCache, state, opts = {}) {
  const {
    isExport = false,
    timeSec = 0,
    playing = false,
    selectedKeyframeIndex = 0,
    selectedInstanceId = null,
    onionPrev = false,
    onionNext = false,
    onionOpacity = 0.3,
    showGuides = true,
    showStoryboard = true,
    layers = { background: true, characters: true, storyboard: true, onion: true },
  } = opts;

  ctx.save();
  ctx.fillStyle = '#080507';
  ctx.fillRect(0, 0, w, h);

  const sample = state || (playing ? sampleSceneAtTime(scene, timeSec) : {
    camera: scene.keyframes[selectedKeyframeIndex]?.camera || { x: 0, y: 0, zoom: 1, shake: 0 },
    background: scene.keyframes[selectedKeyframeIndex]?.background || null,
    items: scene.keyframes[selectedKeyframeIndex]?.items || [],
  });

  // Camera transform + optional micro-shake
  const cam = sample.camera || { x: 0, y: 0, zoom: 1, shake: 0 };
  const shakeAmt = Math.max(0, Number(cam.shake) || 0);
  const shakeX = shakeAmt > 0 && (playing || isExport)
    ? Math.sin(timeSec * 57.3) * shakeAmt * 0.8 + Math.cos(timeSec * 93.1) * shakeAmt * 0.4
    : 0;
  const shakeY = shakeAmt > 0 && (playing || isExport)
    ? Math.cos(timeSec * 61.7) * shakeAmt * 0.8 + Math.sin(timeSec * 81.9) * shakeAmt * 0.4
    : 0;

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.scale(cam.zoom || 1, cam.zoom || 1);
  ctx.translate(-w / 2 - (cam.x || 0) + shakeX, -h / 2 - (cam.y || 0) + shakeY);

  // Layer 1: Background
  if (layers.background !== false) {
    drawBackground(ctx, sample.background, imgCache, w, h);
  }

  // Subtle editor frame grid (never in export)
  if (!isExport && showGuides && !sample.background) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(w / 2, 0);
    ctx.lineTo(w / 2, h);
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();
  }

  // Layer 2: Onion Skin (previous/next keyframes, editor only)
  if (!isExport && !playing && layers.onion !== false) {
    const prevKf = scene.keyframes[selectedKeyframeIndex - 1];
    const nextKf = scene.keyframes[selectedKeyframeIndex + 1];
    if (onionPrev && prevKf) {
      drawItems(ctx, prevKf.items, imgCache, w, h, {
        tint: '#38bdf8',
        alphaMul: onionOpacity,
      });
    }
    if (onionNext && nextKf) {
      drawItems(ctx, nextKf.items, imgCache, w, h, {
        tint: '#ff2a2a',
        alphaMul: onionOpacity,
      });
    }
  }

  // Layer 3: Characters & Props
  if (layers.characters !== false) {
    drawItems(ctx, sample.items || [], imgCache, w, h, {
      selectedInstanceId,
      showSelection: !isExport && !playing,
    });
  }

  ctx.restore(); // end camera transform

  // Layer 4: Locked Storyboard Reference Overlay (screen-space, editor only)
  if (!isExport && showStoryboard && layers.storyboard !== false && scene.storyboard?.visible && scene.storyboard?.assetId) {
    const sbImg = imgCache.get(scene.storyboard.assetId);
    if (sbImg) {
      const { w: sw, h: sh } = computeDrawSize(sbImg, w, h, 'cover');
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, scene.storyboard.opacity ?? 0.4));
      ctx.drawImage(sbImg, (w - sw) / 2, (h - sh) / 2, sw, sh);
      ctx.restore();
    }
  }

  ctx.restore();
}

export function hitTestItem(scene, kfIndex, imgCache, canvasX, canvasY) {
  const kf = scene.keyframes[kfIndex];
  if (!kf) return null;
  const w = scene.width;
  const h = scene.height;
  const cam = kf.camera || { x: 0, y: 0, zoom: 1 };
  // Convert canvas coordinates to world coordinates
  const wx = (canvasX - w / 2) / (cam.zoom || 1) + w / 2 + (cam.x || 0);
  const wy = (canvasY - h / 2) / (cam.zoom || 1) + h / 2 + (cam.y || 0);

  for (let i = kf.items.length - 1; i >= 0; i--) {
    const item = kf.items[i];
    const img = imgCache.get(item.assetId);
    const { w: dw, h: dh } = img
      ? computeDrawSize(img, w, h, 'contain')
      : { w: 120, h: 120 };
    const dx = wx - (w / 2 + (item.x || 0));
    const dy = wy - (h / 2 + (item.y || 0));
    const rad = -((item.rotation || 0) * Math.PI) / 180;
    const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
    const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
    const sc = Math.max(0.1, item.scale || 1);
    if (Math.abs(lx) <= (dw * sc) / 2 + 12 && Math.abs(ly) <= (dh * sc) / 2 + 12) {
      return item;
    }
  }
  return null;
}
