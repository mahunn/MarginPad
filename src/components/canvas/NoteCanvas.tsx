import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpToLine,
  Calculator,
  CopyPlus,
  FileCode2,
  LineChart,
  Maximize2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  db,
  type AssetBlob,
  type CanvasBlock,
  type GhostAnnotation,
  type Note,
  type SemanticInkColor,
  type ShapeKind,
  type Stroke,
  type ToolType,
} from '../../db/schema';
import { incrementPatternResolved, uid, updateNote } from '../../db/repositories';
import {
  computePointsBBox,
  drawAnnotationUnderlines,
  drawLaserTrails,
  drawPaperBackground,
  drawSingleStroke,
  type LaserTrail,
  NOTEBOOK_PAGE_WIDTH,
  PDF_SLICE_HEIGHT,
} from '../../engine/inkRenderer';
import {
  detectQuickShape,
  doesEraserHitStroke,
  isPointInPolygon,
  splitStrokeByEraser,
} from '../../engine/quickShapes';
import { PAPER_THEMES, SEMANTIC_INK_HEX } from '../../theme/paperThemes';
import { BlocksLayer } from './BlocksLayer';
import { GhostOverlayLayer } from './GhostOverlayLayer';

interface NoteCanvasProps {
  note: Note;
  strokes: Stroke[];
  blocks: CanvasBlock[];
  assets: AssetBlob[];
  annotations: GhostAnnotation[];
  activeTool: ToolType;
  activeShapeKind: ShapeKind;
  activeColor: SemanticInkColor;
  strokeWidth: number;
  penOnlyMode: boolean;
  holdToShapeEnabled: boolean;
  precisionEraser: boolean;
  onAutoEnablePenOnly: () => void;
  zoom: number;
  onChangeZoom: (z: number) => void;
  onStrokeCommitted: (stroke: Stroke) => void;
  onStrokesDeleted: (deleted: Stroke[]) => void;
  onStrokesMoved: (strokeIds: string[], dx: number, dy: number) => void;
  onStrokesReplaced: (before: Stroke[], after: Stroke[]) => void;
  onPointerActivityChange: (isPenDown: boolean) => void;
  onCheckSelectionWithMentor: (selectedStrokeIds: string[]) => void;
  onSolveSelectionWithCAS: (
    selectedStrokeIds: string[],
    bbox: [number, number, number, number]
  ) => void;
  onConvertSelectionToLatex: (
    selectedStrokeIds: string[],
    bbox: [number, number, number, number]
  ) => void;
  onPlotSelectionGraph: (
    selectedStrokeIds: string[],
    bbox: [number, number, number, number]
  ) => void;
  onCheckPracticeCard: (block: CanvasBlock) => void;
  onSpawnGraphFromLatex: (latex: string, x: number, y: number) => void;
  onPracticeSimilar: (categorySlug: string, anchorY: number) => void;
}

export const NoteCanvas: React.FC<NoteCanvasProps> = ({
  note,
  strokes,
  blocks,
  assets,
  annotations,
  activeTool,
  activeShapeKind,
  activeColor,
  strokeWidth,
  penOnlyMode,
  holdToShapeEnabled,
  precisionEraser,
  onAutoEnablePenOnly,
  zoom,
  onChangeZoom,
  onStrokeCommitted,
  onStrokesDeleted,
  onStrokesMoved,
  onStrokesReplaced,
  onPointerActivityChange,
  onCheckSelectionWithMentor,
  onSolveSelectionWithCAS,
  onConvertSelectionToLatex,
  onPlotSelectionGraph,
  onCheckPracticeCard,
  onSpawnGraphFromLatex,
  onPracticeSimilar,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 24 });
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({
    w: 1200,
    h: 800,
  });

  const activePointerIdRef = useRef<number | null>(null);
  const activePointerTypeRef = useRef<string | null>(null);

  const activePointsRef = useRef<[number, number, number][]>([]);
  const snappedShapeRef = useRef<{
    kind: ShapeKind;
    points: [number, number, number][];
  } | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const holdAnchorRef = useRef<[number, number] | null>(null);
  const drawingModeRef = useRef<
    | 'none'
    | 'ink'
    | 'laser'
    | 'eraser'
    | 'lasso'
    | 'pan'
    | 'drag-selection'
    | 'scale-selection'
  >('none');

  // Ephemeral Laser Pointer trails
  const laserTrailsRef = useRef<LaserTrail[]>([]);
  const activeLaserIdRef = useRef<string | null>(null);

  const eraseCursorRef = useRef<[number, number] | null>(null);
  const erasedIdsInGestureRef = useRef<Set<string>>(new Set());
  const erasedStrokesInGestureRef = useRef<Stroke[]>([]);
  const splitAddedInGestureRef = useRef<Stroke[]>([]);

  const [lassoPoly, setLassoPoly] = useState<[number, number][]>([]);
  const [selectedStrokeIds, setSelectedStrokeIds] = useState<string[]>([]);
  const dragSelectionRef = useRef<{
    startWorldX: number;
    startWorldY: number;
    dx: number;
    dy: number;
  } | null>(null);
  const scaleSelectionRef = useRef<{
    originX: number;
    originY: number;
    baseW: number;
    baseH: number;
    scaleX: number;
    scaleY: number;
  } | null>(null);

  const touchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStateRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
    startPanX: number;
    startPanY: number;
    startZoom: number;
  } | null>(null);

  const panStartRef = useRef<{
    clientX: number;
    clientY: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);

  const sPenBarrelLatchUntilRef = useRef<number>(0);
  const [, forceRenderTick] = useState(0);

  // Laser decay animation loop
  useEffect(() => {
    if (laserTrailsRef.current.length === 0) return;
    let rafId = 0;
    const tick = () => {
      const now = Date.now();
      laserTrailsRef.current = laserTrailsRef.current.filter(
        (t) => now - t.lastUpdatedAt < 1050
      );
      forceRenderTick((n) => n + 1);
      if (laserTrailsRef.current.length > 0) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let isInitial = true;
    const updateRect = () => {
      const rect = el.getBoundingClientRect();
      setViewportSize({ w: rect.width, h: rect.height });
      if (note.layoutMode === 'vertical' && isInitial) {
        const centeredX = Math.max(
          16,
          Math.round((rect.width - NOTEBOOK_PAGE_WIDTH * zoom) / 2)
        );
        setPan((prev) => ({ x: centeredX, y: prev.y }));
      }
      isInitial = false;
    };
    updateRect();
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      setViewportSize({ w: rect.width, h: rect.height });
      if (note.layoutMode === 'vertical' && NOTEBOOK_PAGE_WIDTH * zoom <= rect.width - 24) {
        const centeredX = Math.round((rect.width - NOTEBOOK_PAGE_WIDTH * zoom) / 2);
        setPan((prev) => ({ x: centeredX, y: prev.y }));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [note.id, note.layoutMode]);

  useEffect(() => {
    if (
      note.layoutMode === 'vertical' &&
      viewportSize.w > 0 &&
      NOTEBOOK_PAGE_WIDTH * zoom <= viewportSize.w - 24 &&
      !pinchStateRef.current
    ) {
      const centeredX = Math.round((viewportSize.w - NOTEBOOK_PAGE_WIDTH * zoom) / 2);
      setPan((prev) => (prev.x === centeredX ? prev : { x: centeredX, y: prev.y }));
    }
  }, [note.layoutMode, viewportSize.w, zoom]);

  useEffect(() => {
    setSelectedStrokeIds([]);
    setLassoPoly([]);
  }, [note.id, activeTool]);

  const prevColorRef = useRef(activeColor);
  const prevWidthRef = useRef(strokeWidth);
  useEffect(() => {
    const colorChanged = prevColorRef.current !== activeColor;
    const widthChanged = prevWidthRef.current !== strokeWidth;
    prevColorRef.current = activeColor;
    prevWidthRef.current = strokeWidth;

    if ((!colorChanged && !widthChanged) || selectedStrokeIds.length === 0) return;

    const selSet = new Set(selectedStrokeIds);
    const before = strokes.filter((s) => selSet.has(s.id));
    if (before.length === 0) return;

    const after: Stroke[] = before.map((s) => ({
      ...s,
      semanticColor: colorChanged ? activeColor : s.semanticColor,
      width: widthChanged ? strokeWidth : s.width,
    }));

    db.strokes.bulkPut(after).then(() => {
      onStrokesReplaced(before, after);
    });
  }, [activeColor, onStrokesReplaced, selectedStrokeIds, strokeWidth, strokes]);

  useEffect(() => {
    if (selectedStrokeIds.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        const set = new Set(selectedStrokeIds);
        const removed = strokes.filter((s) => set.has(s.id));
        db.strokes.bulkDelete(selectedStrokeIds).then(() => {
          onStrokesDeleted(removed);
          setSelectedStrokeIds([]);
        });
      } else if (e.key === 'Escape') {
        setSelectedStrokeIds([]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onStrokesDeleted, selectedStrokeIds, strokes]);

  useEffect(() => {
    const onSPenHardware = (e: Event) => {
      const detail = (e as CustomEvent<{ detected?: boolean; barrel?: boolean }>).detail;
      if (detail?.detected && !penOnlyMode) {
        onAutoEnablePenOnly();
      }
    };
    window.addEventListener('spen-hardware-state', onSPenHardware);
    return () => window.removeEventListener('spen-hardware-state', onSPenHardware);
  }, [onAutoEnablePenOnly, penOnlyMode]);

  const isSPenBarrelEraser = useCallback(
    (e: React.PointerEvent<HTMLDivElement> | PointerEvent): boolean => {
      const win = window as any;
      if (win.__sPenBarrelActive === true) return true;
      if (win.MarginPadAndroid?.isSPenButtonDown?.() === true) return true;

      const btn = e.button ?? 0;
      const btns = e.buttons ?? 0;

      // 1. Exact Samsung Galaxy Tab S Pen side-button signature in Chrome on Android:
      // Holding the S Pen side button emits pen events with buttons===1 and pressure===0
      if (e.pointerType === 'pen' && btns === 1 && e.pressure === 0) {
        sPenBarrelLatchUntilRef.current = Date.now() + 450;
        return true;
      }

      // 2. Standard W3C barrel (2) / eraser (5 / 32) bitmasks
      if (btn === 2 || btn === 5 || (btns & 2) !== 0 || (btns & 32) !== 0 || (btns & 16) !== 0) {
        sPenBarrelLatchUntilRef.current = Date.now() + 450;
        return true;
      }

      // 3. Maintain smooth erasing across Chrome's brief pointercancel->contextmenu bridge frames
      if (e.pointerType === 'pen' && Date.now() < sPenBarrelLatchUntilRef.current) {
        return true;
      }

      return false;
    },
    []
  );

  const screenToWorld = useCallback(
    (clientX: number, clientY: number): [number, number] => {
      const rect = containerRef.current?.getBoundingClientRect();
      const sx = clientX - (rect?.left ?? 0);
      const sy = clientY - (rect?.top ?? 0);
      return [(sx - pan.x) / zoom, (sy - pan.y) / zoom];
    },
    [pan.x, pan.y, zoom]
  );

  // Render Canvas Frame
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(viewportSize.w * dpr));
    canvas.height = Math.max(1, Math.floor(viewportSize.h * dpr));

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.translate(pan.x, pan.y);
    ctx.scale(zoom, zoom);

    const viewBounds = {
      minX: -pan.x / zoom - 100,
      minY: -pan.y / zoom - 100,
      maxX: (viewportSize.w - pan.x) / zoom + 100,
      maxY: (viewportSize.h - pan.y) / zoom + 100,
    };

    drawPaperBackground(ctx, {
      theme: note.paperTheme,
      template: note.paperTemplate,
      layoutMode: note.layoutMode,
      pageHeight: note.pageHeight,
      viewBounds,
    });

    const dimmedIds = new Set<string>();
    for (const ann of annotations) {
      if (ann.status === 'active' && ann.revealState === 'ghost') {
        for (const sid of ann.targetStrokeIds) dimmedIds.add(sid);
      }
    }
    const selectedSet = new Set(selectedStrokeIds);
    const liveDrag = dragSelectionRef.current;
    const liveScale = scaleSelectionRef.current;

    for (const s of strokes) {
      if (erasedIdsInGestureRef.current.has(s.id)) continue;

      const isSelected = selectedSet.has(s.id);
      const ox = isSelected && liveDrag ? liveDrag.dx : 0;
      const oy = isSelected && liveDrag ? liveDrag.dy : 0;
      const scaleXf =
        isSelected && liveScale
          ? {
              originX: liveScale.originX,
              originY: liveScale.originY,
              scaleX: liveScale.scaleX,
              scaleY: liveScale.scaleY,
            }
          : undefined;

      if (
        !scaleXf &&
        (s.bbox[2] + ox < viewBounds.minX ||
          s.bbox[0] + ox > viewBounds.maxX ||
          s.bbox[3] + oy < viewBounds.minY ||
          s.bbox[1] + oy > viewBounds.maxY)
      ) {
        continue;
      }
      drawSingleStroke(ctx, s, note.paperTheme, {
        dimmed: dimmedIds.has(s.id),
        selected: isSelected,
        offsetX: ox,
        offsetY: oy,
        scaleTransform: scaleXf,
      });
    }

    // Active stroke in progress
    if (drawingModeRef.current === 'ink' && activePointsRef.current.length > 0) {
      if (snappedShapeRef.current) {
        drawSingleStroke(
          ctx,
          {
            tool: 'shape',
            shapeKind: snappedShapeRef.current.kind,
            semanticColor: activeColor,
            width: strokeWidth,
            opacity: 1,
            points: snappedShapeRef.current.points,
          },
          note.paperTheme
        );
      } else {
        drawSingleStroke(
          ctx,
          {
            tool:
              activeTool === 'highlighter'
                ? 'highlighter'
                : activeTool === 'shape'
                  ? 'shape'
                  : 'pen',
            shapeKind: activeTool === 'shape' ? activeShapeKind : undefined,
            semanticColor: activeColor,
            width: strokeWidth,
            opacity: 1,
            points: activePointsRef.current,
          },
          note.paperTheme
        );
      }
    }

    // Glowing Laser Pointer Trails
    if (laserTrailsRef.current.length > 0) {
      drawLaserTrails(ctx, laserTrailsRef.current, Date.now());
    }

    // Active Lasso loop preview
    if (lassoPoly.length > 1) {
      ctx.save();
      ctx.strokeStyle = '#818cf8';
      ctx.fillStyle = 'rgba(99, 102, 241, 0.08)';
      ctx.lineWidth = 1.6 / zoom;
      ctx.setLineDash([6 / zoom, 5 / zoom]);
      ctx.beginPath();
      ctx.moveTo(lassoPoly[0][0], lassoPoly[0][1]);
      for (let i = 1; i < lassoPoly.length; i++) {
        ctx.lineTo(lassoPoly[i][0], lassoPoly[i][1]);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    drawAnnotationUnderlines(ctx, annotations);

    if (drawingModeRef.current === 'eraser' && eraseCursorRef.current) {
      const [ex, ey] = eraseCursorRef.current;
      const r = (precisionEraser ? 8 : 14) / zoom;
      ctx.save();
      ctx.beginPath();
      ctx.arc(ex, ey, r, 0, Math.PI * 2);
      ctx.fillStyle = precisionEraser
        ? 'rgba(99, 102, 241, 0.16)'
        : 'rgba(244, 63, 94, 0.14)';
      ctx.strokeStyle = precisionEraser
        ? 'rgba(129, 140, 248, 0.9)'
        : 'rgba(251, 113, 133, 0.85)';
      ctx.lineWidth = 1.5 / zoom;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  });

  const eraseSweep = useCallback(
    async (wx: number, wy: number, prevWx: number, prevWy: number) => {
      const radius = (precisionEraser ? 7.5 : 13) / zoom;
      const newlyHit = strokes.filter(
        (s) =>
          !erasedIdsInGestureRef.current.has(s.id) &&
          doesEraserHitStroke(s, wx, wy, prevWx, prevWy, radius)
      );

      if (newlyHit.length === 0) return;

      const hitIds: string[] = [];
      const replacementSubStrokes: Stroke[] = [];

      for (const h of newlyHit) {
        erasedIdsInGestureRef.current.add(h.id);
        erasedStrokesInGestureRef.current.push(h);
        hitIds.push(h.id);

        if (precisionEraser) {
          const runs = splitStrokeByEraser(h, wx, wy, prevWx, prevWy, radius);
          if (runs && runs.length > 0) {
            for (const runPts of runs) {
              const subStroke: Stroke = {
                ...h,
                id: uid('stk'),
                points: runPts,
                bbox: computePointsBBox(runPts, h.width + 3),
                createdAt: h.createdAt,
              };
              replacementSubStrokes.push(subStroke);
              splitAddedInGestureRef.current.push(subStroke);
            }
          }
        }
      }

      forceRenderTick((n) => n + 1);
      await db.transaction('rw', db.strokes, async () => {
        await db.strokes.bulkDelete(hitIds);
        if (replacementSubStrokes.length > 0) {
          await db.strokes.bulkAdd(replacementSubStrokes);
        }
      });

      const hitSet = new Set(hitIds);
      for (const ann of annotations) {
        if (ann.status === 'active' && ann.targetStrokeIds.some((id) => hitSet.has(id))) {
          await db.ghostAnnotations.update(ann.id, { status: 'resolved' });
          await incrementPatternResolved(ann.categorySlug);
        }
      }
    },
    [annotations, precisionEraser, strokes, zoom]
  );

  const selectionBBox = React.useMemo((): [number, number, number, number] | null => {
    if (selectedStrokeIds.length === 0) return null;
    const set = new Set(selectedStrokeIds);
    const chosen = strokes.filter((s) => set.has(s.id));
    if (chosen.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const s of chosen) {
      minX = Math.min(minX, s.bbox[0]);
      minY = Math.min(minY, s.bbox[1]);
      maxX = Math.max(maxX, s.bbox[2]);
      maxY = Math.max(maxY, s.bbox[3]);
    }
    return [minX, minY, maxX, maxY];
  }, [selectedStrokeIds, strokes]);

  const clearHoldTimer = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    holdAnchorRef.current = null;
  };

  const handleStartScaleResize = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (!selectionBBox || !containerRef.current) return;
    containerRef.current.setPointerCapture(e.pointerId);
    activePointerIdRef.current = e.pointerId;
    activePointerTypeRef.current = e.pointerType;
    drawingModeRef.current = 'scale-selection';
    const [minX, minY, maxX, maxY] = selectionBBox;
    scaleSelectionRef.current = {
      originX: minX,
      originY: minY,
      baseW: Math.max(16, maxX - minX),
      baseH: Math.max(16, maxY - minY),
      scaleX: 1,
      scaleY: 1,
    };
  };

  const handlePointerDown = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch' && activePointerTypeRef.current === 'pen') {
      return;
    }

    if (e.pointerType === 'pen') {
      if (!penOnlyMode) {
        onAutoEnablePenOnly();
      }
      touchPointersRef.current.clear();
      pinchStateRef.current = null;
      panStartRef.current = null;
    }

    if (e.pointerType === 'touch') {
      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPointersRef.current.size === 2) {
        clearHoldTimer();
        drawingModeRef.current = 'none';
        activePointerIdRef.current = null;
        activePointerTypeRef.current = null;
        activePointsRef.current = [];
        const pts = Array.from(touchPointersRef.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        pinchStateRef.current = {
          dist: Math.max(20, dist),
          midX,
          midY,
          startPanX: pan.x,
          startPanY: pan.y,
          startZoom: zoom,
        };
        return;
      }

      if (penOnlyMode) {
        drawingModeRef.current = 'pan';
        activePointerIdRef.current = e.pointerId;
        activePointerTypeRef.current = 'touch';
        panStartRef.current = {
          clientX: e.clientX,
          clientY: e.clientY,
          origPanX: pan.x,
          origPanY: pan.y,
        };
        return;
      }
    }

    if (
      drawingModeRef.current !== 'none' &&
      activePointerIdRef.current !== null &&
      activePointerIdRef.current !== e.pointerId &&
      e.pointerType !== 'pen'
    ) {
      return;
    }

    if (e.button === 1 || activeTool === 'pan') {
      drawingModeRef.current = 'pan';
      activePointerIdRef.current = e.pointerId;
      activePointerTypeRef.current = e.pointerType;
      panStartRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        origPanX: pan.x,
        origPanY: pan.y,
      };
      return;
    }

    const [wx, wy] = screenToWorld(e.clientX, e.clientY);

    if (activeTool === 'text') {
      const now = Date.now();
      await db.blocks.add({
        id: uid('blk'),
        noteId: note.id,
        type: 'text',
        x: note.layoutMode === 'vertical' ? Math.max(36, Math.round(wx)) : Math.round(wx),
        y: note.layoutMode === 'vertical' ? Math.max(24, Math.round(wy)) : Math.round(wy),
        width: 360,
        height: 84,
        content: '',
        createdAt: now,
        updatedAt: now,
      });
      return;
    }

    activePointerIdRef.current = e.pointerId;
    activePointerTypeRef.current = e.pointerType;

    const isBarrelEraser = isSPenBarrelEraser(e);
    if (!isBarrelEraser && e.pointerType === 'pen' && e.pressure > 0) {
      // Genuine pressurized tip contact without side button clears any prior hover barrel latch
      sPenBarrelLatchUntilRef.current = 0;
    }
    if (isBarrelEraser) {
      window.dispatchEvent(
        new CustomEvent('spen-hardware-state', {
          detail: { detected: true, barrel: true },
        })
      );
    }
    if (activeTool === 'eraser' || isBarrelEraser) {
      e.currentTarget.setPointerCapture(e.pointerId);
      drawingModeRef.current = 'eraser';
      eraseCursorRef.current = [wx, wy];
      erasedIdsInGestureRef.current = new Set();
      erasedStrokesInGestureRef.current = [];
      splitAddedInGestureRef.current = [];
      onPointerActivityChange(true);
      forceRenderTick((n) => n + 1);
      await eraseSweep(wx, wy, wx, wy);
      return;
    }

    // Presentation Laser Pointer
    if (activeTool === 'laser') {
      e.currentTarget.setPointerCapture(e.pointerId);
      drawingModeRef.current = 'laser';
      const trailId = uid('lsr');
      activeLaserIdRef.current = trailId;
      laserTrailsRef.current.push({
        id: trailId,
        points: [[wx, wy]],
        lastUpdatedAt: Date.now(),
      });
      forceRenderTick((n) => n + 1);
      return;
    }

    if (activeTool === 'lasso') {
      e.currentTarget.setPointerCapture(e.pointerId);
      if (
        selectionBBox &&
        wx >= selectionBBox[0] - 10 &&
        wx <= selectionBBox[2] + 10 &&
        wy >= selectionBBox[1] - 10 &&
        wy <= selectionBBox[3] + 10
      ) {
        drawingModeRef.current = 'drag-selection';
        dragSelectionRef.current = {
          startWorldX: wx,
          startWorldY: wy,
          dx: 0,
          dy: 0,
        };
      } else {
        setSelectedStrokeIds([]);
        drawingModeRef.current = 'lasso';
        setLassoPoly([[wx, wy]]);
      }
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    onPointerActivityChange(true);
    drawingModeRef.current = 'ink';
    snappedShapeRef.current = null;
    const pressure = e.pointerType === 'pen' ? Math.max(0.15, e.pressure || 0.55) : 0.5;
    activePointsRef.current = [[wx, wy, pressure]];
    holdAnchorRef.current = [wx, wy];
    forceRenderTick((n) => n + 1);
  };

  const handlePointerMove = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch' && activePointerTypeRef.current === 'pen') {
      return;
    }

    if (e.pointerType === 'touch' && touchPointersRef.current.has(e.pointerId)) {
      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPointersRef.current.size === 2 && pinchStateRef.current) {
        const pts = Array.from(touchPointersRef.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const ratio = dist / pinchStateRef.current.dist;
        const nextZoom = Math.min(
          2.6,
          Math.max(0.45, +(pinchStateRef.current.startZoom * ratio).toFixed(3))
        );
        const actualRatio = nextZoom / pinchStateRef.current.startZoom;

        const rect = containerRef.current?.getBoundingClientRect();
        const startSx = pinchStateRef.current.midX - (rect?.left ?? 0);
        const startSy = pinchStateRef.current.midY - (rect?.top ?? 0);
        const curSx = midX - (rect?.left ?? 0);
        const curSy = midY - (rect?.top ?? 0);

        const nextPanX =
          curSx - (startSx - pinchStateRef.current.startPanX) * actualRatio;
        const nextPanY =
          curSy - (startSy - pinchStateRef.current.startPanY) * actualRatio;

        onChangeZoom(nextZoom);
        setPan({
          x: nextPanX,
          y: note.layoutMode === 'vertical' ? Math.min(100, nextPanY) : nextPanY,
        });
        return;
      }
    }

    if (
      activePointerIdRef.current !== null &&
      e.pointerId !== activePointerIdRef.current
    ) {
      return;
    }

    if (drawingModeRef.current === 'pan' && panStartRef.current) {
      const dx = e.clientX - panStartRef.current.clientX;
      const dy = e.clientY - panStartRef.current.clientY;
      const lockHorizontal =
        note.layoutMode === 'vertical' &&
        NOTEBOOK_PAGE_WIDTH * zoom <= viewportSize.w - 24;
      const rawPanY = panStartRef.current.origPanY + dy;
      setPan({
        x: lockHorizontal
          ? panStartRef.current.origPanX
          : panStartRef.current.origPanX + dx,
        y: note.layoutMode === 'vertical' ? Math.min(100, rawPanY) : rawPanY,
      });
      return;
    }

    const barrelHeld = isSPenBarrelEraser(e);

    // Crucial for Samsung S Pen in Chrome:
    // If the S Pen barrel button was pressed while hovering (before tip contact) or after a pointercancel,
    // drawingModeRef.current may still be 'none' during pointermove. Activate eraser immediately!
    if (barrelHeld && drawingModeRef.current !== 'eraser') {
      clearHoldTimer();
      activePointsRef.current = [];
      snappedShapeRef.current = null;
      activePointerIdRef.current = e.pointerId;
      activePointerTypeRef.current = e.pointerType;
      erasedIdsInGestureRef.current = new Set();
      erasedStrokesInGestureRef.current = [];
      splitAddedInGestureRef.current = [];
      drawingModeRef.current = 'eraser';
      window.dispatchEvent(
        new CustomEvent('spen-hardware-state', {
          detail: { detected: true, barrel: true },
        })
      );
    } else if (
      !barrelHeld &&
      drawingModeRef.current === 'eraser' &&
      activeTool !== 'eraser' &&
      (e.buttons ?? 0) === 0
    ) {
      // User released the S Pen barrel button while hovering
      drawingModeRef.current = 'none';
      eraseCursorRef.current = null;
      window.dispatchEvent(
        new CustomEvent('spen-hardware-state', {
          detail: { detected: true, barrel: false },
        })
      );
      const batchDeleted = erasedStrokesInGestureRef.current;
      const batchSplitAdded = splitAddedInGestureRef.current;
      erasedIdsInGestureRef.current = new Set();
      erasedStrokesInGestureRef.current = [];
      splitAddedInGestureRef.current = [];
      forceRenderTick((n) => n + 1);
      if (batchSplitAdded.length > 0) {
        onStrokesReplaced(batchDeleted, batchSplitAdded);
      } else if (batchDeleted.length > 0) {
        onStrokesDeleted(batchDeleted);
      }
      return;
    }

    if (drawingModeRef.current === 'none') return;

    const nativeEvt = e.nativeEvent as PointerEvent;
    const coalesced = nativeEvt.getCoalescedEvents?.() ?? [nativeEvt];

    if (drawingModeRef.current === 'laser') {
      const trail = laserTrailsRef.current.find(
        (t) => t.id === activeLaserIdRef.current
      );
      if (trail) {
        for (const ptEvt of coalesced) {
          const [wx, wy] = screenToWorld(ptEvt.clientX, ptEvt.clientY);
          trail.points.push([wx, wy]);
        }
        trail.lastUpdatedAt = Date.now();
        forceRenderTick((n) => n + 1);
      }
      return;
    }

    if (drawingModeRef.current === 'eraser') {
      for (const ptEvt of coalesced) {
        const [wx, wy] = screenToWorld(ptEvt.clientX, ptEvt.clientY);
        const [prevWx, prevWy] = eraseCursorRef.current ?? [wx, wy];
        eraseCursorRef.current = [wx, wy];
        await eraseSweep(wx, wy, prevWx, prevWy);
      }
      forceRenderTick((n) => n + 1);
      return;
    }

    if (drawingModeRef.current === 'lasso') {
      const [wx, wy] = screenToWorld(e.clientX, e.clientY);
      setLassoPoly((prev) => [...prev, [wx, wy]]);
      return;
    }

    if (drawingModeRef.current === 'drag-selection' && dragSelectionRef.current) {
      const [wx, wy] = screenToWorld(e.clientX, e.clientY);
      dragSelectionRef.current = {
        ...dragSelectionRef.current,
        dx: wx - dragSelectionRef.current.startWorldX,
        dy: wy - dragSelectionRef.current.startWorldY,
      };
      forceRenderTick((n) => n + 1);
      return;
    }

    if (drawingModeRef.current === 'scale-selection' && scaleSelectionRef.current) {
      const [wx, wy] = screenToWorld(e.clientX, e.clientY);
      const { originX, originY, baseW, baseH } = scaleSelectionRef.current;
      const newW = Math.max(20, wx - originX);
      const newH = Math.max(20, wy - originY);
      scaleSelectionRef.current = {
        ...scaleSelectionRef.current,
        scaleX: Math.min(3.5, Math.max(0.25, newW / baseW)),
        scaleY: Math.min(3.5, Math.max(0.25, newH / baseH)),
      };
      forceRenderTick((n) => n + 1);
      return;
    }

    if (drawingModeRef.current === 'ink') {
      if (snappedShapeRef.current) {
        const [wx, wy] = screenToWorld(e.clientX, e.clientY);
        if (snappedShapeRef.current.points.length === 2) {
          const startPt = snappedShapeRef.current.points[0];
          snappedShapeRef.current = {
            ...snappedShapeRef.current,
            points: [startPt, [wx, wy, 0.65]],
          };
          forceRenderTick((n) => n + 1);
        }
        return;
      }

      for (const ptEvt of coalesced) {
        const [wx, wy] = screenToWorld(ptEvt.clientX, ptEvt.clientY);
        const pr =
          ptEvt.pointerType === 'pen' ? Math.max(0.15, ptEvt.pressure || 0.55) : 0.5;
        activePointsRef.current.push([wx, wy, pr]);
      }

      if (holdToShapeEnabled && activeTool === 'pen') {
        const latestPt = activePointsRef.current[activePointsRef.current.length - 1];
        const anchor = holdAnchorRef.current;
        const distFromAnchor = anchor
          ? Math.hypot(latestPt[0] - anchor[0], latestPt[1] - anchor[1])
          : Infinity;

        if (distFromAnchor > 4.5 / zoom) {
          clearHoldTimer();
          holdAnchorRef.current = [latestPt[0], latestPt[1]];
          holdTimerRef.current = window.setTimeout(() => {
            const detected = detectQuickShape(activePointsRef.current);
            if (detected) {
              snappedShapeRef.current = {
                kind: detected.kind,
                points: detected.snappedPoints,
              };
              navigator.vibrate?.(12);
              forceRenderTick((n) => n + 1);
            }
          }, 440);
        }
      }

      forceRenderTick((n) => n + 1);
    }
  };

  const handlePointerUpOrCancel = async (e: React.PointerEvent<HTMLDivElement>) => {
    touchPointersRef.current.delete(e.pointerId);
    if (touchPointersRef.current.size < 2) {
      pinchStateRef.current = null;
    }

    // In Chrome on Android, pressing the S Pen tip while holding the S Pen side button
    // fires pointerdown followed ~15ms later by pointercancel (before streaming pointermove + contextmenu).
    // Convert a pen pointercancel directly into an active S Pen Barrel Eraser latch!
    if (e.type === 'pointercancel' && e.pointerType === 'pen') {
      clearHoldTimer();
      activePointsRef.current = [];
      snappedShapeRef.current = null;
      sPenBarrelLatchUntilRef.current = Date.now() + 600;
      const [wx, wy] = screenToWorld(e.clientX, e.clientY);
      if (drawingModeRef.current !== 'eraser') {
        erasedIdsInGestureRef.current = new Set();
        erasedStrokesInGestureRef.current = [];
        splitAddedInGestureRef.current = [];
        drawingModeRef.current = 'eraser';
      }
      eraseCursorRef.current = [wx, wy];
      window.dispatchEvent(
        new CustomEvent('spen-hardware-state', {
          detail: { detected: true, barrel: true },
        })
      );
      forceRenderTick((n) => n + 1);
      await eraseSweep(wx, wy, wx, wy);
      return;
    }

    if (
      activePointerIdRef.current !== null &&
      e.pointerId !== activePointerIdRef.current
    ) {
      return;
    }

    clearHoldTimer();
    const mode = drawingModeRef.current;
    drawingModeRef.current = 'none';
    activePointerIdRef.current = null;
    activePointerTypeRef.current = null;
    activeLaserIdRef.current = null;
    eraseCursorRef.current = null;
    panStartRef.current = null;
    onPointerActivityChange(false);

    if (mode === 'laser') {
      forceRenderTick((n) => n + 1);
      return;
    }

    if (mode === 'eraser') {
      window.dispatchEvent(
        new CustomEvent('spen-hardware-state', {
          detail: { detected: true, barrel: false },
        })
      );
      const batchDeleted = erasedStrokesInGestureRef.current;
      const batchSplitAdded = splitAddedInGestureRef.current;
      erasedIdsInGestureRef.current = new Set();
      erasedStrokesInGestureRef.current = [];
      splitAddedInGestureRef.current = [];
      forceRenderTick((n) => n + 1);
      if (batchSplitAdded.length > 0) {
        onStrokesReplaced(batchDeleted, batchSplitAdded);
      } else if (batchDeleted.length > 0) {
        onStrokesDeleted(batchDeleted);
      }
      return;
    }

    if (mode === 'drag-selection' && dragSelectionRef.current) {
      const { dx, dy } = dragSelectionRef.current;
      dragSelectionRef.current = null;
      forceRenderTick((n) => n + 1);
      if (Math.hypot(dx, dy) >= 1 && selectedStrokeIds.length > 0) {
        const selSet = new Set(selectedStrokeIds);
        const toUpdate = strokes.filter((s) => selSet.has(s.id));
        await db.transaction('rw', db.strokes, async () => {
          for (const s of toUpdate) {
            await db.strokes.update(s.id, {
              points: s.points.map(([px, py, pr]) => [px + dx, py + dy, pr]),
              bbox: [s.bbox[0] + dx, s.bbox[1] + dy, s.bbox[2] + dx, s.bbox[3] + dy],
            });
          }
        });
        onStrokesMoved(selectedStrokeIds, dx, dy);
      }
      return;
    }

    if (mode === 'scale-selection' && scaleSelectionRef.current) {
      const { originX, originY, scaleX, scaleY } = scaleSelectionRef.current;
      scaleSelectionRef.current = null;
      forceRenderTick((n) => n + 1);
      if (
        (Math.abs(scaleX - 1) > 0.02 || Math.abs(scaleY - 1) > 0.02) &&
        selectedStrokeIds.length > 0
      ) {
        const selSet = new Set(selectedStrokeIds);
        const before = strokes.filter((s) => selSet.has(s.id));
        const after: Stroke[] = before.map((s) => {
          const scaledPts: [number, number, number][] = s.points.map(([px, py, pr]) => [
            originX + (px - originX) * scaleX,
            originY + (py - originY) * scaleY,
            pr,
          ]);
          return {
            ...s,
            points: scaledPts,
            bbox: computePointsBBox(scaledPts, s.width + 3),
          };
        });
        await db.strokes.bulkPut(after);
        onStrokesReplaced(before, after);
      }
      return;
    }

    if (mode === 'lasso') {
      if (lassoPoly.length >= 3) {
        const matched = strokes
          .filter((s) =>
            s.points.some(([px, py]) => isPointInPolygon(px, py, lassoPoly))
          )
          .map((s) => s.id);
        setSelectedStrokeIds(matched);
      }
      setLassoPoly([]);
      forceRenderTick((n) => n + 1);
      return;
    }

    if (mode === 'ink' && activePointsRef.current.length > 0) {
      const isSnapped = snappedShapeRef.current !== null;
      const isExplicitShape = activeTool === 'shape';
      const finalPoints = isSnapped
        ? snappedShapeRef.current!.points
        : activePointsRef.current;
      const bbox = computePointsBBox(finalPoints, strokeWidth + 3);

      const newStroke: Stroke = {
        id: uid('stk'),
        noteId: note.id,
        tool:
          isSnapped || isExplicitShape
            ? 'shape'
            : activeTool === 'highlighter'
              ? 'highlighter'
              : 'pen',
        shapeKind: isSnapped
          ? snappedShapeRef.current!.kind
          : isExplicitShape
            ? activeShapeKind
            : undefined,
        semanticColor: activeColor,
        width: strokeWidth,
        opacity: 1,
        points: finalPoints,
        bbox,
        createdAt: Date.now(),
      };

      activePointsRef.current = [];
      snappedShapeRef.current = null;
      forceRenderTick((n) => n + 1);

      await db.strokes.add(newStroke);
      onStrokeCommitted(newStroke);

      if (note.layoutMode === 'vertical' && bbox[3] > note.pageHeight - 280) {
        await updateNote(note.id, { pageHeight: Math.round(bbox[3] + 700) });
      }
      return;
    }

    forceRenderTick((n) => n + 1);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      const nextZoom = Math.min(2.6, Math.max(0.45, +(zoom * factor).toFixed(2)));
      if (nextZoom === zoom) return;

      const rect = containerRef.current?.getBoundingClientRect();
      const sx = e.clientX - (rect?.left ?? 0);
      const sy = e.clientY - (rect?.top ?? 0);
      const actualRatio = nextZoom / zoom;

      const nextPanX = sx - (sx - pan.x) * actualRatio;
      const nextPanY = sy - (sy - pan.y) * actualRatio;

      onChangeZoom(nextZoom);
      setPan({
        x: nextPanX,
        y: note.layoutMode === 'vertical' ? Math.min(100, nextPanY) : nextPanY,
      });
      return;
    }
    const lockHorizontal =
      note.layoutMode === 'vertical' &&
      NOTEBOOK_PAGE_WIDTH * zoom <= viewportSize.w - 24;
    setPan((prev) => ({
      x: lockHorizontal ? prev.x : prev.x - e.deltaX,
      y:
        note.layoutMode === 'vertical'
          ? Math.min(100, prev.y - e.deltaY)
          : prev.y - e.deltaY,
    }));
  };

  const handleDeleteSelectedStrokes = async () => {
    if (selectedStrokeIds.length === 0) return;
    const set = new Set(selectedStrokeIds);
    const removed = strokes.filter((s) => set.has(s.id));
    await db.strokes.bulkDelete(selectedStrokeIds);
    onStrokesDeleted(removed);
    setSelectedStrokeIds([]);
  };

  const handleDuplicateSelectedStrokes = async () => {
    if (selectedStrokeIds.length === 0 || !selectionBBox) return;
    const set = new Set(selectedStrokeIds);
    const chosen = strokes.filter((s) => set.has(s.id));
    const offsetY = Math.max(54, selectionBBox[3] - selectionBBox[1] + 22);
    const now = Date.now();
    const clones: Stroke[] = chosen.map((s, idx) => ({
      ...s,
      id: uid('stk'),
      points: s.points.map(([px, py, pr]) => [px, py + offsetY, pr]),
      bbox: [s.bbox[0], s.bbox[1] + offsetY, s.bbox[2], s.bbox[3] + offsetY],
      createdAt: now + idx,
    }));
    await db.strokes.bulkAdd(clones);
    onStrokesReplaced([], clones);
    setSelectedStrokeIds(clones.map((c) => c.id));
  };

  const handleRestyleSelectedColor = async (colorKey: SemanticInkColor) => {
    if (selectedStrokeIds.length === 0) return;
    const set = new Set(selectedStrokeIds);
    const before = strokes.filter((s) => set.has(s.id));
    const after = before.map((s) => ({ ...s, semanticColor: colorKey }));
    await db.strokes.bulkPut(after);
    onStrokesReplaced(before, after);
  };

  const isDark = PAPER_THEMES[note.paperTheme].isDark;
  const dragOffset = dragSelectionRef.current;
  const scaleOffset = scaleSelectionRef.current;

  // Compute current PDF page index based on vertical scroll center
  const worldCenterY = Math.max(0, (viewportSize.h * 0.45 - pan.y) / zoom);
  const currentPageNum = Math.max(1, Math.floor(worldCenterY / PDF_SLICE_HEIGHT) + 1);
  const totalPages = Math.max(1, Math.ceil(note.pageHeight / PDF_SLICE_HEIGHT));

  return (
    <div
      ref={containerRef}
      onContextMenu={(e) => {
        e.preventDefault();
        // In Chrome on Android, holding the S Pen side button fires contextmenu!
        // Extend the barrel eraser latch so continuous dragging erases without interruption.
        sPenBarrelLatchUntilRef.current = Date.now() + 600;
        const [wx, wy] = screenToWorld(e.clientX, e.clientY);
        clearHoldTimer();
        activePointsRef.current = [];
        snappedShapeRef.current = null;
        if (drawingModeRef.current !== 'eraser') {
          erasedIdsInGestureRef.current = new Set();
          erasedStrokesInGestureRef.current = [];
          splitAddedInGestureRef.current = [];
          drawingModeRef.current = 'eraser';
        }
        eraseCursorRef.current = [wx, wy];
        window.dispatchEvent(
          new CustomEvent('spen-hardware-state', {
            detail: { detected: true, barrel: true },
          })
        );
        forceRenderTick((n) => n + 1);
        eraseSweep(wx, wy, wx, wy);
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUpOrCancel}
      onPointerCancel={handlePointerUpOrCancel}
      onWheel={handleWheel}
      style={{ backgroundColor: PAPER_THEMES[note.paperTheme].workspaceBg }}
      className={`relative flex-1 overflow-hidden touch-none ${
        activeTool === 'pan'
          ? 'cursor-grab active:cursor-grabbing'
          : activeTool === 'text'
            ? 'cursor-text'
            : 'cursor-crosshair'
      }`}
    >
      {/* High-FPS Vector Ink & Paper Canvas */}
      <canvas ref={canvasRef} className="block h-full w-full" />

      {/* World-Space Transformed DOM Overlay for Hybrid Blocks, Ghost Ink, and Lasso Actions */}
      <div
        style={{
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
          transformOrigin: '0 0',
        }}
        className="pointer-events-none absolute top-0 left-0"
      >
        <BlocksLayer
          blocks={blocks}
          assets={assets}
          paperTheme={note.paperTheme}
          activeTool={activeTool}
          zoom={zoom}
          onCheckPracticeCard={onCheckPracticeCard}
          onSpawnGraphFromLatex={onSpawnGraphFromLatex}
        />

        <GhostOverlayLayer
          annotations={annotations}
          paperTheme={note.paperTheme}
          layoutMode={note.layoutMode}
          onPracticeSimilar={onPracticeSimilar}
        />

        {/* Lasso Selection Bounding Frame, Corner Scale Handle & Action Pill */}
        {selectionBBox && selectedStrokeIds.length > 0 && (
          <>
            <div
              style={{
                left: selectionBBox[0] + (dragOffset?.dx ?? 0),
                top: selectionBBox[1] + (dragOffset?.dy ?? 0),
                width:
                  (selectionBBox[2] - selectionBBox[0]) * (scaleOffset?.scaleX ?? 1),
                height:
                  (selectionBBox[3] - selectionBBox[1]) * (scaleOffset?.scaleY ?? 1),
              }}
              className="pointer-events-none absolute z-10 rounded-lg border border-indigo-500/60 bg-indigo-500/[0.04]"
            >
              <div
                onPointerDown={handleStartScaleResize}
                title="Drag to scale selection"
                className="pointer-events-auto absolute -right-2.5 -bottom-2.5 flex h-5 w-5 cursor-se-resize items-center justify-center rounded-full border border-white bg-indigo-600 text-white shadow-md hover:scale-110"
              >
                <Maximize2 className="h-2.5 w-2.5 rotate-90" />
              </div>
            </div>

            {/* Machined Double-Bezel Floating Lasso Action Pill */}
            <div
              style={{
                left: selectionBBox[0] + (dragOffset?.dx ?? 0),
                top:
                  note.layoutMode === 'vertical'
                    ? Math.max(8, selectionBBox[1] + (dragOffset?.dy ?? 0) - 52)
                    : selectionBBox[1] + (dragOffset?.dy ?? 0) - 52,
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className={`mp-animate-in pointer-events-auto absolute z-20 flex items-center gap-1 rounded-2xl border p-1 text-xs backdrop-blur-xl ${
                isDark
                  ? 'mp-surface-dark border-white/12 text-slate-100'
                  : 'mp-surface-light border-slate-200/90 text-slate-900'
              }`}
            >
              <button
                onClick={() => {
                  onCheckSelectionWithMentor(selectedStrokeIds);
                  setSelectedStrokeIds([]);
                }}
                title="Check selected steps with AI Mentor"
                className="inline-flex h-7 items-center gap-1 rounded-[10px] bg-indigo-600 px-2.5 text-[11px] font-semibold text-white shadow-xs transition hover:bg-indigo-500 active:scale-96"
              >
                <Sparkles className="h-3 w-3" />
                <span>Check</span>
              </button>

              <button
                onClick={() => {
                  onSolveSelectionWithCAS(selectedStrokeIds, selectionBBox);
                  setSelectedStrokeIds([]);
                }}
                title="Instant CAS Solve / Simplify ($0 offline)"
                className={`inline-flex h-7 items-center gap-1 rounded-[10px] border px-2 text-[11px] font-medium transition active:scale-96 ${
                  isDark
                    ? 'border-amber-500/30 bg-amber-500/12 text-amber-300 hover:bg-amber-500/20'
                    : 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                }`}
              >
                <Calculator className="h-3 w-3" />
                <span>Solve</span>
              </button>

              <button
                onClick={() => {
                  onConvertSelectionToLatex(selectedStrokeIds, selectionBBox);
                  setSelectedStrokeIds([]);
                }}
                title="Convert handwriting to clean KaTeX LaTeX card"
                className={`inline-flex h-7 items-center gap-1 rounded-[10px] border px-2 text-[11px] font-medium transition active:scale-96 ${
                  isDark
                    ? 'border-white/10 bg-white/[0.04] hover:bg-white/[0.1]'
                    : 'border-slate-200 bg-slate-100 hover:bg-slate-200/80'
                }`}
              >
                <FileCode2 className="h-3 w-3 text-indigo-400" />
                <span>LaTeX</span>
              </button>

              <button
                onClick={() => {
                  onPlotSelectionGraph(selectedStrokeIds, selectionBBox);
                  setSelectedStrokeIds([]);
                }}
                title="Plot selected equation on an interactive 2D graph"
                className={`inline-flex h-7 items-center gap-1 rounded-[10px] border px-2 text-[11px] font-medium transition active:scale-96 ${
                  isDark
                    ? 'border-white/10 bg-white/[0.04] hover:bg-white/[0.1]'
                    : 'border-slate-200 bg-slate-100 hover:bg-slate-200/80'
                }`}
              >
                <LineChart className="h-3 w-3 text-emerald-400" />
                <span>Graph</span>
              </button>

              <button
                onClick={handleDuplicateSelectedStrokes}
                title="Duplicate selected line below"
                className={`inline-flex h-7 items-center gap-1 rounded-[10px] border px-2 text-[11px] font-medium transition active:scale-96 ${
                  isDark
                    ? 'border-white/10 bg-white/[0.04] hover:bg-white/[0.1]'
                    : 'border-slate-200 bg-slate-100 hover:bg-slate-200/80'
                }`}
              >
                <CopyPlus className="h-3 w-3 text-sky-400" />
                <span className="hidden sm:inline">Clone</span>
              </button>

              <div className="mx-0.5 h-4 w-px bg-slate-500/20" />

              {/* Quick Recolor Dots */}
              <div className="hidden items-center gap-1 sm:flex">
                {(Object.keys(SEMANTIC_INK_HEX) as SemanticInkColor[]).map((cKey) => {
                  const hex = isDark
                    ? SEMANTIC_INK_HEX[cKey].dark
                    : SEMANTIC_INK_HEX[cKey].light;
                  return (
                    <button
                      key={cKey}
                      onClick={() => handleRestyleSelectedColor(cKey)}
                      title={`Recolor to ${SEMANTIC_INK_HEX[cKey].label}`}
                      className="h-3.5 w-3.5 rounded-full border border-white/25 transition hover:scale-120"
                      style={{ backgroundColor: hex }}
                    />
                  );
                })}
              </div>

              <button
                onClick={handleDeleteSelectedStrokes}
                title="Delete selected strokes (Del)"
                className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>

              <button
                onClick={() => setSelectedStrokeIds([])}
                title="Clear selection (Esc)"
                className="rounded-lg p-1.5 opacity-65 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </>
        )}
      </div>

      {/* Floating Bottom-Right Scroll & Origin HUD Pill */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className={`pointer-events-auto fixed right-3.5 bottom-4 z-10 hidden items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium backdrop-blur-xl md:flex ${
          isDark
            ? 'mp-surface-dark border-white/[0.08] text-slate-300'
            : 'mp-surface-light border-slate-200/90 text-slate-700'
        }`}
      >
        <span className="tabular-nums opacity-75">
          {note.layoutMode === 'vertical'
            ? `Page ${currentPageNum} / ${totalPages}`
            : `${Math.round(-pan.x)}, ${Math.round(-pan.y)}`}
        </span>
        {(note.layoutMode === 'vertical'
          ? pan.y < -120
          : Math.hypot(pan.x, pan.y - 24) > 120) && (
          <>
            <span className="h-3 w-px bg-slate-500/25" />
            <button
              onClick={() =>
                setPan((prev) => ({
                  x: note.layoutMode === 'vertical' ? prev.x : 0,
                  y: 24,
                }))
              }
              title={note.layoutMode === 'vertical' ? 'Scroll back to top' : 'Return to canvas origin (0, 0)'}
              className="inline-flex items-center gap-1 text-indigo-400 hover:underline"
            >
              <ArrowUpToLine className="h-3 w-3" />
              <span>{note.layoutMode === 'vertical' ? 'Top' : 'Origin'}</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
};
