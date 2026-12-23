/**
 * 输入页与年报共用的按需渲染器。每个行型、实际尺寸、帽面形状合批，印字走同一图集。
 * 年报用外部滚动进度驱动镜头和热度柱。换配列时重新挂载，丢失上下文时只重建 GPU 资源。
 */
import { tr, getLocale } from "../../i18n";
import { isWindowHidden, onWindowVisibilityChange } from "../../utils/windowVisibility";
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ChartNoAxesColumn, RotateCcw } from "lucide-react";
import {
  Color,
  DirectionalLight,
  BackSide,
  DynamicDrawUsage,
  Group,
  HemisphereLight,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  Quaternion,
  Raycaster,
  Scene,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import type { BufferGeometry, CanvasTexture, DataTexture } from "three";
import type { LayoutKey } from "../../keyboardLayout";
import type { Holiday } from "../../holidays/calendar";
import { displayLabel, inputKeyLabel } from "../../keyboardLayout";
import { bucketWithThresholds, computePercentileThresholds } from "../../analytics";
import type { Intensity } from "../../analytics";
import { KEY_GAP_3D, KEY_UNIT } from "../../layouts/metrics";
import {
  applyAtlasUvAttributes,
  buildKeycapAtlas,
  buildKeycapGeometry,
  buildKeycapMaterial,
  capShape,
  type CapShape,
  computeRowContext,
  ROW_PROFILES,
  rowTypeOf,
  type RowType,
} from "../../three/keycap";
import { buildBoard, CASE_BEZEL, CASE_BOTTOM } from "../../three/board";
import {
  buildPillarResources,
  PILLAR_MAX_RISE,
  PILLAR_SINK,
  type PillarResources,
} from "../../three/pillars";
import { observeTheme, readThemeColors, type ThemeColors } from "../../three/tokens";
import { buildKeyboardRoom } from "../../three/keyboardRoom";
import KeyCountTooltip, { type KeyCountAnchor } from "./KeyCountTooltip";
import { useKeySelection } from "./KeySelectionContext";
import { listenForKeys } from "./inputFeedback";

// ---- 相机约束 ---------------------------------------------------------------
const TILT_MIN = 0.012; // 最小俯仰（弧度，从正上方向下；略>0 避免 up 向量退化）
const TILT_MAX = (65 * Math.PI) / 180; // 65° from vertical = 25° above horizontal
const TILT_DEFAULT = (38 * Math.PI) / 180;
const YAW_MAX = (40 * Math.PI) / 180; // 水平 ±40°
const FOV = 18; // 收窄视野，减轻两端键帽的透视变形
const FIT_MARGIN = 1.05;
// 容器高度按「配列 U 宽高比」再除以此系数：配列本身很扁（宽:高 ~3.5:1），
// 直接照搬到 3D 画布会显得矮；相机 fit 逻辑按容器实际宽高比重算距离，
// 加高容器不会裁切或拉伸键盘，只是留出更多竖向空间看清俯仰视角。
const CONTAINER_HEIGHT_BOOST = 1.15;
const RADIUS_MIN_FACTOR = 0.42; // 相对 fit 距离的最小缩放
const RADIUS_MAX_FACTOR = 3.0; // 相对 fit 距离的最大缩放
const ROTATE_YAW_PER_PX = 0.006; // 水平拖拽灵敏度（弧度/像素）
const ROTATE_TILT_PER_PX = 0.0045; // 垂直拖拽灵敏度（弧度/像素）
const ZOOM_PER_PX = 0.0012; // 滚轮缩放灵敏度
const DRAG_THRESHOLD_PX = 4; // 位移超过此值判定为拖拽（否则算点击）
const TRANSITION_MS = 340; // 视角/高度过渡时长
const INPUT_WARMUP_DELAY_MS = 120;

// ---- 整块键盘的打字倾角 / 数值牌 -------------------------------------------
const TYPING_ANGLE = (6 * Math.PI) / 180; // 6° 打字倾角（绕 X，前端低后端高）

// ---- 真实光照（PBR）---------------------------------------------------------
const SHADOW_MAP_SIZE = 2048;

// ---- 悬浮高亮 -----------------------------------------------------------------
const HOVER_LIFT = 0.055;
const PRESS_DEPTH = 0.074;
const HOVER_SETTLE_MS = 85;
const OUTLINE_PAD = 0.04; // 描边壳每边外扩量（U）；绝对量，宽键不随宽度放大

const ACCENT_FALLBACK = "#7C5CFF";

// ---- 上下文丢失恢复 -----------------------------------------------------------
const MAX_LOSSES = 3; // 短时间内「超过三次」丢失（第 4 次）即放弃自动恢复
const LOSS_WINDOW_MS = 10000; // 判定「短时间内」的滑动窗口

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** 快入慢落：用于进场俯冲，前 30% 的时间冲过 70% 的路程。 */
function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/** 读 --color-accent（描边/标记色），主题切换后重读。 */
function readAccent(): Color {
  if (typeof document === "undefined") return new Color(ACCENT_FALLBACK);
  const v = getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim();
  return v ? new Color(v) : new Color(ACCENT_FALLBACK);
}

type CameraState = { distanceScale: number; yaw: number; tilt: number };

/** WebGL 运行态：warming 预热 / ok 正常 / failed 初始化失败 / lost 丢失待恢复 / dead 放弃重试。 */
type GlStatus = "warming" | "ok" | "failed" | "lost" | "dead";

/** 年报在懒加载前就可以记录镜头进度，挂载后直接驱动渲染器，不走 React 帧更新。 */
export interface KeyboardScroll {
  progress: number;
  apply?: (progress: number) => void;
}

type Props = {
  active?: boolean;
  keys: LayoutKey[];
  keyCounts: Record<string, number>;
  allKeyCounts: number[];
  maxX: number;
  maxY: number;
  controlsHost?: HTMLDivElement | null;
  heatLevel?: number | null;
  holiday?: Holiday | null;
  /** 键位测试页用：高亮这些下标为最高热力（覆盖 keyCounts）。 */
  pressedIndices?: Set<number>;
  /** 翻转上下拖拽（X 轴倾斜）方向；true = 原始方向，false（默认）= 反转。 */
  invertDragX?: boolean;
  /** 翻转左右拖拽（Y 轴旋转）方向；true = 原始方向，false（默认）= 反转。 */
  invertDragY?: boolean;
  /**
   * 滚动驱动模式（年报用）：不接管滚轮缩放与拖拽旋转、隐藏右上角控件、
   * 跳过挂载时的进场俯冲，改由滚动进度 0→1 控制俯仰与热度柱显隐。
   */
  scroll?: RefObject<KeyboardScroll>;
};

/** 挂载时创建的控制器句柄，供组件层的各 effect 调用。 */
type Keyboard3DController = {
  setActive(active: boolean): void;
  updatePress(): void;
  updateData(): void;
  applyTheme(): void;
  setHeightMode(): void;
  setSelected(index: number | null): void;
  setHeatLevel(level: number | null): void;
  resetView(): void;
};

/** 某一行型下的键帽网格 + 描边壳 + 其覆盖的全局键下标。 */
type KeyGroup = {
  rowType: RowType;
  /** 本网格实例 j 对应的全局键下标。 */
  indices: number[];
  mesh: InstancedMesh;
  /** 仅 CPU 拾取。停在静止键位，避免抬键后光标从键边缘落空。 */
  hitArea: InstancedMesh;
  outline: InstancedMesh;
  geometry: BufferGeometry;
};

/** 可整体销毁再重建的 GL 资源（上下文恢复时用）。 */
type GLResources = {
  groups: KeyGroup[];
  keycapMaterial: MeshStandardMaterial;
  setTextColors: ReturnType<typeof buildKeycapMaterial>["setTextColors"];
  atlasTexture: CanvasTexture;
  setHoliday: (holiday: Holiday | null) => void;
  outlineMaterial: MeshBasicMaterial;
  boardGroup: Group;
  chassis: ReturnType<typeof buildBoard>;
  /** 热度柱（每键一根，高度编码击键次数）。 */
  pillars: PillarResources;
  /** 室内环境贴图（PMREM 预滤波）：金属外壳的主要受光来源。 */
  environment: DataTexture;
};

type SetTooltip = (anchor: KeyCountAnchor | null) => void;

function HoverTooltip({ tooltipRef }: { tooltipRef: Ref<SetTooltip> }) {
  const [anchor, setAnchor] = useState<KeyCountAnchor | null>(null);
  useImperativeHandle(tooltipRef, () => setAnchor, []);
  return anchor && <KeyCountTooltip anchor={anchor} />;
}

export default function Keyboard3D({
  active,
  keys,
  keyCounts,
  allKeyCounts,
  maxX,
  maxY,
  controlsHost,
  heatLevel,
  holiday = null,
  pressedIndices,
  invertDragX = false,
  invertDragY = false,
  scroll,
}: Props) {
  const { onKeyClick, selectedIndex, previewIndex, onPreview, live } = useKeySelection();
  const previewRef = useRef(onPreview);
  previewRef.current = onPreview;

  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<WebGLRenderer | null>(null);

  const [heightMode, setHeightMode] = useState(() => {
    try {
      return localStorage.getItem("kb3d_height") === "1";
    } catch {
      return false;
    }
  });
  const [glStatus, setGlStatus] = useState<GlStatus>(scroll || active !== undefined ? "warming" : "ok");
  const tooltipRef = useRef<SetTooltip>(null);

  // 变化较频繁的 props 放进 ref，供挂载时创建的控制器实时读取（避免陈旧闭包）
  const thresholds = useMemo(() => computePercentileThresholds(allKeyCounts), [allKeyCounts]);
  const data = useMemo(() => ({ keyCounts, thresholds, pressedIndices, holiday }),
    [keyCounts, thresholds, pressedIndices, holiday]);
  const dataRef = useRef(data);
  dataRef.current = data;
  const onKeyClickRef = useRef(onKeyClick);
  onKeyClickRef.current = onKeyClick;
  const heightModeRef = useRef(heightMode);
  heightModeRef.current = heightMode;
  // 拖拽方向翻转同样用 ref，避免 useEffect([]) 闭包拿到旧值
  const dragInvertRef = useRef({ invertDragX, invertDragY });
  dragInvertRef.current = { invertDragX, invertDragY };
  const ctrlRef = useRef<Keyboard3DController | null>(null);
  // 实键只影响键帽的颜色和键程，不能用 pressedIndices 覆盖计数或热度柱。
  const held = useRef(new Set<string>());
  useEffect(() => {
    const root = containerRef.current;
    if (!live || !root) return;
    return listenForKeys(root, keys, (code, down) => {
      if (down) held.current.add(code);
      else held.current.delete(code);
      ctrlRef.current?.updatePress();
    });
  }, [keys, live]);

  // 高度图例：当前周期最高次数键 + 次数（仅在高度编码开启时显示）
  const heightLegend = useMemo(() => {
    if (!heightMode) return null;
    let best: { code: string; count: number } | null = null;
    for (const k of keys) {
      if (!k.code) continue;
      const c = keyCounts[k.code] ?? 0;
      if (c > 0 && (!best || c > best.count)) best = { code: k.code, count: c };
    }
    if (!best) return null;
    const key = keys.find((k) => k.code === best!.code);
    return { name: !scroll ? inputKeyLabel(best.code) : key ? displayLabel(key) : best.code, count: best.count };
  }, [heightMode, keys, keyCounts, scroll]);

  const dispose = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => {
    dispose.current?.();
    dispose.current = undefined;
  }, []);

  useLayoutEffect(() => {
    const controller = ctrlRef.current;
    if (!controller || active === undefined) return;
    if (!active) return controller.setActive(false);
    const timer = window.setTimeout(() => controller.setActive(true), INPUT_WARMUP_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [active]);

  useEffect(() => {
    if (active === false || rendererRef.current) return;
    const mount = () => { dispose.current = initialize(); };
    if (scroll) {
      const frame = requestAnimationFrame(mount);
      return () => cancelAnimationFrame(frame);
    }
    if (active === undefined) return mount();
    const timer = window.setTimeout(mount, INPUT_WARMUP_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [active]);

  function initialize() {
    const container = containerRef.current;
    if (!container) return;
    // 守卫：renderer 已存在则不再初始化（异常路径下清理未跑时的最后防线）
    if (rendererRef.current) return;

    let renderer: WebGLRenderer;
    try {
      // canvas 由 renderer 自建：每次挂载都是全新 canvas，严格模式双重挂载
      // 不会复用上一个已被 forceContextLoss 丢失上下文的 canvas。
      renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    } catch {
      setGlStatus("failed");
      return;
    }
    rendererRef.current = renderer;
    const canvas = renderer.domElement;
    canvas.className = "kb3d-canvas";
    container.appendChild(canvas);

    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1.75), 2);
    renderer.setPixelRatio(dpr);
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.setClearColor(0x000000, 0); // 透明背景，透出页面 token 底色
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.autoUpdate = false;
    // r185 首绘会把旧 PCFSoft 自动换为 PCF；直接使用最终类型，复用预编译的程序。
    renderer.shadowMap.type = PCFShadowMap;

    const scene = new Scene();
    // 环境反射强度：哑光银不需要强反射，压低避免整体发亮
    scene.environmentIntensity = 0.265;
    const camera = new PerspectiveCamera(FOV, 1, 0.01, 1000);

    // 上下文丢失/恢复状态（effect 作用域内的 let，事件处理器闭包实时共享）
    let contextLost = false;
    let gaveUp = false;
    let lossTimes: number[] = [];

    // 每键的几何中心与 XZ 缩放（高度 Y 已烤进几何，实例矩阵不再缩 Y）
    const gapU = KEY_GAP_3D / KEY_UNIT;
    const n = keys.length;
    const keyCenterX = new Float32Array(n);
    const keyCenterZ = new Float32Array(n);
    const keyWidth = new Float32Array(n);
    const keyDepth = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const k = keys[i];
      keyCenterX[i] = k.x + k.w / 2 - maxX / 2;
      keyCenterZ[i] = k.y + k.h / 2 - maxY / 2;
      // 真实键帽尺寸（U，已扣键缝）：几何按它生成，实例矩阵不再缩放
      keyWidth[i] = k.w - gapU;
      keyDepth[i] = k.h - gapU;
    }
    // 行判定上下文：优先读 key.row，缺失时整体按 y 聚类兜底（见 three/keycap.ts）
    const rowCtx = computeRowContext(keys);
    // 热度柱置于键面后侧，避开中心印字，柱底按该行倾角对齐。
    const capTopY = new Float32Array(n);
    const pillarZ = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const profile = ROW_PROFILES[rowTypeOf(keys[i], rowCtx)];
      const back = Math.min(0.27, keyDepth[i] * 0.28);
      pillarZ[i] = keyCenterZ[i] - back;
      capTopY[i] = profile.height + back * Math.tan(profile.tiltDeg * Math.PI / 180) / Math.max(1, keyDepth[i]);
    }

    // 整块键盘（外壳/键位格/键帽/轴柱/标记）的外形尺寸，用于相机 fit
    const boardW = maxX + 2 * CASE_BEZEL;
    const boardH = maxY + 2 * CASE_BEZEL;

    // ---- 场景灯光 --------------------------------------------------------------
    // 天光填充，主光从左后方掠过圆肩，前方的窄光勾出金属边缘。
    scene.add(new HemisphereLight(0xf5f5ff, 0xc9c1db, 0.48));
    const keyLight = new DirectionalLight(0xfffbf7, 1.59);
    keyLight.position.set(-8, 15, -6);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    keyLight.shadow.radius = 4;
    keyLight.shadow.bias = -0.00025;
    keyLight.shadow.normalBias = 0.01;
    {
      // 阴影正交感光区只需覆盖键盘本身；留一点余量给抬起的键帽。
      const span = Math.max(boardW, boardH) * 0.62 + 1;
      const sc = keyLight.shadow.camera;
      sc.left = -span;
      sc.right = span;
      sc.top = span;
      sc.bottom = -span;
      sc.near = 0.5;
      sc.far = 40;
      sc.updateProjectionMatrix();
    }
    scene.add(keyLight);
    scene.add(keyLight.target);

    const fillLight = new DirectionalLight(0xe0e4ff, 0.51);
    fillLight.position.set(10, 7, 5);
    const rimLight = new DirectionalLight(0xfffaf3, 0.38);
    rimLight.position.set(3, 5, -15);
    scene.add(fillLight, rimLight);

    // 从容器读 token：年报浮层在根节点上写死了一套浅色 kb3d 变量，
    // 用户开着深色主题也不会把键盘染暗
    const themeRef: { current: ThemeColors } = { current: readThemeColors(container) };
    // 滚动驱动模式：不抢滚轮、不响应拖拽、不做进场俯冲
    const driver = scroll?.current;
    const driven = Boolean(driver);
    const camRef: { current: CameraState } = { current: { distanceScale: 1, yaw: 0, tilt: TILT_DEFAULT } };
    const camTargetRef: { current: CameraState | null } = { current: null };
    const riseRef = {
      current: new Float32Array(n),
      target: new Float32Array(n),
    };
    // 数值牌整体可见度（0 → 1）：高度编码开关的淡入淡出，与抬升共用一条过渡动画
    const plateMixRef = { current: 0, target: 0 };
    const hoverRef: { current: number | null } = { current: null };
    let restingKey: number | null = null;
    let hoverTimer: number | null = null;
    const selectedRef: { current: number | null } = { current: null };
    const animRef: { current: number | null } = { current: null };
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const travel = new Float32Array(n);
    let filterLevel: number | null = null;
    const dragRef = {
      pointerId: null as number | null,
      pressed: null as number | null,
      moved: false,
      startX: 0,
      startY: 0,
      lastX: 0,
      lastY: 0,
    };
    let inputFrame: number | null = null;
    let pendingHover: { x: number; y: number } | null = null;
    let cameraChanged = false;
    const raycaster = new Raycaster();
    const ndc = new Vector2();
    const _pos = new Vector3();
    const _scale = new Vector3();
    const _q = new Quaternion();
    const _m = new Matrix4();
    let keyPoseDirty = true;
    let pressDirty = false;
    const isHeld = (i: number) => held.current.has(keys[i].code ?? "");
    let pillarPoseDirty = true;
    let outlineDirty = true;

    // ---- 每键计数 / 档位 ------------------------------------------------------
    const countOf = (i: number): number => {
      const d = dataRef.current;
      if (d.pressedIndices?.has(i)) return 1;
      const code = keys[i].code;
      return code ? d.keyCounts[code] ?? 0 : 0;
    };
    const levelOf = (i: number): Intensity => {
      const d = dataRef.current;
      if (d.pressedIndices?.has(i)) return 4;
      return bucketWithThresholds(countOf(i), d.thresholds);
    };

    // ---- 相机 ------------------------------------------------------------------
    // 将机身、键帽的包围盒投到相机的左右和上下四个视锥面。
    // 相对取景距离与用户缩放独立，旋转及调整窗口时，默认倍率下仍看得到两端。
    const applyCamera = () => {
      const { distanceScale, yaw, tilt } = camRef.current;
      const st = Math.sin(tilt), ct = Math.cos(tilt);
      const sy = Math.sin(yaw), cy = Math.cos(yaw);
      const sb = Math.sin(TYPING_ANGLE), cb = Math.cos(TYPING_ANGLE);
      const tanY = Math.tan(FOV * Math.PI / 360) / FIT_MARGIN;
      const tanX = tanY * camera.aspect;
      let left = -Infinity, right = -Infinity, top = -Infinity, bottom = -Infinity;
      const include = (x: number, h: number, d: number) => {
        const y = h * cb - d * sb, z = d * cb + h * sb;
        const forward = x * sy + z * cy;
        const u = x * cy - z * sy;
        const v = y * st - forward * ct;
        const depth = y * ct + forward * st;
        left = Math.max(left, -u + depth * tanX);
        right = Math.max(right, u + depth * tanX);
        top = Math.max(top, v + depth * tanY);
        bottom = Math.max(bottom, -v + depth * tanY);
      };
      for (const dx of [-0.5, 0.5]) {
        for (const dz of [-0.5, 0.5]) {
          include(boardW * dx, CASE_BOTTOM - 0.16, (boardH + 0.24) * dz);
          include(boardW * dx, 0.15, boardH * dz);
          include(maxX * dx, 0.63, maxY * dz);
        }
      }
      if (plateMixRef.current > 0) {
        for (let i = 0; i < n; i++) {
          if (riseRef.current[i] > 0) {
            include(keyCenterX[i], capTopY[i] + riseRef.current[i] * plateMixRef.current, pillarZ[i]);
          }
        }
      }
      const radius = distanceScale * Math.max((right + left) / (2 * tanX), (top + bottom) / (2 * tanY));
      camera.position.set(radius * st * sy, radius * ct, radius * st * cy);
      camera.lookAt(0, 0, 0);
      camera.translateX((right - left) / 2);
      camera.translateY((top - bottom) / 2);
    };

    /** 年报从较低角度过渡到默认俯视角。 */
    const SCROLL_TILT_START = (58 * Math.PI) / 180;
    const applyScrollProgress = (raw: number) => {
      const t = Math.max(0, Math.min(1, raw));
      const e = t * t * (3 - 2 * t); // smoothstep，镜头推进更跟手
      camRef.current.tilt = SCROLL_TILT_START + (TILT_DEFAULT - SCROLL_TILT_START) * e;
      camRef.current.yaw = 0;
      if (heightModeRef.current) {
        plateMixRef.current = t;
        pillarPoseDirty = true;
      }
      cameraChanged = true;
      render();
    };

    // ---- 可重建 GL 资源 --------------------------------------------------------
    const resourcesRef: { current: GLResources | null } = { current: null };

    /** 在上下文丢失或卸载时立即释放旧场景，避免拿旧句柄操作恢复后的上下文。 */
    const disposeResources = () => {
      const res = resourcesRef.current;
      if (!res) return;
      resourcesRef.current = null;
      scene.remove(res.boardGroup);
      scene.environment = null;
      try {
        for (const g of res.groups) {
          g.mesh.dispose();
          g.hitArea.dispose();
          g.outline.dispose();
          g.geometry.dispose();
        }
        res.keycapMaterial.dispose();
        const atlasImage = res.atlasTexture.image;
        res.atlasTexture.dispose();
        if (atlasImage instanceof HTMLCanvasElement) {
          atlasImage.width = 0;
          atlasImage.height = 0;
        }
        res.outlineMaterial.dispose();
        res.chassis.dispose();
        res.pillars.dispose();
        res.environment.dispose();
        keyLight.shadow.dispose();
      } catch {
        /* 上下文已丢失，dispose 可能抛错，忽略 */
      }
      keyLight.shadow.map = null;
      keyLight.shadow.mapPass = null;
    };

    /** 构建几何 + 图集 + 材质 + 行型网格 + 外壳/键位格/轴柱/标记（首次挂载与上下文恢复共用）。 */
    const buildResources = () => {
      const atlas = buildKeycapAtlas(keys, dpr, dataRef.current.holiday);
      const { material, setTextColors } = buildKeycapMaterial(atlas.texture);
      const outlineMaterial = new MeshBasicMaterial({
        color: readAccent(),
        side: BackSide,
        toneMapped: false,
        depthWrite: false,
      });

      const boardGroup = new Group();
      boardGroup.rotation.x = TYPING_ANGLE;

      // 键帽按「行型 + 真实宽度」分组 → 每组一个 InstancedMesh + 一个描边壳。
      // 宽度烤进几何，实例矩阵 X 恒为 1：宽键的锥度、圆角、倒角保持与 1U 同尺寸。
      const byRow = new Map<
        string,
        { rowType: RowType; shape: CapShape; widthU: number; depthU: number; indices: number[] }
      >();
      keys.forEach((k, i) => {
        const rt = rowTypeOf(k, rowCtx);
        const widthU = k.w - gapU;
        const depthU = k.h - gapU;
        const shape = capShape(k);
        const id = `${rt}|${shape}|${widthU.toFixed(3)}|${depthU.toFixed(3)}`;
        const entry = byRow.get(id);
        if (entry) entry.indices.push(i);
        else byRow.set(id, { rowType: rt, shape, widthU, depthU, indices: [i] });
      });
      const groups: KeyGroup[] = [];
      for (const { rowType, shape, widthU, depthU, indices } of byRow.values()) {
        const geometry = buildKeycapGeometry(ROW_PROFILES[rowType], widthU, depthU, shape);
        applyAtlasUvAttributes(geometry, indices.map((gi) => atlas.cells[gi]));
        const mesh = new InstancedMesh(geometry, material, indices.length);
        mesh.instanceMatrix.setUsage(DynamicDrawUsage);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.renderOrder = 0;
        boardGroup.add(mesh);

        const hitArea = new InstancedMesh(geometry, material, indices.length);
        indices.forEach((i, j) => {
          hitArea.setMatrixAt(j, _m.makeTranslation(keyCenterX[i], 0, keyCenterZ[i]));
        });

        const outline = new InstancedMesh(geometry, outlineMaterial, 1);
        outline.instanceMatrix.setUsage(DynamicDrawUsage);
        outline.renderOrder = 1;
        outline.frustumCulled = false;
        outline.visible = false;
        boardGroup.add(outline);

        groups.push({ rowType, indices, mesh, hitArea, outline, geometry });
      }

      const chassis = buildBoard(keys, boardW, boardH, themeRef.current);
      boardGroup.add(chassis.group);

      // 热度柱：每键一根方柱，按抬升动画刷新实例矩阵
      const pillarRes = buildPillarResources(n);
      boardGroup.add(pillarRes.mesh);

      const environment = buildKeyboardRoom();
      scene.add(boardGroup);
      scene.environment = environment;

      resourcesRef.current = {
        groups,
        keycapMaterial: material,
        setTextColors,
        atlasTexture: atlas.texture,
        setHoliday: atlas.setHoliday,
        outlineMaterial,
        boardGroup,
        chassis,
        pillars: pillarRes,
        environment,
      };
      keyPoseDirty = true;
      pillarPoseDirty = true;
      outlineDirty = true;
    };
    const disposeRenderer = () => {
      renderer.dispose();
      try {
        renderer.forceContextLoss();
      } catch {
        /* 已释放，忽略 */
      }
      canvas.width = 0;
      canvas.height = 0;
      canvas.remove();
      rendererRef.current = null;
    };
    try {
      buildResources();
    } catch {
      disposeRenderer();
      setGlStatus("failed");
      return;
    }

    // ---- 矩阵 / 描边 / 渲染 ---------------------------------------------------
    const writeKeyMatrices = (res: GLResources) => {
      for (const g of res.groups) {
        for (let j = 0; j < g.indices.length; j++) {
          const i = g.indices[j];
          _m.makeTranslation(keyCenterX[i], travel[i], keyCenterZ[i]);
          g.mesh.setMatrixAt(j, _m);
        }
        g.mesh.instanceMatrix.needsUpdate = true;
      }
    };

    const writePillarMatrices = (res: GLResources) => {
      const mix = plateMixRef.current;
      const { mesh } = res.pillars;
      mesh.visible = mix > 0.001;
      if (!mesh.visible) return;
      // 热度柱：每键一根，高度编码按压次数，从键帽顶面垂直升起
      _q.identity();
      for (let i = 0; i < n; i++) {
        const count = countOf(i);
        const h = riseRef.current[i] * mix;
        if (count <= 0 || h <= 0.0001) {
          _pos.set(0, 0, 0);
          _scale.set(0, 0, 0);
          _m.compose(_pos, _q, _scale);
          mesh.setMatrixAt(i, _m);
          continue;
        }
        _pos.set(keyCenterX[i], capTopY[i] + travel[i] - PILLAR_SINK, pillarZ[i]);
        _scale.set(1, h + PILLAR_SINK, 1);
        _m.compose(_pos, _q, _scale);
        mesh.setMatrixAt(i, _m);
      }
      mesh.instanceMatrix.needsUpdate = true;
    };

    const muted = new Color();
    const heatColor = (level: number) => {
      const theme = themeRef.current;
      if (filterLevel === null || level === filterLevel) return theme.intensity[level];
      return muted.copy(theme.caseColor).multiplyScalar(0.68);
    };
    const writeEmphasis = () => {
      const res = resourcesRef.current;
      if (!res) return;
      const pillars = res.pillars;
      for (let i = 0; i < n; i++) {
        pillars.mesh.setColorAt(i, heatColor(levelOf(i)));
      }
      if (pillars.mesh.instanceColor) pillars.mesh.instanceColor.needsUpdate = true;
    };

    const updateOutline = () => {
      const res = resourcesRef.current;
      if (!res) return;
      const idx = dragRef.pressed != null && !dragRef.moved ? dragRef.pressed : restingKey ?? selectedRef.current;
      _q.identity();
      for (const g of res.groups) {
        if (idx == null || !g.indices.includes(idx)) {
          g.outline.visible = false;
          continue;
        }
        g.outline.visible = true;
        _pos.set(keyCenterX[idx], travel[idx], keyCenterZ[idx]);
        // 只外扩 XZ、不抬高 Y：描边只在四周形成一圈，不从键帽顶上冒出来。
        // 外扩量按绝对 U 折算成缩放比，宽键的描边厚度才和 1U 一致。
        const ow = keyWidth[idx];
        const od = keyDepth[idx];
        _scale.set((ow + 2 * OUTLINE_PAD) / ow, 1, (od + 2 * OUTLINE_PAD) / od);
        _m.compose(_pos, _q, _scale);
        g.outline.setMatrixAt(0, _m);
        g.outline.instanceMatrix.needsUpdate = true;
      }
    };
    /** 渲染前校验上下文有效，丢失/无资源/渲染器失效则跳过，不抛错。 */
    const contextOk = (): boolean => {
      if (contextLost || !resourcesRef.current) return false;
      try {
        const gl = renderer.getContext();
        return !(gl && typeof gl.isContextLost === "function" && gl.isContextLost());
      } catch {
        return false;
      }
    };
    let paused = false;
    let warming = driven || active !== undefined;
    let warmFrame = 0;
    let resumeWarmup: (() => void) | undefined;
    const render = () => {
      if (warming || paused) return;
      const res = resourcesRef.current;
      if (!res || isWindowHidden() || !contextOk()) return;
      applyCamera();
      cameraChanged = false;
      if (pressDirty) {
        applyColors();
        pressDirty = false;
      }
      if (keyPoseDirty) {
        writeKeyMatrices(res);
        keyPoseDirty = false;
        renderer.shadowMap.needsUpdate = true;
      }
      if (pillarPoseDirty) {
        writePillarMatrices(res);
        pillarPoseDirty = false;
      }
      if (outlineDirty) {
        updateOutline();
        outlineDirty = false;
      }
      try {
        renderer.render(scene, camera);
      } catch {
        /* 上下文丢失瞬间抛错则跳过本帧 */
      }
    };

    // ---- 颜色 ------------------------------------------------------------------
    const applyColors = () => {
      const res = resourcesRef.current;
      if (!res) return;
      for (const g of res.groups) {
        for (let j = 0; j < g.indices.length; j++) {
          const i = g.indices[j];
          g.mesh.setColorAt(j, isHeld(i) ? res.outlineMaterial.color : heatColor(levelOf(i)));
        }
        g.mesh.instanceColor!.needsUpdate = true;
      }
      // r185 在阴影阶段写入下一帧的上传标记。连续两帧中后一帧只换色时，
      // 也走一次阴影阶段，避免实例色要等到下次拖动才上传。
      renderer.shadowMap.needsUpdate = true;
    };
    const applyTheme = () => {
      if (!resourcesRef.current) return;
      const res = resourcesRef.current;
      themeRef.current = readThemeColors(container);
      res.outlineMaterial.color.copy(readAccent());
      applyColors();
      res.setTextColors(themeRef.current.darkText, themeRef.current.lightText);
      res.chassis.recolor(themeRef.current);
      writeEmphasis();
      render();
    };

    // ---- 热度柱抬升目标 --------------------------------------------------------
    /** 每键柱高：√(计数/max) 归一化，用 max（不用 p95）保留完整排序。
     *  高度编码关闭时全部归零、柱子隐藏。 */
    const computeTargetRise = (): Float32Array => {
      const arr = new Float32Array(n);
      plateMixRef.target = heightModeRef.current ? 1 : 0;
      if (!heightModeRef.current) return arr;
      let maxCount = 0;
      for (let i = 0; i < n; i++) {
        const c = countOf(i);
        if (c > maxCount) maxCount = c;
      }
      if (maxCount <= 0) return arr;
      for (let i = 0; i < n; i++) {
        const c = countOf(i);
        if (c <= 0) continue;
        arr[i] = Math.sqrt(c / maxCount) * PILLAR_MAX_RISE;
      }
      return arr;
    };

    // ---- 过渡动画（数值牌 + 相机共用一条 rAF 循环） ----------------------------
    const stopAnim = () => {
      if (animRef.current != null) {
        cancelAnimationFrame(animRef.current);
        animRef.current = null;
      }
    };
    const finishTransition = () => {
      riseRef.current.set(riseRef.target);
      plateMixRef.current = plateMixRef.target;
      pillarPoseDirty = true;
      if (camTargetRef.current) {
        camRef.current = camTargetRef.current;
        camTargetRef.current = null;
        cameraChanged = true;
      }
    };
    const startAnim = (duration: number, ease: (t: number) => number = easeInOutCubic) => {
      stopAnim();
      if (isWindowHidden() || paused || warming) {
        finishTransition();
        return;
      }
      if (!driven && reducedMotion.matches) {
        finishTransition();
        render();
        return;
      }
      const startRise = Float32Array.from(riseRef.current);
      const targetRise = riseRef.target;
      const startMix = plateMixRef.current;
      const targetMix = plateMixRef.target;
      const startCam = { ...camRef.current };
      const animatePillars = startMix !== targetMix || startRise.some((height, i) => height !== targetRise[i]);
      const t0 = performance.now();
      const step = (now: number) => {
        const t = (now - t0) / duration;
        if (t >= 1) {
          animRef.current = null;
          // 纯相机过渡不修改柱高，也无需重算阴影。
          if (animatePillars) finishTransition();
          if (camTargetRef.current) {
            camRef.current = camTargetRef.current;
            camTargetRef.current = null;
          }
          render();
          return;
        }
        const e = ease(t);
        if (animatePillars) {
          const cur = riseRef.current;
          for (let i = 0; i < n; i++) {
            cur[i] = startRise[i] + (targetRise[i] - startRise[i]) * e;
          }
          plateMixRef.current = startMix + (targetMix - startMix) * e;
          pillarPoseDirty = true;
        }
        // 相机目标每帧实时读取：用户拖拽/缩放会把它清空，此时立即放开相机
        const targetCam = camTargetRef.current;
        if (targetCam) {
          camRef.current.distanceScale = startCam.distanceScale + (targetCam.distanceScale - startCam.distanceScale) * e;
          camRef.current.yaw = startCam.yaw + (targetCam.yaw - startCam.yaw) * e;
          camRef.current.tilt = startCam.tilt + (targetCam.tilt - startCam.tilt) * e;
        }
        animRef.current = requestAnimationFrame(step);
        render();
      };
      animRef.current = requestAnimationFrame(step);
    };

    const playEntrance = () => {
      if (driver) return render();
      riseRef.current.fill(0);
      plateMixRef.current = 0;
      pillarPoseDirty = true;
      // 收小进场转角，避免较宽配列在自动取景时突然缩小。
      camRef.current = { distanceScale: 1.035, yaw: (3.5 * Math.PI) / 180, tilt: (49 * Math.PI) / 180 };
      camTargetRef.current = { distanceScale: 1, yaw: 0, tilt: TILT_DEFAULT };
      if (!reducedMotion.matches) render();
      startAnim(670, easeOutCubic);
    };

    // ---- 悬浮 / 拾取 -----------------------------------------------------------
    const pickKey = (clientX: number, clientY: number): number | null => {
      if (!contextOk()) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      if (cameraChanged) {
        applyCamera();
        camera.updateMatrixWorld();
      }
      ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const res = resourcesRef.current;
      if (!res) return null;
      let best: { id: number; distance: number } | null = null;
      for (const g of res.groups) {
        g.hitArea.matrixWorld.copy(g.mesh.matrixWorld);
        const hits = raycaster.intersectObject(g.hitArea, false);
        for (const h of hits) {
          if (h.instanceId == null) continue;
          if (!best || h.distance < best.distance) {
            best = { id: g.indices[h.instanceId], distance: h.distance };
          }
        }
      }
      return best ? best.id : null;
    };
    const cancelHoverTimer = () => {
      if (hoverTimer != null) window.clearTimeout(hoverTimer);
      hoverTimer = null;
    };
    const setHover = (idx: number | null) => {
      if (hoverRef.current === idx) return;
      hoverRef.current = idx;
      cancelHoverTimer();
      previewRef.current?.(idx === null ? null : keys[idx].code ?? null);
      // 计数和排行即时跟随。手指或光标从一排键上扫过时，只抬起最终停留的键。
      if (restingKey != null) {
        restingKey = null;
        outlineDirty = true;
      }
      if (idx == null) return;
      hoverTimer = window.setTimeout(() => {
        hoverTimer = null;
        restingKey = idx;
        outlineDirty = true;
        scheduleInputFrame();
      }, HOVER_SETTLE_MS);
    };
    let lastTooltip: { index: number; anchor: KeyCountAnchor } | null = null;
    const updateTooltip = (idx: number | null, x = 0, y = 0) => {
      if (idx == null) {
        if (lastTooltip) {
          lastTooltip = null;
          tooltipRef.current?.(null);
        }
        return;
      }
      const count = countOf(idx);
      const prev = lastTooltip?.index === idx ? lastTooltip.anchor : null;
      if (prev?.count === count && prev.x === x && prev.y === y) return;
      const code = keys[idx].code;
      const anchor = { label: prev?.label ?? (!driven && code ? inputKeyLabel(code) : displayLabel(keys[idx])), count, x, y, offset: 27 };
      lastTooltip = { index: idx, anchor };
      tooltipRef.current?.(anchor);
    };
    const clearHover = () => {
      pendingHover = null;
      setHover(null);
      updateTooltip(null);
    };
    const cancelInputFrame = () => {
      if (inputFrame !== null) cancelAnimationFrame(inputFrame);
      inputFrame = null;
      pendingHover = null;
    };
    // 用独立的短过渡驱动键程。按下时记录原键，回弹或邻键遮挡都不改变点击目标。
    let lastTravelTime = 0;
    const scheduleInputFrame = () => {
      if (inputFrame !== null || isWindowHidden() || paused || contextLost) return;
      inputFrame = requestAnimationFrame((now) => {
        inputFrame = null;
        const point = pendingHover;
        pendingHover = null;
        if (point && dragRef.pointerId === null) {
          const idx = pickKey(point.x, point.y);
          setHover(idx);
          updateTooltip(idx, point.x, point.y);
        }
        const dt = lastTravelTime ? now - lastTravelTime : 16;
        const blend = reducedMotion.matches ? 1 : 1 - Math.exp(-dt / 38);
        let moving = false;
        const focus = restingKey ?? selectedRef.current;
        for (let i = 0; i < n; i++) {
          const pressed = isHeld(i) || (i === dragRef.pressed && !dragRef.moved);
          const target = reducedMotion.matches ? 0 : pressed ? -PRESS_DEPTH : i === focus ? HOVER_LIFT : 0;
          const delta = target - travel[i];
          if (Math.abs(delta) < 1e-6) continue;
          const settled = pressed || blend === 1 || Math.abs(delta) < 0.003;
          travel[i] = settled ? target : travel[i] + delta * blend;
          if (!settled) moving = true;
          keyPoseDirty = pillarPoseDirty = outlineDirty = true;
        }
        lastTravelTime = moving ? now : 0;
        if (animRef.current === null && (cameraChanged || keyPoseDirty || pressDirty || outlineDirty)) render();
        if (moving) scheduleInputFrame();
      });
    };

    // ---- 指针 / 滚轮 -----------------------------------------------------------
    const onPointerDown = (e: PointerEvent) => {
      if (dragRef.pointerId !== null) return;
      pendingHover = null;
      dragRef.pointerId = e.pointerId;
      dragRef.pressed = e.button === 0 ? pickKey(e.clientX, e.clientY) : null;
      outlineDirty = true;
      scheduleInputFrame();
      dragRef.moved = false;
      dragRef.startX = e.clientX;
      dragRef.startY = e.clientY;
      dragRef.lastX = e.clientX;
      dragRef.lastY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (dragRef.pointerId !== null) {
        if (dragRef.pointerId !== e.pointerId) return;
        const dx = e.clientX - dragRef.lastX;
        const dy = e.clientY - dragRef.lastY;
        dragRef.lastX = e.clientX;
        dragRef.lastY = e.clientY;
        if (!dragRef.moved && Math.hypot(e.clientX - dragRef.startX, e.clientY - dragRef.startY) > DRAG_THRESHOLD_PX) {
          dragRef.moved = true;
          outlineDirty = true;
          clearHover();
        }
        if (dragRef.moved) {
          camTargetRef.current = null; // 用户接管视角，取消未完成的过渡动画目标
          const { invertDragX: ix, invertDragY: iy } = dragInvertRef.current;
          // 默认（false）= 反转；true = 原始方向
          const signX = iy ? 1 : -1;
          const signY = ix ? 1 : -1;
          camRef.current.yaw = Math.max(-YAW_MAX, Math.min(YAW_MAX, camRef.current.yaw + dx * signX * ROTATE_YAW_PER_PX));
          camRef.current.tilt = Math.max(TILT_MIN, Math.min(TILT_MAX, camRef.current.tilt + dy * signY * ROTATE_TILT_PER_PX));
          cameraChanged = true;
          scheduleInputFrame();
        }
      } else {
        pendingHover = { x: e.clientX, y: e.clientY };
        scheduleInputFrame();
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      if (dragRef.pointerId !== e.pointerId) return;
      dragRef.pointerId = null;
      const onKeyClick = onKeyClickRef.current;
      const idx = dragRef.pressed;
      if (!dragRef.moved && idx != null) onKeyClick?.(keys[idx]);
      dragRef.pressed = null;
      outlineDirty = true;
      dragRef.moved = false;
      scheduleInputFrame();
    };
    const onPointerCancel = (e: PointerEvent) => {
      if (dragRef.pointerId !== e.pointerId) return;
      dragRef.pointerId = null;
      dragRef.pressed = null;
      dragRef.moved = false;
      outlineDirty = true;
      clearHover();
      scheduleInputFrame();
    };
    const onPointerLeave = () => {
      clearHover();
      scheduleInputFrame();
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      clearHover();
      camTargetRef.current = null; // 缩放即接管视角，取消未完成的过渡动画目标
      const factor = Math.exp(e.deltaY * ZOOM_PER_PX);
      const next = Math.max(RADIUS_MIN_FACTOR, Math.min(RADIUS_MAX_FACTOR, camRef.current.distanceScale * factor));
      camRef.current.distanceScale = next;
      cameraChanged = true;
      scheduleInputFrame();
    };

    // ---- 上下文丢失 / 恢复 -----------------------------------------------------
    const onContextLost = (e: Event) => {
      e.preventDefault(); // 不调用则上下文永久丢失、无法恢复
      if (gaveUp) return;
      contextLost = true;
      cancelAnimationFrame(warmFrame);
      resumeWarmup = undefined;
      warming = false;
      stopAnim(); // 立即停渲染循环，不再调用任何 GL 方法
      cancelInputFrame();
      dragRef.pointerId = null;
      dragRef.pressed = null;
      travel.fill(0);
      clearHover();
      disposeResources();
      const now = performance.now();
      lossTimes = lossTimes.filter((t) => now - t < LOSS_WINDOW_MS);
      lossTimes.push(now);
      if (lossTimes.length > MAX_LOSSES) {
        gaveUp = true;
        setGlStatus("dead"); // 反复丢失：停止重试，显示持久提示
      } else {
        setGlStatus("lost");
      }
    };
    const onContextRestored = () => {
      if (gaveUp) return; // 已放弃，不再重建
      try {
        buildResources();
        contextLost = false;
        if (!driver) finishTransition();
        applyTheme();
        scheduleInputFrame();
        setGlStatus("ok");
      } catch {
        gaveUp = true;
        setGlStatus("dead"); // 重建失败：停止重试，显示持久提示
      }
    };

    if (!driven) {
      canvas.addEventListener("pointerdown", onPointerDown);
      canvas.addEventListener("pointerup", onPointerUp);
      canvas.addEventListener("pointercancel", onPointerCancel);
      canvas.addEventListener("lostpointercapture", onPointerCancel);
      canvas.addEventListener("wheel", onWheel, { passive: false });
    }
    // 悬停提示两种模式都保留
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerleave", onPointerLeave);
    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("webglcontextrestored", onContextRestored);

    // ---- 尺寸 / 可见性 ---------------------------------------------------------
    let width = container.clientWidth || 1;
    let height = container.clientHeight || 1;
    const resize = () => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w === 0 || h === 0 || (w === width && h === height)) return;
      width = w;
      height = h;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      render();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(container);
    const stopWatchingVisibility = onWindowVisibilityChange(() => {
      if (isWindowHidden()) {
        stopAnim();
        cancelInputFrame();
        clearHover();
        if (!driven) finishTransition();
      } else if (warming && !paused) {
        resumeWarmup?.();
      } else {
        render();
        scheduleInputFrame();
      }
    });

    // ---- 控制器（供其它 effect 调用） -----------------------------------------
    let appliedData = dataRef.current;
    const controller: Keyboard3DController = {
      updatePress() {
        pressDirty = true;
        scheduleInputFrame();
      },
      setActive(next) {
        if (paused === !next) return;
        paused = !next;
        container.toggleAttribute("data-paused", paused);
        if (paused) {
          if (animRef.current !== null) {
            stopAnim();
            finishTransition();
          }
          cancelInputFrame();
          dragRef.pointerId = null;
          dragRef.pressed = null;
          clearHover();
          return;
        }
        if (warming) resumeWarmup?.();
        else if (!contextLost) playEntrance();
        scheduleInputFrame();
      },
      updateData() {
        if (appliedData === dataRef.current) return;
        if (appliedData.holiday !== dataRef.current.holiday) {
          resourcesRef.current?.setHoliday(dataRef.current.holiday);
        }
        appliedData = dataRef.current;
        riseRef.target = computeTargetRise();
        applyColors();
        writeEmphasis();
        if (lastTooltip) {
          updateTooltip(lastTooltip.index, lastTooltip.anchor.x, lastTooltip.anchor.y);
        }
        pillarPoseDirty = true;
        if (driver) {
          riseRef.current.set(riseRef.target);
          applyScrollProgress(driver.progress);
        } else if (!heightModeRef.current) {
          // 高度编码关闭：牌子不可见，直接同步（避免无谓动画）
          riseRef.current.set(riseRef.target);
          plateMixRef.current = plateMixRef.target;
          render();
        } else {
          // 高度编码开启：数据变化时平滑过渡到新抬升
          startAnim(TRANSITION_MS);
        }
      },
      applyTheme,
      setHeightMode() {
        riseRef.target = computeTargetRise();
        writeEmphasis();
        startAnim(TRANSITION_MS);
      },
      setSelected(index: number | null) {
        if (selectedRef.current === index) return;
        selectedRef.current = index;
        outlineDirty = true;
        scheduleInputFrame();
      },
      setHeatLevel(level) {
        if (level === filterLevel) return;
        filterLevel = level;
        applyColors();
        writeEmphasis();
        render();
      },
      resetView() {
        camTargetRef.current = { distanceScale: 1, yaw: 0, tilt: TILT_DEFAULT };
        startAnim(TRANSITION_MS);
      },
    };
    ctrlRef.current = controller;

    // ---- 初始状态 --------------------------------------------------------------
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    riseRef.target = computeTargetRise();
    writeEmphasis();
    applyColors();
    resourcesRef.current!.setTextColors(themeRef.current.darkText, themeRef.current.lightText);
    if (driver || active !== undefined) {
      if (driver) {
        riseRef.current.set(riseRef.target);
        driver.apply = applyScrollProgress;
        applyScrollProgress(driver.progress);
      }
      // 分帧编译、上传键帽图集和首绘。自行轮询扩展而非 compileAsync，关闭年报时
      // 可以同步取消，避免 Three 在材质销毁后继续查询 program。
      const gl = renderer.getContext();
      const parallel = gl.getExtension("KHR_parallel_shader_compile");
      const firstDraw = () => {
        warming = false;
        playEntrance();
        setGlStatus("ok");
      };
      const scheduleWarmup = (step: () => void) => {
        resumeWarmup = undefined;
        warmFrame = requestAnimationFrame(() => {
          if (!contextOk()) return;
          if (paused || isWindowHidden()) {
            resumeWarmup = () => scheduleWarmup(step);
            return;
          }
          try {
            step();
          } catch {
            // 预热仅是优化，驱动不支持时交给正常首绘流程。
            firstDraw();
          }
        });
      };
      const drawWhenReady = () => {
        if (parallel && renderer.info.programs?.some(({ program }) =>
          !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR))) {
          scheduleWarmup(drawWhenReady);
          return;
        }
        firstDraw();
      };
      controller.setSelected(previewIndex ?? selectedIndex ?? null);
      controller.setHeatLevel(heatLevel ?? null);
      scheduleWarmup(() => {
        renderer.compile(scene, camera);
        scheduleWarmup(() => {
          renderer.initTexture(resourcesRef.current!.atlasTexture);
          scheduleWarmup(drawWhenReady);
        });
      });
    } else {
      playEntrance();
    }

    // ---- 清理（同步，与初始化严格配对） ----------------------------------------
    return () => {
      ctrlRef.current = null;
      if (driver) driver.apply = undefined;
      cancelAnimationFrame(warmFrame);
      stopAnim(); // 取消未完成的 rAF
      cancelInputFrame();
      cancelHoverTimer();
      updateTooltip(null);
      stopWatchingVisibility();
      ro.disconnect();
      if (!driven) {
        canvas.removeEventListener("pointerdown", onPointerDown);
        canvas.removeEventListener("pointerup", onPointerUp);
        canvas.removeEventListener("pointercancel", onPointerCancel);
        canvas.removeEventListener("lostpointercapture", onPointerCancel);
        canvas.removeEventListener("wheel", onWheel);
      }
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      disposeResources(); // geometry/material/texture 全 dispose + 网格从场景移除
      disposeRenderer();
    };
  }

  // 数据变化 → 重算颜色 / 数值牌
  useEffect(() => {
    ctrlRef.current?.updateData();
  }, [data]);

  // 主题变化 → 重读 token
  useEffect(() => {
    return observeTheme(() => ctrlRef.current?.applyTheme());
  }, []);

  // 高度编码开关（跳过挂载首跑；挂载时初始轴柱已在 setup 里算好）
  const prevHeightModeRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (prevHeightModeRef.current === null) {
      prevHeightModeRef.current = heightMode;
      return;
    }
    if (prevHeightModeRef.current === heightMode) return;
    prevHeightModeRef.current = heightMode;
    try {
      localStorage.setItem("kb3d_height", heightMode ? "1" : "0");
    } catch {
      /* 隐私模式等场景忽略 */
    }
    ctrlRef.current?.setHeightMode();
  }, [heightMode]);

  // 选中态变化 → 刷新描边
  useEffect(() => {
    ctrlRef.current?.setSelected(previewIndex ?? selectedIndex ?? null);
  }, [selectedIndex, previewIndex]);

  useEffect(() => {
    ctrlRef.current?.setHeatLevel(heatLevel ?? null);
  }, [heatLevel]);

  const controls = (
    <div className="kb3d-controls" role="group" aria-label={tr("三维键盘设置")}>
      <button type="button" className="kb3d-btn" onClick={() => ctrlRef.current?.resetView()} title={tr("回到默认视角")}>
        <RotateCcw size={14} />{tr("重置视角")}
      </button>
      <button
        type="button"
        className={`kb3d-btn${heightMode ? " is-on" : ""}`}
        aria-pressed={heightMode}
        onClick={() => setHeightMode((v) => !v)}
        title={tr("按敲击次数展示高低不同的立柱")}
      >
        <ChartNoAxesColumn size={14} />{tr("热度柱")}
      </button>
      {heightMode && heightLegend && (
        <span className="kb3d-height-legend">
          {tr("最高")} <span className="kb3d-legend-key">{heightLegend.name}</span>
          <span className="kb3d-legend-num">{heightLegend.count.toLocaleString(getLocale())} {tr("次")}</span>
        </span>
      )}
    </div>
  );

  return (
    <div
      className="kb3d"
      ref={containerRef}
      style={{ aspectRatio: `${maxX} / ${maxY * CONTAINER_HEIGHT_BOOST}` }}
    >
      {glStatus === "warming" ? (
        <div className="kb-hero-placeholder" role="status">{tr("正在加载 3D 键盘…")}</div>
      ) : glStatus !== "ok" && (
        <div className="kb3d-fallback">
          {glStatus === "failed"
            ? tr("此环境不支持 WebGL，无法渲染 3D 键盘")
            : glStatus === "lost"
              ? tr("渲染上下文丢失，正在恢复…")
              : tr("渲染上下文反复丢失，已停止重试，请刷新页面")}
        </div>
      )}
      {!scroll && glStatus === "ok" && (controlsHost ? createPortal(controls, controlsHost) : controls)}
      <HoverTooltip tooltipRef={tooltipRef} />
    </div>
  );
}
