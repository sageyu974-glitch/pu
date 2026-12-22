import React, { useRef } from 'react';

interface ResizeHandleProps {
  direction: 'horizontal' | 'vertical';
  onDragDelta: (deltaPx: number) => void;
  onDragEnd?: () => void;
  onReset?: () => void;
  title?: string;
  className?: string;
}

/**
 * Reusable pointer-driven splitter handle for resizing adjacent panels
 * horizontally (left/right) or vertically (up/down). Double-click resets size.
 */
export const ResizeHandle: React.FC<ResizeHandleProps> = ({
  direction,
  onDragDelta,
  onDragEnd,
  onReset,
  title,
  className = '',
}) => {
  const isHorizontal = direction === 'horizontal';
  const draggingRef = useRef(false);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    draggingRef.current = true;
    let lastPos = isHorizontal ? e.clientX : e.clientY;
    const prevCursor = document.body.style.cursor;
    document.body.style.cursor = isHorizontal ? 'col-resize' : 'row-resize';

    const handleMove = (moveEv: PointerEvent) => {
      if (!draggingRef.current) return;
      const nextPos = isHorizontal ? moveEv.clientX : moveEv.clientY;
      const delta = nextPos - lastPos;
      if (delta !== 0) {
        lastPos = nextPos;
        onDragDelta(delta);
      }
    };

    const handleUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      document.body.style.cursor = prevCursor;
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
      onDragEnd?.();
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  return (
    <div
      role="separator"
      aria-orientation={isHorizontal ? 'vertical' : 'horizontal'}
      title={
        title ||
        (isHorizontal
          ? 'ទាញឆ្វេង/ស្ដាំ ដើម្បីកែទំហំផ្ទាំង (Double-click ដើម្បី Reset)'
          : 'ទាញឡើង/ចុះ ដើម្បីកែទំហំផ្ទាំង (Double-click ដើម្បី Reset)')
      }
      onPointerDown={handlePointerDown}
      onDoubleClick={onReset}
      className={`group relative shrink-0 touch-none flex items-center justify-center transition-colors ${
        isHorizontal
          ? 'w-1.5 cursor-col-resize bg-[#121825] hover:bg-cyan-500/35 active:bg-cyan-400/50 border-x border-[#1c2433]'
          : 'h-1.5 cursor-row-resize bg-[#121825] hover:bg-cyan-500/35 active:bg-cyan-400/50 border-y border-[#1c2433]'
      } ${className}`}
    >
      <div
        className={`rounded-full bg-zinc-600/70 group-hover:bg-cyan-300 transition-colors pointer-events-none ${
          isHorizontal ? 'w-0.5 h-8' : 'h-0.5 w-10'
        }`}
      />
    </div>
  );
};
