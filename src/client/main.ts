import './style.css';
import { View3D } from './view3d';
import { App } from './app';

const view = new View3D(document.getElementById('game')!);
const app = new App(view);
view.onEvent = (ev, snap, seat) => app.onSimEvent(ev, snap, seat);

let last = performance.now();
function loop(now: number): void {
  const dt = Math.min(250, Math.max(0, now - last));
  last = now;
  view.render(app.frame(dt), dt);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
