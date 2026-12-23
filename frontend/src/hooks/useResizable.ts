import { useState, useCallback, useEffect, useRef } from 'react';

interface UseResizableOptions {
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  storageKey?: string;
  side?: 'left' | 'right';
}

export function useResizable({
  defaultWidth,
  minWidth,
  maxWidth,
  storageKey = 'sidebar-width',
  side = 'left'
}: UseResizableOptions) {
  // Get initial width from localStorage or use default
  const getInitialWidth = () => {
    if (storageKey) {
      const stored = localStorage.getItem(storageKey);
      if (stored) {
        const width = parseInt(stored, 10);
        if (!isNaN(width) && width >= minWidth && width <= maxWidth) {
          return width;
        }
      }
    }
    return defaultWidth;
  };

  const [width, setWidth] = useState(getInitialWidth);
  const [isResizing, setIsResizing] = useState(false);

  // Save width to localStorage
  useEffect(() => {
    if (storageKey) {
      localStorage.setItem(storageKey, width.toString());
    }
  }, [width, storageKey]);

  // Where the pointer grabbed the edge, relative to the width. The panel need not
  // start at the window's edge (the Layers window base frames it), so the width
  // follows the pointer's movement rather than its position.
  const grabOffsetRef = useRef(0);

  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    grabOffsetRef.current = (side === 'left' ? e.clientX : window.innerWidth - e.clientX) - width;
    setIsResizing(true);
  }, [side, width]);

  useEffect(() => {
    if (!isResizing) return;

    const handleMouseMove = (e: MouseEvent) => {
      const rawWidth = (side === 'left'
        ? e.clientX
        : window.innerWidth - e.clientX) - grabOffsetRef.current;
      const newWidth = Math.max(minWidth, Math.min(maxWidth, rawWidth));
      setWidth(newWidth);
    };

    const handleMouseUp = () => {
      setIsResizing(false);
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);

    // Add class to body to change cursor globally while resizing
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [isResizing, minWidth, maxWidth, side]);

  return {
    width,
    isResizing,
    startResize
  };
}
