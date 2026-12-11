import { createApp } from 'vue';
import CaptureView from '../views/CaptureView.vue';
import { hydrateCredentials } from '../lib/tokens.js';
import '../styles.css';

hydrateCredentials().finally(() => createApp(CaptureView).mount('#app'));
