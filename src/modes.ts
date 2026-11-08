import type { App, Mode } from './app';

export const guideMode: Mode = {
  id: 'train', engineOpponent: true,
  mount(app: App) {
    app.hint('Press & hold any piece to see its possible futures.');
    const slot = document.getElementById('slot-mode'); if (slot) slot.innerHTML = '';
    document.getElementById('btnNew')!.textContent = 'New';
    app.newGame();
  },
  unmount() { /* nothing */ },
};
