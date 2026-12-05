// DOM heads-up display laid over the canvas. Positioned to match the letterboxed game view.
import { HEROES, MATCH } from '../shared/tuning';
import { TEAM_NAMES, type SimEvent, type Snapshot } from '../shared/types';
import { fmtClock } from './render';
import type { Threat } from './threat';

const SLOT_KEYS = ['LMB', 'Q', 'E', 'R', 'Space'];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, parent?: HTMLElement, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

export class Hud {
  readonly root: HTMLElement;
  private coreW: HTMLElement;
  private coreE: HTMLElement;
  private coreWLabel: HTMLElement;
  private coreELabel: HTMLElement;
  private clock: HTMLElement;
  private towers: HTMLElement;
  private objective: HTMLElement;
  private hpFill: HTMLElement;
  private shFill: HTMLElement;
  private hpText: HTMLElement;
  private slots: { root: HTMLElement; cd: HTMLElement; num: HTMLElement; nm: HTMLElement }[] = [];
  private death: HTMLElement;
  private upgrade: HTMLElement;
  private upQ: HTMLButtonElement;
  private upE: HTMLButtonElement;
  private corner: HTMLElement;
  private cornerText: HTMLElement;
  private feed: HTMLElement;
  private bannerMid: HTMLElement;
  private threat: HTMLElement;
  private comeback: HTMLElement;
  private bannerUntil = 0;
  private feedItems: { el: HTMLElement; until: number }[] = [];
  private lastHero = '';
  onUpgrade: ((choice: number) => void) | null = null;
  onMute: (() => void) | null = null;
  onControls: (() => void) | null = null;
  onLeave: (() => void) | null = null;
  muteBtn: HTMLButtonElement;

  constructor(root: HTMLElement) {
    this.root = root;
    const top = el('div', 'top', root);
    const cores = el('div', 'cores', top);
    this.coreWLabel = el('div', 'corelabel', cores, 'West');
    this.coreWLabel.style.color = 'var(--west)';
    const bw = el('div', 'corebar w', cores);
    this.coreW = el('i', '', bw);
    this.clock = el('div', 'clock', cores, '0:00');
    const be = el('div', 'corebar e', cores);
    this.coreE = el('i', '', be);
    this.coreELabel = el('div', 'corelabel', cores, 'East');
    this.coreELabel.style.color = 'var(--east)';
    this.towers = el('div', 'towers', top);
    this.objective = el('div', 'objective', top);

    const bottom = el('div', 'bottom', root);
    const hp = el('div', 'hpbar', bottom);
    this.hpFill = el('div', 'hp', hp);
    this.shFill = el('div', 'sh', hp);
    this.hpText = el('span', '', hp);
    const slots = el('div', 'slots', bottom);
    for (let i = 0; i < 5; i++) {
      const s = el('div', 'slot', slots);
      el('div', 'key', s, SLOT_KEYS[i]);
      const cd = el('div', 'cd', s);
      const num = el('div', 'num', s);
      const nm = el('div', 'nm', s);
      this.slots.push({ root: s, cd, num, nm });
    }

    this.death = el('div', 'death hidden', root);
    this.upgrade = el('div', 'upgrade hidden', root);
    el('div', '', this.upgrade, '4:00 upgrade - choose one for this match');
    this.upQ = el('button', '', this.upgrade);
    this.upE = el('button', '', this.upgrade);
    this.upQ.addEventListener('click', () => this.onUpgrade?.(1));
    this.upE.addEventListener('click', () => this.onUpgrade?.(2));

    this.corner = el('div', 'corner', root);
    this.cornerText = el('span', '', this.corner);
    this.muteBtn = el('button', '', this.corner, 'Mute (M)');
    this.muteBtn.addEventListener('click', () => this.onMute?.());
    const ctl = el('button', '', this.corner, 'Controls (F1)');
    ctl.addEventListener('click', () => this.onControls?.());
    const leave = el('button', '', this.corner, 'Leave');
    leave.addEventListener('click', () => this.onLeave?.());
    this.feed = el('div', 'feed', root);
    this.bannerMid = el('div', 'banner-mid hidden', root);
    this.threat = el('div', 'threat hidden', root);
    this.comeback = el('div', 'comeback hidden', root);
  }

  show(on: boolean): void {
    this.root.classList.toggle('hidden', !on);
  }

  /** Align the HUD box with the canvas' on-screen rectangle. */
  layout(rect: DOMRect | null): void {
    if (!rect) return;
    const s = this.root.style;
    s.left = `${rect.left}px`;
    s.top = `${rect.top}px`;
    s.width = `${rect.width}px`;
    s.height = `${rect.height}px`;
    s.setProperty('--s', String(Math.max(0.55, rect.width / 1600)));
  }

  setCorner(text: string): void {
    this.cornerText.textContent = text;
  }

  setMuted(m: boolean): void {
    this.muteBtn.textContent = m ? 'Unmute (M)' : 'Mute (M)';
  }

  banner(text: string, ms = 2200): void {
    this.bannerMid.textContent = text;
    this.bannerMid.classList.remove('hidden');
    this.bannerUntil = performance.now() + ms;
  }

  pushFeed(html: string): void {
    const d = el('div', '', this.feed);
    d.innerHTML = html;
    this.feedItems.push({ el: d, until: performance.now() + 6000 });
    while (this.feedItems.length > 5) this.feedItems.shift()!.el.remove();
  }

  event(ev: SimEvent, view: Snapshot, seat: number): void {
    const me = view.heroes.find((h) => h.seat === seat);
    const myTeam = me ? me.t : 0;
    const name = (id: number) => {
      const h = view.heroes.find((x) => x.id === id);
      if (!h) return '?';
      const who = h.seat === seat ? 'You' : h.n;
      return `<span style="color:${h.t === 0 ? 'var(--west)' : 'var(--east)'}">${escapeHtml(who)}</span>`;
    };
    switch (ev.e) {
      case 'death':
        if (ev.kind === 'hero') this.pushFeed(ev.by ? `${name(ev.by)} defeated ${name(ev.id)}` : `${name(ev.id)} fell`);
        break;
      case 'capture':
        this.pushFeed(`<b style="color:${ev.t === 0 ? 'var(--west)' : 'var(--east)'}">${TEAM_NAMES[ev.t]}</b> captured the relay`);
        this.banner(ev.t === myTeam ? 'Relay captured - your next wave is shielded' : 'Enemy captured the relay');
        break;
      case 'relayOpen':
        this.banner('The relay is open');
        break;
      case 'structDown':
        this.banner(
          ev.k === 'tower'
            ? ev.t === myTeam
              ? 'Your tower fell - your core is exposed!'
              : 'Enemy tower destroyed - their core is exposed!'
            : 'Core destroyed',
          3000,
        );
        break;
      case 'structUp':
        this.banner(ev.t === myTeam ? 'Your tower is rebuilt - your core is locked again' : 'Enemy tower rebuilt', 3000);
        this.pushFeed(`<b style="color:${ev.t === 0 ? 'var(--west)' : 'var(--east)'}">${TEAM_NAMES[ev.t]}</b> rebuilt their tower`);
        break;
      case 'upgradeOffer':
        this.banner('4:00 - choose an upgrade (1 or 2)');
        break;
      case 'wave':
        if (ev.shielded) this.pushFeed(`<b style="color:${ev.t === 0 ? 'var(--west)' : 'var(--east)'}">${TEAM_NAMES[ev.t]}</b> wave spawned with relay shields`);
        break;
    }
  }

  update(view: Snapshot, seat: number, extra: string, threats: Threat[] = []): void {
    const now = performance.now();
    if (this.bannerUntil && now > this.bannerUntil) {
      this.bannerMid.classList.add('hidden');
      this.bannerUntil = 0;
    }
    while (this.feedItems.length && this.feedItems[0].until < now) this.feedItems.shift()!.el.remove();

    const me = view.heroes.find((h) => h.seat === seat);
    const cores = [0, 1].map((t) => view.structs.find((s) => s.k === 'core' && s.t === t));
    const towers = [0, 1].map((t) => view.structs.find((s) => s.k === 'tower' && s.t === t));
    const duel = view.mode === 'duel';
    if (duel) {
      const w = view.heroes.find((h) => h.t === 0);
      const e = view.heroes.find((h) => h.t === 1);
      this.coreW.style.width = `${w ? (100 * w.hp) / w.mhp : 0}%`;
      this.coreE.style.width = `${e ? (100 * e.hp) / e.mhp : 0}%`;
      this.coreWLabel.textContent = w ? `${w.n}` : 'West';
      this.coreELabel.textContent = e ? `${e.n}` : 'East';
      this.towers.textContent = 'Duel: defeat the sparring bot. Red hatched shapes on the ground are its attacks - step out of them.';
      this.objective.textContent = extra;
    } else {
      const pct = (s: (typeof cores)[0]) => (s ? Math.max(0, s.hp / s.mhp) : 0);
      this.coreW.style.width = `${100 * pct(cores[0])}%`;
      this.coreE.style.width = `${100 * pct(cores[1])}%`;
      this.coreWLabel.textContent = `West ${cores[0] ? Math.ceil(cores[0].hp) : 0}${cores[0]?.prot ? ' [locked]' : ''}`;
      this.coreELabel.textContent = `${cores[1]?.prot ? '[locked] ' : ''}${cores[1] ? Math.ceil(cores[1].hp) : 0} East`;
      const tw = (t: number) => {
        const s = towers[t];
        if (!s) return '-';
        if (!s.alive) return s.rb > 0 ? `DOWN - rebuilds in ${Math.ceil(s.rb)}s` : s.rb === 0 ? 'DOWN - rebuild blocked by minions' : 'DESTROYED - core exposed';
        return `${Math.round((100 * s.hp) / s.mhp)}%${s.fort ? ' (fortified)' : ' (escorted!)'}`;
      };
      this.towers.textContent = `West tower ${tw(0)}  |  East tower ${tw(1)}`;
      const r = view.relay;
      let rel: string;
      if (!r.open) rel = `Relay opens in ${fmtClock(r.opensIn)}`;
      else if (r.contested) rel = 'Relay CONTESTED';
      else if (r.cap >= 0) rel = `Relay: ${TEAM_NAMES[r.cap]} capturing ${Math.round(r.prog * 100)}%`;
      else rel = 'Relay OPEN';
      const reward = r.reward[0] ? ' - West next wave shielded' : r.reward[1] ? ' - East next wave shielded' : '';
      this.objective.innerHTML = `Next wave <b>${Math.ceil(view.nextWave)}s</b> | ${rel}${reward} | Captures W${r.captures[0]}-E${r.captures[1]}${extra ? ' | ' + escapeHtml(extra) : ''}`;
    }
    this.clock.textContent = fmtClock(view.time);
    this.updateComeback(view, me ? me.t : -1, duel);

    if (!me) {
      this.threat.classList.add('hidden');
      return;
    }
    const top = threats[0];
    if (top && me.alive) {
      const caster = view.heroes.find((h) => h.id === top.id);
      const who = caster ? `${HEROES[caster.h].name}${caster.bot ? '' : ` (${escapeHtml(caster.n)})`}` : HEROES[top.hero].name;
      this.threat.innerHTML = `${escapeHtml(who)} - <b>${escapeHtml(top.ability)}</b>: ${escapeHtml(top.tell)}`;
      this.threat.classList.remove('hidden');
    } else this.threat.classList.add('hidden');
    const tune = HEROES[me.h];
    if (this.lastHero !== me.h + me.up) {
      this.lastHero = me.h + me.up;
      const names = [tune.basic.name, tune.q.name, tune.e.name, tune.r.name, 'Dash'];
      names.forEach((n, i) => (this.slots[i].nm.textContent = n));
      this.slots[1].root.classList.toggle('up', me.up === 1);
      this.slots[2].root.classList.toggle('up', me.up === 2);
      this.upQ.textContent = `[1] ${tune.upgradeQ}`;
      this.upE.textContent = `[2] ${tune.upgradeE}`;
    }
    const hpFrac = Math.max(0, me.hp / me.mhp);
    this.hpFill.style.width = `${hpFrac * 100}%`;
    const shFrac = Math.min(1 - hpFrac, me.sh / me.mhp);
    this.shFill.style.left = `${hpFrac * 100}%`;
    this.shFill.style.width = `${Math.max(0, shFrac) * 100}%`;
    this.hpText.textContent = `${tune.name}  ${Math.ceil(me.hp)} / ${me.mhp}${me.sh > 0 ? `  +${me.sh} shield` : ''}`;
    for (let i = 0; i < 5; i++) {
      const left = me.cd[i];
      const max = me.cdMax[i] || 1;
      const s = this.slots[i];
      const frac = Math.min(1, left / max);
      s.cd.style.transform = `scaleY(${frac})`;
      s.num.textContent = left > 0.05 ? (left >= 1 ? String(Math.ceil(left)) : left.toFixed(1)) : '';
      s.root.classList.toggle('ready', left <= 0.05 && me.alive);
    }
    if (!me.alive) {
      this.death.classList.remove('hidden');
      this.death.innerHTML = `Respawning in ${Math.ceil(me.rs)}<small>The match continues - watch the lane</small>`;
    } else this.death.classList.add('hidden');
    this.upgrade.classList.toggle('hidden', !me.upOffer);
  }

  private updateComeback(view: Snapshot, myTeam: number, duel: boolean): void {
    const html = duel ? '' : comebackText(view, myTeam);
    if (html) {
      if (this.comeback.innerHTML !== html) this.comeback.innerHTML = html;
      this.comeback.classList.remove('hidden');
    } else this.comeback.classList.add('hidden');
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** One line about the decision available after a tower falls (either side). */
export function comebackText(view: Snapshot, myTeam: number): string {
  if (myTeam < 0 || view.mode === 'duel' || view.result) return '';
  const tower = (t: number) => view.structs.find((s) => s.k === 'tower' && s.t === t);
  const mine = tower(myTeam);
  const theirs = tower(1 - myTeam);
  const shield = Math.round(MATCH.relayComebackShield * 100);
  if (mine && !mine.alive) {
    const relay = view.relay.open ? `take the relay (your next wave gets a <b>${shield}% shield</b>)` : 'hold until the relay opens';
    if (mine.rb > 0) return `Your tower rebuilds in <b>${Math.ceil(mine.rb)}s</b> - it needs no enemy minions near it then. Clear their wave at your tower, or ${relay}. You respawn in ${MATCH.defenderRespawnSeconds}s while it is down.`;
    if (mine.rb === 0) return `Your tower is ready to rebuild: <b>kill the enemy minions near it</b>. Or ${relay}.`;
    return `Your core is exposed. Defend it with your minions, or ${relay}.`;
  }
  if (theirs && !theirs.alive) {
    if (theirs.rb > 0) return `Enemy tower rebuilds in <b>${Math.ceil(theirs.rb)}s</b> unless your minions stand near it then: push with your wave.`;
    if (theirs.rb === 0) return `Your minions are holding the enemy rebuild: <b>keep them alive</b> and hit the core.`;
  }
  return '';
}

