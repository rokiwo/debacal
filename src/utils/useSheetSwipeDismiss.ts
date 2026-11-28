import React, { useCallback, useRef, useState } from 'react';

interface SwipeDismissResult {
  sheetStyle: React.CSSProperties;
  handleTouchStart: (e: React.TouchEvent) => void;
  handleTouchMove: (e: React.TouchEvent) => void;
  handleTouchEnd: () => void;
}

/**
 * モーダル上部のハンドル／ヘッダーを下方向へスワイプして閉じるための安全なフック。
 * ・スクロール領域（本体）とは分離してヘッダー／ハンドルにのみバインドするため誤動作ゼロ
 * ・8px以上下にドラッグした時だけ追従開始するため、ヘッダー内ボタンの通常タップを妨げない
 */
export function useSheetSwipeDismiss(onClose: () => void): SwipeDismissResult {
  const startYRef = useRef<number | null>(null);
  const startXRef = useRef<number | null>(null);
  const startTimeRef = useRef<number>(0);
  const draggingRef = useRef<boolean>(false);
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    startYRef.current = e.touches[0].clientY;
    startXRef.current = e.touches[0].clientX;
    startTimeRef.current = Date.now();
    draggingRef.current = false;
  }, []);

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (startYRef.current === null || startXRef.current === null || e.touches.length !== 1) return;
    const dy = e.touches[0].clientY - startYRef.current;
    const dx = e.touches[0].clientX - startXRef.current;

    if (!draggingRef.current) {
      if (dy > 8 && Math.abs(dy) > Math.abs(dx) * 1.2) {
        draggingRef.current = true;
        setIsDragging(true);
      } else if (Math.abs(dx) > 12 || dy < -8) {
        // 横操作や上方向操作ならキャンセル
        startYRef.current = null;
        startXRef.current = null;
        return;
      } else {
        return;
      }
    }

    if (dy > 0) {
      setDragY(Math.min(dy, 320));
    } else {
      setDragY(0);
    }
  }, []);

  const handleTouchEnd = useCallback(() => {
    if (!draggingRef.current) {
      startYRef.current = null;
      startXRef.current = null;
      return;
    }

    const elapsed = Math.max(1, Date.now() - startTimeRef.current);
    const velocity = dragY / elapsed; // px / ms

    draggingRef.current = false;
    startYRef.current = null;
    startXRef.current = null;
    setIsDragging(false);

    if (dragY >= 72 || (dragY >= 36 && velocity >= 0.45)) {
      setDragY(0);
      onClose();
    } else {
      setDragY(0);
    }
  }, [dragY, onClose]);

  const sheetStyle: React.CSSProperties =
    dragY > 0 || isDragging
      ? {
          transform: `translateY(${dragY}px)`,
          transition: isDragging ? 'none' : 'transform 0.22s cubic-bezier(0.22, 1, 0.36, 1)',
        }
      : {
          transition: 'transform 0.22s cubic-bezier(0.22, 1, 0.36, 1)',
        };

  return {
    sheetStyle,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
  };
}
