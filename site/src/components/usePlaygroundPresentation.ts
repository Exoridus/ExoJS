import { type CSSProperties, type PointerEvent, useCallback, useEffect, useRef, useState } from 'react';

import { fitFloatingPreview, type PreviewPosition, type PreviewViewport, snapFloatingPreview } from '../lib/preview-presentation';

type PreviewMode = 'sticky' | 'floating' | 'inline';
const INITIAL_VIEWPORT: PreviewViewport = { left: 0, top: 0, width: 1280, height: 720, bottomInset: 0 };

/** Presentation changes only the frame's CSS box; its browsing context stays mounted. */
export const usePlaygroundPresentation = (compact: boolean) => {
  const [mode, setMode] = useState<PreviewMode>('sticky');
  const [expanded, setExpanded] = useState(false);
  const [stowed, setStowed] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [toolsDocked, setToolsDocked] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [viewport, setViewport] = useState(INITIAL_VIEWPORT);
  const [position, setPosition] = useState<PreviewPosition>({ x: Number.MAX_SAFE_INTEGER, y: Number.MAX_SAFE_INTEGER });
  const [controlsVisible, setControlsVisible] = useState(false);
  const toolsSlotRef = useRef<HTMLDivElement | null>(null);
  const toolsSurfaceRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointer: number; x: number; y: number; origin: PreviewPosition } | null>(null);
  const hideControlsRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let frame = 0;

    const measure = (): void => {
      frame = 0;
      const visual = window.visualViewport;
      const top = visual?.offsetTop ?? 0;
      const height = visual?.height ?? window.innerHeight;
      const left = visual?.offsetLeft ?? 0;
      const width = visual?.width ?? window.innerWidth;
      const keyboard = compact && window.innerHeight - height > 140;
      const docked = compact && (toolsSlotRef.current?.getBoundingClientRect().top ?? 1) < top;
      const styles = toolsSurfaceRef.current ? getComputedStyle(toolsSurfaceRef.current) : null;
      const safe = (edge: string): number => Number.parseFloat(styles?.getPropertyValue(`--preview-safe-${edge}`) ?? '0') || 0;
      const toolHeight = toolsOpen ? Math.min(260, Math.max(120, height * 0.4)) + 34 : 34;
      setKeyboardOpen(keyboard);
      setToolsDocked(docked);
      setViewport(previous => {
        const next = {
          left,
          top,
          width,
          height,
          bottomInset: docked ? toolHeight + 8 : 8,
          safeTop: safe('top'),
          safeRight: safe('right'),
          safeBottom: safe('bottom'),
          safeLeft: safe('left'),
        };

        return Object.keys(next).every(key => previous[key as keyof PreviewViewport] === next[key as keyof PreviewViewport])
          ? previous
          : next;
      });
    };

    const schedule = (): void => {
      if (!frame) {
        frame = requestAnimationFrame(measure);
      }
    };

    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('scroll', schedule);

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('scroll', schedule);
    };
  }, [compact, toolsOpen]);

  useEffect(
    () => () => {
      if (hideControlsRef.current) {
        clearTimeout(hideControlsRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    if (!expanded) {
      return;
    }

    const close = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setExpanded(false);
      }
    };

    document.addEventListener('keydown', close);

    return () => document.removeEventListener('keydown', close);
  }, [expanded]);

  const revealControls = useCallback((): void => {
    setControlsVisible(true);

    if (hideControlsRef.current) {
      clearTimeout(hideControlsRef.current);
    }

    hideControlsRef.current = setTimeout(() => setControlsVisible(false), 3200);
  }, []);

  // A short visible viewport must leave room for source, including browsers that resize
  // their layout viewport with the keyboard and phones rotated into landscape.
  const cramped = viewport.height - ((viewport.width * 9) / 16 + 33) < 200;
  const effectiveMode: PreviewMode = compact && (keyboardOpen || cramped) && mode === 'sticky' ? 'inline' : mode;
  const floating = compact && effectiveMode === 'floating' && !expanded;
  const rect = fitFloatingPreview(position, viewport);
  const stowLeft = rect.x + rect.width / 2 < viewport.left + viewport.width / 2;
  let frameStyle: CSSProperties | undefined;

  if (expanded) {
    frameStyle = {
      position: 'fixed',
      left: viewport.left + (viewport.safeLeft ?? 0) + 8,
      top: viewport.top + (viewport.safeTop ?? 0) + 8,
      width: viewport.width - (viewport.safeLeft ?? 0) - (viewport.safeRight ?? 0) - 16,
      height: viewport.height - (viewport.safeTop ?? 0) - (viewport.safeBottom ?? 0) - 16,
      zIndex: 100,
    };
  } else if (floating) {
    frameStyle = {
      position: 'fixed',
      left: rect.x,
      top: rect.y,
      width: rect.width,
      height: rect.height,
      opacity: stowed ? 0 : undefined,
      pointerEvents: stowed ? 'none' : undefined,
      zIndex: 55,
    };
  }

  const toolsStyle = compact
    ? ({
        '--workspace-tools-height': `${Math.min(260, Math.max(120, viewport.height * 0.4))}px`,
        ...(toolsDocked
          ? {
              position: 'fixed',
              left: viewport.left,
              width: viewport.width,
              bottom: Math.max(0, (typeof window === 'undefined' ? viewport.height : window.innerHeight) - viewport.top - viewport.height),
              zIndex: 60,
            }
          : {}),
      } as CSSProperties)
    : undefined;

  const dragStart = (event: PointerEvent<HTMLButtonElement>): void => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, origin: rect };
    revealControls();
  };

  const dragMove = (event: PointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current;

    if (drag?.pointer === event.pointerId) {
      setPosition(fitFloatingPreview({ x: drag.origin.x + event.clientX - drag.x, y: drag.origin.y + event.clientY - drag.y }, viewport));
    }
  };

  const dragEnd = (event: PointerEvent<HTMLButtonElement>): void => {
    if (dragRef.current?.pointer === event.pointerId) {
      dragRef.current = null;

      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }

      setPosition(current => snapFloatingPreview(current, viewport));
      revealControls();
    }
  };

  return {
    mode,
    setMode,
    effectiveMode,
    expanded,
    setExpanded,
    stowed,
    setStowed,
    floating,
    controlsVisible,
    revealControls,
    toolsOpen,
    setToolsOpen,
    toolsDocked,
    keyboardOpen,
    toolsSlotRef,
    toolsSurfaceRef,
    frameStyle,
    toolsStyle,
    viewport,
    rect,
    stowLeft,
    dragStart,
    dragMove,
    dragEnd,
    setPosition,
  };
};
