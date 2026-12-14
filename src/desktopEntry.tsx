// Side-effect import runs BEFORE App/store/services evaluate so window.insiderview is ready on Web
import './web/bootstrapWebBridge';
import { App } from './App';
import { initRendererFrameCap } from './utils/frameRateLimiter';

if (typeof window !== 'undefined') {
  initRendererFrameCap();
}

export default App;
