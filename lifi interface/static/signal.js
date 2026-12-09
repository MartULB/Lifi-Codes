const signal = document.getElementById("signal");
const pencil = signal.getContext("2d");

if (pencil) {
  const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
  const demo = JSON.parse(document.getElementById("signal-data").textContent);
  const binary = bytes => bytes.map(byte => byte.toString(2).padStart(8, "0")).join("");
  const hex = bytes => bytes.map(byte => byte.toString(16).padStart(2, "0").toUpperCase()).join(" ");
  const txBits = binary(demo.tx_usb);
  const rxBits = binary(demo.rx_usb);
  const halfBits = Array.from(binary(demo.optical), bit => bit === "1" ? "10" : "01").join("");
  const widthInChars = 100;
  const heightInChars = 40;
  const colors = {
    dim: "#917052", trace: "#925b36", copper: "#ce8550", soft: "#d4aa84",
    heat: "#ff9d50", signal: "#ffca8d", white: "#fff0dc", receive: "#b7c8c7",
  };
  pencil.font = "10px Consolas, monospace";
  const glyphWidth = pencil.measureText("M").width / 10;
  const steps = [
    { x: 2, y: 5, title: "01  PC / ENCODAGE", outline: colors.copper },
    { x: 38, y: 5, title: "02  ESP32 / TX", outline: colors.copper },
    { x: 74, y: 5, title: "03  LED / GPIO", outline: colors.heat },
    { x: 74, y: 26, title: "04  PHOTODIODE", outline: colors.receive },
    { x: 38, y: 26, title: "05  ESP32 / RX", outline: colors.copper },
    { x: 2, y: 26, title: "06  PC / DECODAGE", outline: colors.copper },
  ];
  let viewport = { width: 0, height: 0 };
  let field = [];
  let time = 3.5;
  let previousFrame = 0;
  let animation = 0;
  let scene;

  function random(seed) {
    const fraction = Math.sin(seed * 73.941) * 43758.5453;
    return fraction - Math.floor(fraction);
  }

  function backdrop() {
    const { width, height } = viewport;
    pencil.font = "11px Consolas, monospace";
    pencil.textBaseline = "middle";
    pencil.fillStyle = colors.copper;
    for (const point of field) {
      const wave = .5 + .5 * Math.sin(point.x * .011 - point.y * .017 + time * 1.5 + point.offset);
      const sweep = .5 + .5 * Math.cos(point.x * .006 + point.y * .009 - time * .8);
      pencil.globalAlpha = .11 + wave * sweep * point.brightness;
      const bit = halfBits[Math.floor(time * point.speed + point.bitOffset) % halfBits.length];
      pencil.fillText(point.isBit ? bit : ".", point.x, point.y + 3 * Math.sin(time * .65 + point.offset));
    }
    // Long fronts sweep across the viewport underneath the circuit.
    for (let front = 0; front < 3; front++) {
      for (let x = 8; x < width; x += 13) {
        const position = x / width;
        const phase = position * 6 - time * .75 + front * .75;
        const y = height * (.83 - .47 * position + .09 * Math.sin(phase) + front * .023);
        const intensity = .5 + .5 * Math.sin(phase * 2.3 - front);
        pencil.globalAlpha = (.045 + intensity * .25) * (.55 + position * .45);
        pencil.fillRect(x, y, 1 + intensity * 4, 1);
      }
    }
    pencil.globalAlpha = 1;

    const drift = .5 + .5 * Math.sin(time * .55);
    const x = width * (.62 + .23 * drift);
    const y = height * (.46 + .12 * Math.cos(time * .48));
    const size = Math.max(width, height) * .5;
    const haze = pencil.createRadialGradient(x, y, 12, x, y, size);
    haze.addColorStop(0, "rgba(207,92,31,.21)");
    haze.addColorStop(.55, "rgba(207,92,31,.07)");
    haze.addColorStop(1, "rgba(207,92,31,0)");
    pencil.fillStyle = haze;
    pencil.fillRect(0, 0, width, height);
  }

  function stamp(value, column, row, color = colors.soft) {
    pencil.fillStyle = color;
    pencil.fillText(value, scene.x + column * scene.cell, scene.y + row * scene.line);
  }

  function characters(value, column, row, meters, color) {
    stamp(value.slice(0, meters), column, row, color);
  }

  function node(step, index, contents) {
    const { x, y, title, outline } = step;
    const beat = ((time * 1.1 - index * 1.08) % 6.5 + 6.5) % 6.5;
    const activity = Math.max(0, 1 - Math.abs(beat - 1) * .9);
    const highlight = activity > .35;
    const left = scene.x + x * scene.cell;
    const top = scene.y + (y - .5) * scene.line;
    const width = 24 * scene.cell;
    const height = 9 * scene.line;
    pencil.beginPath();
    pencil.roundRect(left, top, width, height, 5);
    pencil.fillStyle = "rgba(18,14,11,.92)";
    pencil.fill();
    pencil.strokeStyle = highlight ? outline : colors.trace;
    pencil.stroke();
    stamp(title, x, y - 2, highlight ? colors.white : colors.soft);
    for (let pin = 2; pin <= 6; pin++) {
      const pinY = scene.y + (y + pin) * scene.line;
      pencil.fillStyle = pin === 4 && highlight ? colors.signal : colors.trace;
      pencil.fillRect(left - 3, pinY, 5, 2);
      pencil.fillRect(left + width - 2, pinY, 5, 2);
    }
    for (const [row, value, color] of contents) characters(value, x + 2, y + row, 20, color);
    const readHead = (time * .65 + index * .3) % 1;
    pencil.fillStyle = colors.trace;
    pencil.fillRect(left + 2 * scene.cell, top + 7.85 * scene.line, 20 * scene.cell, 1);
    pencil.fillStyle = highlight ? colors.heat : colors.copper;
    pencil.fillRect(left + (2 + readHead * 18) * scene.cell, top + 7.85 * scene.line, 2 * scene.cell, 1.5);
  }

  function stream(from, to, row, direction, offset, alphabet) {
    const count = to - from;
    stamp("-".repeat(count), from, row, colors.trace);
    const phase = (Math.floor(time * 11) + offset) % count;
    for (let i = 0; i < 5; i++) {
      const step = (phase + i) % count;
      const x = direction === 1 ? from + step : to - step - 1;
      const symbol = i === 4 ? (direction === 1 ? ">" : "<") : alphabet[(Math.floor(time * 6) + i + offset) % alphabet.length];
      stamp(symbol, x, row, i > 2 ? colors.white : colors.heat);
    }
  }

  function connections() {
    for (const [left, right, offset] of [[27, 36, 0], [63, 72, 2]]) {
      stream(left, right, 9, 1, offset, offset ? halfBits : txBits);
      stream(left, right, 30, -1, offset + 5, offset ? halfBits : rxBits);
      stamp("+" + ".".repeat(right - left - 2) + "+", left, 11, colors.dim);
      stamp("+" + ".".repeat(right - left - 2) + "+", left, 28, colors.dim);
    }
    stamp("USB", 29, 7, colors.soft);
    stamp("GPIO", 65, 7, colors.soft);
    stamp("USB", 29, 32, colors.soft);
    stamp("GPIO0", 64, 32, colors.soft);
    stamp("TX", 3, 17, colors.heat);
    stamp("RX", 3, 22, colors.receive);
    for (const row of [17, 22]) {
      stamp("+", 7, row, colors.trace);
      stamp("-".repeat(58), 8, row, colors.dim);
      stamp("+", 66, row, colors.trace);
    }
    const sweep = Math.floor(time * 14) % 51;
    stamp("==>", 8 + sweep, 17, colors.copper);
    stamp("<==", 58 - sweep, 22, colors.copper);
  }

  function opticalGap(index) {
    for (let row = 14; row <= 24; row++) {
      const phase = (row + Math.floor(time * 7)) % 8;
      const encoded = halfBits[(index + row) % halfBits.length];
      const spread = (3 + Math.sin((row - 13) / 12 * Math.PI) * 3) * scene.cell;
      const center = scene.x + 86 * scene.cell;
      const y = scene.y + row * scene.line;
      const lit = encoded === "1";
      pencil.globalAlpha = lit ? .4 + (phase < 3 ? .5 : .14) : .14;
      pencil.fillStyle = lit ? colors.signal : colors.trace;
      pencil.fillRect(center - spread, y, spread * 2, 1.5);
      pencil.globalAlpha = 1;
      stamp(encoded, 86, row, lit ? colors.white : colors.trace);
    }
    stamp("LUMIERE", 91, 19, colors.signal);
  }

  function waveform(index) {
    stamp("MANCHESTER", 12, 19, colors.dim);
    pencil.beginPath();
    for (let i = 0; i < 16; i++) {
      const value = halfBits[(index + i) % halfBits.length];
      const x = scene.x + (27 + i * 2) * scene.cell;
      const y = scene.y + (value === "1" ? 18.35 : 19.65) * scene.line;
      if (i === 0) pencil.moveTo(x, y);
      else pencil.lineTo(x, y);
      pencil.lineTo(x + 2 * scene.cell, y);
    }
    pencil.strokeStyle = colors.copper;
    pencil.lineWidth = 1.4;
    pencil.stroke();
    pencil.lineWidth = 1;
  }

  function circuit() {
    const { width, height } = viewport;
    const narrow = width <= 768;
    const cell = narrow ? (width - 18) / widthInChars
      : Math.min(width * .54 / widthInChars, height * .64 / heightInChars / 1.53);
    const line = cell * 1.53;
    scene = { cell, line, x: width - widthInChars * cell - (narrow ? 9 : width * .025),
      y: narrow ? Math.max(285, height * .46) : (height - heightInChars * line) / 2 };
    pencil.font = cell / glyphWidth + "px Consolas, monospace";

    for (let row = 0; row < heightInChars; row += 2) {
      const offset = (row * 7 + Math.floor(time * 4)) % 9;
      for (let col = offset; col < widthInChars; col += 9) {
        stamp(".", col, row, "#5a3b29");
      }
    }
    stamp("[ TX  /  USB + GPIO ]", 2, 0, colors.trace);
    stamp("[ RX  /  CAPTURE + USB ]", 2, 38, colors.trace);

    const halfIndex = Math.floor(time * 9) % halfBits.length;
    const run = halfBits.slice(halfIndex).concat(halfBits).slice(0, 12);
    const offset = Math.floor(time * 1.3) % (demo.payload.length - 2);
    const payloadWindow = hex(demo.payload.slice(offset, offset + 3));
    connections();
    opticalGap(halfIndex);
    waveform(halfIndex);

    const cells = [
      [[2, "DÉMO / JPEG", colors.white], [4, "USB  " + hex(demo.tx_usb.slice(0, 3)), colors.soft], [5, "DATA " + payloadWindow, colors.signal]],
      [[2, "PRE  " + hex(demo.optical.slice(0, 4)), colors.soft], [4, "SYNC " + hex(demo.optical.slice(4, 6)), colors.soft], [5, "CRC  " + hex(demo.crc), colors.signal]],
      [[2, "GPIO1 / 32 kbit/s", colors.soft], [4, "MANCHESTER", colors.soft], [5, run, colors.signal]],
      [[2, "BPW46", colors.receive], [4, "AMP + COMPARATEUR", colors.soft], [5, "GPIO0 " + run, colors.receive]],
      [[2, "SYNC " + hex(demo.optical.slice(4, 6)), colors.soft], [4, "CRC  " + hex(demo.crc), colors.soft], [5, "USB  " + hex(demo.rx_usb.slice(0, 2)), colors.signal]],
      [[2, "USB  " + hex(demo.rx_usb.slice(0, 2)), colors.white], [4, "SEQ  " + hex(demo.tx_usb.slice(0, 2)), colors.soft], [5, "DATA " + payloadWindow, colors.receive]],
    ];
    for (const [index, step] of steps.entries()) node(step, index, cells[index]);
  }

  function draw() {
    if (!viewport.width || !viewport.height) return;
    pencil.clearRect(0, 0, viewport.width, viewport.height);
    backdrop();
    circuit();
    if (!signal.dataset.ready) signal.dataset.ready = "true";
  }

  function animate(now) {
    if (now - previousFrame >= 38) {
      if (previousFrame) time += Math.min(now - previousFrame, 85) / 1000;
      previousFrame = now;
      draw();
    }
    animation = requestAnimationFrame(animate);
  }

  function updateMotion() {
    cancelAnimationFrame(animation);
    previousFrame = 0;
    if (document.hidden) return;
    if (motionPreference.matches) time = 3.5;
    draw();
    const spectrumOpen = document.getElementById("spectrum")?.open;
    if (!motionPreference.matches && !document.body.classList.contains("transfer-active") && !spectrumOpen) {
      animation = requestAnimationFrame(animate);
    }
  }

  new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    if (!width || !height) return;
    const ratio = Math.min(devicePixelRatio, 2);
    viewport = { width, height };
    signal.width = Math.round(width * ratio);
    signal.height = Math.round(height * ratio);
    pencil.setTransform(ratio, 0, 0, ratio, 0, 0);
    field = [];
    for (let y = 14; y < height; y += 17) {
      for (let x = 10; x < width; x += 19) {
        const seed = x + y * 149;
        if (random(seed) < .57) continue;
        field.push({
          x: x + 8 * random(seed + 1), y,
          brightness: .15 + .35 * random(seed + 2),
          isBit: random(seed + 3) > .64, bitOffset: Math.floor(random(seed + 6) * halfBits.length),
          speed: 1 + 2 * random(seed + 4), offset: 6 * random(seed + 5),
        });
      }
    }
    updateMotion();
  }).observe(signal);

  motionPreference.addEventListener("change", updateMotion);
  document.addEventListener("visibilitychange", updateMotion);
  document.addEventListener("lifi-scene-change", updateMotion);
}
