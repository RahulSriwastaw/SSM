import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  X,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Hand,
  Scissors,
  Save,
  Sparkles,
  ChevronLeft,
  ChevronRight,
  Trash2,
  Loader2,
  CheckCheck,
  Cloud,
  HardDrive,
  Key,
  Check
} from 'lucide-react';
import {
  cropImageRegion,
  uploadFigureImage,
  buildQuestionFigureTag,
  buildOptionFigureTag,
  FigureTargetField,
  StagedCropItem,

} from '../services/figureStorageService';
import { MockTestMcqItem } from '../types';
import type { SvgFigure } from '../services/figureSvg';
import { applyFigureUploads, figureTargets, type UploadedFigure } from '../services/figureAttach';

/** How a crop's SVG is coming along: started as soon as the crop is marked SVG, so it is usually ready by Save. */
type SvgState = { status: 'working' } | { status: 'ready'; svg: string; png: string } | { status: 'failed'; error: string };
type StagedCrop = StagedCropItem & { pageId: string; asSvg: boolean; svgState?: SvgState };

export interface PageLightboxItem {
  id: string;
  pageNumber: number;
  imageUrl: string;
  items?: MockTestMcqItem[];
}

export interface HighResPageLightboxProps {
  isOpen: boolean;
  pageIndex: number | null;
  pages: PageLightboxItem[];
  setName?: string;
  extractedMcqs: MockTestMcqItem[];
  initialTargetQuestionId?: string;
  initialTargetField?: FigureTargetField;
  initialCropMode?: boolean;
  onClose: () => void;
  onUpdateQuestion: (questionId: string, updated: MockTestMcqItem) => void;
  onPageIndexChange?: (newIndex: number) => void;
  /** New crops start as SVG (the per-question "Create SVG" button opens the tool this way). */
  initialSvg?: boolean;
  /** Turns a crop into an SVG; without it the SVG switch is not shown. */
  createSvg?: (png: string, signal: AbortSignal) => Promise<SvgFigure>;
}

// Rendered only while open, so every opening starts fresh and the hooks below always run in the same order.
export const HighResPageLightbox: React.FC<HighResPageLightboxProps> = props =>
  !props.isOpen || props.pageIndex === null || !props.pages[props.pageIndex] ? null : <LightboxBody {...props} pageIndex={props.pageIndex} />;

const FIELD_SEQUENCE: FigureTargetField[] = ['question', 'option1', 'option2', 'option3', 'option4', 'solution'];

const LightboxBody: React.FC<HighResPageLightboxProps & { pageIndex: number }> = ({
  pageIndex,
  pages,
  setName,
  extractedMcqs,
  initialTargetQuestionId,
  initialTargetField = 'question',
  initialCropMode = true,
  onClose,
  onUpdateQuestion,
  onPageIndexChange,
  initialSvg = false,
  createSvg,
}) => {
  const activePage = pages[pageIndex];
  const canPrev = pageIndex > 0;
  const canNext = pageIndex < pages.length - 1;

  // Zoom & Tool State
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [toolMode, setToolMode] = useState<'crop' | 'pan'>(initialCropMode ? 'crop' : 'pan');
  const [stagedCrops, setStagedCrops] = useState<StagedCrop[]>([]);
  const [selectedTargetQuestionId, setSelectedTargetQuestionId] = useState<string>(initialTargetQuestionId || '');
  const [isUploadingFigure, setIsUploadingFigure] = useState<boolean>(false);
  const [figureSuccessToast, setFigureSuccessToast] = useState<string | null>(null);
  // New crops as image or SVG; the field sequence of new crops starts here (Q after a save).
  const [newCropsAsSvg, setNewCropsAsSvg] = useState<boolean>(initialSvg && !!createSvg);
  const [sequenceStart, setSequenceStart] = useState<FigureTargetField>(initialTargetField);
  const [shareWithGroup, setShareWithGroup] = useState<boolean>(false);
  const svgJobs = useRef(new Map<string, { controller: AbortController; promise: Promise<SvgFigure> }>());
  const saveRef = useRef<() => void>(() => {});
  const savingRef = useRef(false);
  useEffect(() => () => { svgJobs.current.forEach(job => job.controller.abort()); }, []);

  /** Starts making the SVG of a crop in the background; the panel shows it when ready. */
  const startSvg = (crop: { id: string; dataUrl: string }) => {
    if (!createSvg || svgJobs.current.has(crop.id)) return;
    const controller = new AbortController();
    const promise = createSvg(crop.dataUrl, controller.signal);
    svgJobs.current.set(crop.id, { controller, promise });
    setStagedCrops(prev => prev.map(c => c.id === crop.id ? { ...c, svgState: { status: 'working' } } : c));
    promise.then(
      figure => setStagedCrops(prev => prev.map(c => c.id === crop.id ? { ...c, svgState: { status: 'ready', ...figure } } : c)),
      error => {
        if (controller.signal.aborted) return;
        svgJobs.current.delete(crop.id);      // a later switch to SVG tries again
        setStagedCrops(prev => prev.map(c => c.id === crop.id
          ? { ...c, svgState: { status: 'failed', error: error instanceof Error ? error.message : 'SVG could not be made.' } } : c));
      });
  };

  // This page's questions first (in order), the others after them.
  const pageQuestions = extractedMcqs
    .filter(q => q.pageId === activePage.id || q.pageNumber === activePage.pageNumber)
    .sort((a, b) => (a.question_r || 0) - (b.question_r || 0));
  const otherQuestions = extractedMcqs.filter(q => !pageQuestions.includes(q));
  const targetQuestion = extractedMcqs.find(q => q.id === selectedTargetQuestionId);

  // Smooth Direct DOM References (Bypasses React Re-renders during Mouse Moves for 60-120fps performance!)
  const panRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const zoomLevelRef = useRef<number>(1);
  const isDraggingRef = useRef<boolean>(false);
  const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const isSpacePressedRef = useRef<boolean>(false);

  // Crop drawing direct DOM references
  const isDrawingCropRef = useRef<boolean>(false);
  const cropStartRef = useRef<{ xPct: number; yPct: number }>({ xPct: 0, yPct: 0 });
  const activeCropBoxRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);

  const imageContainerRef = useRef<HTMLDivElement | null>(null);
  const lightboxImgRef = useRef<HTMLImageElement | null>(null);
  const cropBoxOverlayRef = useRef<HTMLDivElement | null>(null);
  const cropBadgeRef = useRef<HTMLDivElement | null>(null);

  // Sync zoomLevelRef
  useEffect(() => {
    zoomLevelRef.current = zoomLevel;
    if (imageContainerRef.current) {
      imageContainerRef.current.style.transition = 'transform 0.15s ease-out';
      imageContainerRef.current.style.transform = `translate3d(${panRef.current.x}px, ${panRef.current.y}px, 0) scale(${zoomLevel})`;
    }
  }, [zoomLevel]);

  // Target question: the one the tool was opened for (if it is on this page), otherwise the first question of the page.
  // Runs on opening and on a page change only, so attaching figures (which changes the questions) never resets it.
  const openedRef = useRef(false);
  useEffect(() => {
    const onThisPage = extractedMcqs
      .filter(q => q.pageId === activePage.id || q.pageNumber === activePage.pageNumber)
      .sort((a, b) => (a.question_r || 0) - (b.question_r || 0));
    const firstOpen = !openedRef.current;
    openedRef.current = true;
    if (firstOpen && initialTargetQuestionId && (!onThisPage.length || onThisPage.some(q => q.id === initialTargetQuestionId))) {
      setSelectedTargetQuestionId(initialTargetQuestionId);
    } else if (onThisPage.length > 0) {
      setSelectedTargetQuestionId(onThisPage[0].id);
      if (!firstOpen) setSequenceStart('question');
    } else if (extractedMcqs.length > 0 && !selectedTargetQuestionId) {
      setSelectedTargetQuestionId(extractedMcqs[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageIndex]);

  // Reset pan on page change
  const handlePageSwitch = useCallback((newIdx: number) => {
    if (newIdx < 0 || newIdx >= pages.length) return;
    panRef.current = { x: 0, y: 0 };
    setZoomLevel(1);
    if (imageContainerRef.current) {
      imageContainerRef.current.style.transition = 'none';
      imageContainerRef.current.style.transform = `translate3d(0px, 0px, 0) scale(1)`;
    }
    if (onPageIndexChange) {
      onPageIndexChange(newIdx);
    }
  }, [pages.length, onPageIndexChange]);

  // Smooth Direct Drag / Pan Handler
  const handleMouseDown = (e: React.MouseEvent) => {
    const isPanAction =
      e.button === 1 || // Middle click
      e.button === 2 || // Right click
      isSpacePressedRef.current ||
      toolMode === 'pan';

    if (!isPanAction && e.button === 0 && toolMode === 'crop') {
      // Start Crop Drawing directly on Image
      handleCropMouseDown(e);
      return;
    }

    // Start Pan Dragging
    isDraggingRef.current = true;
    dragStartRef.current = {
      x: e.clientX - panRef.current.x,
      y: e.clientY - panRef.current.y
    };

    if (imageContainerRef.current) {
      imageContainerRef.current.style.transition = 'none'; // CRITICAL: Disable transition while dragging for 0ms lag!
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    // 1. Image Panning (Move)
    if (isDraggingRef.current) {
      const newX = e.clientX - dragStartRef.current.x;
      const newY = e.clientY - dragStartRef.current.y;
      panRef.current = { x: newX, y: newY };

      if (imageContainerRef.current) {
        imageContainerRef.current.style.transform = `translate3d(${newX}px, ${newY}px, 0) scale(${zoomLevelRef.current})`;
      }
      return;
    }

    // 2. Crop Box Drawing (Direct DOM update - 0 React re-renders)
    if (isDrawingCropRef.current) {
      handleCropMouseMove(e);
    }
  };

  const handleMouseUp = () => {
    if (isDraggingRef.current) {
      isDraggingRef.current = false;
    }
    if (isDrawingCropRef.current) {
      handleCropMouseUp();
    }
  };

  // Direct Crop Selection Down
  const handleCropMouseDown = (e: React.MouseEvent) => {
    if (!lightboxImgRef.current) return;
    const rect = lightboxImgRef.current.getBoundingClientRect();
    if (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    ) {
      return;
    }

    const xPct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    const yPct = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));

    isDrawingCropRef.current = true;
    cropStartRef.current = { xPct, yPct };
    activeCropBoxRef.current = { x: xPct, y: yPct, width: 0, height: 0 };

    if (cropBoxOverlayRef.current) {
      cropBoxOverlayRef.current.style.display = 'block';
      cropBoxOverlayRef.current.style.left = `${xPct}%`;
      cropBoxOverlayRef.current.style.top = `${yPct}%`;
      cropBoxOverlayRef.current.style.width = '0%';
      cropBoxOverlayRef.current.style.height = '0%';
    }
    if (cropBadgeRef.current) {
      cropBadgeRef.current.textContent = '0% × 0%';
    }
  };

  // Direct Crop Selection Move
  const handleCropMouseMove = (e: React.MouseEvent) => {
    if (!isDrawingCropRef.current || !lightboxImgRef.current) return;
    const rect = lightboxImgRef.current.getBoundingClientRect();

    const curX = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    const curY = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));

    const boxX = Math.min(cropStartRef.current.xPct, curX);
    const boxY = Math.min(cropStartRef.current.yPct, curY);
    const boxW = Math.abs(curX - cropStartRef.current.xPct);
    const boxH = Math.abs(curY - cropStartRef.current.yPct);

    activeCropBoxRef.current = {
      x: Number(boxX.toFixed(2)),
      y: Number(boxY.toFixed(2)),
      width: Number(boxW.toFixed(2)),
      height: Number(boxH.toFixed(2))
    };

    if (cropBoxOverlayRef.current) {
      cropBoxOverlayRef.current.style.left = `${boxX}%`;
      cropBoxOverlayRef.current.style.top = `${boxY}%`;
      cropBoxOverlayRef.current.style.width = `${boxW}%`;
      cropBoxOverlayRef.current.style.height = `${boxH}%`;
    }
    if (cropBadgeRef.current) {
      cropBadgeRef.current.textContent = `${Math.round(boxW)}% × ${Math.round(boxH)}%`;
    }
  };

  // Direct Crop Selection Up
  const handleCropMouseUp = async () => {
    if (!isDrawingCropRef.current) return;
    isDrawingCropRef.current = false;

    if (cropBoxOverlayRef.current) {
      cropBoxOverlayRef.current.style.display = 'none';
    }

    const box = activeCropBoxRef.current;
    if (!box || box.width < 1.5 || box.height < 1.5) {
      activeCropBoxRef.current = null;
      return;
    }

    try {
      const croppedUrl = await cropImageRegion(activePage.imageUrl, box);

      // Auto-sequence target field: Q, A, B, C, D, Sol in drawing order, from where this question starts
      const startIdx = Math.max(0, FIELD_SEQUENCE.indexOf(sequenceStart));
      const nextField = FIELD_SEQUENCE[(startIdx + stagedCrops.length) % FIELD_SEQUENCE.length];

      const newItem: StagedCrop = {
        id: `crop_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        box,
        dataUrl: croppedUrl,
        targetField: nextField,
        pageId: activePage.id,
        asSvg: newCropsAsSvg,
      };

      setStagedCrops(prev => [...prev, newItem]);
      if (newItem.asSvg) startSvg(newItem);
      activeCropBoxRef.current = null;
    } catch (err) {
      console.error('Failed to crop figure region:', err);
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.stopPropagation();
    const delta = e.deltaY < 0 ? 0.25 : -0.25;
    setZoomLevel(prev => Math.max(0.5, Math.min(5, Number((prev + delta).toFixed(2)))));
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    if (toolMode === 'crop') return;
    e.stopPropagation();
    if (zoomLevel === 1) {
      setZoomLevel(2.5);
    } else {
      setZoomLevel(1);
      panRef.current = { x: 0, y: 0 };
    }
  };

  // Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const targetTag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      const isInput = targetTag === 'input' || targetTag === 'textarea' || targetTag === 'select';

      if (!isInput && e.code === 'Space') {
        e.preventDefault();
        isSpacePressedRef.current = true;
        return;
      }
      if (!isInput && (e.key === 'c' || e.key === 'C')) {
        setToolMode('crop');
        return;
      }
      if (!isInput && (e.key === 'h' || e.key === 'H' || e.key === 'v' || e.key === 'V')) {
        setToolMode('pan');
        return;
      }

      if (!isInput && e.key === 'Enter' && stagedCrops.length > 0) {
        // Enter saves the staged crops, so a question takes: draw, draw, Enter.
        e.preventDefault();
        saveRef.current();
        return;
      }
      if (!isInput && (e.key === 'Backspace' || e.key === 'Delete') && stagedCrops.length > 0) {
        e.preventDefault();
        handleRemoveStagedCrop(stagedCrops[stagedCrops.length - 1].id);
        return;
      }

      if (e.key === 'Escape') {
        if (stagedCrops.length > 0) {
          stagedCrops.forEach(crop => handleRemoveStagedCrop(crop.id));
          return;
        }
        onClose();
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        if (canPrev) handlePageSwitch(pageIndex - 1);
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        if (canNext) handlePageSwitch(pageIndex + 1);
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setZoomLevel(prev => Math.min(5, Number((prev + 0.5).toFixed(2))));
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        setZoomLevel(prev => Math.max(0.5, Number((prev - 0.5).toFixed(2))));
      } else if (e.key === '0') {
        e.preventDefault();
        setZoomLevel(1);
        panRef.current = { x: 0, y: 0 };
        if (imageContainerRef.current) {
          imageContainerRef.current.style.transform = `translate3d(0px, 0px, 0) scale(1)`;
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        isSpacePressedRef.current = false;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [pageIndex, canPrev, canNext, stagedCrops, onClose, handlePageSwitch]);

  function handleRemoveStagedCrop(cropId: string) {
    svgJobs.current.get(cropId)?.controller.abort();
    svgJobs.current.delete(cropId);
    setStagedCrops(prev => prev.filter(c => c.id !== cropId));
  }

  const handleToggleSvg = (crop: StagedCrop) => {
    setStagedCrops(prev => prev.map(c => c.id === crop.id ? { ...c, asSvg: !c.asSvg } : c));
    if (!crop.asSvg) startSvg(crop);
  };

  const handleUpdateStagedCropField = (cropId: string, newField: FigureTargetField) => {
    setStagedCrops(prev => prev.map(c => c.id === cropId ? { ...c, targetField: newField } : c));
  };

  const handleAutoSequenceStagedCrops = () => {
    setStagedCrops(prev => prev.map((c, i) => ({
      ...c,
      targetField: FIELD_SEQUENCE[i % FIELD_SEQUENCE.length]
    })));
  };

  // Reuse completed uploads if another crop in the same batch fails.
  const completedUploads = useRef(new Map<string, Awaited<ReturnType<typeof uploadFigureImage>>>());

  const handleSaveAndAttachAllFigures = async () => {
    // A ref, not state: two quick Enters arrive before React re-renders, and must not upload everything twice.
    if (stagedCrops.length === 0 || !selectedTargetQuestionId || savingRef.current) return;
    savingRef.current = true;
    setIsUploadingFigure(true);
    try {
      const qNum = targetQuestion ? targetQuestion.question_r : '';
      let svgFallbacks = 0;

      // All crops upload in parallel. An SVG crop waits for its SVG (usually already made); if that failed, the
      // cropped image is attached instead, so one bad SVG never blocks the rest.
      const uploadPromises = stagedCrops.map(async (crop): Promise<UploadedFigure> => {
        let imageData = crop.dataUrl;
        let svg: string | undefined;
        if (crop.asSvg) {
          try {
            const figure = await svgJobs.current.get(crop.id)?.promise;
            if (figure) { imageData = figure.png; svg = figure.svg; } else svgFallbacks++;
          } catch { svgFallbacks++; }
        }
        const key = `${crop.id}:${crop.targetField}:${svg ? 'svg' : 'image'}`;
        const res = completedUploads.current.get(key) || await uploadFigureImage({
          imageData, svg, questionNumber: qNum, targetField: crop.targetField, setName,
        });
        completedUploads.current.set(key, res);
        return { targetField: crop.targetField, url: res.url, storageProvider: res.storageProvider, svg: !!svg };
      });

      const results = await Promise.allSettled(uploadPromises);
      const uploadedResults = results.map(result => {
        if (result.status === 'rejected') throw result.reason;
        return result.value;
      });

      const targets = figureTargets(extractedMcqs, selectedTargetQuestionId, uploadedResults, shareWithGroup);
      for (const { question, uploads } of targets) onUpdateQuestion(question.id, applyFigureUploads(question, uploads));

      // Stay open and move on to the next question of this page: cropping a whole page is draw, draw, Enter, repeat.
      const position = pageQuestions.findIndex(q => q.id === selectedTargetQuestionId);
      const next = position >= 0 ? pageQuestions[position + 1] : undefined;
      const sharedNote = targets.length > 1 ? ` and ${targets.length - 1} more question(s) of its group` : '';
      const svgNote = svgFallbacks ? ` (${svgFallbacks} SVG could not be made: the cropped image was used)` : '';
      setFigureSuccessToast(`✓ Attached ${uploadedResults.length} figure(s) to Q.${qNum}${sharedNote}${svgNote}.${next ? ` Next: Q.${next.question_r}` : ''}`);
      setTimeout(() => setFigureSuccessToast(null), svgFallbacks ? 7000 : 4000);

      stagedCrops.forEach(crop => svgJobs.current.delete(crop.id));
      setStagedCrops([]);
      setShareWithGroup(false);
      setSequenceStart('question');
      if (next) setSelectedTargetQuestionId(next.id);
    } catch (err: any) {
      alert(`Failed to save figures: ${err?.message || err}`);
    } finally {
      savingRef.current = false;
      setIsUploadingFigure(false);
    }
  };
  saveRef.current = () => { void handleSaveAndAttachAllFigures(); };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/95 backdrop-blur-md flex flex-col select-none overflow-hidden animate-fade-in"
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* Top Control Bar */}
      <div className="flex items-center justify-between px-5 py-3 bg-slate-950/90 border-b border-white/[0.1] z-20 shrink-0">
        {/* Page Indicator & Title */}
        <div className="flex items-center gap-3">
          <span className="px-3 py-1 rounded-xl bg-accent text-on-accent font-semibold text-xs shadow-md ">
            Page {activePage.pageNumber} of {pages.length}
          </span>
          <span className="text-xs text-slate-300 font-medium hidden sm:inline truncate max-w-xs">
            {setName || 'Mock Test Examination Paper'}
          </span>
          <span className="text-[11px] text-slate-400 hidden md:inline">
            (Right-Click or Space to Drag Move • Scroll to Zoom up to 500%)
          </span>
        </div>

        {/* Zoom Controls Bar */}
        <div className="flex items-center gap-1.5 bg-white/[0.06] p-1 rounded-xl border border-white/[0.1]">
          <button
            type="button"
            onClick={() => setZoomLevel(prev => Math.max(0.5, Number((prev - 0.5).toFixed(2))))}
            disabled={zoomLevel <= 0.5}
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.1] transition-all disabled:opacity-30"
            title="Zoom Out (Hotkey: -)"
          >
            <ZoomOut className="w-4 h-4" />
          </button>

          <div className="px-2.5 py-0.5 text-xs font-mono font-semibold text-amber-300 min-w-[54px] text-center bg-black/40 rounded-lg">
            {Math.round(zoomLevel * 100)}%
          </div>

          <button
            type="button"
            onClick={() => setZoomLevel(prev => Math.min(5, Number((prev + 0.5).toFixed(2))))}
            disabled={zoomLevel >= 5}
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.1] transition-all disabled:opacity-30"
            title="Zoom In (Hotkey: +)"
          >
            <ZoomIn className="w-4 h-4" />
          </button>

          <div className="w-[1px] h-4 bg-white/[0.15] mx-0.5" />

          {/* Quick Zoom Presets */}
          <button
            type="button"
            onClick={() => {
              setZoomLevel(1);
              panRef.current = { x: 0, y: 0 };
              if (imageContainerRef.current) {
                imageContainerRef.current.style.transform = `translate3d(0px, 0px, 0) scale(1)`;
              }
            }}
            className={`px-2 py-0.5 rounded-lg text-[11px] font-bold transition-all ${
              zoomLevel === 1 ? 'bg-surface-3 text-ink shadow-[inset_0_0_0_1px_rgb(255_255_255/0.14)]' : 'text-slate-300 hover:text-white'
            }`}
            title="Reset to 100% Fit"
          >
            100%
          </button>
          <button
            type="button"
            onClick={() => setZoomLevel(2.5)}
            className={`px-2 py-0.5 rounded-lg text-[11px] font-bold transition-all hidden sm:block ${
              zoomLevel === 2.5 ? 'bg-surface-3 text-ink shadow-[inset_0_0_0_1px_rgb(255_255_255/0.14)]' : 'text-slate-300 hover:text-white'
            }`}
            title="Zoom 250%"
          >
            250%
          </button>
          <button
            type="button"
            onClick={() => setZoomLevel(5)}
            className={`px-2 py-0.5 rounded-lg text-[11px] font-bold transition-all ${
              zoomLevel === 5 ? 'bg-surface-3 text-ink shadow-[inset_0_0_0_1px_rgb(255_255_255/0.14)]' : 'text-slate-300 hover:text-white'
            }`}
            title="Maximum 500% Zoom"
          >
            500%
          </button>

          <button
            type="button"
            onClick={() => {
              setZoomLevel(1);
              panRef.current = { x: 0, y: 0 };
              if (imageContainerRef.current) {
                imageContainerRef.current.style.transform = `translate3d(0px, 0px, 0) scale(1)`;
              }
            }}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.1] transition-all"
            title="Reset Zoom and Center (Hotkey: 0)"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Tool Mode Switcher & Close Controls */}
        <div className="flex items-center gap-2">
          {/* Pan / Move Tool */}
          <button
            type="button"
            onClick={() => setToolMode('pan')}
            className={`px-2.5 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 transition-all ${
              toolMode === 'pan'
                ? 'bg-accent text-on-accent border-amber-400 shadow-md '
                : 'bg-white/[0.06] hover:bg-white/[0.12] border-white/[0.15] text-slate-200'
            }`}
            title="Pan / Move Mode (Hotkeys: Space or H / Right-click drag)"
          >
            <Hand className="w-3.5 h-3.5" />
            <span>Move</span>
          </button>

          {/* Multi-Crop Tool */}
          <button
            type="button"
            onClick={() => setToolMode('crop')}
            className={`px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 transition-all shadow-md ${
              toolMode === 'crop'
                ? 'bg-accent border-orange-400 text-on-accent ring-2 ring-orange-500/40 '
                : 'bg-white/[0.06] hover:bg-white/[0.12] border-white/[0.15] text-slate-200'
            }`}
            title="Multi-Crop Mode (Hotkey: C) - Draw multiple crops on page and save all in 1-Click"
          >
            <Scissors className="w-3.5 h-3.5 text-amber-300" />
            <span>✂ Multi-Crop {stagedCrops.length > 0 ? `(${stagedCrops.length})` : ''}</span>
          </button>

          {/* What new crops become: the cropped image, or a clean SVG made by the AI */}
          {createSvg && (
            <div className="flex items-center gap-0.5 p-0.5 rounded-xl bg-white/[0.06] border border-white/[0.15]" role="group" aria-label="New crops as">
              {([[false, 'Image'], [true, 'SVG']] as const).map(([svg, label]) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={newCropsAsSvg === svg}
                  onClick={() => setNewCropsAsSvg(svg)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${
                    newCropsAsSvg === svg ? 'bg-surface-3 text-ink shadow-[inset_0_0_0_1px_rgb(255_255_255/0.14)]' : 'text-slate-300 hover:text-white'
                  }`}
                  title={svg ? 'New crops are redrawn as clean SVG by the AI (starts at once, in the background)' : 'New crops are attached as the cropped image'}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 hover:text-white border border-white/[0.1] transition-all flex items-center gap-1.5 text-xs font-semibold"
            title="Close (Esc)"
          >
            <X className="w-4 h-4" />
            <span className="hidden sm:inline">Close (Esc)</span>
          </button>
        </div>
      </div>

      {/* Main Viewport */}
      <div
        className={`flex-1 relative overflow-hidden flex items-center justify-center p-2 ${
          toolMode === 'pan' ? 'cursor-grab active:cursor-grabbing' : 'cursor-crosshair'
        }`}
        onMouseDown={handleMouseDown}
        onWheel={handleWheel}
        onDoubleClick={handleDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
      >
        {/* Cropping Mode Hint Pill */}
        {toolMode === 'crop' && (
          <div className="absolute top-4 left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-full bg-black/85 border border-accent/60 text-orange-200 text-xs font-semibold shadow-2xl backdrop-blur flex items-center gap-2 pointer-events-none">
            <span className="w-2 h-2 rounded-full bg-accent animate-ping" />
            <span>
              Drag across each figure • <b>Enter</b> saves • <b>Backspace</b> removes the last • <b>Right-click or Space</b> to move • Staged: <b className="text-amber-300">{stagedCrops.length}</b>
            </span>
          </div>
        )}

        {/* Toast Notification */}
        {figureSuccessToast && (
          <div className="absolute top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-2xl bg-emerald-600 text-white text-xs font-bold shadow-2xl flex items-center gap-2 animate-in fade-in zoom-in duration-150">
            <CheckCheck className="w-4 h-4" />
            <span>{figureSuccessToast}</span>
          </div>
        )}

        {/* Floating Previous Page Button */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (canPrev) handlePageSwitch(pageIndex - 1);
          }}
          disabled={!canPrev}
          className="absolute left-4 top-1/2 -translate-y-1/2 z-30 p-3 rounded-2xl bg-black/80 hover:bg-amber-500 border border-white/[0.15] text-white hover:text-black shadow-2xl transition-all disabled:opacity-20 disabled:pointer-events-none group"
          title="Previous Page (Hotkey: Left Arrow ←)"
        >
          <ChevronLeft className="w-6 h-6 group-hover:-translate-x-0.5 transition-transform" />
        </button>

        {/* Floating Next Page Button */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (canNext) handlePageSwitch(pageIndex + 1);
          }}
          disabled={!canNext}
          className="absolute right-4 top-1/2 -translate-y-1/2 z-30 p-3 rounded-2xl bg-black/80 hover:bg-amber-500 border border-white/[0.15] text-white hover:text-black shadow-2xl transition-all disabled:opacity-20 disabled:pointer-events-none group"
          title="Next Page (Hotkey: Right Arrow →)"
        >
          <ChevronRight className="w-6 h-6 group-hover:translate-x-0.5 transition-transform" />
        </button>

        {/* Zoomable & Draggable Page Image Container (Zero-lag Direct Transform) */}
        <div
          ref={imageContainerRef}
          className="select-none relative inline-block will-change-transform"
          style={{
            transform: `translate3d(${panRef.current.x}px, ${panRef.current.y}px, 0) scale(${zoomLevel})`,
            transformOrigin: 'center center'
          }}
        >
          <img
            ref={lightboxImgRef}
            src={activePage.imageUrl}
            alt={`Page ${activePage.pageNumber} High-Res`}
            draggable={false}
            className={`max-w-[85vw] max-h-[82vh] object-contain rounded-lg shadow-2xl border border-white/[0.1] ${
              toolMode === 'crop' ? 'cursor-crosshair' : 'pointer-events-none'
            }`}
          />

          {/* Staged Crops Overlays on the Page with Badges and Remove Buttons */}
          {stagedCrops.map((crop, idx) => {
            // A crop belongs to the page it was drawn on; other pages do not show it.
            if (crop.pageId !== activePage.id) return null;
            const badgeLabel = (crop.targetField === 'question'
              ? 'Q'
              : crop.targetField === 'solution'
              ? 'Sol'
              : crop.targetField.replace('option', 'Opt ')) + (crop.asSvg ? ' · SVG' : '');

            return (
              <div
                key={crop.id}
                className="absolute border-2 border-emerald-400 bg-emerald-500/20 shadow-[0_0_10px_rgba(52,211,153,0.5)] rounded z-25 group"
                style={{
                  left: `${crop.box.x}%`,
                  top: `${crop.box.y}%`,
                  width: `${crop.box.width}%`,
                  height: `${crop.box.height}%`,
                }}
              >
                <div className="absolute -top-6 left-0 flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-950/95 text-emerald-200 font-mono text-[11px] font-bold whitespace-nowrap shadow border border-emerald-400/60 pointer-events-auto">
                  <span>#{idx + 1} [{badgeLabel}]</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemoveStagedCrop(crop.id);
                    }}
                    className="ml-1 text-slate-300 hover:text-white hover:bg-red-500/80 rounded px-1 transition-colors"
                    title="Remove this crop"
                  >
                    ✕
                  </button>
                </div>
              </div>
            );
          })}

          {/* Direct DOM Active Drawing Cropping Selection Box Overlay (0 React Re-renders!) */}
          <div
            ref={cropBoxOverlayRef}
            className="absolute border-2 border-accent bg-accent/20 shadow-[0_0_12px_rgba(255,107,43,0.7)] pointer-events-none rounded z-30"
            style={{ display: 'none', left: '0%', top: '0%', width: '0%', height: '0%' }}
          >
            <div
              ref={cropBadgeRef}
              className="absolute -top-6 left-0 px-1.5 py-0.5 rounded bg-black/90 text-white font-mono text-[11px] font-bold whitespace-nowrap shadow border border-accent/60"
            >
              0% × 0%
            </div>
          </div>
        </div>

        {/* Floating Multi-Crop Batch Panel */}
        {stagedCrops.length > 0 && (
          <div
            className="absolute right-6 top-6 z-40 w-96 bg-slate-900/95 border border-white/20 rounded-2xl p-4 shadow-2xl backdrop-blur-xl flex flex-col gap-3 text-white animate-in slide-in-from-right-4 duration-200 max-h-[85vh] overflow-y-auto"
            onClick={e => e.stopPropagation()}
            onMouseDown={e => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-white/10 pb-2">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-lg bg-accent/20 text-accent">
                  <Scissors className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wide text-white">
                    Multi-Crop Staged ({stagedCrops.length})
                  </h4>
                  <p className="text-[11px] text-slate-400">Save all cropped diagrams in 1-Click</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => stagedCrops.forEach(crop => handleRemoveStagedCrop(crop.id))}
                className="p-1 text-slate-400 hover:text-rose-400 text-[11px] font-bold flex items-center gap-1 hover:bg-white/5 rounded-lg px-2"
                title="Clear all staged crops"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear All</span>
              </button>
            </div>

            {/* Target Question Picker */}
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-bold text-slate-300">Target Question for All Crops:</label>
              <select
                value={selectedTargetQuestionId}
                onChange={(e) => setSelectedTargetQuestionId(e.target.value)}
                className="bg-black/60 border border-white/15 rounded-xl px-2.5 py-1.5 text-xs text-white outline-none focus:border-accent"
              >
                {extractedMcqs.length === 0 ? (
                  <option value="">No questions extracted yet</option>
                ) : (
                  ([['This page', pageQuestions], ['Other pages', otherQuestions]] as const).map(([group, list]) => list.length > 0 && (
                    <optgroup key={group} label={group} className="bg-slate-900 text-white">
                      {list.map((q) => (
                        <option key={q.id} value={q.id} className="bg-slate-900 text-white">
                          Q.{q.question_r || '?'} (Page {q.pageNumber || '?'}) - {q.question_hi ? q.question_hi.replace(/<[^>]*>/g, '').substring(0, 32) : 'Question'}...
                        </option>
                      ))}
                    </optgroup>
                  ))
                )}
              </select>
              {targetQuestion?.passageGroupId && stagedCrops.some(crop => crop.targetField === 'question') && (
                <label className="flex items-center gap-1.5 text-[11px] text-slate-300 mt-1">
                  <input type="checkbox" checked={shareWithGroup} onChange={e => setShareWithGroup(e.target.checked)} />
                  Question figures go to every question of this passage group
                </label>
              )}
            </div>

            {/* Auto-Order Sequence Button */}
            <div className="flex items-center justify-between bg-white/[0.04] p-1.5 rounded-xl border border-white/10">
              <span className="text-[11px] text-slate-400">Need standard sequence?</span>
              <button
                type="button"
                onClick={handleAutoSequenceStagedCrops}
                className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 font-bold text-[11px] flex items-center gap-1 border border-amber-500/30 transition-all"
                title="Auto-assign: 1st=Q, 2nd=Opt A, 3rd=Opt B, 4th=Opt C, 5th=Opt D, 6th=Sol"
              >
                <Sparkles className="w-3 h-3" />
                <span>Auto-Order (Q ➔ A ➔ B ➔ C ➔ D)</span>
              </button>
            </div>

            {/* Staged Crops List */}
            <div className="flex flex-col gap-2 max-h-56 overflow-y-auto pr-1">
              {stagedCrops.map((crop, idx) => (
                <div
                  key={crop.id}
                  className="flex items-center gap-2 p-2 rounded-xl bg-black/40 border border-white/10"
                >
                  {/* Number Badge & Thumbnail */}
                  <div className="relative shrink-0 w-12 h-12 bg-white rounded-lg flex items-center justify-center overflow-hidden border border-white/20">
                    <img
                      src={crop.asSvg && crop.svgState?.status === 'ready' ? crop.svgState.png : crop.dataUrl}
                      alt={`Crop ${idx + 1}`}
                      className="max-h-full max-w-full object-contain"
                    />
                    {crop.asSvg && crop.svgState?.status === 'working' && (
                      <span className="absolute inset-0 flex items-center justify-center bg-black/50"><Loader2 className="w-4 h-4 animate-spin text-white" /></span>
                    )}
                    <span className="absolute bottom-0 right-0 px-1 rounded-tl bg-black/80 text-[11px] font-mono text-white font-semibold">
                      #{idx + 1}
                    </span>
                  </div>

                  {/* Target Field Selector Pills */}
                  <div className="flex-1 flex flex-col gap-1">
                    <span className="text-[11px] text-slate-400 font-medium flex items-center gap-1.5">
                      Assign To:
                      {crop.pageId !== activePage.id && <span className="text-amber-300">(P.{pages.find(p => p.id === crop.pageId)?.pageNumber})</span>}
                      {createSvg && (
                        <button
                          type="button"
                          onClick={() => handleToggleSvg(crop)}
                          aria-pressed={crop.asSvg}
                          className={`ml-auto px-1.5 py-px rounded text-[11px] font-bold ${crop.asSvg ? 'bg-sky-500/25 text-sky-200' : 'bg-white/5 text-slate-300 hover:bg-white/10'}`}
                          title={crop.asSvg ? 'Attach the cropped image instead' : 'Redraw this crop as a clean SVG'}
                        >
                          {crop.asSvg ? 'SVG ✓' : 'SVG'}
                        </button>
                      )}
                    </span>
                    {crop.asSvg && crop.svgState?.status === 'failed' && (
                      <span className="text-[11px] text-amber-300" title={crop.svgState.error}>SVG not made: the image will be used. Click SVG twice to retry.</span>
                    )}
                    <div className="flex flex-wrap gap-1">
                      {[
                        { id: 'question', label: 'Q' },
                        { id: 'option1', label: 'A' },
                        { id: 'option2', label: 'B' },
                        { id: 'option3', label: 'C' },
                        { id: 'option4', label: 'D' },
                        { id: 'solution', label: 'Sol' }
                      ].map((tgt) => (
                        <button
                          key={tgt.id}
                          type="button"
                          onClick={() => handleUpdateStagedCropField(crop.id, tgt.id as FigureTargetField)}
                          className={`px-2 py-0.5 rounded text-[11px] font-bold transition-all ${
                            crop.targetField === tgt.id
                              ? 'bg-surface-3 text-ink shadow-[inset_0_0_0_1px_rgb(255_255_255/0.14)]'
                              : 'bg-white/5 hover:bg-white/10 text-slate-300'
                          }`}
                        >
                          {tgt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Remove this crop button */}
                  <button
                    type="button"
                    onClick={() => handleRemoveStagedCrop(crop.id)}
                    className="p-1 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                    title="Remove crop"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <span className="text-xs text-slate-400">Google Drive · Anyone with the link can view</span>
            {/* Actions */}
            <div className="flex items-center gap-2 pt-1 border-t border-white/10">
              <button
                type="button"
                onClick={() => stagedCrops.forEach(crop => handleRemoveStagedCrop(crop.id))}
                className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveAndAttachAllFigures}
                disabled={isUploadingFigure || !selectedTargetQuestionId}
                className="flex-1 px-4 py-2 rounded-xl bg-accent hover:shadow-lg text-on-accent text-xs font-bold flex items-center justify-center gap-1.5 transition-all disabled:opacity-40"
              >
                {isUploadingFigure ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Saving All ({stagedCrops.length})...</span>
                  </>
                ) : (
                  <>
                    <Save className="w-3.5 h-3.5" />
                    <span>Save & Attach All ({stagedCrops.length}) · Enter</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* Bottom Quick Page Thumbnails Strip */}
        <div
          className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 px-3 py-2 rounded-2xl bg-slate-950/90 border border-white/[0.15] shadow-2xl backdrop-blur-md max-w-[90vw] overflow-x-auto no-scrollbar"
          onClick={e => e.stopPropagation()}
          onMouseDown={e => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              if (canPrev) handlePageSwitch(pageIndex - 1);
            }}
            disabled={!canPrev}
            className="px-2 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-bold text-slate-300 disabled:opacity-30 flex items-center gap-1"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Prev</span>
          </button>

          {pages.map((p, idx) => (
            <button
              key={p.id}
              type="button"
              onClick={() => handlePageSwitch(idx)}
              className={`px-2.5 py-1 rounded-xl text-xs font-bold transition-all shrink-0 flex items-center gap-1.5 ${
                idx === pageIndex
                  ? 'bg-surface-3 text-ink shadow-[inset_0_0_0_1px_rgb(255_255_255/0.14)]'
                  : 'bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 hover:text-white'
              }`}
            >
              <span>P.{p.pageNumber}</span>
              {(p.items && p.items.length > 0) && (
                <span
                  className={`text-[11px] px-1.5 py-px rounded-full font-mono font-bold ${
                    idx === pageIndex ? 'bg-black/20 text-black' : 'bg-emerald-500/20 text-emerald-300'
                  }`}
                >
                  {p.items.length}
                </span>
              )}
            </button>
          ))}

          <button
            type="button"
            onClick={() => {
              if (canNext) handlePageSwitch(pageIndex + 1);
            }}
            disabled={!canNext}
            className="px-2 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-bold text-slate-300 disabled:opacity-30 flex items-center gap-1"
          >
            <span className="hidden sm:inline">Next</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
