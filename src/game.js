/* 搭桥过汽车：游戏状态机、编辑操作、撤销栈与自测钩子。
 * 纯逻辑，不访问 DOM；UI 通过 onEvent 回调订阅变化。 */
(function (root) {
  'use strict';
  var Bridge = root.Bridge = root.Bridge || {};
  var config = Bridge.config;
  var physics = Bridge.physics;

  function cloneBlocks(blocks) {
    return blocks.map(function (b) {
      return { id: b.id, type: b.type, ax: b.ax, ay: b.ay, bx: b.bx, by: b.by };
    });
  }

  function dist(ax, ay, bx, by) {
    return Math.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay));
  }

  /* 纯逻辑模拟：给定关卡与积木，跑完整局并返回结果。selftest 与 UI 共用。 */
  Bridge.simulate = function (levelOrIndex, blocks, options) {
    var level = typeof levelOrIndex === 'number' ? config.LEVELS[levelOrIndex] : levelOrIndex;
    var world = physics.createWorld(level, cloneBlocks(blocks || []));
    var opts = options || {};
    var dt = opts.dt || config.SIM.dt;
    var guard = 0;
    var maxSteps = Math.ceil((config.SIM.timeout + 2) / dt);
    while (world.status === 'running' && guard++ < maxSteps) {
      physics.step(world, dt);
    }
    if (world.status === 'running') {
      world.status = 'lost';
      world.reason = 'timeout';
    }
    return {
      status: world.status,
      reason: world.reason,
      time: world.time,
      stats: {
        maxSag: world.stats.maxSag,
        broken: world.stats.broken,
        maxCarY: world.stats.maxCarY
      },
      world: world
    };
  };

  /* 开发期自测：每个用例都先逐块走 placeBlock（玩家同一入口），再跑模拟；
   * 正例与负例均精确断言 status 和 reason，避免绕过 UI 约束的假阳性（F4/F5）。 */
  Bridge.selftest = function () {
    var cases = [];
    var levels = config.LEVELS;

    function addCase(name, levelIndex, blocks, expected, expectedReason, note) {
      var game = new Game();
      game.loadLevel(levelIndex);
      var placeable = true;
      var message = '';
      for (var i = 0; i < blocks.length; i++) {
        var b = blocks[i];
        var r = game.placeBlock(b.type, b.ax, b.ay, b.bx, b.by);
        if (!r.ok) {
          placeable = false;
          message = '第 ' + (i + 1) + ' 块无法放置：' + r.message;
          break;
        }
      }
      var result = placeable ? Bridge.simulate(levelIndex, game.blocks) : null;
      var pass = placeable && result.status === expected && result.reason === expectedReason;
      cases.push({
        name: name,
        expected: expected,
        expectedReason: expectedReason,
        actual: placeable ? result.status : 'not-placeable',
        reason: placeable ? result.reason : null,
        placeable: placeable,
        message: message,
        time: placeable ? +result.time.toFixed(2) : 0,
        maxSag: placeable ? +result.stats.maxSag.toFixed(1) : 0,
        broken: placeable ? result.stats.broken : 0,
        pass: pass,
        note: note || ''
      });
    }

    for (var i = 0; i < levels.length; i++) {
      addCase('第 ' + (i + 1) + ' 关参考解', i, levels[i].reference, 'won', null, '正例：玩家可放置且通关');
    }

    addCase('空桥', 0, [], 'lost', 'fall', '负例：坠落');

    var level2RoadsOnly = [];
    for (var x = 220; x < 780; x += 80) {
      level2RoadsOnly.push({ type: 'road', ax: x, ay: 320, bx: Math.min(x + 80, 780), by: 320 });
    }
    addCase('第 2 关仅铺路面', 1, level2RoadsOnly, 'lost', 'fall', '负例：无支撑应下坠/坍塌');

    addCase('第 3 关沿用第 2 关方案', 2, levels[1].reference, 'lost', 'fall', '负例：前一关方案不可直接通关');

    addCase('竖直路面挡路', 0, [
      { type: 'road', ax: 250, ay: 320, bx: 250, by: 240 },
      { type: 'support', ax: 250, ay: 240, bx: 330, by: 320 }
    ], 'lost', 'stuck', '负例：卡住超时');

    var passed = cases.every(function (c) { return c.pass; });
    var report = { passed: passed, cases: cases };
    if (typeof console !== 'undefined' && console.log) {
      console.log('[搭桥过汽车 selftest] ' + (passed ? 'PASS' : 'FAIL'));
      cases.forEach(function (c) {
        console.log('  ' + (c.pass ? '✓' : '✗') + ' ' + c.name +
          ' | 期望 ' + c.expected + (c.expectedReason ? '/' + c.expectedReason : '') +
          ' 实际 ' + c.actual + (c.reason ? '/' + c.reason : '') +
          ' | 可放置 ' + (c.placeable ? '是' : '否' + (c.message ? '（' + c.message + '）' : '')) +
          ' | ' + c.time + 's | 最大下坠 ' + c.maxSag + ' | 断裂 ' + c.broken);
      });
    }
    return report;
  };

  function Game(options) {
    this.opts = options || {};
    this.onEvent = this.opts.onEvent || function () {};
    this.levelIndex = 0;
    this.seq = 0;
    this.loadLevel(0);
  }

  Game.prototype.emit = function (event, detail) {
    this.onEvent(event, detail || {});
  };

  Game.prototype.loadLevel = function (index) {
    if (index < 0 || index >= config.LEVELS.length) return;
    this.levelIndex = index;
    this.level = config.LEVELS[index];
    this.state = 'edit';
    this.blocks = [];
    this.remaining = { road: this.level.budget.road, support: this.level.budget.support };
    this.undoStack = [];
    this.selectedId = null;
    this.world = null;
    this.result = null;
    this.emit('level', { level: this.level, index: index });
    this.emit('change');
  };

  Game.prototype.snapshot = function () {
    this.undoStack.push({
      blocks: cloneBlocks(this.blocks),
      remaining: { road: this.remaining.road, support: this.remaining.support },
      selectedId: this.selectedId
    });
    if (this.undoStack.length > 100) this.undoStack.shift();
  };

  Game.prototype.undo = function () {
    if (this.state !== 'edit' || !this.undoStack.length) {
      this.emit('message', { text: '当前没有可撤销的操作' });
      return false;
    }
    var snap = this.undoStack.pop();
    this.blocks = cloneBlocks(snap.blocks);
    this.remaining = snap.remaining;
    this.selectedId = snap.selectedId;
    this.emit('message', { text: '已撤销上一步' });
    this.emit('change');
    return true;
  };

  Game.prototype.reset = function () {
    this.loadLevel(this.levelIndex);
    this.emit('message', { text: '已重来，材料与计时已恢复' });
    return true;
  };

  Game.prototype.nextLevel = function () {
    if (this.state !== 'won') return false;
    if (this.levelIndex >= config.LEVELS.length - 1) return false;
    this.loadLevel(this.levelIndex + 1);
    this.emit('message', { text: '进入下一关' });
    return true;
  };

  Game.prototype.editable = function () {
    return this.state === 'edit';
  };

  Game.prototype.validGeometry = function (ax, ay, bx, by, type) {
    var w = config.WORLD;
    var m = 4;
    if (![ax, ay, bx, by].every(isFinite)) return false;
    if (ax < m || ay < m || bx < m || by < m || ax > w.width - m || ay > w.height - m || bx > w.width - m || by > w.height - m) return false;
    var length = dist(ax, ay, bx, by);
    return length >= 20 && length <= config.BLOCK[type].maxLength;
  };

  Game.prototype.placeBlock = function (type, ax, ay, bx, by) {
    if (!this.editable()) return { ok: false, message: '模拟中不能放置积木' };
    if (!config.BLOCK[type]) return { ok: false, message: '未知积木类型' };
    if (this.remaining[type] <= 0) {
      this.emit('message', { text: '材料不足：' + config.BLOCK[type].label + '已用完' });
      return { ok: false, message: '材料不足' };
    }
    if (!this.validGeometry(ax, ay, bx, by, type)) {
      this.emit('message', { text: '位置无效：积木过长或超出画面' });
      return { ok: false, message: '位置无效' };
    }
    this.snapshot();
    var block = { id: 'b' + (++this.seq), type: type, ax: ax, ay: ay, bx: bx, by: by };
    this.blocks.push(block);
    this.remaining[type]--;
    this.selectedId = block.id;
    this.emit('message', { text: '已放置' + config.BLOCK[type].label });
    this.emit('change');
    return { ok: true, block: block };
  };

  Game.prototype.moveBlock = function (id, ax, ay, bx, by) {
    if (!this.editable()) return { ok: false, message: '模拟中不能移动积木' };
    var block = this.findBlock(id);
    if (!block) return { ok: false, message: '未找到积木' };
    if (!this.validGeometry(ax, ay, bx, by, block.type)) {
      this.emit('message', { text: '位置无效：积木过长或超出画面' });
      return { ok: false, message: '位置无效' };
    }
    this.snapshot();
    block.ax = ax; block.ay = ay; block.bx = bx; block.by = by;
    this.selectedId = id;
    this.emit('change');
    return { ok: true, block: block };
  };

  Game.prototype.deleteBlock = function (id) {
    if (!this.editable()) return { ok: false, message: '模拟中不能删除积木' };
    var block = this.findBlock(id);
    if (!block) return { ok: false, message: '未找到积木' };
    this.snapshot();
    this.blocks = this.blocks.filter(function (b) { return b.id !== id; });
    this.remaining[block.type]++;
    if (this.selectedId === id) this.selectedId = null;
    this.emit('message', { text: '已删除' + config.BLOCK[block.type].label + '，材料返还' });
    this.emit('change');
    return { ok: true, block: block };
  };

  Game.prototype.rotateBlock = function (id) {
    if (!this.editable()) return { ok: false, message: '模拟中不能旋转积木' };
    var block = this.findBlock(id);
    if (!block) return { ok: false, message: '请先选中一块积木' };
    var mx = (block.ax + block.bx) / 2;
    var my = (block.ay + block.by) / 2;
    var dx = block.bx - block.ax;
    var dy = block.by - block.ay;
    var a = config.ROT_STEP;
    var nx = dx * Math.cos(a) - dy * Math.sin(a);
    var ny = dx * Math.sin(a) + dy * Math.cos(a);
    var nax = mx - nx / 2, nay = my - ny / 2;
    var nbx = mx + nx / 2, nby = my + ny / 2;
    if (!this.validGeometry(nax, nay, nbx, nby, block.type)) {
      this.emit('message', { text: '无法旋转：旋转后将超出画面' });
      return { ok: false, message: '位置无效' };
    }
    this.snapshot();
    block.ax = nax; block.ay = nay; block.bx = nbx; block.by = nby;
    this.emit('message', { text: '已旋转 45°' });
    this.emit('change');
    return { ok: true, block: block };
  };

  Game.prototype.findBlock = function (id) {
    for (var i = 0; i < this.blocks.length; i++) {
      if (this.blocks[i].id === id) return this.blocks[i];
    }
    return null;
  };

  /* 返回坐标附近最近的锚点或积木端点。UI 用它实现「从端点续建优先」，
   * 避免吸附半径内的起笔被「移动旧积木」抢占（F1）。 */
  Game.prototype.findEndpoint = function (x, y, tolerance) {
    var tol = tolerance || 0;
    var best = null;
    var bestD = tol;
    var i, d;
    var anchors = this.level.anchors || [];
    for (i = 0; i < anchors.length; i++) {
      d = dist(x, y, anchors[i].x, anchors[i].y);
      if (d < bestD) {
        bestD = d;
        best = { x: anchors[i].x, y: anchors[i].y, kind: 'anchor' };
      }
    }
    for (i = 0; i < this.blocks.length; i++) {
      var b = this.blocks[i];
      d = dist(x, y, b.ax, b.ay);
      if (d < bestD) {
        bestD = d;
        best = { x: b.ax, y: b.ay, kind: 'endpoint', blockId: b.id };
      }
      d = dist(x, y, b.bx, b.by);
      if (d < bestD) {
        bestD = d;
        best = { x: b.bx, y: b.by, kind: 'endpoint', blockId: b.id };
      }
    }
    return best;
  };

  Game.prototype.clearSelection = function () {
    this.selectedId = null;
    this.emit('change');
  };

  Game.prototype.selectAt = function (x, y, tolerance) {
    var tol = tolerance || 16;
    var best = null;
    var bestD = tol;
    for (var i = 0; i < this.blocks.length; i++) {
      var b = this.blocks[i];
      var hit = nearestOnSegment(x, y, b.ax, b.ay, b.bx, b.by);
      var d = dist(x, y, hit.x, hit.y);
      if (d < bestD) { bestD = d; best = b; }
    }
    this.selectedId = best ? best.id : null;
    this.emit('change');
    return best;
  };

  function nearestOnSegment(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    var len2 = dx * dx + dy * dy;
    var t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return { x: ax + dx * t, y: ay + dy * t, t: t };
  }

  Game.prototype.start = function () {
    if (this.state !== 'edit') return false;
    this.state = 'simulating';
    this.selectedId = null;
    this.world = physics.createWorld(this.level, cloneBlocks(this.blocks));
    this.result = null;
    this.emit('message', { text: '发车！物理模拟开始，编辑已锁定' });
    this.emit('change');
    return true;
  };

  Game.prototype.update = function (dt) {
    if (this.state !== 'simulating' || !this.world) return;
    physics.step(this.world, dt);
    if (this.world.status !== 'running') {
      this.state = this.world.status === 'won' ? 'won' : 'lost';
      this.result = { status: this.world.status, reason: this.world.reason, time: this.world.time };
      this.emit('result', this.result);
      this.emit('change');
    }
  };

  Bridge.Game = Game;
})(typeof window !== 'undefined' ? window : globalThis);
