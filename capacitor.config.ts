import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'dev.drawfew.app',
  appName: 'DrawFew',
  webDir: 'dist',
  // Keep the WebView on the app's own bundle; no remote origins are needed.
  android: {
    allowMixedContent: false,
    backgroundColor: '#101218',
  },
  ios: {
    contentInset: 'never',
    backgroundColor: '#101218',
  },
};

export default config;
