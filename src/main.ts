import { App } from './app';
import { guideMode } from './modes';
import { createOpeningsMode } from './modes/openings';
import { createDrillMode } from './modes/drill';

const app = new App();
(window as unknown as { seer: App }).seer = app;
app.boot();
const modes = { train: guideMode, openings: createOpeningsMode(), drill: createDrillMode() };
app.onTab = (tab) => app.setMode(modes[tab as keyof typeof modes]);
app.setMode(guideMode);
