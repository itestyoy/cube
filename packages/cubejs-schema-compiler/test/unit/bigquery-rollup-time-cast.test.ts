import { BigqueryQuery } from '../../src/adapter/BigqueryQuery';
import { prepareJsCompiler } from './PrepareCompiler';

describe('BigQuery time casts when reading a rollup (classic planner)', () => {
  const compilers = prepareJsCompiler(`
    cube('orders', {
      sql: 'SELECT * FROM orders',
      measures: { amount: { sql: 'amount', type: 'sum' } },
      dimensions: {
        id: { sql: 'id', type: 'number', primaryKey: true },
        status: { sql: 'status', type: 'string' },
        created_at: { sql: 'created_at', type: 'time' },
      },
      preAggregations: {
        daily: {
          measures: [CUBE.amount],
          dimensions: [CUBE.status],
          timeDimension: CUBE.created_at,
          granularity: 'day',
          external: false,
        },
      },
    });
  `);

  const query = (dimensions: string[]) => new BigqueryQuery(compilers, {
    measures: ['orders.amount'],
    dimensions,
    timeDimensions: [{ dimension: 'orders.created_at', granularity: 'day', dateRange: ['2026-01-01', '2026-01-31'] }],
    timezone: 'UTC',
    preAggregationsSchema: 'pa',
    useNativeSqlPlanner: false,
  });

  it('compares the rollup TIMESTAMP column with TIMESTAMP values', async () => {
    await compilers.compiler.compile();
    const [sql] = query(['orders.status']).buildSqlAndParams();
    expect(sql).toContain('pa.orders_daily');
    expect(sql).toMatch(/`orders__created_at_day` >= TIMESTAMP\(\?\)/);
    expect(sql).not.toContain('DATETIME(TIMESTAMP(?))');
  });

  it('leaves a query not served by the rollup as it was', async () => {
    await compilers.compiler.compile();
    const [sql] = query(['orders.id']).buildSqlAndParams();
    expect(sql).not.toContain('pa.orders_daily');
    expect(sql).toContain('WHERE (`orders`.created_at >= TIMESTAMP(?) AND `orders`.created_at <= TIMESTAMP(?))');
  });
});
