/** 兼容入口：纵断面实现已按功能拆到 `./profile/`。
 *  ground / fill / elevated / tunnel / corridor / finalize / index
 */
export { buildProfile, buildAll, kindOf } from './profile/index';
export type { Kind3, ProfileTok, BuildAllStats } from './profile/index';
