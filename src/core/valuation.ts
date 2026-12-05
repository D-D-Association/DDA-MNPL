import { LANDS, PROPERTIES, propertyAt } from './catalog.ts';
import type { Group, Property } from './catalog.ts';

export interface Holding {
  owner: string | null;
  mortgaged: boolean;
  /** 0 = vacant, 1–4 = houses, 5 = one hotel. */
  level: number;
}
export type Holdings = Record<number, Holding>;

export function emptyHoldings(): Holdings {
  return Object.fromEntries(PROPERTIES.map(property => [property.id, {
    owner: null, mortgaged: false, level: 0,
  }]));
}

export function netPrice(property: Property, holding: Holding): number {
  return holding.mortgaged ? property.price / 2 : property.price;
}

export function mortgageReleaseCost(property: Property): number {
  // Integer arithmetic avoids rounding errors at whole-dollar boundaries.
  return Math.ceil(property.price * 55 / 100);
}

export function ownsActiveGroup(holdings: Holdings, owner: string, group: Group): boolean {
  return LANDS.filter(property => property.group === group)
    .every(property => holdings[property.id].owner === owner && !holdings[property.id].mortgaged);
}

export function buildingsOwned(holdings: Holdings, owner: string) {
  let houses = 0;
  let hotels = 0;
  for (const property of LANDS) {
    const holding = holdings[property.id];
    if (holding.owner !== owner) continue;
    if (holding.level === 5) hotels++;
    else houses += holding.level;
  }
  return { houses, hotels, equivalents: houses + hotels * 5 };
}

export function rentFor(
  holdings: Holdings, propertyId: number, visitor: string, diceTotal: number,
  cardEffect?: 'nearest-railroad' | 'nearest-utility',
): number {
  const property = propertyAt(propertyId);
  const holding = holdings[propertyId];
  if (!holding.owner || holding.owner === visitor || holding.mortgaged) return 0;
  if (property.type === 'land') {
    const base = property.rents[holding.level];
    return holding.level === 0 && ownsActiveGroup(holdings, holding.owner, property.group)
      ? base * 2 : base;
  }
  const count = PROPERTIES.filter(candidate =>
    candidate.type === property.type && holdings[candidate.id].owner === holding.owner,
  ).length;
  if (property.type === 'railroad') {
    return 25 * 2 ** (count - 1) * (cardEffect === 'nearest-railroad' ? 2 : 1);
  }
  if (cardEffect === 'nearest-utility') return diceTotal * 10;
  return (diceTotal + buildingsOwned(holdings, visitor).equivalents) * (count === 2 ? 10 : 4);
}

export function assetValue(holdings: Holdings, owner: string, cash: number, releaseCards: number): number {
  return PROPERTIES.reduce((sum, property) => {
    const holding = holdings[property.id];
    if (holding.owner !== owner) return sum;
    return sum + netPrice(property, holding)
      + (property.type === 'land' ? property.buildCost * holding.level : 0);
  }, cash + releaseCards * 50);
}

export function repairCost(holdings: Holdings, owner: string, houseCost: number, hotelCost: number): number {
  const { houses, hotels } = buildingsOwned(holdings, owner);
  return houses * houseCost + hotels * hotelCost;
}
