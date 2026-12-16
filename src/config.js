/* 搭桥过汽车：集中式配置（关卡、积木规格、物理阈值）。
 * 纯数据文件，挂载到 window.Bridge；无需 DOM，可在 Node 中直接加载用于自测。 */
(function (root) {
  'use strict';
  var Bridge = root.Bridge = root.Bridge || {};

  Bridge.config = {
    GRID: 40,               // 编辑辅助网格（px）
    SNAP: 14,               // 端点吸附半径（px）
    ROT_STEP: Math.PI / 4,  // 旋转步长 45°

    BLOCK: {
      road: {
        label: '路面块', length: 80, maxLength: 140, thickness: 14,
        mass: 1.2, stiffness: 0.45, breakStretch: 1.65,
        drivable: true, color: '#5b6b7c'
      },
      support: {
        label: '支撑杆', length: 120, maxLength: 280, thickness: 8,
        mass: 0.6, stiffness: 0.9, breakStretch: 1.9, compressionBreak: 0.55,
        drivable: false, color: '#e08b3e'
      }
    },

    CAR: { radius: 14, speed: 130, gravity: 900, mass: 2.0 },

    SIM: {
      dt: 1 / 60,
      substeps: 4,
      iterations: 6,
      damping: 0.99,
      gravity: 900,
      timeout: 20,
      stuckSpeed: 12,
      stuckSeconds: 4,
      lineGravity: 900,     // 重力（粒子）
      loadScale: 1.4,       // 汽车载荷放大系数（调参用）
      maxSag: 16,           // 桥面中点相对两锚点连线的最大允许下坠（px）
      bracedSagFactor: 4,   // 有三角支撑时的下坠容差倍数
      maxSpeed: 900         // 粒子速度钳制
    },

    WORLD: { width: 960, height: 540 },

    // 关卡：ground 为静态可行驶线段；anchors 为固定端点；
    // finish 为终点矩形；reference 仅为 selftest 使用的参考解。
    LEVELS: [
      {
        id: 1,
        name: '窄沟',
        hint: '从左侧锚点开始，用 4 段路面块连接两岸。',
        ground: [
          { x1: 0, y1: 320, x2: 320, y2: 320 },
          { x1: 640, y1: 320, x2: 960, y2: 320 }
        ],
        anchors: [{ x: 320, y: 320 }, { x: 640, y: 320 }],
        deathY: 470,
        start: { x: 120, y: 306 },
        finish: { x1: 840, y1: 250, x2: 940, y2: 320 },
        budget: { road: 6, support: 2 },
        reference: [
          { type: 'road', ax: 320, ay: 320, bx: 400, by: 320 },
          { type: 'road', ax: 400, ay: 320, bx: 480, by: 320 },
          { type: 'road', ax: 480, ay: 320, bx: 560, by: 320 },
          { type: 'road', ax: 560, ay: 320, bx: 640, by: 320 }
        ]
      },
      {
        id: 2,
        name: '宽沟',
        hint: '跨度变大：铺满路面，再用支撑杆把相邻节点连成三角形加固。',
        ground: [
          { x1: 0, y1: 320, x2: 220, y2: 320 },
          { x1: 780, y1: 320, x2: 960, y2: 320 }
        ],
        anchors: [{ x: 220, y: 320 }, { x: 780, y: 320 }],
        deathY: 470,
        start: { x: 90, y: 306 },
        finish: { x1: 860, y1: 250, x2: 940, y2: 320 },
        budget: { road: 8, support: 4 },
        reference: [
          { type: 'road', ax: 220, ay: 320, bx: 300, by: 320 },
          { type: 'road', ax: 300, ay: 320, bx: 380, by: 320 },
          { type: 'road', ax: 380, ay: 320, bx: 460, by: 320 },
          { type: 'road', ax: 460, ay: 320, bx: 540, by: 320 },
          { type: 'road', ax: 540, ay: 320, bx: 620, by: 320 },
          { type: 'road', ax: 620, ay: 320, bx: 700, by: 320 },
          { type: 'road', ax: 700, ay: 320, bx: 780, by: 320 },
          // 每根支撑均不超过 support.maxLength=280，且能通过 placeBlock 校验（F4）。
          { type: 'support', ax: 220, ay: 320, bx: 380, by: 320 },
          { type: 'support', ax: 300, ay: 320, bx: 540, by: 320 },
          { type: 'support', ax: 460, ay: 320, bx: 700, by: 320 },
          { type: 'support', ax: 540, ay: 320, bx: 780, by: 320 }
        ]
      },
      {
        id: 3,
        name: '综合',
        hint: '更宽且有高差：用三角结构加固长跨度，让汽车爬上对岸。',
        ground: [
          { x1: 0, y1: 330, x2: 220, y2: 330 },
          { x1: 820, y1: 260, x2: 960, y2: 260 }
        ],
        anchors: [{ x: 220, y: 330 }, { x: 820, y: 260 }],
        deathY: 470,
        start: { x: 90, y: 316 },
        finish: { x1: 880, y1: 190, x2: 950, y2: 260 },
        budget: { road: 8, support: 6 },
        reference: [
          { type: 'road', ax: 220, ay: 330, bx: 295, by: 315 },
          { type: 'road', ax: 295, ay: 315, bx: 370, by: 295 },
          { type: 'road', ax: 370, ay: 295, bx: 445, by: 275 },
          { type: 'road', ax: 445, ay: 275, bx: 520, by: 270 },
          { type: 'road', ax: 520, ay: 270, bx: 595, by: 265 },
          { type: 'road', ax: 595, ay: 265, bx: 670, by: 255 },
          { type: 'road', ax: 670, ay: 255, bx: 745, by: 250 },
          { type: 'road', ax: 745, ay: 250, bx: 820, by: 260 },
          { type: 'support', ax: 220, ay: 330, bx: 370, by: 295 },
          { type: 'support', ax: 295, ay: 315, bx: 445, by: 275 },
          { type: 'support', ax: 370, ay: 295, bx: 520, by: 270 },
          { type: 'support', ax: 520, ay: 270, bx: 670, by: 255 },
          { type: 'support', ax: 595, ay: 265, bx: 745, by: 250 },
          { type: 'support', ax: 670, ay: 255, bx: 820, by: 260 }
        ]
      }
    ]
  };
})(typeof window !== 'undefined' ? window : globalThis);
