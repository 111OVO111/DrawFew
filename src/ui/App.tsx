import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hexToRgb, rgbToHex, type RGB } from '../core/image/color';
import {
  colorKey,
  composePattern,
  convertBlock,
  canSewSatin,
  makeSpotBlock,
  blockBounds,
  cloneBlock,
  type ConvertTarget,
  type DesignBlock,
} from '../core/image/design';
import { pointInPolygon, type Pt } from '../core/image/trace';
import { PRESETS, applyPreset, matchPreset, type Preset } from '../core/image/presets';
import { sewingMinutes } from './sheet';
import { imageToPattern, DEFAULT_OPTIONS, type FillStyle, type PipelineOptions, type PipelineResult } from '../core/image/pipeline';
import { twoToneGradientBlocks } from '../core/image/twoTone';
import { encodePattern, getFormatInfo, suggestFileName, type FormatId } from '../core/format';
import { canImport, importPattern, scalePattern } from '../core/format/import';
import { StitchView } from './StitchView';
import { ManualView, type ManualTool } from './ManualView';
import { MaskPreview } from './MaskPreview';
import { blockFromMask, emptyPatch, patchBounds, type MaskPatch } from '../core/image/manual';
import { SELECT_CRITERIA, selectBlocks } from '../core/image/select';
import { handlePoints, maskFromPolygon, sampleNodePath, toPixels, type HandleNode } from '../core/image/reshape';
import { boundsOf, CMD, type Pattern } from '../core/types';
import { saveBytes, saveManyFiles } from './download';
import { loadImageFile, type LoadedImage } from './loadImage';

const FORMAT_ORDER: FormatId[] = ['pes', 'jef', 'dst', 'dsb', 'pec', 'exp', 'vp3', 'xxx'];

/** Everything the operator can change about a sewn design, for undo/redo. */
interface GradientOverride {
  /** Source block ids replaced by the generated ramp. */
  remove: string[];
  blocks: DesignBlock[];
}

interface EditSnapshot {
  colourEdits: Record<string, RGB>;
  hidden: string[];
  /** Blocks the user deleted outright; unlike `hidden` they leave the list. */
  deleted: string[];
  kinds: Record<string, ConvertTarget>;
  order: string[] | null;
  names: Record<string, string>;
  spots: DesignBlock[];
  mergedBlocks: DesignBlock[];
  clones: DesignBlock[];
  gradientOverrides: GradientOverride[];
  manualBlocks: DesignBlock[];
  /** Blocks re-sewn from a dragged outline, keyed by the block they replace. */
  reshaped: Record<string, DesignBlock>;
  /** Per-block overrides for pitch/border, keyed by the base block id. */
  blockSettings: Record<string, BlockSettings>;
  /** Hand-edited stitch list, if one is active. */
  handPattern: Pattern | null;
  customPalette: RGB[];
  /** Pipeline settings are part of history too: changing a fill style or fabric
   *  re-sews the whole design, so undo has to put the settings back. */
  options: PipelineOptions;
}

/** Per-block sew overrides; unset fields follow the global sliders. */
interface BlockSettings {
  tackWidthMm?: number;
  rowSpacingMm?: number;
  stitchLengthMm?: number;
  placementSpacingMm?: number;
}

/** Block kinds, in the words an embroiderer would use. */
const KIND_LABEL: Record<string, string> = {
  fill: '填充',
  satin: '包针',
  gradient: '提花',
  run: '走线',
  placement: '定位线',
  tack: '包边',
};

/**
 * Two views only: a flat list (where every row sits in the sew order, so the
 * ↑↓ buttons make sense) and a grouped one (folders by kind, for finding a
 * block). Anything finer is handled by the context menu, not by more tabs.
 */
type BlockTab = 'all' | 'group';

const BLOCK_TABS: { id: BlockTab; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'group', label: '分类' },
];

/** The order the folders appear in — sewing order, not alphabet. */
const GROUP_ORDER = ['patch', 'fill', 'gradient', 'satin', 'run', 'placement', 'tack'] as const;

/**
 * Wilcom ships these as separate fill objects. Tatami is the default; the rest
 * exist because a big single-colour area sewn in parallel rows reads as corduroy
 * and shows every stitch direction change as a seam.
 */
const FILL_STYLES: { id: FillStyle; label: string; hint: string }[] = [
  { id: 'tatami', label: '榻榻米', hint: '平行行 + 交错针位，通用，最稳' },
  { id: 'multi', label: '多角度', hint: '按主轴切片，每片按自己的方向排行，弯的色块不堆针' },
  { id: 'turning', label: '之字边', hint: '沿边缘一圈之字包边（Turning Satin），宽处中间补平绣' },
  { id: 'radial', label: '放射', hint: '同心环，适合圆形/花心，边缘最干净' },
  { id: 'spiral', label: '螺旋', hint: '一根线螺旋到底，大块面积几乎不空走' },
  { id: 'contour', label: '轮廓', hint: '一圈圈往里跟轮廓，环形/月牙最合适' },
  { id: 'motif', label: '图案', hint: '旋转网格 + 十字单元，做纹理和背景' },
  { id: 'photo', label: '照片', hint: '按亮度改针距：暗处密、亮处稀，一个线色也能出灰阶（照片绣）' },
];

function groupKey(block: DesignBlock): string {
  return block.patch === true ? 'patch' : block.kind;
}

function groupLabel(key: string): string {
  if (key === 'patch') return '贴布（定位线 / 包边 / 填充）';
  return KIND_LABEL[key] ?? key;
}

/** A converted patch carries `~p0`/`~p1`/`~p2`; edits still key on the source. */
function baseId(id: string): string {
  return id.split('~')[0] ?? id;
}

/** Trim trailing zeros so 4.00 reads as 4 and 0.40 as 0.4. */
function decimal(value: number, digits: number): string {
  return Number(value.toFixed(digits)).toString();
}

/**
 * `#rrggbb` text field next to a colour well.
 *
 * The native colour dialog is useless for copying a value out of (or pasting one
 * in), which is exactly what an operator does when matching a thread card. Edits
 * are applied on Enter/blur so typing a half-finished hex never repaints the
 * design; garbage reverts instead of throwing.
 */
function HexField({
  rgb,
  onCommit,
  title,
  ariaLabel,
}: {
  rgb: RGB;
  onCommit: (rgb: RGB) => void;
  title?: string;
  ariaLabel?: string;
}) {
  const [draft, setDraft] = useState(() => rgbToHex(rgb));
  const shown = rgbToHex(rgb);
  // Re-sync when the colour changes from elsewhere (eyedropper, undo), but never
  // while the operator is mid-edit: `draft` is only compared against the colour.
  useEffect(() => {
    setDraft(shown);
  }, [shown]);
  const commit = () => {
    const value = draft.trim().replace(/^#/, '');
    if (!/^([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) {
      setDraft(shown);
      return;
    }
    const rgbNext = hexToRgb(value);
    setDraft(rgbToHex(rgbNext));
    onCommit(rgbNext);
  };
  return (
    <input
      className="hex-input"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          commit();
          event.currentTarget.blur();
        } else if (event.key === 'Escape') {
          setDraft(shown);
          event.currentTarget.blur();
        }
      }}
      spellCheck={false}
      aria-label={ariaLabel ?? '十六进制颜色倿'}
      title={title ?? '可以直接粘贴 #rrggbb'}
    />
  );
}

export function App() {
  const [loaded, setLoaded] = useState<LoadedImage | null>(null);
  const [options, setOptions] = useState<PipelineOptions>({ ...DEFAULT_OPTIONS });
  const [result, setResult] = useState<PipelineResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Transient "what just happened" line, e.g. the smart-kind report. */
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<'stitch' | 'source'>('stitch');
  const [progress, setProgress] = useState(1);
  /** Playback speed multiplier, 1..5; the buttons are ×1 ×2 ×3 ×4 ×5. */
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  /** Machine speed for the time estimate only, stitches per minute. */
  const [spm, setSpm] = useState(850);
  const [playing, setPlaying] = useState(false);
  const [showJumps, setShowJumps] = useState(true);
  /**
   * Needle holes in the preview.
   *
   * A tatami fill drawn as plain lines reads as one long diagonal streak, which
   * hides how dense the stitching actually is; one dot per stitch shows the pitch.
   */
  const [showPoints, setShowPoints] = useState(true);
  const [realistic, setRealistic] = useState(true);
  /** Puffed-up thread cushion', Wilcom's Trapunto. Only matters while simulating. */
  const [trapunto, setTrapunto] = useState(false);
  const [name, setName] = useState('drawfew');
  /** Built-in guide; a one-page cheat sheet of the things that are not obvious. */
  const [helpOpen, setHelpOpen] = useState(false);
  /** Frame the design will be sewn in; decides how many panels it needs. */
  const dragging = useRef(false);

  // Edits live outside the pipeline: recolouring or hiding a block recomposes
  // the stitch list without touching the image, so it is instant.
  const [colourEdits, setColourEdits] = useState<Record<string, RGB>>({});
  const [hidden, setHidden] = useState<string[]>([]);
  const [deleted, setDeleted] = useState<string[]>([]);
  const mergeSameColors = true;
  const [pickingFor, setPickingFor] = useState<string | null>(null);
  /** Block kinds the operator changed by hand, keyed by the source block id. */
  const [kinds, setKinds] = useState<Record<string, ConvertTarget>>({});
  /** Manual sewing order; null means "let the planner decide". */
  const [order, setOrder] = useState<string[] | null>(null);
  /** Block being dragged in the list, and the row it is hovering over. */
  const [dragBase, setDragBase] = useState<string | null>(null);
  const [dropBase, setDropBase] = useState<string | null>(null);
  const [blockTab, setBlockTab] = useState<BlockTab>('all');
  /** Clicks on block rows add to the merge selection instead of replacing it. */
  const [multiMode, setMultiMode] = useState(false);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; at?: { x: number; y: number } } | null>(null);
  /** Spots painted into gaps by hand; appended after the generated blocks. */
  /** Hand-drawn gaps and copies keep their own state; see EditSnapshot. */
  const [spots, setSpots] = useState<DesignBlock[]>([]);
  /** Blocks the operator merged by hand (shift-click + 合并). */
  const [mergedBlocks, setMergedBlocks] = useState<DesignBlock[]>([]);
  /** Copies made with 复制 / 复列 / 镜像, sewn after the original blocks. */
  const [clones, setClones] = useState<DesignBlock[]>([]);
  /** Two-colour ramps built from selected pairs: replace the sources, add bands. */
  const [gradientOverrides, setGradientOverrides] = useState<GradientOverride[]>([]);
  const [toneBands, setToneBands] = useState(4);
  const [toneStyle, setToneStyle] = useState<'parallel' | 'fan'>('parallel');
  const [toneEdge, setToneEdge] = useState<'straight' | 'zigzag'>('zigzag');
  const [toneMode, setToneMode] = useState<'ramp' | 'mix'>('mix');
  const [toneTransition, setToneTransition] = useState(50);
  const [toneRatio, setToneRatio] = useState<'1:1' | '1:2' | '1:3'>('1:1');
  const [gradientOpen, setGradientOpen] = useState(false);
  const tonePreviewRef = useRef<HTMLCanvasElement | null>(null);
  /** Blocks re-sewn from a dragged outline, keyed by the block they replace. */
  const [reshaped, setReshaped] = useState<Record<string, DesignBlock>>({});
  const [blockSettings, setBlockSettings] = useState<Record<string, BlockSettings>>({});
  /** Outline editing: true while handles are on, null when not dragging. */
  const [nodeEdit, setNodeEdit] = useState(false);
  const nodeEditRef = useRef(false);
  nodeEditRef.current = nodeEdit;
  const [nodePoints, setNodePoints] = useState<HandleNode[] | null>(null);
  const [hoverNode, setHoverNode] = useState<number | null>(null);
  const [threadSel, setThreadSel] = useState<number[]>([]);
  const threadAnchor = useRef<number | null>(null);
  const rangeAnchor = useRef<string | null>(null);
  const [multi, setMulti] = useState<string[]>([]);
  /** 智能识别 vs 手动选区（Wilcom 式自己画区域）  */
  const [mode, setMode] = useState<'auto' | 'manual'>('auto');
  const [tool, setTool] = useState<ManualTool>('smart');
  const [tolerance, setTolerance] = useState(18);
  /** Edge sensitivity for 点填: low sews across shading, high stops at lines. */
  const [edgeSensitivity, setEdgeSensitivity] = useState(50);
  const [ignoreHoles, setIgnoreHoles] = useState(false);
  const [edgeSmooth, setEdgeSmooth] = useState(2);
  const [brush, setBrush] = useState(24);
  const [manualColour, setManualColour] = useState<RGB>([58, 110, 210]);
  const [maskPatch, setMaskPatch] = useState<MaskPatch | null>(null);
  /** Regions the operator drew by hand'; they replace the pipeline's blocks. */
  const [manualBlocks, setManualBlocks] = useState<DesignBlock[]>([]);
  const [clearToken, setClearToken] = useState(0);
  /** Folders the operator folded shut in the grouped view. */
  const [collapsed, setCollapsed] = useState<string[]>([]);
  /** Custom block names, keyed by source block id. */
  const [names, setNames] = useState<Record<string, string>>({});
  /** Inline rename in progress, so a name can be typed without a dialog. */
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  /** Side panel width; the operator can drag it wider to read block names. */
  const [sideWidth, setSideWidth] = useState(300);
  /** The context menu is measured after it renders so it can be kept on screen. */
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);

  /**
   * Undo stack for the edit layer. Pipeline options are deliberately outside it:
   * a slider re-runs segmentation, and undoing that would fight the debounce.
   * What an operator wants back is a colour, a kind, an order, a name, a hidden
   * block or a hand-drawn region — that is what a snapshot holds.
   */
  const undoRef = useRef<EditSnapshot[]>([]);
  const redoRef = useRef<EditSnapshot[]>([]);
  /** Mirror of the hand-edited stitch list, readable from the snapshot helper. */
  const handRef = useRef<Pattern | null>(null);
  const [, setHistoryTick] = useState(0);

  const snapshot = useCallback(
    (): EditSnapshot => ({
      colourEdits: { ...colourEdits },
      hidden: [...hidden],
      deleted: [...deleted],
      kinds: { ...kinds },
      order: order ? [...order] : null,
      names: { ...names },
      spots: [...spots],
      mergedBlocks: [...mergedBlocks],
      clones: [...clones],
      gradientOverrides: gradientOverrides.map((item) => ({ remove: [...item.remove], blocks: item.blocks })),
      manualBlocks: [...manualBlocks],
      reshaped: { ...reshaped },
      blockSettings: Object.fromEntries(Object.entries(blockSettings).map(([id, value]) => [id, { ...value }])),
      // Read through a ref: the hand-edit state is declared further down, and a
      // snapshot must capture whatever is live at push time.
      handPattern: handRef.current,
      customPalette: options.customPalette.map((rgb) => [...rgb] as RGB),
      options: { ...options },
    }),
    [colourEdits, hidden, deleted, kinds, order, names, spots, mergedBlocks, clones, gradientOverrides, manualBlocks, reshaped, blockSettings, options],
  );
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  const pushUndo = useCallback(() => {
    // 50 steps is enough to back out of a bad afternoon without eating memory:
    // a snapshot is a few hundred bytes plus the hand-drawn paths.
    undoRef.current = [...undoRef.current.slice(-49), snapshotRef.current()];
    redoRef.current = [];
    setHistoryTick((value) => value + 1);
  }, []);

  const restore = useCallback((snap: EditSnapshot) => {
    setColourEdits(snap.colourEdits);
    setHidden(snap.hidden);
    setDeleted(snap.deleted);
    setKinds(snap.kinds);
    setOrder(snap.order);
    setNames(snap.names);
    setSpots(snap.spots);
    setMergedBlocks(snap.mergedBlocks);
    setClones(snap.clones);
    setGradientOverrides(snap.gradientOverrides);
    setManualBlocks(snap.manualBlocks);
    setReshaped(snap.reshaped);
    setBlockSettings(snap.blockSettings);
    handRef.current = snap.handPattern;
    setHandPattern(snap.handPattern);
    setHandIndex(null);
    setOptions(snap.options);
    setMulti([]);
    setMenu(null);
    setRenaming(null);
  }, []);

  const undo = useCallback(() => {
    const snap = undoRef.current.pop();
    if (!snap) return;
    redoRef.current = [...redoRef.current.slice(-49), snapshotRef.current()];
    restore(snap);
    setHistoryTick((value) => value + 1);
    setNotice('已撤销一歿');
  }, [restore]);

  const redo = useCallback(() => {
    const snap = redoRef.current.pop();
    if (!snap) return;
    undoRef.current = [...undoRef.current.slice(-49), snapshotRef.current()];
    restore(snap);
    setHistoryTick((value) => value + 1);
    setNotice('已重偿');
  }, [restore]);

  useEffect(() => {
    if (!menu) {
      setMenuPos(null);
      return;
    }
    const node = menuRef.current;
    if (!node) return;
    // A menu near the bottom edge used to run off the window: its real height is
    // only known after layout, so clamp with the measured rectangle.
    const rect = node.getBoundingClientRect();
    const left = Math.max(8, Math.min(menu.x, window.innerWidth - rect.width - 8));
    const top = Math.max(8, Math.min(menu.y, window.innerHeight - rect.height - 8));
    setMenuPos({ left, top });
  }, [menu]);

  const optionUndoAt = useRef(0);
  const patch = useCallback(<K extends keyof PipelineOptions>(key: K, value: PipelineOptions[K]) => {
    // A slider drag fires dozens of times; keep one undo step per 0.7 s so the
    // first movement is recoverable without flooding the history.
    const now = Date.now();
    if (now - optionUndoAt.current > 700) pushUndo();
    optionUndoAt.current = now;
    setOptions((prev) => ({ ...prev, [key]: value }));
  }, [pushUndo]);

  const accept = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      if (canImport(file.name)) {
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const result = importPattern(bytes, file.name);
          setImported({ name: result.pattern.name, format: result.format, pattern: result.pattern });
          setImportScale(100);
          setName(result.pattern.name);
          setError(null);
          setTab('stitch');
          setProgress(1);
          setPlaying(false);
          setHandPattern(null);
          setHandIndex(null);
          // The imported design *is* the design: keeping the old picture around
          // would leave its blocks listed while every number on screen came from
          // the file, and exporting would silently sew the picture instead.
          setLoaded((prev) => {
            if (prev) URL.revokeObjectURL(prev.previewUrl);
            return null;
          });
          setManualBlocks([]);
          setMaskPatch(null);
          // A DST has no block layer. Leaving the previous picture's blocks in
          // `result` made the list show stale blocks whose colours matched the
          // file by accident; clear the segmentation with the image.
          setResult(null);
          setColourEdits({});
          setHidden([]);
          setDeleted([]);
          setKinds({});
          setOrder(null);
          setMergedBlocks([]);
          setClones([]);
          setGradientOverrides([]);
          setReshaped({});
          setSelected(null);
          setMulti([]);
          setClearToken((value) => value + 1);
          setNotice(
            `已导出 ${result.format.toUpperCase()}（${result.pattern.stitches.filter((s) => s.command === CMD.STITCH).length.toLocaleString()} 针` +
              (result.truncated ? '，文件结尾不完整）' : '）'),
          );
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
        return;
      }
      if (!file.type.startsWith('image/')) {
        setError('请选择图片文件，或拖入 .DST 绣花文件');
        return;
      }
      setImported(null);
      setError(null);
      try {
        const next = await loadImageFile(file);
        setLoaded((prev) => {
          if (prev) URL.revokeObjectURL(prev.previewUrl);
          return next;
        });
        setName(next.name || 'drawfew');
        setProgress(1);
        setPlaying(false);
        // Names are keyed by block id, and block ids repeat across images (they
        // are positional), so a rename from the previous artwork must not leak
        // onto this one's blocks.
        setNames({});
        setRenaming(null);
        setCollapsed([]);
        // A new picture means a new manual design: old masks are meaningless.
        setManualBlocks([]);
        setMaskPatch(null);
        setClearToken((value) => value + 1);
        // A hand-built palette belongs to the old artwork: keeping it silently
        // meant the next picture came back with the previous colours.
        setOptions((prev) => (prev.customPalette.length > 0 ? { ...prev, customPalette: [] } : prev));
        // Block ids are positional, so every edit keyed by them (colour, kind,
        // order, names, hidden, merges, gradients) is about the old picture.
        // Clearing only names and the palette left recoloured blocks leaking
        // into the next import — the "previous colours came back" bug.
        setColourEdits({});
        setHidden([]);
        setDeleted([]);
        setKinds({});
        setOrder(null);
        setSpots([]);
        setMergedBlocks([]);
        setClones([]);
        setGradientOverrides([]);
        setReshaped({});
        setBlockSettings({});
        setSelected(null);
        setMulti([]);
        setMultiMode(false);
        setToneMode('mix');
        setGradientOpen(false);
        undoRef.current = [];
        redoRef.current = [];
        setHistoryTick((value) => value + 1);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [],
  );

  // Edits are keyed by block id, which only stays valid while the artwork does.
  // Prune whatever the last run no longer produced, so a stale colour override
  // cannot come back to life on a different region.
  useEffect(() => {
    if (!result) return;
    const ids = new Set(result.blocks.map((block) => block.id));
    // Hand-built blocks live outside the pipeline, so their edits must survive a
    // re-run of it.
    for (const block of manualBlocks) ids.add(block.id);
    setColourEdits((prev) => {
      const next: Record<string, RGB> = {};
      let changed = false;
      for (const [id, rgb] of Object.entries(prev)) {
        if (ids.has(id)) next[id] = rgb;
        else changed = true;
      }
      return changed ? next : prev;
    });
    setKinds((prev) => {
      const next: Record<string, ConvertTarget> = {};
      let changed = false;
      for (const [id, target] of Object.entries(prev)) {
        if (ids.has(id)) next[id] = target;
        else changed = true;
      }
      return changed ? next : prev;
    });
    setHidden((prev) => (prev.every((id) => ids.has(id)) ? prev : prev.filter((id) => ids.has(id))));
    setOrder((prev) => (prev && prev.every((id) => ids.has(id)) ? prev : null));
    setNames((prev) => {
      const next: Record<string, string> = {};
      let changed = false;
      for (const [id, label] of Object.entries(prev)) {
        if (ids.has(id)) next[id] = label;
        else changed = true;
      }
      return changed ? next : prev;
    });
    // Gap plugs are positioned in machine space, which a new run moves.
    setSpots([]);
    setMergedBlocks([]);
    setClones([]);
    setGradientOverrides([]);
    setMulti([]);
  }, [result, manualBlocks]);

  // Conversions first (a block can become three), then colour overrides, which
  // keep working on the source id so a converted patch inherits the recolour.
  const convertPitch = useMemo(
    () => ({
      stitchLengthEu: Math.round(options.stitchLengthMm * 10),
      rowSpacingEu: Math.round(options.rowSpacingMm * 10),
      tackWidthEu: 16,
      placementSpacingEu: Math.round(options.stitchLengthMm * 7.5),
    }),
    [options.stitchLengthMm, options.rowSpacingMm],
  );

  /** Pitch for one block: its own overrides, otherwise the global sliders. */
  const pitchFor = useCallback(
    (id: string) => {
      const own = blockSettings[id];
      if (!own) return convertPitch;
      return {
        stitchLengthEu: own.stitchLengthMm ? Math.round(own.stitchLengthMm * 10) : convertPitch.stitchLengthEu,
        rowSpacingEu: own.rowSpacingMm ? Math.round(own.rowSpacingMm * 10) : convertPitch.rowSpacingEu,
        tackWidthEu: own.tackWidthMm ? Math.round(own.tackWidthMm * 10) : convertPitch.tackWidthEu,
        placementSpacingEu: own.placementSpacingMm
          ? Math.round(own.placementSpacingMm * 10)
          : convertPitch.placementSpacingEu,
      };
    },
    [blockSettings, convertPitch],
  );

  const blockUndoAt = useRef<Record<string, number>>({});
  const setBlockSetting = useCallback(
    (id: string, key: keyof BlockSettings, value?: number) => {
      const tag = `${id}:${key}`;
      const now = Date.now();
      if (!blockUndoAt.current[tag] || now - blockUndoAt.current[tag] > 700) {
        pushUndo();
        blockUndoAt.current[tag] = now;
      }
      setBlockSettings((prev) => {
        const next = { ...(prev[id] ?? {}) };
        if (value === undefined) delete next[key];
        else next[key] = value;
        const out = { ...prev };
        if (Object.keys(next).length === 0) delete out[id];
        else out[id] = next;
        return out;
      });
    },
    [pushUndo],
  );

  const convertedBlocks = useMemo<DesignBlock[]>(() => {
    // Manual mode replaces the automatic segmentation completely: what the
    // operator drew is the design.
    const source = mode === 'manual' ? manualBlocks : (result?.blocks ?? []);
    if (source.length === 0) return [];
    const out: DesignBlock[] = [];
    for (const block of source) {
      const target = kinds[block.id];
      if (target) out.push(...convertBlock(block, target, pitchFor(block.id)));
      else out.push(block);
    }
    if (mode === 'manual') return out;
    // Hand-painted gap plugs go last: they belong to whatever is already sewn.
    out.push(...spots);
    out.push(...mergedBlocks);
    // Copies (duplicate / array / mirror) come after everything they copy, so the
    // needle finishes the original before it starts repeating it.
    out.push(...clones);
    return out;
  }, [result, kinds, spots, mergedBlocks, clones, convertPitch, pitchFor, mode, manualBlocks]);

  const editedBlocks = useMemo<DesignBlock[]>(() => {
    const replaced = new Set(gradientOverrides.flatMap((item) => item.remove));
    const alive = deleted.length > 0 ? convertedBlocks.filter((block) => !deleted.includes(baseId(block.id))) : convertedBlocks;
    const base = replaced.size > 0 ? alive.filter((block) => !replaced.has(baseId(block.id))) : alive;
    const coloured = base.map((block) => {
      // A reshaped block replaces the generated one wholesale: its stitches were
      // re-sewn from the dragged outline, so patching colour on top is all that is
      // left to do.
      const rebuilt = reshaped[block.id];
      const source = rebuilt ?? block;
      const override = colourEdits[block.id] ?? colourEdits[baseId(block.id)];
      return override ? { ...source, color: override } : source;
    });
    // Generated ramps come after the blocks they replace, in band order.
    const all = gradientOverrides.length > 0 ? [...coloured, ...gradientOverrides.flatMap((item) => item.blocks)] : coloured;
    if (!order) return all;
    const rank = new Map(order.map((id, index) => [id, index]));
    return [...all].sort(
      (a, b) => (rank.get(baseId(a.id)) ?? 1e9) - (rank.get(baseId(b.id)) ?? 1e9),
    );
  }, [convertedBlocks, colourEdits, reshaped, order, gradientOverrides, deleted]);

  // Preview colours for the gradient dialog: the two selected blocks, or a
  // neutral red/blue example when it is opened without a usable pair.
  const toneColours = useMemo<[RGB, RGB]>(() => {
    const picked = editedBlocks.filter((block) => multi.includes(block.id));
    if (picked.length === 2) return [picked[0]!.color, picked[1]!.color];
    return [
      [214, 45, 60],
      [40, 86, 200],
    ];
  }, [editedBlocks, multi]);

  // A live reference strip: shows what the two chosen threads look like under
  // the current transition, ratio and seam settings. The real blocks follow the
  // same rules, so the strip is a reliable preview rather than decoration.
  useEffect(() => {
    if (!gradientOpen) return;
    const canvas = tonePreviewRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    const [a, b] = toneColours;
    const css = (rgb: RGB) => `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
    const transition = Math.max(0.02, Math.min(1, toneTransition / 100));
    const x0 = Math.round(((1 - transition) / 2) * w);
    const x1 = Math.round(w - ((1 - transition) / 2) * w);

    ctx.clearRect(0, 0, w, h);
    if (toneMode === 'ramp') {
      ctx.fillStyle = css(a);
      ctx.fillRect(0, 0, x0, h);
      ctx.fillStyle = css(b);
      ctx.fillRect(x1, 0, w - x1, h);
      if (x1 > x0) {
        const ramp = ctx.createLinearGradient(x0, 0, x1, 0);
        ramp.addColorStop(0, css(a));
        ramp.addColorStop(1, css(b));
        ctx.fillStyle = ramp;
        ctx.fillRect(x0, 0, x1 - x0, h);
      }
    } else {
      // The seam in the real thing follows the shared boundary, which is rarely
      // a ruler line. Bow the schematic too, so it reads as a seam and not a
      // straight colour bar.
      const wave = (y: number) => Math.sin(y * 0.045) * 7;
      const boundaries: number[] = [];
      const inside = Math.max(4, Math.min(16, toneBands * 2));
      const strip = (x1 - x0) / inside;
      for (let i = 0; i <= inside; i++) boundaries.push(x0 + i * strip);
      const sequence = toneRatio === '1:2' ? [0, 1, 1] : toneRatio === '1:3' ? [0, 1, 1, 1] : [0, 1];
      ctx.fillStyle = css(a);
      ctx.fillRect(0, 0, x0 + 8, h);
      ctx.fillStyle = css(b);
      ctx.fillRect(x1 - 8, 0, w - x1 + 8, h);
      for (let i = 0; i < inside; i++) {
        const left = boundaries[i]!;
        const right = boundaries[i + 1]!;
        ctx.beginPath();
        for (let y = 0; y <= h; y += 4) ctx.lineTo(left + wave(y), y);
        for (let y = h; y >= 0; y -= 4) ctx.lineTo(right + wave(y), y);
        ctx.closePath();
        ctx.fillStyle = css(sequence[i % sequence.length] === 0 ? a : b);
        ctx.fill();
      }
    }

    // Stitch direction: horizontal dashes mean the needle runs along the axis.
    ctx.strokeStyle = 'rgba(10, 12, 18, 0.28)';
    ctx.lineWidth = 1;
    for (let y = 8; y < h; y += 10) {
      ctx.beginPath();
      ctx.moveTo(4, y);
      ctx.lineTo(w - 4, y);
      ctx.stroke();
    }

    if (toneEdge === 'zigzag') {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.lineWidth = 2;
      for (const x of [x0, x1]) {
        ctx.beginPath();
        for (let y = 0; y <= h; y += 4) {
          ctx.lineTo(x + ((y / 4) % 2 === 0 ? -4 : 4), y);
        }
        ctx.stroke();
      }
    }
  }, [gradientOpen, toneColours, toneMode, toneTransition, toneRatio, toneBands, toneEdge]);

  const composed = useMemo(() => {
    if (!result) return null;
    return composePattern(editedBlocks, {
      mergeSameColors,
      hidden,
      trimThresholdMm: options.trimThresholdMm,
      manualOrder: order !== null,
      maxStitchEu: Math.max(24, Math.round(options.stitchLengthMm * 1.4 * 10)),
      minStitchEu: Math.max(0, Math.round(options.minStitchMm * 10)),
      optimiseTravel: options.optimiseTravel,
      lockStitch: options.lockStitch,
    });
  }, [
    result,
    editedBlocks,
    mergeSameColors,
    hidden,
    options.trimThresholdMm,
    options.stitchLengthMm,
    options.minStitchMm,
    options.optimiseTravel,
    options.lockStitch,
    order,
  ]);

  /**
   * Hand-edited stitches. This sits between the composed pattern and everything
   * that consumes it (preview, exports, sheet, panels), so a deleted stitch is
   * gone from the file too. Any parameter change re-sews and throws it away —    * indices into a rebuilt stitch list mean nothing.
   */
  const [handPattern, setHandPattern] = useState<Pattern | null>(null);
  handRef.current = handPattern;
  const [, setHandIndex] = useState<number | null>(null);
  /**
   * An embroidery file opened for inspection.
   *
   * Once a design is imported it *is* the design: the picture pipeline is
   * bypassed, the preview/statistics/export all read the imported stitch list,
   * and hand edits still apply on top of it.
   */
  const [imported, setImported] = useState<{ name: string; format: string; pattern: Pattern } | null>(null);
  const [importScale, setImportScale] = useState(100);
  const importedPattern = useMemo(
    () => (imported ? scalePattern(imported.pattern, importScale / 100) : null),
    [imported, importScale],
  );

  const stitchPattern = handPattern ?? importedPattern ?? composed?.pattern ?? null;

  // Frames worth stopping on: the needle lifts for a trim, or the machine
  // stops for a thread change. Jumping between them beats dragging the bar.
  const changeNodes = useMemo(() => {
    const out: number[] = [];
    stitchPattern?.stitches.forEach((stitch, index) => {
      if (stitch.command === CMD.COLOR_CHANGE) out.push(index);
    });
    return out;
  }, [stitchPattern]);
  const trimNodes = useMemo(() => {
    const out: number[] = [];
    stitchPattern?.stitches.forEach((stitch, index) => {
      if (stitch.command === CMD.TRIM) out.push(index);
    });
    return out;
  }, [stitchPattern]);
  const jumpNodes = useMemo(() => {
    const out: number[] = [];
    stitchPattern?.stitches.forEach((stitch, index) => {
      if (stitch.command === CMD.JUMP) out.push(index);
    });
    return out;
  }, [stitchPattern]);
  const totalStitches = stitchPattern?.stitches.length ?? 0;
  const currentStitchIndex = Math.min(totalStitches, Math.round(progress * totalStitches));
  const passedNodes = (nodes: number[]) => nodes.filter((index) => index <= currentStitchIndex).length;
  const jumpToNode = useCallback(
    (nodes: number[], direction: number) => {
      if (!stitchPattern || nodes.length === 0) return;
      const total = stitchPattern.stitches.length;
      const at = Math.round(progress * total);
      const target =
        direction > 0
          ? nodes.find((index) => index > at) ?? nodes[0]!
          : [...nodes].reverse().find((index) => index < at) ?? nodes[nodes.length - 1]!;
      setPlaying(false);
      setProgress(total > 0 ? target / total : 0);
    },
    [stitchPattern, progress],
  );

  // A pending hand edit is stale the moment the sew changes: the block list or a
  // parameter moved every stitch index under it.
  useEffect(() => {
    setHandPattern(null);
    setHandIndex(null);
  }, [composed]);

  /** Latest blocks for callbacks that must not be re-created on every edit. */
  const editedBlocksRef = useRef<DesignBlock[]>(editedBlocks);
  editedBlocksRef.current = editedBlocks;

  // A one-off colour pick: either the browser's own eyedropper', or a click on
  // the source image when the WebView has no EyeDropper.
  const pickApply = useRef<((rgb: RGB) => void) | null>(null);

  const startPick = useCallback(async (apply: (rgb: RGB) => void) => {
    const Ctor = (
      window as unknown as { EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> } }
    ).EyeDropper;
    if (Ctor) {
      try {
        const picked = await new Ctor().open();
        apply(hexToRgb(picked.sRGBHex));
        return;
      } catch (err) {
        // AbortError means the user pressed Esc: respect that instead of
        // silently switching tools.
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }
    pickApply.current = apply;
    setTab('source');
    setPickingFor('等待点选原图');
  }, []);

  const setBlockColour = useCallback((id: string, rgb: RGB) => {
    pushUndo();
    setColourEdits((prev) => ({ ...prev, [id]: rgb }));
  }, []);

  const setColorFamily = useCallback(
    (key: string, rgb: RGB) => {
      pushUndo();
      setColourEdits((prev) => {
        const next = { ...prev };
        for (const block of editedBlocks) {
          if (colorKey(block.color) === key) next[block.id] = rgb;
        }
        return next;
      });
    },
    [editedBlocks],
  );

  const pickFromSource = useCallback(
    (event: React.MouseEvent<HTMLImageElement>) => {
      const apply = pickApply.current;
      if (!apply || !loaded) return;
      const image = loaded.image;
      const rect = event.currentTarget.getBoundingClientRect();
      const scale = Math.min(rect.width / image.width, rect.height / image.height);
      const drawWidth = image.width * scale;
      const drawHeight = image.height * scale;
      const left = rect.left + (rect.width - drawWidth) / 2;
      const top = rect.top + (rect.height - drawHeight) / 2;
      const x = Math.floor((event.clientX - left) / scale);
      const y = Math.floor((event.clientY - top) / scale);
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;

      const offset = (y * image.width + x) * 4;
      apply([image.data[offset] ?? 0, image.data[offset + 1] ?? 0, image.data[offset + 2] ?? 0]);
      pickApply.current = null;
      setPickingFor(null);
      setTab('stitch');
    },
    [loaded],
  );

  const toggleHidden = useCallback((id: string) => {
    pushUndo();
    setHidden((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }, []);

  // Clicking the sew-out selects the block under the needle, which is the only
  // way to find "that stray stitch" by eye. Blocks are tested back to front so
  // the one sewn last — the one actually visible on top — wins.
  const [selected, setSelected] = useState<string | null>(null);
  const blockRefs = useRef(new Map<string, HTMLLIElement>());

  const selectBlock = useCallback((id: string | null) => {
    setSelected(id);
    if (!id) return;
    // Selecting from the preview has to reveal the row even when the folder that
    // holds it is folded shut — otherwise the selection looks like it failed.
    const node = blockRefs.current.get(id);
    if (!node) {
      const row = editedBlocksRef.current.find((block) => block.id === id);
      if (row) {
        const key = groupKey(row);
        setCollapsed((prev) => prev.filter((item) => item !== key));
        window.requestAnimationFrame(() => {
          blockRefs.current.get(id)?.scrollIntoView({ block: 'nearest' });
        });
      }
      return;
    }
    node.scrollIntoView({ block: 'nearest' });
  }, []);

  /**
   * Drop every selection: block, multi, thread rows and the multi toggle. A
   * click on bare canvas has to get the operator out of "two blocks selected"
   * after a merge/jacquard, which otherwise pinned the toolbar open.
   */
  const clearAllSelection = useCallback(() => {
    setSelected(null);
    setMulti([]);
    setMultiMode(false);
    setThreadSel([]);
    threadAnchor.current = null;
    rangeAnchor.current = null;
  }, []);

  /** Double-clicking a swatch selects every visible block wearing that colour. */
  const selectColourFamily = useCallback(
    (rgb: RGB, threadIndex?: number) => {
      const key = colorKey(rgb);
      const threadOf = composed?.blockThreads;
      // Two needles can carry the same hex (the machine was re-threaded with the
      // same cone'). Selecting one row must not drag in the other row's blocks.
      const ids = editedBlocks
        .filter((block) => {
          if (hidden.includes(baseId(block.id))) return false;
          if (threadIndex !== undefined && threadOf) return threadOf[baseId(block.id)] === threadIndex;
          return colorKey(block.color) === key;
        })
        .map((block) => block.id);
      if (ids.length === 0) {
        setNotice(
          imported && editedBlocks.length === 0
            ? '导入的 DST 只有针迹，没有色块层：可以缩放和重新导出，但不能改色块或做渐变提芿'
            : `没有色块在用 ${rgbToHex(rgb)}`,
        );
        return;
      }
      setMulti(ids);
      setSelected(null);
      setBlockTab('all');
      setNotice(`已选中 ${rgbToHex(rgb)} 的 ${ids.length} 块，可以继续改色或合并`);
    },
    [editedBlocks, hidden, imported, composed],
  );

  /**
   * Delete a whole thread by hiding every block that carries its colour. Hidden
   * rather than erased: the geometry is the only copy, and one click on "显示"
   * in the block list brings the family back.
   */
  const removeColourFamily = useCallback(
    (rgb: RGB, threadIndex?: number) => {
      const key = colorKey(rgb);
      const threadOf = composed?.blockThreads;
      const ids = editedBlocks
        .filter((block) => {
          if (hidden.includes(baseId(block.id))) return false;
          if (threadIndex !== undefined && threadOf) return threadOf[baseId(block.id)] === threadIndex;
          return colorKey(block.color) === key;
        })
        .map((block) => baseId(block.id));
      if (ids.length === 0) {
        setNotice(`没有色块在用 ${rgbToHex(rgb)}`);
        return;
      }
      pushUndo();
      setHidden((prev) => [...new Set([...prev, ...ids])]);
      setMulti([]);
      if (selected && ids.includes(baseId(selected))) setSelected(null);
      setNotice(`已隐藿 ${rgbToHex(rgb)} 的 ${ids.length} 块（不画；在色块列表点「显示」可恢复）`);
    },
    [editedBlocks, hidden, selected, composed, pushUndo],
  );

  /**
   * Delete key: remove the selected block(s') from the design. Unlike a thread's
   * 隐藏 (which keeps the block listed and restorable with 显示), this drops the
   * block from the list and the stitch plan; Ctrl+Z brings it back.
   */
  const deleteSelection = useCallback(() => {
    const ids = multi.length > 0 ? multi : selected !== null ? [selected] : [];
    if (ids.length === 0) return;
    pushUndo();
    setDeleted((prev) => [...new Set([...prev, ...ids.map((id) => baseId(id))])]);
    setMulti([]);
    setSelected(null);
    setNotice(`已删陿 ${ids.length} 块（Ctrl+Z 撤销）`);
  }, [multi, selected, pushUndo]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      if (typing) return;
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        if (nodeEditRef.current) return; // node edit has its own Delete handler
        deleteSelection();
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if ((key === 'z' && event.shiftKey) || key === 'y') {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo, deleteSelection]);

  useEffect(() => {
    if (!helpOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setHelpOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [helpOpen]);

  const selectedBlock = useMemo(
    () => editedBlocks.find((block) => block.id === selected) ?? null,
    [editedBlocks, selected],
  );

  // Rings of everything currently selected (multi-select wins). Handed to the
  // stitch view so the hatch shows real regions rather than one outline.
  const selectionRings = useMemo(() => {
    // While dragging outline handles the hatch sits on top of the very area being
    // edited and reads as the block turning dark; the outline is enough there.
    if (nodeEdit) return [];
    const ids = multi.length > 0 ? multi : selected !== null ? [selected] : [];
    if (ids.length === 0) return [];
    return editedBlocks.filter((block) => ids.includes(block.id)).flatMap((block) => block.contour ?? []);
  }, [editedBlocks, multi, selected, nodeEdit]);

  const blockAt = useCallback(
    (point: { x: number; y: number }): string | null => {
      const list = editedBlocks.filter((block) => !hidden.includes(block.id));
      const hit = (block: DesignBlock): boolean =>
        block.paths.some((path) => path.length >= 3 && pointInPolygon(point.x, point.y, path));
      // A placement line and a tack outline enclose the whole patch, so they
      // swallow every click inside it. Look for real sewing first, and only fall
      // back to the outlines when the click landed on nothing else.
      const filled = list.filter((block) => block.kind !== 'placement' && block.kind !== 'tack');
      for (let i = filled.length - 1; i >= 0; i--) {
        if (hit(filled[i]!)) return filled[i]!.id;
      }
      for (let i = list.length - 1; i >= 0; i--) {
        if (hit(list[i]!)) return list[i]!.id;
      }
      return null;
    },
    [editedBlocks, hidden],
  );

  const pickBlock = useCallback(
    (point: { x: number; y: number }, additive = false) => {
      const id = blockAt(point);
      if (!id) {
        clearAllSelection();
        return;
      }
      if (additive) {
        // Shift on the canvas mirrors shift on a row: toggle the block in the
        // multi-selection so 合并 can be reached without hunting for the row.
        setMulti((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
        setSelected(id);
        return;
      }
      // Clicking a block that is already part of a multi-selection takes it out
      // again: grabbing one block too many in a 20-block selection otherwise meant
      // clearing everything and starting over.
      if (multiMode && multi.includes(id)) {
        setMulti((prev) => prev.filter((item) => item !== id));
        if (multi.length <= 1) {
          setMultiMode(false);
          setSelected(null);
        }
        return;
      }
      selectBlock(id);
    },
    [blockAt, multi, multiMode, selectBlock, clearAllSelection],
  );

  // Esc leaves the picking mode without touching any colour.
  useEffect(() => {
    if (!pickingFor) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      pickApply.current = null;
      setPickingFor(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pickingFor]);

  const resetEdits = useCallback(() => {
    pushUndo();
    setColourEdits({});
    setHidden([]);
    setDeleted([]);
    setKinds({});
    setOrder(null);
    setSpots([]);
    setMergedBlocks([]);
    setClones([]);
    setGradientOverrides([]);
    setMulti([]);
  }, []);

  /** "重新算针迿 : keep the colours and names, throw the plan away. */
  const resetPlan = useCallback(() => {
    pushUndo();
    setKinds({});
    setOrder(null);
    setSpots([]);
    setMergedBlocks([]);
    setClones([]);
    setGradientOverrides([]);
    setMulti([]);
    setMenu(null);
    setNotice('已按当前参数重新规划针迹（改色和隐藏保留）');
  }, []);

  /** Swap in one of the six presets and re-plan with it. */
  const usePreset = useCallback(
    (preset: Preset) => {
      pushUndo();
      setOptions((prev) => applyPreset(prev, preset));
      setKinds({});
      setOrder(null);
      setSpots([]);
      setMergedBlocks([]);
      setClones([]);
      setGradientOverrides([]);
      setMulti([]);
      setMenu(null);
      setNotice(`已套用） {preset.label}」：${preset.hint}`);
    },
    [pushUndo],
  );

  /**
   * Shift-click merge: the blocks picked become one block sewn in the colour of
   * the first one picked, with the others hidden. Their paths are simply
   * concatenated, so no geometry is recomputed and nothing moves.
   */
  const mergeSelected = useCallback(() => {
    pushUndo();
    const picked = multi
      .map((id) => editedBlocksRef.current.find((block) => block.id === id))
      .filter((block): block is DesignBlock => block != null);
    if (picked.length < 2) return;
    const first = picked[0]!;
    const merged: DesignBlock = {
      id: `merge:${Date.now().toString(36)}`,
      color: [...first.color] as RGB,
      kind: 'fill',
      paths: picked.flatMap((block) => block.paths),
      area: picked.reduce((sum, block) => sum + block.area, 0),
      top: Math.min(...picked.map((block) => block.top)),
      left: Math.min(...picked.map((block) => block.left)),
      contour: first.contour,
      fillPaths: picked.flatMap((block) => block.fillPaths ?? block.paths),
    };
    setMergedBlocks((prev) => [...prev, merged]);
    setHidden((prev) => [...new Set([...prev, ...picked.map((block) => baseId(block.id))])]);
    setMulti([]);
    setSelected(merged.id);
    // The merged block takes the first picked block's colour by definition'; no
    // name is invented for it, so the notice says what happened instead.
    setNotice(`已合广 ${picked.length} 块为一个色块，颜色取第一块，其余已隐藏`);
  }, [multi]);

  /**
   * Join exactly two adjacent blocks into one two-colour ramp. The blocks are
   * rebuilt from their contours, so the result is real tatami geometry, not a
   * recoloured copy of the old stitches.
   */
  const makeTwoToneGradient = useCallback(() => {
    const picked = multi
      .map((id) => editedBlocksRef.current.find((block) => block.id === id))
      .filter((block): block is DesignBlock => block != null);
    if (picked.length !== 2) {
      setNotice('先按使 Shift 选两块相邻色块，再做渐变提花');
      return;
    }
    if (picked.some((block) => /^(tone|merge|copy):/.test(block.id))) {
      setNotice('只能对普通色块做渐变：合并块、复制块或已经拆好的渐变段请先撤销');
      return;
    }
    const result = twoToneGradientBlocks(picked[0]!, picked[1]!, {
      bands: toneBands,
      style: toneStyle,
      edge: toneEdge,
      mode: toneMode,
      transition: toneTransition / 100,
      ratio: toneRatio,
      pipeline: options,
    });
    if ('failure' in result) {
      const reason =
        result.failure === 'not-adjacent'
          ? '这两块没有挨在一起：渐变需要两块相邻的色块'
          : result.failure === 'same-colour'
            ? '两块颜色几乎一样，做不出渐变'
            : result.failure === 'too-large'
              ? '选区太大，超过 400 × 400 mm，暂不支持'
              : '这两块没有足够的面积做渐变';
      setNotice(reason);
      return;
    }
    pushUndo();
    setGradientOverrides((prev) => [
      ...prev,
      { remove: [baseId(picked[0]!.id), baseId(picked[1]!.id)], blocks: result.blocks },
    ]);
    setMulti(result.blocks.map((block) => block.id));
    setSelected(null);
    setMultiMode(true);
    setNotice(
      `已生成 ${result.blocks.length} 段${toneMode === 'mix' ? '提花混色' : '色阶渐变'}（${toneStyle === 'fan' ? '扇形排线' : '平行排线'}${toneEdge === 'zigzag' ? '，交界锯齿' : ''}），可继续改针法或撤销`,
    );
    setGradientOpen(false);
  }, [multi, options, toneBands, toneStyle, toneEdge, toneMode, toneTransition, toneRatio, pushUndo]);

  /**
   * Copy the selected block: plain offset, mirrored pair, or a 2×2 array.
   *
   * All four land in `clones`, sewn after the original design, so the needle
   * finishes the picture before it starts repeating a piece of it. The gap is
   * 3 mm — enough that satin edges of two copies do not touch.
   */
  const cloneSelected = useCallback(
    (kind: 'copy' | 'array' | 'mirrorX' | 'mirrorY') => {
      const targets =
        multi.length > 1
          ? editedBlocks.filter((block) => multi.includes(block.id))
          : selectedBlock
            ? [selectedBlock]
            : [];
      if (targets.length === 0) {
        setNotice('先点一个色块（房 Ctrl 多选几块），再复制');
        return;
      }
      pushUndo();
      // One group offset, computed over every selected block, so a multi-copy
      // stays a group instead of each piece landing on its neighbour.
      const boxes = targets.map(blockBounds);
      const minX = Math.min(...boxes.map((box) => box.minX));
      const maxX = Math.max(...boxes.map((box) => box.maxX));
      const minY = Math.min(...boxes.map((box) => box.minY));
      const maxY = Math.max(...boxes.map((box) => box.maxY));
      const width = maxX - minX;
      const height = maxY - minY;
      const gap = 30;
      const stamp = Date.now().toString(36);
      const made: DesignBlock[] = [];
      const place = (block: DesignBlock, index: number, offset: { dx?: number; dy?: number; mx?: boolean; my?: boolean }) =>
        cloneBlock(block, {
          id: `copy:${stamp}:${index}`,
          dx: offset.dx,
          dy: offset.dy,
          mirrorX: offset.mx,
          mirrorY: offset.my,
        });
      targets.forEach((block, index) => {
        if (kind === 'copy') {
          made.push(place(block, index, { dx: width + gap }));
        } else if (kind === 'mirrorX') {
          made.push(place(block, index, { mx: true, dx: width + gap }));
        } else if (kind === 'mirrorY') {
          made.push(place(block, index, { my: true, dy: -(height + gap) }));
        } else {
          made.push(place(block, index * 4 + 1, { dx: width + gap }));
          made.push(place(block, index * 4 + 2, { dy: -(height + gap) }));
          made.push(place(block, index * 4 + 3, { dx: width + gap, dy: -(height + gap) }));
        }
      });
      setClones((prev) => [...prev, ...made]);
      setSelected(made[0]!.id);
      const count = targets.length;
      setNotice(
        kind === 'array'
          ? `已复制 ${count} 块 × 4：多出 ${made.length} 块，放在右侧下方`
          : kind === 'copy'
            ? `已复制 ${count} 块，放在原块右侧 3 mm`
            : kind === 'mirrorX'
              ? `已左右镜像复制 ${count} 块，贴在原块右侧`
              : `已上下镜像复制 ${count} 块，贴在原块下方`,
      );
    },
    [editedBlocks, multi, selectedBlock, pushUndo],
  );

  /** Manual mode: freeze the current selection into a block with its own colour. */  const addManualRegion = useCallback(() => {
    if (!loaded || !maskPatch || maskPatch.count === 0) return;
    const id = `manual:${manualBlocks.length}:${Date.now().toString(36)}`;
    const block = blockFromMask(
      id,
      maskPatch,
      loaded.image.width,
      loaded.image.height,
      manualColour,
      'fill',
      {
        designWidthMm: options.designWidthMm,
        stitchLengthMm: options.stitchLengthMm,
        rowSpacingMm: options.rowSpacingMm,
        angleDeg: options.angleDeg,
        outline: options.outline,
        underlay: options.underlay,
        simplifyTolerance: options.simplifyTolerance,
        trimThresholdMm: options.trimThresholdMm,
      },
    );
    if (!block) {
      setNotice('这块选得太小（或全被裁掉），换个位置、调低容差再点一欿');
      return;
    }
    setManualBlocks((prev) => [...prev, block]);
    setClearToken((value) => value + 1);
    setSelected(block.id);
    setNotice(`已加入第 ${manualBlocks.length + 1} 块，颜色 ${rgbToHex(manualColour)}`);
  }, [loaded, maskPatch, manualColour, manualBlocks.length, options]);

  /** Handles shown in the preview: the live drag wins over the stored outline. */
  const nodeBase = useMemo<HandleNode[] | null>(() => {
    if (!nodeEdit) return null;
    const contour = selectedBlock?.contour?.[0];
    if (!contour || contour.length < 3) return null;
    // A traced outline has hundreds of points; only a handful get handles. The
    // drag then indexes this thinned list, not the raw contour.
    return handlePoints(contour, 28);
  }, [nodeEdit, selectedBlock]);

  const reshapeNodes = nodePoints && nodePoints.length >= 3 ? nodePoints : nodeBase;
  const nodeCurve = useMemo(
    () => (nodeEdit && reshapeNodes && reshapeNodes.length >= 3 ? sampleNodePath(reshapeNodes) : null),
    [nodeEdit, reshapeNodes],
  );

  /** Latest dragged outline; a ref because pointer-up lands in the same tick. */
  const nodePointsRef = useRef<HandleNode[] | null>(null);

  const dragNode = useCallback(
    (index: number, point: Pt) => {
      const base = nodePointsRef.current ?? nodePoints ?? nodeBase;
      if (!base) return;
      const next = base.map((node, i) =>
        i === index ? { ...node, x: Math.round(point.x), y: Math.round(point.y) } : node,
      );
      nodePointsRef.current = next;
      setNodePoints(next);
    },
    [nodePoints, nodeBase],
  );

  /**
   * Double-click on an outline segment: insert a node there. It starts as a
   * corner (no curve tension yet) and follows the pointer on the next drag.
   */
  const addNode = useCallback(
    (index: number, point: Pt) => {
      const base = nodePointsRef.current ?? nodePoints ?? nodeBase;
      if (!base) return;
      const next = [...base.slice(0, index + 1), { x: Math.round(point.x), y: Math.round(point.y), smooth: false }, ...base.slice(index + 1)];
      nodePointsRef.current = next;
      setNodePoints(next);
      setNotice('已插入节点：拖动它改形状，松手按新轮廓重绿');
    },
    [nodePoints, nodeBase],
  );

  /**
   * Drop of a dragged node: re-sew this block from the edited outline.
   *
   * The outline is in machine units', so it goes back through the pipeline's own
   * projection into a pixel mask and then through the shared classifier/sewer —    * an edited region must not end up sewn differently from a recognized one.
   */
  const commitNodes = useCallback(() => {
    const points = nodePointsRef.current ?? nodePoints;
    if (!points || !selectedBlock || !loaded) return;
    const projection = {
      width: loaded.image.width,
      height: loaded.image.height,
      designWidthMm: options.designWidthMm,
    };
    const pixels = toPixels(sampleNodePath(points), projection);
    const mask = maskFromPolygon(pixels, projection.width, projection.height);
    const patch = patchBounds(mask, projection.width, projection.height);
    if (patch.count < 12) {
      setNotice('新轮廓太小了，重绣出来是空白，撤销或再拖大一炿');
      return;
    }
    const rebuilt = blockFromMask(
      selectedBlock.id,
      patch,
      projection.width,
      projection.height,
      selectedBlock.color,
      selectedBlock.kind,
      {
        designWidthMm: options.designWidthMm,
        stitchLengthMm: options.stitchLengthMm,
        rowSpacingMm: options.rowSpacingMm,
        angleDeg: options.angleDeg,
        outline: options.outline,
        underlay: options.underlay,
        simplifyTolerance: options.simplifyTolerance,
        trimThresholdMm: options.trimThresholdMm,
      },
    );
    if (!rebuilt) {
      setNotice('这块按新轮廓重绣失败，撤销再试');
      return;
    }
    pushUndo();
    setReshaped((prev) => ({ ...prev, [selectedBlock.id]: rebuilt }));
    // Keep the same handle set after the rebuild. Re-deriving it from the new
    // contour re-samples the outline, so handles jump or vanish right under the
    // cursor and the shape looks like it lost the other nodes.
    nodePointsRef.current = points;
    setNodePoints(points);
    setNotice(`已按新轮廓重绣这一块（${rebuilt.paths.length} 条路径）`);
  }, [nodePoints, selectedBlock, loaded, options, pushUndo]);

  /** PS-style corner/smooth toggle: change the node and re-sew at once. */
  const toggleNodeSmooth = useCallback(
    (index: number) => {
      const base = nodePointsRef.current ?? nodePoints ?? nodeBase;
      const node = base?.[index];
      if (!base || !node) return;
      const next = base.map((item, i) => (i === index ? { ...item, smooth: !item.smooth } : item));
      nodePointsRef.current = next;
      setNodePoints(next);
      commitNodes();
      setNotice(next[index]!.smooth ? '节点改为平滑（曲线通过）' : '节点改为尖角（直线通过）');
    },
    [nodePoints, nodeBase, commitNodes],
  );

  /** Delete removes the hovered handle and re-sews, same path as a drag drop. */
  useEffect(() => {
    if (!nodeEdit) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (hoverNode === null) return;
      const points = nodePointsRef.current ?? nodePoints;
      if (!points || points.length <= 3) {
        setNotice('至少保留 3 个节炿');
        return;
      }
      event.preventDefault();
      const next = points.filter((_, index) => index !== hoverNode);
      nodePointsRef.current = next;
      setNodePoints(next);
      setHoverNode(null);
      commitNodes();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nodeEdit, hoverNode, nodePoints, commitNodes]);

  const clearSelection = useCallback(() => {
    setClearToken((value) => value + 1);
    setMaskPatch(emptyPatch(loaded?.image.width ?? 1, loaded?.image.height ?? 1));
  }, [loaded]);

  /** "智能再生囿 : drop the hand order and let the planner sort everything again. */
  const regenerate = useCallback(() => {
    pushUndo();
    setOrder(null);
    setMenu(null);
  }, []);

  const setKind = useCallback((id: string, target: ConvertTarget) => {
    // Satin walks the outer ring with a narrow zigzag. On a fat block or one with
    // holes that turns into chords across the whole shape ("乱线"), so refuse the
    // conversion instead of silently producing a mess.
    if (target === 'satin') {
      const block = editedBlocks.find((item) => item.id === id);
      if (block && !canSewSatin(block)) {
        setNotice('这块太宽或有内孔：包针会横跨整块。窄板 轮廓用包针，大块用填充或轮廓线');
        setMenu(null);
        return;
      }
    }
    pushUndo();
    // The manual order is keyed by source id, and the parts of a converted patch
    // inherit it through `baseId`, so nothing else has to move.
    setKinds((prev) => ({ ...prev, [id]: target }));
    setMenu(null);
  }, [editedBlocks, pushUndo, setNotice, setMenu]);

  /**
   * Apply a needle to every selected block, not just the one under the cursor.
   *
   * Re-typing lettering by hand means thirty clicks otherwise, and lettering is
   * exactly the case where the classifier keeps guessing "fill".
   */
  /** Colour of the artwork under a machine-space point, or null off the image. */
  const colourAt = useCallback(
    (point: { x: number; y: number }): RGB | null => {
      if (!result || !loaded) return null;
      const src = result.source;
      const scale = (options.designWidthMm * 10) / src.width;
      if (scale <= 0) return null;
      const px = Math.round(point.x / scale + src.width / 2) + src.crop.x;
      const py = Math.round(-point.y / scale + src.height / 2) + src.crop.y;
      const image = loaded.image;
      if (px < 0 || py < 0 || px >= image.width || py >= image.height) return null;
      const offset = (py * image.width + px) * 4;
      if ((image.data[offset + 3] ?? 0) < 24) return null;
      return [image.data[offset] ?? 0, image.data[offset + 1] ?? 0, image.data[offset + 2] ?? 0];
    },
    [result, loaded, options.designWidthMm],
  );

  /** Colour of the nearest already-sewn block, for gaps over a knocked-out area. */
  const nearestColour = useCallback(
    (point: { x: number; y: number }): RGB | null => {
      let best: RGB | null = null;
      let bestDistance = Infinity;
      for (const block of editedBlocks) {
        for (const path of block.paths) {
          for (const vertex of path) {
            const dx = vertex.x - point.x;
            const dy = vertex.y - point.y;
            const distance = dx * dx + dy * dy;
            if (distance < bestDistance) {
              bestDistance = distance;
              best = block.color;
            }
          }
        }
      }
      return best;
    },
    [editedBlocks],
  );

  /** Plug a gap: a small hatched disc in the artwork's own colour at that spot. */
  const addSpot = useCallback(
    (point: { x: number; y: number }, colour?: RGB) => {
      const rgb = colour ?? colourAt(point) ?? nearestColour(point);
      if (!rgb) return;
      const id = `spot:${Date.now().toString(36)}:${spots.length}`;
      setSpots((prev) => [...prev, makeSpotBlock(id, point.x, point.y, rgb)]);
      setMenu(null);
      // A block that was just added has to be visible as a row straight away, so
      // the operator can see where it landed in the sewing order and rename it.
      setSelected(id);
      setBlockTab('all');
      window.requestAnimationFrame(() => {
        blockRefs.current.get(id)?.scrollIntoView({ block: 'nearest' });
      });
    },
    [colourAt, nearestColour, spots.length],
  );

  const moveBlock = useCallback(
    (id: string, direction: -1 | 1) => {
      if (!result) return;
      pushUndo();
      // A converted patch is three rows that must travel together, so the order
      // is a list of *base* ids: every part of one block shares its rank.
      const source = order ?? result.blocks.map((block) => block.id);
      const bases = [...new Set(source.map(baseId))];
      const index = bases.indexOf(baseId(id));
      if (index < 0) return;
      const colourOf = new Map<string, string>();
      for (const block of editedBlocks) {
        const key = baseId(block.id);
        if (!colourOf.has(key)) colourOf.set(key, colorKey(block.color));
      }
      let target = index + direction;
      if (target < 0 || target >= bases.length) {
        // The rows are renumbered after every move, so a dead button looks like a
        // broken one: say why nothing happened.
        setNotice(direction < 0 ? '已经是最早绣的，不能再提前' : '已经是最晚绣的，不能再推后');
        return;
      }
      // Swapping two blocks that share a colour changes the needle path but not a
      // single stitch of the picture, so the button reads as dead. Step past the
      // whole same-colour run and land where the order is actually visible — and
      // past hidden blocks too: they are not sewn at all, so a swap with one shows
      // nothing on screen either.
      const skipped = new Set<string>();
      const hiddenSet = new Set(hidden);
      const key = colourOf.get(baseId(id));
      while (
        target >= 0 &&
        target < bases.length &&
        (mergeSameColors && colourOf.get(bases[target] ?? '') === key || hiddenSet.has(bases[target] ?? ''))
      ) {
        skipped.add(bases[target] ?? '');
        target += direction;
      }
      if (target < 0 || target >= bases.length) {
        setNotice(
          skipped.size > 0
            ? '这一侧只剩同色或已隐藏的色块，换序看不到变化'
            : direction < 0
              ? '已经是最早绣的，不能再提剿'
              : '已经是最晚绣的，不能再推吿',
        );
        return;
      }
      const next = [...bases];
      const [moved] = next.splice(index, 1);
      if (moved === undefined) return;
      next.splice(target, 0, moved);
      setOrder(next);

      // The row labels renumber by position, so confirm what actually moved.
      const labelOf = (base: string) => names[base] ?? `色块 ${bases.indexOf(base) + 1}`;
      const skippedNote = skipped.size > 0 ? `（跳过 ${skipped.size} 个同色或隐藏的）` : '';
      setNotice(
        `「${labelOf(baseId(id))}」缝绣顺序${direction < 0 ? '提前' : '推后'}一位，与「${labelOf(bases[target] ?? '')}」交换了位置${skippedNote}`,
      );
    },
    [order, result, editedBlocks, mergeSameColors, pushUndo, names, hidden],
  );

  /**
   * Drop one block onto another to take its place in the sewing order. The arrow
   * buttons step one row at a time; dragging is for "move this to the back".
   */
  const reorderBlock = useCallback(
    (fromId: string, toId: string) => {
      if (!result) return;
      const source = order ?? result.blocks.map((block) => block.id);
      const bases = [...new Set(source.map(baseId))];
      const from = bases.indexOf(baseId(fromId));
      const to = bases.indexOf(baseId(toId));
      if (from < 0 || to < 0 || from === to) return;
      pushUndo();
      const next = [...bases];
      const [moved] = next.splice(from, 1);
      if (moved === undefined) return;
      next.splice(to, 0, moved);
      setOrder(next);
      const labelOf = (base: string) => names[base] ?? `色块 ${bases.indexOf(base) + 1}`;
      setNotice(`「${labelOf(moved)}」缝绣顺序第 ${to + 1} 位（1 最早），原来第 ${from + 1} 位`);
    },
    [order, result, pushUndo, names],
  );

  useEffect(() => {
    if (!loaded) return;
    setBusy(true);
    const timer = setTimeout(() => {
      try {
        const next = imageToPattern(loaded.image, options);
        (window as unknown as { __drawfew?: unknown }).__drawfew = {
          width: loaded.image.width,
          height: loaded.image.height,
          options,
          blocks: next.blocks.length,
          threads: next.pattern.threads.length,
          stats: next.stats,
          source: next.source,
        };
        setResult(next);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [loaded, options]);

  // Animation: advance the visible fraction of the stitch list over time.
  useEffect(() => {
    if (!playing || !stitchPattern) return;
    let raf = 0;
    let last = performance.now();
    const total = stitchPattern.stitches.length;
    const durationMs = Math.min(9000, Math.max(1200, total * 0.9)) / playbackSpeed;
    const step = (now: number) => {
      const dt = now - last;
      last = now;
      let done = false;
      setProgress((prev) => {
        const next = prev + dt / durationMs;
        if (next >= 1) done = true;
        return Math.min(1, next);
      });
      if (done) {
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, stitchPattern, playbackSpeed]);

  const startPlay = useCallback(() => {
    setProgress(0);
    setPlaying(true);
  }, []);

  const togglePlay = useCallback(() => {
    if (!playing && progress >= 1) setProgress(0);
    setPlaying(!playing);
  }, [playing, progress]);

  const stepBy = useCallback(
    (stitches: number) => {
      const total = stitchPattern?.stitches.length ?? 0;
      if (total === 0) return;
      setPlaying(false);
      setProgress((prev) => Math.min(1, Math.max(0, prev + stitches / total)));
    },
    [stitchPattern],
  );

  // Holding ◀ or ▿ walks the needle: one step on press, then a pause and a steady
  // repeat. Tapping 4,000 times to follow a fill was the reason nobody used it.
  // The repeat rate follows the playback speed, so ×5 scrubs five times faster.
  const holdRef = useRef<{ delay: number | null; repeat: number | null }>({ delay: null, repeat: null });
  const stopHold = useCallback(() => {
    if (holdRef.current.delay !== null) window.clearTimeout(holdRef.current.delay);
    if (holdRef.current.repeat !== null) window.clearInterval(holdRef.current.repeat);
    holdRef.current = { delay: null, repeat: null };
  }, []);
  const startHold = useCallback(
    (direction: number) => {
      stopHold();
      stepBy(direction);
      holdRef.current.delay = window.setTimeout(() => {
        holdRef.current.repeat = window.setInterval(
          () => stepBy(direction),
          Math.max(8, Math.round(60 / playbackSpeed)),
        );
      }, Math.max(80, Math.round(320 / playbackSpeed)));
    },
    [stepBy, stopHold, playbackSpeed],
  );
  useEffect(() => stopHold, [stopHold]);

  // Space plays/pauses and the arrows step one stitch: checking a single stitch
  // by dragging the scrub bar was too coarse a way to find a bad one.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const onScrub = target instanceof HTMLInputElement && target.type === 'range';
      if (
        !onScrub &&
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (event.code === 'Space') {
        event.preventDefault();
        togglePlay();
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepBy(-1);
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepBy(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepBy, togglePlay]);

  const exportOne = useCallback(
    (format: FormatId) => {
      if (!stitchPattern) return;
      try {
        const bytes = encodePattern(stitchPattern, format);
        void saveBytes(bytes, suggestFileName(name || 'drawfew', format));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [stitchPattern, name],
  );

  const exportAll = useCallback(() => {
    if (!stitchPattern) return;
    try {
      const files = FORMAT_ORDER.map((format) => ({
        name: suggestFileName(name || 'drawfew', format),
        data: encodePattern(stitchPattern, format),
      }));
      void saveManyFiles(files);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [stitchPattern, name]);


  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const item = Array.from(event.clipboardData?.items ?? []).find((i) => i.type.startsWith('image/'));
      if (item) void accept(item.getAsFile() ?? undefined);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [accept]);

  // Statistics come from the composition so hiding a block or recolouring two
  // blocks into one updates the numbers; the pipeline timing is still its own.
  /**
   * Statistics for an imported file.
   *
   * Only what the file actually contains: a DST knows its stitches and its colour
   * changes, and nothing about patches, thread families or how long it took us to
   * read it. Unknown numbers are zero rather than invented.
   */
  const importedStats = useMemo(() => {
    if (!imported || !importedPattern) return null;
    const stitches = importedPattern.stitches;
    const box = boundsOf(stitches);
    let travel = 0;
    let px = 0;
    let py = 0;
    for (const stitch of stitches) {
      if (stitch.command === CMD.JUMP) {
        travel += Math.hypot(stitch.x - px, stitch.y - py);
        px = stitch.x;
        py = stitch.y;
      } else if (stitch.command === CMD.STITCH) {
        px = stitch.x;
        py = stitch.y;
      }
    }
    return {
      widthMm: (box.maxX - box.minX) / 10,
      heightMm: (box.maxY - box.minY) / 10,
      stitchCount: stitches.filter((s) => s.command === CMD.STITCH).length,
      colorCount: importedPattern.threads.length,
      colorChanges: stitches.filter((s) => s.command === CMD.COLOR_CHANGE).length,
      stops: stitches.filter((s) => s.command === CMD.STOP).length,
      trims: stitches.filter((s) => s.command === CMD.TRIM).length,
      jumps: stitches.filter((s) => s.command === CMD.JUMP).length,
      travelMm: travel / 10,
      patches: 0,
      ms: 0,
      minFeatureMm: 0,
      suggestedWidthMm: 0,
      blocks: [] as { id: string; stitches: number }[],
    };
  }, [imported, importedPattern]);

  const stats = useMemo(() => {
    if (importedStats) return importedStats;
    // In manual mode there may be no pipeline result at all (or an old one), so
    // the composition is the only source of truth. The detail measurement comes
    // from the segmentation, so it is carried over rather than recomposed.
    if (!composed) return null;
    if (!result && mode === 'auto') return null;
    return {
      ...composed.stats,
      ms: result?.stats.ms ?? 0,
      minFeatureMm: result?.stats.minFeatureMm ?? 0,
      suggestedWidthMm: result?.stats.suggestedWidthMm ?? 0,
    };
  }, [result, composed, mode, importedStats]);

  const threads = stitchPattern?.threads ?? [];
  const filled = loaded !== null;

  /** Thread rows are one per needle; the colour they carry names the family. */
  const threadRows = useMemo(
    () =>
      threads.map((thread, index) => {
        const key = colorKey(thread.rgb);
        const threadOf = composed?.blockThreads;
        const family = editedBlocks.filter((block) =>
          threadOf ? threadOf[baseId(block.id)] === thread.index : colorKey(block.color) === key,
        );
        return { index, thread, key, count: family.length };
      }),
    [threads, editedBlocks, composed],
  );

  /**
   * Thread rows select like block rows: Ctrl toggles, Shift selects a range.
   * The block selection follows the threads so the canvas shows what is meant.
   */
  const pickThread = useCallback(
    (rowIndex: number, rgb: RGB, ctrl: boolean, shift: boolean) => {
      const row = threadRows[rowIndex];
      if (!row) return;
      let next: number[];
      if (shift && threadAnchor.current !== null) {
        const low = Math.min(threadAnchor.current, rowIndex);
        const high = Math.max(threadAnchor.current, rowIndex);
        next = threadRows.slice(low, high + 1).map((_, offset) => low + offset);
      } else if (ctrl) {
        next = threadSel.includes(rowIndex)
          ? threadSel.filter((item) => item !== rowIndex)
          : [...threadSel, rowIndex];
        threadAnchor.current = rowIndex;
      } else {
        next = [rowIndex];
        threadAnchor.current = rowIndex;
      }
      setThreadSel(next);
      if (next.length === 1 && !ctrl && !shift) {
        selectColourFamily(rgb, row.thread.index);
        return;
      }
      const threadOf = composed?.blockThreads;
      const ids = editedBlocks
        .filter((block) => {
          const threadIndex = threadOf?.[baseId(block.id)];
          if (threadIndex !== undefined) {
            return next.some((item) => threadRows[item]?.thread.index === threadIndex);
          }
          return next.some((item) => colorKey(block.color) === colorKey(threadRows[item]?.thread.rgb ?? [0, 0, 0]));
        })
        .map((block) => block.id);
      setMulti(ids);
      setSelected(null);
      setNotice(
        next.length > 1 ? `已选中 ${next.length} 条线色） {ids.length} 块` : `已选中 ${rgbToHex(rgb)} 的 ${ids.length} 块`,
      );
    },
    [threadRows, threadSel, composed, editedBlocks, selectColourFamily],
  );

  /** Merge selected threads onto the first thread's colour (one undo step'). */
  const mergeThreads = useCallback(() => {
    if (threadSel.length < 2) return;
    const first = threadRows[threadSel[0]!];
    if (!first) return;
    const rgb = first.thread.rgb;
    const threadOf = composed?.blockThreads;
    pushUndo();
    setColourEdits((prev) => {
      const next = { ...prev };
      for (const rowIndex of threadSel.slice(1)) {
        const row = threadRows[rowIndex];
        if (!row) continue;
        for (const block of editedBlocks) {
          const threadIndex = threadOf?.[baseId(block.id)];
          const match =
            threadIndex !== undefined
              ? threadIndex === row.thread.index
              : colorKey(block.color) === colorKey(row.thread.rgb);
          if (match) next[block.id] = rgb;
        }
      }
      return next;
    });
    setThreadSel([]);
    setNotice(`已把 ${threadSel.length} 条线色并制 ${rgbToHex(rgb)}（Ctrl+Z 可撤销；中间隔着别的颜色时仍会是两段线）`);
  }, [threadSel, threadRows, composed, editedBlocks, pushUndo]);

  const blockRows = useMemo(() => {
    const counts = new Map(composed?.stats.blocks.map((block) => [block.id, block.stitches]) ?? []);
    // A manual order is a list of base blocks (a converted patch is one base with
    // several parts). Sorting the rows by it is what makes the list actually read
    // top-to-bottom in sewing order — without this, moving a row only changed the
    // needle path and the numbers looked stuck.
    let rows = editedBlocks;
    if (order) {
      const rank = new Map<string, number>();
      order.forEach((id, index) => rank.set(baseId(id), index));
      rows = [...editedBlocks].sort(
        (a, b) => (rank.get(baseId(a.id)) ?? Number.MAX_SAFE_INTEGER) - (rank.get(baseId(b.id)) ?? Number.MAX_SAFE_INTEGER),
      );
    }
    return rows.map((block) => ({
      block,
      stitches: counts.get(block.id) ?? 0,
      hidden: hidden.includes(block.id),
    }));
  }, [editedBlocks, composed, hidden, order]);

  /** Row number doubles as the sewing order, so the list reads top to bottom. */
  const orderIndex = useMemo(() => {
    const map = new Map<string, number>();
    blockRows.forEach((row, index) => map.set(row.block.id, index + 1));
    return map;
  }, [blockRows]);

  /** A row's display name: the operator's own, or a stable default. */
  const nameOf = useCallback(
    (block: DesignBlock) => {
      const custom = names[baseId(block.id)];
      if (custom) return custom;
      const spot = spots.findIndex((item) => item.id === block.id);
      if (spot >= 0) return `补块 ${spot + 1}`;
      // The kind is already a tag on the row, so the name only has to identify
      // the block — repeating "填充 3" next to a 填充 tag read as noise.
      return `色块 ${orderIndex.get(block.id) ?? ''}`.trim();
    },
    [names, spots, orderIndex],
  );

  /** Folders for the grouped view, in sewing order, empty ones dropped. */
  const blockGroups = useMemo(() => {
    const buckets = new Map<string, typeof blockRows>();
    for (const row of blockRows) {
      const key = groupKey(row.block);
      const bucket = buckets.get(key);
      if (bucket) bucket.push(row);
      else buckets.set(key, [row]);
    }
    return GROUP_ORDER.filter((key) => buckets.has(key)).map((key) => ({
      key,
      label: groupLabel(key),
      rows: buckets.get(key) ?? [],
    }));
  }, [blockRows]);

  /**
   * The list reads bottom-up: row 1 is sewn first and sits at the bottom, the way
   * a layer stack reads. `order` and the needle use the original top-down array;
   * only presentation flips. Shift-range selection follows the flipped order.
   */
  const displayRows = useMemo(() => [...blockRows].reverse(), [blockRows]);
  const displayGroups = useMemo(
    () =>
      blockTab === 'all'
        ? [{ key: '', label: '', rows: displayRows }]
        : blockGroups.map((group) => ({ ...group, rows: [...group.rows].reverse() })),
    [blockTab, blockGroups, displayRows],
  );
  /** Rows in the order the list currently shows them, for shift-range selection. */
  const listedRows = useMemo(
    () => displayGroups.flatMap((group) => group.rows),
    [displayGroups],
  );

  /**
   * Playback state per row: which blocks the needle has finished, which one it is
   * sewing, and which are still waiting. Only meaningful while a run is in flight
   * (or the scrub bar is parked mid-design).
   */
  const playIndex = Math.round(progress * (stitchPattern?.stitches.length ?? 0));
  const showPlayState = playing || (progress > 0 && progress < 1);
  const sewStateOf = (id: string): 'done' | 'sewing' | 'pending' | null => {
    if (!showPlayState) return null;
    const range = composed?.blockRanges[id];
    if (!range) return null;
    if (playIndex >= range.end) return 'done';
    if (playIndex >= range.start) return 'sewing';
    return 'pending';
  };

  const summary = useMemo(() => {
    if (!stats) return null;
    const lines = [
      `${decimal(stats.widthMm, 1)} × ${decimal(stats.heightMm, 1)} mm`,
      `${stats.stitchCount.toLocaleString()} 针`,
      `${stats.colorCount} 色`,
      `${stats.colorChanges} 次换色`,
      `预计车缝 ${Math.max(1, Math.round(sewingMinutes(stats.stitchCount, stats.colorChanges, stats.trims, stats.stops, spm)))} 分钟（${spm} 针/分）`,
      imported ? `已导入 ${imported.name}） {imported.format.toUpperCase()}）` : `${stats.ms} ms`,
    ];
    if (stats.patches > 0) lines.push(`${stats.patches} 块贴帿 · ${stats.stops} 次停机`);
    if (stats.stitchCount > 150_000) lines.push('针数过多：预览已自动简化（关针孿 仿真），导出仍是完整针数');
    lines.push(`空走 ${decimal(stats.travelMm, 0)} mm · ${stats.jumps} 次跳针 · ${stats.trims} 次剪线`);
    if (hidden.length > 0) lines.push(`${hidden.length} 个色块已隐藏`);
    return lines;
  }, [stats, hidden.length, imported, spm]);

  /** Run one hand edit against the current stitch list. */


  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <div>
            <h1>DrawFew</h1>
            <p>图片 → 刺绣文件 · 8 种格式</p>
          </div>
        </div>
        <div className="topbar-actions">
          <input
            className="name-input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="文件名称"
            aria-label="文件名称"
          />
          <button className="ghost help-btn" onClick={() => setHelpOpen(true)} title="主要功能速查（Esc 关闭）">
            帮助
          </button>
          <button className="ghost" onClick={exportAll} disabled={!stitchPattern}>
            导出全部
          </button>
          {FORMAT_ORDER.map((format) => (
            <button
              key={format}
              className="format-btn"
              onClick={() => exportOne(format)}
              disabled={!stitchPattern}
              title={getFormatInfo(format).description}
            >
              {format.toUpperCase()}
            </button>
          ))}
        </div>
      </header>

      <main
        className="workspace"
        style={{ ['--side-width' as string]: `${sideWidth}px` } as React.CSSProperties}
      >
        <aside
          className="panel controls"
          onClick={(event) => {
            // Collapse a section by clicking its heading. The class lives on the
            // DOM node only; React never rewrites it because className is static.
            const head = (event.target as HTMLElement).closest('h2');
            const group = head?.parentElement;
            if (!head || !group?.classList.contains('group')) return;
            group.classList.toggle('is-collapsed');
          }}
        >
          <section
            className={`dropzone${dragging.current ? ' is-dragging' : ''}${filled ? ' has-image' : ''}`}
            onDragOver={(event) => {
              event.preventDefault();
              dragging.current = true;
            }}
            onDragLeave={() => {
              dragging.current = false;
            }}
            onDrop={(event) => {
              event.preventDefault();
              dragging.current = false;
              void accept(event.dataTransfer.files[0]);
            }}
          >
            {loaded ? (
              <img src={loaded.previewUrl} alt="源图预览" />
            ) : (
              <div className="dropzone-empty">
                <strong>拖入图片</strong>
                <span>或点击选择 / Ctrl+V 粘贴</span>
                <span className="dropzone-hint">也能拖入 .DST 绣花文件，直接看针迹</span>
              </div>
            )}
            <input
              type="file"
              accept="image/*,.dst,.DST"
              onChange={(event) => void accept(event.target.files?.[0])}
              aria-label="选择图片或绣花文件"
            />
          </section>

          <div className="group">
            <h2>成品</h2>
            <Slider label="成品宽度" unit="mm" value={options.designWidthMm} min={30} max={200} step={5} onChange={(v) => patch('designWidthMm', v)} />
            <p className="hint-line">整幅成品的物理宽度；高度按原图比例。</p>
          </div>

          <div className="group">
            <h2>工作模式</h2>
            <div className="tab-row">
              <button
                className={`tab-chip${mode === 'auto' ? ' active' : ''}`}
                onClick={() => setMode('auto')}
                title="自动分割色块，再做修政"
              >
                智能识别
              </button>
              <button
                className={`tab-chip${mode === 'manual' ? ' active' : ''}`}
                onClick={() => {
                  setMode('manual');
                  // The editor lives on the 原图 tab: it is where the operator
                  // picks pixels. 针迹预览 stays available to check the result.
                  setTab('source');
                }}
                title="自己用魔棿 画笔选区域，颜色自己宿"
              >
                手动选区
              </button>
            </div>
            {mode === 'manual' && (
              <>
                <p className="hint-line">在左边图上圈区域，颜色不必等于图里的颜色。</p>
                <div className="tab-row">
                  {([
                    ['smart', '点填'],
                    ['wand', '魔棒'],
                    ['box', '框选'],
                    ['brush', '画笔'],
                    ['eraser', '橡皮'],
                  ] as [ManualTool, string][]).map(([id, label]) => (
                    <button
                      key={id}
                      className={`tab-chip${tool === id ? ' active' : ''}`}
                      onClick={() => setTool(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {tool === 'wand' && (
                  <Slider label="容差" value={tolerance} min={2} max={60} step={1} onChange={setTolerance} />
                )}
                {tool === 'smart' && (
                  <Slider label="容差" value={tolerance} min={2} max={60} step={1} onChange={setTolerance} />
                )}
                {tool === 'smart' && (
                  <Slider
                    label="边缘敏感庿"
                    value={edgeSensitivity}
                    min={10}
                    max={95}
                    step={5}
                    onChange={setEdgeSensitivity}
                  />
                )}
                {tool === 'smart' && (
                  <Toggle
                    label="连孔一起绣"
                    hint="关掉时保留中间的孔洞（眼睛、高光）"
                    checked={ignoreHoles}
                    onChange={setIgnoreHoles}
                  />
                )}
                {tool === 'wand' && (
                  <Slider
                    label="边缘光滑"
                    value={edgeSmooth}
                    min={0}
                    max={3}
                    step={1}
                    onChange={setEdgeSmooth}
                  />
                )}
                {tool !== 'wand' && tool !== 'smart' && tool !== 'box' && (
                  <Slider label="笔刷半径" value={brush} min={4} max={80} step={2} unit="px" onChange={setBrush} />
                )}
                <Field label="这块的颜色">
                  <input
                    className="swatch-input"
                    type="color"
                    value={rgbToHex(manualColour)}
                    onChange={(event) => setManualColour(hexToRgb(event.target.value))}
                  />
                  <HexField rgb={manualColour} onCommit={setManualColour} ariaLabel="手动区域颜色的十六进制值" />
                </Field>
                <button
                  className="ghost small primary"
                  onClick={addManualRegion}
                  disabled={!maskPatch || maskPatch.count === 0}
                  title="把当前选区变成一块绣花区埿"
                >
                  加入设计（{maskPatch?.count ?? 0} px）
                </button>
                {loaded && maskPatch && maskPatch.count > 0 && (
                  <MaskPreview
                    image={loaded.image}
                    patch={maskPatch}
                    colour={manualColour}
                    options={options}
                  />
                )}
                <button className="ghost small" onClick={clearSelection} disabled={!maskPatch}>
                  清空选区
                </button>
                <button
                  className="ghost small"
                  onClick={() => {
                    setManualBlocks([]);
                    clearSelection();
                  }}
                  disabled={manualBlocks.length === 0}
                >
                  清空全部手动块（{manualBlocks.length}）                 </button>
              </>
            )}
          </div>

          <div className="group">
            <h2>
              针法方案
              {matchPreset(options) === null && <span className="badge-manual">自定义</span>}
            </h2>
            <div className="preset-row">
              {PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  className={`preset-chip${matchPreset(options) === preset.id ? ' active' : ''}`}
                  onClick={() => usePreset(preset)}
                  title={preset.hint}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <p className="hint-line">
              {PRESETS.find((preset) => preset.id === matchPreset(options))?.hint ??
                '当前参数是手动改过的组合'}
            </p>
            <button className="ghost small" onClick={resetPlan} title="保留改色和隐藏，按当前参数重排针迹">
              重新算针迹
            </button>
          </div>

          <div className="group">
            <h2>图像处理</h2>
            <Slider label="保留颜色数" value={options.maxColors} min={2} max={24} step={1} onChange={(v) => patch('maxColors', v)} />
            {stats && (
              <p className="hint-line">
                实际用到 {stats.colorCount} 色
                {stats.colorCount < options.maxColors
                  ? '（图里只有这么多）'
                  : stats.colorCount > options.maxColors
                    ? '（改色后超出，可再调低）'
                    : ''}
              </p>
            )}
            {imported ? (
              <>
                <Slider
                  label="导入缩放"
                  unit="%"
                  hint="按比例缩小导入的针迹，导出也按这个尺寸；只改比例，不改针敿"
                  value={importScale}
                  min={10}
                  max={100}
                  step={5}
                  onChange={setImportScale}
                />
                <p className="hint-line">
                  当前 {decimal(importedStats?.widthMm ?? 0, 1)} × {decimal(importedStats?.heightMm ?? 0, 1)} mm
                </p>
              </>
            ) : null}
            <Slider label="降噪强度" value={options.smoothPasses} min={0} max={3} step={1} onChange={(v) => patch('smoothPasses', v)} />
            <Toggle
              label="图像预处理"
              hint="自动色阶 + 保边平滑，照片不碎成噪点"
              checked={options.preprocess}
              onChange={(v) => patch('preprocess', v)}
            />
            <Slider
              label="合并相近色"
              hint="两个色差小于它的颜色并成一个，省一次换色"
              value={options.minColourDelta}
              min={0}
              max={20}
              step={1}
              onChange={(v) => patch('minColourDelta', v)}
            />
            <Field label="背景">
              <select
                value={options.background}
                onChange={(event) => patch('background', event.target.value as PipelineOptions['background'])}
              >
                <option value="auto">自动去背景</option>
                <option value="white">按白色去背景</option>
                <option value="off">保留背景</option>
              </select>
            </Field>
            {result && (
              <p className="hint-line">
                {result.source.background
                  ? `已去掉背景 ${rgbToHex(result.source.background)}`
                  : options.background === 'off'
                    ? '背景当作图案的一部分绣出来'
                    : '四角颜色不一致，没有去掉背景'}
              </p>
            )}
            <Field label="图形精度">
              <select
                value={options.precision}
                onChange={(event) => patch('precision', Number(event.target.value))}
              >
                <option value={1}>标准（按原图大小）</option>
                <option value={2}>精细（2× 超采样）</option>
                <option value={3}>超精细（3× 超采样）</option>
              </select>
            </Field>
            <Toggle
              label="自动提升分辨玿"
              checked={options.autoResolution}
              onChange={(v) => patch('autoResolution', v)}
            />
            {options.autoResolution && (
              <Slider
                label="目标密度"
                value={options.targetPxPerMm}
                min={3}
                max={12}
                step={0.5}
                unit=" px/mm"
                hint="一衿 0.4 mm 覿 2 px 以上才成形；调高更清楚也更慢、针更多"
                onChange={(v) => patch('targetPxPerMm', v)}
              />
            )}
            {result && (
              <p className="hint-line">
                {!options.autoResolution
                  ? `已关闭自动放大；原图在成品尺寸下是 ${result.source.pxPerMm.toFixed(1)} px/mm${result.source.pxPerMm < 4 ? '（偏低，细笔画会糊成斜纹）' : ''}。`
                  : result.source.resolutionFactor > 1
                    ? `原图在成品尺寸下只有 ${result.source.pxPerMm.toFixed(1)} px/mm，已自动放大 ${result.source.resolutionFactor}× 再描边；要真正清楚的细笔画还是得用更大的原图或加大成品宽度。`
                    : `原图在成品尺寸下朿 ${result.source.pxPerMm.toFixed(1)} px/mm，够用，没有放大。`}
              </p>
            )}
            <p className="hint-line">
              原图分辨率低时，2×/3× 会先在更细的网格上重新描边再矢量化，边缘不再有锯齿；代价是计算变慢、针数变多。
            </p>
          </div>

          <div className="group">
            <h2>贴布绣</h2>
            <Toggle
              label="贴布绣模式"
              hint="大色块先走定位线 → 停机剪布 → 包边 → 内部填充"
              checked={options.applique}
              onChange={(v) => patch('applique', v)}
            />
            {options.applique && (
              <>
                <Slider
                  label="包边宽度"
                  unit="mm"
                  value={options.appliqueTackWidthMm}
                  min={0.8}
                  max={3}
                  step={0.2}
                  onChange={(v) => patch('appliqueTackWidthMm', v)}
                />
                <Slider
                  label="定位线针跿"
                  unit="mm"
                  value={options.appliquePlacementSpacingMm}
                  min={2}
                  max={6}
                  step={0.5}
                  onChange={(v) => patch('appliquePlacementSpacingMm', v)}
                />
                <Slider
                  label="最小贴布面秿"
                  unit="%"
                  value={Math.round(options.appliqueMinRatio * 100)}
                  min={1}
                  max={30}
                  step={1}
                  onChange={(v) => patch('appliqueMinRatio', v / 100)}
                />
                <Toggle
                  label="背景不当贴布"
                  hint="满版背景色块不铺布，只绣图案那几块"
                  checked={options.appliqueSkipEdge}
                  onChange={(v) => patch('appliqueSkipEdge', v)}
                />
              </>
            )}
          </div>

          <div className="group">
            <h2>针迹</h2>
            <Slider label="针距" unit="mm" value={options.stitchLengthMm} min={2} max={8} step={0.5} onChange={(v) => patch('stitchLengthMm', v)} />
            <Slider label="行距" unit="mm" value={options.rowSpacingMm} min={0.25} max={0.8} step={0.05} onChange={(v) => patch('rowSpacingMm', v)} />
            <Slider label="填充角度" unit="°" value={options.angleDeg} min={0} max={180} step={15} onChange={(v) => patch('angleDeg', v)} />
            <Toggle
              label="自动排线方向"
              hint="长条、翅膀按自身长轴取角（15° 一档），方块的块仍用上面的角度"
              checked={options.autoAngle}
              onChange={(v) => patch('autoAngle', v)}
            />
            <div className="tab-row">
              {FILL_STYLES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`tab-chip${options.fillStyle === item.id ? ' active' : ''}`}
                  onClick={() => patch('fillStyle', item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <p className="hint-line">
              {FILL_STYLES.find((item) => item.id === options.fillStyle)?.hint}
            </p>
            <Slider label="针位交错" value={options.stitchOffset} min={0} max={0.66} step={0.33} onChange={(v) => patch('stitchOffset', v)} />
            <Slider label="行距抖动" value={options.rowJitter} min={0} max={0.5} step={0.05} onChange={(v) => patch('rowJitter', v)} />
            <Slider label="细条转包针" unit="mm" value={options.satinMaxWidthMm} min={0} max={6} step={0.2} onChange={(v) => patch('satinMaxWidthMm', v)} />
            <Slider
              label="收缩补偿"
              unit="mm"
              hint="成品比图形略宽，抵消布面收缩"
              value={options.pullCompensationMm}
              min={0}
              max={0.6}
              step={0.05}
              onChange={(v) => patch('pullCompensationMm', v)}
            />
            <Slider
              label="最短针"
              unit="mm"
              hint="比它更短的针直接丢掉，布不被扎烂"
              value={options.minStitchMm}
              min={0}
              max={1.5}
              step={0.1}
              onChange={(v) => patch('minStitchMm', v)}
            />
            <Toggle
              label="空走优化"
              hint="按最近路线排各色顺序，空走更短"
              checked={options.optimiseTravel}
              onChange={(v) => patch('optimiseTravel', v)}
            />
            <Toggle label="打底针" hint="减少大面积填充的收缩" checked={options.underlay} onChange={(v) => patch('underlay', v)} />
            <Toggle
              label="打底走线"
              hint="打底再加边缘线与中心线，边缘更挺"
              checked={options.underlayLines}
              onChange={(v) => patch('underlayLines', v)}
            />
            <Toggle
              label="骨架打底"
              hint="细长/弯的块沿中轴骨架打底，不横穿形状"
              checked={options.underlaySkeleton}
              onChange={(v) => patch('underlaySkeleton', v)}
            />
            <Toggle
              label="绕孔走线"
              hint="遇到孔沿边绕过去接着绣，不跳针（复杂填充）"

              checked={options.aroundHoles}
              onChange={(v) => patch('aroundHoles', v)}
            />
            <Toggle
              label="细节留到最后绣"
              hint="籽、眼睛高光、小碎块这类压在母块上的块排到母块之后，边缘更实（母块底下会垫绣；包边也因此在填充之后走）"
              checked={options.islandsLast}
              onChange={(v) => patch('islandsLast', v)}
            />
            <Toggle
              label="起收针锁定"
              hint="每块起落各打三针回针，洗后不散"
              checked={options.lockStitch}
              onChange={(v) => patch('lockStitch', v)}
            />
            <Toggle label="轮廓线" hint="沿边缘走一圈锁边" checked={options.outline} onChange={(v) => patch('outline', v)} />
            <Slider
              label="车速（仅估算工时）"
              hint="单头机常规 700–1000、厚料/皮革 400–600、多头高速 1000–1200 针/分；不影响针迹本身"
              value={spm}
              min={400}
              max={1200}
              step={50}
              unit="针 制"
              onChange={setSpm}
            />
          </div>
        </aside>

        <section className="stage">
          <div className="stage-bar">
            <div className="tabs" role="tablist">
              <button
                role="tab"
                aria-selected={tab === 'stitch'}
                className={tab === 'stitch' ? 'active' : ''}
                onClick={() => setTab('stitch')}
              >
                针迹预览
              </button>
              <button
                role="tab"
                aria-selected={tab === 'source'}
                className={tab === 'source' ? 'active' : ''}
                onClick={() => setTab('source')}
              >
                原图
              </button>
            </div>
            {mode === 'manual' && <span className="stage-mode">手动选区</span>}
            {tab === 'stitch' && (
              <div className="stage-tools">
                <label className="inline-toggle">
                  <input
                    type="checkbox"
                    checked={realistic}
                    onChange={(event) => setRealistic(event.target.checked)}
                  />
                  仿真
                </label>
                {realistic && (
                  <label
                    className="inline-toggle"
                    title="让每块针迹像垫了棉花一样鼓起来（Wilcom 的 Trapunto）"
                  >
                    <input
                      type="checkbox"
                      checked={trapunto}
                      onChange={(event) => setTrapunto(event.target.checked)}
                    />
                    浮雕
                  </label>
                )}
                <label className="inline-toggle">
                  <input
                    type="checkbox"
                    checked={showPoints}
                    onChange={(event) => setShowPoints(event.target.checked)}
                  />
                  针点
                </label>
                <label className="inline-toggle">
                  <input
                    type="checkbox"
                    checked={showJumps}
                    onChange={(event) => setShowJumps(event.target.checked)}
                  />
                  显示跳针
                </label>
                <div className="transport">
                  <button
                    className="icon-btn"
                    onPointerDown={(event) => {
                      event.currentTarget.setPointerCapture(event.pointerId);
                      startHold(-1);
                    }}
                    onPointerUp={stopHold}
                    onPointerLeave={stopHold}
                    onPointerCancel={stopHold}
                    onClick={(event) => {
                      // Keyboard activation has no pointerdown, so step once here.
                      if (event.detail === 0) stepBy(-1);
                    }}
                    disabled={!stitchPattern}
                    title="上一针（←，按住连续退）"
                  >
                    ◀
                  </button>
                  <button
                    className="ghost"
                    onClick={togglePlay}
                    disabled={!stitchPattern}
                    title="播放 / 暂停（空格）"
                  >
                    {playing ? '暂停' : '播放'}
                  </button>
                  <button
                    className="icon-btn"
                    onPointerDown={(event) => {
                      event.currentTarget.setPointerCapture(event.pointerId);
                      startHold(1);
                    }}
                    onPointerUp={stopHold}
                    onPointerLeave={stopHold}
                    onPointerCancel={stopHold}
                    onClick={(event) => {
                      if (event.detail === 0) stepBy(1);
                    }}
                    disabled={!stitchPattern}
                    title="下一针（→，按住连续进）"
                  >
                    ▿                   </button>
                  <button className="ghost" onClick={startPlay} disabled={!stitchPattern}>
                    重播
                  </button>
                  <div className="speed-row">
                    <select
                      className="speed-select"
                      aria-label="播放速度"
                      title="播放与长按步进的速度"
                      value={String(playbackSpeed)}
                      onChange={(event) => setPlaybackSpeed(Number(event.target.value))}
                    >
                      {[1, 2, 3, 4, 5].map((speed) => (
                        <option key={speed} value={speed}>
                          ×{speed}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <input
                  className="scrub"
                  type="range"
                  min={0}
                  max={1000}
                  value={Math.round(progress * 1000)}
                  onChange={(event) => {
                    setPlaying(false);
                    setProgress(Number(event.target.value) / 1000);
                  }}
                  aria-label="针迹进度"
                  onPointerUp={(event) => event.currentTarget.blur()}
                />
                <div className="node-row">
                  <span className="node-label">跳到节点</span>
                  <span className="node-group" title={`换线 ${changeNodes.length} 次：停到换线的那一帧`}>
                    <span className="node-tag">换线</span>
                    <button
                      className="icon-btn tiny"
                      onClick={() => jumpToNode(changeNodes, -1)}
                      disabled={changeNodes.length === 0}
                      title="上一个换线节点"
                    >
                      ‹
                    </button>
                    <button
                      className="icon-btn tiny"
                      onClick={() => jumpToNode(changeNodes, 1)}
                      disabled={changeNodes.length === 0}
                      title="下一个换线节点"
                    >
                      ›
                    </button>
                    <em>
                      {passedNodes(changeNodes)}/{changeNodes.length}
                    </em>
                  </span>
                  <span className="node-group" title={`剪线 ${trimNodes.length} 次：停到剪线的那一帧`}>
                    <span className="node-tag">剪线</span>
                    <button
                      className="icon-btn tiny"
                      onClick={() => jumpToNode(trimNodes, -1)}
                      disabled={trimNodes.length === 0}
                      title="上一个剪线节点"
                    >
                      ‹
                    </button>
                    <button
                      className="icon-btn tiny"
                      onClick={() => jumpToNode(trimNodes, 1)}
                      disabled={trimNodes.length === 0}
                      title="下一个剪线节点"
                    >
                      ›
                    </button>
                    <em>
                      {passedNodes(trimNodes)}/{trimNodes.length}
                    </em>
                  </span>
                  <span className="node-group" title={`跳针 ${jumpNodes.length} 次：停到空走线起点的前一针`}>
                    <span className="node-tag">跳针</span>
                    <button
                      className="icon-btn tiny"
                      onClick={() => jumpToNode(jumpNodes, -1)}
                      disabled={jumpNodes.length === 0}
                      title="上一个跳针节点"
                    >
                      ‹
                    </button>
                    <button
                      className="icon-btn tiny"
                      onClick={() => jumpToNode(jumpNodes, 1)}
                      disabled={jumpNodes.length === 0}
                      title="下一个跳针节点"
                    >
                      ›
                    </button>
                    <em>
                      {passedNodes(jumpNodes)}/{jumpNodes.length}
                    </em>
                  </span>
                </div>
              </div>
            )}
          </div>

          <div
            className={`canvas-wrap${pickingFor ? ' is-picking' : ''}`}
            onClick={(event) => {
              // A click on the empty area around the image cancels picking and
              // drops every selection, so merge/jacquard mode can be left again.
              if (event.target !== event.currentTarget) return;
              if (pickingFor) {
                pickApply.current = null;
                setPickingFor(null);
              }
              clearAllSelection();
            }}
            onContextMenu={(event) => {
              // Keep the browser menu out of the stage; the canvas opens our own.
              event.preventDefault();
            }}
          >
            {mode === 'manual' && loaded && tab === 'source' ? (
              <ManualView
                image={loaded.image}
                tool={tool}
                tolerance={tolerance}
                edge={edgeSensitivity}
                ignoreHoles={ignoreHoles}
                smooth={edgeSmooth}
                brush={brush}
                colour={manualColour}
                clearToken={clearToken}
                onMask={setMaskPatch}
                onSeedColour={setManualColour}
              />
            ) : tab === 'stitch' ? (
              <StitchView
                pattern={stitchPattern}
                progress={progress}
                showJumps={showJumps}
                realistic={realistic}
                trapunto={trapunto}
                showPoints={showPoints}
                highlight={selectedBlock?.contour ?? null}
                rings={selectionRings}
                nodes={reshapeNodes}
                nodePath={nodeCurve}
                onNodeDrag={dragNode}
                onNodeDrop={commitNodes}
                onNodeAdd={addNode}
                onNodeToggle={toggleNodeSmooth}
                onNodeHover={setHoverNode}
                onPick={pickBlock}
                onInspect={(point, client) => {
                  const id = blockAt(point);
                  selectBlock(id);
                  setMenu({ id: id ?? '', x: client.x, y: client.y, at: point });
                }}
              />
            ) : loaded ? (
              <img
                className="source-image"
                src={loaded.previewUrl}
                alt="原图"
                onClick={pickingFor ? pickFromSource : undefined}
                style={pickingFor ? { cursor: 'crosshair' } : undefined}
              />
            ) : (
              <div className="placeholder">还没有图片</div>
            )}
            {pickingFor && <div className="busy-badge">点原图取色 · 点空白处取消</div>}
            {busy && <div className="busy-badge">计算中…</div>}
            {!filled && !imported && <div className="placeholder overlay">拖入一张图片开始</div>}
          </div>
        </section>

        <div
          className="side-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整右侧栏宽庿"
          title="拖动调整右侧栏宽度（双击恢复）"
          onPointerDown={(event) => {
            event.preventDefault();
            const startX = event.clientX;
            const startWidth = sideWidth;
            const move = (moveEvent: PointerEvent) => {
              const next = startWidth + (startX - moveEvent.clientX);
              setSideWidth(Math.max(220, Math.min(560, next)));
            };
            const stop = () => {
              window.removeEventListener('pointermove', move);
              window.removeEventListener('pointerup', stop);
            };
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', stop);
          }}
          onDoubleClick={() => setSideWidth(300)}
        />

        <aside className="panel side">
          <div className="group">
            <h2>统计</h2>
            {summary ? (
              <ul className="stats">
                {summary.map((line) =>
                  line.startsWith('空走 ') ? (
                    <li key={line}>
                      <button
                        className={`stat-jumps${showJumps ? ' active' : ''}`}
                        onClick={() => {
                          const next = !showJumps;
                          setShowJumps(next);
                          if (next) {
                            setPlaying(false);
                            setProgress(1);
                            setNotice(`已显示全部空走线（${jumpNodes.length} 次跳针）；再点这一行可隐藏`);
                          }
                        }}
                        title="点击显示整幅的所有空走线（虚线），再点隐藏"
                      >
                        {line}
                        <span aria-hidden="true">{showJumps ? '◉' : '◎'}</span>
                      </button>
                    </li>
                  ) : (
                    <li key={line}>{line}</li>
                  ),
                )}
              </ul>
            ) : (
              <p className="muted">等待图片</p>
            )}
            {stats && stats.minFeatureMm > 0 && (
              <div className="size-advice">
                <p className="hint-line">
                  最细细芿 {decimal(stats.minFeatureMm, 1)} mm · 最小推荿                   {' '}{decimal(stats.suggestedWidthMm / 10, 1)} cm
                  {stats.suggestedWidthMm > options.designWidthMm && (
                    <span className="warn-text"> (当前 {decimal(options.designWidthMm / 10, 1)} cm，偏尿 </span>
                  )}
                </p>
                {stats.suggestedWidthMm > options.designWidthMm && (
                  <button
                    className="ghost small primary"
                    onClick={() => {
                      // Detail this small needs three rows of fill, so the row
                      // spacing follows the size instead of the other way round.
                      setOptions((prev) => ({
                        ...prev,
                        designWidthMm: stats.suggestedWidthMm,
                        rowSpacingMm: Math.min(prev.rowSpacingMm, Math.max(0.25, Math.round((stats.minFeatureMm / 3) * 100) / 100)),
                      }));
                      setNotice('已按最细细节放大成品宽度并收紧行距');
                    }}
                  >
                    按建议尺寸重箿                   </button>
                )}
              </div>
            )}
            <div className="history-row">
              <button
                className="ghost small"
                onClick={undo}
                disabled={undoRef.current.length === 0}
                title="撤销上一步（Ctrl+Z）"
              >
                撤销{undoRef.current.length > 0 ? ` ${undoRef.current.length}` : ''}
              </button>
              <button
                className="ghost small"
                onClick={redo}
                disabled={redoRef.current.length === 0}
                title="重做（Ctrl+Shift+Z）"
              >
                重做{redoRef.current.length > 0 ? ` ${redoRef.current.length}` : ''}
              </button>
            </div>
            {(Object.keys(colourEdits).length > 0 ||
              hidden.length > 0 ||
              Object.keys(kinds).length > 0 ||
              order !== null ||
              spots.length > 0) && (
              <button className="ghost small" onClick={resetEdits}>
                还原所有修政               </button>
            )}
          </div>
          <div className="group">
            <h2>线色 {threadRows.length > 0 && <span className="count">{threadRows.length}</span>}</h2>
            <ul className="threads">
              {threadRows.map(({ index, thread, key, count }) => {
                // Highlight the thread row while any block of that colour is
                // selected, so clicking a colour and looking at the canvas reads
                // as one action.
                const active = editedBlocks.some(
                  (block) =>
                    (composed?.blockThreads[baseId(block.id)] === thread.index ||
                      (!composed?.blockThreads[baseId(block.id)] && colorKey(block.color) === key)) &&
                    (selected === block.id || multi.includes(block.id)),
                );
                return (
                <li
                  key={`${index}-${key}`}
                  className={active || threadSel.includes(index) ? 'is-active' : undefined}
                  onClick={(event) => {
                    const target = event.target as HTMLElement;
                    if (target.closest('input, button')) return;
                    pickThread(index, thread.rgb, event.ctrlKey || event.metaKey, event.shiftKey);
                  }}
                  onContextMenu={(event) => {
                    if (threadSel.length < 2 || !threadSel.includes(index)) return;
                    event.preventDefault();
                    mergeThreads();
                  }}
                  title="点这一行选中这一色的所有色块；Ctrl 多选、Shift 选一段；多选后右键合并为第一色的线色"
                >
                  <input
                    className="swatch-input"
                    type="color"
                    value={rgbToHex(thread.rgb)}
                    onChange={(event) => setColorFamily(key, hexToRgb(event.target.value))}
                    aria-label={`更改线色 ${thread.name ?? index}`}
                    title="点色块改色，同类色块一起变"
                  />
                  <span className="thread-name">{thread.name ?? `#${index}`}</span>
                  <HexField
                    rgb={thread.rgb}
                    onCommit={(rgb) => setColorFamily(key, rgb)}
                    ariaLabel={`线色 ${thread.name ?? index} 的十六进制值`}
                  />
                  <span className="thread-code">
                    {count > 1 ? `${count} 块` : (thread.catalog ?? index)}
                  </span>
                  <button
                    className="icon-btn wide"
                    onClick={() => void startPick((rgb) => setColorFamily(key, rgb))}
                    title="吸管取色"
                    aria-label="吸管取色"
                  >
                    取
                  </button>
                  <button
                    className="icon-btn wide"
                    onClick={() => removeColourFamily(thread.rgb, thread.index)}
                    title="隐藏这一色：不画它的所有色块（色块列表里点「显示」可恢复）"
                    aria-label={`隐藏线色 ${thread.name ?? index}`}
                  >
                    隐
                  </button>
                </li>
                );
              })}
            </ul>
            {threadSel.length > 1 && (
              <div className="kind-row">
                <span className="muted">已选 {threadSel.length} 条线色</span>
                <button className="tab-chip" onClick={mergeThreads} title="把这些线色都改成第一条的颜色（右键也可）">
                  合并为同一线色
                </button>
                <button className="tab-chip" onClick={() => setThreadSel([])}>
                  取消
                </button>
              </div>
            )}
          </div>
          <div className="group">
            <h2>
              色块 <span className="count">{blockRows.length}</span>
              {order !== null && <span className="badge-manual">手工顺序</span>}
            </h2>
            {imported && editedBlocks.length === 0 && (
              <p className="hint-line">导入的 DST 只有针迹，没有可编辑色块；缩放和导出可用。</p>
            )}
            <div className="tab-row">
              {BLOCK_TABS.map((item) => (
                <button
                  key={item.id}
                  className={`tab-chip${blockTab === item.id ? ' active' : ''}`}
                  onClick={() => setBlockTab(item.id)}
                >
                  {item.label}
                </button>
              ))}
              <button
                className={`tab-chip${multiMode ? ' active' : ''}`}
                onClick={() => {
                  setMultiMode((value) => {
                    if (value) setMulti([]);
                    return !value;
                  });
                }}
                title="打开后点色块就是多选（也可以直接按住 Ctrl 点，Shift 点另一行做区间选择），再点合并"
              >
                多选
              </button>
            </div>
            <div className="tab-row pick-row" title="按针法或尺寸一次选中一批色块，再批量改色、隐藏或合并">
              <span className="pick-label">按类型选</span>
              {SELECT_CRITERIA.map((item) => (
                <button
                  key={item.id}
                  className="tab-chip"
                  title={item.hint}
                  onClick={() => {
                    const ids = selectBlocks(editedBlocks, item.id, {
                      stitches: (id) => blockRows.find((row) => row.block.id === id)?.stitches ?? 0,
                    });
                    setMultiMode(true);
                    setMulti(ids);
                    setSelected(ids.length === 1 ? ids[0]! : null);
                    setNotice(
                      ids.length === 0
                        ? `没有） {item.label}」类型的色块`
                        : `已选中 ${ids.length} 块（${item.label}）`,
                    );
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
            {multi.length >= 2 && (
              <button
                className="ghost small"
                onClick={() => {
                  setHidden((prev) => [...new Set([...prev, ...multi])]);
                  setMulti([]);
                  setNotice(`已隐藿 ${multi.length} 块`);
                }}
                title="把选中的色块一起隐藏（仍可逐块恢复）"
              >
                隐藏选中 {multi.length} 块               </button>
            )}
            {order !== null && (
              <button className="ghost small" onClick={regenerate} title="把顺序交还给自动规划">
                智能再生图（恢复自动顺序）
              </button>
            )}
            {multi.length >= 2 && (
              <button
                className="ghost small primary"
                onClick={mergeSelected}
                title="按住 Ctrl 点色块可以多选，Shift 点另一行做区间选择；合并后取第一块的颜色"
              >
                合并这 {multi.length} 块（取第一块颜色）
              </button>
            )}
            {multi.length === 2 && (
              <button
                className="ghost small"
                onClick={() => setGradientOpen(true)}
                title="打开渐变提花设置：模式、段数、过渡区宽度、混色比例、排线方向"
              >
                渐变提花…
              </button>
            )}
            {selectedBlock && (
              <div className="quick-colors" title="当前用到的颜色，点一下直接套到选中块">
                {[...new Set(threadRows.map((row) => row.key))].map((key) => {
                  const rgb = key.split(',').map(Number) as [number, number, number];
                  return (
                    <button
                      key={key}
                      className="quick-swatch"
                      style={{ background: rgbToHex(rgb) }}
                      onClick={() => setBlockColour(selectedBlock.id, rgb)}
                      aria-label={`把选中块改为 ${rgbToHex(rgb)}`}
                    />
                  );
                })}
              </div>
            )}
            {/* Parked until blocks can be grouped as one object: copying repeatedly
                used to overwrite the same spot. */}
            {false && (selectedBlock || multi.length > 0) && (
              <div className="kind-row">
                <span className="muted">复制{multi.length > 1 ? ` ${multi.length} 块` : ''}</span>
                <button className="tab-chip" onClick={() => cloneSelected('copy')} title="复制一块，放在原块右侧 3 mm 处">
                  +1
                </button>
                <button className="tab-chip" onClick={() => cloneSelected('array')} title="复制成 2×2 四块">
                  2×2
                </button>
                <button
                  className="tab-chip"
                  onClick={() => cloneSelected('mirrorX')}
                  title="左右镜像后贴在原块右侧，用来做对称的一对"
                >
                  ⇋镜像
                </button>
                <button
                  className="tab-chip"
                  onClick={() => cloneSelected('mirrorY')}
                  title="上下镜像后贴在原块下方"
                >
                  ⇅镜像
                </button>
              </div>
            )}
            {selectedBlock && (
              <div className="block-params">
                <div className="kind-row">
                  <span className="muted">本块参数</span>
                  {blockSettings[selectedBlock.id] && (
                    <button
                      className="tab-chip"
                      onClick={() => {
                        pushUndo();
                        setBlockSettings((prev) => {
                          const next = { ...prev };
                          delete next[selectedBlock.id];
                          return next;
                        });
                        setNotice('这一块已恢复跟随全局参数');
                      }}
                    >
                      跟随全局
                    </button>
                  )}
                </div>
                <Slider
                  label="包边宽度"
                  unit="mm"
                  value={blockSettings[selectedBlock.id]?.tackWidthMm ?? 1.6}
                  min={0.6}
                  max={6}
                  step={0.2}
                  onChange={(v) => setBlockSetting(selectedBlock.id, 'tackWidthMm', v)}
                />
                <Slider
                  label="填充密度（本块）"
                  unit="mm"
                  value={blockSettings[selectedBlock.id]?.rowSpacingMm ?? options.rowSpacingMm}
                  min={0.2}
                  max={1.2}
                  step={0.05}
                  onChange={(v) => setBlockSetting(selectedBlock.id, 'rowSpacingMm', v)}
                />
                <Slider
                  label="走线针距"
                  unit="mm"
                  value={blockSettings[selectedBlock.id]?.stitchLengthMm ?? options.stitchLengthMm}
                  min={2}
                  max={8}
                  step={0.5}
                  onChange={(v) => setBlockSetting(selectedBlock.id, 'stitchLengthMm', v)}
                />
                <Slider
                  label="定位线间跿"
                  unit="mm"
                  value={
                    blockSettings[selectedBlock.id]?.placementSpacingMm ?? Math.round(options.stitchLengthMm * 0.75 * 10) / 10
                  }
                  min={2}
                  max={8}
                  step={0.5}
                  onChange={(v) => setBlockSetting(selectedBlock.id, 'placementSpacingMm', v)}
                />
                <p className="hint-line">
                  只影响 <b>改过针法</b>的块（包针 / 包边 / 定位线 / 走线）；纯填充块的密度在全局「针迹 → 行距」调。
                </p>
              </div>
            )}
            {selectedBlock && (
              <div className="kind-row">
                <span className="muted">轮廓</span>
                <button
                  className={`tab-chip${nodeEdit ? ' active' : ''}`}
                  onClick={() => {
                    if (nodeEdit) {
                      setNodeEdit(false);
                      setNodePoints(null);
                      return;
                    }
                    const contour = selectedBlock.contour?.[0];
                    if (!contour || contour.length < 3) {
                      setNotice('这一块没有可拖的轮廓（走线块没有闭合轮廓）');
                      return;
                    }
                    setNodeEdit(true);
                    setNodePoints(null);
                    setNotice('拖动黄色方块改轮廓，松手就按新轮廓重绣这一块');
                  }}
                  title="拖动轮廓节点改形状；松手后这一块会按新轮廓重新算针"
                >
                  节点编辑
                </button>
                {reshaped[selectedBlock.id] && (
                  <button
                    className="tab-chip"
                    onClick={() => {
                      setReshaped((prev) => {
                        const next = { ...prev };
                        delete next[selectedBlock.id];
                        return next;
                      });
                      setNotice('已恢复这一块的自动轮廓');
                    }}
                    title="扔掉手拖的轮廓，回到自动识别的版朿"
                  >
                    恢复轮廓
                  </button>
                )}
              </div>
            )}
            <ul className="blocks">
              {displayGroups.map((group) => {
                const folded = group.key !== '' && collapsed.includes(group.key);
                return (
                  <li className="block-group" key={group.key || 'flat'}>
                    {group.key !== '' && (
                      <button
                        className={`group-head${folded ? ' is-folded' : ''}`}
                        onClick={() =>
                          setCollapsed((prev) =>
                            prev.includes(group.key)
                              ? prev.filter((item) => item !== group.key)
                              : [...prev, group.key],
                          )
                        }
                        title={folded ? '展开这一组' : '折叠这一组'}
                      >
                        <span className="caret">{folded ? '▸' : '▾'}</span>
                        <span className="group-name">{group.label}</span>
                        <span className="count">{group.rows.length}</span>
                      </button>
                    )}
                    {!folded && (
                      <ul className="block-list">
                        {group.rows.map(({ block, stitches, hidden: isHidden }) => (
                          <li
                            key={block.id}
                            ref={(node) => {
                              if (node) blockRefs.current.set(block.id, node);
                              else blockRefs.current.delete(block.id);
                            }}
                            className={[
                              isHidden ? 'is-hidden' : '',
                              sewStateOf(block.id) === 'done' ? 'is-sewn' : '',
                              sewStateOf(block.id) === 'sewing' ? 'is-sewing' : '',
                              selected === block.id ? 'is-selected' : '',
                              multi.includes(block.id) ? 'is-multi' : '',
                              dropBase === baseId(block.id) && dragBase !== baseId(block.id) ? 'is-drop-target' : '',
                            ]
                              .filter(Boolean)
                              .join(' ') || undefined}
                            onDragOver={(event) => {
                              if (!dragBase) return;
                              event.preventDefault();
                              setDropBase(baseId(block.id));
                            }}
                            onDragLeave={() => {
                              if (dropBase === baseId(block.id)) setDropBase(null);
                            }}
                            onDrop={(event) => {
                              event.preventDefault();
                              if (dragBase) reorderBlock(dragBase, block.id);
                              setDragBase(null);
                              setDropBase(null);
                            }}
                            onClick={(event) => {
                              // Ctrl/⌘ toggles one row; Shift extends from the last
                              // plain click, so two rows at the ends select all
                              // between them. A plain click still replaces.
                              if (event.shiftKey && rangeAnchor.current) {
                                const ids = listedRows.map((row) => row.block.id);
                                const from = ids.indexOf(rangeAnchor.current);
                                const to = ids.indexOf(block.id);
                                if (from >= 0 && to >= 0) {
                                  const [low, high] = from <= to ? [from, to] : [to, from];
                                  setMulti(ids.slice(low, high + 1));
                                  setSelected(null);
                                  return;
                                }
                              }
                              if (event.ctrlKey || event.metaKey || multiMode) {
                                setMulti((prev) => {
                                  const base = prev.length === 0 && selected && selected !== block.id ? [selected] : prev;
                                  return base.includes(block.id)
                                    ? base.filter((id) => id !== block.id)
                                    : [...base, block.id];
                                });
                                setSelected(block.id);
                                rangeAnchor.current = block.id;
                                return;
                              }
                              rangeAnchor.current = block.id;
                              if (multi.length > 0) setMulti([]);
                              selectBlock(selected === block.id ? null : block.id);
                            }}
                            onContextMenu={(event) => {
                              event.preventDefault();
                              selectBlock(block.id);
                              setMenu({ id: block.id, x: event.clientX, y: event.clientY });
                            }}
                          >
                            <span
                              className={`sew-dot${sewStateOf(block.id) ? ` is-${sewStateOf(block.id)}` : ''}`}
                              title={
                                sewStateOf(block.id) === 'done'
                                  ? '已完房'
                                  : sewStateOf(block.id) === 'sewing'
                                    ? '绘制丿'
                                    : sewStateOf(block.id) === 'pending'
                                      ? '待绘制'
                                      : undefined
                              }
                            />
                            <span
                              className="order-num"
                              draggable
                              title="拖动这个数字可以调整缝绣顺序"
                              onDragStart={(event) => {
                                event.dataTransfer.effectAllowed = 'move';
                                event.dataTransfer.setData('text/plain', baseId(block.id));
                                setDragBase(baseId(block.id));
                              }}
                              onDragEnd={() => {
                                setDragBase(null);
                                setDropBase(null);
                              }}
                            >
                              {orderIndex.get(block.id)}
                            </span>
                            <span
                              className="drag-grip"
                              draggable
                              role="button"
                              aria-label={`拖动调整顺序） {nameOf(block)}`}
                              title="按住拖动，调整这块的缝绣顺序"
                              onDragStart={(event) => {
                                event.dataTransfer.effectAllowed = 'move';
                                event.dataTransfer.setData('text/plain', baseId(block.id));
                                setDragBase(baseId(block.id));
                              }}
                              onDragEnd={() => {
                                setDragBase(null);
                                setDropBase(null);
                              }}
                            >
                              ⋮⋮
                            </span>
                            <input
                              className="swatch-input"
                              type="color"
                              value={rgbToHex(block.color)}
                              onChange={(event) => setBlockColour(block.id, hexToRgb(event.target.value))}
                              aria-label={`更改色块颜色 ${nameOf(block)}`}
                              title="只改这一个色块"
                            />
                            {renaming && renaming.id === block.id ? (
                              <input
                                className="rename-input"
                                autoFocus
                                value={renaming.value}
                                onChange={(event) => setRenaming({ id: block.id, value: event.target.value })}
                                onClick={(event) => event.stopPropagation()}
                                onBlur={() => {
                                  const value = renaming.value.trim();
                                  setNames((prev) => {
                                    const next = { ...prev };
                                    if (value) next[baseId(block.id)] = value;
                                    else delete next[baseId(block.id)];
                                    return next;
                                  });
                                  setRenaming(null);
                                }}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter') event.currentTarget.blur();
                                  if (event.key === 'Escape') setRenaming(null);
                                  event.stopPropagation();
                                }}
                              />
                            ) : (
                              <span className="block-name" title={nameOf(block)}>
                                {nameOf(block)}
                              </span>
                            )}
                            <span className="kind-tag">{KIND_LABEL[block.kind] ?? block.kind}</span>
                            {block.patch && <span className="kind-tag patch-tag">贴布</span>}
                            <span className="thread-code">{isHidden ? '已隐藏' : stitches}</span>
                            <button
                              className="icon-btn"
                              onClick={(event) => {
                                event.stopPropagation();
                                moveBlock(block.id, 1);
                              }}
                              title="往后绣（列表上移）"
                              aria-label="上移"
                            >
                              ↑
                            </button>
                            <button
                              className="icon-btn"
                              onClick={(event) => {
                                event.stopPropagation();
                                moveBlock(block.id, -1);
                              }}
                              title="往前绣（列表下移）"
                              aria-label="下移"
                            >
                              ↓
                            </button>
                            <button
                              className="icon-btn wide"
                              onClick={(event) => {
                                event.stopPropagation();
                                void startPick((rgb) => setBlockColour(block.id, rgb));
                              }}
                              title="吸管取色"
                              aria-label="吸管取色"
                            >
                              取色
                            </button>
                            <button
                              className={`icon-btn wide${isHidden ? ' active' : ''}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                toggleHidden(block.id);
                              }}
                              title={isHidden ? '显示这个色块（重新绣上）' : '隐藏这个色块（不绣）'}
                              aria-label={isHidden ? '显示' : '隐藏'}
                            >
                              {isHidden ? '显示' : '隐藏'}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </aside>
      </main>

      {menu && (
        <>
          <div className="menu-veil" onClick={() => setMenu(null)} onContextMenu={(event) => { event.preventDefault(); setMenu(null); }} />
          <div
            ref={menuRef}
            className="context-menu"
            style={{ left: menuPos?.left ?? menu.x, top: menuPos?.top ?? menu.y }}
            role="menu"
          >
            {(() => {
              if (menu.id === '') {
                // Nothing under the pointer: this is a gap in the design, so
                // offer to plug it. The colour comes from the artwork when that
                // pixel survived, otherwise from the nearest block next to it.
                const fromImage = menu.at ? colourAt(menu.at) : null;
                const rgb = fromImage ?? (menu.at ? nearestColour(menu.at) : null);
                return (
                  <>
                    <p className="menu-title">空隙</p>
                    <button
                      className="menu-row"
                      onClick={() => menu.at && addSpot(menu.at)}
                      disabled={!rgb}
                      title="在这一点补一小块填充"
                    >
                      {fromImage ? '在这里补一块（原图颜色）' : '在这里补一块（相邻色块颜色）'}
                      {rgb && (
                        <span className="swatch" style={{ background: rgbToHex(rgb) }} aria-hidden="true" />
                      )}
                    </button>
                    <p className="menu-hint">量的是半径约 1.2 mm 的填充块，多点几次可以连成片。</p>
                  </>
                );
              }
              const block = editedBlocks.find((item) => item.id === menu.id);
              if (!block) return <span className="muted">色块已不存在</span>;
              const isHidden = hidden.includes(block.id);
              return (
                <>
                  <p className="menu-title">
                    {nameOf(block)}
                    {block.patch ? ' · 贴布' : ''} #{orderIndex.get(block.id)}
                  </p>
                  <button
                    className="menu-row"
                    onClick={() => {
                      setRenaming({ id: block.id, value: names[baseId(block.id)] ?? nameOf(block) });
                      setMenu(null);
                    }}
                  >
                    重命名—                   </button>
                  <label className="menu-row">
                    改色
                    <input
                      className="swatch-input"
                      type="color"
                      value={rgbToHex(block.color)}
                      onChange={(event) => setBlockColour(block.id, hexToRgb(event.target.value))}
                    />
                  </label>
                  <button className="menu-row" onClick={() => { toggleHidden(block.id); setMenu(null); }}>
                    {isHidden ? '显示（重新绣上）' : '隐藏（不绣）'}
                  </button>
                  <button className="menu-row" onClick={() => { moveBlock(block.id, 1); setMenu(null); }}>
                    ↿ 往后绣
                  </button>
                  <button className="menu-row" onClick={() => { moveBlock(block.id, -1); setMenu(null); }}>
                    ↿ 往前绣
                  </button>
                  <div className="menu-sep" />
                  <p className="menu-title">转成</p>
                  {(['fill', 'satin', 'run', 'tack', 'placement'] as ConvertTarget[]).map((target) => (
                    <button
                      key={target}
                      className="menu-row"
                      onClick={() => setKind(block.id, target)}
                    >
                      {KIND_LABEL[target] ?? target}
                      {block.kind === target ? ' ✓' : ''}
                    </button>
                  ))}
                  <div className="menu-sep" />
                  <button
                    className="menu-row"
                    onClick={() => setKind(block.id, 'patch')}
                    title="定位线 + 停机 + 包边 + 内部填充"
                  >
                    加定位线和包边（整块贴布）                   </button>
                </>
              );
            })()}
          </div>
        </>
      )}

      {helpOpen && (
        <div className="help-overlay" role="dialog" aria-modal="true" aria-label="使用帮助" onClick={() => setHelpOpen(false)}>
          <div className="help-card" onClick={(event) => event.stopPropagation()}>
            <div className="help-head">
              <div>
                <h2>几笔 DrawFew 速查</h2>
                <p>从一张图到能上机的刺绣文件，按下面的顺序走一遍就行。</p>
              </div>
              <button className="ghost" onClick={() => setHelpOpen(false)}>
                关闭
              </button>
            </div>
            <div className="help-grid">
              <section>
                <h3>1 · 导入</h3>
                <p>把 PNG / JPG 拖进左侧缩略图框，或点框选文件。也支持直接拿 <b>DST</b> 打开现成针迹查看/编辑。</p>
              </section>
              <section>
                <h3>2 · 选工作模式</h3>
                <p><b>智能识别</b>自动分色成块；<b>手动选区</b>自己画区域，适合只绣局部。大图先看「保留颜色数」。</p>
              </section>
              <section>
                <h3>3 · 针法方案</h3>
                <p><b>针法方案</b>决定“这张图是什么”（平涂/线稿/照片…），方案之间可来回切；手改滑杆后标题旁会显示「自定义」。</p>
              </section>
              <section>
                <h3>4 · 图像处理</h3>
                <p><b>保留颜色数</b>改完立即重算；降噪越大越平但细节少。渐变不在这里调——选中两块相邻色块后点「渐变提花…」，在弹窗里设过渡区与配比。</p>
              </section>
              <section>
                <h3>5 · 改色块</h3>
                <p>点色块选中；<b>Ctrl 点</b>多选；<b>Shift 点另一行</b>做区间选择（头尾两行 = 全选），多选开关也可以。复制/镜像对整组生效。<b>右键</b>改色、改针法；选中单块后「本块参数」可单独调包边宽度、填充密度、走线针距、定位线间距。顺序用 <b>↑ ↓</b>，或按住行首 <b>⋮⋮</b> 拖到目标位置。选中<b>两块相邻</b>色块点「渐变提花…」：提花混色/色阶渐变、过渡区宽度、配比、排线与交界都在弹窗里调。</p>
              </section>
              <section>
                <h3>6 · 改线色</h3>
                <p>点右侧线色行 = 选中该色全部色块；色卡改整色；<b>取</b> 吸管取色；<b>隐</b> 隐藏整色（可恢复）。</p>
              </section>
              <section>
                <h3>7 · 看效果</h3>
                <p>针迹预览里可开<b>仿真 / 浮雕 / 针点 / 显示跳针</b>；<b>◀ 播放 ▶</b> 看走针顺序，按住 ◀▶ 连续步进；<b>×1–×5</b> 调速。进度条下的「跳到节点」可直接停在某次换线、跳针或剪线；点统计栏「空走」那一行会把所有空走线画出来。</p>
              </section>
              <section>
                <h3>8 · 导出</h3>
                <p>顶栏 8 种格式任选；统计栏的「预计车缝」按左下可调车速估算（默认 850 针/分，常规单头机 700–1000）。</p>
              </section>
              <section>
                <h3>9 · 适用范围</h3>
                <p>适合照片 / 插画 → 平绣、包针、走线、贴布，导出 PES/JEF/DST/DSB/PEC/EXP/VP3/XXX。<b>导入的 DST 只有针迹</b>：可以看、按比例缩放、重新导出，但没有色块层，不能改色块或做渐变提花。不做字母绣、亮片、绗缝和完整的复杂填充数字化；超出花框的分幅请用机器或 Wilcom。</p>
              </section>
            </div>
            <div className="help-keys">
              <span><kbd>Ctrl</kbd>+<kbd>Z</kbd> 撤销</span>
              <span><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> 重做</span>
              <span><kbd>Delete</kbd> 删除选中块</span>
              <span><kbd>Esc</kbd> 关闭弹层</span>
            </div>
            <p className="help-foot">双击轮廓上的节点可插入新节点；选中节点按 <b>Delete</b> 删除（至少留 3 个）。</p>
            <p className="help-foot">
              官网 <a href="https://drawfew.io0v0oi.com/" target="_blank" rel="noreferrer">drawfew.io0v0oi.com</a>
              {' · '}
              网页版 <a href="https://preview.drawfew.io0v0oi.com/" target="_blank" rel="noreferrer">preview.drawfew.io0v0oi.com</a>
            </p>
          </div>
        </div>
      )}

      {gradientOpen && (
        <div className="help-overlay" role="dialog" aria-modal="true" aria-label="渐变提花设置" onClick={() => setGradientOpen(false)}>
          <div className="help-card gradient-card" onClick={(event) => event.stopPropagation()}>
            <div className="help-head">
              <div>
                <h2>渐变提花</h2>
                <p>选两块相邻色块，用两种线色在过渡区交替编织；不是给针迹换色，是按当前密度重绣一组色块。</p>
              </div>
              <button className="ghost" onClick={() => setGradientOpen(false)}>
                关闭
              </button>
            </div>
            <div className="tone-compare">
              <figure className="tone-figure">
                {loaded ? <img src={loaded.previewUrl} alt="原图" /> : <div className="tone-empty">没有原图</div>}
                <figcaption>原图</figcaption>
              </figure>
              <figure className="tone-figure">
                <canvas ref={tonePreviewRef} width={480} height={120} />
                <figcaption>
                  生成效果示意 · A <b>#{rgbToHex(toneColours[0])}</b> ↿ B <b>#{rgbToHex(toneColours[1])}</b>
                </figcaption>
              </figure>
            </div>
            <p className="tone-note">右侧按当前参数示意：横向细线表示针迹沿渐变轴走，锯齿交界让两色咬合。</p>
            <div className="gradient-form">
              <label>
                <span>模式</span>
                <select value={toneMode} onChange={(event) => setToneMode(event.target.value === 'ramp' ? 'ramp' : 'mix')}>
                  <option value="mix">提花混色（两种原色交替）</option>
                  <option value="ramp">色阶渐变（中间色插值）</option>
                </select>
              </label>
              <label>
                <span>过渡区宽度</span>
                <input
                  type="range"
                  min={2}
                  max={100}
                  step={1}
                  value={toneTransition}
                  onChange={(event) => setToneTransition(Number(event.target.value))}
                />
                <em>{toneTransition}%（占两块总长的中部；2–5% 就是只渐变交界线）</em>
              </label>
              <label>
                <span>混色配比 A:B</span>
                <select value={toneRatio} onChange={(event) => setToneRatio(event.target.value as '1:1' | '1:2' | '1:3')}>
                  <option value="1:1">1:1（一样多）</option>
                  <option value="1:2">1:2（A 少）</option>
                  <option value="1:3">1:3（A 更少）</option>
                </select>
              </label>
              <label>
                <span>混色条数</span>
                <select value={String(toneBands)} onChange={(event) => setToneBands(Number(event.target.value))}>
                  {[2, 3, 4, 5, 6, 7, 8].map((n) => (
                    <option key={n} value={n}>
                      {n * 2} 条（{n} 对）
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>排线方向</span>
                <select value={toneStyle} onChange={(event) => setToneStyle(event.target.value === 'fan' ? 'fan' : 'parallel')}>
                  <option value="parallel">平行（顺着渐变轴）</option>
                  <option value="fan">扇形（±12°）</option>
                </select>
              </label>
              <label>
                <span>交界</span>
                <select value={toneEdge} onChange={(event) => setToneEdge(event.target.value === 'straight' ? 'straight' : 'zigzag')}>
                  <option value="zigzag">锯齿咬合</option>
                  <option value="straight">直边</option>
                </select>
              </label>
            </div>
            <div className="gradient-actions">
              <button className="primary" onClick={makeTwoToneGradient}>
                生成
              </button>
              <button className="ghost" onClick={() => setGradientOpen(false)}>
                取消
              </button>
            </div>
            <p className="help-foot">
              提花模式只使用这两块的原始线色，在过渡区把色条按配比交替排列；色阶模式才会生成中间色。过渡区宽度是两块总长的百分比）               锯齿让相邻色条互相咬合，避免一条直缝）             </p>
          </div>
        </div>
      )}

      {notice && (
        <div className="notice-bar" role="status">
          {notice}
          <button className="ghost" onClick={() => setNotice(null)}>
            知道亿           </button>
        </div>
      )}

      {error && (
        <div className="error-bar" role="alert">
          {error}
          <button className="ghost" onClick={() => setError(null)}>
            关闭
          </button>
        </div>
      )}
    </div>
  );
}

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  hint?: string;
  onChange: (value: number) => void;
}

function Slider({ label, value, min, max, step, unit, hint, onChange }: SliderProps) {
  return (
    <label className="slider">
      <span className="slider-label">
        {label}
        <b>
          {step < 1 ? decimal(value, 2) : value}
          {unit ? ` ${unit}` : ''}
        </b>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(event) => onChange(Number(event.target.value))} />
      {hint && <em className="slider-hint">{hint}</em>}
    </label>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span>
        {label}
        {hint && <em>{hint}</em>}
      </span>
    </label>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

