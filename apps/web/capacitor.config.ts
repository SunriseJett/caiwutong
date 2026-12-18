import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.caiwutong.app',
  appName: '财务通',
  webDir: 'dist',
  android: {
    allowMixedContent: true,
  },
};

export default config;
