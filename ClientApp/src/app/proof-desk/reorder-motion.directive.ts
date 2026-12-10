// PURPOSE: Animates existing queue and history items into new positions without rebuilding or refocusing them.
import { Directive, effect, ElementRef, inject, input } from '@angular/core';

@Directive({ selector: '[appReorderMotion]' })
export class ReorderMotionDirective {
  readonly appReorderMotion = input.required<boolean>();
  private readonly list = inject(ElementRef<HTMLElement>).nativeElement;

  constructor() {
    effect((onCleanup) => {
      if (!this.appReorderMotion() || typeof this.list.animate !== 'function') return;

      const animations = new Map<HTMLElement, Animation>();
      let positions = this.readPositions();
      const observer = new MutationObserver(() => {
        const next = this.readPositions();
        for (const [item, position] of positions) {
          const destination = next.get(item);
          if (!destination) {
            animations.get(item)?.cancel();
            continue;
          }
          const x = position.x - destination.x;
          const y = position.y - destination.y;
          if (!x && !y) continue;

          // Layout offsets exclude transforms, so the destination is stable even mid-animation.
          animations.get(item)?.cancel();
          const animation = item.animate(
            [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'translate(0, 0)' }],
            { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
          );
          animations.set(item, animation);
          const forget = () => {
            if (animations.get(item) === animation) animations.delete(item);
          };
          animation.onfinish = forget;
          animation.oncancel = forget;
        }
        positions = next;
      });
      observer.observe(this.list, { childList: true });
      const sizeObserver = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
        positions = this.readPositions();
      });
      sizeObserver?.observe(this.list);
      onCleanup(() => {
        observer.disconnect();
        sizeObserver?.disconnect();
        for (const animation of animations.values()) animation.cancel();
      });
    });
  }

  private readPositions(): Map<HTMLElement, { x: number; y: number }> {
    const positions = new Map<HTMLElement, { x: number; y: number }>();
    for (const item of this.list.children) {
      if (item instanceof HTMLElement && item.hasAttribute('data-motion-item')) {
        positions.set(item, { x: item.offsetLeft, y: item.offsetTop });
      }
    }
    return positions;
  }
}
