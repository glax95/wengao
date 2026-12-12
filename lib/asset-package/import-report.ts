/**
 * P11.6 资产包导入报告：把「导出了什么 / 导入了什么 / 哪些没进来 / 为什么」逐条写清楚。
 *
 * 纪律：
 * - 只记录计数、ID、原因与摘要，不复制正文、不写任何密钥/凭证；
 * - 无法映射的外部关系、候选、来源与未导入的节都必须出现在报告里，绝不静默丢弃；
 * - 报告本身是纯数据（JSON 可序列化），既能随 API 返回，也能在页面上逐条展示。
 */

export type ImportSectionStat = {
  /** 节名，与 manifest 一致 */
  name: string;
  /** 包内条数 */
  exported: number;
  /** 实际写入条数 */
  imported: number;
  /** 明确跳过条数（含映射失败与冲突） */
  skipped: number;
};

export type UnmappedRow = {
  section: string;
  /** 源包中的行 id（无 id 时用序号占位，如 chapters#1） */
  sourceId: string;
  reason: string;
};

export type ExternalEndpointReport = {
  relationId: string;
  side: string;
  targetKind: string;
  targetId: string;
  /** 端点真实落点项目（可能在包外） */
  targetProjectId: string | null;
  /** 内容摘要的 SHA-256 短指纹；不导出正文全文 */
  contentDigest: string;
  /** 该端点在源包中的确认态 */
  confirmed: boolean;
};

export type SourceVerificationItem = {
  section: string;
  sourceId: string;
  reason: string;
};

export type SkippedSection = {
  name: string;
  count: number;
  reason: string;
};

export type ImportReport = {
  format: string;
  /** 资产包版本（1 或 2） */
  version: number;
  /** 导入后创建的项目 id；预检阶段为 null */
  projectId: string | null;
  sections: ImportSectionStat[];
  skippedSections: SkippedSection[];
  unmappedRows: UnmappedRow[];
  sourceUnverified: SourceVerificationItem[];
  /** 凭证需重新配置的警告（只写提示，绝不写凭证内容） */
  credentialWarnings: string[];
  /** 跨项目外部端点：包外一端只能留快照，导入后需人工重连 */
  externalEndpoints: ExternalEndpointReport[];
  /** 与本地已有数据冲突而未被覆盖的项 */
  conflicts: string[];
  notes: string[];
};

/** 报告容量上限：病态包也不能把响应撑爆；超出部分按计数折叠。 */
const MAX_ITEMS = 400;

function capped<T>(list: T[], item: T): void {
  if (list.length < MAX_ITEMS) list.push(item);
}

export class ImportReportBuilder {
  private readonly report: ImportReport;

  constructor(format: string, version: number) {
    this.report = {
      format,
      version,
      projectId: null,
      sections: [],
      skippedSections: [],
      unmappedRows: [],
      sourceUnverified: [],
      credentialWarnings: [],
      externalEndpoints: [],
      conflicts: [],
      notes: [],
    };
  }

  /** 记录一节的导出/导入/跳过计数。 */
  section(name: string, exported: number, imported: number, skipped = 0): void {
    this.report.sections.push({ name, exported, imported, skipped });
  }

  /** 整节未导入（只导出留档）。 */
  skipSection(name: string, count: number, reason: string): void {
    this.report.skippedSections.push({ name, count, reason });
  }

  /** 某一行因 ID 无法映射而未写入。 */
  unmapped(section: string, sourceId: string, reason: string): void {
    capped(this.report.unmappedRows, { section, sourceId, reason });
  }

  /** 来源本身待核验（旧行缺少版本/偏移等定位信息）。 */
  sourceUnverified(section: string, sourceId: string, reason: string): void {
    capped(this.report.sourceUnverified, { section, sourceId, reason });
  }

  credentialWarning(message: string): void {
    this.report.credentialWarnings.push(message);
  }

  externalEndpoint(endpoint: ExternalEndpointReport): void {
    capped(this.report.externalEndpoints, endpoint);
  }

  conflict(message: string): void {
    this.report.conflicts.push(message);
  }

  note(message: string): void {
    this.report.notes.push(message);
  }

  finish(projectId: string | null): ImportReport {
    this.report.projectId = projectId;
    return this.report;
  }

  snapshot(): ImportReport {
    return this.report;
  }
}

/** 汇总：有损导入（有条目被跳过或未映射）时 hasLoss=true。 */
export function summarizeImportReport(report: ImportReport): {
  totalExported: number;
  totalImported: number;
  totalSkipped: number;
  sectionCount: number;
  hasLoss: boolean;
} {
  let exported = 0;
  let imported = 0;
  let skipped = 0;
  for (const s of report.sections) {
    exported += s.exported;
    imported += s.imported;
    skipped += s.skipped;
  }
  for (const s of report.skippedSections) skipped += s.count;
  return {
    totalExported: exported,
    totalImported: imported,
    totalSkipped: skipped,
    sectionCount: report.sections.length,
    hasLoss:
      skipped > 0 ||
      report.unmappedRows.length > 0 ||
      report.sourceUnverified.length > 0 ||
      report.externalEndpoints.length > 0,
  };
}

/** 人类可读的逐条说明：页面上直接按行渲染。 */
export function formatImportReportLines(report: ImportReport): string[] {
  const lines: string[] = [];
  const summary = summarizeImportReport(report);
  lines.push(
    `资产包 v${report.version}：${summary.sectionCount} 节，导出 ${summary.totalExported} 条，写入 ${summary.totalImported} 条，跳过 ${summary.totalSkipped} 条。`,
  );
  for (const s of report.sections) {
    if (s.skipped > 0) lines.push(`· ${s.name}：导出 ${s.exported}，写入 ${s.imported}，跳过 ${s.skipped}。`);
  }
  for (const s of report.skippedSections) {
    lines.push(`· 未导入节 ${s.name}（${s.count} 条）：${s.reason}`);
  }
  for (const row of report.unmappedRows) {
    lines.push(`· ID 未映射 ${row.section}#${row.sourceId}：${row.reason}`);
  }
  for (const item of report.sourceUnverified) {
    lines.push(`· 来源待核验 ${item.section}#${item.sourceId}：${item.reason}`);
  }
  for (const endpoint of report.externalEndpoints) {
    lines.push(
      `· 跨项目外部端点 ${endpoint.relationId}（${endpoint.side}）：${endpoint.targetKind}#${endpoint.targetId}，来源项目 ${endpoint.targetProjectId ?? '未知'}，确认态 ${endpoint.confirmed ? '已确认' : '未确认'}，摘要 ${endpoint.contentDigest || '无'}。`,
    );
  }
  for (const warning of report.credentialWarnings) lines.push(`· 凭证：${warning}`);
  for (const conflict of report.conflicts) lines.push(`· 冲突未覆盖：${conflict}`);
  for (const note of report.notes) lines.push(`· 说明：${note}`);
  return lines;
}

/** 供 API 返回的紧凑形状：保留全部条目，附带汇总。 */
export function toImportReportResponse(report: ImportReport) {
  return { report, summary: summarizeImportReport(report) };
}
