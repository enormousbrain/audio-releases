// Optional, on-device gesture control. All runtime/model assets are same-origin.
// Vendored with scripts/vendor-camera.mjs from @mediapipe/tasks-vision 1.2.3.
const VENDOR = new URL('./vendor/mediapipe/', import.meta.url);
const HOLD_MS = 520;
const FIST_HOLD_MS = 650;
const RELEASE_MS = 240;
const FRAME_MS = 80;
const STALE_MS = 320;
const SLOTS_READY = 'Camera ready. Hold 1–5 fingers for a slot. Close your fist for effects off.';
const LADDER_READY = 'Ladder ready. Show your palm with your thumb and index finger in view.';
const FINGERS = [[5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
const CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15],
  [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];
// The classic WASM loader uses shared initialization hooks. Serialize creation
// when a visitor quickly turns tracking off and on while assets are loading.
let detectorInitialization = Promise.resolve();

function completeLandmarks(points) {
  if (!Array.isArray(points) || points.length !== 21) return false;
  // An indexed loop also rejects sparse arrays; Array.some/every skip holes.
  for (let index = 0; index < 21; index++) {
    const point = points[index];
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)
      || (point.z !== undefined && !Number.isFinite(point.z))) return false;
  }
  return true;
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
}

function jointCosine(a, b, c) {
  const ab = [a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0)];
  const cb = [c.x - b.x, c.y - b.y, (c.z || 0) - (b.z || 0)];
  const denominator = Math.hypot(...ab) * Math.hypot(...cb);
  return denominator > 0.000001
    ? (ab[0] * cb[0] + ab[1] * cb[1] + ab[2] * cb[2]) / denominator
    : 1;
}

function fingerPose(points, [mcp, pip, dip, tip], palmLength) {
  const proximal = distance(points[mcp], points[pip]);
  const middle = distance(points[pip], points[dip]);
  const distal = distance(points[dip], points[tip]);
  if (Math.min(proximal, middle, distal) < palmLength * 0.025
    || Math.max(proximal, middle, distal) > palmLength * 1.2) return null;
  const bend = jointCosine(points[mcp], points[pip], points[dip]);
  const tipBend = jointCosine(points[pip], points[dip], points[tip]);
  const reach = distance(points[mcp], points[tip]) / (proximal + middle + distal);
  // How far the two distal bones continue along the first bone. This detects
  // a relaxed curl even when its fingertip does not touch the palm.
  const advance = ((points[tip].x - points[pip].x) * (points[pip].x - points[mcp].x)
    + (points[tip].y - points[pip].y) * (points[pip].y - points[mcp].y)
    + ((points[tip].z || 0) - (points[pip].z || 0)) * ((points[pip].z || 0) - (points[mcp].z || 0)))
    / (proximal * (middle + distal));
  const raised = bend < -0.63 && tipBend < -0.45 && reach > 0.82 && advance > 0.45
    && distance(points[0], points[tip]) > distance(points[0], points[pip]) * 1.04;
  const curled = (reach < 0.82 && advance < 0.35 && bend > -0.8)
    || (reach < 0.75 && tipBend > -0.65);
  // A relaxed finger may count as not raised in a numbered pose. Clean still
  // requires the original, tighter closed-fist evidence for every finger.
  const closed = bend > -0.35
    && distance(points[0], points[tip]) < distance(points[0], points[pip]) * 1.08
    && distance(points[tip], points[mcp]) < proximal * 1.8;
  return { state: raised ? 1 : curled || closed ? 0 : null, closed, reach, bend };
}

function thumbPose(points, palmWidth, palmLength) {
  const radial = {
    x: (points[5].x - points[17].x) / palmWidth,
    y: (points[5].y - points[17].y) / palmWidth,
    z: ((points[5].z || 0) - (points[17].z || 0)) / palmWidth,
  };
  const side = (points[4].x - points[5].x) * radial.x
    + (points[4].y - points[5].y) * radial.y
    + ((points[4].z || 0) - (points[5].z || 0)) * radial.z;
  const height = ((points[4].x - points[5].x) * (points[9].x - points[0].x)
    + (points[4].y - points[5].y) * (points[9].y - points[0].y)
    + ((points[4].z || 0) - (points[5].z || 0)) * ((points[9].z || 0) - (points[0].z || 0))) / palmLength;
  const lengths = [distance(points[1], points[2]), distance(points[2], points[3]), distance(points[3], points[4])];
  if (lengths.some(length => length < palmLength * 0.025 || length > palmLength * 1.2)) return null;
  const reach = distance(points[1], points[4]) / lengths.reduce((total, length) => total + length, 0);
  const bend = jointCosine(points[2], points[3], points[4]);
  const fromMiddle = distance(points[4], points[9]) / palmWidth;
  const raised = bend < -0.45 && jointCosine(points[1], points[2], points[3]) < 0.25
    && reach > 0.75 && side > palmWidth * 0.25 && fromMiddle > 0.75;
  // A thumb resting across the palm or folded beside the index knuckle is not
  // a fifth finger. It need not be squeezed into the center of the hand.
  const resting = (side < palmWidth * 0.2 && fromMiddle < 1.1 && height < palmLength * 0.4)
    || (side < palmWidth * 0.42 && height < palmLength * 0.05 && bend > -0.45 && reach < 0.8);
  const closed = fromMiddle < 0.7 && (bend > -0.55 || side < palmWidth * 0.1);
  return { state: raised ? 1 : resting || closed ? 0 : null, closed, fromMiddle };
}

// Both modes require a complete, visible palm at a usable scale.
function handGeometry(landmarks, worldLandmarks, aspect) {
  if (!completeLandmarks(landmarks)) return null;
  if (landmarks.some(point => point.x < 0.01 || point.x > 0.99 || point.y < 0.01 || point.y > 0.99)) return null;
  // Tiny, edge-on or clipped hands cannot safely trigger effects bypass.
  if (Math.hypot(landmarks[0].x - landmarks[9].x, landmarks[0].y - landmarks[9].y) < 0.055
    || Math.hypot(landmarks[5].x - landmarks[17].x, landmarks[5].y - landmarks[17].y) < 0.045) return null;
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const projected = landmarks.map(point => ({ x: point.x * ratio, y: point.y, z: 0 }));
  const projectedWidth = distance(projected[5], projected[17]), projectedLength = distance(projected[0], projected[9]);
  if (projectedWidth / projectedLength < 0.35 || projectedWidth / projectedLength > 2.8) return null;
  const hasWorld = worldLandmarks != null;
  // Missing world coordinates may use normalized landmarks. A supplied but
  // incomplete/invalid world pose must not be mistaken for a valid fallback.
  if (hasWorld && !completeLandmarks(worldLandmarks)) return null;
  const points = hasWorld
    ? worldLandmarks
    : landmarks.map(point => ({ x: point.x * ratio, y: point.y, z: (point.z || 0) * ratio }));
  const palmWidth = distance(points[5], points[17]);
  const palmLength = distance(points[0], points[9]);
  if (!Number.isFinite(palmWidth) || !Number.isFinite(palmLength) || palmWidth < 0.00001 || palmLength < 0.00001
    || palmWidth / palmLength < 0.45 || palmWidth / palmLength > 2.2) return null;
  return { points, palmWidth, palmLength, hasWorld, projected, projectedWidth, projectedLength };
}

// Count all five fingers, including the thumb. Raised/resting classifications
// use finger geometry, not screen-up or handedness. Ambiguous or incomplete
// landmarks remain null; only a separate deliberate-fist test can return zero.
function classifyGesture(landmarks, worldLandmarks, aspect) {
  const hand = handGeometry(landmarks, worldLandmarks, aspect);
  if (!hand) return null;
  const { points, palmWidth, palmLength, hasWorld, projected, projectedWidth, projectedLength } = hand;
  const fingers = FINGERS.map(indices => {
    const pose = fingerPose(points, indices, palmLength);
    if (!pose || pose.state !== null || !hasWorld) return pose;
    // Depth estimates for partly hidden curled fingers can be noisy. A clear
    // image-space pose may resolve uncertainty only when 3-D reach agrees;
    // projection alone cannot turn a foreshortened pointing finger into a fist.
    const imagePose = fingerPose(projected, indices, projectedLength);
    if (imagePose?.state === 0 && pose.reach < 0.86) return { ...pose, state: 0 };
    if (imagePose?.state === 1 && pose.reach > 0.8 && pose.bend < -0.45) return { ...pose, state: 1 };
    return pose;
  });
  if (fingers.some(pose => !pose || pose.state === null)) return null;
  let thumb = thumbPose(points, palmWidth, palmLength);
  if (!thumb) return null;
  if (thumb.state === null && hasWorld && thumb.fromMiddle < 1.25) {
    const imageThumb = thumbPose(projected, projectedWidth, projectedLength);
    if (imageThumb?.state === 0) thumb = { ...thumb, state: 0 };
  }
  if (thumb.state === null) return null;
  const count = fingers.reduce((total, pose) => total + pose.state, thumb.state);
  return count > 0 || (thumb.closed && fingers.every(pose => pose.closed)) ? count : null;
}

// Continuous gestures can pass through poses with no definite finger count.
// Measure spread in palm units so changing distance from the camera is benign.
function ladderPosition(landmarks, worldLandmarks, aspect, previous) {
  const hand = handGeometry(landmarks, worldLandmarks, aspect);
  if (!hand) return null;
  const { points, palmWidth, palmLength } = hand;
  if (!thumbPose(points, palmWidth, palmLength) || !fingerPose(points, FINGERS[0], palmLength)) return null;
  const spread = distance(points[4], points[8]) / Math.sqrt(palmWidth * palmLength);
  if (!Number.isFinite(spread) || spread > 3) return null;
  // Use the middle of the palm, independent of extended fingertips. Mirror
  // horizontal movement once to match the selfie preview.
  const center = axis => (4 * landmarks[0][axis] + landmarks[5][axis] + landmarks[9][axis]
    + landmarks[13][axis] + landmarks[17][axis]) / 8;
  const smooth = (value, prior) => {
    const next = Math.min(1, Math.max(0, value));
    if (prior == null) return next;
    if (Math.abs(next - prior) < 0.006) return next === 0 || next === 1 ? next : prior;
    return prior + 0.58 * (next - prior);
  };
  return {
    height: smooth((0.82 - center('y')) / 0.54, previous?.height),
    spread: smooth((spread - 0.08) / 1.3, previous?.spread),
    morph: smooth((0.85 - center('x')) / 0.7, previous?.morph),
  };
}

function hasWebGL() {
  // MediaPipe needs a GL context for image input even with the CPU delegate.
  // Check before importing/fetching the large runtime or requesting a camera.
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function failureMessage(error) {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') {
    return 'Camera access was not allowed. Enable it in your browser or use the preset buttons.';
  }
  if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError') {
    return 'No usable camera was found. The preset buttons still work.';
  }
  if (error?.name === 'NotReadableError' || error?.name === 'AbortError') {
    return 'The camera could not start. Close other camera apps, then try again.';
  }
  return 'Hand tracking could not load. Try again, or use the preset buttons.';
}

/**
 * Optional camera controller. start() returns true once tracking is running,
 * false after cancellation/failure. No camera or model work occurs on creation.
 * onGesture receives 1..5 for performance slots and 0 only for a closed fist.
 * setLadderMode(true) replaces cue detection with onLadder({cutoff, resonance,
 * morph}). A null reading releases the temporary performance override.
 * onProgress receives {gesture: null|0|1|2|3|4|5, progress: 0..1}; null clears.
 * A new stable pose can follow another without lowering the hand. An unchanged
 * pose triggers once; lowering the hand rearms that same pose.
 * The video is mirrored here. The overlay already mirrors its coordinates, so
 * the canvas must not receive a second CSS scaleX(-1).
 */
export function createGestureCamera({ video, canvas, onGesture, onStatus, onProgress, onLadder } = {}) {
  if (!video) throw new TypeError('A video element is required for camera gestures.');
  let generation = 0;
  let active = false;
  let disposed = false;
  let pending = null;
  let detector = null;
  let stream = null;
  let animation = 0;
  let lastFrameAt = -Infinity;
  let lastVideoTime = -1;
  let candidate = null;
  let candidateSince = 0;
  let latched = null;
  let releaseSince = null;
  let ladderMode = false;
  let position = null;
  let lastStatus = '';
  const closedDetectors = new WeakSet();
  const originalTransform = video.style.transform;
  const originalCanvasTransform = canvas?.style.transform;
  const context = canvas?.getContext('2d') || null;

  function status(state, message) {
    const key = `${state}:${message}`;
    if (key === lastStatus) return;
    lastStatus = key;
    onStatus?.({ state, message });
  }

  function clearOverlay() {
    if (context) context.clearRect(0, 0, canvas.width, canvas.height);
  }

  function releaseLadder() {
    if (!position) return;
    position = null;
    onLadder?.(null);
  }

  function resetPose() {
    releaseLadder();
    candidate = null;
    candidateSince = 0;
    latched = null;
    releaseSince = null;
    onProgress?.({ gesture: null, progress: 0 });
    clearOverlay();
  }

  function setLadderMode(enabled) {
    if (disposed || ladderMode === Boolean(enabled)) return;
    ladderMode = Boolean(enabled);
    resetPose();
    if (active) status('ready', ladderMode ? LADDER_READY : SLOTS_READY);
  }

  function closeDetector(instance) {
    if (instance && !closedDetectors.has(instance)) {
      closedDetectors.add(instance);
      try { instance.close(); } catch { /* Already released by a failed initialization. */ }
    }
  }

  function stopStream(value) {
    value?.getTracks().forEach(track => track.stop());
  }

  function release() {
    cancelAnimationFrame(animation);
    animation = 0;
    active = false;
    stopStream(stream);
    stream = null;
    closeDetector(detector);
    detector = null;
    video.pause();
    video.srcObject = null;
    lastFrameAt = -Infinity;
    lastVideoTime = -1;
    resetPose();
  }

  function stop() {
    generation += 1;
    pending = null;
    release();
    status('off', 'Camera off.');
  }

  function drawHand(landmarks, progress) {
    if (!context) return;
    const width = canvas.clientWidth || video.videoWidth || 320;
    const height = canvas.clientHeight || video.videoHeight || 240;
    const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);
    if (!completeLandmarks(landmarks)) return;
    // Match object-fit: cover on the preview, including its mirrored image.
    const sourceWidth = video.videoWidth || 640;
    const sourceHeight = video.videoHeight || 480;
    const scale = Math.max(width / sourceWidth, height / sourceHeight);
    const offsetX = (width - sourceWidth * scale) / 2;
    const offsetY = (height - sourceHeight * scale) / 2;
    const points = landmarks.map(point => ({
      x: offsetX + (1 - point.x) * sourceWidth * scale,
      y: offsetY + point.y * sourceHeight * scale,
    }));
    context.strokeStyle = latched !== null && candidate === latched ? '#bcf4a2' : '#ff9a51';
    context.fillStyle = latched !== null && candidate === latched ? '#bcf4a2' : '#fff3df';
    context.lineWidth = 1.7;
    context.globalAlpha = 0.85;
    context.beginPath();
    for (const [a, b] of CONNECTIONS) {
      context.moveTo(points[a].x, points[a].y);
      context.lineTo(points[b].x, points[b].y);
    }
    context.stroke();
    if (position) {
      context.strokeStyle = '#bcf4a2';
      context.lineWidth = 3;
      context.beginPath();
      context.moveTo(points[4].x, points[4].y);
      context.lineTo(points[8].x, points[8].y);
      context.stroke();
    }
    for (const point of points) {
      context.beginPath();
      context.arc(point.x, point.y, 2.3, 0, Math.PI * 2);
      context.fill();
    }
    if (progress > 0 && candidate !== null) {
      context.lineWidth = 3;
      context.beginPath();
      context.arc(points[0].x, points[0].y, 13, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2);
      context.stroke();
    }
    context.globalAlpha = 1;
  }

  function trackGesture(gesture, hasHand, timestamp) {
    if (gesture === null) {
      candidate = null;
      candidateSince = 0;
      releaseSince ??= timestamp;
      if (timestamp - releaseSince >= RELEASE_MS) latched = null;
      onProgress?.({ gesture: null, progress: 0 });
      status(hasHand ? 'tracking' : 'ready', hasHand
        ? 'Face your palm forward. Hold your raised fingers steady; the others can curl naturally.'
        : SLOTS_READY);
      return 0;
    }
    releaseSince = null;
    if (gesture === latched) {
      candidate = gesture;
      status('tracking', gesture === 0 ? 'Effects off. Show a new pose to select a slot.' : `Slot ${gesture} cued. Show a new pose to change slots.`);
      onProgress?.({ gesture, progress: 1 });
      return 1;
    }
    if (gesture !== candidate) {
      candidate = gesture;
      candidateSince = timestamp;
    }
    const progress = Math.min(1, (timestamp - candidateSince) / (gesture === 0 ? FIST_HOLD_MS : HOLD_MS));
    onProgress?.({ gesture, progress });
    if (progress >= 1) {
      latched = gesture;
      status('tracking', gesture === 0 ? 'Effects off. Show a new pose to select a slot.' : `Slot ${gesture} cued. Show a new pose to change slots.`);
      onGesture?.(gesture);
    } else {
      status('tracking', gesture === 0 ? 'Hold your closed fist steady…' : `Hold ${gesture} ${gesture === 1 ? 'finger' : 'fingers'} steady…`);
    }
    return progress;
  }

  function frame(timestamp, run) {
    if (!active || run !== generation) return;
    if (position && timestamp - lastFrameAt > STALE_MS) {
      releaseLadder();
      clearOverlay();
      status('ready', 'Ladder paused. Waiting for fresh camera frames.');
    }
    if (timestamp - lastFrameAt >= FRAME_MS && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
      if (timestamp - lastFrameAt > STALE_MS) {
        // A stalled/hidden feed does not count toward a stable hold.
        candidate = null;
        candidateSince = timestamp;
      }
      lastFrameAt = timestamp;
      lastVideoTime = video.currentTime;
      try {
        const result = detector.detectForVideo(video, timestamp);
        const hand = result?.landmarks?.[0];
        const world = result?.worldLandmarks?.[0];
        const aspect = (video.videoWidth || 640) / (video.videoHeight || 480);
        if (ladderMode) {
          const next = ladderPosition(hand, world, aspect, position);
          if (next) {
            position = next;
            onLadder?.({ cutoff: 250 * 24 ** next.height, resonance: 0.85 * next.spread, morph: next.morph });
            status('tracking', 'Tracking your palm. The green line follows your finger spread.');
          } else {
            releaseLadder();
            status('ready', LADDER_READY);
          }
          drawHand(hand, 0);
        } else {
          const gesture = classifyGesture(hand, world, aspect);
          drawHand(hand, trackGesture(gesture, Boolean(hand), timestamp));
        }
      } catch (error) {
        generation += 1;
        release();
        status('error', failureMessage(error));
        return;
      }
    }
    animation = requestAnimationFrame(next => frame(next, run));
  }

  async function startRun(run) {
    let ownDetector = null;
    let ownStream = null;
    const cancelled = () => disposed || run !== generation;
    try {
      if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        status('error', 'Camera gestures need a supported browser on HTTPS. The preset buttons still work.');
        return false;
      }
      if (!hasWebGL()) {
        status('error', 'Camera gestures need WebGL, which is unavailable in this browser. The performance buttons still work.');
        return false;
      }
      status('loading', 'Loading hand tracking…');
      const { FilesetResolver, HandLandmarker } = await import(new URL('vision_bundle.mjs', VENDOR).href);
      if (cancelled()) return false;
      // The explicit classic-loader setting matches the pair copied by the vendor script.
      const files = await FilesetResolver.forVisionTasks(new URL('wasm', VENDOR).href, false);
      if (cancelled()) return false;
      const options = {
        baseOptions: { modelAssetPath: new URL('hand_landmarker.task', VENDOR).href, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numHands: 1,
        minHandDetectionConfidence: 0.65,
        minHandPresenceConfidence: 0.65,
        minTrackingConfidence: 0.65,
      };
      const initialization = detectorInitialization.then(async () => {
        if (cancelled()) return null;
        try {
          return await HandLandmarker.createFromOptions(files, options);
        } catch (error) {
          if (cancelled()) return null;
          // Some devices cannot create a second GPU context alongside Three.js.
          return HandLandmarker.createFromOptions(files, {
            ...options, baseOptions: { ...options.baseOptions, delegate: 'CPU' },
          });
        }
      });
      detectorInitialization = initialization.then(() => undefined, () => undefined);
      ownDetector = await initialization;
      if (cancelled() || !ownDetector) {
        closeDetector(ownDetector);
        return false;
      }
      detector = ownDetector;
      status('loading', 'Waiting for camera access…');
      ownStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
      });
      // Permission requests cannot be cancelled. Release a late stream immediately.
      if (cancelled()) {
        stopStream(ownStream);
        closeDetector(ownDetector);
        return false;
      }
      stream = ownStream;
      for (const track of ownStream.getVideoTracks()) {
        track.addEventListener('ended', () => {
          if (!cancelled()) {
            generation += 1;
            pending = null;
            release();
            status('error', 'The camera stopped. Enable camera gestures again to reconnect.');
          }
        }, { once: true });
      }
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.style.transform = 'scaleX(-1)';
      if (canvas) canvas.style.transform = 'none';
      video.srcObject = ownStream;
      await video.play();
      if (cancelled()) {
        stopStream(ownStream);
        closeDetector(ownDetector);
        return false;
      }
      resetPose();
      active = true;
      status('ready', ladderMode ? LADDER_READY : SLOTS_READY);
      animation = requestAnimationFrame(timestamp => frame(timestamp, run));
      return true;
    } catch (error) {
      stopStream(ownStream);
      closeDetector(ownDetector);
      if (!cancelled()) {
        release();
        status('error', failureMessage(error));
      }
      return false;
    }
  }

  function start() {
    if (disposed) return Promise.resolve(false);
    if (active) return Promise.resolve(true);
    if (pending) return pending;
    const run = ++generation;
    const operation = startRun(run);
    pending = operation;
    operation.finally(() => {
      if (run === generation) pending = null;
    });
    return operation;
  }

  function onVisibilityChange() {
    if (document.hidden && (active || pending)) stop();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stop();
    window.removeEventListener('pagehide', stop);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    video.style.transform = originalTransform;
    if (canvas) canvas.style.transform = originalCanvasTransform || '';
  }

  window.addEventListener('pagehide', stop);
  document.addEventListener('visibilitychange', onVisibilityChange);
  return { start, stop, setLadderMode, dispose, get active() { return active; } };
}
