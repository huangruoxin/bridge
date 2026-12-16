/* 搭桥过汽车：DOM 绑定、Canvas 渲染、指针/触摸/键盘输入与无障碍播报。 */
(function (root) {
  'use strict';
  var Bridge = root.Bridge;
  var config = Bridge.config;
  var doc = typeof document !== 'undefined' ? document : null;

  function $(id) { return doc ? doc.getElementById(id) : null; }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /* 命中/吸附/拖动阈值以 CSS 像素定义，再按画布缩放折算到逻辑像素。
   * 这样在窄屏（例如 375px 视口）上手指热区不会缩到几像素（F2）。 */
  var TOL = {
    endpoint: 22,   // 从锚点/已有端点起笔续建
    snap: 22,       // 端点与地面吸附
    select: 16,     // 抓取积木中段以移动
    drag: 6,        // 判定为拖动的位移
    longCancel: 5   // 长按删除允许的抖动
  };

  function pointToSegment(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    var len2 = dx * dx + dy * dy;
    var t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
    t = clamp(t, 0, 1);
    return { x: ax + dx * t, y: ay + dy * t };
  }

  function UI(game, canvas) {
    this.game = game;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.tool = 'road';
    this.draftAngle = 0;
    this.gesture = null;
    this.preview = null;
    this.toast = null;
    this.acc = 0;
    this.lastTime = 0;
    // 光标落在锚点实际坐标上：普通 40px 方向键即可吸附两岸，无需隐藏微调键（F3）。
    this.cursor = { x: config.LEVELS[0].anchors[0].x, y: config.LEVELS[0].anchors[0].y };
    this.pendingStart = null;
    this.dom = {
      level: $('hud-level'),
      materials: $('hud-materials'),
      timer: $('hud-timer'),
      live: $('status-live'),
      result: $('result-panel'),
      resultTitle: $('result-title'),
      resultReason: $('result-reason'),
      rotate: $('btn-rotate'),
      remove: $('btn-delete'),
      undo: $('btn-undo'),
      reset: $('btn-reset'),
      start: $('btn-start'),
      next: $('btn-next'),
      road: $('tool-road'),
      support: $('tool-support')
    };
    this.bindEvents();
    this.resizeCanvas();
    this.syncControls();
    this.updateHud();
    this.announce(game.level.name + '：' + game.level.hint);
    this.loop = this.loop.bind(this);
    root.requestAnimationFrame(this.loop);
  }

  UI.prototype.announce = function (text) {
    if (this.dom.live) this.dom.live.textContent = text;
    this.toast = { text: text, until: Date.now() + 2200 };
  };

  /* ---------- DOM 事件 ---------- */

  UI.prototype.bindEvents = function () {
    var self = this;
    var g = this.game;

    g.onEvent = function (event, detail) { self.onGameEvent(event, detail); };

    if (this.dom.road) this.dom.road.addEventListener('change', function () {
      if (this.checked) { self.tool = 'road'; self.announce('已选择路面块'); }
    });
    if (this.dom.support) this.dom.support.addEventListener('change', function () {
      if (this.checked) { self.tool = 'support'; self.announce('已选择支撑杆'); }
    });

    if (this.dom.rotate) this.dom.rotate.addEventListener('click', function () { self.rotateAction(); });
    if (this.dom.remove) this.dom.remove.addEventListener('click', function () {
      if (g.selectedId) g.deleteBlock(g.selectedId);
      else self.announce('请先点击选中一块积木');
    });
    if (this.dom.undo) this.dom.undo.addEventListener('click', function () { g.undo(); });
    if (this.dom.reset) this.dom.reset.addEventListener('click', function () { g.reset(); });
    if (this.dom.start) this.dom.start.addEventListener('click', function () { g.start(); });
    if (this.dom.next) this.dom.next.addEventListener('click', function () { g.nextLevel(); });

    var canvas = this.canvas;
    canvas.addEventListener('pointerdown', function (e) { self.onPointerDown(e); });
    canvas.addEventListener('pointermove', function (e) { self.onPointerMove(e); });
    canvas.addEventListener('pointerup', function (e) { self.onPointerUp(e); });
    canvas.addEventListener('pointercancel', function (e) {
      if (self.isActivePointer(e)) self.cancelGesture();
    });
    canvas.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      if (!g.editable()) return;
      var p = self.toWorld(e);
      var hit = g.selectAt(p.x, p.y, self.cssTol(TOL.select));
      if (hit) g.deleteBlock(hit.id);
    });

    doc.addEventListener('keydown', function (e) { self.onKeyDown(e); });
    root.addEventListener('resize', function () { self.resizeCanvas(); });
  };

  UI.prototype.onGameEvent = function (event, detail) {
    var g = this.game;
    if (event === 'level') {
      var level = detail.level;
      if (this.dom.level) this.dom.level.textContent = '第 ' + level.id + ' 关 · ' + level.name;
      if (this.dom.result) this.dom.result.hidden = true;
      this.gesture = null;
      this.preview = null;
      this.pendingStart = null;
      this.cursor = { x: level.anchors[0].x, y: level.anchors[0].y };
      this.acc = 0;
      this.announce(level.name + '：' + level.hint);
    }
    if (event === 'message') this.announce(detail.text);
    if (event === 'result') this.showResult(detail);
    if (event === 'change') {
      this.syncControls();
      this.updateHud();
    }
  };

  UI.prototype.showResult = function (result) {
    if (!this.dom.result) return;
    var won = result.status === 'won';
    var lastLevel = this.game.levelIndex >= config.LEVELS.length - 1;
    this.dom.result.hidden = false;
    this.dom.result.setAttribute('role', won ? 'status' : 'alert');
    this.dom.result.classList.toggle('failed', !won);
    if (this.dom.resultTitle) {
      this.dom.resultTitle.textContent = won
        ? (lastLevel ? '全部通关！' : '过关！')
        : '挑战失败';
    }
    if (this.dom.resultReason) {
      this.dom.resultReason.textContent = won
        ? (lastLevel
            ? '三关全部通过，你已经是搭桥大师！可点击「重来」再玩一次。'
            : '汽车安全抵达对岸，点击「下一关」继续。')
        : Bridge.physics.reasonText(result.reason) + '。点击「重来」调整桥梁。';
    }
    this.announce(won
      ? (lastLevel ? '全部通关' : '过关，汽车安全抵达对岸')
      : Bridge.physics.reasonText(result.reason));
    this.syncControls();
  };

  UI.prototype.syncControls = function () {
    var g = this.game;
    var editable = g.editable();
    if (this.dom.rotate) this.dom.rotate.disabled = !editable;
    if (this.dom.remove) this.dom.remove.disabled = !editable || !g.selectedId;
    if (this.dom.undo) this.dom.undo.disabled = !editable || g.undoStack.length === 0;
    if (this.dom.start) this.dom.start.disabled = !editable;
    if (this.dom.next) this.dom.next.hidden = !(g.state === 'won' && g.levelIndex < config.LEVELS.length - 1);
    if (this.dom.road) this.dom.road.disabled = !editable;
    if (this.dom.support) this.dom.support.disabled = !editable;
  };

  UI.prototype.updateHud = function () {
    var g = this.game;
    if (this.dom.materials) {
      this.dom.materials.textContent = '路面块 ' + g.remaining.road + ' / ' + g.level.budget.road +
        ' · 支撑杆 ' + g.remaining.support + ' / ' + g.level.budget.support;
    }
    this.updateTimer();
  };

  UI.prototype.updateTimer = function () {
    if (!this.dom.timer) return;
    var t = this.game.world ? this.game.world.time : 0;
    this.dom.timer.textContent = '时间 ' + t.toFixed(1) + 's';
  };

  /* ---------- 输入 ---------- */

  UI.prototype.toWorld = function (e) {
    var r = this.canvas.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) / r.width * config.WORLD.width,
      y: (e.clientY - r.top) / r.height * config.WORLD.height
    };
  };

  /* CSS 像素 → 逻辑像素的换算系数；窄屏上会大于 1，从而放大命中热区。 */
  UI.prototype.cssTol = function (cssPx) {
    var r = this.canvas.getBoundingClientRect ? this.canvas.getBoundingClientRect() : null;
    var scale = r && r.width ? config.WORLD.width / r.width : 1;
    return cssPx * scale;
  };

  UI.prototype.snapPoint = function (p) {
    var g = this.game;
    var best = { x: p.x, y: p.y };
    var bestD = this.cssTol(TOL.snap);
    function consider(x, y) {
      var d = Math.hypot(p.x - x, p.y - y);
      if (d < bestD) { bestD = d; best = { x: x, y: y }; }
    }
    var anchors = g.level.anchors;
    for (var i = 0; i < anchors.length; i++) consider(anchors[i].x, anchors[i].y);
    for (var j = 0; j < g.blocks.length; j++) {
      var b = g.blocks[j];
      consider(b.ax, b.ay);
      consider(b.bx, b.by);
    }
    for (var k = 0; k < g.level.ground.length; k++) {
      var seg = g.level.ground[k];
      var hit = pointToSegment(p.x, p.y, seg.x1, seg.y1, seg.x2, seg.y2);
      consider(hit.x, hit.y);
    }
    return best;
  };

  UI.prototype.rotateAction = function () {
    var g = this.game;
    if (!g.editable()) return;
    if (g.selectedId) {
      g.rotateBlock(g.selectedId);
      return;
    }
    this.draftAngle += config.ROT_STEP;
    this.announce('预览角度已旋转 45°');
  };

  /* 把键盘光标的位置与吸附对象文本化，供读屏器播报（F7）。 */
  UI.prototype.announceCursor = function () {
    var point = this.snapPoint(this.cursor);
    var tol = this.cssTol(8) + 0.5;
    var i, label = '';
    var anchors = this.game.level.anchors || [];
    for (i = 0; i < anchors.length; i++) {
      if (Math.abs(point.x - anchors[i].x) <= tol && Math.abs(point.y - anchors[i].y) <= tol) {
        label = '锚点';
        break;
      }
    }
    if (!label) {
      for (i = 0; i < this.game.blocks.length; i++) {
        var b = this.game.blocks[i];
        if ((Math.abs(point.x - b.ax) <= tol && Math.abs(point.y - b.ay) <= tol) ||
            (Math.abs(point.x - b.bx) <= tol && Math.abs(point.y - b.by) <= tol)) {
          label = '积木端点';
          break;
        }
      }
    }
    this.announce('光标 ' + Math.round(point.x) + '，' + Math.round(point.y) +
      (label ? '，已吸附' + label : ''));
  };

  UI.prototype.onKeyDown = function (e) {
    var tag = e.target && e.target.tagName;
    var typing = (tag === 'INPUT' && e.target.type !== 'radio') ||
      tag === 'TEXTAREA' || (e.target && e.target.isContentEditable);
    if (typing) return;
    var g = this.game;
    var onControl = tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';

    if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      g.undo();
      return;
    }
    // 仅无修饰键时 R 才旋转，避免拦截 Ctrl/Cmd+R 刷新（F6）。
    if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault();
      this.rotateAction();
      return;
    }
    // 按钮/单选框获得焦点时不接管 Delete/Backspace（F6）。
    if ((e.key === 'Delete' || e.key === 'Backspace') && !onControl) {
      if (g.editable() && g.selectedId) {
        e.preventDefault();
        g.deleteBlock(g.selectedId);
      }
      return;
    }
    if (e.code === 'Space' && !onControl) {
      e.preventDefault();
      if (g.state === 'edit') g.start();
      return;
    }

    if (e.target === this.canvas && g.editable()) {
      // 默认 40px 网格步长即可到达锚点；Shift+方向键为 8px 微调。
      var step = e.shiftKey ? 8 : config.GRID;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        if (e.key === 'ArrowLeft') this.cursor.x -= step;
        if (e.key === 'ArrowRight') this.cursor.x += step;
        if (e.key === 'ArrowUp') this.cursor.y -= step;
        if (e.key === 'ArrowDown') this.cursor.y += step;
        this.cursor.x = clamp(this.cursor.x, 0, config.WORLD.width);
        this.cursor.y = clamp(this.cursor.y, 0, config.WORLD.height);
        this.announceCursor();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        this.keyboardPlace();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        this.pendingStart = null;
        this.announce('已取消起点');
        return;
      }
    }
  };

  UI.prototype.keyboardPlace = function () {
    var g = this.game;
    if (!g.editable()) { this.announce('模拟中不能放置积木'); return; }
    var point = this.snapPoint(this.cursor);
    if (!this.pendingStart) {
      this.pendingStart = { x: point.x, y: point.y };
      this.announce('已设置起点，移动光标后按回车确定终点');
      return;
    }
    var start = this.pendingStart;
    var end = point;
    if (Math.hypot(end.x - start.x, end.y - start.y) < 20) {
      var tap = this.tapPreview(start);
      end = { x: tap.bx, y: tap.by };
    }
    this.pendingStart = null;
    var result = g.placeBlock(this.tool, start.x, start.y, end.x, end.y);
    if (!result.ok) this.announce(result.message || '放置失败');
  };

  UI.prototype.startLongPress = function (id) {
    var self = this;
    this.clearLongPress();
    this.longPressTimer = root.setTimeout(function () {
      if (self.gesture && self.gesture.kind === 'move' && self.gesture.id === id && !self.gesture.moved) {
        self.game.deleteBlock(id);
        self.gesture = null;
        self.preview = null;
      }
    }, 400);
  };

  UI.prototype.clearLongPress = function () {
    if (this.longPressTimer) { root.clearTimeout(this.longPressTimer); this.longPressTimer = null; }
  };

  /* 只接受活动指针的事件，避免多指场景下第二个指针改写/提交第一个手势（F2）。 */
  UI.prototype.isActivePointer = function (e) {
    var gesture = this.gesture;
    if (!gesture) return false;
    if (gesture.pointerId === undefined || !e || e.pointerId === undefined) return true;
    return gesture.pointerId === e.pointerId;
  };

  UI.prototype.onPointerDown = function (e) {
    var g = this.game;
    if (this.gesture && !this.isActivePointer(e)) return; // 多指：忽略非活动指针
    if (this.gesture) this.cancelGesture();
    if (!g.editable()) { this.announce('模拟中不能编辑，请重来后再试'); return; }
    var p = this.toWorld(e);

    // 端点优先（F1）：从锚点或已有积木端点起笔一律进入放置手势，
    // 只有抓住积木中段才进入移动手势。这样可续建桥面、闭合三角支撑。
    var endpoint = g.findEndpoint(p.x, p.y, this.cssTol(TOL.endpoint));
    if (endpoint) {
      g.clearSelection();
      var start = this.snapPoint(p);
      this.gesture = {
        kind: 'place', start: start, rawStart: p, current: p,
        moved: false, pointerId: e.pointerId, fromEndpoint: true
      };
      this.preview = null;
    } else {
      var hit = g.selectAt(p.x, p.y, this.cssTol(TOL.select));
      if (hit) {
        this.gesture = {
          kind: 'move', id: hit.id, start: p, moved: false, pointerId: e.pointerId,
          orig: { ax: hit.ax, ay: hit.ay, bx: hit.bx, by: hit.by }
        };
        this.preview = null;
        this.startLongPress(hit.id);
      } else {
        var freeStart = this.snapPoint(p);
        this.gesture = {
          kind: 'place', start: freeStart, rawStart: p, current: p,
          moved: false, pointerId: e.pointerId
        };
        this.preview = null;
      }
    }
    if (e.pointerId !== undefined && this.canvas.setPointerCapture) {
      try { this.canvas.setPointerCapture(e.pointerId); } catch (err) { /* 触屏兼容 */ }
    }
    e.preventDefault();
  };

  UI.prototype.onPointerMove = function (e) {
    if (!this.gesture || !this.isActivePointer(e)) return;
    var p = this.toWorld(e);
    var g = this.game;
    if (this.gesture.kind === 'place') {
      this.gesture.current = p;
      var raw = this.gesture.rawStart || this.gesture.start;
      this.gesture.moved = Math.hypot(p.x - raw.x, p.y - raw.y) > this.cssTol(TOL.drag);
      var end = this.snapPoint(p);
      if (this.gesture.moved) {
        this.preview = { type: this.tool, ax: this.gesture.start.x, ay: this.gesture.start.y, bx: end.x, by: end.y };
      } else {
        this.preview = this.tapPreview(this.gesture.start);
      }
    } else if (this.gesture.kind === 'move') {
      var dx = p.x - this.gesture.start.x;
      var dy = p.y - this.gesture.start.y;
      if (Math.hypot(dx, dy) > this.cssTol(TOL.longCancel)) {
        this.gesture.moved = true;
        this.clearLongPress();
      }
      var moving = g.findBlock(this.gesture.id);
      if (!moving) { this.cancelGesture(); return; }
      var o = this.gesture.orig;
      var a = this.snapPoint({ x: o.ax + dx, y: o.ay + dy });
      var b = this.snapPoint({ x: o.bx + dx, y: o.by + dy });
      this.preview = {
        type: moving.type, isMove: true,
        ax: a.x, ay: a.y, bx: b.x, by: b.y
      };
    }
    e.preventDefault();
  };

  UI.prototype.tapPreview = function (start) {
    var len = config.BLOCK[this.tool].length;
    return {
      type: this.tool,
      ax: start.x, ay: start.y,
      bx: start.x + Math.cos(this.draftAngle) * len,
      by: start.y + Math.sin(this.draftAngle) * len
    };
  };

  UI.prototype.onPointerUp = function (e) {
    var gesture = this.gesture;
    if (!gesture || !this.isActivePointer(e)) return;
    var g = this.game;
    this.clearLongPress();
    this.gesture = null;
    var preview = this.preview;
    this.preview = null;

    if (!g.editable()) return;
    if (gesture.kind === 'place' && preview) {
      var result = g.placeBlock(preview.type, preview.ax, preview.ay, preview.bx, preview.by);
      if (!result.ok) this.announce(result.message || '放置失败');
    } else if (gesture.kind === 'move' && gesture.moved && preview) {
      var moveResult = g.moveBlock(gesture.id, preview.ax, preview.ay, preview.bx, preview.by);
      if (!moveResult.ok) this.announce(moveResult.message || '移动失败');
    }
    if (e.pointerId !== undefined && this.canvas.releasePointerCapture) {
      try { this.canvas.releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    }
    e.preventDefault();
  };

  UI.prototype.cancelGesture = function () {
    this.clearLongPress();
    this.gesture = null;
    this.preview = null;
  };

  /* ---------- 渲染 ---------- */

  UI.prototype.resizeCanvas = function () {
    var dpr = root.devicePixelRatio || 1;
    var w = config.WORLD.width, h = config.WORLD.height;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  UI.prototype.loop = function (now) {
    var dtMs = this.lastTime ? Math.min(100, now - this.lastTime) : 0;
    this.lastTime = now;
    var g = this.game;
    if (g.state === 'simulating') {
      this.acc += dtMs / 1000;
      var stepDt = config.SIM.dt;
      var guard = 0;
      while (this.acc >= stepDt && guard++ < 8) {
        g.update(stepDt);
        this.acc -= stepDt;
        if (g.state !== 'simulating') { this.acc = 0; break; }
      }
    }
    this.updateTimer();
    this.render();
    root.requestAnimationFrame(this.loop);
  };

  UI.prototype.render = function () {
    var ctx = this.ctx;
    var g = this.game;
    var level = g.level;
    var w = config.WORLD.width, h = config.WORLD.height;
    ctx.clearRect(0, 0, w, h);

    var sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#a9ddff');
    sky.addColorStop(0.7, '#e5f6ff');
    sky.addColorStop(1, '#d9f0ea');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    this.drawScenery(ctx);
    if (g.state === 'edit') this.drawGrid(ctx);
    this.drawGround(ctx, level);
    this.drawDeathLine(ctx, level);
    this.drawFinish(ctx, level);
    this.drawAnchors(ctx, level);

    if (g.state === 'simulating' || g.state === 'won' || g.state === 'lost') {
      this.drawSimulatedStructure(ctx, g.world);
      this.drawCar(ctx, g.world.car);
    } else {
      for (var i = 0; i < g.blocks.length; i++) this.drawBlock(ctx, g.blocks[i], g.blocks[i].id === g.selectedId);
      // 编辑态也画出起点汽车，发车前即可看到车辆位置（F8）。
      this.drawCar(ctx, { x: level.start.x, y: level.start.y });
    }

    if (this.preview) this.drawPreview(ctx, this.preview);
    if (g.state === 'edit' && (doc.activeElement === this.canvas || this.pendingStart)) {
      this.drawKeyboardCursor(ctx);
    }
    this.drawToast(ctx);
  };

  UI.prototype.drawScenery = function (ctx) {
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath(); ctx.arc(130, 85, 26, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(165, 78, 34, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(200, 88, 22, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(770, 100, 20, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(800, 94, 28, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffd766';
    ctx.beginPath(); ctx.arc(820, 70, 30, 0, Math.PI * 2); ctx.fill();

    var water = ctx.createLinearGradient(0, 420, 0, 540);
    water.addColorStop(0, '#6fc9e8');
    water.addColorStop(1, '#2f8fb8');
    ctx.fillStyle = water;
    ctx.fillRect(0, 420, config.WORLD.width, 120);
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 2;
    for (var y = 438; y < 540; y += 22) {
      ctx.beginPath();
      for (var x = 0; x <= config.WORLD.width; x += 12) {
        var yy = y + Math.sin((x + y) / 30) * 3;
        if (x === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
      }
      ctx.stroke();
    }
  };

  UI.prototype.drawGrid = function (ctx) {
    var g = config.GRID;
    ctx.save();
    ctx.strokeStyle = 'rgba(38,54,69,0.10)';
    ctx.lineWidth = 1;
    for (var x = g; x < config.WORLD.width; x += g) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, config.WORLD.height); ctx.stroke();
    }
    for (var y = g; y < config.WORLD.height; y += g) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(config.WORLD.width, y); ctx.stroke();
    }
    ctx.restore();
  };

  UI.prototype.drawGround = function (ctx, level) {
    ctx.save();
    for (var i = 0; i < level.ground.length; i++) {
      var s = level.ground[i];
      ctx.fillStyle = '#8d6b4f';
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      ctx.lineTo(s.x2, config.WORLD.height);
      ctx.lineTo(s.x1, config.WORLD.height);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#79b95b';
      ctx.fillRect(Math.min(s.x1, s.x2) - 3, Math.min(s.y1, s.y2) - 8, Math.abs(s.x2 - s.x1) + 6, 10);
      ctx.strokeStyle = '#5f8a45';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(s.x1, s.y1 - 6); ctx.lineTo(s.x2, s.y2 - 6); ctx.stroke();
    }
    ctx.restore();
  };

  UI.prototype.drawDeathLine = function (ctx, level) {
    ctx.save();
    ctx.strokeStyle = 'rgba(192,57,43,0.35)';
    ctx.setLineDash([8, 8]);
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0, level.deathY); ctx.lineTo(config.WORLD.width, level.deathY); ctx.stroke();
    ctx.restore();
  };

  UI.prototype.drawFinish = function (ctx, level) {
    var f = level.finish;
    ctx.save();
    ctx.fillStyle = 'rgba(46,139,87,0.16)';
    ctx.fillRect(f.x1, f.y1, f.x2 - f.x1, f.y2 - f.y1);
    ctx.strokeStyle = '#2e8b57';
    ctx.lineWidth = 3;
    ctx.strokeRect(f.x1, f.y1, f.x2 - f.x1, f.y2 - f.y1);
    var poleX = f.x1 + 14;
    var poleY = f.y1;
    ctx.strokeStyle = '#37474f';
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(poleX, poleY); ctx.lineTo(poleX, f.y2); ctx.stroke();
    ctx.fillStyle = '#2e8b57';
    ctx.beginPath();
    ctx.moveTo(poleX, poleY);
    ctx.lineTo(poleX + 46, poleY + 12);
    ctx.lineTo(poleX, poleY + 26);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  UI.prototype.drawAnchors = function (ctx, level) {
    ctx.save();
    for (var i = 0; i < level.anchors.length; i++) {
      var a = level.anchors[i];
      ctx.strokeStyle = '#b96a24';
      ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(a.x, a.y - 46); ctx.lineTo(a.x, a.y); ctx.stroke();
      ctx.fillStyle = i === 0 ? '#e57373' : '#ffb74d';
      ctx.beginPath();
      ctx.moveTo(a.x, a.y - 46);
      ctx.lineTo(a.x + (i === 0 ? -34 : 34), a.y - 36);
      ctx.lineTo(a.x, a.y - 24);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#37474f';
      ctx.beginPath(); ctx.arc(a.x, a.y, 8, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(a.x, a.y, 3, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  };

  UI.prototype.drawBlockShape = function (ctx, block, selected, alpha, valid) {
    var spec = config.BLOCK[block.type];
    ctx.save();
    ctx.globalAlpha = alpha === undefined ? 1 : alpha;
    ctx.lineCap = 'round';
    if (selected) {
      ctx.strokeStyle = 'rgba(255,220,80,0.95)';
      ctx.lineWidth = spec.thickness + 10;
      ctx.beginPath(); ctx.moveTo(block.ax, block.ay); ctx.lineTo(block.bx, block.by); ctx.stroke();
    }
    ctx.strokeStyle = valid === false ? '#c0392b' : '#37474f';
    ctx.lineWidth = spec.thickness + 4;
    ctx.beginPath(); ctx.moveTo(block.ax, block.ay); ctx.lineTo(block.bx, block.by); ctx.stroke();
    ctx.strokeStyle = valid === false ? '#ff8a80' : spec.color;
    ctx.lineWidth = spec.thickness;
    ctx.beginPath(); ctx.moveTo(block.ax, block.ay); ctx.lineTo(block.bx, block.by); ctx.stroke();
    if (block.type === 'road') {
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 2;
      ctx.setLineDash([10, 8]);
      ctx.beginPath(); ctx.moveTo(block.ax, block.ay); ctx.lineTo(block.bx, block.by); ctx.stroke();
    } else {
      ctx.strokeStyle = 'rgba(255,240,210,0.7)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(block.ax, block.ay); ctx.lineTo(block.bx, block.by); ctx.stroke();
    }
    ctx.restore();
  };

  UI.prototype.drawBlock = function (ctx, block, selected) {
    this.drawBlockShape(ctx, block, selected, 1, true);
  };

  UI.prototype.drawPreview = function (ctx, preview) {
    var g = this.game;
    var valid = g.validGeometry(preview.ax, preview.ay, preview.bx, preview.by, preview.type);
    if (!preview.isMove && g.remaining[preview.type] <= 0) valid = false;
    this.drawBlockShape(ctx, preview, false, 0.7, valid);
  };

  UI.prototype.drawKeyboardCursor = function (ctx) {
    var c = this.cursor;
    ctx.save();
    ctx.strokeStyle = '#b96a24';
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.arc(c.x, c.y, 12, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(c.x - 18, c.y); ctx.lineTo(c.x + 18, c.y);
    ctx.moveTo(c.x, c.y - 18); ctx.lineTo(c.x, c.y + 18);
    ctx.stroke();
    if (this.pendingStart) {
      ctx.setLineDash([]);
      ctx.fillStyle = '#2e8b57';
      ctx.beginPath(); ctx.arc(this.pendingStart.x, this.pendingStart.y, 7, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  };

  UI.prototype.drawSimulatedStructure = function (ctx, world) {
    if (!world) return;
    var particles = world.particles;
    for (var i = 0; i < world.links.length; i++) {
      var l = world.links[i];
      if (!l.intact) continue;
      this.drawBlockShape(ctx, {
        type: l.type,
        ax: particles[l.a].x, ay: particles[l.a].y,
        bx: particles[l.b].x, by: particles[l.b].y
      }, false, 1, true);
    }
    for (var j = 0; j < world.anchors.length; j++) {
      var p = particles[world.anchors[j]];
      ctx.fillStyle = '#37474f';
      ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, Math.PI * 2); ctx.fill();
    }
  };

  UI.prototype.drawCar = function (ctx, car) {
    if (!car) return;
    var r = config.CAR.radius;
    ctx.save();
    ctx.translate(car.x, car.y);
    ctx.fillStyle = 'rgba(38,54,69,0.18)';
    ctx.beginPath(); ctx.ellipse(0, r - 2, r + 8, 4, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#e53935';
    ctx.beginPath();
    ctx.moveTo(-r - 4, 2);
    ctx.quadraticCurveTo(-r - 4, -r + 2, -r + 4, -r + 2);
    ctx.lineTo(r - 6, -r + 2);
    ctx.quadraticCurveTo(r + 4, -r + 2, r + 4, 2);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#bdf0ff';
    ctx.beginPath();
    ctx.moveTo(-r + 6, -r + 5);
    ctx.lineTo(-2, -r + 5);
    ctx.lineTo(-2, -3);
    ctx.lineTo(-r + 4, -3);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#37474f';
    ctx.beginPath(); ctx.arc(-r + 2, 3, 6, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(r - 2, 3, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(-r + 2, 3, 2, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(r - 2, 3, 2, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffd54f';
    ctx.fillRect(r + 1, -2, 4, 3);
    ctx.restore();
  };

  UI.prototype.drawToast = function (ctx) {
    if (!this.toast || Date.now() > this.toast.until) return;
    ctx.save();
    ctx.font = 'bold 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    var width = Math.min(600, ctx.measureText(this.toast.text).width + 36);
    ctx.fillStyle = 'rgba(38,54,69,0.82)';
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(480 - width / 2, 18, width, 40, 12) : ctx.rect(480 - width / 2, 18, width, 40);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.toast.text, 480, 38);
    ctx.restore();
  };

  /* ---------- 启动 ---------- */

  function boot() {
    var canvas = $('game-canvas');
    if (!canvas) return;
    var game = new Bridge.Game();
    var ui = new UI(game, canvas);
    Bridge.game = game;
    Bridge.ui = ui;

    if (typeof location !== 'undefined' && /[?&]selftest=1/.test(location.search)) {
      var report = Bridge.selftest();
      var panel = $('result-panel');
      var title = $('result-title');
      var reason = $('result-reason');
      if (panel) panel.hidden = false;
      if (title) title.textContent = report.passed ? '自测通过' : '自测失败';
      if (reason) {
        reason.textContent = report.cases.map(function (c) {
          return (c.pass ? '✓ ' : '✗ ') + c.name + '：' + c.expected + ' → ' + c.actual +
            (c.reason ? '/' + c.reason : '') + '（' + c.time + 's）';
        }).join('；');
      }
    }
  }

  if (doc && doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot);
  else boot();
})(typeof window !== 'undefined' ? window : globalThis);
