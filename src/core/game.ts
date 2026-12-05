import { BOARD, CHANCE, COMMUNITY, DEFAULT_SETTINGS, LANDS, PROPERTIES, RAILROADS, isProperty, propertyAt } from './catalog.ts';
import type { Deck, Land } from './catalog.ts';
import { dice, shuffle } from './random.ts';
import { assetValue, emptyHoldings, mortgageReleaseCost, netPrice, ownsActiveGroup, rentFor, repairCost } from './valuation.ts';
import type { Choice, Command, Effect, Game, Player, Settings, TradeSide, LogEntry } from './types.ts';

export function player(game: Game, id: string): Player {
  const found = game.players.find(candidate => candidate.id === id);
  if (!found) throw new Error('プレイヤーが見つかりません。');
  return found;
}
export const activePlayer = (game: Game) => game.players[game.turn];
const living = (game: Game) => game.players.filter(candidate => !candidate.bankrupt);
function log(game: Game, text: string, kind = 'info', details?: LogEntry['details']) {
  game.log.push({ id: ++game.eventSerial, text, kind, ...(details ? { details } : {}) });
  if (game.log.length > 150) game.log.shift();
}
function requireRule(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
export function validateSettings(input: Partial<Settings>): Settings {
  const settings = { ...DEFAULT_SETTINGS, ...input };
  requireRule(Number.isInteger(settings.playerCount) && settings.playerCount >= 2 && settings.playerCount <= 6, '人数は2〜6人です。');
  requireRule([1500, 2000].includes(settings.initialCash), '初期所持金を選択してください。');
  requireRule([60, 75, 90].includes(settings.durationMinutes), 'プレイ時間を選択してください。');
  requireRule(Number.isInteger(settings.cpuLevel) && settings.cpuLevel >= 1 && settings.cpuLevel <= 10, 'CPUレベルは1〜10です。');
  for (const value of [settings.houses, settings.hotels]) requireRule(Number.isInteger(value) && value >= 0 && value <= 1000, '建物の在庫は0〜1000です。');
  return settings;
}

export function createGame(
  seats: { id: string; name: string; bot: boolean }[], input: Partial<Settings> = {},
  seed = 1, now = 0,
): Game {
  const settings = validateSettings({ ...input, playerCount: seats.length });
  requireRule(new Set(seats.map(seat => seat.id)).size === seats.length, 'プレイヤーIDが重複しています。');
  const game: Game = {
    version: 0, rng: seed >>> 0, settings,
    players: seats.map(seat => ({ ...seat, cash: settings.initialCash, position: 0,
      jailed: false, jailTries: 0, railReady: false, bankrupt: false, releaseCards: [] })),
    holdings: emptyHoldings(), phase: 'roll', turn: 0, actionPlayer: 0, actionRemaining: [],
    round: 1, endRound: null, startedAt: now, deadline: now + settings.durationMinutes * 60000,
    houses: settings.houses, hotels: settings.hotels, pool: 0, dice: [1, 1], diceSerial: 0,
    doubles: 0, rolls: 0, extraRoll: false, declared: false, built: {},
    decks: { chance: [], community: [] }, queue: [], auction: null, debt: null, trade: null,
    lastCard: null, log: [], eventSerial: 0, winners: [], finishReason: '', orderRolls: [],
  };
  function order(group: Player[], tie = false): Player[] {
    if (group.length === 1) return group;
    const rolled = group.map(candidate => {
      const result = dice(game);
      game.orderRolls.push({ player: candidate.id, dice: result, tie });
      return { candidate, sum: result[0] + result[1] };
    });
    return [...new Set(rolled.map(item => item.sum))].sort((a, b) => b - a)
      .flatMap(sum => order(rolled.filter(item => item.sum === sum).map(item => item.candidate), true));
  }
  game.players = order(game.players);
  game.decks.chance = shuffle(game, CHANCE.map(card => card.id));
  game.decks.community = shuffle(game, COMMUNITY.map(card => card.id));
  log(game, `手番順：${game.players.map(candidate => candidate.name).join(' → ')}`, 'start');
  log(game, `${activePlayer(game).name}の手番です。`, 'turn', { player: activePlayer(game).id });
  return game;
}

export function ranking(game: Game) {
  return game.players.map(candidate => ({ ...candidate,
    assets: assetValue(game.holdings, candidate.id, candidate.cash, candidate.releaseCards.length),
  })).sort((a, b) => Number(a.bankrupt) - Number(b.bankrupt) || b.assets - a.assets);
}
function finishGame(game: Game, reason: string) {
  game.phase = 'finished'; game.queue = []; game.auction = null; game.trade = null; game.debt = null;
  const ranks = ranking(game).filter(candidate => !candidate.bankrupt);
  game.winners = ranks.filter(candidate => candidate.assets === ranks[0]?.assets).map(candidate => candidate.id);
  game.finishReason = reason;
  log(game, `ゲーム終了。${game.winners.map(id => player(game, id).name).join('・')}の勝利！`, 'finish');
}
export function checkClock(game: Game, now: number): boolean {
  if (game.phase === 'finished' || game.endRound !== null || now < game.deadline) return false;
  game.endRound = game.round + 1;
  log(game, '制限時間です。このラウンドを終え、さらに1ラウンドで終了します。', 'time');
  game.version++;
  return true;
}
function beginActions(game: Game) {
  game.extraRoll = false; game.declared = false; game.built = {};
  game.actionRemaining = game.players.map((_, offset) => (game.turn + offset) % game.players.length)
    .filter(index => !game.players[index].bankrupt);
  game.actionPlayer = game.actionRemaining.shift()!;
  game.phase = 'action';
}
function nextTurn(game: Game) {
  do {
    game.turn = (game.turn + 1) % game.players.length;
    if (game.turn === 0) game.round++;
    if (game.endRound !== null && game.round > game.endRound) { finishGame(game, '時間切れ'); return; }
  } while (activePlayer(game).bankrupt);
  game.doubles = 0; game.rolls = 0; game.extraRoll = false; game.declared = false;
  game.phase = activePlayer(game).jailed ? 'jail' : 'roll';
  log(game, `${activePlayer(game).name}の手番です。`, 'turn', { player: activePlayer(game).id });
}
function credit(game: Game, recipient: string, amount: number) {
  if (recipient === 'pool') game.pool += amount;
  else if (recipient !== 'bank' && !player(game, recipient).bankrupt) player(game, recipient).cash += amount;
}
function payCash(game: Game, payer: Player, recipient: string, amount: number) {
  if (payer.id === recipient) return;
  requireRule(payer.cash >= amount, '所持金が不足しています。');
  payer.cash -= amount; credit(game, recipient, amount);
}
function canLower(game: Game, id: number): boolean {
  const property = propertyAt(id); const holding = game.holdings[id];
  return property.type === 'land' && holding.level > 0
    && (holding.level !== 5 || game.houses >= 4)
    && LANDS.filter(candidate => candidate.group === property.group)
      .every(candidate => game.holdings[candidate.id].level <= holding.level);
}
function lowerBuilding(game: Game, id: number) {
  const holding = game.holdings[id];
  if (holding.level === 5) { game.hotels++; game.houses -= 4; }
  else game.houses++;
  holding.level--;
}
function saleChoices(game: Game, payer: string): Choice[] {
  return PROPERTIES.filter(property => game.holdings[property.id].owner === payer).flatMap(property => {
    const holding = game.holdings[property.id];
    if (holding.level > 0) return canLower(game, property.id)
      ? [{ type: 'sell-building', property: property.id, label: `${property.name}の建物を1段階売却`, hint: `+$${(property as Land).buildCost / 2}` }] : [];
    return [{ type: 'sell-property', property: property.id, label: `${property.name}を売却`, hint: `+$${netPrice(property, holding)}` }];
  });
}
function bankrupt(game: Game, payer: Player) {
  payer.bankrupt = true; payer.railReady = false;
  for (const property of PROPERTIES) {
    const holding = game.holdings[property.id];
    if (holding.owner !== payer.id) continue;
    if (holding.level === 5) game.hotels++; else game.houses += holding.level;
    game.holdings[property.id] = { owner: null, mortgaged: false, level: 0 };
  }
  for (const card of payer.releaseCards) game.decks[card.deck].push(card.id);
  payer.releaseCards = [];
  log(game, `${payer.name}は破産しました。`, 'bankrupt');
  if (living(game).length <= 1) finishGame(game, '破産による決着');
}
function settleDebt(game: Game) {
  const debt = game.debt!; const payer = player(game, debt.player);
  const paid = Math.min(payer.cash, debt.remaining);
  payCash(game, payer, debt.recipient, paid); debt.remaining -= paid;
  if (debt.remaining === 0) { game.debt = null; game.phase = 'resolving'; }
  else if (saleChoices(game, payer.id).length === 0) {
    game.debt = null; bankrupt(game, payer);
    if (game.phase !== 'finished') game.phase = 'resolving';
  } else game.phase = 'debt';
}
function sendToJail(game: Game, candidate: Player) {
  candidate.position = 10; candidate.jailed = true; candidate.jailTries = 0; candidate.railReady = false;
  game.extraRoll = false;
  log(game, `${candidate.name}は刑務所へ収監されました。`, 'jail', { player: candidate.id, path: [10] });
}
function move(game: Game, effect: Effect) {
  const candidate = activePlayer(game); const previous = candidate.position;
  const destination = effect.destination ?? ((previous + effect.distance! + 40) % 40);
  candidate.position = destination;
  const distance = effect.backward ? (previous - destination + 40) % 40 : (destination - previous + 40) % 40;
  const path = Array.from({ length: distance }, (_, i) => (previous + (effect.backward ? -1 : 1) * (i + 1) + 40) % 40);
  log(game, `${candidate.name}が${BOARD[destination].name}へ移動。`, 'move', { player: candidate.id, path });
  if (!effect.backward && destination === 0) {
    const income = game.declared ? 800 : 400; candidate.cash += income;
    log(game, `${candidate.name}：${game.declared ? '宣言JG' : 'JG'}！ $${income}獲得。`, 'income');
  } else if (!effect.backward && destination < previous) {
    candidate.cash += 200; log(game, `${candidate.name}がGOを通過。$200獲得。`, 'income');
  }
}

function drawCard(game: Game, deck: Deck) {
  const id = game.decks[deck].shift()!;
  const card = (deck === 'chance' ? CHANCE : COMMUNITY).find(candidate => candidate.id === id)!;
  const current = activePlayer(game);
  game.lastCard = { ...card, deck, serial: game.eventSerial + 1 };
  log(game, `${current.name}：${card.name}。${card.description}`, 'card', { player: current.id, card: game.lastCard });
  if (card.name === '刑務所から釈放') { current.releaseCards.push({ id, deck }); return; }
  game.decks[deck].push(id);
  const prepend = (...effects: Effect[]) => game.queue.unshift(...effects);
  const travel = (destination: number, cardEffect?: Effect['cardEffect'], backward = false) =>
    prepend({ type: 'move', destination, backward }, { type: 'land', cardEffect });
  const charge = (amount: number) => prepend({ type: 'pay', player: current.id, recipient: 'pool', amount });
  switch (card.name) {
    case 'GOへ進む': travel(0); return;
    case 'ボードウォークへ進む': travel(39); return;
    case 'イリノイ通りへ進む': travel(24); return;
    case 'セントチャールズプレースへ進む': travel(11); return;
    case 'リーディング鉄道へ進む': travel(5); return;
    case '最寄りの鉄道へ進む':
      travel(RAILROADS.find(property => property.id > current.position)?.id ?? 5, 'nearest-railroad'); return;
    case '最寄りの公共会社へ進む':
      travel([12, 28].find(position => position > current.position) ?? 12, 'nearest-utility'); return;
    case '3マス戻る': travel((current.position + 37) % 40, undefined, true); return;
    case '刑務所へ行く': sendToJail(game, current); return;
    case '所有物件を一斉修理': charge(repairCost(game.holdings, current.id, 25, 100)); return;
    case '道路修理費': charge(repairCost(game.holdings, current.id, 40, 115)); return;
    case 'スピード違反金': charge(15); return;
    case '医者代': case '学費': charge(50); return;
    case '入院費': charge(100); return;
    case '議長に選出': case '誕生日': {
      const others = game.players.map((_, offset) => game.players[(game.turn + offset + 1) % game.players.length])
        .filter(candidate => candidate.id !== current.id && !candidate.bankrupt);
      prepend(...others.map(other => ({ type: 'pay' as const,
        player: card.name === '議長に選出' ? current.id : other.id,
        recipient: card.name === '議長に選出' ? other.id : current.id,
        amount: card.name === '議長に選出' ? 50 : 10,
      })));
      return;
    }
    default: {
      const income: Record<string, number> = {
        '銀行から配当金を受け取る': 50, '建物ローン満期': 150, '銀行のミス': 200,
        '株式売却': 50, '休暇積立金の満期': 100, '所得税の還付': 20,
        '生命保険の満期': 100, 'コンサルタント料': 25, 'ビューティーコンテスト準優勝': 10, '遺産相続': 100,
      };
      requireRule(card.name in income, `カードの効果が未定義です：${card.name}`);
      current.cash += income[card.name];
    }
  }
}

function land(game: Game, effect: Effect) {
  const current = activePlayer(game); const space = BOARD[current.position];
  if (isProperty(space)) {
    if (space.type === 'railroad') current.railReady = true;
    const holding = game.holdings[space.id];
    if (!holding.owner) { game.phase = 'buy'; return; }
    let total = game.dice[0] + game.dice[1];
    if (effect.cardEffect === 'nearest-utility' && holding.owner !== current.id && !holding.mortgaged) {
      const result = dice(game); total = result[0] + result[1];
      log(game, `公共会社の使用料用ダイス：${result.join('・')}`);
    }
    const rent = rentFor(game.holdings, space.id, current.id, total, effect.cardEffect);
    game.queue.unshift(...(rent ? [{ type: 'pay' as const, player: current.id, recipient: holding.owner!, amount: rent }] : []), { type: 'property' });
  } else switch (space.type) {
    case 'income-tax': case 'luxury-tax':
      game.queue.unshift({ type: 'pay', player: current.id, recipient: 'pool', amount: space.type === 'income-tax' ? 200 : 75 }); break;
    case 'chance': case 'community': drawCard(game, space.type); break;
    case 'go-to-jail': sendToJail(game, current); break;
    case 'free-parking':
      log(game, `${current.name}がプール金$${game.pool}を獲得。`, 'income');
      current.cash += game.pool; game.pool = 0; break;
  }
}
function drain(game: Game) {
  let safety = 0;
  while (game.phase === 'resolving' && game.queue.length) {
    requireRule(++safety < 100, '処理が循環しました。');
    const effect = game.queue.shift()!;
    switch (effect.type) {
      case 'move': if (!activePlayer(game).bankrupt) move(game, effect); break;
      case 'land': if (!activePlayer(game).bankrupt) land(game, effect); break;
      case 'property': if (!activePlayer(game).bankrupt) game.phase = 'property'; break;
      case 'pay': {
        const payer = player(game, effect.player!);
        if (payer.bankrupt || effect.amount === 0) break;
        log(game, `${payer.name}：$${effect.amount}を${effect.recipient === 'pool' ? 'プール金' : effect.recipient === 'bank' ? '銀行' : player(game, effect.recipient!).name}へ支払い。`, 'payment');
        game.debt = { player: payer.id, recipient: effect.recipient!, remaining: effect.amount! };
        settleDebt(game); break;
      }
      case 'credit': credit(game, effect.recipient!, effect.amount!); break;
      case 'release-move':
        if (!activePlayer(game).bankrupt) {
          activePlayer(game).jailed = false; activePlayer(game).jailTries = 0;
          game.queue.unshift({ type: 'move', distance: game.dice[0] + game.dice[1] }, { type: 'land' });
        }
        break;
      case 'release-roll':
        if (activePlayer(game).bankrupt) beginActions(game);
        else { activePlayer(game).jailed = false; activePlayer(game).jailTries = 0; game.phase = 'roll'; }
        break;
      case 'finish':
        if (game.extraRoll && !activePlayer(game).bankrupt && !activePlayer(game).jailed) game.phase = 'roll';
        else beginActions(game);
        break;
    }
  }
}

function railTrip(game: Game, destination: number) {
  const start = activePlayer(game).position;
  const index = RAILROADS.findIndex(property => property.id === start);
  const path: number[] = [];
  for (let offset = 1; offset <= 4; offset++) {
    const id = RAILROADS[(index + offset) % 4].id; path.push(id);
    if (id === destination) return path;
  }
  return [];
}
export function availableChoices(game: Game, id: string): Choice[] {
  const actor = player(game, id); const current = activePlayer(game);
  if (actor.bankrupt || game.phase === 'finished') return [];
  if (game.phase === 'debt') return game.debt?.player === id ? saleChoices(game, id) : [];
  if (game.phase === 'trade') return game.trade?.to === id
    ? [{ type: 'accept', label: '交換を承諾する' }, { type: 'reject', label: '断る' }]
    : game.trade?.from === id ? [{ type: 'cancel-trade', label: '提案を取り下げる' }] : [];
  if (game.phase === 'auction') return game.auction!.eligible.includes(id) && !(id in game.auction!.bids)
    ? [{ type: 'bid', label: '入札する', hint: '0ドルで辞退' }] : [];
  if (game.phase === 'action') {
    if (game.players[game.actionPlayer].id !== id) return [];
    const choices: Choice[] = [];
    for (const property of PROPERTIES) {
      const holding = game.holdings[property.id];
      if (holding.owner !== id) continue;
      if (!holding.mortgaged && holding.level === 0)
        choices.push({ type: 'mortgage', property: property.id, label: `${property.name}を抵当に`, hint: `+$${property.price / 2}` });
      if (holding.mortgaged && actor.cash >= mortgageReleaseCost(property))
        choices.push({ type: 'redeem', property: property.id, label: `${property.name}の抵当解除`, hint: `$${mortgageReleaseCost(property)}` });
      if (property.type === 'land' && ownsActiveGroup(game.holdings, id, property.group)
        && holding.level < 5 && (game.built[id] ?? 0) < 3 && actor.cash >= property.buildCost
        && (holding.level === 4 ? game.hotels > 0 : game.houses > 0)
        && LANDS.filter(candidate => candidate.group === property.group).every(candidate => game.holdings[candidate.id].level >= holding.level))
        choices.push({ type: 'build', property: property.id, label: `${property.name}に${holding.level === 4 ? 'ホテル' : '家'}を建設`, hint: `$${property.buildCost}` });
    }
    choices.push({ type: 'offer', label: '交換を提案する' }, { type: 'end-action', label: 'アクションを終了' });
    return choices;
  }
  if (current.id !== id) return [];
  switch (game.phase) {
    case 'roll': case 'jail': {
      const choices: Choice[] = [{ type: 'roll', label: game.phase === 'jail' ? 'ゾロ目での出所を試す' : 'ダイスを振る' }];
      if (game.rolls === 0 && !game.declared && actor.cash >= 100) choices.push({ type: 'declare', label: '宣言JG', hint: '$100 / GOぴったりで$800' });
      if (game.phase === 'jail') {
        choices.push({ type: 'bail', label: '$50を支払って出所' });
        for (const card of actor.releaseCards) choices.push({ type: 'release', card: card.id, label: '釈放カードで出所' });
      } else if (game.rolls === 0 && actor.railReady && !game.declared) {
        for (const rail of RAILROADS) {
          const cost = railTrip(game, rail.id).length * 50;
          if (cost <= actor.cash) choices.push({ type: 'rail', property: rail.id, label: `${rail.name}へ鉄道移動`, hint: `経路料金 $${cost}` });
        }
      }
      return choices;
    }
    case 'jail-release': return [{ type: 'bail', label: '$50を支払い、出目の分だけ進む' },
      ...actor.releaseCards.map(card => ({ type: 'release', card: card.id, label: '釈放カードを使い、出目の分だけ進む' }))];
    case 'buy': {
      const property = propertyAt(actor.position);
      return [...(actor.cash >= property.price ? [{ type: 'buy', label: `${property.name}を購入`, hint: `$${property.price}` }] : []), { type: 'auction', label: '購入せず、競売へ' }];
    }
    case 'property': {
      const property = propertyAt(actor.position); const holding = game.holdings[property.id];
      const choices: Choice[] = [];
      const cost = property.price * (holding.owner === id ? 1 : 2);
      if (holding.level > 0 && canLower(game, property.id) && actor.cash >= cost)
        choices.push({ type: 'demolish', label: '建物を1段階取り壊す', hint: `$${cost}` });
      if (holding.owner && holding.owner !== id && holding.level === 0 && actor.cash >= netPrice(property, holding) * 3)
        choices.push({ type: 'tob', label: 'TOBで所有権を取得', hint: `$${netPrice(property, holding) * 3}` });
      return [...choices, { type: 'done', label: game.extraRoll ? 'マス処理を終えて追加ダイスへ' : 'アクションフェーズへ' }];
    }
    default: return [];
  }
}

function validateTradeSide(game: Game, id: string, side: TradeSide) {
  requireRule(side && Number.isSafeInteger(side.cash) && side.cash >= 0 && side.cash <= player(game, id).cash, '交換する現金を確認してください。');
  requireRule(Array.isArray(side.properties) && Array.isArray(side.cards), '交換するカードを確認してください。');
  requireRule(new Set(side.properties).size === side.properties.length && new Set(side.cards).size === side.cards.length, 'カードが重複しています。');
  for (const property of side.properties) requireRule(Number.isInteger(property) && game.holdings[property]?.owner === id, '所有していない物件は交換できません。');
  for (const card of side.cards) requireRule(player(game, id).releaseCards.some(owned => owned.id === card), '所有していない釈放カードは交換できません。');
}
function transferSide(game: Game, from: string, to: string, side: TradeSide) {
  for (const id of side.properties) game.holdings[id].owner = to;
  const giver = player(game, from); const receiver = player(game, to);
  receiver.releaseCards.push(...giver.releaseCards.filter(card => side.cards.includes(card.id)));
  giver.releaseCards = giver.releaseCards.filter(card => !side.cards.includes(card.id));
}

export function applyCommand(original: Game, id: string, command: Command, now = original.startedAt): Game {
  requireRule(command && typeof command.type === 'string', '操作を指定してください。');
  const game = structuredClone(original);
  checkClock(game, now);
  const choices = availableChoices(game, id);
  requireRule(choices.some(choice => choice.type === command.type && choice.property === command.property && choice.card === command.card), '現在この操作はできません。');
  const actor = player(game, id);
  switch (command.type) {
    case 'declare': payCash(game, actor, 'bank', 100); game.declared = true; log(game, `${actor.name}が宣言JG！`, 'declare'); break;
    case 'roll': {
      const jailed = game.phase === 'jail';
      game.dice = dice(game); game.diceSerial++; game.rolls++; actor.railReady = false;
      const same = game.dice[0] === game.dice[1];
      log(game, `${actor.name}のダイス：${game.dice.join('・')}`, 'dice', { player: actor.id, dice: [...game.dice] });
      if (jailed) {
        game.extraRoll = false;
        if (!same) {
          actor.jailTries++;
          if (actor.jailTries >= 3) game.phase = 'jail-release'; else beginActions(game);
          break;
        }
        actor.jailed = false; actor.jailTries = 0;
      } else {
        game.doubles = same ? game.doubles + 1 : 0; game.extraRoll = same;
        if (game.doubles === 3) { sendToJail(game, actor); beginActions(game); break; }
      }
      game.phase = 'resolving';
      game.queue.push({ type: 'move', distance: game.dice[0] + game.dice[1] }, { type: 'land' }, { type: 'finish' });
      break;
    }
    case 'bail': case 'release': {
      const forced = game.phase === 'jail-release';
      if (command.type === 'release') {
        const card = actor.releaseCards.find(card => card.id === command.card)!;
        actor.releaseCards = actor.releaseCards.filter(owned => owned.id !== card.id);
        game.decks[card.deck].push(card.id);
        log(game, `${actor.name}が釈放カードを使用。`);
      }
      game.phase = 'resolving';
      if (command.type === 'bail') game.queue.push({ type: 'pay', player: id, recipient: 'pool', amount: 50 });
      game.queue.push({ type: forced ? 'release-move' : 'release-roll' });
      if (forced) game.queue.push({ type: 'finish' });
      break;
    }
    case 'rail': {
      for (const station of railTrip(game, command.property!)) payCash(game, actor, game.holdings[station].owner ?? 'bank', 50);
      const previous = actor.position;
      actor.position = command.property!; actor.railReady = false;
      log(game, `${actor.name}が鉄道で${BOARD[actor.position].name}へ移動。`, 'move', { player: actor.id,
        path: Array.from({ length: (actor.position - previous + 40) % 40 || 40 }, (_, i) => (previous + i + 1) % 40) });
      beginActions(game); break;
    }
    case 'buy': {
      const property = propertyAt(actor.position); payCash(game, actor, 'bank', property.price);
      game.holdings[property.id].owner = id;
      log(game, `${actor.name}が${property.name}を購入。`, 'purchase'); game.phase = 'resolving'; break;
    }
    case 'auction':
      game.auction = { property: actor.position, eligible: living(game).map(candidate => candidate.id), bids: {}, round: 1 };
      game.phase = 'auction'; log(game, `${BOARD[actor.position].name}の競売を開始。`, 'auction'); break;
    case 'bid': {
      const amount = command.amount!;
      requireRule(Number.isSafeInteger(amount) && amount >= 0 && amount <= actor.cash, '入札額は0〜所持金の整数です。');
      const auction = game.auction!; auction.bids[id] = amount;
      if (auction.eligible.every(bidder => bidder in auction.bids)) {
        const highest = Math.max(...Object.values(auction.bids));
        log(game, `入札結果：${auction.eligible.map(bidder => `${player(game, bidder).name} $${auction.bids[bidder]}`).join(' / ')}`, 'auction');
        const tied = auction.eligible.filter(bidder => auction.bids[bidder] === highest);
        if (highest > 0 && tied.length > 1) {
          auction.eligible = tied; auction.bids = {}; auction.round++;
          log(game, '最高額が同額のため、該当者で再入札。', 'auction');
        } else {
          if (highest > 0) {
            const winner = player(game, tied[0]); payCash(game, winner, 'bank', highest);
            game.holdings[auction.property].owner = winner.id;
            log(game, `${winner.name}が${BOARD[auction.property].name}を$${highest}で落札。`, 'purchase');
          }
          game.auction = null; game.phase = 'resolving';
        }
      }
      break;
    }
    case 'done': game.phase = 'resolving'; break;
    case 'demolish': {
      const property = propertyAt(actor.position); const holding = game.holdings[property.id];
      payCash(game, actor, holding.owner!, property.price); payCash(game, actor, 'bank', property.price);
      lowerBuilding(game, property.id);
      log(game, `${actor.name}が${property.name}の建物を1段階取り壊し。`, 'building'); break;
    }
    case 'tob': {
      const property = propertyAt(actor.position); const holding = game.holdings[property.id];
      payCash(game, actor, holding.owner!, netPrice(property, holding) * 3); holding.owner = id;
      log(game, `${actor.name}が${property.name}をTOBで取得。`, 'purchase'); break;
    }
    case 'sell-building': case 'sell-property': {
      const property = propertyAt(command.property!); const holding = game.holdings[property.id];
      if (command.type === 'sell-building') {
        lowerBuilding(game, property.id); actor.cash += (property as Land).buildCost / 2;
      } else {
        actor.cash += netPrice(property, holding);
        game.holdings[property.id] = { owner: null, mortgaged: false, level: 0 };
      }
      log(game, `${actor.name}が${property.name}${command.type === 'sell-building' ? 'の建物1段階' : ''}を銀行へ売却。`, 'sale');
      settleDebt(game); break;
    }
    case 'build': {
      const property = propertyAt(command.property!) as Land; const holding = game.holdings[property.id];
      payCash(game, actor, 'bank', property.buildCost);
      if (holding.level === 4) { game.houses += 4; game.hotels--; } else game.houses--;
      holding.level++; game.built[id] = (game.built[id] ?? 0) + 1;
      log(game, `${actor.name}が${property.name}に${holding.level === 5 ? 'ホテル' : '家'}を建設。`, 'building'); break;
    }
    case 'mortgage': case 'redeem': {
      const property = propertyAt(command.property!); const holding = game.holdings[property.id];
      if (command.type === 'mortgage') { actor.cash += property.price / 2; holding.mortgaged = true; }
      else { payCash(game, actor, 'bank', mortgageReleaseCost(property)); holding.mortgaged = false; }
      log(game, `${actor.name}：${property.name}を${holding.mortgaged ? '抵当に設定' : '抵当解除'}。`); break;
    }
    case 'offer':
      requireRule(command.target !== id && living(game).some(candidate => candidate.id === command.target), '交換相手を選択してください。');
      validateTradeSide(game, id, command.give!); validateTradeSide(game, command.target!, command.take!);
      requireRule(command.give!.properties.length + command.give!.cards.length + command.take!.properties.length + command.take!.cards.length > 0, '少なくとも1枚のカードを含めてください。');
      game.trade = { from: id, to: command.target!, give: command.give!, take: command.take! }; game.phase = 'trade';
      log(game, `${actor.name}が${player(game, command.target!).name}へ交換を提案。`, 'trade'); break;
    case 'accept': {
      const trade = game.trade!;
      validateTradeSide(game, trade.from, trade.give); validateTradeSide(game, trade.to, trade.take);
      player(game, trade.from).cash += trade.take.cash - trade.give.cash;
      player(game, trade.to).cash += trade.give.cash - trade.take.cash;
      transferSide(game, trade.from, trade.to, trade.give); transferSide(game, trade.to, trade.from, trade.take);
      log(game, '交換が成立しました。', 'trade');
      game.trade = null; game.phase = 'action'; break;
    }
    case 'reject': case 'cancel-trade': game.trade = null; game.phase = 'action'; log(game, '交換は成立しませんでした。', 'trade'); break;
    case 'end-action': {
      game.actionRemaining = game.actionRemaining.filter(index => !game.players[index].bankrupt);
      if (game.actionRemaining.length) game.actionPlayer = game.actionRemaining.shift()!;
      else nextTurn(game);
      break;
    }
  }
  drain(game);
  game.version++;
  return game;
}

/** Never expose deck order, PRNG state, queued future effects, or sealed bids. */
export function publicGame(game: Game, viewer: string) {
  const { rng, decks, queue, auction, ...visible } = game;
  return { ...visible,
    deckSizes: { chance: decks.chance.length, community: decks.community.length },
    auction: auction ? { property: auction.property, eligible: auction.eligible, round: auction.round,
      submitted: Object.keys(auction.bids), ownBid: auction.bids[viewer] ?? null } : null,
    choices: availableChoices(game, viewer), rankings: ranking(game),
  };
}
export type PublicGame = ReturnType<typeof publicGame>;
