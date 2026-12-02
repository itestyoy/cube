import fs from 'fs';
import path from 'path';

import { BaseQuery } from '../../src/adapter/BaseQuery';
import { BigqueryQuery } from '../../src/adapter/BigqueryQuery';
import { PostgresQuery } from '../../src/adapter/PostgresQuery';
import { prepareJsCompiler } from './PrepareCompiler';
import { normalizeResult, runAll } from './fork/runner';

/**
 * Fork features: correlated sub-queries (`correlatedQuery`), `usedGranularity()`, `isUsed()` /
 * `usedFilters()`, `CONTEXT`, `dynamicSql`, BigQuery `clustered_by` / `partitioned_by` and the
 * SQL logical expression tree helpers.
 *
 * Each case of fork/cases.js is run on the model fork/model.js.txt and compared with
 * fork/golden.json: SQL, parameters, the sub-query facts for monitoring, the pre-aggregations
 * the query reads, or the error it ends with. Option dumps in SQL comments and whitespace are
 * not compared.
 *
 * The golden is the output of fork/generate-golden.js. At the merge of upstream 1.8.36 it was
 * checked against the same cases run on the production build of the fork taken before the
 * merge: 56 of 68 cases were identical, the other 12 differed only where upstream now casts
 * whole-number BigQuery filter values to INT64 instead of FLOAT64 (cube-js/cube#12600).
 * The "production shape" cases repeat the correlatedQuery definitions of the production
 * model__general_analysis: each combination of keys and operators it uses has a case.
 * To re-check against another build, run generate-golden.js on it and diff the two files.
 */
describe('fork features', () => {
  // dist/test/unit -> test/unit, as test/snapshotResolver.js does: the model and the golden
  // are read from the sources
  const sourceDir = path.join(__dirname.replace(`${path.sep}dist${path.sep}`, path.sep), 'fork');
  const golden: Record<string, unknown> = JSON.parse(fs.readFileSync(path.join(sourceDir, 'golden.json'), 'utf8'));
  const names = Object.keys(golden);

  let results: Record<string, unknown>;

  beforeAll(async () => {
    results = await runAll(
      { prepareJsCompiler, dialects: { bigquery: BigqueryQuery, postgres: PostgresQuery }, BaseQuery },
      fs.readFileSync(path.join(sourceDir, 'model.js.txt'), 'utf8')
    );
  });

  it('runs every case the golden has and no other', () => {
    expect(Object.keys(results).sort()).toEqual([...names].sort());
  });

  it.each(names)('%s', (name) => {
    expect(normalizeResult(results[name])).toEqual(normalizeResult(golden[name]));
  });
});
