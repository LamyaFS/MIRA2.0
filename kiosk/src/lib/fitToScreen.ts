import { useEffect, type RefObject } from 'react';

export const MIN_FIT = 0.4;
export const FIT_STEP = 0.03;
const SLACK_PX = 2;

export function shrinkUntilFits(start: number, overflows: (scale: number) => boolean): number {
  let scale = start;
  while (scale > MIN_FIT && overflows(scale)) {
    scale = Math.max(MIN_FIT, Math.round((scale - FIT_STEP) * 1000) / 1000);
  }
  return scale;
}

function scrollers(root: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [root];
  for (const element of root.querySelectorAll<HTMLElement>('*')) {
    const style = getComputedStyle(element);
    if (/(auto|scroll)/.test(style.overflowY) || element.classList.contains('screen')) found.push(element);
  }
  return found;
}

function overflowing(elements: HTMLElement[]): boolean {
  return elements.some(
    (element) =>
      element.isConnected &&
      element.clientHeight > 0 &&
      (element.scrollHeight - element.clientHeight > SLACK_PX ||
        (element.classList.contains('screen') && element.scrollWidth - element.clientWidth > SLACK_PX)),
  );
}

export function useFitToScreen(rootRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const html = document.documentElement;
    let scale = 1;
    let screen: Element | null = null;
    let candidates: HTMLElement[] = [];
    let frame = 0;
    const apply = (value: number) => {
      scale = value;
      html.style.setProperty('--fit', String(value));
    };
    const fits = (fresh: boolean) => {
      const current = root.querySelector('.screen');
      if (fresh || current !== screen) {
        screen = current;
        apply(1);
        candidates = scrollers(root);
      }
      apply(shrinkUntilFits(scale, (value) => {
        apply(value);
        return overflowing(candidates);
      }));
    };
    const schedule = (fresh = false) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fits(fresh));
    };
    const observer = new MutationObserver(() => schedule());
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    const onResize = () => schedule(true);
    const onLoad = () => schedule();
    window.addEventListener('resize', onResize);
    root.addEventListener('load', onLoad, true);
    schedule(true);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', onResize);
      root.removeEventListener('load', onLoad, true);
      html.style.removeProperty('--fit');
    };
  }, [rootRef]);
}
