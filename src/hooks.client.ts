import { installBufferPolyfill } from '$lib/polyfills/buffer';

// Runs once, before the app mounts: wallet code that signs a Bitcoin transfer
// expects a global `Buffer`. See src/lib/polyfills/buffer.ts.
installBufferPolyfill();
