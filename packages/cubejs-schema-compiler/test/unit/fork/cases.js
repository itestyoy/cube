/* eslint-disable */
// Cases for the fork feature tests. Plain CommonJS: the same file is run by the test
// (../fork-golden.test.ts) and by generate-golden.js on the build the golden comes from.

const PRE_AGGREGATIONS = `
  pre_aggregations: {
    main: {
      measures: [CUBE.spend, CUBE.revenue, CUBE.count, CUBE.technical_metric],
      dimensions: [CUBE.app_name, CUBE.country, CUBE.retention_by_day],
      time_dimension: CUBE.cohort_date,
      granularity: \`day\`,
      partition_granularity: \`month\`,
      clustered_by: (CUBE) => [CUBE.app_name, CUBE.cohort_date.day],
      partitioned_by: (CUBE) => [CUBE.cohort_date.day],
      external: false
    }
  },
`;

/** model.js.txt with or without pre-aggregations */
const models = {
  plain: (source) => source.replace('/*PRE_AGGREGATIONS*/', ''),
  rollup: (source) => source.replace('/*PRE_AGGREGATIONS*/', PRE_AGGREGATIONS),
};

const january = ['2026-01-01', '2026-01-31'];
const us = { member: 'ga.country', operator: 'equals', values: ['US'] };

const queries = [
  // ------------------------------------------------------------------ correlatedQuery
  {
    name: 'correlated: allowed dimensions selected, filter pushed into the sub-query',
    query: {
      measures: ['ga.cohort_spend', 'ga.revenue'],
      dimensions: ['ga.app_name'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'day', dateRange: january }],
      filters: [us],
    },
  },
  {
    name: 'correlated: no dimensions selected, the sub-query is uncorrelated',
    query: {
      measures: ['ga.cohort_spend'],
      filters: [us],
    },
  },
  {
    name: 'correlated: only some of the allowed dimensions selected',
    query: {
      measures: ['ga.cohort_spend'],
      dimensions: ['ga.country', 'ga.media_source'],
    },
  },
  {
    name: 'correlated: time dimension without granularity keeps only its date range',
    query: {
      measures: ['ga.cohort_spend'],
      dimensions: ['ga.app_name'],
      timeDimensions: [{ dimension: 'ga.cohort_date', dateRange: january }],
    },
  },
  {
    name: 'correlated: week granularity',
    query: {
      measures: ['ga.cohort_spend'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'week', dateRange: january }],
    },
  },
  {
    name: 'correlated: and/or filter groups keep only allowed members',
    query: {
      measures: ['ga.cohort_spend'],
      dimensions: ['ga.app_name'],
      filters: [{
        or: [
          { member: 'ga.app_name', operator: 'equals', values: ['A'] },
          { and: [us, { member: 'ga.media_source', operator: 'equals', values: ['applovin_int'] }] },
        ],
      }],
    },
  },
  {
    name: 'correlated: measure filter is not pushed into the sub-query',
    query: {
      measures: ['ga.cohort_spend', 'ga.revenue'],
      dimensions: ['ga.app_name'],
      filters: [us, { member: 'ga.revenue', operator: 'gt', values: ['100'] }],
    },
  },
  {
    name: 'correlated: order and limit stay on the outer query only',
    query: {
      measures: ['ga.cohort_spend'],
      dimensions: ['ga.app_name'],
      order: [{ id: 'ga.app_name', desc: true }],
      rowLimit: 10,
      offset: 5,
    },
  },
  {
    name: 'correlated: <= operator, excluded filter, required dimension selected',
    query: {
      measures: ['ga.cumulative_revenue'],
      dimensions: ['ga.app_name', 'ga.retention_by_day'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'month', dateRange: january }],
      filters: [us, { member: 'ga.retention_by_day', operator: 'lte', values: ['7'] }],
    },
  },
  {
    name: 'correlated: filter on a required dimension without selecting it is refused',
    query: {
      measures: ['ga.cumulative_revenue'],
      dimensions: ['ga.app_name'],
      filters: [{ member: 'ga.retention_by_day', operator: 'equals', values: ['7'] }],
    },
  },
  {
    name: 'correlated: required dimension neither filtered nor selected',
    query: {
      measures: ['ga.cumulative_revenue'],
      dimensions: ['ga.app_name'],
    },
  },
  {
    name: 'correlated: dimensions remapped to another cube, includeFilters',
    query: {
      measures: ['ga.predicted_revenue_d7', 'ga.revenue'],
      dimensions: ['ga.app_name'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'week', dateRange: january }],
      filters: [{ member: 'ga.app_name', operator: 'equals', values: ['A', 'B'] }],
    },
  },
  {
    name: 'correlated: compareWith substitute column',
    query: {
      measures: ['ga.bucket_revenue'],
      dimensions: ['ga.app_name', 'ga.bucket_label'],
    },
  },
  {
    name: 'correlated: asJoin with a joinSubQuery template',
    query: {
      measures: ['ga.joined_count', 'ga.count'],
      dimensions: ['ga.app_name'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'day', dateRange: january }],
    },
  },
  {
    name: 'correlated: asJoin without a template, INNER, every placeholder',
    query: {
      measures: ['ga.joined_spend'],
      dimensions: ['ga.app_name', 'ga.retention_by_day'],
    },
  },
  {
    name: 'correlated: two correlated measures in one query',
    query: {
      measures: ['ga.cohort_spend', 'ga.cumulative_revenue', 'ga.joined_count'],
      dimensions: ['ga.app_name', 'ga.retention_by_day'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'day', dateRange: january }],
      filters: [us],
    },
  },
  {
    name: 'correlated: queried through a view',
    query: {
      measures: ['ga_view.cohort_spend', 'ga_view.revenue'],
      dimensions: ['ga_view.app_name'],
      timeDimensions: [{ dimension: 'ga_view.cohort_date', granularity: 'day', dateRange: january }],
      filters: [{ member: 'ga_view.country', operator: 'equals', values: ['US'] }],
    },
  },
  {
    name: 'correlated: nested correlation is refused',
    query: {
      measures: ['ga.nested_spend'],
      dimensions: ['ga.app_name'],
    },
  },
  {
    name: 'correlated: segments are refused',
    query: {
      measures: ['ga.cohort_spend'],
      dimensions: ['ga.app_name'],
      segments: ['ga.us_only'],
    },
  },
  {
    name: 'correlated: skipCorrelatedMeasures leaves the placeholders untouched',
    query: {
      measures: ['ga.cohort_spend'],
      dimensions: ['ga.app_name'],
      skipCorrelatedMeasures: true,
    },
  },
  {
    name: 'correlated: Postgres dialect',
    dialect: 'postgres',
    query: {
      measures: ['ga.cohort_spend', 'ga.revenue'],
      dimensions: ['ga.app_name'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'day', dateRange: january }],
      filters: [us],
    },
  },

  // ------------------------------------------------- correlatedQuery over pre-aggregations
  {
    name: 'rollup: plain query reads the rollup with alias-qualified columns',
    model: 'rollup',
    query: {
      measures: ['ga.spend', 'ga.revenue'],
      dimensions: ['ga.app_name'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'day', dateRange: january }],
      filters: [us],
    },
  },
  {
    name: 'rollup: correlated measure, both the query and the sub-query read the rollup',
    model: 'rollup',
    query: {
      measures: ['ga.cohort_spend', 'ga.revenue'],
      dimensions: ['ga.app_name'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'day', dateRange: january }],
      filters: [us],
    },
  },
  {
    name: 'rollup: correlated measure alone',
    model: 'rollup',
    query: {
      measures: ['ga.cohort_spend'],
      dimensions: ['ga.app_name', 'ga.country'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'month', dateRange: january }],
    },
  },
  {
    name: 'rollup: <= operator over the rollup',
    model: 'rollup',
    query: {
      measures: ['ga.cumulative_revenue'],
      dimensions: ['ga.app_name', 'ga.retention_by_day'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'day', dateRange: january }],
      filters: [{ member: 'ga.retention_by_day', operator: 'lte', values: ['7'] }],
    },
  },
  {
    name: 'rollup: asJoin over the rollup',
    model: 'rollup',
    query: {
      measures: ['ga.joined_count', 'ga.count'],
      dimensions: ['ga.app_name'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'day', dateRange: january }],
    },
  },
  {
    name: 'rollup: two correlated measures and a plain one over the rollup',
    model: 'rollup',
    query: {
      measures: ['ga.cohort_spend', 'ga.cumulative_revenue', 'ga.spend'],
      dimensions: ['ga.app_name', 'ga.retention_by_day'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'month', dateRange: january }],
      filters: [us],
    },
  },
  {
    name: 'rollup: the query misses the rollup, the sub-query reads it',
    model: 'rollup',
    query: {
      measures: ['ga.cohort_spend'],
      dimensions: ['ga.app_name', 'ga.media_source'],
    },
  },
  {
    name: 'rollup: correlated measure through a view',
    model: 'rollup',
    query: {
      measures: ['ga_view.cohort_spend'],
      dimensions: ['ga_view.app_name'],
      timeDimensions: [{ dimension: 'ga_view.cohort_date', granularity: 'day', dateRange: january }],
    },
  },

  // --------------------------------------------------------------- usedGranularity()
  {
    name: 'usedGranularity: day',
    query: {
      measures: ['ga.count'],
      dimensions: ['ga.mature_cohort'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'day', dateRange: january }],
    },
  },
  {
    name: 'usedGranularity: week',
    query: {
      measures: ['ga.count'],
      dimensions: ['ga.mature_cohort'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'week' }],
    },
  },
  {
    name: 'usedGranularity: time dimension without granularity',
    query: {
      measures: ['ga.count'],
      dimensions: ['ga.mature_cohort'],
      timeDimensions: [{ dimension: 'ga.cohort_date', dateRange: january }],
    },
  },
  {
    name: 'usedGranularity: time dimension not in the query',
    query: {
      measures: ['ga.count'],
      dimensions: ['ga.mature_cohort'],
    },
  },
  {
    name: 'usedGranularity: through a view',
    query: {
      measures: ['ga_view.count'],
      dimensions: ['ga_view.mature_cohort'],
      timeDimensions: [{ dimension: 'ga_view.cohort_date', granularity: 'month' }],
    },
  },
  {
    name: 'usedGranularity: as a filter',
    query: {
      measures: ['ga.count'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'day', dateRange: january }],
      filters: [{ member: 'ga.mature_cohort', operator: 'equals', values: ['true'] }],
    },
  },

  // ------------------------------------------------------- isUsed() / usedFilters()
  {
    name: 'usedFilters: equals filter with the expected value',
    query: {
      measures: ['ga.count'],
      dimensions: ['ga.retention_mode'],
      filters: [{ member: 'ga.calendar', operator: 'equals', values: ['true'] }],
    },
  },
  {
    name: 'usedFilters: equals filter with another value, isUsed() of a selected dimension',
    query: {
      measures: ['ga.count'],
      dimensions: ['ga.retention_mode', 'ga.country'],
      filters: [{ member: 'ga.calendar', operator: 'equals', values: ['false'] }],
    },
  },
  {
    name: 'usedFilters: two values are not a match, nothing else used',
    query: {
      measures: ['ga.count'],
      dimensions: ['ga.retention_mode'],
      filters: [{ member: 'ga.calendar', operator: 'equals', values: ['true', 'false'] }],
    },
  },
  {
    name: 'usedFilters: filter nested in and/or',
    query: {
      measures: ['ga.count'],
      dimensions: ['ga.retention_mode'],
      filters: [{ and: [{ member: 'ga.calendar', operator: 'equals', values: ['true'] }, us] }],
    },
  },
  {
    name: 'usedFilters: through a view',
    query: {
      measures: ['ga_view.count'],
      dimensions: ['ga_view.retention_mode'],
      filters: [{ member: 'ga_view.calendar', operator: 'equals', values: ['true'] }],
    },
  },

  // ----------------------------------------------------------------------- CONTEXT
  {
    name: 'CONTEXT: members of the running query',
    query: {
      measures: ['ga.count', 'ga.revenue'],
      dimensions: ['ga.selected_members', 'ga.app_name'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'day', dateRange: january }],
      filters: [us],
    },
  },

  // -------------------------------------------------------------------- dynamicSql
  {
    name: 'dynamicSql: dimension',
    query: {
      measures: ['ga.count'],
      dimensions: ['ga.dyn_label', 'ga.country'],
    },
  },
  {
    name: 'dynamicSql: measure',
    query: {
      measures: ['ga.dyn_revenue'],
      dimensions: ['ga.app_name', 'ga.country'],
    },
  },

  // ------------------------------------------------- BigQuery pre-aggregation layout
  {
    name: 'rollup: clustered_by / partitioned_by in the pre-aggregation description',
    model: 'rollup',
    query: {
      measures: ['ga.count'],
      dimensions: ['ga.country'],
      timeDimensions: [{ dimension: 'ga.cohort_date', granularity: 'month', dateRange: january }],
    },
  },
];

/** BaseQuery static helpers that rewrite segment SQL for correlated sub-queries */
const sqlTrees = [
  { name: 'sqlTree: single condition', input: `\${ga.country} = 'US'` },
  { name: 'sqlTree: and / or with parentheses', input: `(\${ga.country} = 'US' OR \${ga.country} = 'CA') AND \${ga.app_name} IN ('A', 'B')` },
  { name: 'sqlTree: AND inside a string literal and a function call', input: `\${ga.media_source} = 'a AND b' AND coalesce(\${ga.app_name}, 'x OR y') = 'z'` },
  { name: 'sqlTree: segment definition object', input: { expr: { sql: `\${ga.country} = 'US' AND \${ga.retention_by_day} <= 7`, cubeParams: ['ga'] } } },
  { name: 'sqlTree: JSON string definition', input: JSON.stringify({ sql: `\${ga.country} = 'US' OR \${ga.app_name} = 'A'` }) },
  { name: 'sqlTree: empty input is refused', input: '   ' },
  { name: 'sqlTree: unbalanced parentheses are refused', input: `(\${ga.country} = 'US'` },
];

module.exports = { models, queries, sqlTrees, PRE_AGGREGATIONS };
