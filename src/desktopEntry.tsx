import { App } from './App';
import { initRendererFrameCap } from './utils/frameRateLimiter';

if (typeof window !== 'undefined') {
  initRendererFrameCap();
}

export default App;
