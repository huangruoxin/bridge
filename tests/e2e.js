/* 搭桥过汽车：自包含 DOM stub 端到端回归测试（零依赖，node tests/e2e.js）。
 * 覆盖 review 的 F1–F8 修复点：端点续建、CSS 热区、pointerId、键盘通关、
 * 浏览器快捷键不被拦截、参考解可放置、失败原因断言、画布语义与对比度。
 * 注意：这是逻辑/DOM stub 验证，不替代真实浏览器与真机触屏验收。 */
'use strict';

var fs = require('fs');
var path = require('path');
var root = path.resolve(__dirname, '..');
var passCount = 0;
var failCount = 0;

function assert(condition, message) {
  if (condition) {
    passCount++;
    console.log('  ok  - ' + message);
  } else {
    failCount++;
    console.log('  FAIL- ' + message);
  }
}

function fire(element, type, props) {
  var e = {
    type: type,
    target: element,
    defaultPrevented: false,
    preventDefault: function () { this.defaultPrevented = true; },
    stopPropagation: function () {}
  };
  Object.keys(props || {}).forEach(function (k) { e[k] = props[k]; });
  var listeners = element._listeners && element._listeners[type];
  (listeners || []).forEach(function (fn) { fn(e); });
  return e;
}

var noop = function () {};

function makeElement(tag, id) {
  return {
    tagName: (tag || 'DIV').toUpperCase(),
    id: id || '',
    _listeners: {},
    attributes: {},
    textContent: '',
    hidden: false,
    disabled: false,
    checked: false,
    type: '',
    classList: {
      _set: {},
      add: function (c) { this._set[c] = true; },
      remove: function (c) { delete this._set[c]; },
      contains: function (c) { return !!this._set[c]; },
      toggle: function (c, on) {
        if (on === undefined) on = !this._set[c];
        if (on) this._set[c] = true; else delete this._set[c];
      }
    },
    addEventListener: function (t, fn) {
      (this._listeners[t] = this._listeners[t] || []).push(fn);
    },
    setAttribute: function (k, v) { this.attributes[k] = String(v); },
    getAttribute: function (k) {
      return this.attributes[k] === undefined ? null : this.attributes[k];
    },
    getContext: function () { return ctxStub; },
    getBoundingClientRect: function () {
      var w = this._cssWidth || 960;
      return { left: 0, top: 0, width: w, height: w * 540 / 960 };
    },
    setPointerCapture: noop,
    releasePointerCapture: noop,
    focus: function () { globalThis.document.activeElement = this; }
  };
}

var ctxStub = {
  setTransform: noop, clearRect: noop, fillRect: noop, strokeRect: noop,
  beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
  arc: noop, ellipse: noop, quadraticCurveTo: noop,
  fill: noop, stroke: noop, save: noop, restore: noop,
  translate: noop, setLineDash: noop, fillText: noop, rect: noop,
  createLinearGradient: function () { return { addColorStop: noop }; },
  measureText: function (t) { return { width: String(t || '').length * 12 }; }
};

var CONTRACT_IDS = [
  'game-canvas', 'hud-level', 'hud-materials', 'hud-timer', 'status-live',
  'result-panel', 'result-title', 'result-reason', 'btn-rotate', 'btn-delete',
  'btn-undo', 'btn-reset', 'btn-start', 'btn-next', 'tool-road', 'tool-support'
];

function buildDom(cssWidth, search) {
  var elements = {};
  CONTRACT_IDS.forEach(function (id) {
    var tag = 'DIV';
    if (id === 'game-canvas') tag = 'CANVAS';
    else if (id.indexOf('tool-') === 0) tag = 'INPUT';
    else if (id.indexOf('btn-') === 0) tag = 'BUTTON';
    else if (id === 'result-panel') tag = 'SECTION';
    else if (id === 'result-title') tag = 'H2';
    else tag = 'P';
    var el = makeElement(tag, id);
    if (tag === 'INPUT') el.type = 'radio';
    if (id === 'tool-road') el.checked = true;
    if (id === 'game-canvas') el._cssWidth = cssWidth || 960;
    elements[id] = el;
  });
  var doc = {
    readyState: 'complete',
    activeElement: elements['game-canvas'],
    body: makeElement('BODY'),
    _listeners: {},
    getElementById: function (id) { return elements[id] || null; },
    addEventListener: function (t, fn) {
      (this._listeners[t] = this._listeners[t] || []).push(fn);
    }
  };
  globalThis.document = doc;
  globalThis.requestAnimationFrame = function () { return 1; };
  globalThis.addEventListener = noop;
  globalThis.devicePixelRatio = 1;
  globalThis.location = { search: search || '' };
  return doc;
}

function fresh(cssWidth, search) {
  Object.keys(require.cache).forEach(function (key) {
    if (key.indexOf(path.join(root, 'src') + path.sep) === 0) delete require.cache[key];
  });
  delete globalThis.Bridge;
  var doc = buildDom(cssWidth || 960, search);
  require(path.join(root, 'src/config.js'));
  require(path.join(root, 'src/physics.js'));
  require(path.join(root, 'src/game.js'));
  require('../src/ui.js');
  return {
    B: globalThis.Bridge,
    ui: globalThis.Bridge.ui,
    g: globalThis.Bridge.game,
    doc: doc,
    canvas: doc.getElementById('game-canvas')
  };
}

function worldPointer(env, type, wx, wy, pointerId) {
  var c = env.canvas;
  var rect = c.getBoundingClientRect();
  return fire(c, type, {
    clientX: wx * rect.width / 960,
    clientY: wy * rect.height / 540,
    pointerId: pointerId === undefined ? 1 : pointerId
  });
}

function key(env, value, options) {
  var props = { key: value, code: value === ' ' ? 'Space' : '' };
  Object.keys(options || {}).forEach(function (k) { props[k] = options[k]; });
  return fire(env.doc, 'keydown', props);
}

function dragBridge(env, fromX, fromY, toX, toY, id) {
  worldPointer(env, 'pointerdown', fromX, fromY, id);
  worldPointer(env, 'pointermove', toX, toY, id);
  worldPointer(env, 'pointerup', toX, toY, id);
}

function runUntilDone(g, maxSteps) {
  var steps = 0;
  while (g.state === 'simulating' && steps++ < (maxSteps || 3000)) {
    g.update(1 / 60);
  }
}

/* ---------------- A. 静态契约与编辑态汽车 ---------------- */
function testContractAndRender() {
  console.log('\n[A] 静态契约 / 无障碍语义 / 编辑态汽车');
  var html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  var css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  CONTRACT_IDS.forEach(function (id) {
    assert(html.indexOf('id="' + id + '"') >= 0, 'index.html 含契约 id：' + id);
  });
  assert(/<canvas[^>]*role="application"/.test(html), '画布为可交互 application 语义');
  assert(/aria-describedby="game-help canvas-summary"/.test(html), '画布描述同时引用帮助与文字摘要');
  assert(html.indexOf('Shift+方向键') >= 0, '帮助中文档化 Shift+方向键微调');
  assert(html.indexOf('触屏长按积木') >= 0, '帮助中文档化触屏长按删除');
  assert(/--ink-strong:\s*#16212c/.test(css) && /button\.primary[\s\S]*?color:\s*var\(--ink-strong\)/.test(css),
    '主按钮改为深色文字以满足对比度');

  var selftestEnv = fresh(960, '?selftest=1');
  assert(selftestEnv.doc.getElementById('result-title').textContent === '自测通过',
    '?selftest=1 在结果面板显示自测通过');

  var env = fresh(960);
  var drawn = 0;
  var original = env.ui.drawCar;
  env.ui.drawCar = function () { drawn++; return original.apply(this, arguments); };
  env.ui.render();
  assert(drawn > 0, '编辑态渲染会绘制起点汽车');
}

/* ---------------- B. F1 端点续建优先 ---------------- */
function testEndpointContinuation() {
  console.log('\n[B] F1 从已有端点起笔应新增积木，不移动旧积木');
  var env = fresh(960);
  dragBridge(env, 320, 320, 400, 320);
  assert(env.g.blocks.length === 1, '第一段路面放置成功');
  var first = env.g.blocks[0];

  dragBridge(env, 400, 320, 480, 320);
  assert(env.g.blocks.length === 2, '从已有端点续建得到第二段路面');
  assert(first.ax === 320 && first.ay === 320 && first.bx === 400 && first.by === 320,
    '旧积木坐标未被移动');
  assert(env.g.blocks[1].ax === 400 && env.g.blocks[1].ay === 320, '新积木起点为旧端点');

  env.ui.tool = 'support';
  dragBridge(env, 320, 320, 480, 320);
  assert(env.g.blocks.length === 3 && env.g.blocks[2].type === 'support',
    '可从锚点连到已有端点闭合三角结构');
}

/* ---------------- C. F2 窄屏热区与 pointerId ---------------- */
function testTouchToleranceAndPointerId() {
  console.log('\n[C] F2 CSS 热区折算与活动指针校验');
  var env = fresh(343); // 模拟 375px 视口下约 343px CSS 画布
  assert(env.ui.cssTol(22) > 50, '窄屏上 22 CSS px 折算为 >50 逻辑像素');

  worldPointer(env, 'pointerdown', 350, 320, 7); // 距锚点 30 逻辑像素≈10 CSS px
  assert(env.ui.gesture && env.ui.gesture.kind === 'place', '端点附近起笔进入放置手势');
  assert(env.ui.gesture.start.x === 320 && env.ui.gesture.start.y === 320, '起笔吸附到锚点坐标');
  worldPointer(env, 'pointerup', 350, 320, 8); // 非活动指针提交无效
  assert(env.g.blocks.length === 0, '非活动指针不能提交手势');

  worldPointer(env, 'pointermove', 400, 320, 7);
  worldPointer(env, 'pointerup', 400, 320, 7);
  assert(env.g.blocks.length === 1, '活动指针可正常完成放置');
}

/* ---------------- D. F3 键盘默认路径完成第 1 关 ---------------- */
function testKeyboardCompletion() {
  console.log('\n[D] F3 仅用文档化键盘操作搭桥并通关第 1 关');
  var env = fresh(960);
  var c = env.canvas;
  assert(env.ui.cursor.x === 320 && env.ui.cursor.y === 320, '光标初始落在锚点实际坐标');

  key(env, 'ArrowRight', { target: c });
  assert(env.doc.getElementById('status-live').textContent.indexOf('光标') >= 0,
    '方向键后播报光标位置（F7）');

  // 回到左锚点，用默认 40px 步长搭建 4 段路面。
  // 每段需要两次回车：先在光标处设置起点，移动后再设置终点。
  key(env, 'ArrowLeft', { target: c });
  for (var i = 0; i < 4; i++) {
    key(env, 'Enter', { target: c });
    key(env, 'ArrowRight', { target: c });
    key(env, 'ArrowRight', { target: c });
    key(env, 'Enter', { target: c });
  }
  assert(env.g.blocks.length === 4, '默认步长搭出 4 段路面');
  var coords = env.g.blocks.map(function (b) { return b.ax + ':' + b.ay + '->' + b.bx + ':' + b.by; });
  assert(coords.join(',') === '320:320->400:320,400:320->480:320,480:320->560:320,560:320->640:320',
    '四段路面首尾相接并吸附两岸锚点：' + coords.join(', '));

  env.g.start();
  runUntilDone(env.g);
  assert(env.g.state === 'won', '键盘搭出的桥发车后过关（实际 ' + env.g.state + '）');
  assert(!env.doc.getElementById('result-panel').hidden, '结果面板可见');
  assert(env.doc.getElementById('result-title').textContent === '过关！', '显示过关标题');
}

/* ---------------- E. F6 快捷键不拦截浏览器 ---------------- */
function testShortcutGuards() {
  console.log('\n[E] F6 Ctrl/Cmd+R 与按钮焦点下的删除守卫');
  var env = fresh(960);
  dragBridge(env, 400, 320, 480, 320);
  var block = env.g.blocks[0];

  var ctrlR = key(env, 'r', { ctrlKey: true, target: env.doc.body });
  assert(ctrlR.defaultPrevented === false, 'Ctrl+R 不被 preventDefault（浏览器可刷新）');
  var cmdR = key(env, 'r', { metaKey: true, target: env.doc.body });
  assert(cmdR.defaultPrevented === false, 'Cmd+R 不被 preventDefault');

  var before = { ax: block.ax, ay: block.ay, bx: block.bx, by: block.by };
  var plainR = key(env, 'r', { target: env.canvas });
  assert(plainR.defaultPrevented === true, '无修饰键的 R 仍触发旋转');
  assert(block.ax !== before.ax || block.ay !== before.ay || block.bx !== before.bx || block.by !== before.by,
    '选中积木朝向确实改变');

  var selected = env.g.selectedId;
  var button = env.doc.getElementById('btn-reset');
  var deleteOnButton = key(env, 'Delete', { target: button });
  assert(deleteOnButton.defaultPrevented === false && env.g.findBlock(selected) !== null,
    '按钮聚焦时 Delete 不误删积木');

  var deleteOnCanvas = key(env, 'Delete', { target: env.canvas });
  assert(deleteOnCanvas.defaultPrevented === true && env.g.findBlock(selected) === null,
    '画布聚焦时 Delete 正常删除选中积木');
}

/* ---------------- F. F4/F5 自测口径 ---------------- */
function testSelftestContract() {
  console.log('\n[F] F4/F5 参考解可放置且失败原因精确断言');
  var env = fresh(960);
  var report = env.B.selftest();
  assert(report.passed === true, 'Bridge.selftest() 全部通过');
  assert(report.cases.length === 7, '自测包含 7 个用例');
  report.cases.forEach(function (c) {
    assert(c.placeable === true, c.name + '：全部积木可通过 placeBlock 放置');
    assert(Object.prototype.hasOwnProperty.call(c, 'expectedReason') && c.reason === c.expectedReason,
      c.name + '：失败原因与期望一致（' + c.expectedReason + '）');
  });

  env.B.config.LEVELS.forEach(function (level, index) {
    var g = new env.B.Game();
    g.loadLevel(index);
    var ok = level.reference.every(function (b) {
      return g.placeBlock(b.type, b.ax, b.ay, b.bx, b.by).ok;
    });
    assert(ok && g.blocks.length === level.reference.length,
      '第 ' + (index + 1) + ' 关参考解逐块可放置且未超预算');
  });
}

/* ---------------- G. 通用玩法回归 ---------------- */
function testGameplayRegression() {
  console.log('\n[G] 材料/撤销/重来/编辑锁定/失败原因回归');
  var env = fresh(960);
  var g = env.g;
  for (var i = 0; i < 6; i++) dragBridge(env, 320 + i * 80, 320, 400 + i * 80, 320);
  assert(g.remaining.road === 0 && g.blocks.length === 6, '预算用尽后剩余为 0');
  var stackBefore = g.undoStack.length;
  var extra = g.placeBlock('road', 820, 320, 900, 320);
  assert(extra.ok === false && extra.message === '材料不足', '材料不足时拒绝放置');
  assert(env.doc.getElementById('status-live').textContent.indexOf('材料不足') >= 0, '材料不足有文字播报');
  assert(g.undoStack.length === stackBefore, '失败放置不进入撤销栈');

  g.undo();
  assert(g.blocks.length === 5 && g.remaining.road === 1, '撤销回退最后一次成功放置并返还材料');
  g.reset();
  assert(g.blocks.length === 0 && g.remaining.road === 6 && g.state === 'edit', '重来清空积木并恢复预算');

  dragBridge(env, 320, 320, 400, 320);
  assert(g.undo() === true && g.blocks.length === 0, '撤销可回退放置');

  g.start();
  assert(g.state === 'simulating', '发车进入模拟态');
  assert(g.placeBlock('road', 400, 320, 480, 320).ok === false, '模拟态禁止放置');
  assert(g.deleteBlock(g.blocks[0] ? g.blocks[0].id : 'nope').ok === false, '模拟态禁止删除');
  runUntilDone(g);
  assert(g.state === 'lost' && g.result.reason === 'fall', '空桥发车后坠落失败');
  assert(env.doc.getElementById('result-panel').getAttribute('role') === 'alert', '失败面板使用 alert 语义');
  assert(env.doc.getElementById('result-reason').textContent.indexOf('坠落') >= 0, '失败原因含「坠落」文字');
}

/* ---------------- 执行 ---------------- */
[
  testContractAndRender,
  testEndpointContinuation,
  testTouchToleranceAndPointerId,
  testKeyboardCompletion,
  testShortcutGuards,
  testSelftestContract,
  testGameplayRegression
].forEach(function (fn) {
  try { fn(); } catch (err) {
    failCount++;
    console.log('  FAIL- ' + fn.name + ' 抛出异常：' + (err && err.stack ? err.stack : err));
  }
});

console.log('\n[结果] 通过 ' + passCount + ' 项，失败 ' + failCount + ' 项');
process.exitCode = failCount ? 1 : 0;
