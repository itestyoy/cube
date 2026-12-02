import { PostgresLogTransport } from '../../src/core/PostgresLogTransport';

// Rows are inspected in the buffers: no flush happens within a test (the flush timer is
// unref'd and the batch threshold is not reached), so no database is needed.
const builds = (transport: PostgresLogTransport) => (transport as any).buildBuffer as any[];
const queries = (transport: PostgresLogTransport) => (transport as any).queryBuffer as any[];
const create = () => new PostgresLogTransport('postgres://unused', 'telemetry', 0);

describe('PostgresLogTransport', () => {
  describe('query log', () => {
    test('records a REST load with the pre-aggregations it used and its sub-query facts', () => {
      const transport = create();
      const query = { measures: ['orders.count'], dimensions: ['orders.status'] };
      transport.record('Load Request Success', {
        requestId: 'r1-span-1',
        apiType: 'rest',
        duration: 120,
        queries: 1,
        queriesWithPreAggregations: 1,
        usedPreAggregations: { 'pa.orders_main': { targetTableName: 'pa.orders_main_x' } },
        external: false,
        query,
        subqueries: [{ member: '__main__', preAgg: 'pa.orders_main' }, { member: 'spend', preAgg: null }],
      });

      expect(queries(transport)).toHaveLength(1);
      expect(queries(transport)[0]).toMatchObject({
        requestId: 'r1-span-1',
        apiType: 'rest',
        durationMs: 120,
        queries: 1,
        queriesWithPreAggregations: 1,
        usedPreAggregations: { 'pa.orders_main': { targetTableName: 'pa.orders_main_x' } },
        external: false,
        status: 'success',
        error: null,
        query,
        subqueries: [{ member: '__main__', preAgg: 'pa.orders_main' }, { member: 'spend', preAgg: null }],
      });
    });

    test('takes SQL API loads from "SQL API Load Success" only', () => {
      const transport = create();
      // emitted by the Rust layer for every statement, without pre-aggregation facts
      transport.record('Load Request Success', { requestId: 's1', apiType: 'sql', duration: 5 });
      expect(queries(transport)).toEqual([]);

      transport.record('SQL API Load Success', {
        requestId: 's1',
        apiType: 'sql',
        duration: 40,
        sql: 'SELECT 1',
        generatedSql: ['SELECT 1 FROM t'],
        query: { measures: ['orders.count'] },
      });
      expect(queries(transport)).toHaveLength(1);
      expect(queries(transport)[0]).toMatchObject({ apiType: 'sql', sql: 'SELECT 1', generatedSql: ['SELECT 1 FROM t'], status: 'success' });
    });

    test('groups queries that differ only in filter values under one shape hash', () => {
      const transport = create();
      const shape = (values: string[]) => ({
        measures: ['orders.count'],
        dimensions: ['orders.status'],
        filters: [{ member: 'orders.country', operator: 'equals', values }],
      });
      transport.record('Load Request Success', { requestId: 'a', apiType: 'rest', query: shape(['US']) });
      transport.record('Load Request Success', { requestId: 'b', apiType: 'rest', query: shape(['CA', 'MX']) });
      transport.record('Load Request Success', { requestId: 'c', apiType: 'rest', query: { ...shape(['US']), dimensions: [] } });

      const [a, b, c] = queries(transport);
      expect(a.queryHash).toBeTruthy();
      expect(b.queryHash).toBe(a.queryHash);
      expect(c.queryHash).not.toBe(a.queryHash);
    });

    test('records failed queries with the error text', () => {
      const transport = create();
      transport.record('User Error', { requestId: 'e1', apiType: 'rest', error: 'Filter requires dimension', query: { measures: ['orders.count'] } });
      transport.record('Orchestrator error', { requestId: 'e2', error: new Error('boom') });
      transport.record('Internal Server Error', { requestId: 'e3' });

      expect(queries(transport).map((r) => [r.requestId, r.status, r.error])).toEqual([
        ['e1', 'error', 'Filter requires dimension'],
        ['e2', 'error', 'Error: boom'],
        ['e3', 'error', 'Internal Server Error'],
      ]);
    });

    test('ignores events it does not track', () => {
      const transport = create();
      transport.record('Query started', { requestId: 'x' });
      transport.record('Continue wait', { requestId: 'x' });
      expect(queries(transport)).toEqual([]);
      expect(builds(transport)).toEqual([]);
    });
  });

  describe('pre-aggregation build log', () => {
    test('pairs a build start with its completion by request id', () => {
      const transport = create();
      transport.record('Executing Load Pre Aggregation SQL', {
        requestId: 'b1',
        targetTableName: 'pa.orders_by_status_abc_def',
        preAggregation: { preAggregationId: 'orders.by_status', tableName: 'pa.orders_by_status' },
        buildRangeEnd: '2026-01-31T23:59:59.999',
      });
      transport.record('Performing query completed', { requestId: 'b1', duration: 42 });

      expect(builds(transport).map((r) => [r.status, r.requestId, r.targetTable, r.preAggregation, r.buildRangeEnd, r.durationMs])).toEqual([
        ['started', 'b1', 'pa.orders_by_status_abc_def', 'orders.by_status', '2026-01-31T23:59:59.999', null],
        ['completed', 'b1', 'pa.orders_by_status_abc_def', 'orders.by_status', '2026-01-31T23:59:59.999', 42],
      ]);
    });

    test('falls back to the table name of the pre-aggregation description', () => {
      const transport = create();
      transport.record('Executing Load Pre Aggregation SQL', {
        requestId: 'b2',
        targetTableName: 'pa.t_abc',
        preAggregation: { tableName: 'pa.t' },
      });
      expect(builds(transport)[0].preAggregation).toBe('pa.t');
    });

    test('ignores completions of queries that are not builds', () => {
      const transport = create();
      transport.record('Performing query completed', { requestId: 'other', duration: 1 });
      expect(builds(transport)).toEqual([]);
    });

    test('a completion is recorded once', () => {
      const transport = create();
      transport.record('Executing Load Pre Aggregation SQL', { requestId: 'b3', targetTableName: 'pa.t' });
      transport.record('Performing query completed', { requestId: 'b3', duration: 7 });
      transport.record('Performing query completed', { requestId: 'b3', duration: 9 });
      expect(builds(transport).map((r) => [r.status, r.durationMs])).toEqual([['started', null], ['completed', 7]]);
    });
  });

  test('never throws into the query path', () => {
    const transport = create();
    expect(() => transport.record('Load Request Success', null as any)).not.toThrow();
    expect(() => transport.record('Executing Load Pre Aggregation SQL', undefined as any)).not.toThrow();
  });
});
