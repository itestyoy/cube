import { useEffect, useState } from 'react';
import { Link, useHistory, useParams } from 'react-router-dom';
import { Descriptions, Empty, PageHeader, Spin, Tabs, Tag } from 'antd';

import { CodeBlock, cacheTag, coverageOf, fmtMs, fmtTs, getJson, MemberTag } from '../monitoring/common';

const { TabPane } = Tabs;

export function QueryDetailPage() {
  const { id } = useParams<{ id: string }>();
  const history = useHistory();
  const [loading, setLoading] = useState(true);
  const [row, setRow] = useState<any | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    getJson(`playground/pre-agg-monitor/query?id=${encodeURIComponent(id)}`)
      .then((r) => {
        if (active) setRow(r.row || null);
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [id]);

  const usedKeys = row && row.used_pre_aggregations ? Object.keys(row.used_pre_aggregations) : [];
  const cov = coverageOf(row);
  const subqueries: any[] = row && Array.isArray(row.subqueries) ? row.subqueries : [];

  return (
    <div style={{ padding: '16px 24px' }}>
      <PageHeader
        onBack={() => history.push('/query-history')}
        title="Request"
        subTitle={row ? row.request_id : id}
        tags={row ? (cacheTag(row) ?? undefined) : undefined}
      />

      {loading ? (
        <div style={{ textAlign: 'center', padding: 48 }}>
          <Spin />
        </div>
      ) : !row ? (
        <Empty description="Query not found (telemetry may be disabled or the row has been purged by retention)." />
      ) : (
        <>
            <Descriptions bordered size="small" column={4} style={{ marginBottom: 24 }}>
              <Descriptions.Item label="Duration">{fmtMs(row.duration_ms)}</Descriptions.Item>
              <Descriptions.Item label="Type">Query</Descriptions.Item>
              <Descriptions.Item label="Client">{(row.api_type || '—').toUpperCase()}</Descriptions.Item>
              <Descriptions.Item label="Cache">{cacheTag(row)}</Descriptions.Item>
              <Descriptions.Item label="Pre-agg coverage">
                {cov ? `${cov.accelerated}/${cov.constituents} subqueries${cov.partial ? ' (partial)' : ''}` : '—'}
              </Descriptions.Item>
              <Descriptions.Item label="Time">{fmtTs(row.ts)}</Descriptions.Item>
              <Descriptions.Item label="Status">{row.status}</Descriptions.Item>
              <Descriptions.Item label="DB type" span={2}>
                {row.db_type ? JSON.stringify(row.db_type) : '—'}
              </Descriptions.Item>
            </Descriptions>

            <Tabs defaultActiveKey="query">
              <TabPane tab="Query" key="query">
                {row.query ? <CodeBlock code={JSON.stringify(row.query, null, 2)} language="json" /> : '—'}
              </TabPane>

              <TabPane tab="SQL" key="sql">
                {row.sql && (
                  <>
                    <p><b>Inbound SQL</b> (from the client):</p>
                    <CodeBlock code={row.sql} language="sql" />
                  </>
                )}
                {Array.isArray(row.generated_sql) && row.generated_sql.length > 0 && (
                  <>
                    <p style={{ marginTop: 16 }}><b>Generated SQL</b> (sent to the data source):</p>
                    {row.generated_sql.map((s: string, i: number) => (
                      <CodeBlock key={i} code={s} language="sql" style={{ marginBottom: 8 }} />
                    ))}
                  </>
                )}
                {!row.sql && !(row.generated_sql && row.generated_sql.length) && <Empty description="No SQL captured" />}
              </TabPane>

              <TabPane tab="Pre-Aggregation" key="preaggs">
                {cov && cov.partial && (
                  <p style={{ color: '#d46b08' }}>
                    <b>Partially accelerated:</b> {cov.accelerated} of {cov.constituents} constituent subqueries used a
                    pre-aggregation; the rest scanned the raw source.
                  </p>
                )}
                {subqueries.length > 0 && (
                  <div style={{ marginBottom: 16 }}>
                    <p style={{ marginBottom: 8 }}><b>Constituent subqueries</b> (main + correlated):</p>
                    {subqueries.map((s: any, i: number) => (
                      <div key={i} style={{ marginBottom: 4 }}>
                        <MemberTag member={s.member === '__main__' ? 'main query' : s.member} color={s.preAgg ? 'green' : 'red'} />
                        {s.preAgg
                          ? <Link to={`/pre-agg-monitor/${encodeURIComponent(s.preAgg)}`}>{s.preAgg}</Link>
                          : <span style={{ color: '#c0392b' }}>raw source</span>}
                      </div>
                    ))}
                  </div>
                )}
                {usedKeys.length ? (
                  <div>
                    <p>Pre-aggregations used by this request:</p>
                    {usedKeys.map((k) => (
                      <div key={k} style={{ marginBottom: 8 }}>
                        <Link to={`/pre-agg-monitor/${encodeURIComponent(k)}`}>{k}</Link>
                      </div>
                    ))}
                    <div style={{ marginTop: 12 }}>
                      <CodeBlock code={JSON.stringify(row.used_pre_aggregations, null, 2)} language="json" />
                    </div>
                  </div>
                ) : (
                  <Empty description="Not accelerated — served from the data source." />
                )}
              </TabPane>

              {row.status === 'error' && (
                <TabPane tab={<span><Tag color="red">!</Tag>Error</span>} key="error">
                  <pre style={{ whiteSpace: 'pre-wrap', color: '#c0392b' }}>{row.error || '—'}</pre>
                </TabPane>
              )}

              <TabPane tab="Security Context" key="security">
                {row.security_context ? (
                  <CodeBlock code={JSON.stringify(row.security_context, null, 2)} language="json" />
                ) : (
                  '—'
                )}
              </TabPane>
            </Tabs>
          </>
        )}
    </div>
  );
}
