// Application controller: screens, match lifecycle, online rooms and feedback.
import { HEROES, HERO_IDS, MATCH, isHeroId, type HeroId } from '../shared/tuning';
import { buildSeats, LOCAL_SEAT, practiceLineup, seatTeam, type EnemyLineup } from '../shared/lineup';
import { TEAM_NAMES, emptyInput, type InputCmd, type MatchConfig, type MatchMode, type MatchResult, type SimEvent, type Snapshot } from '../shared/types';
import { cleanCode, type RoomInfo, type ServerMsg } from '../shared/protocol';
import { InputController } from './input';
import { Audio, type Sfx } from './audio';
import { Hud, escapeHtml } from './hud';
import { LocalSource, NetSource, type MatchSource } from './source';
import { NetClient } from './net';
import { fmtClock, type FrameData } from './render';
import { heroPortrait, type View3D } from './view3d';
import { threatsTo, type Threat } from './threat';
import { CAMERA_FOV_DEG, CAMERA_PITCH_DEG } from './projection';
import * as THREE from 'three';

type Screen = 'title' | 'select' | 'lobby' | 'playing' | 'results' | 'connecting';

const params = new URLSearchParams(location.search);
const DEBUG = params.has('debug');

export class App {
  readonly input: InputController;
  readonly audio = new Audio();
  readonly hud: Hud;
  private screens: HTMLElement;
  readonly view: View3D;
  screen: Screen = 'title';
  source: MatchSource | null = null;
  private attract: LocalSource | null = null;
  private net: NetClient | null = null;
  room: RoomInfo | null = null;
  clientId = '';
  private token = '';
  private localMatchId = 0;
  private lastLocal: { mode: MatchMode; hero: HeroId; lineup: HeroId[] } | null = null;
  /** Hero this player prefers; applied to their seat when they join a room. */
  hero: HeroId;
  private enemies: EnemyLineup;
  private opponent: HeroId;
  private threats: Threat[] = [];
  private resultShown: number | null = null;
  private controlsOpen = false;
  private hudTimer = 0;
  private lastView: Snapshot | null = null;
  private connLost = false;
  private heroSent = false;
  name: string;

  constructor(view: View3D) {
    this.view = view;
    this.screens = document.getElementById('screens')!;
    this.hud = new Hud(document.getElementById('hud')!);
    this.input = new InputController((cx, cy) => view.pointerToSim(cx, cy));
    this.name = localStorage.getItem('moba-name') || `Player${Math.floor(Math.random() * 900 + 100)}`;
    const pref = localStorage.getItem('moba-hero');
    this.hero = isHeroId(pref) ? pref : 'wisp';
    const en = localStorage.getItem('moba-enemies');
    this.enemies = en === 'mirror' || en === 'classic' ? en : 'random';
    const op = localStorage.getItem('moba-opponent');
    this.opponent = isHeroId(op) ? op : 'wisp';
    this.hud.setMuted(this.audio.muted);
    this.hud.onMute = () => this.toggleMute();
    this.hud.onControls = () => this.toggleControls();
    this.hud.onLeave = () => this.leaveToTitle();
    this.hud.onUpgrade = (c) => this.input.chooseUpgrade(c);
    this.input.onKey = (code) => this.onKey(code);
    window.addEventListener('resize', () => requestAnimationFrame(() => this.hud.layout(this.canvasRect())));
    this.startAttract();
    this.showTitle();
    (window as unknown as { __moba: unknown }).__moba = this.testApi();
  }

  private canvasRect(): DOMRect | null {
    return this.view.rect();
  }

  // ---------------------------------------------------------------------------
  // Frame (called once per animation frame by main.ts)

  frame(dtMs: number): FrameData {
    const src = this.source ?? this.attract;
    if (!src) return { view: null, seat: -1, events: [], threats: [] };
    src.update(dtMs, this.input);
    const view = src.view();
    const events = src.takeEvents();
    if (view) this.lastView = view;
    const me = view?.heroes.find((h) => h.seat === src.seat);
    this.threats = view && me && this.source ? threatsTo(view, me) : [];
    if (this.source && view) {
      this.hudTimer -= dtMs;
      if (this.hudTimer <= 0) {
        this.hudTimer = 66;
        this.hud.layout(this.canvasRect());
        this.hud.update(view, src.seat, this.extraHud(), this.threats);
      }
      const res = src.result();
      if (res && this.resultShown !== res.matchId) {
        this.resultShown = res.matchId;
        // Let the final blow land on screen before the summary.
        window.setTimeout(() => this.showResults(res), 900);
      }
    }
    if (this.attract && !this.source && this.attract.result()) this.startAttract();
    return { view, seat: src.seat, events, threats: this.threats };
  }

  private extraHud(): string {
    if (!this.source) return '';
    if (this.source.kind === 'online') {
      const ns = this.source as NetSource;
      const stale = performance.now() - ns.lastSnapAt > 1500;
      return `Room ${this.room?.code ?? ''} - ping ${Math.round(this.net?.rtt ?? 0)} ms${stale ? ' - waiting for server...' : ''}`;
    }
    return this.source.config.mode === 'duel' ? 'Practice duel' : 'Practice vs bots';
  }

  onSimEvent(ev: SimEvent, view: Snapshot, seat: number): void {
    if (!this.source) return;
    this.hud.event(ev, view, seat);
    const me = view.heroes.find((h) => h.seat === seat);
    const near = (x: number, y: number) => (me ? Math.max(0.15, 1 - Math.hypot(me.x - x, me.y - y) / 900) : 0.5);
    const play = (s: Sfx, v = 1) => this.audio.play(s, v);
    switch (ev.e) {
      case 'fire': {
        const mine = me && ev.id === me.id;
        const v = mine ? 1 : near(ev.x, ev.y) * 0.6;
        if (ev.h === 'cairn') play(ev.s === 'r' ? 'slam' : ev.s === 'q' ? 'heavy' : ev.s === 'e' ? 'shield' : 'swing', v);
        else if (ev.h === 'harrow') play(ev.s === 'q' ? 'charge' : ev.s === 'r' ? 'leap' : ev.s === 'e' ? 'brace' : 'swing', v);
        else if (ev.h === 'tessel') play(ev.s === 'q' ? 'etch' : ev.s === 'e' ? 'fuse' : ev.s === 'r' ? 'heavy' : 'bolt', v);
        else if (ev.s === 'q' && ev.h === 'wisp') play('heavy', v);
        else if (ev.s === 'q' && ev.h === 'loom') play('heal', v);
        else if (ev.s === 'e') play('shield', v * 0.7);
        else if (ev.s === 'r' && ev.h === 'loom') play('heal', v);
        else play('bolt', v);
        break;
      }
      case 'cast':
        if (ev.s === 'dash' && me && ev.id === me.id) play('dash');
        else if (ev.s !== 'basic' && ev.s !== 'dash' && me && ev.id !== me.id && (ev.h === 'cairn' || ev.h === 'harrow')) play('windup', near(ev.x, ev.y) * 0.6);
        break;
      case 'impact':
        if (ev.k === 'wall') play('slam', near(ev.x, ev.y));
        else if (ev.k === 'ram') play('impact', near(ev.x, ev.y));
        else if (ev.k === 'land') play('slam', near(ev.x, ev.y) * 0.8);
        else play('shatter', near(ev.x, ev.y));
        break;
      case 'structUp':
        play('open');
        break;
      case 'dmg':
        if (me && ev.id === me.id) play('hurt');
        else if (me && ev.src === me.id) play('hit', 0.8);
        break;
      case 'heal':
        if (me && ev.id === me.id) play('heal', 0.6);
        break;
      case 'death':
        if (ev.kind === 'hero') play(me && ev.by === me.id ? 'kill' : 'death', near(ev.x, ev.y));
        break;
      case 'capture':
        play('capture');
        break;
      case 'contest':
        play('contest');
        break;
      case 'relayOpen':
        play('open');
        break;
      case 'structDown':
        play('tower');
        break;
      case 'upgrade':
        if (me && ev.id === me.id) play('upgrade');
        break;
      case 'wave':
        if (me && ev.t === me.t) play('wave', 0.5);
        break;
      case 'blocked':
        play('blocked', 0.4);
        break;
    }
  }

  // ---------------------------------------------------------------------------
  // Input shortcuts

  private onKey(code: string): void {
    if (code === 'F1' || (code === 'KeyH' && this.screen !== 'title')) this.toggleControls();
    else if (code === 'KeyM' && !(document.activeElement instanceof HTMLInputElement)) this.toggleMute();
    else if (code === 'Escape') {
      if (this.controlsOpen) this.toggleControls();
    } else if (this.screen === 'results' && (code === 'KeyR' || code === 'Enter') && this.source?.kind === 'local') {
      this.rematchLocal();
    }
  }

  private toggleMute(): void {
    const m = this.audio.toggleMute();
    this.hud.setMuted(m);
    const b = document.getElementById('mute-btn');
    if (b) b.textContent = m ? 'Sound: off (M)' : 'Sound: on (M)';
  }

  // ---------------------------------------------------------------------------
  // Screens

  private setScreen(s: Screen, html: string): HTMLElement {
    this.screen = s;
    this.screens.innerHTML = '';
    const div = document.createElement('div');
    div.className = 'screen';
    div.dataset.screen = s;
    div.innerHTML = html;
    this.screens.appendChild(div);
    return div;
  }

  private clearScreen(): void {
    this.screens.innerHTML = '';
  }

  showTitle(err = ''): void {
    this.hud.show(false);
    this.input.enabled = false;
    const d = this.setScreen(
      'title',
      `<h1><span class="w">Browser</span><span class="e">MOBA</span></h1>
      <p class="sub">Three-on-three lane battles. Escort your minions past the tower and break the enemy core.</p>
      <div class="row"><label>Name&nbsp;</label><input type="text" id="name" maxlength="16" value="${escapeHtml(this.name)}"></div>
      <div class="col">
        <button class="big primary" id="practice">Practice<small>Full 3v3 match - you and five bots</small></button>
        <button class="big" id="duel">Duel<small>1v1 against a bot hero of your choice - learn aim, dodging and counters</small></button>
        <button class="big" id="create">Create room<small>Private online room - share the code with friends</small></button>
        <div class="row"><input type="text" class="code" id="code" maxlength="4" placeholder="CODE"><button id="join">Join room</button></div>
      </div>
      <div class="err" id="err">${escapeHtml(err)}</div>
      <div class="row"><button id="controls">Controls</button><button id="mute-btn">${this.audio.muted ? 'Sound: off (M)' : 'Sound: on (M)'}</button></div>`,
    );
    const name = d.querySelector<HTMLInputElement>('#name')!;
    name.addEventListener('change', () => this.setName(name.value));
    const click = (id: string, fn: () => void) => d.querySelector(`#${id}`)!.addEventListener('click', () => {
      this.setName(name.value);
      this.audio.play('click');
      fn();
    });
    click('practice', () => this.showSelect('match'));
    click('duel', () => this.showSelect('duel'));
    click('create', () => void this.createRoom());
    click('join', () => void this.joinRoom(d.querySelector<HTMLInputElement>('#code')!.value));
    d.querySelector<HTMLInputElement>('#code')!.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void this.joinRoom((e.target as HTMLInputElement).value);
    });
    click('controls', () => this.toggleControls());
    d.querySelector('#mute-btn')!.addEventListener('click', () => this.toggleMute());
    const code = params.get('room');
    if (code) d.querySelector<HTMLInputElement>('#code')!.value = code;
  }

  private setName(n: string): void {
    const clean = n.replace(/[^\p{L}\p{N} _\-.]/gu, '').trim().slice(0, 16);
    if (clean) {
      this.name = clean;
      localStorage.setItem('moba-name', clean);
    }
  }

  private heroCard(id: HeroId, sel: boolean): string {
    const t = HEROES[id];
    const img = heroPortrait(id, 0);
    return `<div class="hero-card${sel ? ' sel' : ''}" data-hero="${id}">
        ${img ? `<img src="${img}" alt="">` : ''}
        <h3>${t.name}</h3><div class="role">${t.role} - ${t.maxHp} health</div>
        <p class="blurb">${escapeHtml(t.blurb)}</p>
        <ul><li><b>LMB ${t.basic.name}</b>: ${t.basic.desc}</li><li><b>Q ${t.q.name}</b>: ${t.q.desc}</li>
        <li><b>E ${t.e.name}</b>: ${t.e.desc}</li><li><b>R ${t.r.name}</b>: ${t.r.desc}</li>
        <li><b>4:00</b>: ${t.upgradeQ} <i>or</i> ${t.upgradeE}</li></ul>
        <p class="counter"><b>Counter:</b> ${escapeHtml(t.counter)}</p></div>`;
  }

  private showSelect(mode: MatchMode): void {
    let chosen: HeroId = this.hero;
    const cards = HERO_IDS.map((id) => this.heroCard(id, id === chosen)).join('');
    const opt = (v: string, label: string, cur: string) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`;
    const options =
      mode === 'duel'
        ? `<label>Opponent <select id="opponent">${HERO_IDS.map((h) => opt(h, `${HEROES[h].name} (${HEROES[h].role})`, this.opponent)).join('')}</select></label>`
        : `<label>Enemy team <select id="enemies">${opt('random', 'Random (one frontliner, two ranged)', this.enemies)}${opt('mirror', 'Mirror (same heroes as yours)', this.enemies)}${opt('classic', 'Classic trio (Cairn, Wisp, Loom)', this.enemies)}</select></label>
           <span class="sub" style="margin:0">Your bot teammates fill out a frontline / ranged / support team around your pick.</span>`;
    const d = this.setScreen(
      'select',
      `<h2>${mode === 'duel' ? 'Duel - choose your hero' : 'Practice - choose your hero'}</h2>
      <p class="sub">${mode === 'duel' ? 'One lane, one bot opponent. Mirror duels are allowed.' : 'You join the West team. Bots fill the other five seats.'}</p>
      <div class="row"><button class="primary" id="go">Start ${mode === 'duel' ? 'duel' : 'match'}</button><button id="back">Back</button><div class="opts">${options}</div></div>
      <div class="hero-cards">${cards}</div>`,
    );
    d.querySelectorAll<HTMLElement>('.hero-card').forEach((c) =>
      c.addEventListener('click', () => {
        chosen = c.dataset.hero as HeroId;
        d.querySelectorAll('.hero-card').forEach((x) => x.classList.toggle('sel', x === c));
        this.audio.play('click');
      }),
    );
    d.querySelector('#go')!.addEventListener('click', () => {
      this.setHero(chosen);
      const op = d.querySelector<HTMLSelectElement>('#opponent');
      if (op && isHeroId(op.value)) {
        this.opponent = op.value;
        localStorage.setItem('moba-opponent', op.value);
      }
      const en = d.querySelector<HTMLSelectElement>('#enemies');
      if (en && (en.value === 'random' || en.value === 'mirror' || en.value === 'classic')) {
        this.enemies = en.value;
        localStorage.setItem('moba-enemies', en.value);
      }
      this.startLocal(mode, chosen);
    });
    d.querySelector('#back')!.addEventListener('click', () => this.showTitle());
  }

  private setHero(h: HeroId): void {
    this.hero = h;
    localStorage.setItem('moba-hero', h);
  }

  toggleControls(): void {
    const existing = document.getElementById('controls-overlay');
    if (existing) {
      existing.remove();
      this.controlsOpen = false;
      return;
    }
    this.controlsOpen = true;
    const div = document.createElement('div');
    div.id = 'controls-overlay';
    div.className = 'screen overlay-controls';
    div.style.position = 'fixed';
    div.style.zIndex = '20';
    const kits = HERO_IDS.map((id) => {
      const t = HEROES[id];
      return `<tr><td><b>${t.name}</b><br><small>${t.role}</small></td><td>${t.basic.name}: ${t.basic.desc}</td><td>${t.q.name}: ${t.q.desc}</td><td>${t.e.name}: ${t.e.desc}</td><td>${t.r.name}: ${t.r.desc}</td><td>${escapeHtml(t.counter)}</td></tr>`;
    }).join('');
    div.innerHTML = `<h2>Controls</h2>
      <div class="keys">
        <span><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd></span><span>Move up / left / down / right on screen (arrow keys also work)</span>
        <span><kbd>Mouse</kbd></span><span>Aim - the point on the ground under the cursor</span>
        <span><kbd>LMB</kbd></span><span>Basic attack (hold to repeat)</span>
        <span><kbd>Q</kbd><kbd>E</kbd><kbd>R</kbd></span><span>Abilities - aimed at the cursor; ground-targeted ones land at the cursor, clamped to range</span>
        <span><kbd>Space</kbd></span><span>Dash in your movement direction (toward the cursor when standing still)</span>
        <span><kbd>1</kbd><kbd>2</kbd></span><span>At 4:00 choose your hero's upgrade (both options are listed on its card)</span>
        <span><kbd>M</kbd></span><span>Mute / unmute</span>
        <span><kbd>F1</kbd></span><span>Show / hide this panel</span>
      </div>
      <h2 style="margin-top:16px">Reading the battlefield</h2>
      <p class="sub" style="margin:0 0 8px">Ground shapes show the exact area an ability hits: if your body overlaps it, you are hit.
      <b>Enemy</b> attacks are red, <b>hatched, with a dashed edge</b>; ally casts have a <b>solid edge</b>; healing shows <b>+</b> marks.
      The hatching fills in as the cast winds up. When an enemy ability covers you, its caster gets a pulsing red ring and a callout
      that says how to answer it. You have a white ring, allies a solid team ring, enemies a dashed red ring.
      Tessel's marks are runes on the ground (red and hatched when hostile) and flash before they erupt.
      A tower is <b>fortified</b> (heroes deal 50%) until your minions escort the attack. A locked dome on a core means its tower still stands.
      A fallen tower <b>rebuilds after ${MATCH.towerRebuildSeconds} s</b> at half health if no enemy minions are near it (until ${fmtClock(MATCH.towerRebuildUntil)}).
      Captured relays shield your next wave (${Math.round(MATCH.relayShieldFraction * 100)}% of its health, ${Math.round(MATCH.relayComebackShield * 100)}% while your tower is down).</p>
      <table class="stats"><tr><th>Hero</th><th>LMB</th><th>Q</th><th>E</th><th>R</th><th>Counter</th></tr>${kits}</table>
      <div class="row"><button id="close-controls">Close (F1 / Esc)</button></div>`;
    document.body.appendChild(div);
    div.style.left = '50%';
    div.style.top = '50%';
    div.style.transform = 'translate(-50%, -50%)';
    div.style.maxWidth = 'min(1180px, 96vw)';
    div.querySelector('#close-controls')!.addEventListener('click', () => this.toggleControls());
  }

  // ---------------------------------------------------------------------------
  // Local play

  private startAttract(): void {
    const seed = Math.floor(Math.random() * 1e9);
    const lineup = practiceLineup(HERO_IDS[seed % HERO_IDS.length], 'match', seed, 'random');
    this.attract = new LocalSource({ matchId: -1, seed, mode: 'match', seats: buildSeats(lineup, new Map()) }, -1);
    // Skip the quiet opening so the backdrop shows a fight.
    for (let i = 0; i < 30 * 40; i++) this.attract.sim.step();
    this.attract.sim.snapshot();
  }

  startLocal(mode: MatchMode, hero: HeroId, lineupIn?: HeroId[]): void {
    this.closeNet();
    const seed = params.has('seed') ? Number(params.get('seed')) : Math.floor(Math.random() * 1e9);
    const lineup = lineupIn ?? practiceLineup(hero, mode, seed, this.enemies, this.opponent);
    this.lastLocal = { mode, hero, lineup };
    const humans = new Map([[LOCAL_SEAT, this.name]]);
    const config: MatchConfig = { matchId: ++this.localMatchId, seed, mode, seats: buildSeats(lineup, humans, mode) };
    this.beginMatch(new LocalSource(config, LOCAL_SEAT));
  }

  private rematchLocal(): void {
    // Same heroes on both sides; a new seed.
    if (this.lastLocal) this.startLocal(this.lastLocal.mode, this.lastLocal.hero, this.lastLocal.lineup);
  }

  private beginMatch(src: MatchSource): void {
    this.source?.destroy();
    this.source = src;
    this.resultShown = null;
    this.clearScreen();
    this.screen = 'playing';
    this.input.clear();
    this.input.enabled = true;
    this.hud.show(true);
    this.hud.layout(this.canvasRect());
    this.hud.banner(src.config.mode === 'duel' ? 'Duel - defeat the sparring bot' : 'Defend your core - destroy theirs', 2500);
    this.audio.play('open', 0.6);
  }

  private showResults(r: MatchResult): void {
    if (!this.source || r.matchId !== this.source.config.matchId) return;
    this.input.enabled = false;
    this.input.clear();
    const seat = this.source.seat;
    const me = r.players.find((p) => p.seat === seat);
    const myTeam = me ? me.team : 0;
    const outcome = r.winner === -1 ? 'draw' : r.winner === myTeam ? 'win' : 'lose';
    this.audio.play(outcome === 'win' ? 'win' : outcome === 'lose' ? 'lose' : 'click');
    const title = outcome === 'win' ? 'VICTORY' : outcome === 'lose' ? 'DEFEAT' : 'DRAW';
    const reason =
      r.reason === 'draw' ? 'Both cores fell on the same tick.' :
      r.reason === 'timeout' ? `Time limit reached - decided on remaining structures.` :
      r.reason === 'duel' ? `${TEAM_NAMES[r.winner as 0 | 1]} won the duel.` :
      `${TEAM_NAMES[r.winner as 0 | 1]} destroyed the enemy core.`;
    const rows = r.players
      .slice()
      .sort((a, b) => a.team - b.team || a.seat - b.seat)
      .map((p) => `<tr class="t${p.team}"><td>${escapeHtml(p.seat === seat ? `${p.name} (you)` : p.name)}${p.bot ? ' <small>bot</small>' : ''}</td><td>${HEROES[p.hero].name}</td><td>${p.kills}/${p.deaths}</td><td>${p.damage}</td><td>${p.healing}</td><td>${p.upgrade === 1 ? escapeHtml(HEROES[p.hero].upgradeQ) : p.upgrade === 2 ? escapeHtml(HEROES[p.hero].upgradeE) : '-'}</td></tr>`)
      .join('');
    const isHost = this.source.kind === 'local' || (this.room && this.room.hostId === this.clientId);
    const online = this.source.kind === 'online';
    const tower = (t: number) => (r.towerDown[t] === null ? 'standing' : `fell at ${fmtClock(r.towerDown[t]!)}`);
    const d = this.setScreen(
      'results',
      `<p class="banner ${outcome}" data-outcome="${outcome}" data-winner="${r.winner}">${title}</p>
      <p class="sub">${reason}</p>
      <div class="row" style="gap:22px">
        <div><b>Duration</b><br><span id="res-duration">${fmtClock(r.duration)}</span></div>
        ${r.mode === 'match' ? `<div><b>West tower</b><br>${tower(0)}</div><div><b>East tower</b><br>${tower(1)}</div>
        <div><b>Relay captures</b><br>West ${r.relayCaptures[0]} - East ${r.relayCaptures[1]}</div>
        <div><b>Shielded waves</b><br>West ${r.shieldedWaves[0]} - East ${r.shieldedWaves[1]}</div>
        <div><b>Towers rebuilt</b><br>West ${r.rebuilds[0]} - East ${r.rebuilds[1]}</div>` : ''}
      </div>
      <table class="stats"><tr><th>Player</th><th>Hero</th><th>K/D</th><th>Damage</th><th>Healing</th><th>Upgrade</th></tr>${rows}</table>
      <div class="row">
        ${isHost ? `<button class="primary" id="rematch">Rematch${online ? '' : ' (R)'}</button>` : '<span class="sub" id="wait-host">Waiting for the host to start a rematch...</span>'}
        ${online && isHost ? '<button id="to-lobby">Back to lobby</button>' : ''}
        <button id="leave">${online ? 'Leave room' : 'Main menu'}</button>
      </div>`,
    );
    d.querySelector('#rematch')?.addEventListener('click', () => {
      if (online) this.net?.send({ t: 'rematch' });
      else this.rematchLocal();
    });
    d.querySelector('#to-lobby')?.addEventListener('click', () => this.net?.send({ t: 'lobby' }));
    d.querySelector('#leave')!.addEventListener('click', () => this.leaveToTitle());
  }

  leaveToTitle(): void {
    this.closeNet();
    this.source?.destroy();
    this.source = null;
    this.room = null;
    this.resultShown = null;
    this.hud.show(false);
    this.showTitle();
  }

  // ---------------------------------------------------------------------------
  // Online

  private closeNet(): void {
    if (this.net) {
      this.net.onClose = null;
      this.net.close();
      this.net = null;
    }
    this.connLost = false;
    this.heroSent = false;
  }

  private async ensureNet(): Promise<NetClient> {
    if (this.net && this.net.open) return this.net;
    this.closeNet();
    const n = new NetClient();
    n.onMessage = (m) => this.onServer(m);
    n.onClose = (reason) => this.onConnectionLost(reason);
    this.net = n;
    await n.connect();
    return n;
  }

  async createRoom(): Promise<void> {
    this.setScreen('connecting', '<h2>Creating room...</h2>');
    try {
      const n = await this.ensureNet();
      n.send({ t: 'create', name: this.name });
    } catch (e) {
      this.showTitle(`${(e as Error).message}. Is the server running (npm start)?`);
    }
  }

  async joinRoom(codeIn: string, token?: string): Promise<void> {
    const code = cleanCode(codeIn);
    if (!code) {
      this.showTitle('Enter the 4-letter room code.');
      return;
    }
    this.setScreen('connecting', `<h2>Joining ${code}...</h2>`);
    try {
      const n = await this.ensureNet();
      n.send({ t: 'join', code, name: this.name, token: token ?? sessionStorage.getItem(`moba-token-${code}`) ?? undefined });
    } catch (e) {
      this.showTitle(`${(e as Error).message}. Is the server running?`);
    }
  }

  private onConnectionLost(reason: string): void {
    this.net = null;
    const code = this.room?.code;
    if (!code) {
      this.leaveToTitle();
      return;
    }
    this.connLost = true;
    this.input.enabled = false;
    this.input.clear();
    const d = this.setScreen(
      'connecting',
      `<h2>Connection lost</h2><p class="sub">${escapeHtml(reason)}. A bot is holding your seat in room <b>${code}</b>.</p>
       <div class="row"><button class="primary" id="reconnect">Reconnect</button><button id="leave">Main menu</button></div>`,
    );
    d.querySelector('#reconnect')!.addEventListener('click', () => void this.reconnect());
    d.querySelector('#leave')!.addEventListener('click', () => this.leaveToTitle());
  }

  async reconnect(): Promise<void> {
    const code = this.room?.code;
    if (!code) return;
    this.connLost = false;
    await this.joinRoom(code, this.token);
  }

  private onServer(m: ServerMsg): void {
    switch (m.t) {
      case 'room': {
        const prevPhase = this.room?.phase;
        this.room = m.room;
        this.clientId = m.you;
        this.token = m.token;
        sessionStorage.setItem(`moba-token-${m.room.code}`, m.token);
        if (m.room.phase === 'lobby') {
          // First lobby view after joining: bring our preferred hero to our seat.
          const seat = m.room.seats.find((s) => s.clientId === m.you);
          const teammateHas = seat && m.room.seats.some((o) => o.clientId && o.clientId !== m.you && seatTeam(o.seat) === seatTeam(seat.seat) && o.hero === this.hero);
          if (seat && !this.heroSent && seat.hero !== this.hero && !teammateHas) this.net?.send({ t: 'hero', hero: this.hero, seat: seat.seat });
          this.heroSent = true;
          if (this.source) {
            this.source.destroy();
            this.source = null;
            this.hud.show(false);
          }
          this.showLobby();
        } else if (this.screen === 'results' && prevPhase === 'results' && m.room.phase === 'results') {
          // The host may have changed; redraw so the right buttons show.
          const r = this.source?.result();
          if (r) this.showResults(r);
        }
        break;
      }
      case 'start': {
        const send = (c: Parameters<NetClient['sendInput']>[0]) => this.net?.sendInput(c);
        this.beginMatch(new NetSource(m.config, m.seat, send));
        break;
      }
      case 'snap': {
        const src = this.source;
        if (src && src.kind === 'online') (src as NetSource).onSnapshot(m.s as Snapshot, m.ack);
        break;
      }
      case 'err':
        if (this.screen === 'lobby') {
          const e = document.getElementById('lobby-err');
          if (e) e.textContent = m.msg;
        } else if (!this.source) {
          this.closeNet();
          this.showTitle(m.msg);
        } else this.hud.banner(m.msg);
        break;
      case 'left':
        break;
    }
  }

  private showLobby(): void {
    const room = this.room!;
    this.input.enabled = false;
    const isHost = room.hostId === this.clientId;
    const mySeat = room.seats.find((s) => s.clientId === this.clientId)?.seat ?? -1;
    const seatHtml = (t: 0 | 1) =>
      room.seats
        .filter((s) => s.team === t)
        .map((s) => {
          const mine = s.clientId === this.clientId;
          const taken = !!s.clientId && !mine;
          const who = s.clientId ? `${escapeHtml(s.name ?? '')}${s.clientId === room.hostId ? ' (host)' : ''}${mine ? ' - you' : ''}` : 'Bot will fill';
          // You pick your own hero; the host also picks for empty (bot) seats.
          const canPick = mine || (isHost && !s.clientId);
          const hero = canPick
            ? `<select class="pick" data-seat="${s.seat}" title="Choose hero">${HERO_IDS.map((h) => `<option value="${h}"${h === s.hero ? ' selected' : ''}>${HEROES[h].name} - ${HEROES[h].role}</option>`).join('')}</select>`
            : `${HEROES[s.hero].name} <small style="color:var(--muted)">${HEROES[s.hero].role}</small>`;
          return `<div class="seat${mine ? ' mine' : ''}${taken ? ' taken' : ''}" data-seat="${s.seat}" data-hero="${s.hero}"><span class="hero">${hero}</span><span class="who${s.clientId ? ' human' : ''}">${who}</span></div>`;
        })
        .join('');
    const humans = room.clients.length;
    const d = this.setScreen(
      'lobby',
      `<h2>Room</h2><div class="code-big" id="room-code">${room.code}</div>
      <p class="sub">Friends open <span id="join-links"><b>${escapeHtml(joinUrl(location.hostname, room.code))}</b></span>, or choose <b>Join room</b> and enter <b>${room.code}</b>. Click a seat to take it; pick your hero from the list on your seat (teams cannot repeat a hero, opposing teams can). ${humans}/6 players; empty seats become bots when the match starts. If the host leaves, the longest-connected player becomes host.</p>
      <div class="teams"><div class="team w"><h3>West</h3>${seatHtml(0)}</div><div class="team e"><h3>East</h3>${seatHtml(1)}</div></div>
      <div class="err" id="lobby-err"></div>
      <div class="row">
        ${isHost ? '<button class="primary" id="start">Play</button>' : `<span class="sub">Waiting for ${escapeHtml(room.hostName)} (host) to press Play...</span>`}
        <button id="leave">Leave room</button>
        <button id="controls">Controls</button>
      </div>`,
    );
    d.dataset.seat = String(mySeat);
    void this.lanLinks(room.code);
    d.querySelectorAll<HTMLElement>('.seat').forEach((el) =>
      el.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).tagName === 'SELECT' || (e.target as HTMLElement).tagName === 'OPTION') return;
        const s = Number(el.dataset.seat);
        if (s !== mySeat) {
          this.audio.play('click');
          this.net?.send({ t: 'seat', seat: s });
        }
      }),
    );
    d.querySelectorAll<HTMLSelectElement>('select.pick').forEach((sel) =>
      sel.addEventListener('change', () => {
        const seat = Number(sel.dataset.seat);
        if (!isHeroId(sel.value)) return;
        if (seat === mySeat) this.setHero(sel.value);
        this.audio.play('click');
        this.net?.send({ t: 'hero', hero: sel.value, seat });
      }),
    );
    d.querySelector('#start')?.addEventListener('click', () => this.net?.send({ t: 'start' }));
    d.querySelector('#leave')!.addEventListener('click', () => this.leaveToTitle());
    d.querySelector('#controls')!.addEventListener('click', () => this.toggleControls());
  }

  private lanCache: string[] | null = null;

  /** Replace "localhost" in the join link with this host's network addresses. */
  private async lanLinks(code: string): Promise<void> {
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
    if (!local) return;
    try {
      if (!this.lanCache) this.lanCache = ((await (await fetch('/info')).json()) as { lan: string[] }).lan;
    } catch {
      return;
    }
    const el = document.getElementById('join-links');
    if (!el || !this.lanCache.length) return;
    el.innerHTML = this.lanCache.map((ip) => `<b>${escapeHtml(joinUrl(ip, code))}</b>`).join(' or ') + ' (same network)';
  }

  // ---------------------------------------------------------------------------
  // Test and debugging hooks (read-only unless ?debug is present)

  private testApi() {
    const app = this;
    return {
      get screen() {
        return app.screen;
      },
      state() {
        const src = app.source;
        const v = src?.latest() ?? null;
        const me = v?.heroes.find((h) => h.seat === src!.seat);
        return {
          screen: app.screen,
          mode: src?.config.mode ?? null,
          kind: src?.kind ?? null,
          seat: src?.seat ?? -1,
          matchId: src?.config.matchId ?? null,
          time: v?.time ?? 0,
          tick: v?.tick ?? 0,
          me: me ? { x: me.x, y: me.y, hp: me.hp, alive: me.alive, cd: me.cd, team: me.t, hero: me.h, up: me.up, upOffer: me.upOffer } : null,
          drawn: app.lastView?.heroes.find((h) => h.seat === src?.seat) ?? null,
          heroes: v?.heroes.map((h) => ({ id: h.id, seat: h.seat, team: h.t, hero: h.h, x: h.x, y: h.y, a: h.a, hp: h.hp, mhp: h.mhp, alive: h.alive, bot: h.bot, name: h.n, cast: h.cast?.s ?? null, castAt: h.cast ? { x: h.cast.tx, y: h.cast.ty, a: h.cast.a } : null, up: h.up, dmg: h.dmg, cd: h.cd, root: h.root, brace: h.brace, stg: h.stg, mo: h.mo?.k ?? null })) ?? [],
          marks: v?.marks.map((m) => ({ x: m.x, y: m.y, r: m.r, t: m.t, on: m.on, f: m.f })) ?? [],
          projs: v?.projs.map((p) => ({ k: p.k, t: p.t, x: p.x, y: p.y, a: p.a })) ?? [],
          zones: v?.zones.map((z) => ({ k: z.k, t: z.t, x: z.x, y: z.y, r: z.r })) ?? [],
          nextWave: v?.nextWave ?? -1,
          upgradeOpen: v?.upgradeOpen ?? false,
          structs: v?.structs.map((s) => ({ k: s.k, t: s.t, hp: s.hp, alive: s.alive, prot: s.prot, rb: s.rb })) ?? [],
          minions: v?.minions.length ?? 0,
          relay: v?.relay ?? null,
          result: src?.result() ?? null,
          aim: { x: app.input.aimX, y: app.input.aimY },
          held: [...app.input.held],
          mouseDown: app.input.mouseDown,
          inputEnabled: app.input.enabled,
          room: app.room,
          clientId: app.clientId,
          connLost: app.connLost,
          muted: app.audio.muted,
        };
      },
      canvasRect() {
        const r = app.canvasRect();
        return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
      },
      /** Simulation point (at a height above the ground) -> page CSS pixels, through the 3D camera. */
      worldToScreen(x: number, y: number, h = 0) {
        return app.view.simToClient(x, y, h);
      },
      /** Page CSS pixels -> the simulation ground point under them (the same raycast aiming uses). */
      screenToWorld(cx: number, cy: number) {
        return app.view.pointerToSim(cx, cy);
      },
      /** Frame timing since the last reset (ms) and renderer counters. */
      perf(reset = false) {
        return app.view.perf(reset);
      },
      renderer() {
        const gl = app.view.renderer.getContext();
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        return {
          three: THREE.REVISION,
          webgl2: typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext,
          gpu: dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER)),
          pitchDeg: CAMERA_PITCH_DEG,
          fovDeg: CAMERA_FOV_DEG,
          canvas: { w: app.view.canvas.width, h: app.view.canvas.height },
          dpr: window.devicePixelRatio,
        };
      },
      threats() {
        return app.threats.map((t) => ({ hero: t.hero, slot: t.slot, ability: t.ability, tell: t.tell }));
      },
      hudText() {
        const h = document.getElementById('hud');
        return {
          threat: h?.querySelector('.threat:not(.hidden)')?.textContent ?? '',
          comeback: h?.querySelector('.comeback:not(.hidden)')?.textContent ?? '',
          towers: h?.querySelector('.towers')?.textContent ?? '',
        };
      },
      /** Simulate a network interruption (online only). */
      dropConnection() {
        app.net?.drop();
      },
      reconnect() {
        return app.reconnect();
      },
      debug: DEBUG
        ? {
            speed(n: number) {
              if (app.source instanceof LocalSource) app.source.speed = n;
            },
            setHp(seat: number, hp: number) {
              if (app.source instanceof LocalSource) {
                const h = app.source.sim.heroBySeat(seat);
                if (h) h.hp = hp;
              }
            },
            sim() {
              return app.source instanceof LocalSource ? app.source.sim : null;
            },
            place(seat: number, x: number, y: number) {
              const h = app.source instanceof LocalSource ? app.source.sim.heroBySeat(seat) : undefined;
              if (h) {
                h.x = x;
                h.y = y;
              }
            },
            /** Script a seat's held input (null hands it back to its bot). */
            control(seat: number, cmd: Partial<InputCmd> | null) {
              const src = app.source;
              if (!(src instanceof LocalSource) || seat === src.seat) return;
              if (cmd) {
                src.sim.setBot(seat, false);
                src.overrides.set(seat, { ...emptyInput(0), ...cmd });
              } else {
                src.overrides.delete(seat);
                src.sim.setBot(seat, true);
              }
            },
            /** Let a bot play the local seat. */
            autopilot(on: boolean) {
              if (app.source instanceof LocalSource) app.source.sim.setBot(app.source.seat, on);
            },
          }
        : null,
    };
  }
}

function joinUrl(host: string, code: string): string {
  return `${location.protocol}//${host}${location.port ? `:${location.port}` : ''}/?room=${code}`;
}
