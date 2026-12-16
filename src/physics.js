/* 搭桥过汽车：轻量 Verlet 物理内核。
 * 负责粒子/约束求解、端点吸附、断裂、桥面承载下坠、汽车碰撞与自动行驶。
 * 本文件不访问 DOM，可在 Node 中独立运行以执行自测。 */
(function (root) {
  'use strict';
  var Bridge = root.Bridge = root.Bridge || {};
  var physics = Bridge.physics = {};

  function dist(ax, ay, bx, by) {
    return Math.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay));
  }

  function clampPoint(x, y) {
    var w = Bridge.config.WORLD;
    return {
      x: Math.max(2, Math.min(w.width - 2, x)),
      y: Math.max(2, Math.min(w.height - 2, y))
    };
  }

  /* 端点吸附：在 SNAP 半径内复用已有粒子，否则新建。
   * 锚点先加入，因此玩家把端点拖到锚点附近即可自动连接。 */
  function createWorld(level, blocks) {
    var cfg = Bridge.config;
    var particles = [];
    var links = [];
    var anchors = [];
    var blockList = blocks || [];

    function addParticle(x, y, pinned) {
      var p = {
        id: 'p' + particles.length,
        x: x, y: y, px: x, py: y, ax: 0, ay: 0,
        pinned: !!pinned, invMass: pinned ? 0 : 1, restY: y,
        degree: 0, isAnchor: !!pinned
      };
      particles.push(p);
      return particles.length - 1;
    }

    function findNearby(x, y) {
      var best = -1;
      var bestD = cfg.SNAP;
      for (var i = 0; i < particles.length; i++) {
        var d = dist(x, y, particles[i].x, particles[i].y);
        if (d < bestD) { bestD = d; best = i; }
      }
      return best;
    }

    /* 落在静态地面上的端点视为固定基座（例如把积木立在岸边）。 */
    function findGroundPoint(x, y) {
      var best = null;
      var bestD = cfg.SNAP;
      for (var i = 0; i < level.ground.length; i++) {
        var g = level.ground[i];
        var hit = nearestOnSegment(x, y, g.x1, g.y1, g.x2, g.y2);
        var d = dist(x, y, hit.x, hit.y);
        if (d < bestD) { bestD = d; best = hit; }
      }
      return best;
    }

    function resolveEndpoint(x, y) {
      var idx = findNearby(x, y);
      if (idx >= 0) return idx;
      var ground = findGroundPoint(x, y);
      if (ground) return addParticle(ground.x, ground.y, true);
      return addParticle(x, y, false);
    }

    for (var i = 0; i < level.anchors.length; i++) {
      var a = level.anchors[i];
      anchors.push(addParticle(a.x, a.y, true));
    }

    for (var j = 0; j < blockList.length; j++) {
      var b = blockList[j];
      var spec = cfg.BLOCK[b.type];
      if (!spec) continue;
      var ai = resolveEndpoint(b.ax, b.ay);
      var bi = resolveEndpoint(b.bx, b.by);
      if (ai === bi) continue; // 零长度积木无意义
      var link = {
        index: links.length,
        a: ai, b: bi,
        rest: dist(particles[ai].x, particles[ai].y, particles[bi].x, particles[bi].y),
        type: b.type,
        stiffness: spec.stiffness,
        breakStretch: spec.breakStretch,
        compressionBreak: spec.compressionBreak || 0,
        drivable: !!spec.drivable,
        thickness: spec.thickness,
        intact: true,
        braced: false,
        id: b.id || ('b' + j)
      };
      links.push(link);
      particles[ai].degree++;
      particles[bi].degree++;
    }

    var world = {
      level: level,
      particles: particles,
      links: links,
      anchors: anchors,
      car: {
        x: level.start.x, y: level.start.y,
        vx: cfg.CAR.speed, vy: 0,
        grounded: false, onLink: null, onT: 0,
        stuckTime: 0
      },
      time: 0,
      status: 'running',
      reason: null,
      stats: { maxSag: 0, broken: 0, maxCarY: level.start.y },
      accumulator: 0
    };
    recomputeMass(world);
    markBraced(world);
    return world;
  }

  /* 粒子质量 = 其连接的完好积木半质量之和；断裂后重算。 */
  function recomputeMass(world) {
    var cfg = Bridge.config;
    var particles = world.particles;
    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];
      if (p.pinned) { p.invMass = 0; continue; }
      var mass = 0;
      for (var j = 0; j < world.links.length; j++) {
        var l = world.links[j];
        if (!l.intact || (l.a !== i && l.b !== i)) continue;
        mass += cfg.BLOCK[l.type].mass / 2;
      }
      p.invMass = 1 / Math.max(0.2, mass);
    }
  }

  /* braced = 该积木两端存在不经过自身的另一条连接路径（三角结构）。
   * 三角结构拥有更大的下坠容差，体现「支撑杆加固」。 */
  function markBraced(world) {
    var n = world.particles.length;
    for (var i = 0; i < world.links.length; i++) {
      var l = world.links[i];
      l.braced = hasAlternatePath(world, l.a, l.b, i, n);
    }
  }

  function hasAlternatePath(world, start, goal, skipIndex, n) {
    if (n === 0 || start === goal) return false;
    var seen = new Array(n).fill(false);
    var queue = [start];
    seen[start] = true;
    while (queue.length) {
      var cur = queue.shift();
      for (var i = 0; i < world.links.length; i++) {
        if (i === skipIndex || !world.links[i].intact) continue;
        var l = world.links[i];
        var next = -1;
        if (l.a === cur) next = l.b;
        else if (l.b === cur) next = l.a;
        if (next < 0 || seen[next]) continue;
        if (next === goal) return true;
        seen[next] = true;
        queue.push(next);
      }
    }
    return false;
  }

  function breakLink(world, link) {
    if (!link.intact) return;
    link.intact = false;
    world.stats.broken++;
    recomputeMass(world);
    markBraced(world);
  }

  function nearestOnSegment(px, py, ax, ay, bx, by) {
    var dx = bx - ax;
    var dy = by - ay;
    var len2 = dx * dx + dy * dy;
    var t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return { x: ax + dx * t, y: ay + dy * t, t: t };
  }

  function lineYAt(level, x) {
    var a = level.anchors[0];
    var b = level.anchors[1];
    if (!a || !b || b.x === a.x) return a ? a.y : 0;
    var t = (x - a.x) / (b.x - a.x);
    t = Math.max(0, Math.min(1, t));
    return a.y + (b.y - a.y) * t;
  }

  function integrateParticles(world, sdt) {
    var cfg = Bridge.config;
    var sdt2 = sdt * sdt;
    var particles = world.particles;
    var maxSpeed = cfg.SIM.maxSpeed;
    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];
      if (p.pinned) { p.ax = 0; p.ay = 0; continue; }
      var vx = (p.x - p.px) * cfg.SIM.damping;
      var vy = (p.y - p.py) * cfg.SIM.damping;
      // 速度钳制，避免约束冲突导致的数值爆炸。
      vx = Math.max(-maxSpeed, Math.min(maxSpeed, vx));
      vy = Math.max(-maxSpeed, Math.min(maxSpeed, vy));
      p.px = p.x; p.py = p.y;
      p.x += vx + p.ax * sdt2;
      p.y += vy + (p.ay + cfg.SIM.gravity) * sdt2;
      p.ax = 0; p.ay = 0;
      if (!isFinite(p.x) || !isFinite(p.y)) {
        p.x = p.px; p.y = p.py;
      }
    }
  }

  function solveConstraints(world) {
    var cfg = Bridge.config;
    var particles = world.particles;
    var links = world.links;
    for (var it = 0; it < cfg.SIM.iterations; it++) {
      for (var i = 0; i < links.length; i++) {
        var l = links[i];
        if (!l.intact) continue;
        var a = particles[l.a];
        var b = particles[l.b];
        var dx = b.x - a.x;
        var dy = b.y - a.y;
        var d = dist(a.x, a.y, b.x, b.y);
        if (d < 1e-6) continue;

        if (it === 0) {
          var ratio = d / l.rest;
          if (ratio > l.breakStretch || (l.compressionBreak > 0 && ratio < l.compressionBreak)) {
            breakLink(world, l);
            continue;
          }
        }

        var w = a.invMass + b.invMass;
        if (w === 0) continue;
        var scale = ((d - l.rest) / d) * l.stiffness;
        var ka = a.invMass / w;
        var kb = b.invMass / w;
        a.x += dx * scale * ka;
        a.y += dy * scale * ka;
        b.x -= dx * scale * kb;
        b.y -= dy * scale * kb;
      }
    }
    for (var k = 0; k < particles.length; k++) {
      if (particles[k].pinned) continue;
      var c = clampPoint(particles[k].x, particles[k].y);
      particles[k].x = c.x;
      particles[k].y = c.y;
    }
  }

  /* 汽车与静态地面 + 完好可行驶路段的线段最近点碰撞。 */
  function moveCar(world, sdt) {
    var cfg = Bridge.config;
    var car = world.car;
    var radius = cfg.CAR.radius;

    car.vy += cfg.CAR.gravity * sdt;
    car.x += car.vx * sdt;
    car.y += car.vy * sdt;

    var segments = [];
    var ground = world.level.ground;
    for (var g = 0; g < ground.length; g++) {
      segments.push({ ax: ground[g].x1, ay: ground[g].y1, bx: ground[g].x2, by: ground[g].y2, thickness: 0, link: null });
    }
    var drivable = collectDrivable(world);
    for (var i = 0; i < drivable.length; i++) segments.push(drivable[i]);

    car.grounded = false;
    car.onLink = null;
    car.onT = 0;

    for (var pass = 0; pass < 2; pass++) {
      for (var s = 0; s < segments.length; s++) {
        var seg = segments[s];
        var hit = nearestOnSegment(car.x, car.y, seg.ax, seg.ay, seg.bx, seg.by);
        var minDist = radius + (seg.thickness || 0) / 2;
        var dx = car.x - hit.x;
        var dy = car.y - hit.y;
        var d = Math.sqrt(dx * dx + dy * dy);
        if (d >= minDist) continue;

        var nx, ny;
        if (d < 1e-6) { nx = 0; ny = -1; d = 1; }
        else { nx = dx / d; ny = dy / d; }

        car.x += nx * (minDist - d);
        car.y += ny * (minDist - d);

        if (ny < -0.4) {
          // 可行驶表面：消除向下速度，自动向右行驶。
          if (car.vy > 0) car.vy = 0;
          car.vx = cfg.CAR.speed;
          car.grounded = true;
          car.onLink = seg.link || null;
          car.onT = hit.t;
        } else if (Math.abs(nx) > 0.4) {
          // 陡峭面（墙）：被挡住时停止前进，触发卡住判定。
          if (nx < 0) car.vx = Math.min(car.vx, 0);
          else car.vx = Math.max(car.vx, 0);
        } else if (car.vy < 0) {
          car.vy = 0;
        }
      }
    }

    // 汽车重量按 (1-t):t 分配到所踩路段的两端粒子。
    if (car.onLink && car.onLink.intact) {
      var link = car.onLink;
      var pa = world.particles[link.a];
      var pb = world.particles[link.b];
      var force = cfg.CAR.mass * cfg.SIM.gravity * cfg.SIM.loadScale;
      if (!pa.pinned) pa.ay += force * (1 - car.onT) * pa.invMass;
      if (!pb.pinned) pb.ay += force * car.onT * pb.invMass;

      var mx = (pa.x + pb.x) / 2;
      var my = (pa.y + pb.y) / 2;
      var sag = my - lineYAt(world.level, mx);
      if (sag > world.stats.maxSag) world.stats.maxSag = sag;
      var limit = cfg.SIM.maxSag * (link.braced ? cfg.SIM.bracedSagFactor : 1);
      if (sag > limit) breakLink(world, link);
    }
  }

  function checkStatus(world, dt) {
    var cfg = Bridge.config;
    var car = world.car;
    var level = world.level;

    if (car.y > level.deathY) {
      world.status = 'lost';
      world.reason = 'fall';
      return;
    }
    if (car.grounded &&
        car.x >= level.finish.x1 && car.x <= level.finish.x2 &&
        car.y >= level.finish.y1 && car.y <= level.finish.y2) {
      world.status = 'won';
      world.reason = null;
      return;
    }
    if (car.grounded && Math.sqrt(car.vx * car.vx + car.vy * car.vy) < cfg.SIM.stuckSpeed) {
      car.stuckTime += dt;
    } else {
      car.stuckTime = 0;
    }
    if (car.stuckTime >= cfg.SIM.stuckSeconds) {
      world.status = 'lost';
      world.reason = 'stuck';
      return;
    }
    if (world.time >= cfg.SIM.timeout) {
      world.status = 'lost';
      world.reason = 'timeout';
    }
  }

  physics.createWorld = createWorld;

  physics.step = function (world, dt) {
    if (!world || world.status !== 'running') return world.status;
    var cfg = Bridge.config;
    var frameDt = dt || cfg.SIM.dt;
    var sdt = frameDt / cfg.SIM.substeps;
    for (var s = 0; s < cfg.SIM.substeps; s++) {
      integrateParticles(world, sdt);
      solveConstraints(world);
      moveCar(world, sdt);
      world.time += sdt;
      if (world.car.y > world.stats.maxCarY) world.stats.maxCarY = world.car.y;
      checkStatus(world, sdt);
      if (world.status !== 'running') break;
    }
    return world.status;
  };

  function collectDrivable(world) {
    var out = [];
    var particles = world.particles;
    for (var i = 0; i < world.links.length; i++) {
      var l = world.links[i];
      if (!l.intact || !l.drivable) continue;
      out.push({
        ax: particles[l.a].x, ay: particles[l.a].y,
        bx: particles[l.b].x, by: particles[l.b].y,
        thickness: l.thickness,
        link: l
      });
    }
    return out;
  }

  physics.getDrivableSegments = collectDrivable;

  physics.reasonText = function (reason) {
    if (reason === 'fall') return '坠落：汽车掉进沟里了';
    if (reason === 'stuck' || reason === 'timeout') return '卡住超时：汽车没能抵达终点';
    return '失败，请调整桥梁后重来';
  };
})(typeof window !== 'undefined' ? window : globalThis);
