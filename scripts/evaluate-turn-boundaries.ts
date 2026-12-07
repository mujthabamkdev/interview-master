// Offline evaluation of the actual worker policy against independently authored English cases.
// No model, microphone, vault, network, or provider credentials are loaded.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
let split = 'all', output: string | undefined;
for (let index = 0; index < args.length; index += 2) {
  const key = args[index], value = args[index + 1];
  assert.ok(value && ['--split', '--output'].includes(key!), 'Usage: [--split development|held_out|all] [--output PATH]');
  if (key === '--split') split = value;
  else output = value;
}
assert.ok(['all', 'development', 'held_out'].includes(split), 'Invalid evaluation split');
const corpusBytes = readFileSync('tests/fixtures/turn-boundaries.json');
const workerBytes = readFileSync('server/live-voice-worker.py');
const corpus = JSON.parse(corpusBytes.toString());
const cases = corpus.cases.filter((item: {split: string}) => split === 'all' || item.split === split);
const evaluated = JSON.parse(execFileSync('python3', ['-c', `
import ast, json, re, sys, time
source = ast.parse(open('server/live-voice-worker.py').read())
controller = next(n for n in source.body if isinstance(n, ast.ClassDef) and n.name == 'TurnBoundary')
ns = dict(re=re, FRAME_MS=80, CANDIDATE_PAUSE_MS=1440)
exec(compile(ast.Module(body=[controller], type_ignores=[]), '<actual-worker-boundary>', 'exec'), ns)
started = time.perf_counter()
results = []
for item in json.load(sys.stdin):
    turn = ns['TurnBoundary']()
    turn.captions([dict(text=item['text'], start=0, end=80, final=item['final'])])
    turn.advance(0, True)
    turn.advance(80, False)
    if turn.held:
        predicted = 'hold'
    elif turn.waiting(80 + 1440):
        predicted = 'extended'
    else:
        predicted = 'short'
    results.append(dict(id=item['id'], split=item['split'], label=item['label'],
        expected=item['expectedSilenceClass'], predicted=predicted,
        passed=predicted==item['expectedSilenceClass'],
        protectsMinimumPause=turn.waiting(80 + 1439),
        boundedFallback=not turn.waiting(80 + 3520) if predicted!='hold' else turn.waiting(600000)))
print(json.dumps(dict(results=results, durationMs=(time.perf_counter()-started)*1000)))
`], { input: JSON.stringify(cases), encoding: 'utf8' }));
const partitions = ['development', 'held_out'].map(partition => {
  const results = evaluated.results.filter((item: {split: string}) => item.split === partition);
  return { split: partition, total: results.length, passed: results.filter((item: {passed: boolean}) => item.passed).length,
    prematureShortReleases: results.filter((item: {expected: string; predicted: string}) => item.expected !== 'short' && item.predicted === 'short').length };
}).filter(partition => partition.total);
const report = { createdAt: new Date().toISOString(), method: 'Actual worker TurnBoundary class; independent hand-authored English captions; no audio or learned-model quality claim',
  workerSha256: createHash('sha256').update(workerBytes).digest('hex'), corpusSha256: createHash('sha256').update(corpusBytes).digest('hex'),
  limitations: corpus.limitations, partitions, ...evaluated };
if (output) writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
process.stdout.write(JSON.stringify({ partitions, durationMs: evaluated.durationMs,
  failures: evaluated.results.filter((item: {passed: boolean; protectsMinimumPause: boolean; boundedFallback: boolean}) => !item.passed || !item.protectsMinimumPause || !item.boundedFallback) }, null, 2) + '\n');
if (evaluated.results.some((item: {passed: boolean; protectsMinimumPause: boolean; boundedFallback: boolean}) => !item.passed || !item.protectsMinimumPause || !item.boundedFallback)) process.exitCode = 1;
