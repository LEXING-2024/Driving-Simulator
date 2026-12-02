/**
 * 经纬度 → 世界坐标（米）的唯一源码实现。
 *
 * 构建脚本（tools/build-map.mjs、tools/fetch-dem.mjs）是 .mjs，无法直接 import 这里，
 * 仍各自保留一份常数；改投影时必须同时改那两处与本文件，否则路网和 DEM 会静默错位。
 */
export const ORIGIN_LON = 112.5;
export const ORIGIN_LAT = 23.05;
export const M_LON = 111320 * Math.cos((ORIGIN_LAT * Math.PI) / 180);
export const M_LAT = 110540;

export function projectLonLat(lon: number, lat: number): [number, number] {
  return [(lon - ORIGIN_LON) * M_LON, -(lat - ORIGIN_LAT) * M_LAT];
}
