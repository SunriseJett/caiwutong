import { App as CapacitorApp } from '@capacitor/app';
import { createApp } from 'vue';
import App from './App.vue';
import { isNativeApp } from './lib/api';
import { createAppRouter } from './router';
import './style.css';

const router = createAppRouter();
const app = createApp(App);

app.use(router);

if (isNativeApp()) {
  void CapacitorApp.addListener('appUrlOpen', ({ url }) => {
    try {
      const parsed = new URL(url);
      const target = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      if (target.startsWith('/')) {
        void router.push(target);
      }
    } catch {
      // Ignore malformed deep-link URLs
    }
  });
}

app.mount('#app');
