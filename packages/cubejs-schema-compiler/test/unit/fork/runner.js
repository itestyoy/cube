/* eslint-disable */
// Runs the fork feature cases against a build of the schema compiler.
// Plain CommonJS with injected dependencies: the test runs it on the current sources,
// generate-golden.js runs it on the build the golden is taken from.

const { models, queries, sqlTrees } = require('./cases');

/**
 * @param deps { prepareJsCompiler, dialects: { bigquery, postgres }, BaseQuery }
 * @param modelSource contents of model.js.txt
 * @returns {Promise<Record<string, object>>} results by case name
 */
async function runAll(deps, modelSource) {
  const compiled = {};
  for (const variant of Object.keys(models)) {
    const compilers = deps.prepareJsCompiler(models[variant](modelSource));
    await compilers.compiler.compile();
    compiled[variant] = compilers;
  }

  const results = {};
  for (const c of queries) {
    results[c.name] = runQuery(deps, compiled[c.model || 'plain'], c);
  }
  for (const c of sqlTrees) {
    results[c.name] = runSqlTree(deps, c);
  }
  return results;
}

function runQuery(deps, compilers, c) {
  const Dialect = deps.dialects[c.dialect || 'bigquery'];
  const out = {};
  try {
    const query = new Dialect(compilers, {
      timezone: 'UTC',
      // Production runs the legacy planner (CUBEJS_TESSERACT_SQL_PLANNER=false)
      useNativeSqlPlanner: false,
      ...c.query,
    });
    const [sql, params] = query.buildSqlAndParams();
    out.sql = sql;
    out.params = params;
    out.subqueries = query.subqueriesList();
    out.preAggregations = query.preAggregations.preAggregationsDescription().map((d) => ({
      preAggregationId: d.preAggregationId,
      tableName: d.tableName,
      external: d.external,
      clusteredBy: d.clusteredBy,
      partitionedBy: d.partitionedBy,
      loadSql: d.loadSql,
    }));
  } catch (e) {
    out.error = String(e && e.message);
  }
  return out;
}

function runSqlTree(deps, c) {
  const { BaseQuery } = deps;
  const out = {};
  try {
    const tree = BaseQuery.parseSqlLogicalExpressionTree(c.input);
    out.tree = tree;
    out.serialized = BaseQuery.serializeSqlLogicalExpressionTree(tree);
    const withoutCountry = BaseQuery.filterSqlLogicalExpressionTree(
      tree,
      (node) => !String(node.definition).includes('ga.country')
    );
    out.withoutCountry = withoutCountry ? BaseQuery.serializeSqlLogicalExpressionTree(withoutCountry) : null;
    // What a correlated sub-query does to a segment: ga.* members are remapped to
    // predicts.*, retention_by_day is excluded, media_source is not allowed
    const mapped = BaseQuery.filterSqlLogicalExpressionTreeByMemberMapping(tree, {
      normalizeDimensionPath: (member) => String(member).toLowerCase(),
      isExcludedMember: (member) => member === 'ga.retention_by_day',
      mapMember: (member) => (member === 'ga.media_source' ? undefined : member.replace(/^ga\./, 'predicts.')),
      isMappedMemberAllowed: (member) => member.startsWith('predicts.'),
      hasAllowedDimensions: true,
    });
    const normalized = mapped ? BaseQuery.filterSqlLogicalExpressionTree(mapped) : null;
    out.mapped = normalized ? BaseQuery.serializeSqlLogicalExpressionTree(normalized) : null;
  } catch (e) {
    out.error = String(e && e.message);
  }
  return out;
}

/** Comparable form: option dumps in SQL comments and whitespace are not compared */
function normalizeSql(sql) {
  return typeof sql === 'string'
    ? sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ').trim()
    : sql;
}

function normalizeResult(result) {
  const out = JSON.parse(JSON.stringify(result));
  if (out.sql !== undefined) {
    out.sql = normalizeSql(out.sql);
  }
  for (const p of out.preAggregations || []) {
    if (Array.isArray(p.loadSql)) {
      p.loadSql = [normalizeSql(p.loadSql[0]), p.loadSql[1]];
    }
  }
  return out;
}

module.exports = { runAll, normalizeSql, normalizeResult };
