// Shared render-side types and helpers. The 3D view itself lives in view3d.ts.
import type { SimEvent, Snapshot } from '../shared/types';
import type { Threat } from './threat';

export const TEAM_CSS = ['#39c5d6', '#f2883a'];
export const DANGER = 0xff5d73;
export const DANGER_CSS = '#ff5d73';
export const HEAL = 0x6ee7a0;
export const SHIELD = 0xe8eef6;
export const GOLD = 0xffd166;
export const MIRE = 0xa99cff;

export interface FrameData {
  view: Snapshot | null;
  seat: number;
  events: SimEvent[];
  /** Enemy abilities currently covering the local hero (empty when spectating). */
  threats: Threat[];
}

export function fmtClock(s: number): string {
  s = Math.max(0, Math.ceil(s));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
