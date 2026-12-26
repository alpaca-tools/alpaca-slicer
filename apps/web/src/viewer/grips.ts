/** What the selected part can be grabbed by: a dot on each side makes it larger, an arrow lifts it. */
import * as THREE from 'three';
import type { Frame } from '../project/frame.ts';

export interface Grip {
  /** The side of the part it sits on: 0 runs left to right, 1 front to back, 2 up. */
  axis: 0 | 1 | 2;
  end: -1 | 1;
  /** Moves the whole part up or down instead of one side. */
  lift: boolean;
}

interface Hands {
  take(grip: Grip, e: PointerEvent): void;
  drag(e: PointerEvent): void;
  drop(e: PointerEvent): void;
  /** By so many millimetres, from the keyboard. */
  nudge(grip: Grip, by: number): void;
}

/** A layer for buttons over the canvas: they stay sharp, and the keyboard reaches them. */
export function overlay(canvas: HTMLCanvasElement): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'grips';
  box.hidden = true;
  box.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      canvas.dispatchEvent(new WheelEvent('wheel', e));
    },
    { passive: false },
  );
  canvas.after(box);
  return box;
}

/** A button that can be dragged, or moved with the arrow keys. */
export function handle(
  className: string,
  label: string,
  hands: {
    take(e: PointerEvent): void;
    drag(e: PointerEvent): void;
    drop(e: PointerEvent): void;
    nudge(by: number): void;
  },
): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = className;
  element.setAttribute('aria-label', label);
  element.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    element.setPointerCapture(e.pointerId);
    hands.take(e);
  });
  element.addEventListener('pointermove', (e) => hands.drag(e));
  element.addEventListener('pointerup', (e) => hands.drop(e));
  element.addEventListener('pointercancel', (e) => hands.drop(e));
  element.addEventListener('keydown', (e) => {
    const way = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (!way) return;
    e.preventDefault();
    hands.nudge(way * (e.shiftKey ? 10 : 1));
  });
  return element;
}

const NAMES = [
  ['Left side', 'Right side'],
  ['Front side', 'Back side'],
  ['Bottom', 'Top'],
];
/** Pixels that a dot keeps from the middle, however small the part is. */
const LEAST = 18;
const LIFT = 30;

export class Grips {
  private box: HTMLDivElement;
  private dots: Array<{ grip: Grip; element: HTMLButtonElement }> = [];
  private frame: Frame | null = null;

  constructor(canvas: HTMLCanvasElement, hands: Hands) {
    this.box = overlay(canvas);
    for (const axis of [0, 1, 2] as const)
      for (const end of [-1, 1] as const)
        this.add({ axis, end, lift: false }, NAMES[axis][end > 0 ? 1 : 0], hands);
    this.add({ axis: 2, end: 1, lift: true }, 'Lift the part', hands);
  }

  private add(grip: Grip, label: string, { take, drag, drop, nudge }: Hands) {
    const element = handle(grip.lift ? 'grip lift' : 'grip', label, {
      take: (e) => take(grip, e),
      drag,
      drop,
      nudge: (by) => nudge(grip, by),
    });
    this.box.append(element);
    this.dots.push({ grip, element });
  }

  /** `sized`: its sides can be moved, not only the whole part. */
  show(frame: Frame | null, sized = true) {
    this.frame = frame;
    if (!frame) this.box.hidden = true;
    this.box.classList.toggle('whole', !sized);
  }

  /** Follows the camera. The dots appear once they have their places. */
  place(camera: THREE.PerspectiveCamera, width: number, height: number) {
    const { frame } = this;
    if (!frame) return;
    const flat = (p: THREE.Vector3): [number, number] => {
      const q = p.clone().project(camera);
      return [((q.x + 1) / 2) * width, ((1 - q.y) / 2) * height];
    };
    const center = new THREE.Vector3(...frame.center);
    const [cx, cy] = flat(center);
    for (const { grip, element } of this.dots) {
      const side = new THREE.Vector3(...frame.sides[grip.axis]);
      const spot = center.clone().addScaledVector(side, (grip.end * frame.size[grip.axis]) / 2);
      const way = grip.lift ? new THREE.Vector3(0, 0, 1) : side.multiplyScalar(grip.end);
      const facing = camera.position.clone().sub(spot).normalize().dot(way);
      // Seen from its end, there is no telling how far a side is dragged.
      element.hidden = Math.abs(facing) > 0.985;
      if (element.hidden) continue;
      element.classList.toggle('far', facing < -0.08);
      const [x, y] = flat(spot);
      const [ax, ay] = flat(center.clone().add(way));
      const n = Math.hypot(ax - cx, ay - cy) || 1;
      const [dx, dy] = [(ax - cx) / n, (ay - cy) / n];
      const out = Math.max(0, LEAST - ((x - cx) * dx + (y - cy) * dy)) + (grip.lift ? LIFT : 0);
      element.style.translate = `${(x + dx * out).toFixed(1)}px ${(y + dy * out).toFixed(1)}px`;
    }
    this.box.hidden = false;
  }

  dispose() {
    this.box.remove();
  }
}
