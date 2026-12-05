import learned from './policy.json' with { type: 'json' };
import { availableChoices, player } from '../core/game.ts';
import { botCommand } from '../core/bot.ts';
import { LANDS, PROPERTIES, propertyAt } from '../core/catalog.ts';
import { assetValue } from '../core/valuation.ts';
import type { Game, Command } from '../core/types.ts';

export type QTable = Record<string, { q: number; n: number }>;
export const trained = learned as { algorithm: string; episodes: number; seed: number; q: QTable };
export function stateValue(game: Game, id: string) {
  const p = player(game, id);
  const groups = new Set(LANDS.filter(l => game.holdings[l.id].owner === id && LANDS.filter(o => o.group === l.group).every(o => game.holdings[o.id].owner === id)).map(l => l.group)).size;
  const assets = assetValue(game.holdings, id, p.cash, p.releaseCards.length);
  const average = game.players.filter(o => o.id !== id).reduce((sum, o) => sum + assetValue(game.holdings, o.id, o.cash, o.releaseCards.length), 0) / (game.players.length - 1);
  return (assets - average) / 2000 + groups * .3 + (p.bankrupt ? -3 : 0);
}
export function candidates(game: Game, id: string): Command[] {
  const p = player(game, id); const legal = availableChoices(game, id);
  const baseline = botCommand(game, id);
  if (!baseline) return [];
  if (legal.some(c => c.type === 'bid')) {
    const price = propertyAt(game.auction!.property).price;
    return [...new Set([0, .5, .85, 1.15, 1.5].map(f => Math.max(0, Math.min(p.cash, Math.floor(price * f), Math.max(0, p.cash - 100)))))]
      .map(amount => ({ type: 'bid', amount }));
  }
  return legal.filter(c => c.type !== 'offer' && c.type !== 'cancel-trade'
    && (c.type !== 'mortgage' || p.cash < 150)
    && (c.type !== 'redeem' || p.cash > 350)
    && (c.type !== 'declare' || p.cash > 500)
    && (c.type !== 'demolish' || game.holdings[p.position].owner !== id));
}
export function keyFor(game: Game, id: string, action: Command) {
  const p = player(game, id); const target = action.property ?? (action.type === 'bid' ? game.auction?.property : p.position);
  const property = PROPERTIES.find(item => item.id === target);
  const group = property?.type === 'land' ? LANDS.filter(l => l.group === property.group) : [];
  const own = group.filter(l => game.holdings[l.id].owner === id).length;
  const cash = p.cash < 150 ? 0 : p.cash < 400 ? 1 : p.cash < 800 ? 2 : p.cash < 1500 ? 3 : 4;
  const buildings = Object.values(game.holdings).filter(h => h.owner === id && h.level > 0).length;
  const actionKey = action.type === 'bid' ? `bid${Math.round((action.amount ?? 0) / (property?.price ?? 200) * 4)}` : action.type;
  return [game.phase, actionKey, cash, own, group.length, Math.min(2, buildings), game.round < 8 ? 0 : 1, property ? Math.floor(property.price / 150) : 0].join(':');
}
function same(a: Command, b: Command | null) { return a.type === b?.type && a.property === b.property && a.amount === b.amount && a.card === b.card; }
export function score(game: Game, id: string, action: Command, table: QTable) {
  const found = table[keyFor(game, id, action)];
  // A small prior keeps unseen states sensible; the learned Q estimate dominates after visits.
  return (found?.q ?? 0) + (same(action, botCommand(game, id)) ? .09 : 0);
}
function publicNoise(game: Game, id: string) {
  let hash = 2166136261;
  for (const c of `${id}:${game.version}:${game.round}`) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return (hash >>> 0) / 4294967296;
}
export function learnedCommand(game: Game, id: string, level = 5, table = trained.q): Command | null {
  const options = candidates(game, id); if (!options.length) return botCommand(game, id);
  const ordered = options.map(action => ({ action, score: score(game, id, action, table) })).sort((a, b) => b.score - a.score);
  const noise = publicNoise(game, id);
  const exploration = (.95 - (Math.max(1, Math.min(10, level)) - 1) * .103);
  if (noise < exploration) return options[Math.floor(noise / exploration * options.length) % options.length];
  return ordered[0].action;
}
