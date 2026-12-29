/* ⚑ 通報の理由と上限（画面とサーバで共通。lib/reports.ts）。 */
export const REPORT_REASONS = {
  harassment: "嫌がらせ・誹謗中傷",
  spam: "迷惑な宣伝・詐欺",
  inappropriate: "不適切な写真や内容",
  other: "その他",
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;
export const REPORT_DETAIL_MAX = 500;
