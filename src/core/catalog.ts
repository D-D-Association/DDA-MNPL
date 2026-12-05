import catalog from './catalog-data.json' with { type: 'json' };

export type Group = 'ブラウン' | 'ライトブルー' | 'ピンク' | 'オレンジ'
  | 'レッド' | 'イエロー' | 'グリーン' | 'ダークブルー';
export interface BaseSpace { id: number; number: number; name: string }
export interface Land extends BaseSpace {
  type: 'land'; group: Group; price: number; buildCost: number; rents: number[];
}
export interface Service extends BaseSpace { type: 'railroad' | 'utility'; price: number }
export interface SpecialSpace extends BaseSpace {
  type: 'go' | 'community' | 'chance' | 'income-tax' | 'luxury-tax'
    | 'jail' | 'go-to-jail' | 'free-parking';
}
export type Property = Land | Service;
export type Space = Property | SpecialSpace;
export type Deck = 'chance' | 'community';
export interface Card { id: string; name: string; description: string }

export const BOARD = catalog.board as Space[];
export const CHANCE: readonly Card[] = catalog.chance;
export const COMMUNITY: readonly Card[] = catalog.community;
export const PROPERTIES = BOARD.filter(isProperty);
export const LANDS = BOARD.filter((space): space is Land => space.type === 'land');
export const RAILROADS = BOARD.filter((space): space is Service => space.type === 'railroad');

export const DEFAULT_SETTINGS = Object.freeze({
  playerCount: 5, initialCash: 2000, durationMinutes: 75, houses: 32, hotels: 12, cpuLevel: 5,
});

export function isProperty(space: Space): space is Property {
  return space.type === 'land' || space.type === 'railroad' || space.type === 'utility';
}

export function propertyAt(id: number): Property {
  const space = BOARD[id];
  if (!space || !isProperty(space)) throw new Error('物件のマスを指定してください。');
  return space;
}
