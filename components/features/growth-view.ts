/** P3 写作 DNA 与作品增长中心的共享前端视图类型。 */

export type DnaProfileView = {
  dimensions: Record<string, number>;
  evidence: Record<string, string>;
  updatedAt: string;
};

export type WorkView = {
  id: string;
  projectId: string;
  title: string;
  summary: string;
  hasRetrospective: boolean;
  metricCount: number;
  experimentCount: number;
  createdAt: string;
};

export type MetricView = {
  id: string;
  platform: string;
  metric: string;
  value: string;
  source: string;
  capturedAt: string;
};

export type ExperimentView = {
  id: string;
  hypothesis: string;
  variable: string;
  result: string;
  status: string;
  createdAt: string;
};

export type WorkDetail = {
  work: {
    id: string;
    projectId: string;
    title: string;
    summary: string;
    retrospective: string;
    createdAt: string;
  };
  metrics: MetricView[];
  experiments: ExperimentView[];
};

export const DNA_DIM_ORDER = ['语言习惯', '表达方式', '文章结构', '思想特点', '个人特色'] as const;
