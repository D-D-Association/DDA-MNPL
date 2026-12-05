import type { Card, Deck } from './catalog.ts';
import type { Holdings } from './valuation.ts';

export interface Settings {
  playerCount: number; initialCash: number; durationMinutes: number; houses: number; hotels: number;
  cpuLevel?: number;
}
export interface Player {
  id: string; name: string; bot: boolean; cash: number; position: number;
  jailed: boolean; jailTries: number; railReady: boolean; bankrupt: boolean;
  releaseCards: { deck: Deck; id: string }[];
}
export type Phase = 'roll' | 'jail' | 'jail-release' | 'buy' | 'property' | 'auction'
  | 'action' | 'trade' | 'debt' | 'resolving' | 'finished';
export interface Effect {
  type: 'move' | 'land' | 'pay' | 'property' | 'finish' | 'release-move' | 'release-roll' | 'credit';
  player?: string; amount?: number; recipient?: string; distance?: number;
  destination?: number; backward?: boolean; cardEffect?: 'nearest-railroad' | 'nearest-utility';
}
export interface TradeSide { cash: number; properties: number[]; cards: string[] }
export interface Trade { from: string; to: string; give: TradeSide; take: TradeSide }
export interface LogEntry {
  id: number; text: string; kind: string;
  details?: { player?: string; path?: number[]; dice?: [number, number]; card?: Card & { deck: Deck; serial: number } };
}
export interface Game {
  version: number; rng: number; settings: Settings; players: Player[]; holdings: Holdings;
  phase: Phase; turn: number; actionPlayer: number; actionRemaining: number[];
  round: number; endRound: number | null; startedAt: number; deadline: number;
  houses: number; hotels: number; pool: number; dice: [number, number]; diceSerial: number;
  doubles: number; rolls: number; extraRoll: boolean; declared: boolean;
  built: Record<string, number>; decks: Record<Deck, string[]>; queue: Effect[];
  auction: { property: number; eligible: string[]; bids: Record<string, number>; round: number } | null;
  debt: { player: string; recipient: string; remaining: number } | null;
  trade: Trade | null; lastCard: (Card & { deck: Deck; serial: number }) | null;
  log: LogEntry[]; eventSerial: number; winners: string[]; finishReason: string;
  orderRolls: { player: string; dice: [number, number]; tie: boolean }[];
}
export interface Command {
  type: string; property?: number; amount?: number; card?: string; target?: string;
  give?: TradeSide; take?: TradeSide;
}
export interface Choice extends Command { label: string; hint?: string }
