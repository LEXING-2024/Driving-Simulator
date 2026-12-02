/**
 * 跨江大桥的真实技术参数。
 *
 * 净空/净宽来自广东省交通运输厅《西江桥梁通航净空尺度》与《广东省内河高等级航道维护尺度（2017）》：
 *   肇庆西江大桥（公路+铁路）净高 11.5m、双向通航孔净宽 110m
 *   肇庆大桥 净高 18m、净宽 110m
 *   阅江大桥 净高 18m、净宽 290m
 *   金马大桥 净高 22m、净宽 210m
 *   南广铁路西江大桥 净高 22m、净宽 400m
 *
 * 桥型/主跨/塔高来自公开资料：
 *   阅江大桥：双塔单索面斜拉桥，主跨 320m，塔高 83.8m，桥宽 33.5m（2017 年通车）
 */
export type BridgeKind = 'cable' | 'truss' | 'girder';

export interface BridgeSpec {
  re: RegExp;
  kind: BridgeKind;
  /** 通航净高（设计最高通航水位至梁底） */
  clear: number;
  /** 主跨（米） */
  mainSpan: number;
  /** 塔高（米，从桥面算） */
  towerH?: number;
  /** 塔数 */
  towers?: number;
}

export const BRIDGE_SPECS: BridgeSpec[] = [
  { re: /^阅江大桥$/, kind: 'cable', clear: 18, mainSpan: 320, towerH: 83.8, towers: 2 },
  { re: /^肇庆西江大桥$|^西江大桥$/, kind: 'truss', clear: 11.5, mainSpan: 110 },
  { re: /^肇庆大桥$/, kind: 'girder', clear: 18, mainSpan: 110 },
  { re: /^金马大桥$/, kind: 'cable', clear: 22, mainSpan: 210, towerH: 90, towers: 2 },
  { re: /^江肇.*西江特大桥$/, kind: 'cable', clear: 18, mainSpan: 320, towerH: 100, towers: 3 },
  { re: /^南广铁路西江大桥$/, kind: 'girder', clear: 22, mainSpan: 400 },
];

export function specFor(name?: string): BridgeSpec | undefined {
  return name ? BRIDGE_SPECS.find((s) => s.re.test(name)) : undefined;
}
