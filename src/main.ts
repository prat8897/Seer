import { App } from './app';
import { guideMode } from './modes';

const app = new App();
(window as unknown as { seer: App }).seer = app;
app.boot();
app.setMode(guideMode);
