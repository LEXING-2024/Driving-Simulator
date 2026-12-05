import { Vehicle } from '../vehicle/Vehicle';
import { Rules, Violation } from '../sim/Rules';
import { MapRenderer } from './Minimap';
import type { MapTheme } from './Minimap';
import { RULES_DETAIL, RULES_SIMPLE } from './RulesContent';

export interface Settings {
  quality: 'low' | 'medium' | 'high';
  shadows: boolean;
  rain: boolean;
  time: 'dusk' | 'day' | 'night';
  volume: number;
  steer: number;
  mapRotate: boolean;
  mapTheme: MapTheme;
  altitude: boolean;
  /** 夜雨光效：bloom + 湿地面灯光反射 + 灯头光晕。默认关闭，保持原画面。 */
  nightFx: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  quality: 'medium',
  shadows: true,
  rain: false,
  time: 'day',
  volume: 55,
  steer: 100,
  mapRotate: true,
  mapTheme: 'dark',
  altitude: true,
  nightFx: false,
};

const STORE_KEY = 'realdrive.settings.v1';

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const merged = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } as Settings;
    // 兼容旧存档：早期版本把“转向灵敏度”存成 1，实际按 1% 生效，读档时迁移到 100。
    const steer = Number(merged.steer);
    merged.steer = !Number.isFinite(steer) || steer < 40 ? 100 : steer;
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export interface UIActions {
  start: () => void;
  resume: () => void;
  pause: (paused: boolean) => void;
  exit: () => void;
  settings: (s: Settings) => void;
  mapOpen: () => void;
  mapClose: () => void;
  pickSpawn: (x: number, z: number) => boolean;
  randomSpawn: () => void;
}

export class UI {
  private vehicle!: Vehicle;
  private rules!: Rules;
  private map: MapRenderer;
  actions!: UIActions;
  settings: Settings = loadSettings();
  inGame = false;
  paused = false;
  private rulesMode: 'simple' | 'detail' = 'simple';
  private rulesReturn: 'menu' | 'pause' = 'menu';
  private mapReturn: 'menu' | 'pause' = 'menu';
  private toastTimer = 0;
  private centerTimer = 0;
  private lastHud = 0;
  private lastMap = 0;
  private starEls: HTMLElement[] = [];
  private lastClock = '';
  private lastLimit = -1;
  private lastWanted = -1;
  private lastFps = -1;
  private hudEls: Record<string, HTMLElement> = {};

  constructor(map: MapRenderer) {
    this.map = map;
    if (this.settings.mapTheme !== 'dark' && this.settings.mapTheme !== 'light') this.settings.mapTheme = 'dark';
    this.map.setTheme(this.settings.mapTheme);
    this.cacheHudEls();
    this.buildStars();
    this.bind();
    this.applySettingsForm();
    this.applyAltitude();
    this.syncMapThemeUI();
    this.syncWorldStats();
    this.updateMenuClock();
    setInterval(() => this.updateMenuClock(), 15000);
    let resizeTimer = 0;
    window.addEventListener('resize', () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (!this.$('pause')?.classList.contains('hidden') && this.vehicle) {
          this.map.drawPause(this.$('pause-map') as HTMLCanvasElement, this.vehicle, false);
        }
        if (!this.$('bigmap')?.classList.contains('hidden') && this.vehicle) {
          this.map.drawBig(this.$('bigmap-canvas') as HTMLCanvasElement, this.vehicle, false);
        }
      }, 120);
    });
  }

  attach(vehicle: Vehicle, rules: Rules) {
    this.vehicle = vehicle;
    this.rules = rules;
  }

  private $(id: string) {
    return document.getElementById(id)!;
  }

  /** HUD 帧内高频更新：元素引用缓存一次，避免每 60ms 重复 getElementById。 */
  private cacheHudEls() {
    for (const id of [
      'hud-speed',
      'hud-gear',
      'hud-gear-num',
      'hud-mode',
      'rpm-bar',
      'hud-points',
      'hud-fine',
      'hud-road',
      'hud-district',
      'hud-speedlimit',
      'hud-abs',
      'hud-alt',
      'hud-fps',
      'fps-readout',
      'minimap',
    ]) {
      const el = this.$(id);
      if (el) this.hudEls[id] = el;
    }
  }

  /** 只有文本真的变化才写 DOM；HUD 大多数字段每帧都是同一个值。 */
  private setHudText(id: string, value: string) {
    const el = this.hudEls[id];
    if (el && el.textContent !== value) el.textContent = value;
  }

  private buildStars() {
    const wrap = this.$('stars');
    for (let i = 0; i < 5; i++) {
      const el = document.createElement('i');
      wrap.appendChild(el);
      this.starEls.push(el);
    }
  }

  private bind() {
    this.$('btn-start').addEventListener('click', () => this.start());
    this.$('btn-rules').addEventListener('click', () => this.openRules(this.rulesMode));
    this.$('btn-settings').addEventListener('click', () => this.openSettings());
    this.$('btn-about').addEventListener('click', () => this.show('about'));
    this.$('btn-map').addEventListener('click', () => this.openBigMap('menu'));
    this.$('btn-spawn-map').addEventListener('click', () => this.openSpawnMap());
    this.$('btn-spawn-random').addEventListener('click', () => this.actions.randomSpawn());
    this.$('btn-resume').addEventListener('click', () => this.resume());
    this.$('btn-pause-map').addEventListener('click', () => this.openBigMap('pause'));
    this.$('map-zoom-in').addEventListener('click', () => this.map.zoomBy(1.5));
    this.$('map-zoom-out').addEventListener('click', () => this.map.zoomBy(1 / 1.5));
    this.$('pause-zoom-in').addEventListener('click', () => this.map.zoomPauseBy(1.5));
    this.$('pause-zoom-out').addEventListener('click', () => this.map.zoomPauseBy(1 / 1.5));
    this.$('pause-reset').addEventListener('click', () => {
      this.map.resetPauseView();
      if (this.vehicle) this.map.drawPause(this.$('pause-map') as HTMLCanvasElement, this.vehicle, true);
    });
    this.$('pause-theme').addEventListener('click', () => this.toggleMapTheme());
    this.$('map-theme').addEventListener('click', () => this.toggleMapTheme());
    this.$('map-reset').addEventListener('click', () => {
      this.map.resetView();
      if (this.vehicle) this.map.drawBig(this.$('bigmap-canvas') as HTMLCanvasElement, this.vehicle, true);
    });
    this.$('btn-pause-rules').addEventListener('click', () => {
      this.hide('pause');
      this.openRules(this.rulesMode, 'pause');
    });
    this.$('btn-pause-settings').addEventListener('click', () => {
      this.hide('pause');
      this.openSettings('pause');
    });
    this.$('btn-exit').addEventListener('click', () => this.exitToMenu());

    document.querySelectorAll('[data-close]').forEach((el) => {
      el.addEventListener('click', () => {
        const target = (el as HTMLElement).dataset.close!;
        this.closePanel(target);
      });
    });

    const tabs = this.$('rules-tabs');
    tabs.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.rulesMode = (btn as HTMLElement).dataset.mode as 'simple' | 'detail';
        tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
        this.renderRules();
      });
    });

    const bindSetting = (id: string, key: keyof Settings, kind: 'value' | 'checked' | 'number') => {
      const el = this.$(id) as HTMLInputElement;
      el.addEventListener('change', () => {
        const v = kind === 'checked' ? el.checked : kind === 'number' ? Number(el.value) : el.value;
        (this.settings as any)[key] = v;
        this.saveSettings();
        this.actions.settings(this.settings);
      });
    };
    bindSetting('set-quality', 'quality', 'value');
    bindSetting('set-shadows', 'shadows', 'checked');
    bindSetting('set-rain', 'rain', 'checked');
    bindSetting('set-time', 'time', 'value');
    bindSetting('set-volume', 'volume', 'value');
    bindSetting('set-steer', 'steer', 'number');
    bindSetting('set-maprotate', 'mapRotate', 'checked');
    bindSetting('set-altitude', 'altitude', 'checked');
    bindSetting('set-nightfx', 'nightFx', 'checked');
    this.$('set-altitude').addEventListener('change', () => this.applyAltitude());

    this.$('set-maptheme').addEventListener('change', () => {
      const v = (this.$('set-maptheme') as HTMLSelectElement).value as MapTheme;
      this.settings.mapTheme = v === 'light' ? 'light' : 'dark';
      this.map.setTheme(this.settings.mapTheme);
      this.saveSettings();
      this.syncMapThemeUI();
      this.actions.settings(this.settings);
    });

    this.$('btn-reset-save').addEventListener('click', () => {
      localStorage.removeItem(STORE_KEY);
      this.settings = { ...DEFAULT_SETTINGS };
      this.map.setTheme(this.settings.mapTheme);
      this.applySettingsForm();
      this.syncMapThemeUI();
      this.actions.settings(this.settings);
    });
  }

  private saveSettings() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(this.settings));
    } catch {}
  }

  private applySettingsForm() {
    (this.$('set-quality') as HTMLSelectElement).value = this.settings.quality;
    (this.$('set-shadows') as HTMLInputElement).checked = this.settings.shadows;
    (this.$('set-rain') as HTMLInputElement).checked = this.settings.rain;
    (this.$('set-time') as HTMLSelectElement).value = this.settings.time;
    (this.$('set-volume') as HTMLInputElement).value = String(this.settings.volume);
    (this.$('set-steer') as HTMLInputElement).value = String(this.settings.steer);
    (this.$('set-maprotate') as HTMLInputElement).checked = this.settings.mapRotate;
    (this.$('set-altitude') as HTMLInputElement).checked = this.settings.altitude;
    (this.$('set-nightfx') as HTMLInputElement).checked = this.settings.nightFx;
    (this.$('set-maptheme') as HTMLSelectElement).value = this.settings.mapTheme;
  }

  /** 外部（自动降级/存档迁移）改动 settings 后，把表单同步回真实状态。 */
  syncSettingsForm() {
    this.applySettingsForm();
    this.applyAltitude();
    this.syncMapThemeUI();
  }

  private syncMapThemeUI() {
    const next = this.settings.mapTheme === 'dark' ? '浅色地图' : '深色地图';
    this.$('pause-theme').textContent = next;
    this.$('map-theme').textContent = next;
    (this.$('set-maptheme') as HTMLSelectElement).value = this.settings.mapTheme;
  }

  private toggleMapTheme() {
    this.settings.mapTheme = this.settings.mapTheme === 'dark' ? 'light' : 'dark';
    this.saveSettings();
    this.map.setTheme(this.settings.mapTheme);
    this.syncMapThemeUI();
    this.actions.settings(this.settings);
  }

  /** 海拔读数显隐。设置面板、V 键共用这一处，避免两套状态。 */
  private applyAltitude() {
    const on = this.settings.altitude !== false;
    this.$('hud-alt')?.classList.toggle('hidden', !on);
    this.$('hud-alt-sep')?.classList.toggle('hidden', !on);
    const box = this.$('set-altitude') as HTMLInputElement | null;
    if (box) box.checked = on;
  }

  toggleAltitude() {
    this.settings.altitude = !this.settings.altitude;
    this.saveSettings();
    this.applyAltitude();
    return this.settings.altitude;
  }

  private syncWorldStats() {
    const stats = this.map.geo?.world?.stats;
    if (!stats) return;
    const put = (id: string, value: number) => {
      const el = document.getElementById(id);
      if (el) el.textContent = Math.round(value).toLocaleString('en-US');
    };
    put('stat-km', stats.km);
    put('stat-bridge', stats.bridges);
    put('stat-tunnel', stats.tunnels);
    put('stat-junction', stats.junctions);
  }

  private updateMenuClock() {
    const d = new Date();
    const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (t === this.lastClock) return;
    this.lastClock = t;
    this.$('menu-clock').textContent = t;
    this.$('hud-clock').textContent = t;
  }

  ready() {
    this.hide('loading');
    this.show('menu');
    this.inGame = false;
    this.paused = false;
  }

  start() {
    this.hide('menu');
    this.show('hud');
    this.inGame = true;
    this.paused = false;
    this.actions.start();
  }

  pause() {
    if (!this.inGame || this.paused) return;
    this.paused = true;
    this.show('pause');
    this.syncMapThemeUI();
    if (this.vehicle) {
      this.map.drawPause(this.$('pause-map') as HTMLCanvasElement, this.vehicle, true);
      const name = this.vehicle.token?.n;
      this.$('pause-location').textContent = name || '端州 · 鼎湖 · 高要 · 四会';
    }
    this.actions.pause(true);
  }

  resume() {
    if (!this.inGame) return;
    this.paused = false;
    this.hide('pause');
    this.actions.resume();
  }

  exitToMenu() {
    this.inGame = false;
    this.paused = false;
    this.hide('hud');
    this.hide('pause');
    this.hide('rules');
    this.hide('settings');
    this.hide('bigmap');
    this.show('menu');
    this.actions.exit();
  }

  private show(id: string) {
    this.$(id)?.classList.remove('hidden');
  }

  /** 全屏地图是覆盖式不透明面板：打开期间 3D 可以完全停画，省掉整帧渲染。 */
  get bigMapOpen() {
    return !this.$('bigmap')?.classList.contains('hidden');
  }

  private hide(id: string) {
    this.$(id)?.classList.add('hidden');
  }

  openRules(mode: 'simple' | 'detail', from: 'menu' | 'pause' = this.paused ? 'pause' : 'menu') {
    this.rulesMode = mode;
    this.rulesReturn = from;
    this.renderRules();
    const tabs = this.$('rules-tabs');
    tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.mode === mode));
    if (this.paused) this.hide('pause');
    this.show('rules');
  }

  private renderRules() {
    const isDetail = this.rulesMode === 'detail';
    this.$('rules-title').textContent = '交通规则';
    this.$('rules-body').innerHTML = isDetail ? RULES_DETAIL : RULES_SIMPLE;
    this.$('rules-body').scrollTop = 0;
  }

  openSettings(from: 'menu' | 'pause' = this.paused ? 'pause' : 'menu') {
    this.rulesReturn = from;
    if (this.paused) this.hide('pause');
    this.show('settings');
  }

  openBigMap(from: 'menu' | 'pause' = this.paused ? 'pause' : 'menu') {
    this.mapReturn = from;
    this.map.setPickMode(false);
    if (from === 'pause') this.hide('pause');
    this.show('bigmap');
    this.map.resetView();
    if (this.vehicle) this.map.drawBig(this.$('bigmap-canvas') as HTMLCanvasElement, this.vehicle, true);
    this.$('bigmap-hint').textContent = '矢量地图 · 滚轮缩放 · 拖拽平移 · 双击放大';
    this.syncMapThemeUI();
    this.actions.mapOpen();
  }

  /** 从首页进入地图选出生点：点道路中心线即选中。 */
  private openSpawnMap() {
    this.mapReturn = 'menu';
    this.show('bigmap');
    this.map.resetView();
    if (this.vehicle) this.map.drawBig(this.$('bigmap-canvas') as HTMLCanvasElement, this.vehicle, true);
    this.map.setPickMode(true, (x, z) => {
      if (!this.actions.pickSpawn(x, z)) {
        this.$('bigmap-hint').textContent = '附近没有可行驶道路，请点道路中心线';
        return;
      }
      this.map.setPickMode(false);
      this.closePanel('bigmap');
    });
    this.$('bigmap-hint').textContent = '点击道路中心线选择出生点 · 拖拽平移 · 滚轮缩放';
    this.actions.mapOpen();
  }

  setSpawnName(name: string) {
    this.$('spawn-name').textContent = name;
    this.$('spawn-hint').textContent = `自由漫游 · ${name}`;
  }

  private closePanel(id: string) {
    this.hide(id);
    if (id === 'bigmap') {
      this.map.setPickMode(false);
      this.$('bigmap-hint').textContent = '矢量地图 · 滚轮缩放 · 拖拽平移 · 双击放大';
      this.actions.mapClose();
      if (this.mapReturn === 'pause' && this.inGame) {
        this.show('pause');
        this.paused = true;
        if (this.vehicle) this.map.drawPause(this.$('pause-map') as HTMLCanvasElement, this.vehicle, false);
        this.actions.pause(true);
      }
    }
    if (id === 'rules' || id === 'settings') {
      if (this.rulesReturn === 'pause' && this.inGame) {
        this.show('pause');
        this.paused = true;
        if (this.vehicle) this.map.drawPause(this.$('pause-map') as HTMLCanvasElement, this.vehicle, false);
        this.actions.pause(true);
      }
    }
    if (id === 'about' && !this.inGame) this.show('menu');
  }

  closeAny() {
    for (const id of ['bigmap', 'rules', 'settings', 'about']) {
      const el = this.$(id);
      if (!el.classList.contains('hidden')) {
        this.closePanel(id);
        return true;
      }
    }
    return false;
  }

  toast(v: Violation) {
    const el = this.$('toast');
    el.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'toast-card';
    const b = document.createElement('b');
    b.textContent = v.title;
    const s = document.createElement('span');
    s.textContent = v.detail;
    card.append(b, s);
    el.appendChild(card);
    el.classList.add('show');
    this.toastTimer = 3.4;
    this.flashDamage();
  }

  center(text: string, sub = '', ms = 2.4) {
    const el = this.$('hud-center');
    el.innerHTML = '';
    el.textContent = text;
    if (sub) {
      const s = document.createElement('small');
      s.textContent = sub;
      el.appendChild(s);
    }
    el.style.opacity = '1';
    this.centerTimer = ms;
  }

  flashDamage() {
    const d = this.$('hud-damage');
    d.style.opacity = '1';
    setTimeout(() => (d.style.opacity = '0'), 180);
  }

  setStats(dist: number, top: number, violations: number) {
    this.$('pause-dist').textContent = dist.toFixed(1);
    this.$('pause-top').textContent = String(Math.round(top));
    this.$('pause-violations').textContent = String(violations);
  }

  /** 右上角 FPS：0.5s 窗口均值，整数显示；颜色只做档位提示，不参与任何逻辑。 */
  setFps(fps: number) {
    if (!Number.isFinite(fps)) return;
    const n = Math.max(0, Math.min(999, Math.round(fps)));
    if (n === this.lastFps) return;
    this.lastFps = n;
    const value = this.hudEls['hud-fps'];
    const root = this.hudEls['fps-readout'];
    if (value) value.textContent = String(n);
    if (root) {
      root.dataset.level = n >= 55 ? 'good' : n >= 30 ? 'mid' : 'bad';
      root.setAttribute('aria-label', `帧率 ${n}`);
    }
  }

  update(dt: number) {
    if (!this.inGame || !this.vehicle || !this.rules) return;
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.$('toast').classList.remove('show');
    }
    if (this.centerTimer > 0) {
      this.centerTimer -= dt;
      if (this.centerTimer <= 0) this.$('hud-center').style.opacity = '0';
    }
    this.lastHud += dt;
    this.lastMap += dt;
    if (this.lastHud < 0.06) return;
    this.lastHud = 0;
    const v = this.vehicle;
    const r = this.rules;
    this.setHudText('hud-speed', String(Math.round(v.speedKmh)));
    this.setHudText('hud-gear', v.mode);
    this.setHudText('hud-gear-num', v.gearLabel);
    this.setHudText('hud-mode', v.mode === 'R' ? '倒车' : '自动');
    const rpmBar = this.hudEls['rpm-bar'];
    if (rpmBar) rpmBar.style.transform = `scaleX(${Math.min(1, Math.max(0, v.rpm / 6600)).toFixed(3)})`;
    this.setHudText('hud-points', String(r.points));
    this.setHudText('hud-fine', String(r.fine));
    this.setHudText('hud-road', r.roadName || '城市道路');
    this.setHudText('hud-district', r.district);
    if (r.limit !== this.lastLimit) {
      this.lastLimit = r.limit;
      const limitEl = this.hudEls['hud-speedlimit'];
      if (limitEl) {
        limitEl.textContent = String(r.limit);
        limitEl.dataset.digits = r.limit >= 100 ? '3' : '2';
        limitEl.setAttribute('aria-label', `限速 ${r.limit} 公里每小时`);
      }
    }
    if (r.wanted !== this.lastWanted) {
      this.lastWanted = r.wanted;
      this.starEls.forEach((el, i) => el.classList.toggle('on', i < r.wanted));
    }
    this.setHudText('hud-abs', v.brake > 0.85 && v.speedKmh > 8 ? 'ABS' : 'ESP');
    if (this.settings.altitude !== false) this.setHudText('hud-alt', `海拔 ${Math.round(v.y)} m`);
    if (this.lastMap > 0.08) {
      this.lastMap = 0;
      const canvas = this.hudEls['minimap'] as HTMLCanvasElement | undefined;
      if (canvas) this.map.drawMinimap(canvas, v, this.settings.mapRotate);
    }
  }

  setFatal(msg: string) {
    this.hide('loading');
    this.$('fatal-msg').textContent = msg;
    this.$('fatal').classList.remove('hidden');
  }
}

