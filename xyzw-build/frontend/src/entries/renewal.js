import { createApp } from 'vue';
import RenewalView from '../views/RenewalView.vue';
import { hydrateCredentials } from '../lib/tokens.js';
import '../styles.css';

hydrateCredentials().finally(() => createApp(RenewalView).mount('#app'));
