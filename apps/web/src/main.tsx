import { createRoot } from 'react-dom/client';
import '@fontsource-variable/recursive/casl.css';
import './ui/style.css';
import { startAgent } from './agent/webmcp.ts';
import { boot } from './boot.ts';
import './commands/cut.ts';
import './commands/objects.ts';
import './commands/parts.ts';
import './commands/print.ts';
import './commands/send.ts';
import './commands/settings.ts';
import { isolate } from './isolate.ts';
import { App } from './ui/App.tsx';

createRoot(document.getElementById('root')!).render(<App />);
isolate().then(boot).then(startAgent);
