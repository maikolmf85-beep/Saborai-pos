import { register } from 'node:module';

register(new URL('./tilopay-typescript-loader.mjs', import.meta.url));
register(new URL('./order-print-loader.mjs', import.meta.url));
register(new URL('./hacienda-typescript-loader.mjs', import.meta.url));
