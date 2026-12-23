// Adbhut Studio — Main Studio Controller
// Zero backend, zero AI APIs, zero audio, zero limits.

import {
  deleteAsset,
  exportVaultPayload,
  importVaultPayload,
  listAssets,
  loadProjectFromDB,
  readFileAsDataUrl,
  renameAsset,
  saveAsset,
  saveProjectToDB,
} from './db.js';
import {
  ImageCache,
  createDefaultProject,
  createKeyframe,
  createScene,
  getKeyframeStartTime,
  getSceneDuration,
  hitTestItem,
  renderFrame,
  sampleSceneAtTime,
  uid,
} from './engine.js';
import {
  downloadJSON,
  exportKeyframeSequencePNGs,
  exportSingleFramePNG,
  readJSONFile,
  recordSilentWebM,
} from './exporter.js';

const MAX_HISTORY = 60;

const state = {
  project: createDefaultProject(),
  assets: [],
  vaultFilter: 'all',
  selectedKf: 0,
  selectedInstanceId: null,
  playing: false,
  loop: true,
  playTime: 0,
  lastTick: 0,
  rafId: null,
  onionPrev: true,
  onionNext: false,
  onionOpacity: 0.3,
  layers: { background: true, characters: true, storyboard: true, onion: true },
  undoStack: [],
  redoStack: [],
  deferredInstallPrompt: null,
  drag: null,
};

const imgCache = new ImageCache();
const $ = (id) => document.getElementById(id);

const canvas = $('studio-canvas');
const ctx = canvas.getContext('2d');

let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function getScene() {
  let sc = state.project.scenes.find((s) => s.id === state.project.activeSceneId);
  if (!sc) {
    sc = state.project.scenes[0];
    state.project.activeSceneId = sc?.id;
  }
  return sc;
}

function getKf() {
  const sc = getScene();
  if (!sc.keyframes.length) sc.keyframes.push(createKeyframe());
  if (state.selectedKf >= sc.keyframes.length) state.selectedKf = sc.keyframes.length - 1;
  if (state.selectedKf < 0) state.selectedKf = 0;
  return sc.keyframes[state.selectedKf];
}

function getSelectedItem() {
  const kf = getKf();
  return kf.items.find((it) => it.instanceId === state.selectedInstanceId) || null;
}

// Undo / Redo History
function cloneProject() {
  return JSON.parse(JSON.stringify(state.project));
}

function pushHistory() {
  state.undoStack.push(cloneProject());
  if (state.undoStack.length > MAX_HISTORY) state.undoStack.shift();
  state.redoStack = [];
  updateUndoButtons();
}

function updateUndoButtons() {
  $('btn-undo').disabled = state.undoStack.length === 0;
  $('btn-redo').disabled = state.redoStack.length === 0;
}

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveProjectToDB(state.project).catch((err) => console.warn('Autosave failed:', err));
  }, 180);
}

function commit() {
  scheduleSave();
  renderCanvas();
  syncUI();
}

function undo() {
  if (!state.undoStack.length) return;
  state.redoStack.push(cloneProject());
  state.project = state.undoStack.pop();
  updateUndoButtons();
  commit();
  toast('Undone');
}

function redo() {
  if (!state.redoStack.length) return;
  state.undoStack.push(cloneProject());
  state.project = state.redoStack.pop();
  updateUndoButtons();
  commit();
  toast('Redone');
}

// Rendering Loop
function renderCanvas() {
  const sc = getScene();
  if (canvas.width !== sc.width || canvas.height !== sc.height) {
    canvas.width = sc.width;
    canvas.height = sc.height;
  }

  const sample = state.playing ? sampleSceneAtTime(sc, state.playTime) : null;
  renderFrame(ctx, canvas.width, canvas.height, sc, imgCache, sample, {
    timeSec: state.playTime,
    playing: state.playing,
    selectedKeyframeIndex: state.selectedKf,
    selectedInstanceId: state.selectedInstanceId,
    onionPrev: state.onionPrev,
    onionNext: state.onionNext,
    onionOpacity: state.onionOpacity,
    showGuides: true,
    showStoryboard: true,
    layers: state.layers,
  });

  const kf = getKf();
  const hasAnyVisual = !!(kf.background?.assetId || kf.items.length || (sc.storyboard?.visible && sc.storyboard?.assetId));
  $('canvas-empty').style.display = hasAnyVisual || state.playing ? 'none' : 'flex';

  const statusKf = state.playing && sample ? sample.kfIndex + 1 : state.selectedKf + 1;
  $('canvas-status').textContent = `${state.playing ? 'PLAYING 60 FPS' : 'EDIT'} • Silent • KF ${statusKf}/${sc.keyframes.length}`;
}

function startPlayback() {
  const sc = getScene();
  const dur = getSceneDuration(sc);
  if (dur <= 0) return;
  if (state.playTime >= dur) state.playTime = 0;
  state.playing = true;
  state.lastTick = performance.now();
  $('btn-play').textContent = '■ Stop';

  const step = (now) => {
    if (!state.playing) return;
    const dt = (now - state.lastTick) / 1000;
    state.lastTick = now;
    const total = getSceneDuration(getScene());
    state.playTime += dt;
    if (state.playTime >= total) {
      if (state.loop) {
        state.playTime = state.playTime % Math.max(0.1, total);
      } else {
        state.playTime = total;
        stopPlayback();
        return;
      }
    }
    updateTimeUI();
    renderCanvas();
    state.rafId = requestAnimationFrame(step);
  };
  state.rafId = requestAnimationFrame(step);
}

function stopPlayback() {
  state.playing = false;
  if (state.rafId) cancelAnimationFrame(state.rafId);
  state.rafId = null;
  $('btn-play').textContent = '▶ Play';
  renderCanvas();
  updateTimeUI();
}

function updateTimeUI() {
  const total = Math.max(0.1, getSceneDuration(getScene()));
  const clamped = Math.max(0, Math.min(total, state.playTime));
  $('scrubber').value = Math.round((clamped / total) * 1000);
  $('time-readout').textContent = `${clamped.toFixed(2)} / ${total.toFixed(2)}s`;
}

// UI Sync
function syncScenes() {
  const sel = $('scene-select');
  sel.innerHTML = '';
  for (const sc of state.project.scenes) {
    const opt = document.createElement('option');
    opt.value = sc.id;
    opt.textContent = sc.name;
    if (sc.id === state.project.activeSceneId) opt.selected = true;
    sel.appendChild(opt);
  }
}

function syncTimeline() {
  const sc = getScene();
  const strip = $('kf-strip');
  strip.innerHTML = '';
  sc.keyframes.forEach((kf, i) => {
    const btn = document.createElement('button');
    btn.className = `kf-card${i === state.selectedKf ? ' selected' : ''}`;
    btn.innerHTML = `<strong>KF ${i + 1}</strong><span>${(kf.duration || 1).toFixed(1)}s • ${kf.easing.replace('ease-', '')}</span>`;
    btn.addEventListener('click', () => {
      if (state.playing) stopPlayback();
      state.selectedKf = i;
      state.playTime = getKeyframeStartTime(sc, i);
      if (!kf.items.some((it) => it.instanceId === state.selectedInstanceId)) {
        state.selectedInstanceId = kf.items[0]?.instanceId || null;
      }
      renderCanvas();
      syncUI();
    });
    strip.appendChild(btn);
  });
  updateTimeUI();
}

function syncTransformPanel() {
  const sc = getScene();
  const kf = getKf();
  const list = $('kf-items-list');
  list.innerHTML = '';

  if (kf.background?.assetId) {
    const row = document.createElement('div');
    row.className = 'list-item';
    const bgAsset = state.assets.find((a) => a.id === kf.background.assetId);
    const bgLabel = document.createElement('span');
    bgLabel.textContent = `BG: ${bgAsset?.name || 'Background'}`;
    row.appendChild(bgLabel);
    const clr = document.createElement('button');
    clr.className = 'sm danger';
    clr.textContent = '×';
    clr.addEventListener('click', (e) => {
      e.stopPropagation();
      pushHistory();
      kf.background = null;
      commit();
    });
    row.appendChild(clr);
    list.appendChild(row);
  }

  if (!kf.items.length) {
    const note = document.createElement('p');
    note.className = 'muted-note';
    note.textContent = 'No characters/props on this keyframe yet.';
    list.appendChild(note);
  } else {
    kf.items.forEach((it) => {
      const row = document.createElement('div');
      row.className = `list-item${it.instanceId === state.selectedInstanceId ? ' selected' : ''}`;
      const label = document.createElement('span');
      label.textContent = it.name;
      row.appendChild(label);
      row.addEventListener('click', () => {
        state.selectedInstanceId = it.instanceId;
        renderCanvas();
        syncTransformPanel();
      });
      list.appendChild(row);
    });
  }

  const item = getSelectedItem();
  const controls = $('transform-controls');
  controls.style.opacity = item ? '1' : '0.45';
  controls.style.pointerEvents = item ? 'auto' : 'none';
  if (item) {
    $('selected-item-label').textContent = item.name;
    $('ctrl-x').value = Math.round(item.x || 0);
    $('val-x').textContent = Math.round(item.x || 0);
    $('ctrl-y').value = Math.round(item.y || 0);
    $('val-y').textContent = Math.round(item.y || 0);
    $('ctrl-scale').value = (item.scale || 1).toFixed(2);
    $('val-scale').textContent = (item.scale || 1).toFixed(2);
    $('ctrl-rot').value = Math.round(item.rotation || 0);
    $('val-rot').textContent = `${Math.round(item.rotation || 0)}°`;
    $('ctrl-opacity').value = (item.opacity ?? 1).toFixed(2);
    $('val-opacity').textContent = `${Math.round((item.opacity ?? 1) * 100)}%`;
    $('btn-flipx').classList.toggle('active', !!item.flipX);
  } else {
    $('selected-item-label').textContent = 'Select an Element';
  }

  // Storyboard Ref dropdown
  const sbSel = $('sb-select');
  const sbAssets = state.assets.filter((a) => a.type === 'storyboard');
  sbSel.innerHTML = '<option value="">None</option>';
  sbAssets.forEach((a) => {
    const opt = document.createElement('option');
    opt.value = a.id;
    opt.textContent = a.name;
    if (sc.storyboard?.assetId === a.id) opt.selected = true;
    sbSel.appendChild(opt);
  });
  $('ctrl-sb-opacity').value = sc.storyboard?.opacity ?? 0.4;
  $('val-sb-opacity').textContent = `${Math.round((sc.storyboard?.opacity ?? 0.4) * 100)}%`;
  $('btn-sb-vis').classList.toggle('active', sc.storyboard?.visible !== false);
  $('btn-sb-vis').textContent = sc.storyboard?.visible !== false ? 'Visible' : 'Hidden';
}

function syncMotionPanel() {
  const sc = getScene();
  const kf = getKf();
  $('ctrl-dur').value = kf.duration || 1.0;
  $('val-dur').textContent = `${Number(kf.duration || 1).toFixed(1)}s`;
  $('ctrl-easing').value = kf.easing || 'ease-in-out';

  const cam = kf.camera || { x: 0, y: 0, zoom: 1, shake: 0 };
  $('ctrl-camx').value = cam.x || 0;
  $('val-camx').textContent = Math.round(cam.x || 0);
  $('ctrl-camy').value = cam.y || 0;
  $('val-camy').textContent = Math.round(cam.y || 0);
  $('ctrl-camzoom').value = cam.zoom || 1;
  $('val-camzoom').textContent = `${Number(cam.zoom || 1).toFixed(2)}×`;
  $('ctrl-shake').value = cam.shake || 0;
  $('val-shake').textContent = `${Number(cam.shake || 0).toFixed(1)}px`;

  $('btn-onion-prev').classList.toggle('active', state.onionPrev);
  $('btn-onion-next').classList.toggle('active', state.onionNext);
  $('ctrl-onion-op').value = state.onionOpacity;
  $('val-onion-op').textContent = `${Math.round(state.onionOpacity * 100)}%`;

  $('ctrl-res').value = `${sc.width}x${sc.height}`;
}

function syncVault() {
  $('vault-count').textContent = `${state.assets.length} saved`;
  const grid = $('vault-grid');
  grid.innerHTML = '';

  const filtered = state.vaultFilter === 'all'
    ? state.assets
    : state.assets.filter((a) => a.type === state.vaultFilter);

  if (!filtered.length) {
    const p = document.createElement('p');
    p.className = 'muted-note';
    p.style.gridColumn = '1 / -1';
    p.textContent = 'No assets in this category yet. Tap "+ Upload" to add PNG/JPG images.';
    grid.appendChild(p);
    return;
  }

  filtered.forEach((asset) => {
    const card = document.createElement('div');
    card.className = 'asset-card';
    card.innerHTML = `
      <div class="asset-thumb"><img src="${asset.dataUrl}" alt="${asset.name}" loading="lazy" /></div>
      <div class="asset-meta">
        <span class="asset-type">${asset.type}</span>
        <span class="asset-name" title="${asset.name}">${asset.name}</span>
        <div class="asset-btns">
          <button class="sm primary" data-act="use">Use</button>
          <button class="sm icon-btn" data-act="rename" title="Rename">✎</button>
          <button class="sm icon-btn danger" data-act="delete" title="Delete">✕</button>
        </div>
      </div>
    `;
    card.querySelector('[data-act="use"]').addEventListener('click', () => useAsset(asset));
    card.querySelector('[data-act="rename"]').addEventListener('click', async () => {
      const next = prompt('Rename asset:', asset.name);
      if (!next || !next.trim()) return;
      await renameAsset(asset.id, next.trim());
      await refreshAssets();
      toast('Asset renamed');
    });
    card.querySelector('[data-act="delete"]').addEventListener('click', async () => {
      if (!confirm(`Delete "${asset.name}" from Vault?`)) return;
      await deleteAsset(asset.id);
      await refreshAssets();
      renderCanvas();
      toast('Asset deleted');
    });
    grid.appendChild(card);
  });
}

function syncUI() {
  syncScenes();
  syncTimeline();
  syncTransformPanel();
  syncMotionPanel();
  syncVault();
  updateUndoButtons();
}

async function refreshAssets() {
  state.assets = await listAssets('all');
  imgCache.sync(state.assets);
  syncVault();
  syncTransformPanel();
}

function useAsset(asset) {
  const sc = getScene();
  const kf = getKf();
  pushHistory();

  if (asset.type === 'background') {
    kf.background = { assetId: asset.id, x: 0, y: 0, scale: 1, opacity: 1, flipX: false };
    toast(`Set background: ${asset.name}`);
  } else if (asset.type === 'storyboard') {
    sc.storyboard = {
      assetId: asset.id,
      visible: true,
      opacity: sc.storyboard?.opacity ?? 0.4,
    };
    state.layers.storyboard = true;
    $('toggle-sb').classList.add('active');
    toast(`Loaded Storyboard Ref: ${asset.name}`);
  } else {
    const inst = {
      instanceId: uid('it'),
      assetId: asset.id,
      name: asset.name,
      x: 0,
      y: 0,
      scale: 1,
      rotation: 0,
      opacity: 1,
      flipX: false,
    };
    kf.items.push(inst);
    state.selectedInstanceId = inst.instanceId;
    toast(`Added to KF ${state.selectedKf + 1}: ${asset.name}`);
  }
  commit();
}

// Canvas Direct Touch / Mouse Dragging
function canvasPoint(e) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((e.clientX - rect.left) / rect.width) * canvas.width,
    y: ((e.clientY - rect.top) / rect.height) * canvas.height,
  };
}

canvas.addEventListener('pointerdown', (e) => {
  if (state.playing) return;
  const pt = canvasPoint(e);
  const hit = hitTestItem(getScene(), state.selectedKf, imgCache, pt.x, pt.y);
  if (hit) {
    pushHistory();
    state.selectedInstanceId = hit.instanceId;
    const camZoom = getKf().camera?.zoom || 1;
    state.drag = {
      instanceId: hit.instanceId,
      startX: pt.x,
      startY: pt.y,
      origX: hit.x || 0,
      origY: hit.y || 0,
      camZoom,
    };
    canvas.setPointerCapture(e.pointerId);
    renderCanvas();
    syncTransformPanel();
  }
});

canvas.addEventListener('pointermove', (e) => {
  if (!state.drag) return;
  const pt = canvasPoint(e);
  const item = getKf().items.find((it) => it.instanceId === state.drag.instanceId);
  if (!item) return;
  item.x = state.drag.origX + (pt.x - state.drag.startX) / state.drag.camZoom;
  item.y = state.drag.origY + (pt.y - state.drag.startY) / state.drag.camZoom;
  renderCanvas();
  syncTransformPanel();
});

canvas.addEventListener('pointerup', () => {
  if (state.drag) {
    state.drag = null;
    scheduleSave();
  }
});

canvas.addEventListener('pointercancel', () => {
  state.drag = null;
});

// Wire Controls
function wireEvents() {
  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(`tab-${btn.dataset.tab}`).classList.add('active');
    });
  });

  // Scenes
  $('scene-select').addEventListener('change', (e) => {
    stopPlayback();
    state.project.activeSceneId = e.target.value;
    state.selectedKf = 0;
    state.playTime = 0;
    state.selectedInstanceId = getKf().items[0]?.instanceId || null;
    commit();
  });

  $('btn-add-scene').addEventListener('click', () => {
    pushHistory();
    const sc = createScene(`Scene ${state.project.scenes.length + 1}`);
    state.project.scenes.push(sc);
    state.project.activeSceneId = sc.id;
    state.selectedKf = 0;
    state.playTime = 0;
    state.selectedInstanceId = null;
    commit();
    toast(`Created ${sc.name}`);
  });

  $('btn-rename-scene').addEventListener('click', () => {
    const sc = getScene();
    const next = prompt('Rename scene:', sc.name);
    if (!next || !next.trim()) return;
    pushHistory();
    sc.name = next.trim();
    commit();
  });

  $('btn-del-scene').addEventListener('click', () => {
    if (state.project.scenes.length <= 1) return toast('Keep at least one scene');
    const sc = getScene();
    if (!confirm(`Delete "${sc.name}"?`)) return;
    pushHistory();
    state.project.scenes = state.project.scenes.filter((s) => s.id !== sc.id);
    state.project.activeSceneId = state.project.scenes[0].id;
    state.selectedKf = 0;
    state.playTime = 0;
    commit();
    toast('Scene deleted');
  });

  // Undo / Redo
  $('btn-undo').addEventListener('click', undo);
  $('btn-redo').addEventListener('click', redo);
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      undo();
    } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
      e.preventDefault();
      redo();
    }
  });

  // Transport
  $('btn-play').addEventListener('click', () => (state.playing ? stopPlayback() : startPlayback()));
  $('btn-loop').addEventListener('click', () => {
    state.loop = !state.loop;
    $('btn-loop').classList.toggle('active', state.loop);
  });
  $('scrubber').addEventListener('input', (e) => {
    const sc = getScene();
    const total = Math.max(0.1, getSceneDuration(sc));
    state.playTime = (Number(e.target.value) / 1000) * total;
    const sample = sampleSceneAtTime(sc, state.playTime);
    renderFrame(ctx, canvas.width, canvas.height, sc, imgCache, sample, {
      timeSec: state.playTime,
      playing: true,
      selectedKeyframeIndex: sample.kfIndex,
      showGuides: true,
      showStoryboard: true,
      layers: state.layers,
    });
    updateTimeUI();
  });

  // Layer Quick Toggles
  const bindLayerToggle = (id, key) => {
    $(id).addEventListener('click', () => {
      state.layers[key] = !state.layers[key];
      $(id).classList.toggle('active', state.layers[key]);
      renderCanvas();
    });
  };
  bindLayerToggle('toggle-bg', 'background');
  bindLayerToggle('toggle-chars', 'characters');
  bindLayerToggle('toggle-sb', 'storyboard');
  bindLayerToggle('toggle-onion', 'onion');

  // Keyframe Controls
  $('btn-add-kf').addEventListener('click', () => {
    const sc = getScene();
    pushHistory();
    const copyFrom = getKf();
    const newKf = JSON.parse(JSON.stringify(copyFrom));
    newKf.id = uid('kf');
    sc.keyframes.splice(state.selectedKf + 1, 0, newKf);
    state.selectedKf += 1;
    state.playTime = getKeyframeStartTime(sc, state.selectedKf);
    commit();
    toast(`Added KF ${state.selectedKf + 1}`);
  });

  $('btn-dup-kf').addEventListener('click', () => {
    const sc = getScene();
    pushHistory();
    const dup = JSON.parse(JSON.stringify(getKf()));
    dup.id = uid('kf');
    sc.keyframes.splice(state.selectedKf + 1, 0, dup);
    state.selectedKf += 1;
    commit();
    toast(`Duplicated to KF ${state.selectedKf + 1}`);
  });

  $('btn-del-kf').addEventListener('click', () => {
    const sc = getScene();
    if (sc.keyframes.length <= 1) return toast('At least 1 keyframe required');
    pushHistory();
    sc.keyframes.splice(state.selectedKf, 1);
    state.selectedKf = Math.max(0, state.selectedKf - 1);
    state.playTime = getKeyframeStartTime(sc, state.selectedKf);
    commit();
    toast('Keyframe deleted');
  });

  // Vault Upload & Filters
  $('btn-upload-asset').addEventListener('click', () => $('input-asset-files').click());
  $('input-asset-files').addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    if (!files.length) return;
    const type = $('upload-type').value;
    let saved = 0;
    for (const file of files) {
      try {
        const info = await readFileAsDataUrl(file);
        const asset = {
          id: uid('asset'),
          name: file.name.replace(/\.[^.]+$/, ''),
          type,
          mimeType: info.mimeType,
          dataUrl: info.dataUrl,
          width: info.width,
          height: info.height,
          createdAt: Date.now(),
        };
        await saveAsset(asset);
        saved += 1;
      } catch (err) {
        toast(`Failed: ${file.name}`);
      }
    }
    e.target.value = '';
    await refreshAssets();
    toast(`Saved ${saved} asset${saved === 1 ? '' : 's'} to Vault`);
  });

  document.querySelectorAll('#vault-filters button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#vault-filters button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.vaultFilter = btn.dataset.filter;
      syncVault();
    });
  });

  $('btn-export-vault').addEventListener('click', async () => {
    const payload = await exportVaultPayload();
    downloadJSON(payload, 'adbhut-studio-vault-backup.json');
    toast(`Exported ${payload.assets.length} Vault assets`);
  });

  $('btn-import-vault').addEventListener('click', () => $('input-vault-json').click());
  $('input-vault-json').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const payload = await readJSONFile(file);
      const count = await importVaultPayload(payload);
      await refreshAssets();
      renderCanvas();
      toast(`Restored ${count} Vault assets`);
    } catch (err) {
      toast(err.message || 'Vault restore failed');
    }
    e.target.value = '';
  });

  // Transform Sliders
  const bindItemSlider = (id, key, fmt) => {
    let pushed = false;
    $(id).addEventListener('pointerdown', () => {
      if (!pushed) {
        pushHistory();
        pushed = true;
      }
    });
    $(id).addEventListener('change', () => {
      pushed = false;
      scheduleSave();
    });
    $(id).addEventListener('input', (e) => {
      const item = getSelectedItem();
      if (!item) return;
      item[key] = Number(e.target.value);
      $(fmt.label).textContent = fmt.fn(item[key]);
      renderCanvas();
    });
  };
  bindItemSlider('ctrl-x', 'x', { label: 'val-x', fn: (v) => Math.round(v) });
  bindItemSlider('ctrl-y', 'y', { label: 'val-y', fn: (v) => Math.round(v) });
  bindItemSlider('ctrl-scale', 'scale', { label: 'val-scale', fn: (v) => v.toFixed(2) });
  bindItemSlider('ctrl-rot', 'rotation', { label: 'val-rot', fn: (v) => `${Math.round(v)}°` });
  bindItemSlider('ctrl-opacity', 'opacity', { label: 'val-opacity', fn: (v) => `${Math.round(v * 100)}%` });

  $('btn-flipx').addEventListener('click', () => {
    const item = getSelectedItem();
    if (!item) return;
    pushHistory();
    item.flipX = !item.flipX;
    commit();
  });

  $('btn-front').addEventListener('click', () => {
    const kf = getKf();
    const idx = kf.items.findIndex((it) => it.instanceId === state.selectedInstanceId);
    if (idx < 0 || idx === kf.items.length - 1) return;
    pushHistory();
    const [el] = kf.items.splice(idx, 1);
    kf.items.push(el);
    commit();
  });

  $('btn-back').addEventListener('click', () => {
    const kf = getKf();
    const idx = kf.items.findIndex((it) => it.instanceId === state.selectedInstanceId);
    if (idx <= 0) return;
    pushHistory();
    const [el] = kf.items.splice(idx, 1);
    kf.items.unshift(el);
    commit();
  });

  $('btn-dup-item').addEventListener('click', () => {
    const item = getSelectedItem();
    if (!item) return;
    pushHistory();
    const copy = { ...item, instanceId: uid('it'), x: item.x + 28, y: item.y + 20 };
    getKf().items.push(copy);
    state.selectedInstanceId = copy.instanceId;
    commit();
  });

  $('btn-remove-item').addEventListener('click', () => {
    const kf = getKf();
    if (!state.selectedInstanceId) return;
    pushHistory();
    kf.items = kf.items.filter((it) => it.instanceId !== state.selectedInstanceId);
    state.selectedInstanceId = kf.items[0]?.instanceId || null;
    commit();
  });

  // Storyboard Reference Controls
  $('sb-select').addEventListener('change', (e) => {
    pushHistory();
    getScene().storyboard.assetId = e.target.value || null;
    commit();
  });
  $('ctrl-sb-opacity').addEventListener('input', (e) => {
    const val = Number(e.target.value);
    getScene().storyboard.opacity = val;
    $('val-sb-opacity').textContent = `${Math.round(val * 100)}%`;
    renderCanvas();
    scheduleSave();
  });
  $('btn-sb-vis').addEventListener('click', () => {
    const sb = getScene().storyboard;
    sb.visible = !sb.visible;
    commit();
  });

  // Motion & Camera
  $('ctrl-dur').addEventListener('input', (e) => {
    getKf().duration = Number(e.target.value);
    $('val-dur').textContent = `${Number(e.target.value).toFixed(1)}s`;
    syncTimeline();
    scheduleSave();
  });
  $('ctrl-easing').addEventListener('change', (e) => {
    pushHistory();
    getKf().easing = e.target.value;
    commit();
  });

  const bindCamSlider = (id, key, label, fn) => {
    $(id).addEventListener('input', (e) => {
      const kf = getKf();
      kf.camera = kf.camera || { x: 0, y: 0, zoom: 1, shake: 0 };
      kf.camera[key] = Number(e.target.value);
      $(label).textContent = fn(kf.camera[key]);
      renderCanvas();
      scheduleSave();
    });
  };
  bindCamSlider('ctrl-camx', 'x', 'val-camx', (v) => Math.round(v));
  bindCamSlider('ctrl-camy', 'y', 'val-camy', (v) => Math.round(v));
  bindCamSlider('ctrl-camzoom', 'zoom', 'val-camzoom', (v) => `${v.toFixed(2)}×`);
  bindCamSlider('ctrl-shake', 'shake', 'val-shake', (v) => `${v.toFixed(1)}px`);

  $('btn-cam-reset').addEventListener('click', () => {
    pushHistory();
    getKf().camera = { x: 0, y: 0, zoom: 1, shake: 0 };
    commit();
  });

  // Onion Skin
  $('btn-onion-prev').addEventListener('click', () => {
    state.onionPrev = !state.onionPrev;
    $('btn-onion-prev').classList.toggle('active', state.onionPrev);
    renderCanvas();
  });
  $('btn-onion-next').addEventListener('click', () => {
    state.onionNext = !state.onionNext;
    $('btn-onion-next').classList.toggle('active', state.onionNext);
    renderCanvas();
  });
  $('ctrl-onion-op').addEventListener('input', (e) => {
    state.onionOpacity = Number(e.target.value);
    $('val-onion-op').textContent = `${Math.round(state.onionOpacity * 100)}%`;
    renderCanvas();
  });

  // Resolution
  $('ctrl-res').addEventListener('change', (e) => {
    const [w, h] = e.target.value.split('x').map(Number);
    pushHistory();
    const sc = getScene();
    sc.width = w;
    sc.height = h;
    commit();
    toast(`Canvas set to ${w}×${h}`);
  });

  // Export Actions
  $('btn-export-webm').addEventListener('click', async () => {
    const fps = Number($('ctrl-export-fps').value) || 60;
    const status = $('export-status');
    const bar = $('export-progress');
    $('btn-export-webm').disabled = true;
    bar.style.width = '0%';
    status.textContent = `Recording silent ${fps} FPS WebM...`;
    try {
      await recordSilentWebM(getScene(), imgCache, fps, (p) => {
        bar.style.width = `${Math.round(p * 100)}%`;
      });
      bar.style.width = '100%';
      status.textContent = 'WebM exported! Visual-only (no audio).';
      toast('Silent WebM downloaded');
    } catch (err) {
      status.textContent = err.message || 'WebM export failed.';
      toast(status.textContent);
    } finally {
      $('btn-export-webm').disabled = false;
    }
  });

  $('btn-export-png').addEventListener('click', async () => {
    const sc = getScene();
    const safe = (sc.name || 'scene').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    try {
      await exportSingleFramePNG(sc, imgCache, state.selectedKf, `${safe}-kf-${String(state.selectedKf + 1).padStart(3, '0')}.png`);
      toast('Current frame PNG exported');
    } catch (err) {
      toast(err.message);
    }
  });

  $('btn-export-seq').addEventListener('click', async () => {
    const status = $('export-status');
    const bar = $('export-progress');
    try {
      await exportKeyframeSequencePNGs(getScene(), imgCache, (done, total) => {
        bar.style.width = `${Math.round((done / total) * 100)}%`;
        status.textContent = `Exported PNG ${done}/${total}`;
      });
      toast('All keyframes exported as PNG');
    } catch (err) {
      toast(err.message);
    }
  });

  $('btn-export-proj').addEventListener('click', () => {
    downloadJSON(state.project, 'adbhut-studio-project.json');
    toast('Project JSON exported');
  });

  $('btn-import-proj').addEventListener('click', () => $('input-proj-json').click());
  $('input-proj-json').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await readJSONFile(file);
      if (!parsed || !Array.isArray(parsed.scenes)) throw new Error('Invalid project JSON.');
      pushHistory();
      state.project = parsed;
      state.selectedKf = 0;
      state.playTime = 0;
      state.selectedInstanceId = null;
      commit();
      toast('Project imported');
    } catch (err) {
      toast(err.message || 'Project import failed');
    }
    e.target.value = '';
  });

  $('btn-new-proj').addEventListener('click', () => {
    if (!confirm('Reset current project? (Your Vault assets remain safely stored.)')) return;
    pushHistory();
    state.project = createDefaultProject();
    state.selectedKf = 0;
    state.playTime = 0;
    state.selectedInstanceId = null;
    commit();
    toast('New blank project created');
  });

  // PWA Install Prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
  });

  $('btn-install-pwa').addEventListener('click', async () => {
    if (state.deferredInstallPrompt) {
      state.deferredInstallPrompt.prompt();
      const res = await state.deferredInstallPrompt.userChoice;
      if (res.outcome === 'accepted') toast('Installing Adbhut Studio...');
      state.deferredInstallPrompt = null;
    } else {
      $('install-modal').classList.remove('hidden');
    }
  });

  $('btn-close-install-modal').addEventListener('click', () => {
    $('install-modal').classList.add('hidden');
  });
  $('install-modal').addEventListener('click', (e) => {
    if (e.target === $('install-modal')) $('install-modal').classList.add('hidden');
  });
}

// Register Service Worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./service-worker.js').catch(() => {});
  });
}

// Boot
async function init() {
  wireEvents();
  try {
    const saved = await loadProjectFromDB();
    if (saved && Array.isArray(saved.scenes) && saved.scenes.length) {
      state.project = saved;
    }
    await refreshAssets();
  } catch (err) {
    console.warn('IndexedDB init note:', err);
  }
  syncUI();
  renderCanvas();
}

init();
