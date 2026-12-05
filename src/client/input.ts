// Keyboard and mouse capture. Produces the shared InputCmd once per simulation tick.
import { BTN, type InputCmd } from '../shared/types';
import { WORLD_H, WORLD_W } from '../shared/tuning';
import { clamp } from '../shared/map';

const MOVE_KEYS: Record<string, [number, number]> = {
  KeyW: [0, -1],
  KeyA: [-1, 0],
  KeyS: [0, 1],
  KeyD: [1, 0],
  ArrowUp: [0, -1],
  ArrowLeft: [-1, 0],
  ArrowDown: [0, 1],
  ArrowRight: [1, 0],
};

const ACTION_KEYS: Record<string, number> = {
  KeyQ: BTN.q,
  KeyE: BTN.e,
  KeyR: BTN.r,
  Space: BTN.dash,
};

export class InputController {
  readonly held = new Set<string>();
  mouseDown = false;
  /** Pointer position in simulation coordinates (the ground point under the cursor). */
  aimX = WORLD_W / 2;
  aimY = WORLD_H / 2;
  /** Last pointer position in client (CSS) pixels, to re-project after a resize. */
  private clientX = -1;
  private clientY = -1;
  private latched = 0;
  private upgrade = 0;
  private seq = 0;
  enabled = false;
  onKey: ((code: string) => void) | null = null;
  /** Projects a client (CSS pixel) point onto the ground: a raycast through the fixed 3D camera. */
  private project: (clientX: number, clientY: number) => { x: number; y: number } | null;

  constructor(project: (clientX: number, clientY: number) => { x: number; y: number } | null) {
    this.project = project;
    window.addEventListener('keydown', (e) => this.keyDown(e));
    window.addEventListener('keyup', (e) => this.keyUp(e));
    window.addEventListener('pointermove', (e) => this.pointer(e.clientX, e.clientY));
    window.addEventListener('pointerdown', (e) => {
      this.pointer(e.clientX, e.clientY);
      if (e.button === 0 && this.enabled && this.overCanvas(e.target)) {
        this.mouseDown = true;
        this.latched |= BTN.basic;
      }
    });
    window.addEventListener('pointerup', (e) => {
      if (e.button === 0) this.mouseDown = false;
    });
    window.addEventListener('contextmenu', (e) => {
      if (this.enabled) e.preventDefault();
    });
    // Never keep walking or firing after focus is lost.
    window.addEventListener('blur', () => this.clear());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.clear();
    });
    // Re-project after the view re-letterboxes (the view listens to resize first).
    window.addEventListener('resize', () => requestAnimationFrame(() => this.reproject()));
  }

  private overCanvas(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    return !!el && el.tagName === 'CANVAS';
  }

  private typing(e: KeyboardEvent): boolean {
    const el = e.target as HTMLElement | null;
    return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
  }

  private keyDown(e: KeyboardEvent): void {
    if (this.typing(e)) return;
    if (this.enabled && (e.code === 'Space' || e.code.startsWith('Arrow') || e.code === 'F1')) e.preventDefault();
    if (!e.repeat) this.onKey?.(e.code);
    if (!this.enabled) return;
    this.held.add(e.code);
    const bit = ACTION_KEYS[e.code];
    if (bit) this.latched |= bit;
    if (e.code === 'Digit1' || e.code === 'Numpad1') this.upgrade = 1;
    if (e.code === 'Digit2' || e.code === 'Numpad2') this.upgrade = 2;
  }

  private keyUp(e: KeyboardEvent): void {
    this.held.delete(e.code);
  }

  pointer(cx: number, cy: number): void {
    this.clientX = cx;
    this.clientY = cy;
    this.reproject();
  }

  /** Re-derive the aim point from the stored client position (after a move, resize or letterbox change). */
  reproject(): void {
    if (this.clientX < 0) return;
    const p = this.project(this.clientX, this.clientY);
    if (!p) return;
    this.aimX = clamp(p.x, 0, WORLD_W);
    this.aimY = clamp(p.y, 0, WORLD_H);
  }

  chooseUpgrade(choice: number): void {
    this.upgrade = choice;
  }

  clear(): void {
    this.held.clear();
    this.mouseDown = false;
    this.latched = 0;
  }

  moveAxis(): [number, number] {
    let mx = 0;
    let my = 0;
    for (const code of this.held) {
      const v = MOVE_KEYS[code];
      if (v) {
        mx += v[0];
        my += v[1];
      }
    }
    return [clamp(mx, -1, 1), clamp(my, -1, 1)];
  }

  /** Sample the current state into a command. Latched taps are consumed. */
  sample(): InputCmd {
    const [mx, my] = this.enabled ? this.moveAxis() : [0, 0];
    let b = this.latched;
    if (this.enabled) {
      if (this.mouseDown) b |= BTN.basic;
      for (const [code, bit] of Object.entries(ACTION_KEYS)) if (this.held.has(code)) b |= bit;
    }
    this.latched = 0;
    const up = this.upgrade;
    this.upgrade = 0;
    return { seq: ++this.seq, mx, my, ax: Math.round(this.aimX), ay: Math.round(this.aimY), b: this.enabled ? b : 0, up };
  }
}
