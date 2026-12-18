import { createApp } from 'vue';
import BinLoginView from '../views/BinLoginView.vue';
import { hydrateCredentials } from '../lib/tokens.js';
import '../entry-mobile.css';

hydrateCredentials().finally(() => createApp(BinLoginView).mount('#app'));
