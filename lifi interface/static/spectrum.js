(() => {
  const view = document.querySelector("#spectrum");
  const canvas = view.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const closeForm = view.querySelector('form[method="dialog"]');
  const pause = view.querySelector("#spectrum-pause");
  const statusLine = view.querySelector("#spectrum-status");
  const measurementLine = view.querySelector("#spectrum-measurement");
  const info = view.querySelector("#spectrum-sample");
  const caption = view.querySelector("#spectrum-caption");
  const decoder = view.querySelector("#spectrum-decoder");
  const decodedBits = view.querySelector("#spectrum-bits");
  const clock = view.querySelector("#spectrum-time");
  const clockLabel = view.querySelector("#spectrum-time-label");
  const clockValue = view.querySelector("#spectrum-time-value");
  const output = view.querySelector("#spectrum-progress");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const number = new Intl.NumberFormat("fr");

  const GHOST_MS = 550;
  const SETTLE_MS = 1200;
  const FLIGHT_MS = 950;
  const DECODE_HOLD_MS = 650;

  let role;
  let decoderCells = [];
  let decodedCount = 0;
  let latest;
  let currentFrameKey = "";
  let frameSlices = [];
  let frameSliceCursor = 0;
  let observation = null;
  let ghost = null;
  let ghostElapsed = GHOST_MS;
  let elapsed = 0;
  let idleClock = 0;
  let settleElapsed = SETTLE_MS;
  let settleOrigin = null;
  let previous = 0;
  let frame = 0;
  let paused = false;
  let width = 0;
  let height = 0;
  let supportsDisplayTransition;

  function canTransitionDisplay() {
    if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
    if (!window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) {
      return false;
    }
    const probe = document.createElement("div");
    probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = "none";
    supportsDisplayTransition = getComputedStyle(probe).display === "block";
    probe.remove();
    return supportsDisplayTransition;
  }

  function supportsTopLayerExit() {
    return window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay();
  }

  async function closeTopLayer(element) {
    if (!element.open) return;
    if (!supportsTopLayerExit()) {
      element.setAttribute("data-closing", "");
      const animations = element.getAnimations({ subtree: true });
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map(a => a.finished)),
          new Promise(resolve => setTimeout(resolve, 1200)),
        ]);
      }
      if (!element.hasAttribute("data-closing")) return;
      element.removeAttribute("data-closing");
    }
    if (element.open) element.close();
  }

  function windowByteCount() {
    return width >= 600 ? 2 : 1;
  }

  function traceDurationMs(obs = observation) {
    return obs?.bytes.length >= 2 ? 3600 : 2800;
  }

  function replayDurationMs(obs = observation) {
    return traceDurationMs(obs) + FLIGHT_MS + DECODE_HOLD_MS;
  }

  function resetDecoder(obs) {
    decoder.hidden = role !== "rx" || !obs;
    decodedCount = 0;
    decodedBits.replaceChildren();
    decoderCells = [];
    if (decoder.hidden) return;
    for (const byte of obs.bytes) {
      const row = document.createElement("span");
      row.className = "spectrum-byte";
      for (let bit = 0; bit < 8; bit++) {
        const cell = document.createElement("span");
        cell.className = "spectrum-bit";
        cell.textContent = "·";
        cell.setAttribute("aria-label", "Bit en attente");
        row.append(cell);
        decoderCells.push(cell);
      }
      decodedBits.append(row);
    }
  }

  function renderDecoder() {
    if (decoder.hidden || !observation) return;
    const { levels } = observation;
    const halfPeriod = traceDurationMs() / levels.length;
    const arrived = Math.min(levels.length, Math.max(0, Math.floor((elapsed - FLIGHT_MS) / halfPeriod)));
    const ready = Math.floor(arrived / 2);
    for (; decodedCount < ready; decodedCount++) {
      const first = levels[decodedCount * 2];
      const second = levels[decodedCount * 2 + 1];
      const value = first === second ? "?" : String(first);
      const cell = decoderCells[decodedCount];
      cell.textContent = value;
      cell.toggleAttribute("data-ready", value !== "?");
      cell.setAttribute("aria-label", "Bit " + (decodedCount + 1) + " : " + value);
    }
  }

  function normalizeIncomingBytes(incoming) {
    if (Array.isArray(incoming.bytes) && incoming.bytes.length > 0) {
      return incoming.bytes.map(b => Number(b) & 0xff);
    }
    if (Number.isFinite(incoming.byte)) {
      return [Number(incoming.byte) & 0xff];
    }
    return [];
  }

  function buildSlices(bytes, count) {
    if (bytes.length <= count) return [bytes.slice()];
    const slices = [];
    for (let i = 0; i < bytes.length; i += count) {
      const end = i + count;
      if (end <= bytes.length) {
        slices.push(bytes.slice(i, end));
      } else {
        slices.push(bytes.slice(Math.max(0, bytes.length - count), bytes.length));
      }
    }
    return slices;
  }

  function hasMixedBits(bytes) {
    let seenZero = false;
    let seenOne = false;
    for (const byte of bytes) {
      if (byte !== 0) seenOne = true;
      if (byte !== 0xff) seenZero = true;
      if (seenZero && seenOne) return true;
    }
    return false;
  }

  function createObservation(sequence, bytes) {
    const bits = [];
    const levels = [];
    for (const byte of bytes) {
      for (let bit = 7; bit >= 0; bit--) {
        const value = (byte >> bit) & 1;
        bits.push(value);
        // emetteur.ino convention: bit 1 = ON -> OFF [1, 0], bit 0 = OFF -> ON [0, 1]
        if (value === 1) levels.push(1, 0);
        else levels.push(0, 1);
      }
    }
    return { sequence, bytes, bits, levels };
  }

  function formatHexBytes(bytes) {
    return bytes.map(b => "0x" + b.toString(16).padStart(2, "0").toUpperCase()).join(" ");
  }

  function applyObservation(obs, resetSweep = true) {
    if (observation && resetSweep) {
      ghost = {
        levels: observation.levels,
        bits: observation.bits,
        bytes: observation.bytes,
      };
      ghostElapsed = reduced.matches ? GHOST_MS : 0;
    }
    observation = obs;
    resetDecoder(obs);
    const duration = replayDurationMs(obs);
    if (resetSweep) {
      elapsed = reduced.matches ? duration : 0;
      previous = 0;
    } else {
      elapsed = Math.min(elapsed, duration);
    }
    info.textContent = "Trame " + number.format(obs.sequence) + " · " + formatHexBytes(obs.bytes);
    caption.textContent = role === "tx"
      ? "Trajet au ralenti · octets confirmés par USB"
      : "Trajet au ralenti · octets reçus";
  }

  function stroke(points, color, weight) {
    if (points.length < 2) return;
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.strokeStyle = color;
    ctx.lineWidth = weight;
    ctx.stroke();
  }

  function trace(levels, x, unit, high, low, steps) {
    if (!levels.length || steps <= 0) return [];
    let y = levels[0] ? high : low;
    const points = [[x, y]];
    for (let index = 0; index < levels.length && index < steps; index++) {
      const remaining = Math.min(steps - index, 1);
      const next = levels[index] ? high : low;
      const change = next === y ? 0 : 0.28;
      points.push([x, change ? y + (next - y) * Math.min(remaining / change, 1) : next]);
      if (remaining > change) {
        points.push([x + unit * (remaining - change) / (1 - change), next]);
      }
      x += unit;
      y = next;
    }
    return points;
  }

  function computeLayout() {
    const left = Math.max(44, width * 0.065);
    const right = width - Math.max(18, width * 0.04);
    const high = Math.max(70, height * 0.49);
    const low = Math.min(height - 25, height * 0.79);
    const mid = (high + low) / 2;
    return { left, right, high, low, mid, rail: Math.max(34, high * .43) };
  }

  function drawRails(layout, railAlpha = 1) {
    const { left, right, high, low, mid } = layout;
    ctx.save();
    ctx.globalAlpha = railAlpha;
    stroke([[left, high], [right, high]], "#443227", 1);
    stroke([[left, low], [right, low]], "#443227", 1);
    ctx.setLineDash([4, 6]);
    stroke([[left, mid], [right, mid]], "#2d221b", 1);
    ctx.setLineDash([]);

    ctx.font = '600 10px "Cascadia Mono", Consolas, monospace';
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(215, 187, 171, 0.48)";
    ctx.fillText("ON", left - 10, high);
    ctx.fillText("OFF", left - 10, low);
    ctx.restore();
  }

  function drawOpticalPath(layout) {
    const { left, right, rail: y } = layout;
    const span = right - left;
    const halfPeriod = observation ? traceDurationMs() / observation.levels.length : 0;
    stroke([[left, y], [right, y]], "#77513a", 1.5);

    let emitting = false;
    let arriving = false;
    if (observation) {
      const levels = observation.levels;
      const clamp = value => Math.max(0, Math.min(1, value));
      const still = reduced.matches;
      const arrivalIndex = Math.floor((elapsed - FLIGHT_MS) / halfPeriod);
      const emissionIndex = Math.floor(elapsed / halfPeriod);
      emitting = levels[emissionIndex] === 1;
      arriving = role === "rx" && levels[arrivalIndex] === 1;
      const color = ctx.createLinearGradient(left, 0, right, 0);
      color.addColorStop(0, "#ff9c5c");
      color.addColorStop(1, role === "rx" ? "#a5e0cb" : "#ffd3a0");
      for (let index = 0; index < levels.length; index++) {
        if (!levels[index]) continue;
        const front = still ? (index + 1) / levels.length : clamp((elapsed - index * halfPeriod) / FLIGHT_MS);
        const tail = still ? index / levels.length : clamp((elapsed - (index + 1) * halfPeriod) / FLIGHT_MS);
        const x1 = left + tail * span;
        const x2 = left + front * span;
        if (x2 <= x1 + 1) continue;
        const path = [[x1, y], [x2, y]];
        stroke(path, "#e07d3640", 18);
        stroke(path, color, 5);
        stroke(path, "#fff0da", 1);
      }
    }

    for (const [x, label, active, sensor] of [
      [left, "LED", emitting, false], [right, "CAPTEUR", arriving, true],
    ]) {
      ctx.fillStyle = active ? (sensor ? "#a5e0cb" : "#ffd2a3") : "#221a16";
      ctx.strokeStyle = sensor && role === "rx" ? "#86b6a7" : "#bd855d";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(x - 8, y - 10, 16, 20, sensor ? 3 : 7);
      ctx.fill();
      ctx.stroke();
      ctx.font = '600 10px "Cascadia Mono", Consolas, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillStyle = "#d7bbab";
      ctx.fillText(label, x, y - 15);
    }
  }

  function drawNonDataPhase(phase, layout) {
    const { left, right, high, low, mid } = layout;
    const span = right - left;

    if (phase === "connecting" || phase === "waiting") {
      drawRails(layout, .65);
      return;
    }

    if (phase === "emitted" || phase === "saved") {
      drawRails(layout, .45);
      const t = Math.min(settleElapsed / SETTLE_MS, 1);
      const eased = 1 - (1 - t) ** 3;
      const isReceived = phase === "saved";
      const tint = isReceived ? "#b2e2cf" : "#ffd3a2";
      if (settleOrigin && eased < 1) {
        const unit = span / settleOrigin.levels.length;
        const settledHigh = high + (mid - high) * eased;
        const settledLow = low + (mid - low) * eased;
        ctx.save();
        ctx.globalAlpha = 1 - eased;
        stroke(trace(settleOrigin.levels, left, unit, settledHigh, settledLow, settleOrigin.levels.length), tint, 2.5);
        ctx.restore();
      }

      const x = isReceived ? right : left;
      const y = layout.rail;
      if (t < 1) {
        ctx.save();
        ctx.globalAlpha = (1 - t) * .68;
        ctx.beginPath();
        ctx.arc(x, y, 13 + 19 * eased, 0, Math.PI * 2);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = tint;
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = isReceived ? "#29443a" : "#473120";
      ctx.strokeStyle = tint;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(x - 9, y - 10, 18, 20, isReceived ? 3 : 7);
      ctx.fill();
      ctx.stroke();
      stroke([[x - 4, y], [x - 1, y + 3], [x + 5, y - 4]], tint, 1.7);
      return;
    }

    if (phase === "error" || phase === "offline") {
      drawRails(layout, 0.5);
      const pulse = reduced.matches ? 0.5 : 0.5 + 0.5 * Math.sin((idleClock / 1000) * 1.4);
      stroke([[left, mid], [right, mid]], `rgba(255, 154, 138, ${0.28 + pulse * 0.35})`, 2);
      ctx.font = '600 11px "Cascadia Mono", Consolas, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillStyle = "rgba(255, 154, 138, 0.72)";
      ctx.fillText(phase === "offline" ? "LIAISON LOCALE INTERROMPUE" : "SIGNAL INTERROMPU", (left + right) / 2, high - 12);
      return;
    }

    // idle / stopped / stopping
    drawRails(layout, 0.65);
    stroke([[left, mid], [right, mid]], "rgba(140, 101, 77, 0.35)", 1.5);
  }

  function drawGhost(layout) {
    if (!ghost || ghostElapsed >= GHOST_MS) return;
    const alpha = Math.max(0, 1 - ghostElapsed / GHOST_MS) * 0.32;
    if (alpha <= 0.01) return;
    const { left, right, high, low } = layout;
    const unit = (right - left) / ghost.levels.length;
    const ghostPoints = trace(ghost.levels, left, unit, high, low, ghost.levels.length);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineJoin = "round";
    stroke(ghostPoints, "rgba(255, 155, 77, 0.45)", 6);
    stroke(ghostPoints, "#ffb170", 1.8);
    ctx.restore();
  }

  function draw() {
    if (!ctx || !width || !height) return;
    ctx.clearRect(0, 0, width, height);
    const layout = computeLayout();
    drawOpticalPath(layout);
    const phase = view.dataset.phase || "idle";

    if (!observation) {
      drawNonDataPhase(phase, layout);
      return;
    }

    drawRails(layout, 1);
    drawGhost(layout);

    const { left, right, high, low } = layout;
    const { levels, bits, bytes } = observation;
    const duration = traceDurationMs(observation);
    const unit = (right - left) / levels.length;
    const steps = levels.length * Math.min(elapsed / duration, 1);
    const outline = trace(levels, left, unit, high, low, levels.length);
    const revealed = trace(levels, left, unit, high, low, steps);
    const active = steps < levels.length;
    const headPoint = revealed.length ? revealed[revealed.length - 1] : [left, levels[0] ? high : low];
    const [headX, headY] = headPoint;

    // LED ON vertical gradient fill under revealed high half-bits
    const wash = ctx.createLinearGradient(0, high, 0, low);
    wash.addColorStop(0, "rgba(255, 157, 83, 0.26)");
    wash.addColorStop(0.65, "rgba(255, 157, 83, 0.07)");
    wash.addColorStop(1, "rgba(255, 157, 83, 0.01)");
    ctx.fillStyle = wash;
    for (let index = 0; index < levels.length; index++) {
      if (!levels[index]) continue;
      const x = left + index * unit;
      const fill = Math.max(0, Math.min(headX - x, unit));
      if (fill > 0) ctx.fillRect(x, high, fill, low - high);
    }

    // Half-bit center lines (subtle dashed) & bit boundary dividers
    ctx.save();
    ctx.setLineDash([2, 4]);
    for (let bit = 0; bit < bits.length; bit++) {
      const midX = left + (bit * 2 + 1) * unit;
      stroke([[midX, high - 6], [midX, low + 6]], "rgba(128, 92, 69, 0.24)", 1);
    }
    ctx.setLineDash([]);
    for (let bit = 1; bit < bits.length; bit++) {
      const x = left + unit * bit * 2;
      const isByteBoundary = bit === 8 && bytes.length > 1;
      stroke(
        [[x, high - (isByteBoundary ? 28 : 12)], [x, low + (isByteBoundary ? 18 : 12)]],
        isByteBoundary ? "rgba(255, 177, 112, 0.42)" : "rgba(73, 51, 38, 0.72)",
        isByteBoundary ? 1.25 : 1
      );
    }
    ctx.restore();

    // Decoded bit labels (0 / 1) above each bit cell + mid-bit transition markers
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let bit = 0; bit < bits.length; bit++) {
      const bitVal = bits[bit];
      const bitCenterX = left + (bit * 2 + 1) * unit;
      const bitStartStep = bit * 2;
      const swept = steps >= bitStartStep + 0.6;
      const currentBit = active && steps >= bitStartStep && steps < bitStartStep + 2;

      if (currentBit) {
        ctx.fillStyle = "rgba(255, 155, 77, 0.16)";
        ctx.beginPath();
        ctx.roundRect(bitCenterX - 9, high - 26, 18, 16, 4);
        ctx.fill();
      }

      ctx.font = (currentBit || swept ? "700 " : "500 ") + '11px "Cascadia Mono", Consolas, monospace';
      ctx.fillStyle = currentBit
        ? "#fff0dc"
        : swept
          ? (bitVal ? "#ffb675" : "#d7bbab")
          : "rgba(176, 166, 155, 0.36)";
      ctx.fillText(String(bitVal), bitCenterX, high - 18);

      // Mid-bit transition marker once the beam crosses the bit center
      if (steps >= bitStartStep + 1.05) {
        ctx.font = '600 10px "Cascadia Mono", Consolas, monospace';
        ctx.fillStyle = bitVal ? "rgba(255, 182, 117, 0.85)" : "rgba(183, 200, 199, 0.75)";
        ctx.fillText(bitVal ? "↓" : "↑", bitCenterX, low + 17);

      }
    }

    // Outline + multi-pass phosphor waveform (no shadowBlur)
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    stroke(outline, "rgba(140, 101, 77, 0.34)", 1.35);
    stroke(revealed, "rgba(224, 125, 54, 0.16)", 13);
    stroke(revealed, "rgba(255, 157, 80, 0.34)", 5.5);
    stroke(revealed, "#ffb675", 2.4);

    if (!active) return;

    // Optical beam head tracking LED luminosity smoothly (no >3Hz flicker)
    const ledLevel = Math.max(0, Math.min(1, (low - headY) / Math.max(1, low - high)));
    const beamAlpha = 0.28 + ledLevel * 0.72;
    const band = Math.max(22, Math.min(96, unit * 2.2));

    const sweep = ctx.createLinearGradient(headX - band, 0, headX + band, 0);
    sweep.addColorStop(0, "rgba(255, 210, 164, 0)");
    sweep.addColorStop(0.5, `rgba(255, 210, 164, ${0.12 + beamAlpha * 0.16})`);
    sweep.addColorStop(1, "rgba(255, 210, 164, 0)");
    ctx.fillStyle = sweep;
    ctx.fillRect(headX - band, high - 18, 2 * band, low - high + 36);

    if (revealed.length > 1) stroke(revealed.slice(-2), "#fff0d5", 3.2);

    const halo = ctx.createRadialGradient(headX, headY, 1, headX, headY, 16 + ledLevel * 10);
    halo.addColorStop(0, `rgba(255, 240, 213, ${0.55 + beamAlpha * 0.35})`);
    halo.addColorStop(0.45, `rgba(255, 157, 80, ${0.22 + beamAlpha * 0.25})`);
    halo.addColorStop(1, "rgba(255, 157, 80, 0)");
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(headX, headY, 26, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(headX, headY, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = "#fff8ec";
    ctx.fill();
  }

  function stopFrame() {
    cancelAnimationFrame(frame);
    frame = 0;
    previous = 0;
  }

  function tick(now) {
    frame = 0;
    const dt = previous ? Math.min(now - previous, 80) : 0;
    previous = now;
    if (dt > 0) {
      idleClock += dt;
      if (ghost && ghostElapsed < GHOST_MS) {
        ghostElapsed = Math.min(GHOST_MS, ghostElapsed + dt);
      }
      const phase = view.dataset.phase || "idle";
      if (observation && !paused) {
        elapsed += dt;
      } else if ((phase === "emitted" || phase === "saved") && settleElapsed < SETTLE_MS) {
        settleElapsed = Math.min(SETTLE_MS, settleElapsed + dt);
      }
    }
    paint();
  }

  function showNextObservation() {
    const incoming = latest?.[role];
    if (!incoming || paused) return;
    const duration = replayDurationMs();
    if (observation && elapsed < duration) return;

    const bytes = normalizeIncomingBytes(incoming);
    if (!bytes.length) return;
    const frameKey = incoming.sequence + ":" + bytes.join(",");

    if (frameKey !== currentFrameKey) {
      currentFrameKey = frameKey;
      const rawSlices = buildSlices(bytes, windowByteCount());
      const preferred = rawSlices.findIndex(hasMixedBits);
      const start = preferred >= 0 ? preferred : 0;
      frameSlices = rawSlices.slice(start).concat(rawSlices.slice(0, start));
      frameSliceCursor = 0;
      applyObservation(createObservation(incoming.sequence, frameSlices[0]), true);
      return;
    }

    // Same frame still active: advance to next real slice if available
    if (frameSlices.length > 1) {
      frameSliceCursor = (frameSliceCursor + 1) % frameSlices.length;
      applyObservation(createObservation(incoming.sequence, frameSlices[frameSliceCursor]), true);
    }
  }

  function needsAnimationFrame(phase) {
    if (!ctx || !view.open || reduced.matches || document.hidden) return false;
    if (observation) {
      if (paused) return false;
      if (elapsed < replayDurationMs()) return true;
      if (ghost && ghostElapsed < GHOST_MS) return true;
      return false;
    }
    if (phase === "error" || phase === "offline") {
      return true;
    }
    if ((phase === "emitted" || phase === "saved") && settleElapsed < SETTLE_MS) {
      return true;
    }
    return false;
  }

  function paint() {
    if (!view.open) return;
    const phase = view.dataset.phase || "idle";
    if (reduced.matches) {
      if (observation) elapsed = replayDurationMs();
      ghostElapsed = GHOST_MS;
      settleElapsed = SETTLE_MS;
    }
    const live = ["sending", "finishing", "receiving"].includes(phase);
    if (live) {
      showNextObservation();
    } else if (observation && phase !== "emitted" && phase !== "saved") {
      settleOrigin = { levels: observation.levels };
      observation = null;
      resetDecoder(null);
      currentFrameKey = "";
      frameSlices = [];
      frameSliceCursor = 0;
      ghost = null;
      elapsed = 0;
      info.textContent = "";
      caption.textContent = "";
    }
    pause.hidden = !observation || (!live && elapsed >= replayDurationMs());
    renderDecoder();
    draw();
    if (needsAnimationFrame(phase)) {
      if (!frame) frame = requestAnimationFrame(tick);
    } else {
      stopFrame();
    }
  }

  function animateStatusChange() {
    if (reduced.matches || !statusLine.animate) return;
    statusLine.animate(
      [
        { opacity: 0.45, transform: "translateY(6px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 280, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }
    );
  }

  function updateStatus(preparing = false) {
    if (!view.open) return;
    const panel = document.getElementById(role + "-transfer");
    const note = document.getElementById(role + "-measurement");
    const previousPhase = view.dataset.phase;
    const time = document.getElementById(role + "-time");
    const phase = preparing ? "connecting" : panel.dataset.phase;
    const status = preparing ? "Préparation de l’envoi…" : document.getElementById(role + "-status").textContent;
    view.dataset.phase = phase;

    const completed = phase === "emitted" || phase === "saved";
    if (completed && previousPhase !== phase) {
      if (observation) {
        settleOrigin = { levels: observation.levels };
        elapsed = replayDurationMs();
        renderDecoder();
        observation = null;
        ghost = null;
      }
      paused = false;
      pause.textContent = "Pause";
      settleElapsed = reduced.matches ? SETTLE_MS : 0;
      previous = 0;
    } else if (!completed && (previousPhase === "emitted" || previousPhase === "saved")) {
      resetDecoder(null);
      settleOrigin = null;
      currentFrameKey = "";
      info.textContent = "";
      caption.textContent = "";
    }

    if (statusLine.textContent !== status) {
      statusLine.textContent = status;
      animateStatusChange();
    }
    measurementLine.textContent = preparing || note.hidden ? "" : note.textContent;
    clock.hidden = preparing || time.hidden;
    clockLabel.textContent = time.dataset.label ?? "";
    clockValue.textContent = time.dataset.value ?? "";
    const progress = document.getElementById("progress");
    output.hidden = preparing || role !== "tx" || progress.hidden;
    output.max = progress.max;
    if (progress.hasAttribute("value")) output.value = progress.value;
    else output.removeAttribute("value");

    paint();
  }

  function resize() {
    if (!view.open || !ctx) return;
    const bounds = canvas.getBoundingClientRect();
    width = bounds.width;
    height = bounds.height;
    const scale = Math.min(devicePixelRatio || 1, 1.75);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);

    // Re-slice active frame if viewport crossed the 1-byte / 2-byte threshold
    const incoming = latest?.[role];
    if (observation && incoming) {
      const bytes = normalizeIncomingBytes(incoming);
      const count = windowByteCount();
      if (bytes.length > count && observation.bytes.length !== count) {
        const rawSlices = buildSlices(bytes, count);
        const preferred = rawSlices.findIndex(hasMixedBits);
        const start = preferred >= 0 ? preferred : 0;
        frameSlices = rawSlices.slice(start).concat(rawSlices.slice(0, start));
        frameSliceCursor = 0;
        applyObservation(createObservation(incoming.sequence, frameSlices[0]), false);
      }
    }
    paint();
  }

  function open(selectedRole, preparing = false) {
    if (view.open) return;
    view.removeAttribute("data-closing");
    delete view.dataset.phase;
    role = selectedRole;
    currentFrameKey = "";
    frameSlices = [];
    frameSliceCursor = 0;
    observation = null;
    resetDecoder(null);
    ghost = null;
    ghostElapsed = GHOST_MS;
    settleOrigin = null;
    settleElapsed = SETTLE_MS;
    elapsed = 0;
    idleClock = 0;
    paused = false;
    pause.textContent = "Pause";
    view.showModal();
    document.dispatchEvent(new Event("lifi-scene-change"));
    updateStatus(preparing);
    resize();
  }

  new ResizeObserver(resize).observe(canvas);
  document.querySelectorAll("[data-spectrum-role]").forEach(button => {
    button.addEventListener("click", () => open(button.dataset.spectrumRole));
  });
  document.addEventListener("lifi-send-accepted", () => open("tx", true));
  document.addEventListener("lifi-transfer-status", event => {
    latest = event.detail;
    updateStatus();
  });
  document.addEventListener("visibilitychange", paint);
  reduced.addEventListener("change", paint);
  pause.addEventListener("click", () => {
    paused = !paused;
    pause.textContent = paused ? "Reprendre" : "Pause";
    if (!paused) previous = 0;
    updateStatus();
  });
  closeForm?.addEventListener("submit", event => {
    event.preventDefault();
    closeTopLayer(view);
  });
  view.addEventListener("cancel", event => {
    event.preventDefault();
    closeTopLayer(view);
  });
  view.addEventListener("close", () => {
    stopFrame();
    view.removeAttribute("data-closing");
    document.dispatchEvent(new Event("lifi-scene-change"));
    if (document.activeElement === document.body) {
      document.querySelector('[data-spectrum-role="' + role + '"]')?.focus({ preventScroll: true });
    }
  });
})();
