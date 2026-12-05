import type { V2 } from './geom';

export type Box = [number, number, number, number];

export const inBoxPad = (p: V2, b: Box, pad = 0): boolean =>
  p[0] >= b[0] - pad && p[0] <= b[2] + pad && p[1] >= b[1] - pad && p[1] <= b[3] + pad;

