import { createApp } from 'vue';
import BinLoginView from '../views/BinLoginView.vue';
import { hydrateCredentials } from '../lib/tokens.js';
import '../styles.css';

hydrateCredentials().finally(() => createApp(BinLoginView).mount('#app'));
