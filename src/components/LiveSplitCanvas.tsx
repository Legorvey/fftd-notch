import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';

interface LiveSplitCanvasProps {
  rawCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  restoredCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  splitEnabled: boolean;
  width: number;
  height: number;
  leftLabel?: string;
  rightLabel?: string;
  ariaLabel?: string;
}

/**
 * Full-color RGBA viewfinder / still viewer with optional Before/After split wipe
 * and an accessible range-slider fallback (no gesture-only controls).
 */
export function LiveSplitCanvas({
  rawCanvasRef,
  restoredCanvasRef,
  splitEnabled,
  width,
  height,
  leftLabel = 'Original',
  rightLabel = 'Cleaned',
  ariaLabel = 'Live camera preview',
}: LiveSplitCanvasProps) {
  const [splitPercent, setSplitPercent] = useState(50);
  const [dragging, setDragging] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const rectRef = useRef<DOMRect | null>(null);
  const sliderId = useId();

  useEffect(() => {
    if (!splitEnabled) setDragging(false);
  }, [splitEnabled]);

  const updateFromClientX = (clientX: number) => {
    const rect = rectRef.current ?? stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const pct = Math.min(100, Math.max(0, Math.round(((clientX - rect.left) / rect.width) * 100)));
    setSplitPercent(pct);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!splitEnabled) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    rectRef.current = stageRef.current?.getBoundingClientRect() ?? null;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDragging(true);
    updateFromClientX(e.clientX);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging || !splitEnabled) return;
    updateFromClientX(e.clientX);
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    rectRef.current = null;
    setDragging(false);
  };

  return (
    <div className="live-split-wrap">
      <div
        ref={stageRef}
        className={`live-stage${splitEnabled ? ' is-split' : ''}${dragging ? ' is-dragging' : ''}`}
        style={{ aspectRatio: `${width} / ${height}` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <canvas
          ref={restoredCanvasRef}
          width={width}
          height={height}
          className="live-canvas"
          role="img"
          aria-label={ariaLabel}
        />
        <canvas
          ref={rawCanvasRef}
          width={width}
          height={height}
          className="live-canvas live-canvas-raw"
          style={{
            display: splitEnabled ? 'block' : 'none',
            clipPath: `inset(0 ${100 - splitPercent}% 0 0)`,
          }}
          aria-hidden="true"
        />

        {splitEnabled ? (
          <>
            <span className="split-tag split-tag-left">{leftLabel}</span>
            <span className="split-tag split-tag-right">{rightLabel}</span>
            <div className="split-divider" style={{ left: `${splitPercent}%` }} aria-hidden="true" />
            <div className="split-handle" style={{ left: `${splitPercent}%` }} aria-hidden="true">
              {'<>'}
            </div>
          </>
        ) : null}
      </div>

      {splitEnabled ? (
        <div className="live-split-slider">
          <label htmlFor={sliderId} className="sr-only">
            Before and after split position
          </label>
          <input
            id={sliderId}
            type="range"
            min={0}
            max={100}
            step={1}
            value={splitPercent}
            onChange={(e) => setSplitPercent(Number(e.target.value))}
            className="range-input"
            aria-label="Before and after split position"
          />
          <span className="mono-value">{splitPercent}%</span>
        </div>
      ) : null}
    </div>
  );
}
