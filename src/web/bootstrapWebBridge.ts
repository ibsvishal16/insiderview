import { installWebBridgeIfNeeded } from './installWebBridge';

if (typeof window !== 'undefined') {
  installWebBridgeIfNeeded();
}
