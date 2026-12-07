/**
 * board.js
 * A free ink-painting board for mouse, touch and hand input.
 *
 * This file contains:
 * - the three tools: fine ink, wet ink and a vermilion seal
 * - persistent 2D painting on a rice-paper canvas
 * - smooth pointer drawing and hand-gesture drawing
 * - camera toggle wiring, PNG export and a two-step fresh-paper action
 */
(function () {
  "use strict";

  const TAU = Math.PI * 2;
  const INK = "27, 26, 22";
  const INK_DARK = "20, 19, 16";
  const PAPER = "#f2ede2";
  const RED = "163, 56, 46";

  const board = document.getElementById("board");
  const artCanvas = document.getElementById("artCanvas");
  const cursorCanvas = document.getElementById("cursorCanvas");
  const handToggle = document.getElementById("handToggle");
  const handLabel = document.getElementById("handLabel");
  const saveBtn = document.getElementById("saveBtn");
  const clearBtn = document.getElementById("clearBtn");
  const readout = document.getElementById("readout");
  const sealPicker = document.getElementById("sealPicker");
  const cameraPanel = document.getElementById("cameraPanel");
  const cameraSignal = document.getElementById("cameraSignal");
  const cameraState = document.getElementById("cameraState");
  const cameraStage = document.getElementById("handStage");
  const toast = document.getElementById("toast");
  const liveStatus = document.getElementById("liveStatus");
  const toolButtons = Array.from(document.querySelectorAll(".tool[data-tool]"));

  let artCtx = artCanvas.getContext("2d", { alpha: true });
  let cursorCtx = cursorCanvas.getContext("2d");
  let W = 1;
  let H = 1;
  let DPR = 1;

  let inputMode = "pointer";
  let activeTool = "fine";
  let handInstance = null;
  let handLoading = false;

  let handPresent = false;
  let handGesture = null;
  let lastHandGesture = null;
  let sealPulseTimer = 0;

  const pointer = {
    id: null,
    down: false,
    inside: false,
    visible: false,
    x: 0,
    y: 0,
    type: "mouse"
  };

  const target = {
    x: 0,
    y: 0,
    visible: false
  };

  const brush = {
    x: 0,
    y: 0,
    leadX: 0,
    leadY: 0,
    active: false,
    tool: null,
    speed: 0,
    moved: false,
    strokeDistance: 0,
    seed: 0
  };

  let lastFrame = performance.now();
  let hasInk = false;
  let lastSplashAt = 0;
  let toastTimer = 0;
  let clearArmed = false;
  let clearTimer = 0;
  let resizeRaf = 0;
  let firstStroke = true;

  const fineStamps = [];
  const wetStamps = [];
  const seals = [];
  let sealStyleIndex = 0;

  const SEAL_DEFS = [
    {
      id: "mo",
      name: "「墨」白文方印",
      short: "墨",
      chars: ["墨"],
      shape: "square",
      style: "yin",
      color: [163, 56, 46],
      aged: false,
      seed: 31
    },
    {
      id: "jianshan",
      name: "「见山」旧朱方印",
      short: "见山",
      chars: ["见", "山"],
      shape: "square",
      style: "yin",
      color: [137, 55, 44],
      aged: true,
      seed: 77
    },
    {
      id: "qinghuan",
      name: "「清欢」椭圆闲章",
      short: "清欢",
      chars: ["清", "欢"],
      shape: "oval",
      style: "yin",
      color: [174, 74, 56],
      aged: true,
      seed: 113
    },
    {
      id: "wushi",
      name: "「无事」朱文条印",
      short: "无事",
      chars: ["无", "事"],
      shape: "tall",
      style: "yang",
      color: [120, 45, 37],
      aged: true,
      seed: 149
    },
    {
      id: "tingyu",
      name: "「听雨」圆闲章",
      short: "听雨",
      chars: ["听", "雨"],
      shape: "round",
      style: "yin",
      color: [145, 57, 47],
      aged: true,
      seed: 193
    },
    {
      id: "xi",
      name: "「戏」朱文残印",
      short: "戏",
      chars: ["戏"],
      shape: "square",
      style: "yang",
      color: [153, 55, 45],
      aged: true,
      seed: 233
    }
  ];

  const TOOL_LABEL = {
    fine: "细笔",
    wet: "润笔",
    seal: "落印"
  };

  const GESTURE_LABEL = {
    fine: "一指 · 细笔",
    wet: "二指 · 润笔",
    lift: "张掌 · 抬笔",
    fist: "握拳 · 泼墨",
    pinch: "捏合 · 落印"
  };

  init();

  function init() {
    buildStamps();
    buildSealPicker();
    setupCanvases(false);
    bindPointer();
    bindUi();
    bindResize();
    requestAnimationFrame(frame);
    updateToolUi(activeTool);
    updateReadout();
    liveStatus.textContent = "水墨画布已就绪。拖动可以落墨，右上角可以开启手部识别。";
  }

  /* ==========================================================
     Canvas sizing & resize
     ========================================================== */

  function setupCanvases(preserve = true) {
    const rect = board.getBoundingClientRect();
    const nextW = Math.max(1, Math.round(rect.width));
    const nextH = Math.max(1, Math.round(rect.height));
    const nextDPR = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const previousW = W;
    const previousH = H;

    if (preserve && hasInk && artCanvas.width > 1 && artCanvas.height > 1) {
      const snapshot = document.createElement("canvas");
      snapshot.width = artCanvas.width;
      snapshot.height = artCanvas.height;
      snapshot.getContext("2d").drawImage(artCanvas, 0, 0);
      artCanvas.width = Math.round(nextW * nextDPR);
      artCanvas.height = Math.round(nextH * nextDPR);
      artCtx = artCanvas.getContext("2d", { alpha: true });
      artCtx.save();
      artCtx.setTransform(1, 0, 0, 1, 0, 0);

      // Keep the painting undistorted when the window or orientation changes:
      // fit the old sheet inside the new one and leave quiet paper margins.
      const scale = Math.min(nextW / Math.max(1, previousW), nextH / Math.max(1, previousH));
      const drawW = previousW * scale * nextDPR;
      const drawH = previousH * scale * nextDPR;
      const offsetX = (artCanvas.width - drawW) / 2;
      const offsetY = (artCanvas.height - drawH) / 2;
      artCtx.drawImage(snapshot, offsetX, offsetY, drawW, drawH);
      artCtx.restore();
      hasInk = true;
    } else {
      artCanvas.width = Math.round(nextW * nextDPR);
      artCanvas.height = Math.round(nextH * nextDPR);
      artCtx = artCanvas.getContext("2d", { alpha: true });
    }

    cursorCanvas.width = Math.round(nextW * nextDPR);
    cursorCanvas.height = Math.round(nextH * nextDPR);
    cursorCtx = cursorCanvas.getContext("2d");

    W = nextW;
    H = nextH;
    DPR = nextDPR;

    artCtx.setTransform(DPR, 0, 0, DPR, 0, 0);
    cursorCtx.setTransform(DPR, 0, 0, DPR, 0, 0);

    if (!target.visible) {
      target.x = W / 2;
      target.y = H / 2;
    }
    if (brush.active) {
      endStroke();
    }
  }

  function bindResize() {
    const schedule = () => {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => setupCanvases(true));
    };
    window.addEventListener("resize", schedule, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", schedule, { passive: true });
    }
  }

  /* ==========================================================
     Ink stamps
     ========================================================== */

  function buildStamps() {
    for (let i = 0; i < 7; i++) fineStamps.push(createFineStamp(73 + i * 47));
    for (let i = 0; i < 5; i++) wetStamps.push(createWetStamp(113 + i * 61));
    for (const definition of SEAL_DEFS) {
      seals.push({
        ...definition,
        canvas: createSealStamp(definition)
      });
    }
  }

  function makeCanvas(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  function createFineStamp(seed) {
    const size = 192;
    const canvas = makeCanvas(size, size);
    const ctx = canvas.getContext("2d");
    const random = mulberry32(seed);
    const c = size / 2;

    ctx.save();
    ctx.translate(c, c);
    ctx.rotate((random() - 0.5) * 0.5);

    // A compact, slightly irregular core keeps small strokes crisp.
    for (let i = 0; i < 7; i++) {
      const angle = random() * TAU;
      const distance = 2 + random() * 13;
      const radius = 22 + random() * 17;
      const x = Math.cos(angle) * distance;
      const y = Math.sin(angle) * distance * 0.8;
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, `rgba(${INK}, ${0.055 + random() * 0.07})`);
      gradient.addColorStop(1, `rgba(${INK}, 0)`);
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, TAU);
      ctx.fill();
    }

    ctx.fillStyle = `rgba(${INK_DARK}, 0.92)`;
    ctx.beginPath();
    const points = 30;
    for (let i = 0; i <= points; i++) {
      const angle = (i / points) * TAU;
      const radius = 42 + random() * 12 + Math.sin(angle * 6 + seed) * 2.4;
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius * 0.7;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = `rgba(${INK}, 0.6)`;
    ctx.beginPath();
    ctx.ellipse((random() - 0.5) * 7, (random() - 0.5) * 5, 25 + random() * 8, 17 + random() * 6, 0.1, 0, TAU);
    ctx.fill();

    ctx.globalCompositeOperation = "destination-out";
    for (let i = 0; i < 18; i++) {
      const x = (random() - 0.5) * 72;
      const y = (random() - 0.5) * 54;
      const length = 5 + random() * 30;
      ctx.strokeStyle = `rgba(0, 0, 0, ${0.06 + random() * 0.18})`;
      ctx.lineWidth = 0.5 + random() * 1.5;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + random() * 5, y + length * 0.55, x + (random() - 0.5) * 5, y + length);
      ctx.stroke();
    }

    for (let i = 0; i < 8; i++) {
      const angle = random() * TAU;
      const radius = 34 + random() * 28;
      ctx.fillStyle = `rgba(0, 0, 0, ${0.2 + random() * 0.35})`;
      ctx.beginPath();
      ctx.ellipse(Math.cos(angle) * radius, Math.sin(angle) * radius * 0.7, 1 + random() * 2.5, 0.7 + random() * 1.4, angle, 0, TAU);
      ctx.fill();
    }

    ctx.restore();

    // A few dry satellite grains, kept close to the body.
    ctx.save();
    for (let i = 0; i < 12; i++) {
      const angle = random() * TAU;
      const radius = 36 + random() * 25;
      ctx.fillStyle = `rgba(${INK}, ${0.15 + random() * 0.24})`;
      ctx.beginPath();
      ctx.arc(c + Math.cos(angle) * radius, c + Math.sin(angle) * radius * 0.78, 0.5 + random() * 1.4, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    return canvas;
  }

  function createWetStamp(seed) {
    const size = 256;
    const canvas = makeCanvas(size, size);
    const ctx = canvas.getContext("2d");
    const random = mulberry32(seed);
    const c = size / 2;

    ctx.save();
    ctx.translate(c, c);
    ctx.rotate((random() - 0.5) * 0.36);

    for (let i = 0; i < 11; i++) {
      const angle = random() * TAU;
      const distance = 5 + random() * 43;
      const radius = 28 + random() * 40;
      const x = Math.cos(angle) * distance;
      const y = Math.sin(angle) * distance * 0.8;
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, `rgba(${INK}, ${0.028 + random() * 0.045})`);
      gradient.addColorStop(0.66, `rgba(${INK}, ${0.01 + random() * 0.018})`);
      gradient.addColorStop(1, `rgba(${INK}, 0)`);
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, TAU);
      ctx.fill();
    }

    ctx.fillStyle = `rgba(${INK}, 0.58)`;
    ctx.beginPath();
    const points = 30;
    for (let i = 0; i <= points; i++) {
      const angle = (i / points) * TAU;
      const radius = 60 + random() * 22 + Math.sin(angle * 5 + seed) * 4;
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius * 0.69;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = `rgba(${INK}, 0.3)`;
    ctx.beginPath();
    ctx.ellipse((random() - 0.5) * 14, (random() - 0.5) * 8, 39 + random() * 16, 25 + random() * 8, 0.1, 0, TAU);
    ctx.fill();

    ctx.globalCompositeOperation = "destination-out";
    for (let i = 0; i < 24; i++) {
      const x = (random() - 0.5) * 120;
      const y = (random() - 0.5) * 82;
      const length = 10 + random() * 55;
      ctx.strokeStyle = `rgba(0, 0, 0, ${0.08 + random() * 0.24})`;
      ctx.lineWidth = 0.7 + random() * 2.1;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + random() * 16, y + length * 0.5, x + (random() - 0.5) * 10, y + length);
      ctx.stroke();
    }

    ctx.restore();

    ctx.save();
    for (let i = 0; i < 18; i++) {
      const angle = random() * TAU;
      const distance = 58 + random() * 58;
      ctx.fillStyle = `rgba(${INK}, ${0.07 + random() * 0.2})`;
      ctx.beginPath();
      ctx.arc(c + Math.cos(angle) * distance, c + Math.sin(angle) * distance * 0.86, 0.5 + random() * 1.9, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    return canvas;
  }

  function createSealStamp(definition) {
    const size = 256;
    const canvas = makeCanvas(size, size);
    const ctx = canvas.getContext("2d");
    const random = mulberry32(definition.seed);
    const [r, g, b] = definition.color;
    const red = `${r}, ${g}, ${b}`;
    const isRound = definition.shape === "round" || definition.shape === "oval";
    const isTall = definition.shape === "tall";
    const extentX = isTall ? 68 : 100;
    const extentY = isTall ? 108 : 100;

    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.rotate((random() - 0.5) * 0.045);

    const shapePath = (inset = 0, jitter = 0) => {
      ctx.beginPath();
      if (isRound) {
        const rx = (definition.shape === "oval" ? 88 : 99) - inset;
        const ry = (definition.shape === "oval" ? 107 : 99) - inset;
        const steps = 52;
        for (let i = 0; i <= steps; i++) {
          const angle = (i / steps) * TAU;
          const wobble = 1 + (random() - 0.5) * jitter;
          const x = Math.cos(angle) * rx * wobble;
          const y = Math.sin(angle) * ry * wobble;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      } else {
        const x = extentX - inset;
        const y = extentY - inset;
        const j = () => (random() - 0.5) * jitter;
        ctx.moveTo(-x + j(), -y + j());
        ctx.lineTo(x + j(), -y + j());
        ctx.lineTo(x + j(), y + j());
        ctx.lineTo(-x + j(), y + j());
      }
      ctx.closePath();
    };

    if (definition.style === "yin") {
      // 白文：实朱印面，文字留白。
      shapePath();
      ctx.fillStyle = `rgba(${red}, ${definition.aged ? 0.8 : 0.9})`;
      ctx.fill();

      ctx.strokeStyle = "rgba(242, 237, 226, 0.34)";
      ctx.lineWidth = 2.2;
      shapePath(isTall ? 9 : 11, 3);
      ctx.stroke();
    } else {
      // 朱文：细朱边，文字为朱色，保留纸地。
      ctx.strokeStyle = `rgba(${red}, ${definition.aged ? 0.74 : 0.9})`;
      ctx.lineWidth = isTall ? 7 : 8;
      shapePath(2, 3);
      ctx.stroke();
      ctx.strokeStyle = `rgba(${red}, 0.48)`;
      ctx.lineWidth = 1.4;
      shapePath(isTall ? 13 : 14, 2);
      ctx.stroke();
    }

    // Characters are cut out of a 白文 block, or painted in 朱文.
    const chars = definition.chars;
    const chineseFont = '"KaiTi", "STKaiti", "Songti SC", "SimSun", serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (definition.style === "yin") {
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = "#000";
    } else {
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = `rgba(${red}, ${definition.aged ? 0.78 : 0.92})`;
    }

    if (chars.length === 1) {
      ctx.font = `bold ${isTall ? 116 : 138}px ${chineseFont}`;
      ctx.fillText(chars[0], 0, 4);
    } else {
      ctx.font = `bold ${isTall ? 80 : 86}px ${chineseFont}`;
      ctx.fillText(chars[0], 0, -43);
      ctx.fillText(chars[1], 0, 44);
    }

    // Age: chips, worn edges and a handful of tiny vermilion grain.
    ctx.globalCompositeOperation = "destination-out";
    const chipCount = definition.aged ? 34 : 14;
    for (let i = 0; i < chipCount; i++) {
      const x = (random() - 0.5) * (extentX * 2 + 4);
      const y = (random() - 0.5) * (extentY * 2 + 4);
      ctx.fillStyle = `rgba(0, 0, 0, ${0.12 + random() * 0.42})`;
      ctx.beginPath();
      ctx.arc(x, y, 0.8 + random() * (definition.aged ? 3.8 : 2.2), 0, TAU);
      ctx.fill();
    }

    if (definition.aged) {
      for (let i = 0; i < 4; i++) {
        const y = (random() - 0.5) * extentY * 1.7;
        ctx.strokeStyle = `rgba(0, 0, 0, ${0.12 + random() * 0.2})`;
        ctx.lineWidth = 0.7 + random() * 1.4;
        ctx.beginPath();
        ctx.moveTo(-extentX * 0.8, y);
        ctx.quadraticCurveTo(0, y + (random() - 0.5) * 16, extentX * 0.8, y + (random() - 0.5) * 10);
        ctx.stroke();
      }

      ctx.globalCompositeOperation = "source-over";
      for (let i = 0; i < 18; i++) {
        const angle = random() * TAU;
        const distance = extentX * (0.75 + random() * 0.38);
        ctx.fillStyle = `rgba(${red}, ${0.12 + random() * 0.3})`;
        ctx.beginPath();
        ctx.arc(Math.cos(angle) * distance, Math.sin(angle) * distance * 0.8, 0.6 + random() * 2, 0, TAU);
        ctx.fill();
      }
    }

    ctx.restore();
    return canvas;
  }

  /* ==========================================================
     Painting
     ========================================================== */

  function beginStroke(x, y, tool) {
    brush.x = x;
    brush.y = y;
    brush.leadX = x;
    brush.leadY = y;
    brush.active = true;
    brush.tool = tool;
    brush.speed = 0;
    brush.moved = false;
    brush.strokeDistance = 0;
    brush.seed = Math.random() * 1000;

    if (tool === "seal") {
      stampSeal(x, y);
      brush.active = false;
      return;
    }

    if (tool === "fine") {
      // A pointed entry, not a round blob: important for quick leaf flicks.
      const stamp = fineStamps[Math.floor(Math.random() * fineStamps.length)];
      const size = 7 + Math.random() * 4;
      artCtx.save();
      artCtx.translate(x, y);
      artCtx.rotate(Math.random() * TAU);
      artCtx.globalAlpha = 0.46 + Math.random() * 0.16;
      artCtx.drawImage(stamp, -size / 2, -size / 2, size, size);
      artCtx.restore();
    } else {
      stampStroke(x, y, x + 0.1, y + 0.1, tool, 0, true);
    }
    hasInk = true;
    markFirstStroke();
  }

  function endStroke() {
    if (!brush.active) return;
    brush.active = false;
    brush.tool = null;
  }

  function frame(now) {
    const dt = Math.min(64, Math.max(0, now - lastFrame));
    lastFrame = now;

    if (inputMode === "hand") {
      updateHandState(dt);
    } else {
      updatePointerState();
    }

    const desired = getDesiredStroke();
    if (desired.active) {
      if (!brush.active || brush.tool !== desired.tool) {
        if (brush.active) endStroke();
        beginStroke(target.x, target.y, desired.tool);
      }
      if (brush.active) advanceBrush(dt);
    } else if (brush.active) {
      endStroke();
    }

    drawCursor(now);
    requestAnimationFrame(frame);
  }

  function getDesiredStroke() {
    if (!target.visible) return { active: false, tool: null };

    if (inputMode === "hand") {
      if (handPresent && (handGesture === "fine" || handGesture === "wet")) {
        return { active: true, tool: handGesture };
      }
      return { active: false, tool: null };
    }

    if (activeTool !== "fine" && activeTool !== "wet") {
      return { active: false, tool: null };
    }
    if (!pointer.down || !pointer.inside) {
      return { active: false, tool: null };
    }
    return { active: true, tool: activeTool };
  }

  function updatePointerState() {
    if (pointer.inside) {
      target.x = pointer.x;
      target.y = pointer.y;
      target.visible = pointer.visible && !pointer.down ? true : pointer.visible;
    } else {
      target.visible = false;
    }
  }

  function updateHandState(dt) {
    if (!handInstance) {
      handPresent = false;
      handGesture = null;
      target.visible = false;
      if (brush.active) endStroke();
      return;
    }

    const point = handInstance.getPoint();
    const palm = handInstance.getPalmPoint();
    const gesture = handInstance.getGesture();

    if (!point) {
      handPresent = false;
      if (lastHandGesture !== null) {
        lastHandGesture = null;
        handGesture = null;
        updateReadout();
      }
      target.visible = false;
      if (brush.active) endStroke();
      return;
    }

    const usingPalm = gesture === "fist" && palm;
    const activePoint = usingPalm ? palm : point;
    target.x = activePoint.x * W;
    target.y = activePoint.y * H;
    target.visible = true;
    handPresent = true;

    if (gesture !== lastHandGesture) {
      // A pinch is one stamp, not a stream of stamps.
      if (gesture === "pinch") {
        stampSeal(target.x, target.y);
        pulseSealTool();
      }
      if (gesture === "fist") {
        splashInk(target.x, target.y);
      }

      lastHandGesture = gesture;
      handGesture = gesture;
      if (gesture === "fine" || gesture === "wet") {
        setActiveTool(gesture, false);
      }
      updateReadout();
      if (gesture === "fine" || gesture === "wet") {
        liveStatus.textContent = GESTURE_LABEL[gesture];
      } else if (gesture === "lift") {
        liveStatus.textContent = "张掌抬笔";
      } else if (gesture === "fist") {
        liveStatus.textContent = "握拳泼墨";
      } else if (gesture === "pinch") {
        liveStatus.textContent = "捏合落印";
      }
    } else {
      handGesture = gesture;
    }
  }

  function advanceBrush(dt) {
    const previousX = brush.x;
    const previousY = brush.y;
    const rawDistance = Math.hypot(target.x - brush.x, target.y - brush.y);
    const jumpLimit = Math.min(W, H) * 0.55;

    // If the hand reappears far away, do not pull a long line across the paper.
    if (rawDistance > jumpLimit) {
      brush.x = target.x;
      brush.y = target.y;
      brush.leadX = target.x;
      brush.leadY = target.y;
    } else {
      // Two gentle stages: a low-pass target removes hand jitter, then the
      // brush follows that lead so the stroke still feels alive rather than
      // mechanically glued to the fingertip.
      const leadGap = Math.hypot(target.x - brush.leadX, target.y - brush.leadY);
      const leadEase = inputMode === "hand"
        ? (leadGap > 110 ? 0.78 : 0.62)
        : (leadGap > 90 ? 0.88 : 0.76);
      const followEase = inputMode === "hand"
        ? (leadGap > 110 ? 0.62 : 0.44)
        : 0.56;

      brush.leadX += (target.x - brush.leadX) * leadEase;
      brush.leadY += (target.y - brush.leadY) * leadEase;
      brush.x += (brush.leadX - brush.x) * followEase;
      brush.y += (brush.leadY - brush.y) * followEase;
    }

    const dx = brush.x - previousX;
    const dy = brush.y - previousY;
    const distance = Math.hypot(dx, dy);
    const instantSpeed = dt > 0 ? (distance / dt) * 1000 : 0;
    // React a little faster to speed changes so slow/fast width differences
    // are visible within one stroke, not several seconds later.
    brush.speed += (instantSpeed - brush.speed) * 0.22;
    brush.strokeDistance += distance;

    if (distance > 0.32) {
      stampStroke(previousX, previousY, brush.x, brush.y, brush.tool, brush.speed);
      brush.moved = true;
      hasInk = true;
      markFirstStroke();
    }
  }

  function stampStroke(x1, y1, x2, y2, tool, speed, initial = false) {
    if (tool !== "fine" && tool !== "wet") return;
    const distance = Math.hypot(x2 - x1, y2 - y1);
    if (distance < 0.05 && !initial) return;

    const angle = Math.atan2(y2 - y1, x2 - x1) || 0;
    const speedNorm = clamp(speed / 1150, 0, 1);
    const isWet = tool === "wet";

    const progress = brush.strokeDistance;
    const taper = initial
      ? 1
      : isWet
        ? clamp(0.7 + progress / 65, 0.7, 1)
        : clamp(0.38 + progress / 20, 0.38, 1);
    const wobble =
      1 +
      Math.sin(progress * 0.042 + brush.seed) * 0.09 +
      Math.sin(progress * 0.015 + brush.seed * 1.7) * 0.045;
    // The width now spans a wider range at slow vs fast movement while
    // keeping the same two brush characters.
    const radius = (isWet
      ? clamp(36 - speedNorm * 21, 13, 36)
      : clamp(10.2 - speedNorm * 6.6, 2.8, 10.2)) * taper * wobble;
    const stampSize = radius * (isWet ? 2.8 : 2.5);
    const step = isWet ? Math.max(2.2, radius * 0.32) : Math.max(0.7, radius * 0.46);
    const steps = clamp(Math.ceil(distance / step), 1, 64);

    // The broad underlay gives the wet stroke its paper-bleed; the thin
    // central line keeps a dark, living core beneath the dry stamp texture.
    artCtx.save();
    artCtx.lineCap = "round";
    artCtx.lineJoin = "round";
    artCtx.strokeStyle = isWet
      ? `rgba(${INK}, 0.048)`
      : `rgba(${INK}, 0.16)`;
    artCtx.lineWidth = isWet ? radius * 1.24 : Math.max(0.55, radius * 0.36);
    artCtx.beginPath();
    artCtx.moveTo(x1, y1);
    artCtx.lineTo(x2, y2);
    artCtx.stroke();

    if (isWet) {
      artCtx.strokeStyle = `rgba(${INK}, ${0.1 - speedNorm * 0.025})`;
      artCtx.lineWidth = Math.max(2.5, radius * 0.48);
      artCtx.beginPath();
      artCtx.moveTo(x1, y1);
      artCtx.lineTo(x2, y2);
      artCtx.stroke();
    }
    artCtx.restore();

    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = x1 + (x2 - x1) * t;
      const y = y1 + (y2 - y1) * t;
      const stamps = isWet ? wetStamps : fineStamps;
      const stamp = stamps[Math.floor(Math.random() * stamps.length)];
      const inkPulse = 0.92 + Math.sin(progress * 0.05 + brush.seed * 0.7) * 0.08;
      const alpha = (isWet
        ? (0.29 - speedNorm * 0.075) * (0.72 + Math.random() * 0.52)
        : (0.9 - speedNorm * 0.24) * (0.78 + Math.random() * 0.3)) * inkPulse;
      const rotation = angle + (Math.random() - 0.5) * (isWet ? 0.32 : 0.38);
      const side = (Math.random() - 0.5) * radius * (isWet ? 0.5 : 0.34);

      artCtx.save();
      artCtx.translate(
        x + Math.cos(angle + Math.PI / 2) * side,
        y + Math.sin(angle + Math.PI / 2) * side
      );
      artCtx.rotate(rotation);
      artCtx.scale(1 + Math.random() * 0.04, isWet ? 0.9 + Math.random() * 0.15 : 0.8 + Math.random() * 0.18);
      artCtx.globalAlpha = alpha;
      artCtx.drawImage(stamp, -stampSize / 2, -stampSize / 2, stampSize, stampSize);
      artCtx.restore();
    }

    if (isWet && !initial && Math.random() < 0.1) {
      artCtx.save();
      artCtx.globalAlpha = 0.08 + Math.random() * 0.06;
      artCtx.fillStyle = `rgba(${INK}, 1)`;
      artCtx.beginPath();
      artCtx.arc(
        x2 + (Math.random() - 0.5) * radius * 1.4,
        y2 + (Math.random() - 0.5) * radius * 1.4,
        Math.max(1, radius * 0.05),
        0,
        TAU
      );
      artCtx.fill();
      artCtx.restore();
    }
  }

  function stampSeal(x, y) {
    if (!seals.length) return;
    const seal = seals[sealStyleIndex] || seals[0];
    const size = clamp(W * 0.052, 48, 70);
    artCtx.save();
    artCtx.translate(x, y);
    artCtx.rotate((Math.random() - 0.5) * 0.14);
    artCtx.globalAlpha = 0.9;
    artCtx.drawImage(seal.canvas, -size / 2, -size / 2, size, size);
    artCtx.restore();
    hasInk = true;
    markFirstStroke();
  }

  function splashInk(x, y) {
    const now = performance.now();
    if (now - lastSplashAt < 550) return;
    lastSplashAt = now;

    const scale = clamp(Math.min(W, H) * 0.16, 72, 155);
    const random = Math.random;
    const stamp = wetStamps[Math.floor(random() * wetStamps.length)];

    artCtx.save();
    artCtx.translate(x, y);

    // A soft outer wash, then a darker, slightly offset centre. The irregular
    // wet stamps keep the splash from looking like a perfect vector circle.
    artCtx.globalAlpha = 0.12;
    artCtx.rotate(random() * TAU);
    artCtx.drawImage(stamp, -scale, -scale * 0.9, scale * 2, scale * 1.8);

    for (let i = 0; i < 3; i++) {
      const sx = (random() - 0.5) * scale * 0.38;
      const sy = (random() - 0.5) * scale * 0.3;
      const size = scale * (0.82 + random() * 0.44);
      artCtx.save();
      artCtx.translate(sx, sy);
      artCtx.rotate(random() * TAU);
      artCtx.globalAlpha = 0.46 + random() * 0.16;
      artCtx.drawImage(stamp, -size / 2, -size / 2, size, size);
      artCtx.restore();
    }

    // Deep, wet centre: a soft radial pool with an irregular edge.
    const pool = artCtx.createRadialGradient(0, 0, 0, 0, 0, scale * 0.58);
    pool.addColorStop(0, `rgba(${INK}, 0.5)`);
    pool.addColorStop(0.4, `rgba(${INK}, 0.3)`);
    pool.addColorStop(0.74, `rgba(${INK}, 0.1)`);
    pool.addColorStop(1, `rgba(${INK}, 0)`);
    artCtx.fillStyle = pool;
    artCtx.beginPath();
    artCtx.arc(0, 0, scale * 0.6, 0, TAU);
    artCtx.fill();

    const coreStamp = fineStamps[Math.floor(random() * fineStamps.length)];
    artCtx.save();
    artCtx.rotate(random() * TAU);
    artCtx.globalAlpha = 0.56 + random() * 0.16;
    artCtx.drawImage(coreStamp, -scale * 0.3, -scale * 0.27, scale * 0.6, scale * 0.54);
    artCtx.restore();

    // Radial tendrils and droplets: a little wild, but still a single action.
    const tendrils = 12;
    for (let i = 0; i < tendrils; i++) {
      const angle = random() * TAU;
      const length = scale * (0.35 + random() * 0.85);
      const start = scale * (0.14 + random() * 0.22);
      artCtx.save();
      artCtx.rotate(angle);
      artCtx.strokeStyle = `rgba(${INK}, ${0.24 + random() * 0.38})`;
      artCtx.lineCap = "round";
      artCtx.lineWidth = 0.9 + random() * 3.6;
      artCtx.beginPath();
      artCtx.moveTo(start, 0);
      artCtx.quadraticCurveTo(length * 0.62, (random() - 0.5) * 16, length, (random() - 0.5) * 9);
      artCtx.stroke();
      artCtx.restore();
    }

    for (let i = 0; i < 48; i++) {
      const angle = random() * TAU;
      const distance = scale * (0.16 + random() * 1.35);
      const size = 0.8 + Math.pow(random(), 2) * 9;
      artCtx.save();
      artCtx.translate(Math.cos(angle) * distance, Math.sin(angle) * distance * 0.84);
      artCtx.rotate(angle + Math.PI / 2);
      artCtx.fillStyle = `rgba(${INK}, ${0.2 + random() * 0.64})`;
      artCtx.beginPath();
      artCtx.ellipse(0, 0, size, size * (0.35 + random() * 0.8), 0, 0, TAU);
      artCtx.fill();
      artCtx.restore();
    }

    artCtx.restore();
    hasInk = true;
    markFirstStroke();
  }

  function buildSealPicker() {
    if (!sealPicker) return;
    sealPicker.replaceChildren();

    seals.forEach((seal, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "seal-choice";
      button.dataset.sealIndex = String(index);
      button.title = seal.name;
      button.setAttribute("aria-label", `选择${seal.name}`);
      button.setAttribute("aria-pressed", "false");

      const thumb = document.createElement("canvas");
      thumb.className = "seal-choice__canvas";
      thumb.width = 56;
      thumb.height = 56;
      const thumbCtx = thumb.getContext("2d");
      thumbCtx.drawImage(seal.canvas, 2, 2, 52, 52);
      button.appendChild(thumb);

      button.addEventListener("click", () => selectSeal(index));
      sealPicker.appendChild(button);
    });

    updateSealPicker();
  }

  function selectSeal(index) {
    if (!seals[index]) return;
    sealStyleIndex = index;
    updateSealPicker();
    const seal = seals[index];
    const sealButton = toolButtons.find((button) => button.dataset.tool === "seal");
    if (sealButton) {
      sealButton.setAttribute("aria-label", `朱砂印，捏合手势，当前样式：${seal.name}`);
      sealButton.title = seal.name;
    }
    liveStatus.textContent = `已选择印章样式：${seal.name}`;
  }

  function updateSealPicker() {
    if (!sealPicker) return;
    sealPicker.hidden = activeTool !== "seal";
    if (sealPicker.hidden) return;
    const buttons = Array.from(sealPicker.querySelectorAll(".seal-choice"));
    buttons.forEach((button, index) => {
      const active = index === sealStyleIndex;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  function pulseSealTool() {
    const button = toolButtons.find((item) => item.dataset.tool === "seal");
    if (!button) return;
    window.clearTimeout(sealPulseTimer);
    button.classList.remove("is-pulse");
    // Restart the CSS pulse even if the user pinches twice quickly.
    void button.offsetWidth;
    button.classList.add("is-pulse");
    sealPulseTimer = window.setTimeout(() => {
      button.classList.remove("is-pulse");
    }, 620);
  }

  function markFirstStroke() {
    if (!firstStroke) return;
    firstStroke = false;
    updateReadout();
  }

  /* ==========================================================
     Cursor overlay
     ========================================================== */

  function drawCursor(now) {
    cursorCtx.clearRect(0, 0, W, H);

    if (!target.visible) return;
    if (inputMode === "pointer" && !pointer.inside) return;

    const drawing = brush.active;
    let x = drawing ? brush.x : target.x;
    let y = drawing ? brush.y : target.y;
    if (inputMode === "hand") {
      x = target.x;
      y = target.y;
    }

    let mode = activeTool;
    if (inputMode === "hand") {
      mode = handGesture === "pinch"
        ? "seal"
        : handGesture === "lift"
          ? "lift"
          : handGesture === "fist"
            ? "splash"
            : activeTool;
    }

    const seconds = now / 1000;
    cursorCtx.save();
    cursorCtx.translate(x, y);

    if (mode === "splash") {
      const radius = 17;
      cursorCtx.strokeStyle = `rgba(${INK}, 0.46)`;
      cursorCtx.lineWidth = 0.8;
      cursorCtx.setLineDash([2, 4]);
      cursorCtx.beginPath();
      cursorCtx.arc(0, 0, radius, 0, TAU);
      cursorCtx.stroke();
      cursorCtx.setLineDash([]);
      for (let i = 0; i < 5; i++) {
        const angle = i * (TAU / 5) + seconds * 0.3;
        const distance = radius + 6 + i * 2;
        cursorCtx.fillStyle = `rgba(${INK}, ${0.35 - i * 0.04})`;
        cursorCtx.beginPath();
        cursorCtx.arc(Math.cos(angle) * distance, Math.sin(angle) * distance, 1.2, 0, TAU);
        cursorCtx.fill();
      }
      cursorCtx.restore();
      return;
    }

    if (mode === "seal") {
      const s = 8;
      cursorCtx.strokeStyle = `rgba(${RED}, 0.82)`;
      cursorCtx.lineWidth = 0.85;
      cursorCtx.strokeRect(-s, -s, s * 2, s * 2);
      cursorCtx.fillStyle = `rgba(${RED}, 0.8)`;
      cursorCtx.beginPath();
      cursorCtx.arc(0, 0, 1.5, 0, TAU);
      cursorCtx.fill();
      cursorCtx.restore();
      return;
    }

    const isLift = mode === "lift";
    const isWet = mode === "wet" || (inputMode === "hand" && activeTool === "wet");
    const radius = isWet ? 18 : 8.5;

    cursorCtx.strokeStyle = "rgba(242, 237, 226, 0.38)";
    cursorCtx.lineWidth = 2.4;
    cursorCtx.beginPath();
    cursorCtx.arc(0, 0, radius, 0, TAU);
    cursorCtx.stroke();

    cursorCtx.strokeStyle = isLift
      ? `rgba(${INK}, 0.23)`
      : `rgba(${INK}, ${drawing ? 0.68 : 0.5})`;
    cursorCtx.lineWidth = 0.75;
    if (isLift) cursorCtx.setLineDash([1.5, 4.5]);
    cursorCtx.beginPath();
    cursorCtx.arc(0, 0, radius, 0, TAU);
    cursorCtx.stroke();
    cursorCtx.setLineDash([]);

    cursorCtx.fillStyle = isLift
      ? `rgba(${INK}, 0.2)`
      : `rgba(${INK}, ${drawing ? 0.76 : 0.55})`;
    cursorCtx.beginPath();
    cursorCtx.arc(0, 0, 1.45, 0, TAU);
    cursorCtx.fill();

    cursorCtx.strokeStyle = `rgba(${INK}, ${drawing ? 0.32 : 0.2})`;
    cursorCtx.lineWidth = 0.65;
    for (let i = 0; i < 4; i++) {
      const angle = i * (TAU / 4) + seconds * 0.05;
      const inner = radius + 3.5;
      const outer = radius + (drawing ? 7 : 5.5);
      cursorCtx.beginPath();
      cursorCtx.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner);
      cursorCtx.lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer);
      cursorCtx.stroke();
    }

    cursorCtx.restore();
  }

  /* ==========================================================
     Pointer input
     ========================================================== */

  function bindPointer() {
    board.addEventListener("pointerdown", onPointerDown, { passive: false });
    board.addEventListener("pointermove", onPointerMove, { passive: false });
    board.addEventListener("pointerup", onPointerUp, { passive: false });
    board.addEventListener("pointercancel", onPointerUp, { passive: false });
    board.addEventListener("pointerleave", onPointerLeave, { passive: true });
    board.addEventListener("contextmenu", (event) => {
      if (!isUiTarget(event)) event.preventDefault();
    });
    window.addEventListener("pointerup", onPointerUp, { passive: true });
  }

  function isUiTarget(event) {
    return Boolean(
      event.target &&
      event.target.closest &&
      event.target.closest("button, .topbar, .dock, .camera")
    );
  }

  function onPointerDown(event) {
    if (event.button !== undefined && event.button !== 0) return;
    if (isUiTarget(event)) return;
    if (inputMode !== "pointer") return;

    pointer.id = event.pointerId;
    pointer.down = true;
    pointer.inside = true;
    pointer.visible = true;
    pointer.type = event.pointerType || "mouse";
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    target.x = pointer.x;
    target.y = pointer.y;
    target.visible = true;

    if (activeTool === "seal") {
      stampSeal(pointer.x, pointer.y);
      pointer.down = false;
      pulseSealTool();
      updateReadout();
      liveStatus.textContent = "已落朱砂印";
    } else {
      brush.active = false;
      beginStroke(pointer.x, pointer.y, activeTool);
    }

    try {
      board.setPointerCapture(event.pointerId);
    } catch (error) {
      // Pointer capture is best-effort.
    }
    event.preventDefault();
  }

  function onPointerMove(event) {
    if (inputMode !== "pointer") return;

    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.type = event.pointerType || "mouse";

    if (pointer.down && pointer.id === event.pointerId) {
      pointer.inside = true;
      pointer.visible = true;
      target.x = pointer.x;
      target.y = pointer.y;
      target.visible = true;
      event.preventDefault();
      return;
    }

    if (isUiTarget(event)) {
      pointer.inside = false;
      pointer.visible = false;
      target.visible = false;
      return;
    }

    pointer.inside = true;
    pointer.visible = true;
    target.x = pointer.x;
    target.y = pointer.y;
    target.visible = true;
  }

  function onPointerUp(event) {
    if (pointer.id !== null && event.pointerId !== undefined && event.pointerId !== pointer.id) return;
    if (!pointer.down && pointer.id === null) return;

    pointer.down = false;
    pointer.id = null;
    try {
      board.releasePointerCapture(event.pointerId);
    } catch (error) {
      // Pointer capture is best-effort.
    }
    endStroke();

    if (pointer.type === "touch") {
      pointer.inside = false;
      pointer.visible = false;
      target.visible = false;
    }
  }

  function onPointerLeave() {
    if (pointer.down) return;
    pointer.inside = false;
    pointer.visible = false;
    if (inputMode === "pointer") target.visible = false;
  }

  /* ==========================================================
     Hand input
     ========================================================== */

  function startHand() {
    if (handLoading || inputMode === "hand") return;
    if (!window.HandInput) {
      showToast("手部识别脚本未加载。");
      return;
    }

    handLoading = true;
    cameraPanel.hidden = false;
    setCameraStatus("requesting", "连接镜头");
    setHandButton("loading");
    board.dataset.hand = "on";

    handInstance = new HandInput({
      container: cameraStage,
      onReady: handleHandReady,
      onStatus: ({ status, label }) => {
        if (status === "error") return;
        setCameraStatus(status, label);
        if (status === "tracking") {
          cameraSignal.dataset.state = "tracking";
        }
      },
      onError: handleHandError
    });

    handInstance.start().catch(() => {
      handleHandError("手部识别启动失败，可以继续用鼠标。");
    });
  }

  function handleHandReady() {
    handLoading = false;
    inputMode = "hand";
    board.dataset.input = "hand";
    board.dataset.hand = "on";
    cameraPanel.hidden = false;
    setHandButton("active");
    setCameraStatus("waiting", "等待手");
    handPresent = false;
    handGesture = null;
    lastHandGesture = null;
    endStroke();
    target.visible = false;
    updateReadout();
    showToast("手部已就绪 · 一指细，二指润，张掌抬，握拳泼墨，捏合落印", 4200);
    liveStatus.textContent = "手部识别已开启。一指细笔，二指润笔，张掌抬笔，握拳泼墨，捏合落印。";
  }

  function handleHandError(message) {
    handLoading = false;
    inputMode = "pointer";
    board.dataset.input = "pointer";
    board.dataset.hand = "off";
    cameraPanel.hidden = true;
    setHandButton("off");
    handPresent = false;
    handGesture = null;
    lastHandGesture = null;
    target.visible = false;
    endStroke();

    if (handInstance) {
      try {
        handInstance.stop();
      } catch (error) {
        // Ignore a partially initialized hand input.
      }
      handInstance = null;
    }

    updateReadout();
    showToast(message || "手部识别不可用，已切回鼠标。", 3000);
    liveStatus.textContent = "手部识别不可用，已切回鼠标。";
  }

  function stopHand() {
    const wasHand = inputMode === "hand" || handLoading;

    if (handInstance) {
      try {
        handInstance.stop();
      } catch (error) {
        // Ignore a partially initialized hand input.
      }
      handInstance = null;
    }

    handLoading = false;
    inputMode = "pointer";
    handPresent = false;
    handGesture = null;
    lastHandGesture = null;
    cameraPanel.hidden = true;
    board.dataset.input = "pointer";
    board.dataset.hand = "off";
    setHandButton("off");
    target.visible = false;
    endStroke();
    updateReadout();

    if (wasHand) {
      showToast("已切回鼠标。", 1400);
      liveStatus.textContent = "已切回鼠标落墨。";
    }
  }

  function toggleHand() {
    if (handLoading) {
      stopHand();
      showToast("已取消手部识别。", 1600);
      return;
    }
    if (inputMode === "hand") {
      stopHand();
      return;
    }
    startHand();
  }

  function setHandButton(state) {
    handToggle.classList.toggle("is-loading", state === "loading");
    handToggle.setAttribute("aria-pressed", state === "active" || state === "loading" ? "true" : "false");
    if (state === "loading") {
      handLabel.textContent = "准备中";
      handToggle.title = "取消手部识别";
    } else if (state === "active") {
      handLabel.textContent = "识别中";
      handToggle.title = "关闭手部识别，切回鼠标";
    } else {
      handLabel.textContent = "手部识别";
      handToggle.title = "开启手部识别";
    }
  }

  function setCameraStatus(state, label) {
    cameraSignal.dataset.state = state;
    cameraState.textContent = label || "";
  }

  function updateReadout() {
    readout.classList.toggle("is-lift", false);
    readout.classList.toggle("is-stamp", false);

    if (inputMode === "hand") {
      if (handLoading) {
        readout.textContent = "手部 · 准备中";
      } else if (!handPresent) {
        readout.textContent = "手部 · 等待手掌";
      } else if (handGesture === "fine" || handGesture === "wet") {
        readout.textContent = GESTURE_LABEL[handGesture];
      } else if (handGesture === "lift") {
        readout.textContent = GESTURE_LABEL.lift;
        readout.classList.add("is-lift");
      } else if (handGesture === "fist") {
        readout.textContent = GESTURE_LABEL.fist;
        readout.classList.add("is-stamp");
      } else if (handGesture === "pinch") {
        readout.textContent = GESTURE_LABEL.pinch;
        readout.classList.add("is-stamp");
      } else {
        readout.textContent = "手部 · 识别中";
      }
      return;
    }

    if (activeTool === "seal") {
      readout.textContent = firstStroke ? "点击纸面落印 · 朱砂" : "鼠标 · 落印";
      return;
    }
    if (firstStroke) {
      readout.textContent = `拖动落墨 · ${TOOL_LABEL[activeTool]}`;
    } else {
      readout.textContent = `鼠标 · ${TOOL_LABEL[activeTool]}`;
    }
  }

  /* ==========================================================
     UI & lifecycle
     ========================================================== */

  function bindUi() {
    toolButtons.forEach((button) => {
      button.addEventListener("click", () => {
        if (inputMode === "hand") return;
        endStroke();
        setActiveTool(button.dataset.tool, true);
      });
    });

    handToggle.addEventListener("click", toggleHand);
    saveBtn.addEventListener("click", saveImage);
    clearBtn.addEventListener("click", requestClear);

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        endStroke();
        pointer.down = false;
      }
      lastFrame = performance.now();
    });
  }

  function setActiveTool(tool, announce = true) {
    if (!TOOL_LABEL[tool]) return;
    const changed = activeTool !== tool;
    activeTool = tool;
    updateToolUi(tool);
    if (announce) {
      updateReadout();
      if (changed) liveStatus.textContent = `已选择${TOOL_LABEL[tool]}`;
    }
  }

  function updateToolUi(tool) {
    toolButtons.forEach((button) => {
      const selected = button.dataset.tool === tool;
      button.classList.toggle("is-active", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
    updateSealPicker();
    if (tool === "seal") {
      const seal = seals[sealStyleIndex];
      const sealButton = toolButtons.find((button) => button.dataset.tool === "seal");
      if (seal && sealButton) {
        sealButton.setAttribute("aria-label", `朱砂印，捏合手势，当前样式：${seal.name}`);
        sealButton.title = seal.name;
      }
    }
  }

  function requestClear() {
    if (inputMode === "hand") {
      // The board remains usable, but clearing from a hand session is
      // intentionally explicit through the button.
    }

    if (!hasInk) {
      clearPaper();
      showToast("已换新纸。", 1400);
      return;
    }

    if (clearArmed) {
      clearPaper();
      disarmClear();
      showToast("已换新纸。", 1600);
      liveStatus.textContent = "已换一张新纸。";
      return;
    }

    clearArmed = true;
    clearBtn.classList.add("is-armed");
    clearBtn.title = "再点一次换纸";
    showToast("再点一次换纸", 2200);
    window.clearTimeout(clearTimer);
    clearTimer = window.setTimeout(disarmClear, 2600);
  }

  function disarmClear() {
    clearArmed = false;
    clearBtn.classList.remove("is-armed");
    clearBtn.title = "换一张纸";
    window.clearTimeout(clearTimer);
  }

  function clearPaper() {
    endStroke();
    artCtx.save();
    artCtx.setTransform(1, 0, 0, 1, 0, 0);
    artCtx.clearRect(0, 0, artCanvas.width, artCanvas.height);
    artCtx.restore();
    hasInk = false;
    firstStroke = true;
    disarmClear();
    setActiveTool("fine", false);
    updateReadout();
    liveStatus.textContent = "已换一张新纸，细笔已选。";
  }

  function saveImage() {
    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = Math.max(1, artCanvas.width);
    exportCanvas.height = Math.max(1, artCanvas.height);
    const ctx = exportCanvas.getContext("2d");

    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);

    // A barely-there paper wash keeps exported images from looking like flat UI.
    const gradient = ctx.createRadialGradient(
      exportCanvas.width * 0.5,
      exportCanvas.height * 0.05,
      0,
      exportCanvas.width * 0.5,
      exportCanvas.height * 0.05,
      Math.max(exportCanvas.width, exportCanvas.height) * 0.9
    );
    gradient.addColorStop(0, "rgba(255, 252, 244, 0.16)");
    gradient.addColorStop(1, "rgba(146, 134, 113, 0.08)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);

    ctx.drawImage(artCanvas, 0, 0);

    exportCanvas.toBlob((blob) => {
      if (!blob) {
        showToast("存图失败，请稍后再试。");
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const now = new Date();
      const stamp = [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, "0"),
        String(now.getDate()).padStart(2, "0"),
        "-",
        String(now.getHours()).padStart(2, "0"),
        String(now.getMinutes()).padStart(2, "0"),
        String(now.getSeconds()).padStart(2, "0")
      ].join("");
      link.href = url;
      link.download = `moshi-${stamp}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("已存为图片。", 1600);
      liveStatus.textContent = "画作已保存为 PNG 图片。";
    }, "image/png");
  }

  function showToast(message, duration = 2200) {
    window.clearTimeout(toastTimer);
    // The dock grows when the seal picker is open; keep notifications just
    // above whatever height the controls currently occupy.
    const dockRect = dock.getBoundingClientRect();
    toast.style.bottom = `${Math.max(54, window.innerHeight - dockRect.top + 12)}px`;
    toast.textContent = message;
    toast.classList.add("is-visible");
    toastTimer = window.setTimeout(() => {
      toast.classList.remove("is-visible");
    }, duration);
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a += 0x6d2b79f5;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

})();
