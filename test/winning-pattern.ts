import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyCommand, availableChoices, createGame, ranking } from '../src/core/game.ts';
import { botCommand } from '../src/core/bot.ts';
import { learnedCommand, trained } from '../src/ai/policy.ts';
import { LANDS, PROPERTIES, propertyAt } from '../src/core/catalog.ts';
import { assetValue, mortgageReleaseCost, netPrice, ownsActiveGroup } from '../src/core/valuation.ts';
import type { Command, Game } from '../src/core/types.ts';

// Offline, deterministic experiments. Production rules and learned weights are not modified.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (key: string, fallback: string) => args.includes(key) ? args[args.indexOf(key) + 1] : fallback;
const games = Number(option('--games', '300'));
const trials = Number(option('--trials', '400'));
const roundLimit = Number(option('--rounds', '24'));
const seedBase = Number(option('--seed', '2026120501'));
const playerCount = 5;
const output = resolve(root, option('--output', 'test/results/winning-pattern.json'));
if (![games, trials, roundLimit, seedBase].every(n => Number.isInteger(n) && n > 0)) throw new Error('Arguments must be positive integers.');
const checkpoints = [6, 10];
const groups = [...new Set(LANDS.map(p => p.group))];
type Variant = 'learned10' | 'no-build' | 'reserve300' | 'heuristic';
type Snapshot = {
  id: string; bankrupt: boolean; cash: number; assets: number; properties: number; groups: number;
  builtProperties: number; buildingUnits: number; mortgaged: number; railroads: number;
  propertyLeader: boolean; assetLeader: boolean; completedGroups: string[];
};
type Result = {
  seed: number; count: number; level: number; focus?: string; variant?: Variant;
  finished: boolean; steps: number; round: number; reason: string; winners: string[];
  final: { id: string; assets: number; bankrupt: boolean; winShare: number }[];
  snapshots: Record<string, Snapshot[]>; commands: Record<string, number>; overrides: number;
};
function snapshot(game: Game): Snapshot[] {
  const rows = game.players.map(p => {
    const owned = PROPERTIES.filter(l => game.holdings[l.id].owner === p.id);
    const completedGroups = groups.filter(g => ownsActiveGroup(game.holdings, p.id, g));
    return { id: p.id, bankrupt: p.bankrupt, cash: p.cash,
      assets: assetValue(game.holdings, p.id, p.cash, p.releaseCards.length),
      properties: owned.length, groups: completedGroups.length, completedGroups,
      builtProperties: owned.filter(l => game.holdings[l.id].level > 0).length,
      buildingUnits: owned.reduce((sum, l) => sum + game.holdings[l.id].level, 0),
      mortgaged: owned.filter(l => game.holdings[l.id].mortgaged).length,
      railroads: owned.filter(l => l.type === 'railroad').length,
      propertyLeader: false, assetLeader: false,
    };
  });
  for (const row of rows) {
    row.propertyLeader = !row.bankrupt && rows.filter(p => p.id !== row.id && !p.bankrupt).every(p => p.properties < row.properties);
    row.assetLeader = !row.bankrupt && rows.filter(p => p.id !== row.id && !p.bankrupt).every(p => p.assets < row.assets);
  }
  return rows;
}
function choose(game: Game, id: string, level: number, variant?: Variant): Command {
  if (variant === 'heuristic') return botCommand(game, id)!;
  const command = learnedCommand(game, id, level)!;
  if (variant === 'no-build' && command.type === 'build') return { type: 'end-action' };
  if (variant !== 'reserve300') return command;
  const p = game.players.find(p => p.id === id)!;
  if (command.type === 'bid') return { ...command, amount: Math.min(command.amount!, Math.max(0, p.cash - 300)) };
  if (command.type === 'buy' && p.cash - propertyAt(p.position).price < 300) return { type: 'auction' };
  if (command.type === 'build' && p.cash - (propertyAt(command.property!) as { buildCost: number }).buildCost < 300) return { type: 'end-action' };
  if (command.type === 'redeem' && p.cash - mortgageReleaseCost(propertyAt(command.property!)) < 300) return { type: 'end-action' };
  if (command.type === 'tob' && p.cash - netPrice(propertyAt(p.position), game.holdings[p.position]) * 3 < 300) return { type: 'done' };
  if (command.type === 'declare' && p.cash - 100 < 300) return { type: 'roll' };
  if (command.type === 'demolish' && p.cash - propertyAt(p.position).price * 2 < 300) return { type: 'done' };
  if (command.type === 'rail') {
    const choice = availableChoices(game, id).find(c => c.type === 'rail' && c.property === command.property);
    const cost = Number(choice?.hint?.match(/\d+/)?.[0]);
    if (Number.isFinite(cost) && p.cash - cost < 300) return { type: 'roll' };
  }
  return command;
}
function run(seed: number, count: number, level: number, focus?: string, variant?: Variant): Result {
  let game = createGame(Array.from({ length: count }, (_, i) => ({ id: `p${i}`, name: `CPU${i + 1}`, bot: true })), {}, seed, 0);
  const snapshots: Record<string, Snapshot[]> = {};
  const commands: Record<string, number> = {};
  let steps = 0; let overrides = 0;
  while (game.phase !== 'finished' && steps < 30000) {
    const actor = game.players.find(p => availableChoices(game, p.id).length > 0);
    if (!actor) throw new Error(`No actor: seed=${seed}, phase=${game.phase}`);
    const command = choose(game, actor.id, level, actor.id === focus ? variant : undefined);
    if (actor.id === focus && variant && variant !== 'learned10') {
      const original = learnedCommand(game, actor.id, level)!;
      if (JSON.stringify(command) !== JSON.stringify(original)) overrides++;
    }
    if (!focus || actor.id === focus) commands[command.type] = (commands[command.type] ?? 0) + 1;
    game = applyCommand(game, actor.id, command, game.round >= roundLimit ? game.deadline : 0);
    steps++;
    for (const checkpoint of checkpoints) {
      if (!snapshots[checkpoint] && game.round > checkpoint && game.phase !== 'finished') snapshots[checkpoint] = snapshot(game);
    }
    // History is not an input to either policy. Keep rules and public event production intact.
    if (game.log.length > 8) game.log = game.log.slice(-8);
  }
  return { seed, count, level, ...(focus ? { focus, variant } : {}), finished: game.phase === 'finished', steps,
    round: game.round, reason: game.finishReason, winners: game.winners,
    final: ranking(game).map(p => ({ id: p.id, assets: p.assets, bankrupt: p.bankrupt,
      winShare: game.winners.includes(p.id) ? 1 / game.winners.length : 0 })), snapshots, commands, overrides };
}
const features: Record<string, (p: Snapshot) => boolean> = {
  propertyLeader: p => p.propertyLeader,
  activeColorGroup: p => p.groups >= 1,
  anyBuilding: p => p.builtProperties >= 1,
  threeBuildingUnits: p => p.buildingUnits >= 3,
  lowCash300: p => p.cash < 300,
  highCash1000: p => p.cash >= 1000,
  anyMortgage: p => p.mortgaged >= 1,
  twoRailroads: p => p.railroads >= 2,
  assetLeader: p => p.assetLeader,
};
function describe(rows: { snapshot: Snapshot; final: Result['final'][number] }[]) {
  const total = rows.length;
  return { players: total, winShare: rows.reduce((sum, p) => sum + p.final.winShare, 0),
    winRate: total ? rows.reduce((sum, p) => sum + p.final.winShare, 0) / total : null,
    finalBankruptcyRate: total ? rows.filter(p => p.final.bankrupt).length / total : null,
    meanFinalAssets: total ? rows.reduce((sum, p) => sum + p.final.assets, 0) / total : null };
}
function associations(runs: Result[]) {
  return checkpoints.map(checkpoint => {
    const rows = runs.flatMap(run => (run.snapshots[checkpoint] ?? []).filter(p => !p.bankrupt)
      .map(p => ({ snapshot: p, final: run.final.find(f => f.id === p.id)! })));
    return { checkpoint, gamesObserved: runs.filter(run => run.snapshots[checkpoint]).length,
      all: describe(rows), features: Object.fromEntries(Object.entries(features).map(([name, test]) => [name, {
        yes: describe(rows.filter(p => test(p.snapshot))), no: describe(rows.filter(p => !test(p.snapshot))),
        amongNonAssetLeaders: {
          yes: describe(rows.filter(p => !p.snapshot.assetLeader && test(p.snapshot))),
          no: describe(rows.filter(p => !p.snapshot.assetLeader && !test(p.snapshot))),
        },
      }])),
      colors: Object.fromEntries(groups.map(group => [group, describe(rows.filter(p => p.snapshot.completedGroups.includes(group)))])),
    };
  });
}
function bootstrapDifference(differences: number[]) {
  let randomState = 836921;
  const random = () => { randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0; return randomState / 4294967296; };
  const means: number[] = [];
  for (let repeat = 0; repeat < 10000; repeat++) {
    let total = 0;
    for (let i = 0; i < differences.length; i++) total += differences[Math.floor(random() * differences.length)];
    means.push(total / differences.length);
  }
  means.sort((a, b) => a - b);
  return [means[249], means[9749]];
}
const start = Date.now();
const observations: Result[] = [];
const experiments: Result[] = [];
for (const count of [playerCount]) {
  for (const level of [10]) {
    for (let i = 0; i < games; i++) observations.push(run(seedBase + count * 100000 + level * 10000 + i * 31, count, level));
    console.log(JSON.stringify({ type: 'observational', count, level, games, elapsedSeconds: Math.round((Date.now() - start) / 1000) }));
  }
}
for (const variant of ['learned10', 'no-build', 'reserve300', 'heuristic'] as Variant[]) {
  for (let i = 0; i < trials; i++) experiments.push(run(seedBase + playerCount * 1000000 + i * 31, playerCount, 10, `p${i % playerCount}`, variant));
  console.log(JSON.stringify({ type: 'intervention', variant, games: trials, elapsedSeconds: Math.round((Date.now() - start) / 1000) }));
}
const comparison = ['learned10', 'no-build', 'reserve300', 'heuristic'].map(variant => {
  const runs = experiments.filter(run => run.variant === variant);
  const base = experiments.filter(run => run.variant === 'learned10');
  const outcomes = runs.map(run => run.final.find(p => p.id === run.focus)!);
  const differences = outcomes.map((p, i) => p.winShare - base[i].final.find(p => p.id === base[i].focus)!.winShare);
  return { variant, games: runs.length, completed: runs.filter(p => p.finished).length,
    winShare: outcomes.reduce((sum, p) => sum + p.winShare, 0),
    winRate: outcomes.reduce((sum, p) => sum + p.winShare, 0) / runs.length,
    bankruptcyRate: outcomes.filter(p => p.bankrupt).length / runs.length,
    meanFinalAssets: outcomes.reduce((sum, p) => sum + p.assets, 0) / runs.length,
    changedGames: runs.filter(p => p.overrides > 0).length,
    changedCommands: runs.reduce((sum, p) => sum + p.overrides, 0),
    pairedWinRateDifference: differences.reduce((sum, value) => sum + value, 0) / differences.length,
    pairedBootstrap95CI: bootstrapDifference(differences),
  };
});
const allRuns = [...observations, ...experiments];
const report = {
  generatedAt: new Date().toISOString(), nodeVersion: process.version,
  config: { playerCount, seedBase, gamesPerCondition: games, interventionTrialsPerVariant: trials,
    timeLimitTriggeredAtRound: roundLimit, checkpoints, initialCash: 2000, houses: 32, hotels: 12,
    observationSeed: 'seedBase + playerCount * 100000 + level * 10000 + trialIndex * 31',
    interventionSeed: 'seedBase + playerCount * 1000000 + trialIndex * 31',
    focusId: 'p{trialIndex % playerCount}',
    snapshotTiming: 'At first transition into checkpoint + 1, among games still running; players bankrupt at checkpoint are excluded from associations.',
    winDefinition: 'Each winner receives 1 / numberOfTiedWinners; total win share per game equals one.',
    bootstrap: '10000 paired resamples over whole seed trials; 2.5th/97.5th percentiles; comparison minus unchanged learned10.',
  },
  model: { algorithm: trained.algorithm, episodes: trained.episodes, seed: trained.seed, states: Object.keys(trained.q).length },
  hashes: Object.fromEntries(['src/ai/policy.json', 'src/ai/policy.ts', 'src/core/game.ts', 'src/core/valuation.ts', 'src/core/catalog-data.json', 'test/winning-pattern.ts']
    .map(path => [path, createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex')])),
  totalGames: allRuns.length, completedGames: allRuns.filter(p => p.finished).length,
  unfinishedSeeds: allRuns.filter(p => !p.finished).map(p => ({ seed: p.seed, count: p.count, level: p.level, variant: p.variant })),
  elapsedSeconds: (Date.now() - start) / 1000,
  observationsSummary: [playerCount].flatMap(count => [10].map(level => {
    const runs = observations.filter(run => run.count === count && run.level === level);
    return { count, level, games: runs.length, completed: runs.filter(p => p.finished).length,
      bankruptPlayers: runs.flatMap(p => p.final).filter(p => p.bankrupt).length,
      endedByTimeLimit: runs.filter(p => p.reason === '時間切れ').length,
      meanSteps: runs.reduce((sum, p) => sum + p.steps, 0) / runs.length,
      commands: runs.reduce((counts, run) => { for (const [type, count] of Object.entries(run.commands)) counts[type] = (counts[type] ?? 0) + count; return counts; }, {} as Record<string, number>),
      associations: associations(runs) };
  })),
  comparison, observations, experiments,
};
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ output, totalGames: report.totalGames, completedGames: report.completedGames, elapsedSeconds: report.elapsedSeconds, comparison }));
if (report.completedGames !== report.totalGames) process.exitCode = 1;
