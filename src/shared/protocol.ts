// Wire protocol between browser clients and the room server (JSON over WebSocket).
import type { HeroId } from './tuning';
import type { Team } from './map';
import type { InputCmd, MatchConfig } from './types';

export const WS_PATH = '/ws';
export const MAX_MESSAGE_BYTES = 2048;
export const MAX_NAME = 16;
export const ROOM_CODE_LEN = 4;
/** Sustained client message rate allowed (per second) and burst size. */
export const RATE_PER_SEC = 90;
export const RATE_BURST = 150;

export type RoomPhase = 'lobby' | 'playing' | 'results';

export interface SeatInfo {
  seat: number;
  team: Team;
  hero: HeroId;
  clientId: string | null;
  name: string | null;
}

export interface RoomInfo {
  code: string;
  phase: RoomPhase;
  hostId: string;
  hostName: string;
  matchId: number;
  seats: SeatInfo[];
  /** Humans in join order (the next host is the earliest remaining). */
  clients: { id: string; name: string; seat: number | null }[];
}

/** Compact input encoding: [seq, mx, my, ax, ay, buttons, upgrade]. */
export type WireInput = [number, number, number, number, number, number, number];

export type ClientMsg =
  | { t: 'create'; name: string }
  | { t: 'join'; code: string; name: string; token?: string }
  | { t: 'seat'; seat: number }
  /** Pick a hero for your own seat, or (host only) for an empty seat a bot will fill. */
  | { t: 'hero'; hero: HeroId; seat?: number }
  | { t: 'start' }
  | { t: 'in'; c: WireInput }
  | { t: 'rematch' }
  | { t: 'lobby' }
  | { t: 'leave' }
  | { t: 'ping'; n: number };

export type ServerMsg =
  | { t: 'room'; room: RoomInfo; you: string; token: string }
  | { t: 'start'; config: MatchConfig; seat: number }
  | { t: 'snap'; ack: number; s: unknown }
  | { t: 'err'; msg: string }
  | { t: 'left' }
  | { t: 'pong'; n: number };

export function encodeInput(c: InputCmd): WireInput {
  return [c.seq, c.mx, c.my, Math.round(c.ax), Math.round(c.ay), c.b, c.up];
}

const isInt = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

/** Validates an untrusted wire input; returns null when anything is out of range. */
export function decodeInput(w: unknown): InputCmd | null {
  if (!Array.isArray(w) || w.length !== 7) return null;
  const [seq, mx, my, ax, ay, b, up] = w;
  if (!isInt(seq, 1, 2 ** 31) || !isInt(mx, -1, 1) || !isInt(my, -1, 1)) return null;
  if (!isInt(ax, -200, 1800) || !isInt(ay, -200, 1100) || !isInt(b, 0, 31) || !isInt(up, 0, 2)) return null;
  return { seq, mx, my, ax, ay, b, up };
}

export function cleanName(n: unknown): string {
  if (typeof n !== 'string') return 'Player';
  const s = n.replace(/[^\p{L}\p{N} _\-.]/gu, '').trim().slice(0, MAX_NAME);
  return s || 'Player';
}

export function cleanCode(c: unknown): string | null {
  if (typeof c !== 'string') return null;
  const s = c.trim().toUpperCase();
  return /^[A-Z]{4}$/.test(s) ? s : null;
}
