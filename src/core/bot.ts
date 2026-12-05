import { availableChoices, player } from './game.ts';
import { LANDS, propertyAt } from './catalog.ts';
import { netPrice } from './valuation.ts';
import type { Command, Game, TradeSide } from './types.ts';

// Strategy uses public board/cash and this bot's own bid only, never game.rng or decks.
export function botCommand(game: Game, id: string): Command | null {
  const choices = availableChoices(game, id);
  if (!choices.length) return null;
  const actor = player(game, id);
  const find = (type: string) => choices.find(choice => choice.type === type);
  const propertyValue = (propertyId: number) => {
    const property = propertyAt(propertyId); const holding = game.holdings[propertyId];
    const others = property.type === 'land' ? LANDS.filter(other => other.group === property.group && other.id !== propertyId) : [];
    const completes = others.length > 0 && others.every(other => game.holdings[other.id].owner === id);
    return netPrice(property, holding) * (completes ? 2.5 : 1.1)
      + (property.type === 'land' ? property.buildCost * holding.level : 0);
  };
  if (find('bid')) {
    const auction = game.auction!;
    const jitter = (id.split('').reduce((sum, c) => sum + c.charCodeAt(0), 0) + auction.round * 17 + game.round * 7) % 23;
    return { type: 'bid', amount: Math.max(0, Math.min(actor.cash - 150, Math.floor(propertyValue(auction.property) * .8) - jitter)) };
  }
  if (find('accept')) {
    const trade = game.trade!;
    const value = (side: TradeSide) => side.cash + side.cards.length * 50 + side.properties.reduce((sum, property) => sum + propertyValue(property), 0);
    return find(value(trade.give) >= value(trade.take) * 1.05 ? 'accept' : 'reject')!;
  }
  if (game.phase === 'debt') {
    return choices.toSorted((a, b) => {
      const value = (choice: Command) => {
        const property = propertyAt(choice.property!);
        return choice.type === 'sell-building' ? (property.type === 'land' ? property.buildCost / 2 : 0) : propertyValue(property.id);
      };
      return value(a) - value(b);
    })[0];
  }
  if (find('buy')) return actor.cash - propertyAt(actor.position).price >= 100 ? find('buy')! : find('auction')!;
  if (find('tob') && propertyValue(actor.position) >= netPrice(propertyAt(actor.position), game.holdings[actor.position]) * 2.4 && actor.cash > 600) return find('tob')!;
  if (find('done')) return find('done')!;
  if (game.phase === 'action') {
    const build = choices.find(choice => choice.type === 'build' && actor.cash - (propertyAt(choice.property!) as { buildCost: number }).buildCost >= 180);
    if (build) return build;
    const redeem = choices.find(choice => choice.type === 'redeem' && actor.cash > 600);
    if (redeem) return redeem;
    return find('end-action')!;
  }
  if (find('release')) return find('release')!;
  if (find('bail') && (game.phase === 'jail-release' || actor.cash > 500)) return find('bail')!;
  if (find('roll')) return find('roll')!;
  return choices.find(choice => !['offer', 'declare', 'demolish', 'mortgage'].includes(choice.type)) ?? choices[0];
}
