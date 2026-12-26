import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const port = 4445;
const driverUrl = `http://127.0.0.1:${port}`;
const appBinary = resolve(
  'src-tauri/target/aarch64-apple-darwin/debug/openzcad-desktop'
);
const output = [];
const app = spawn(appBinary, [], {
  env: {
    ...process.env,
    TAURI_WEBDRIVER_PORT: String(port),
    WDIO_EMBEDDED_SERVER: 'true'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
app.stdout.on('data', (chunk) => output.push(chunk.toString()));
app.stderr.on('data', (chunk) => output.push(chunk.toString()));

async function waitForDriver() {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${driverUrl}/status`);
      if (response.ok) {
        return;
      }
    } catch {
      // The debug app is still starting.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  throw new Error(
    `The embedded macOS WebDriver did not become ready.\n${output.join('')}`
  );
}

async function driverRequest(method, path, body) {
  const response = await fetch(`${driverUrl}${path}`, {
    method,
    headers:
      body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  const payload = text ? JSON.parse(text) : { value: null };
  if (!response.ok || payload?.value?.error) {
    throw new Error(
      payload?.value?.message ??
        payload?.value?.error ??
        `${method} ${path} returned ${response.status}`
    );
  }
  return payload.value;
}

async function connectToApp() {
  const deadline = Date.now() + 20_000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await driverRequest('POST', '/session', {
        capabilities: { alwaysMatch: { browserName: 'tauri' } }
      });
      if (!value?.sessionId) {
        throw new Error('The driver returned no session id.');
      }
      return value.sessionId;
    } catch (error) {
      lastError = error;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
    }
  }
  throw new Error(
    `The WebDriver started but no OpenZCAD window became available: ${lastError}\n${output.join('')}`
  );
}

async function execute(sessionId, script, args = []) {
  return driverRequest('POST', `/session/${sessionId}/execute/sync`, {
    script,
    args
  });
}

async function executeAsync(sessionId, script, args = []) {
  return driverRequest('POST', `/session/${sessionId}/execute/async`, {
    script,
    args
  });
}

async function waitForScript(sessionId, description, script, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await execute(sessionId, script)) {
        return;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
  }
  throw new Error(
    `${description} did not become ready: ${lastError ?? 'timed out'}`
  );
}

async function saveScreenshot(sessionId, fileName) {
  const base64 = await driverRequest('GET', `/session/${sessionId}/screenshot`);
  const png = Buffer.from(base64, 'base64');
  await writeFile(fileName, png);
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert.ok(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0);
}

const delay = (duration) =>
  new Promise((resolveDelay) => setTimeout(resolveDelay, duration));

function vectorDistance(left, right) {
  return Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2]);
}

async function readDisplayState(sessionId) {
  return execute(
    sessionId,
    `var canvas = document.querySelector('.viewer-host canvas');
    var rect = canvas.getBoundingClientRect();
    return {
      devicePixelRatio: window.devicePixelRatio,
      cssWidth: rect.width,
      cssHeight: rect.height,
      backingWidth: canvas.width,
      backingHeight: canvas.height
    };`
  );
}

async function setE2EPixelRatio(sessionId, value) {
  await execute(
    sessionId,
    `var canvas = document.querySelector('.viewer-host canvas');
    canvas.dispatchEvent(new CustomEvent('openzcad:e2e-pixel-ratio', {
      detail: { value: arguments[0] }
    }));
    return true;`,
    [value]
  );
  return readDisplayState(sessionId);
}

async function readInputState(sessionId) {
  return execute(
    sessionId,
    `var value = null;
    var canvas = document.querySelector('.viewer-host canvas');
    if (!canvas) return null;
    canvas.dispatchEvent(new CustomEvent('openzcad:e2e-input-state', {
      detail: { resolve: function (next) { value = next; } }
    }));
    return value;`
  );
}

async function readCameraPose(sessionId) {
  return (await readInputState(sessionId))?.camera ?? null;
}

async function waitForCameraChange(
  sessionId,
  description,
  before,
  measure,
  minimum = 0.01
) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const latest = await readCameraPose(sessionId);
    if (latest && measure(before, latest) > minimum) {
      return latest;
    }
    await delay(100);
  }
  throw new Error(`${description} did not change the live camera pose.`);
}

async function waitForObliqueCamera(sessionId) {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const camera = await readCameraPose(sessionId);
    if (camera) {
      const offset = camera.position.map(
        (coordinate, index) => coordinate - camera.target[index]
      );
      const distance = Math.hypot(...offset);
      if (
        distance > 0 &&
        offset.every((coordinate) => Math.abs(coordinate) / distance > 0.15)
      ) {
        return camera;
      }
    }
    await delay(50);
  }
  throw new Error('The production isometric view did not settle off-axis.');
}

async function dispatchPointer(sessionId, type, init) {
  return execute(
    sessionId,
    `var type = arguments[0];
    var init = arguments[1];
    var canvas = document.querySelector('.viewer-host canvas');
    if (!canvas) throw new Error('The WebGL canvas is unavailable.');
    var event = new PointerEvent(type, Object.assign({
      bubbles: true,
      cancelable: true,
      pointerType: 'mouse',
      isPrimary: true
    }, init));
    return canvas.dispatchEvent(event);`,
    [type, init]
  );
}

async function dispatchControlPointer(sessionId, type, init) {
  return execute(
    sessionId,
    `var value = null;
    var canvas = document.querySelector('.viewer-host canvas');
    if (!canvas) throw new Error('The WebGL canvas is unavailable.');
    canvas.dispatchEvent(new CustomEvent('openzcad:e2e-control-pointer', {
      detail: {
        type: arguments[0],
        init: arguments[1],
        resolve: function (next) { value = next; }
      }
    }));
    return value;`,
    [type, init]
  );
}

async function dispatchControlWheel(sessionId, init) {
  return execute(
    sessionId,
    `var canvas = document.querySelector('.viewer-host canvas');
    if (!canvas) throw new Error('The WebGL canvas is unavailable.');
    var event = new WheelEvent('wheel', Object.assign({
      bubbles: true,
      cancelable: true,
      deltaMode: WheelEvent.DOM_DELTA_PIXEL
    }, arguments[0]));
    return canvas.dispatchEvent(event);`,
    [init]
  );
}

/**
 * Q cycles the selection filter, which has no on-screen control; the viewer
 * carries the kind in force as `data-selection-filter`. Press until it names
 * the wanted kind, waiting for each step to land so a press is not skipped.
 */
async function setSelectionFilter(sessionId, kind) {
  const readKind = () =>
    execute(
      sessionId,
      `var viewer = document.querySelector('.viewer-shell');
      return viewer ? viewer.getAttribute('data-selection-filter') : null;`
    );
  for (let press = 0; press < 8; press += 1) {
    const current = await readKind();
    if (current === kind) {
      return;
    }
    // A focused field keeps its keys; the workspace takes them from the page.
    await execute(
      sessionId,
      `if (document.activeElement && document.activeElement.blur) {
        document.activeElement.blur();
      }
      var init = { key: 'q', code: 'KeyQ', bubbles: true, cancelable: true };
      document.body.dispatchEvent(new KeyboardEvent('keydown', init));
      document.body.dispatchEvent(new KeyboardEvent('keyup', init));
      return true;`
    );
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline && (await readKind()) === current) {
      await delay(50);
    }
  }
  assert.equal(
    await readKind(),
    kind,
    `Q did not set the ${kind} selection filter.`
  );
}

async function locatePickableEdge(sessionId) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const point = await executeAsync(
      sessionId,
      `var done = arguments[arguments.length - 1];
      var canvas = document.querySelector('.viewer-host canvas');
      if (!canvas) return done(null);
      var finished = false;
      var finish = function (value) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        done(value);
      };
      var timer = setTimeout(function () { finish(null); }, 1_000);
      canvas.dispatchEvent(new CustomEvent('openzcad:e2e-locate-edge', {
        detail: { resolve: finish }
      }));`
    );
    if (point) {
      return point;
    }
    await delay(200);
  }
  throw new Error('The exact model did not expose a pickable edge.');
}

/**
 * The viewport applies zoom and other eased motion one rendered frame at a
 * time. macOS marks the window hidden while the screen is locked, the
 * display sleeps or the app is occluded, and WKWebView then runs no
 * animation frames, so those checks would fail as camera assertions far
 * from the cause. Stop here instead with a message that names it.
 */
async function assertPageRendering(sessionId) {
  const deadline = Date.now() + 10_000;
  let state;
  while (Date.now() < deadline) {
    state = await executeAsync(
      sessionId,
      `var done = arguments[arguments.length - 1];
      var frames = 0;
      var report = function () {
        done({ visibility: document.visibilityState, frames: frames });
      };
      var tick = function () {
        frames += 1;
        if (frames < 3) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      setTimeout(report, 500);`
    );
    if (state?.visibility === 'visible' && state.frames > 0) {
      return;
    }
    await delay(250);
  }
  throw new Error(
    'The OpenZCAD window is not rendering ' +
      `(visibilityState ${state?.visibility ?? 'unknown'}, ` +
      `${state?.frames ?? 0} animation frames in 500 ms). ` +
      'Unlock the screen, wake the display and keep the window unobscured: ' +
      'WKWebView runs no animation frames for a hidden window, and the ' +
      'viewport checks below depend on them.'
  );
}

let sessionId;
try {
  await waitForDriver();
  sessionId = await connectToApp();

  await waitForScript(
    sessionId,
    'The application body',
    'return Boolean(document.body && document.body.textContent);'
  );
  await assertPageRendering(sessionId);
  await waitForScript(
    sessionId,
    'The Mounting Bracket demo',
    `var button = Array.from(document.querySelectorAll('button')).find(
      function (candidate) {
        return candidate.textContent.includes('Mounting Bracket');
      }
    );
    // The cards stay disabled while the start screen loads, and a click on
    // a disabled button does nothing. On a fresh launch, as on every CI
    // runner, the cards render disabled first, so wait until one is usable.
    if (!button || button.disabled) return false;
    button.click();
    return true;`
  );

  await waitForScript(
    sessionId,
    'The 3D viewport',
    `var viewport = document.querySelector('[aria-label="3D viewport"]');
    return Boolean(viewport && viewport.getBoundingClientRect().width > 0);`
  );
  await waitForScript(
    sessionId,
    'The WebGL canvas',
    `var canvas = document.querySelector('canvas');
    return Boolean(canvas && canvas.width > 0 && canvas.height > 0);`
  );

  await waitForScript(
    sessionId,
    'The exact workspace status',
    `var status = document.querySelector('[aria-label="Workspace status"]');
    return Boolean(status && status.textContent.includes('warnings'));`
  );
  // The warnings readout plus the document revision from the sync chip's
  // tooltip: the sync label itself changes as autosave settles, but the
  // revision only moves when something edits the document, so comparing this
  // before and after input still catches a gesture that mutated the model.
  // Only labelled readouts count: the unlabelled prompt span leading the
  // group is the context hint, which follows the selection and readiness.
  const documentStatusScript = `var spans = Array.from(
      document.querySelectorAll('[aria-label="Workspace status"] > span')
    );
    var readouts = spans
      .filter(function (item) {
        var label = item.querySelector('b');
        return Boolean(label) && label.textContent !== 'sync';
      })
      .map(function (item) { return item.textContent; })
      .join('');
    var syncTitle = spans
      .map(function (item) { return item.getAttribute('title') || ''; })
      .find(function (title) { return title.includes('rev '); }) || '';
    return readouts + '|' + syncTitle;`;
  const statusText = await execute(sessionId, documentStatusScript);
  assert.match(statusText, /warnings\s*0/i);
  assert.match(statusText, /rev /);
  // Check the open document itself. A label elsewhere (such as the demo
  // card) must not satisfy this check, and the title can settle after status.
  await waitForScript(
    sessionId,
    'The Mounting Bracket workspace title',
    `var title = document.querySelector('.topbar .breadcrumb strong');
    return Boolean(
      title && title.getClientRects().length &&
      getComputedStyle(title).visibility === 'visible' &&
      title.textContent.includes('Mounting Bracket')
    );`
  );

  const nativeDisplay = await readDisplayState(sessionId);
  const nativeBackingScale =
    nativeDisplay.backingWidth / nativeDisplay.cssWidth;
  const expectedNativeScale = Math.min(nativeDisplay.devicePixelRatio, 2);
  assert.ok(
    Math.abs(nativeBackingScale - expectedNativeScale) < 0.02,
    'The WebGL backing width does not match the WKWebView device scale.'
  );
  assert.ok(
    Math.abs(
      nativeDisplay.backingHeight / nativeDisplay.cssHeight -
        expectedNativeScale
    ) < 0.02,
    'The WebGL backing height does not match the WKWebView device scale.'
  );

  // Let a Retina workstation exercise the hosted-runner fallback explicitly.
  if (process.env.OPENZCAD_E2E_FORCE_1X === '1') {
    await setE2EPixelRatio(sessionId, 1);
  }

  // Some hosted macOS runners expose only a 1x virtual display. Keep the
  // native scale assertion, then raise only the E2E renderer backing store so
  // CSS-coordinate hit testing is still exercised against a 2x WebGL canvas.
  let display = await readDisplayState(sessionId);
  if (display.backingWidth / display.cssWidth < 1.98) {
    await setE2EPixelRatio(sessionId, 2);
    await waitForScript(
      sessionId,
      'The 2x WebGL backing scale',
      `var canvas = document.querySelector('.viewer-host canvas');
      var rect = canvas.getBoundingClientRect();
      return Math.abs(canvas.width / rect.width - 2) < 0.02 &&
        Math.abs(canvas.height / rect.height - 2) < 0.02;`
    );
    display = await readDisplayState(sessionId);
  }
  assert.ok(
    Math.abs(display.backingWidth / display.cssWidth - 2) < 0.02 &&
      Math.abs(display.backingHeight / display.cssHeight - 2) < 0.02,
    'The smoke test did not establish a 2x CSS-to-backing-pixel scale.'
  );

  // The embedded driver currently translates W3C pointer actions into
  // MouseEvents. OpenZCAD deliberately routes the viewport with PointerEvents,
  // so inject that WKWebView event family directly and record the real
  // setPointerCapture calls made by the production gesture router.
  await execute(
    sessionId,
    `var canvas = document.querySelector('.viewer-host canvas');
    window.__ozPointerCaptureRequests = [];
    var setPointerCapture = canvas.setPointerCapture.bind(canvas);
    canvas.setPointerCapture = function (pointerId) {
      window.__ozPointerCaptureRequests.push(pointerId);
      return setPointerCapture(pointerId);
    };
    return true;`
  );

  const inputArea = await execute(
    sessionId,
    `var rect = document.querySelector('.viewer-host canvas')
      .getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height
    };`
  );
  await waitForScript(
    sessionId,
    'The camera input probe',
    `var ready = false;
    var canvas = document.querySelector('.viewer-host canvas');
    if (canvas) {
      canvas.dispatchEvent(new CustomEvent('openzcad:e2e-input-state', {
        detail: { resolve: function () { ready = true; } }
      }));
    }
    return ready;`
  );
  await execute(
    sessionId,
    `document.querySelector('button[aria-label="Standard views"]').click();
    return true;`
  );
  await waitForScript(
    sessionId,
    'The isometric view control',
    `return Boolean(document.querySelector('button[aria-label="Isometric view (4)"]'));`
  );
  await execute(
    sessionId,
    `document.querySelector('button[aria-label="Isometric view (4)"]').click();
    return true;`
  );
  await waitForObliqueCamera(sessionId);
  const gestureStart = {
    x: inputArea.left + inputArea.width * 0.62,
    y: inputArea.top + inputArea.height * 0.48
  };

  // WKWebView reports trackpad press-drags as mouse-like PointerEvents. Shift
  // preserves the app's left-drag orbit contract; secondary drag exercises
  // pan; fine DOM_DELTA_PIXEL wheel packets match two-finger zoom input.
  const inputState = await readInputState(sessionId);
  assert.equal(
    inputState?.controlsEnabled,
    true,
    `OrbitControls is disabled before the native input smoke: ${JSON.stringify(inputState)}`
  );
  assert.equal(
    inputState?.controlState,
    -1,
    `OrbitControls is not idle before the native input smoke: ${JSON.stringify(inputState)}`
  );
  const beforeOrbit = inputState.camera;
  const orbitDown = await dispatchControlPointer(sessionId, 'pointerdown', {
    pointerId: 403,
    button: 0,
    buttons: 1,
    shiftKey: true,
    clientX: gestureStart.x,
    clientY: gestureStart.y
  });
  assert.equal(
    orbitDown?.controlState,
    0,
    `Shift-drag did not enter the OrbitControls rotate state: ${JSON.stringify(orbitDown)}`
  );
  let orbitMove;
  for (const [deltaX, deltaY] of [
    [20, 8],
    [42, 18],
    [68, 30]
  ]) {
    orbitMove = await dispatchControlPointer(sessionId, 'pointermove', {
      pointerId: 403,
      button: 0,
      buttons: 1,
      shiftKey: true,
      clientX: gestureStart.x + deltaX,
      clientY: gestureStart.y + deltaY
    });
  }
  assert.ok(
    orbitMove &&
      vectorDistance(beforeOrbit.position, orbitMove.camera.position) > 0.1,
    `Shift-drag did not move the live camera during the gesture: ${JSON.stringify({ beforeOrbit, orbitMove })}`
  );
  await dispatchControlPointer(sessionId, 'pointerup', {
    pointerId: 403,
    button: 0,
    buttons: 0,
    shiftKey: true,
    clientX: gestureStart.x + 68,
    clientY: gestureStart.y + 30
  });
  const afterOrbit = await waitForCameraChange(
    sessionId,
    'Shift-drag orbit',
    beforeOrbit,
    (before, after) => vectorDistance(before.position, after.position),
    0.1
  );

  const panDown = await dispatchControlPointer(sessionId, 'pointerdown', {
    pointerId: 404,
    button: 2,
    buttons: 2,
    clientX: gestureStart.x,
    clientY: gestureStart.y
  });
  assert.equal(
    panDown?.controlState,
    2,
    `Secondary drag did not enter the OrbitControls pan state: ${JSON.stringify(panDown)}`
  );
  for (const [deltaX, deltaY] of [
    [18, -6],
    [38, -14],
    [58, -22]
  ]) {
    await dispatchControlPointer(sessionId, 'pointermove', {
      pointerId: 404,
      button: 2,
      buttons: 2,
      clientX: gestureStart.x + deltaX,
      clientY: gestureStart.y + deltaY
    });
  }
  await dispatchControlPointer(sessionId, 'pointerup', {
    pointerId: 404,
    button: 2,
    buttons: 0,
    clientX: gestureStart.x + 58,
    clientY: gestureStart.y - 22
  });
  const afterPan = await waitForCameraChange(
    sessionId,
    'Secondary-drag pan',
    afterOrbit,
    (before, after) => vectorDistance(before.target, after.target),
    0.01
  );

  // Fine pixel deltas are a two-finger swipe, and pan. This used to zoom;
  // wheel intent is classified now, so the same event moves the framing and
  // leaves the distance to it alone.
  const distanceBeforePan = vectorDistance(afterPan.position, afterPan.target);
  for (let step = 0; step < 8; step += 1) {
    await dispatchControlWheel(sessionId, {
      clientX: gestureStart.x,
      clientY: gestureStart.y,
      deltaX: 4,
      deltaY: -12
    });
    await delay(16);
  }
  const afterWheelPan = await waitForCameraChange(
    sessionId,
    'Pixel-delta trackpad pan',
    afterPan,
    (before, after) => vectorDistance(before.target, after.target),
    0.01
  );
  assert.ok(
    Math.abs(
      vectorDistance(afterWheelPan.position, afterWheelPan.target) -
        distanceBeforePan
    ) < 0.01,
    'A two-finger swipe changed how far the camera sits from the model.'
  );

  // A pinch still zooms. Browsers report one as a wheel with ctrlKey set,
  // whether or not the key is down, on every platform including WKWebView.
  const distanceBeforeZoom = vectorDistance(
    afterWheelPan.position,
    afterWheelPan.target
  );
  for (let step = 0; step < 8; step += 1) {
    await dispatchControlWheel(sessionId, {
      clientX: gestureStart.x,
      clientY: gestureStart.y,
      deltaX: 0,
      deltaY: -12,
      ctrlKey: true
    });
    await delay(16);
  }
  const afterZoom = await waitForCameraChange(
    sessionId,
    'Pinch zoom',
    afterWheelPan,
    (before, after) =>
      Math.abs(
        vectorDistance(before.position, before.target) -
          vectorDistance(after.position, after.target)
      ),
    0.01
  );
  assert.ok(
    vectorDistance(afterZoom.position, afterZoom.target) < distanceBeforeZoom,
    'A negative-delta pinch did not zoom the camera toward the model.'
  );

  const edge = await locatePickableEdge(sessionId);
  await setSelectionFilter(sessionId, 'body');
  await dispatchPointer(sessionId, 'pointerdown', {
    pointerId: 401,
    button: 0,
    buttons: 1,
    clientX: edge.x,
    clientY: edge.y
  });
  await dispatchPointer(sessionId, 'pointerup', {
    pointerId: 401,
    button: 0,
    buttons: 0,
    clientX: edge.x,
    clientY: edge.y
  });
  await waitForScript(
    sessionId,
    'High-DPI click selection',
    // The pick's chip counts what it took; the readout names it after the
    // feature that made the picked edge, not after the part. The chip's
    // text runs its count into the kind label ("1 bodyBody"), so the count
    // has no trailing word boundary.
    `var chip = document.querySelector('.selection-callout-chip');
    var name = document.querySelector('.selection-readout .selection-callout-name');
    return Boolean(
      chip && /\\b1 body/.test(chip.textContent) &&
      name && name.textContent.trim()
    );`
  );
  assert.ok(
    (
      await execute(
        sessionId,
        'return window.__ozPointerCaptureRequests.slice();'
      )
    ).includes(401),
    'The selection press did not request WKWebView pointer capture.'
  );

  const boxFrom = {
    x: inputArea.left + inputArea.width * 0.88,
    y: inputArea.top + inputArea.height * 0.08
  };
  const boxMid = {
    x: inputArea.left + inputArea.width * 0.45,
    y: inputArea.top + inputArea.height * 0.5
  };
  // Release beyond the canvas edge to prove that the box-selection route still
  // completes after its press requested capture.
  const boxTo = {
    x: inputArea.left - 24,
    y: inputArea.top + inputArea.height * 0.92
  };
  await dispatchPointer(sessionId, 'pointerdown', {
    pointerId: 402,
    button: 0,
    buttons: 1,
    clientX: boxFrom.x,
    clientY: boxFrom.y
  });
  assert.ok(
    (
      await execute(
        sessionId,
        'return window.__ozPointerCaptureRequests.slice();'
      )
    ).includes(402),
    'The box-selection press did not request WKWebView pointer capture.'
  );
  await dispatchPointer(sessionId, 'pointermove', {
    pointerId: 402,
    button: 0,
    buttons: 1,
    clientX: boxMid.x,
    clientY: boxMid.y
  });
  await waitForScript(
    sessionId,
    'The box-selection band',
    `var band = document.querySelector('.selection-band');
    return Boolean(band && !band.hidden && band.getBoundingClientRect().width > 0);`
  );
  await dispatchPointer(sessionId, 'pointermove', {
    pointerId: 402,
    button: 0,
    buttons: 1,
    clientX: boxTo.x,
    clientY: boxTo.y
  });
  await dispatchPointer(sessionId, 'pointerup', {
    pointerId: 402,
    button: 0,
    buttons: 0,
    clientX: boxTo.x,
    clientY: boxTo.y
  });
  await waitForScript(
    sessionId,
    'Box selection',
    `var toast = document.querySelector('footer.workspace-toast:not(.hidden)');
    return Boolean(
      toast && toast.getClientRects().length &&
      getComputedStyle(toast).visibility === 'visible' &&
      toast.textContent.includes('1 body selected')
    );`
  );

  const statusAfterInputs = await execute(sessionId, documentStatusScript);
  assert.equal(
    statusAfterInputs,
    statusText,
    'Viewport input changed the exact document/kernel status.'
  );

  const artifactDir = resolve('artifacts');
  await mkdir(artifactDir, { recursive: true });
  await saveScreenshot(
    sessionId,
    resolve(artifactDir, 'macos-wkwebview-cad.png')
  );
  console.log(
    'WKWebView CAD smoke passed: exact kernel, 2x selection, capture-requested box selection, orbit, pan, and trackpad zoom.'
  );
} finally {
  if (sessionId) {
    const diagnosticDir = resolve('artifacts');
    await mkdir(diagnosticDir, { recursive: true });
    await saveScreenshot(
      sessionId,
      resolve(diagnosticDir, 'macos-wkwebview-last.png')
    ).catch(() => undefined);
    await driverRequest('DELETE', `/session/${sessionId}`).catch(
      () => undefined
    );
  }
  app.kill('SIGTERM');
}
