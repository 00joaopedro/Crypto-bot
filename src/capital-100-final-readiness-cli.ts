import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { finalCapitalReadiness } from './capital-100-final-readiness.js';

const [capital, momentum, rotation, ledger, out, ...extra] = process.argv.slice(2);
if (!capital || !momentum || !rotation || !ledger || !out || extra.length) {
  throw Error('Usage: capital-100-final-readiness-cli <capital-summary> <momentum-summary> <rotation-summary> <rotation-ledger> <new-output-dir>');
}
// Only archived inputs; deliberately no path for holdout, API, candidate promotion or order submission.
const report = finalCapitalReadiness({
  capital: await readFile(capital), momentum: await readFile(momentum),
  rotation: await readFile(rotation), ledger: await readFile(ledger),
});
await mkdir(out);
await writeFile(join(out,'summary.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(report));
