import { useLayoutEffect, useRef } from 'react';

export function useAuthFormFocus() {
  const pendingFocus = useRef<HTMLInputElement | null>(null);
  useLayoutEffect(() => {
    const target = pendingFocus.current;
    pendingFocus.current = null;
    target?.focus();
  });
  return pendingFocus;
}
