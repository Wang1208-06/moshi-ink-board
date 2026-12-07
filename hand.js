/**
 * hand.js
 * p5.js + ml5.js hand input for the ink board.
 *
 * p5.js owns the camera preview and hand skeleton.
 * ml5.js HandPose supplies the 21 landmarks.
 * The index fingertip (8) drives the brush.
 *
 * Gestures:
 *   one extended finger   -> fine brush
 *   two extended fingers  -> wet brush
 *   open palm             -> lift / move without ink
 *   thumb + index pinch   -> vermilion seal
 *
 * Distances are normalized by palm size so the pose works at any camera distance.
 */
(function () {
  "use strict";

  const INDEX_TIP = 8;
  const VIDEO_WIDTH = 640;
  const VIDEO_HEIGHT = 480;

  const FINGERS = [
    { name: "index", mcp: 5, pip: 6, tip: 8 },
    { name: "middle", mcp: 9, pip: 10, tip: 12 },
    { name: "ring", mcp: 13, pip: 14, tip: 16 },
    { name: "pinky", mcp: 17, pip: 18, tip: 20 }
  ];

  const CONNECTIONS = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [17, 18], [18, 19], [19, 20],
    [0, 17]
  ];

  const FINGER_BONES = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [5, 6], [6, 7], [7, 8],
    [9, 10], [10, 11], [11, 12],
    [13, 14], [14, 15], [15, 16],
    [17, 18], [18, 19], [19, 20]
  ];

  const STATUS_TEXT = {
    idle: "未开启",
    requesting: "连接镜头",
    acquiring: "取景中",
    loading: "加载模型",
    waiting: "等待手",
    tracking: "已识别",
    error: "不可用"
  };

  const GESTURE_DELAY = {
    fine: 190,
    wet: 210,
    lift: 120,
    fist: 300,
    pinch: 220
  };

  class HandInput {
    constructor(options = {}) {
      this.container = options.container || document.getElementById("handStage");
      this.onReady = options.onReady || function () {};
      this.onStatus = options.onStatus || function () {};
      this.onError = options.onError || function () {};
      this.onGesture = options.onGesture || function () {};

      this.resetSession();
      this.started = false;
      this.ready = false;
      this.status = "idle";
      this.error = "";
    }

    resetSession() {
      this.videoReady = false;
      this.modelReady = false;
      this.ready = false;
      this.hasHand = false;
      this.point = null;
      this.palmPoint = null;
      this.lastSeen = 0;
      this.gesture = null;
      this.candidate = null;
      this.candidateSince = 0;
      this.pinchActive = false;
      this.pose = null;
      this.hands = [];
      this.detectionStarted = false;
      this.p5 = null;
      this.capture = null;
      this.handPose = null;
      this._videoWatchdog = 0;
      this._modelWatchdog = 0;
      this._resizeObserver = null;
    }

    async start() {
      if (this.started) return;
      this.started = true;
      this.error = "";
      this.setStatus("requesting");

      if (!this.container) {
        this.fail("找不到摄像头显示区域。");
        return;
      }
      if (!window.p5) {
        this.fail("p5.js 未加载，请检查 lib/p5.min.js。");
        return;
      }
      if (!window.ml5) {
        this.fail("ml5.js 未加载，请检查 lib/ml5.min.js。");
        return;
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        this.fail("当前环境无法访问摄像头，请通过 localhost 或 HTTPS 打开。");
        return;
      }

      try {
        const probe = await this.requestCamera();
        probe.getTracks().forEach((track) => track.stop());
      } catch (error) {
        if (!this.started) return;
        const denied = error && (error.name === "NotAllowedError" || error.name === "SecurityError");
        this.fail(denied ? "摄像头权限被拒绝。可以继续用鼠标落墨。" : "没有找到可用摄像头。可以继续用鼠标落墨。");
        return;
      }

      if (!this.started) return;
      this.initSketch();
    }

    async requestCamera() {
      const base = { audio: false };
      try {
        return await navigator.mediaDevices.getUserMedia({
          ...base,
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } }
        });
      } catch (error) {
        if (error && (error.name === "OverconstrainedError" || error.name === "NotFoundError")) {
          return navigator.mediaDevices.getUserMedia({ ...base, video: true });
        }
        throw error;
      }
    }

    initSketch() {
      const self = this;

      try {
        this.p5 = new p5((p) => {
          p.setup = () => {
            const rect = self.container.getBoundingClientRect();
            const canvas = p.createCanvas(
              Math.max(1, Math.round(rect.width)),
              Math.max(1, Math.round(rect.height))
            );
            canvas.parent(self.container);
            p.pixelDensity(Math.min(2, Math.max(1, window.devicePixelRatio || 1)));
            p.frameRate(30);
            p.noSmooth();

            self.capture = p.createCapture({
              video: {
                facingMode: { ideal: "user" },
                width: { ideal: VIDEO_WIDTH },
                height: { ideal: VIDEO_HEIGHT }
              },
              audio: false
            }, () => self.handleVideoReady());
            self.capture.size(VIDEO_WIDTH, VIDEO_HEIGHT);
            self.capture.hide();

            self.loadModel();

            self._resizeObserver = new ResizeObserver(() => self.resizePreview());
            self._resizeObserver.observe(self.container);

            self._videoWatchdog = window.setTimeout(() => {
              if (!self.capture || !self.capture.elt || self.capture.elt.readyState < 2) {
                self.fail("摄像头没有画面，请检查系统权限。");
              }
            }, 10000);
          };

          p.draw = () => self.drawPreview(p);
        }, this.container);
      } catch (error) {
        this.fail("摄像头初始化失败。");
      }
    }

    resizePreview() {
      if (!this.p5 || !this.container) return;
      const rect = this.container.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      this.p5.resizeCanvas(Math.round(rect.width), Math.round(rect.height));
    }

    loadModel() {
      this.setStatus("loading");
      this._modelWatchdog = window.setTimeout(() => {
        if (!this.ready) this.fail("手部模型加载超时，请检查网络后重试。");
      }, 45000);

      try {
        this.handPose = ml5.handPose({ maxHands: 1, modelType: "lite" });
        this.handPose.ready
          .then(() => {
            window.clearTimeout(this._modelWatchdog);
            this.modelReady = true;
            this.maybeBecomeReady();
          })
          .catch(() => {
            this.fail("手部模型加载失败，请检查网络后重试。");
          });
      } catch (error) {
        this.fail("手部模型初始化失败，请刷新重试。");
      }
    }

    handleVideoReady() {
      window.clearTimeout(this._videoWatchdog);
      this.videoReady = true;
      if (this.capture && this.capture.elt) {
        this.capture.elt.setAttribute("playsinline", "");
        this.capture.elt.muted = true;
      }
      if (!this.ready) {
        this.setStatus(this.modelReady ? "waiting" : "loading");
      }
      this.maybeBecomeReady();
    }

    maybeBecomeReady() {
      if (!this.started || this.ready) return;
      if (!this.videoReady || !this.modelReady || !this.capture || !this.handPose) return;
      if (!this.capture.elt || this.capture.elt.readyState < 2) return;

      this.ready = true;
      this.startDetection();
      this.setStatus("waiting");
      this.onReady();
    }

    startDetection() {
      if (this.detectionStarted || !this.handPose) return;
      this.detectionStarted = true;

      try {
        this.handPose.detectStart(this.capture, (results) => {
          this.handleResults(results || []);
        });
      } catch (error) {
        this.fail("手部检测启动失败，请重试。");
      }
    }

    handleResults(results) {
      this.hands = results;
      const hand = results[0];
      if (!hand || !Array.isArray(hand.keypoints) || hand.keypoints.length < 21) {
        this.pose = null;
        return;
      }

      const keypoints = hand.keypoints;
      const tip = keypoints[INDEX_TIP];
      const palm = keypoints[9];
      if (!tip || !Number.isFinite(tip.x) || !Number.isFinite(tip.y)) return;

      const videoWidth = (this.capture && this.capture.elt && this.capture.elt.videoWidth) || VIDEO_WIDTH;
      const videoHeight = (this.capture && this.capture.elt && this.capture.elt.videoHeight) || VIDEO_HEIGHT;

      // Camera preview is mirrored, so the brush coordinate is mirrored too.
      const nextX = clamp(1 - tip.x / videoWidth, 0, 1);
      const nextY = clamp(tip.y / videoHeight, 0, 1);
      const nextPalmX = palm ? clamp(1 - palm.x / videoWidth, 0, 1) : nextX;
      const nextPalmY = palm ? clamp(palm.y / videoHeight, 0, 1) : nextY;

      if (!this.point) {
        this.point = { x: nextX, y: nextY };
        this.palmPoint = { x: nextPalmX, y: nextPalmY };
      } else {
        this.point.x += (nextX - this.point.x) * 0.48;
        this.point.y += (nextY - this.point.y) * 0.48;
        this.palmPoint = this.palmPoint || { x: nextPalmX, y: nextPalmY };
        this.palmPoint.x += (nextPalmX - this.palmPoint.x) * 0.42;
        this.palmPoint.y += (nextPalmY - this.palmPoint.y) * 0.42;
      }

      const now = performance.now();
      this.lastSeen = now;

      if (!this.hasHand) {
        this.hasHand = true;
        this.gesture = null;
        this.candidate = null;
        this.candidateSince = now;
        this.pinchActive = false;
        this.setStatus("tracking");
      }

      const analysis = HandInput.analyzeKeypoints(keypoints);

      // Thumb + index touching is the seal gesture. A fist can also put the
      // two tips close together, so a real pinch additionally has to keep the
      // hand relatively open and the pinch point away from the palm centre.
      const pinchNear = this.pinchActive
        ? analysis.pinchRatio < 0.48 && analysis.openness > 1.15 && analysis.pinchReach > 0.3
        : analysis.pinchRatio < 0.33 && analysis.openness > 1.35 && analysis.pinchReach > 0.45;
      this.pinchActive = pinchNear;

      let raw;
      if (pinchNear) {
        raw = "pinch";
      } else if (analysis.count >= 4) {
        raw = "lift";
      } else if (
        analysis.count === 0 ||
        (analysis.count === 1 && analysis.openness < 1.35)
      ) {
        // A fist occasionally keeps one knuckle looking "extended", and a
        // loose open hand can look closed for a frame. Requiring a low overall
        // openness prevents an accidental splash from a half-seen hand.
        raw = analysis.openness < 1.55 ? "fist" : "lift";
      } else if (analysis.count === 1) {
        raw = "fine";
      } else if (analysis.count === 2) {
        raw = "wet";
      } else {
        // Three fingers are intentionally a safe rest pose rather than
        // another tool, so a half-formed gesture never leaves stray ink.
        raw = "lift";
      }

      this.pose = {
        ...analysis,
        pinching: pinchNear,
        raw,
        extended: analysis.extended,
        indexTip: { x: nextX, y: nextY },
        palm: { x: nextPalmX, y: nextPalmY }
      };

      this.updateGesture(raw, now);
    }

    updateGesture(raw, now) {
      if (raw !== this.candidate) {
        this.candidate = raw;
        this.candidateSince = now;
      }

      if (raw === this.gesture) return;
      const delay = GESTURE_DELAY[raw] || 180;
      if (now - this.candidateSince < delay) return;

      this.gesture = raw;
      this.onGesture(raw);
    }

    getPoint() {
      if (!this.ready) return null;
      const now = performance.now();
      if (!this.point || now - this.lastSeen > 420) {
        this.clearHand();
        return null;
      }
      return this.point;
    }

    getGesture() {
      return this.hasHand ? this.gesture : null;
    }

    getPalmPoint() {
      if (!this.ready || !this.hasHand || !this.palmPoint) return null;
      const now = performance.now();
      if (now - this.lastSeen > 420) return null;
      return this.palmPoint;
    }

    getPose() {
      return this.hasHand ? this.pose : null;
    }

    clearHand() {
      if (!this.hasHand && !this.gesture) return;
      this.hasHand = false;
      this.point = null;
      this.palmPoint = null;
      this.pose = null;
      this.gesture = null;
      this.candidate = null;
      this.pinchActive = false;
      this.setStatus("waiting");
      this.onGesture(null);
    }

    setStatus(status) {
      if (this.status === status) return;
      this.status = status;
      this.onStatus({
        status,
        label: STATUS_TEXT[status] || status
      });
    }

    fail(message) {
      if (!this.started || this.error) return;
      this.error = message;
      this.ready = false;
      this.hasHand = false;
      this.gesture = null;
      this.setStatus("error");
      this.stopCamera();
      this.teardownP5();
      this.onError(message);
    }

    teardownP5() {
      if (!this.p5) return;
      try {
        this.p5.remove();
      } catch (error) {
        // p5 may already be gone.
      }
      this.p5 = null;
      if (this.container) {
        this.container.replaceChildren();
      }
    }

    stopCamera() {
      window.clearTimeout(this._videoWatchdog);
      window.clearTimeout(this._modelWatchdog);
      if (this.capture && this.capture.elt && this.capture.elt.srcObject) {
        try {
          this.capture.elt.srcObject.getTracks().forEach((track) => track.stop());
        } catch (error) {
          // Stream may already be closed.
        }
      }
      if (this._resizeObserver) {
        this._resizeObserver.disconnect();
        this._resizeObserver = null;
      }
    }

    stop() {
      this.started = false;
      this.stopCamera();
      this.teardownP5();
      this.handPose = null;
      this.capture = null;
      this.ready = false;
      this.videoReady = false;
      this.modelReady = false;
      this.hasHand = false;
      this.point = null;
      this.palmPoint = null;
      this.gesture = null;
      this.candidate = null;
      this.pinchActive = false;
      this.pose = null;
      this.hands = [];
      this.error = "";
      this.setStatus("idle");
    }

    drawPreview(p) {
      const w = p.width;
      const h = p.height;
      if (!w || !h) return;

      if (this.capture && this.capture.elt && this.capture.elt.readyState >= 2) {
        if (!this.videoReady) this.videoReady = true;
        if (!this.ready) this.maybeBecomeReady();
      }

      p.clear();

      if (this.capture && this.capture.elt && this.capture.elt.readyState >= 2) {
        p.push();
        p.translate(w, 0);
        p.scale(-1, 1);
        try {
          p.drawingContext.filter = "grayscale(1) contrast(1.08) brightness(1.04)";
        } catch (error) {
          // Optional canvas filter.
        }
        p.image(this.capture, 0, 0, w, h);
        try {
          p.drawingContext.filter = "none";
        } catch (error) {
          // Optional canvas filter.
        }
        p.pop();

        p.noStroke();
        p.fill(242, 237, 226, 26);
        p.rect(0, 0, w, h);
      } else {
        p.noStroke();
        p.fill(227, 220, 207);
        p.rect(0, 0, w, h);
      }

      this.drawSkeleton(p, w, h);
      this.drawFrame(p, w, h);

      if (!this.hasHand) {
        const progress = (p.millis() * 0.00011) % 1;
        const lineY = h * (0.18 + progress * 0.64);
        p.stroke(23, 21, 18, 22);
        p.strokeWeight(1);
        p.line(w * 0.12, lineY, w * 0.88, lineY);
      }
    }

    drawSkeleton(p, w, h) {
      const hand = this.hands[0];
      if (!hand || !Array.isArray(hand.keypoints)) return;

      const videoWidth = (this.capture && this.capture.elt && this.capture.elt.videoWidth) || VIDEO_WIDTH;
      const videoHeight = (this.capture && this.capture.elt && this.capture.elt.videoHeight) || VIDEO_HEIGHT;
      const points = hand.keypoints.map((point) => ({
        x: w - (point.x / videoWidth) * w,
        y: (point.y / videoHeight) * h
      }));

      const pose = this.pose;
      const extended = pose ? pose.extended : [false, false, false, false];

      p.push();
      p.noFill();
      p.strokeWeight(1);

      // Palm bones are quiet; finger bones light up when extended.
      const palmBones = [[0, 5], [5, 9], [9, 13], [13, 17], [0, 17]];
      for (const [from, to] of palmBones) {
        if (!points[from] || !points[to]) continue;
        p.stroke(27, 25, 21, 62);
        p.line(points[from].x, points[from].y, points[to].x, points[to].y);
      }

      const fingerBones = [
        { bones: [[5, 6], [6, 7], [7, 8]], active: extended[0] },
        { bones: [[9, 10], [10, 11], [11, 12]], active: extended[1] },
        { bones: [[13, 14], [14, 15], [15, 16]], active: extended[2] },
        { bones: [[17, 18], [18, 19], [19, 20]], active: extended[3] },
        { bones: [[0, 1], [1, 2], [2, 3], [3, 4]], active: pose && pose.pinching }
      ];

      for (const finger of fingerBones) {
        p.stroke(finger.active ? [163, 56, 46, 176] : [27, 25, 21, 44]);
        for (const [from, to] of finger.bones) {
          if (!points[from] || !points[to]) continue;
          p.line(points[from].x, points[from].y, points[to].x, points[to].y);
        }
      }

      for (let i = 0; i < points.length; i++) {
        if (!points[i]) continue;
        p.noStroke();
        p.fill(27, 25, 21, i === INDEX_TIP ? 0 : 78);
        p.circle(points[i].x, points[i].y, i === INDEX_TIP ? 0 : 1.8);
      }

      if (pose && pose.pinching && points[4] && points[8]) {
        p.stroke(163, 56, 46, 210);
        p.strokeWeight(1.4);
        p.line(points[4].x, points[4].y, points[8].x, points[8].y);
      }

      const tip = points[INDEX_TIP];
      if (tip) {
        p.noFill();
        p.stroke(242, 237, 226, 210);
        p.strokeWeight(2);
        p.circle(tip.x, tip.y, 9);
        p.noStroke();
        p.fill(163, 56, 46, 236);
        p.circle(tip.x, tip.y, 3.6);
      }
      p.pop();
    }

    drawFrame(p, w, h) {
      p.push();
      p.noFill();
      p.stroke(27, 25, 21, 36);
      p.strokeWeight(1);
      const inset = 7;
      const corner = 10;
      p.beginShape();
      p.vertex(inset, inset + corner);
      p.vertex(inset, inset);
      p.vertex(inset + corner, inset);
      p.endShape();
      p.beginShape();
      p.vertex(w - inset - corner, inset);
      p.vertex(w - inset, inset);
      p.vertex(w - inset, inset + corner);
      p.endShape();
      p.beginShape();
      p.vertex(inset, h - inset - corner);
      p.vertex(inset, h - inset);
      p.vertex(inset + corner, h - inset);
      p.endShape();
      p.beginShape();
      p.vertex(w - inset - corner, h - inset);
      p.vertex(w - inset, h - inset);
      p.vertex(w - inset, h - inset - corner);
      p.endShape();
      p.pop();
    }

    /**
     * Pure landmark analysis, exposed so the pose maths can be tested
     * without a camera. Coordinates may be in any common scale.
     */
    static analyzeKeypoints(keypoints) {
      const kp = keypoints;
      const wrist = kp[0];
      const middleMcp = kp[9];
      const indexMcp = kp[5];
      const pinkyMcp = kp[17];
      const palmSize = Math.max(
        distance(wrist, middleMcp),
        distance(indexMcp, pinkyMcp),
        0.0001
      );

      const extended = FINGERS.map((finger) => isFingerExtended(kp, finger, palmSize));
      const count = extended.filter(Boolean).length;
      const openness = Math.max(
        ...FINGERS.map((finger) => distance(kp[finger.tip], wrist) / palmSize)
      );
      const pinchRatio = distance(kp[4], kp[8]) / palmSize;
      const pinchPoint = {
        x: (kp[4].x + kp[8].x) / 2,
        y: (kp[4].y + kp[8].y) / 2
      };
      // Distance from the palm centre separates a real pinch (out in front)
      // from a fist, where the thumb and folded index tips sit over the palm.
      const pinchReach = distance(pinchPoint, middleMcp) / palmSize;

      return {
        palmSize,
        extended,
        count,
        openness,
        pinchRatio,
        pinchReach
      };
    }
  }

  function isFingerExtended(kp, finger, palmSize) {
    const wrist = kp[0];
    const mcp = kp[finger.mcp];
    const pip = kp[finger.pip];
    const tip = kp[finger.tip];
    if (!wrist || !mcp || !pip || !tip) return false;

    const tipToWrist = distance(tip, wrist);
    const pipToWrist = distance(pip, wrist);
    const tipToMcp = distance(tip, mcp);

    const a = normalize({ x: pip.x - mcp.x, y: pip.y - mcp.y });
    const b = normalize({ x: tip.x - pip.x, y: tip.y - pip.y });
    const straightness = a.x * b.x + a.y * b.y;

    return (
      tipToWrist > pipToWrist + palmSize * 0.055 &&
      tipToMcp > palmSize * 0.34 &&
      straightness > 0.08
    );
  }

  function normalize(v) {
    const length = Math.hypot(v.x, v.y) || 1;
    return { x: v.x / length, y: v.y / length };
  }

  function distance(a, b) {
    if (!a || !b) return 0;
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  window.HandInput = HandInput;
})();
