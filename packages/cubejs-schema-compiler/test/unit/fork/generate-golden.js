/* eslint-disable */
// Writes the results of the fork feature cases produced by a given build.
//
//   node generate-golden.js <path to a built packages/cubejs-schema-compiler> <output.json>
//
// Run against the production image (the fork branch before the upstream merge) it gives
// the reference the merged code is compared with in ../fork-golden.test.ts.

const fs = require('fs');
const path = require('path');

const [, , packageDir, outputFile] = process.argv;
if (!packageDir || !outputFile) {
  console.error('usage: node generate-golden.js <packages/cubejs-schema-compiler> <output.json>');
  process.exit(2);
}

const dist = path.join(packageDir, 'dist');
const { prepareJsCompiler } = require(path.join(dist, 'test/unit/PrepareCompiler'));
const { BigqueryQuery } = require(path.join(dist, 'src/adapter/BigqueryQuery'));
const { PostgresQuery } = require(path.join(dist, 'src/adapter/PostgresQuery'));
const { BaseQuery } = require(path.join(dist, 'src/adapter/BaseQuery'));
const { runAll } = require('./runner');

const modelSource = fs.readFileSync(path.join(__dirname, 'model.js.txt'), 'utf8');

runAll({ prepareJsCompiler, dialects: { bigquery: BigqueryQuery, postgres: PostgresQuery }, BaseQuery }, modelSource)
  .then((results) => {
    fs.writeFileSync(outputFile, `${JSON.stringify(results, null, 2)}\n`);
    const names = Object.keys(results);
    console.log(`${names.length} cases written to ${outputFile}, ${names.filter((n) => results[n].error).length} of them end with an error`);
    process.exit(0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
