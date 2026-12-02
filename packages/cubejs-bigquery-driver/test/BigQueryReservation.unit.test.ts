import { PassThrough } from 'stream';
import { getEnv } from '@cubejs-backend/shared';
import { BigQueryDriver } from '../src';

class BigQueryDriverOpen extends BigQueryDriver {
  public override runQueryJob<T>(bigQueryQuery: any, options: any, withResults = true): Promise<T> {
    return super.runQueryJob(bigQueryQuery, options, withResults);
  }
}

const createDriver = (reservation: string | undefined) => {
  const driver = Object.create(BigQueryDriverOpen.prototype) as BigQueryDriverOpen;
  const createQueryJob = jest.fn().mockResolvedValue([{}]);
  const createQueryStream = jest.fn().mockResolvedValue(new PassThrough({ objectMode: true }));
  Object.assign(driver, {
    reservation,
    bigquery: { createQueryJob, createQueryStream },
    waitForJobResult: jest.fn().mockResolvedValue([[]]),
  });
  return { driver, createQueryJob, createQueryStream };
};

const RESERVATION = 'projects/p/locations/US/reservations/r';

describe('BigQueryDriver reservation', () => {
  test('is set on query jobs together with the request labels', async () => {
    const { driver, createQueryJob } = createDriver(RESERVATION);
    await driver.runQueryJob({ query: 'SELECT 1' }, { requestId: 'abc-span-1' });
    expect(createQueryJob).toHaveBeenCalledWith(expect.objectContaining({
      query: 'SELECT 1',
      reservation: RESERVATION,
      labels: { cube_request_id: 'abc' },
    }));
  });

  test('keeps a reservation the job already carries', async () => {
    const { driver, createQueryJob } = createDriver(RESERVATION);
    await driver.runQueryJob({ query: 'SELECT 1', reservation: 'own' }, {});
    expect(createQueryJob.mock.calls[0][0].reservation).toBe('own');
  });

  test('is set on the stream query', async () => {
    const { driver, createQueryStream } = createDriver(RESERVATION);
    await driver.stream('SELECT 1', [], { highWaterMark: 1 });
    expect(createQueryStream.mock.calls[0][0].reservation).toBe(RESERVATION);
  });

  test('is absent when not configured', async () => {
    const { driver, createQueryJob, createQueryStream } = createDriver(undefined);
    await driver.runQueryJob({ query: 'SELECT 1' }, {});
    await driver.stream('SELECT 1', [], { highWaterMark: 1 });
    expect(createQueryJob.mock.calls[0][0]).not.toHaveProperty('reservation');
    expect(createQueryStream.mock.calls[0][0]).not.toHaveProperty('reservation');
  });

  test('pre-aggregation builds read their own prefixed variable', () => {
    process.env.CUBEJS_DB_BQ_RESERVATION = 'queries';
    process.env.CUBEJS_PRE_AGGREGATIONS_DB_BQ_RESERVATION = 'builds';
    try {
      expect(getEnv('bigqueryReservation', { dataSource: 'default', preAggregations: false })).toBe('queries');
      expect(getEnv('bigqueryReservation', { dataSource: 'default', preAggregations: true })).toBe('builds');
    } finally {
      delete process.env.CUBEJS_DB_BQ_RESERVATION;
      delete process.env.CUBEJS_PRE_AGGREGATIONS_DB_BQ_RESERVATION;
    }
  });
});
