// Adbhut Studio — Visual-Only Export Utilities (JSON, PNG frames, Silent WebM)
// Zero audio tracks, zero limits, zero server uploads.

import { getSceneDuration, renderFrame, sampleSceneAtTime } from './engine.js';

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadJSON(data, filename) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  triggerDownload(blob, filename);
}

export function readJSONFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        resolve(JSON.parse(String(reader.result)));
      } catch (err) {
        reject(new Error('Invalid JSON file.'));
      }
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

export async function exportSingleFramePNG(scene, imgCache, kfIndex, filename) {
  const off = document.createElement('canvas');
  off.width = scene.width || 1280;
  off.height = scene.height || 720;
  const ctx = off.getContext('2d');
  renderFrame(ctx, off.width, off.height, scene, imgCache, null, {
    isExport: true,
    selectedKeyframeIndex: kfIndex,
    showGuides: false,
    showStoryboard: false,
    layers: { background: true, characters: true, storyboard: false, onion: false },
  });
  const blob = await new Promise((res) => off.toBlob(res, 'image/png'));
  if (!blob) throw new Error('PNG encoding failed.');
  triggerDownload(blob, filename);
}

export async function exportKeyframeSequencePNGs(scene, imgCache, onProgress) {
  const safeName = (scene.name || 'scene').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const total = scene.keyframes.length;
  for (let i = 0; i < total; i++) {
    const num = String(i + 1).padStart(3, '0');
    await exportSingleFramePNG(scene, imgCache, i, `${safeName}-kf-${num}.png`);
    if (onProgress) onProgress(i + 1, total);
    // Small pause helps mobile browsers allow multiple sequential downloads
    await new Promise((r) => setTimeout(r, 220));
  }
}

export async function recordSilentWebM(scene, imgCache, fps = 60, onProgress) {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('MediaRecorder is not supported in this browser.');
  }

  const off = document.createElement('canvas');
  off.width = scene.width || 1280;
  off.height = scene.height || 720;
  const ctx = off.getContext('2d');

  // Ensure all assets used in the scene are ready
  const ids = new Set();
  for (const kf of scene.keyframes) {
    if (kf.background?.assetId) ids.add(kf.background.assetId);
    for (const it of kf.items) ids.add(it.assetId);
  }
  await Promise.all([...ids].map((id) => imgCache.ensureLoaded(id)));

  const mimeCandidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
  const stream = off.captureStream(fps);
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 6_000_000 } : undefined);
  const chunks = [];

  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const duration = Math.max(0.2, getSceneDuration(scene));

  const done = new Promise((resolve, reject) => {
    recorder.onstop = () => {
      const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
      const safeName = (scene.name || 'adbhut-scene').toLowerCase().replace(/[^a-z0-9]+/g, '-');
      triggerDownload(blob, `${safeName}-silent-${fps}fps.webm`);
      stream.getTracks().forEach((t) => t.stop());
      resolve(blob);
    };
    recorder.onerror = (e) => reject(e.error || new Error('Recording failed.'));
  });

  // Render initial frame before starting recorder
  renderFrame(ctx, off.width, off.height, scene, imgCache, sampleSceneAtTime(scene, 0), {
    isExport: true,
    timeSec: 0,
    playing: true,
    showGuides: false,
    showStoryboard: false,
    layers: { background: true, characters: true, storyboard: false, onion: false },
  });

  recorder.start();
  const startTime = performance.now();

  await new Promise((resolve) => {
    function tick(now) {
      const elapsed = (now - startTime) / 1000;
      const t = Math.min(duration, elapsed);
      const sample = sampleSceneAtTime(scene, t);
      renderFrame(ctx, off.width, off.height, scene, imgCache, sample, {
        isExport: true,
        timeSec: t,
        playing: true,
        showGuides: false,
        showStoryboard: false,
        layers: { background: true, characters: true, storyboard: false, onion: false },
      });
      if (onProgress) onProgress(Math.min(1, t / duration));
      if (elapsed < duration) {
        requestAnimationFrame(tick);
      } else {
        resolve();
      }
    }
    requestAnimationFrame(tick);
  });

  // Hold final frame slightly so encoder flushes cleanly
  await new Promise((r) => setTimeout(r, 120));
  recorder.stop();
  return done;
}
